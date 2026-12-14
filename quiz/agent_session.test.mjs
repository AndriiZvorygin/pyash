import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";

import { parse } from "../program/understand/index.mjs";
import { interpret } from "../program/bridge/index.mjs";
import { forget, doRemember } from "../program/remember/index.mjs";
import { deriveSignatureFromCall, joinSignatureWords } from "../program/bridge/signature.mjs";
import { applyEnvDefaults } from "../program/configure/env.mjs";
import { mind_to_name_text } from "../program/verbs/mind/mind.mjs";
import {
  ensureSessionFile,
  appendSessionEntry,
  readSessionMessages,
  readSessionReplay,
  normalizeHistoryWindow,
  beginSessionTurn,
  completeSessionTurn,
  scheduleSessionSummaryUpdate
} from "../program/agent/session.mjs";

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

function todayCompact() {
  return todayDate().replace(/-/g, "");
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

test("agent session writes append-only session file with system entry", async () => {
  forget();
  const original = process.env.PYA_MIND_RESPONSE;
  process.env.PYA_MIND_RESPONSE = "ok";

  const tmpRoot = path.resolve("/tmp/pyash-agent-session-test");
  await fs.rm(tmpRoot, { recursive: true, force: true });
  await fs.mkdir(tmpRoot, { recursive: true });

  doRemember({
    mood: "ya",
    be: "root",
    su: { name: "world root" },
    ob: { filename: tmpRoot }
  });

  try {
    await interpret(parse('exists su name helper be mind via state "qwen3.5:9b" from discourse "You are concise." ya'));
    await interpret(parse("su name tools be map def"));
    await interpret(parse("su name agent ob bool truth ya"));
    await interpret(parse('su name session name ob text "draft review" ya'));
    await interpret(parse("prah"));
    await interpret(parse('su name prompt ob text "Hello" for name helper to name text out with name tools be write do'));

    const sessionName = `${todayCompact()}-draft_review`;
    const sessionFile = path.join(tmpRoot, "house", "helper", "session", `${sessionName}.pya`);
    assert.ok(await exists(sessionFile));
    const content = await fs.readFile(sessionFile, "utf8");
    assert.match(content, new RegExp(`su name ${sessionName} since date ${todayDate()} be series def`));
    assert.match(content, /su name system ob text/);
    assert.match(content, /as name qwen3.5:9b/);
    assert.match(content, /su name user ob text/);
    assert.match(content, /su name agent ob text/);
  } finally {
    if (original === undefined) delete process.env.PYA_MIND_RESPONSE;
    else process.env.PYA_MIND_RESPONSE = original;
  }
});

test("agent session appends subsequent turns without rewriting header", async () => {
  forget();
  const original = process.env.PYA_MIND_RESPONSE;
  process.env.PYA_MIND_RESPONSE = "ok";

  const tmpRoot = path.resolve("/tmp/pyash-agent-session-append-test");
  await fs.rm(tmpRoot, { recursive: true, force: true });
  await fs.mkdir(tmpRoot, { recursive: true });

  doRemember({
    mood: "ya",
    be: "root",
    su: { name: "world root" },
    ob: { filename: tmpRoot }
  });

  try {
    await interpret(parse('exists su name helper be mind via state "qwen3.5:9b" from discourse "You are concise." ya'));
    await interpret(parse("su name tools be map def"));
    await interpret(parse("su name agent ob bool truth ya"));
    await interpret(parse('su name session name ob text "draft review" ya'));
    await interpret(parse("prah"));
    await interpret(parse('su name prompt ob text "Hello" for name helper to name text out with name tools be write do'));
    await interpret(parse('su name prompt ob text "Second turn" for name helper to name text out with name tools be write do'));

    const sessionName = `${todayCompact()}-draft_review`;
    const sessionFile = path.join(tmpRoot, "house", "helper", "session", `${sessionName}.pya`);
    const content = await fs.readFile(sessionFile, "utf8");
    const headerMatches = content.match(new RegExp(`su name ${sessionName} since date ${todayDate()} be series def`, "g")) ?? [];
    const userMatches = content.match(/su name user ob text/g) ?? [];
    const agentMatches = content.match(/su name agent ob text/g) ?? [];
    assert.equal(headerMatches.length, 1);
    assert.equal(userMatches.length, 2);
    assert.equal(agentMatches.length, 2);
  } finally {
    if (original === undefined) delete process.env.PYA_MIND_RESPONSE;
    else process.env.PYA_MIND_RESPONSE = original;
  }
});

test("agent session restores generated naming after the user turn is durable", async () => {
  forget();
  const original = process.env.PYA_MIND_RESPONSE;
  process.env.PYA_MIND_RESPONSE = "generated label";
  const tmpRoot = path.resolve("/tmp/pyash-agent-session-generated-name-test");
  await fs.rm(tmpRoot, { recursive: true, force: true });
  await fs.mkdir(tmpRoot, { recursive: true });
  doRemember({ mood: "ya", be: "root", su: { name: "world root" }, ob: { filename: tmpRoot } });
  try {
    await interpret(parse('exists su name helper be mind via state "qwen3-vl:8b-instruct" from discourse "You are concise." ya'));
    await interpret(parse("su name tools be map def"));
    await interpret(parse("su name agent ob bool truth ya"));
    await interpret(parse("prah"));
    await interpret(parse('su name prompt ob text "Generated name" for name helper to name text out with name tools be write do'));
    const generatedFile = path.join(tmpRoot, "house", "helper", "session", `${todayCompact()}-generated-label.pya`);
    assert.ok(await exists(generatedFile));
    const content = await fs.readFile(generatedFile, "utf8");
    assert.match(content, /su name user ob text "Generated name"/);
    assert.doesNotMatch(content, /fromtext text "\{"/);
  } finally {
    if (original === undefined) delete process.env.PYA_MIND_RESPONSE;
    else process.env.PYA_MIND_RESPONSE = original;
  }
});

test("session history window normalization is deterministic", () => {
  assert.equal(normalizeHistoryWindow(undefined, { defaultPairs: 8 }), 8);
  assert.equal(normalizeHistoryWindow(0, { defaultPairs: 8 }), 0);
  assert.equal(normalizeHistoryWindow(-4, { defaultPairs: 8 }), 0);
  assert.equal(normalizeHistoryWindow(3.7, { defaultPairs: 8 }), 3);
  assert.equal(normalizeHistoryWindow(9999, { defaultPairs: 8, maxPairs: 200 }), 200);
});

test("session summary updates start asynchronously and serialize per agent house", async () => {
  const agentHouse = path.resolve(`/tmp/pyash-summary-queue-${process.pid}`);
  const events = [];
  let releaseFirst;
  const first = scheduleSessionSummaryUpdate({ agentHouse }, async () => {
    events.push("first started");
    await new Promise(resolve => { releaseFirst = resolve; });
    events.push("first finished");
  });
  const second = scheduleSessionSummaryUpdate({ agentHouse }, async () => {
    events.push("second started");
  });

  assert.deepEqual(events, []);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["first started"]);
  releaseFirst();
  await Promise.all([first, second]);

  assert.deepEqual(events, ["first started", "first finished", "second started"]);
});

test("readSessionMessages enforces stable truncation by pair window", async () => {
  const tempRoot = path.resolve("/tmp/pyash-agent-session-window-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionDir = path.join(tempRoot, "session");
  const sessionFile = await ensureSessionFile({
    sessionDir,
    sessionName: `${todayCompact()}-window_test`,
    systemPrompt: "system",
    model: "qwen3.5:9b"
  });
  for (let i = 1; i <= 5; i += 1) {
    await appendSessionEntry({ sessionFile, role: "user", content: `u${i}` });
    await appendSessionEntry({ sessionFile, role: "assistant", content: `a${i}` });
  }
  const onePair = await readSessionMessages({ sessionFile, historyWindow: 1 });
  assert.equal(onePair.messages.length, 3);
  assert.equal(onePair.messages[0].content, "u1");
  assert.equal(onePair.messages[1].content, "u5");
  assert.equal(onePair.messages[2].content, "a5");
  const noPairs = await readSessionMessages({ sessionFile, historyWindow: 0 });
  assert.equal(noPairs.messages.length, 0);
  const allPairs = await readSessionMessages({ sessionFile, historyWindow: 10 });
  assert.equal(allPairs.messages.length, 10);
});

test("session turn user record is durable before completion and pending tails stay out of history", async () => {
  const tempRoot = path.resolve("/tmp/pyash-agent-session-turn-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "turns",
    systemPrompt: "system",
    model: "model"
  });

  const request = { prompt: "pending request", timestamp: "2026-01-01T00:00:00.000Z" };
  const started = await beginSessionTurn({
    sessionFile,
    userContent: "pending request",
    request,
    metadata: { payloadId: "payload-pending" }
  });
  assert.equal(started.status, "pending");
  const before = await fs.readFile(sessionFile, "utf8");
  assert.match(before, /su name user ob text "pending request"/);
  assert.equal((before.match(/su name user/g) ?? []).length, 1);

  const history = await readSessionMessages({ sessionFile, historyWindow: 10 });
  assert.deepEqual(history.messages, []);
  const saddleHistory = await readSessionMessages({ sessionFile, historyWindow: 10, includePending: true });
  assert.deepEqual(saddleHistory.messages, [{ role: "user", content: "pending request", pending: true, turnId: started.turnId }]);

  const resumed = await beginSessionTurn({
    sessionFile,
    userContent: "pending request",
    request: { prompt: "pending request", timestamp: "2030-04-05T06:07:08.000Z" },
    metadata: { payloadId: "payload-pending" }
  });
  assert.equal(resumed.status, "pending");
  assert.equal(resumed.turnId, started.turnId);
  const resumedText = await fs.readFile(sessionFile, "utf8");
  assert.equal((resumedText.match(/su name user/g) ?? []).length, 1);
});

test("completed session turn replays without appending another turn", async () => {
  const tempRoot = path.resolve("/tmp/pyash-agent-session-complete-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "complete",
    systemPrompt: "system",
    model: "model"
  });

  const started = await beginSessionTurn({
    sessionFile,
    userContent: "same request",
    request: { prompt: "same request" },
    metadata: { payloadId: "payload-complete" }
  });
  await completeSessionTurn({ sessionFile, turn: started, responseText: "recorded response" });
  const first = await fs.readFile(sessionFile, "utf8");
  const replay = await beginSessionTurn({
    sessionFile,
    userContent: "same request",
    request: { prompt: "same request", timestamp: "2030-04-05T06:07:08.000Z" },
    metadata: { payloadId: "payload-complete" }
  });
  const second = await fs.readFile(sessionFile, "utf8");

  assert.equal(replay.status, "completed");
  assert.equal(replay.responseText, "recorded response");
  assert.equal(second, first);
  assert.equal((second.match(/su name user/g) ?? []).length, 1);
  assert.equal((second.match(/be checkpoint ya/g) ?? []).length, 1);
});

test("ordinal fallback creates a new turn for a later identical request", async () => {
  const tempRoot = path.resolve("/tmp/pyash-agent-session-ordinal-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "ordinal",
    systemPrompt: "system",
    model: "model"
  });

  const first = await beginSessionTurn({
    sessionFile,
    userContent: "repeatable request",
    request: { prompt: "repeatable request" }
  });
  await completeSessionTurn({ sessionFile, turn: first, responseText: "first response" });
  const second = await beginSessionTurn({
    sessionFile,
    userContent: "repeatable request",
    request: { prompt: "repeatable request" }
  });

  assert.equal(first.ordinal, 1);
  assert.equal(second.ordinal, 2);
  assert.notEqual(second.turnId, first.turnId);
});

test("an exchange sentence id creates a new turn for a later identical request", async () => {
  // An exchange sentence id names the position of a sentence in a run, not
  // the exchange itself. Two runs that reach the same position must not
  // claim one turn, so a repeated question is answered again.
  const tempRoot = path.resolve("/tmp/pyash-agent-session-exchange-turn-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "exchange",
    systemPrompt: "system",
    model: "model"
  });

  const first = await beginSessionTurn({
    sessionFile,
    userContent: "repeatable request",
    request: { prompt: "repeatable request" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });
  await completeSessionTurn({ sessionFile, turn: first, responseText: "first response" });
  const second = await beginSessionTurn({
    sessionFile,
    userContent: "repeatable request",
    request: { prompt: "repeatable request" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });

  assert.match(first.turnId, /evoke-2/);
  assert.notEqual(second.turnId, first.turnId);
  assert.equal(second.status, "pending");
  assert.equal(second.ordinal, 2);
});

test("two runs at the same sentence position do not make the session defective", async () => {
  // The audit ran the same session file from two different programs. Both
  // reached the same sentence position, and the shared ledger reported
  // conflicting evidence for the one turn id they both claimed.
  const tempRoot = path.resolve("/tmp/pyash-agent-session-exchange-collision-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "collision",
    systemPrompt: "system",
    model: "model"
  });

  const first = await beginSessionTurn({
    sessionFile,
    userContent: "what tools do you have?",
    request: { prompt: "what tools do you have?" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });
  await completeSessionTurn({ sessionFile, turn: first, responseText: "the tools" });
  const second = await beginSessionTurn({
    sessionFile,
    userContent: "say hello",
    request: { prompt: "say hello" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });
  await completeSessionTurn({ sessionFile, turn: second, responseText: "hello" });

  const replay = await readSessionReplay({ sessionFile, historyWindow: 0 });
  assert.equal(replay.turns.length, 2);
  assert.equal(replay.turns[0].records.assistant.content, "the tools");
  assert.equal(replay.turns[1].records.assistant.content, "hello");
});

test("a session keeps one ordinal across the files of a day", async () => {
  // A live session spans the file for today and the file for yesterday, so
  // the same ordinal must not be handed out twice in one session.
  const tempRoot = path.resolve("/tmp/pyash-agent-session-window-ordinal-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const now = new Date();
  const today = now.toISOString().slice(0, 10).replace(/-/g, "");
  const yesterdayDate = new Date(now);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10).replace(/-/g, "");
  const yesterdayFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: `${yesterday}-window`,
    systemPrompt: "system",
    model: "model"
  });
  const todayFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: `${today}-window`,
    systemPrompt: "system",
    model: "model"
  });

  const first = await beginSessionTurn({
    sessionFile: yesterdayFile,
    userContent: "what tools do you have?",
    request: { prompt: "what tools do you have?" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });
  await completeSessionTurn({ sessionFile: yesterdayFile, turn: first, responseText: "the tools" });
  const second = await beginSessionTurn({
    sessionFile: todayFile,
    userContent: "what tools do you have?",
    request: { prompt: "what tools do you have?" },
    metadata: { exchangeSentenceId: "evoke-2" }
  });

  assert.notEqual(second.turnId, first.turnId);
  assert.equal(second.ordinal, first.ordinal + 1);
});

test("completion resumes an assistant tail by adding only its missing checkpoint", async () => {
  const tempRoot = path.resolve("/tmp/pyash-agent-session-assistant-tail-test");
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sessionFile = await ensureSessionFile({
    sessionDir: tempRoot,
    sessionName: "assistant-tail",
    systemPrompt: "system",
    model: "model"
  });
  const started = await beginSessionTurn({
    sessionFile,
    userContent: "tail request",
    request: { prompt: "tail request" }
  });
  await appendSessionEntry({
    sessionFile,
    role: "agent",
    content: "tail response",
    metadata: { turnId: started.turnId, requestHash: started.requestHash }
  });
  const history = await readSessionMessages({ sessionFile, historyWindow: 10 });
  assert.deepEqual(history.messages, []);
  await completeSessionTurn({ sessionFile, turn: started, responseText: "tail response" });
  const content = await fs.readFile(sessionFile, "utf8");
  assert.equal((content.match(/su name agent ob text/g) ?? []).length, 1);
  assert.equal((content.match(/be checkpoint ya/g) ?? []).length, 1);
});

test("agent mind returns the durable response when a completed request is replayed", async () => {
  forget();
  const original = process.env.PYA_MIND_RESPONSE;
  process.env.PYA_MIND_RESPONSE = "first durable response";
  const tmpRoot = path.resolve("/tmp/pyash-agent-session-runtime-replay-test");
  await fs.rm(tmpRoot, { recursive: true, force: true });
  await fs.mkdir(tmpRoot, { recursive: true });
  doRemember({
    mood: "ya",
    be: "root",
    su: { name: "world root" },
    ob: { filename: tmpRoot }
  });

  const responseText = (result) => String(result?.ob?.text ?? result?.value?.text ?? result?.result?.text ?? "");
  try {
    await interpret(parse('exists su name helper be mind via state "qwen3-vl:8b-instruct" from discourse "You are concise." ya'));
    await interpret(parse("su name tools be map def"));
    await interpret(parse("su name agent ob bool truth ya"));
    await interpret(parse('su name session name ob text "replay" ya'));
    await interpret(parse("prah"));
    const replaySentence = parse('su name prompt ob text "Replay me" for name helper to name text out with name tools be write do');
    const first = await mind_to_name_text(replaySentence, {
      sessionUserMetadata: { payloadId: "replay-payload" },
      sessionAssistantMetadata: { payloadId: "replay-payload" }
    });
    process.env.PYA_MIND_RESPONSE = "should not be called";
    const second = await mind_to_name_text(replaySentence, {
      sessionUserMetadata: { payloadId: "replay-payload" },
      sessionAssistantMetadata: { payloadId: "replay-payload" }
    });
    assert.equal(responseText(first), "first durable response");
    assert.equal(responseText(second), "first durable response");
  } finally {
    if (original === undefined) delete process.env.PYA_MIND_RESPONSE;
    else process.env.PYA_MIND_RESPONSE = original;
  }
});

test("after-tool duty input is persisted beside its active coding turn", async () => {
  forget();
  const original = process.env.PYA_MIND_RESPONSE;
  const tmpRoot = await fs.mkdtemp(path.join("/tmp", "pyash-session-after-tool-"));
  delete process.env.PYA_MIND_RESPONSE;
  try {
    doRemember({ mood: "ya", su: { name: "world root" }, be: "root", ob: { filename: tmpRoot } });
    await interpret(parse("su name tools be map def"));
    await interpret(parse("su name agent ob bool truth ya"));
    await interpret(parse('su name session name ob text "after-tool" ya'));
    const capability = parse("su name plus num be plus ob num 1 to name num can");
    const toolName = joinSignatureWords(deriveSignatureFromCall(capability));
    await interpret(capability);
    await interpret(parse("prah"));
    await interpret(parse('exists su name helper be mind via state "qwen3" fromstate text "ollama" ya'));
    process.env.PYA_MIND_RESPONSE = JSON.stringify([
      {
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{
            id: "duty-tool-call",
            function: { name: toolName, arguments: { ob: 2, to: "sum" } }
          }]
        }
      },
      { message: { role: "assistant", content: "I checked the result." } }
    ]);
    applyEnvDefaults();
    const sentence = parse(`be write ob text "calculate" for name helper to name text helper-out with name tools at filename "${tmpRoot}" do`);
    const result = await mind_to_name_text(sentence, {
      onToolCall: async (event) => event.stage === "result"
        ? { saddleMessages: [{
          id: "duty-message-after-tool",
          text: "Check the calculated result before answering.",
          deliveredAt: new Date().toISOString()
        }] }
        : undefined
    });
    assert.equal(result.ob.text, "I checked the result.");
    const sessionDir = path.join(tmpRoot, "session");
    const [sessionName] = (await fs.readdir(sessionDir)).filter((name) => name.endsWith(".pya"));
    const sessionFile = path.join(sessionDir, sessionName);
    const transcript = await fs.readFile(sessionFile, "utf8");
    assert.match(transcript, /su name session message/);
    assert.match(transcript, /duty-message-after-tool/);
    const history = await readSessionMessages({ sessionFile, historyWindow: 10 });
    assert.deepEqual(history.messages.map((message) => message.content), [
      "calculate",
      "Check the calculated result before answering.",
      "I checked the result."
    ]);
    const replay = await readSessionReplay({ sessionFile, historyWindow: 10 });
    assert.equal(replay.turns.length, 1);
    assert.equal(replay.turns[0].complete, true);
  } finally {
    if (original === undefined) delete process.env.PYA_MIND_RESPONSE;
    else process.env.PYA_MIND_RESPONSE = original;
    forget();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
