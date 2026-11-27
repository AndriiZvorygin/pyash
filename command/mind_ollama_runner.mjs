import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns";
import { spawn, spawnSync } from "node:child_process";
import { attachImagesToMessages } from "./ollama_image_payload.mjs";
import { describeThink } from "../program/motor/ollama_think.mjs";
import { enqueueInputEnvelope, queueDepth } from "../program/runtime/gpu/queue.mjs";
import { readGpuHandleStatus, writeGpuHandleStatus, isTerminalHandleStatus } from "../program/runtime/gpu/handle_status.mjs";
import { resolveGpuQueueWaitTimeoutMs } from "../program/runtime/gpu/worker.mjs";
import { buildOllamaUsageRecord, makeOllamaCallId, sha256Text, stableJson, writeOllamaUsageRecord } from "../program/library/ollama_usage.mjs";
import { requestManagedOllamaChat, submitManagedGpuJob } from "../program/runtime/gpu/managed-ollama.mjs";
import { nextOllamaContextWindow } from "../program/runtime/ollama_context.mjs";
import { resolveConfiguredText } from "../program/runtime/gpu/configured-endpoints.mjs";

function requestTimeoutMs() {
  const raw = Number(process.env.PYA_OLLAMA_REQUEST_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 30000;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const stream = args.includes("--stream");
  const payloadIndex = args.indexOf("--payload");
  const payloadFileIndex = args.indexOf("--payload-file");
  const payload = payloadIndex !== -1 ? args[payloadIndex + 1] ?? "" : null;
  const payloadFile = payloadFileIndex !== -1 ? args[payloadFileIndex + 1] ?? "" : null;
  return { stream, payload, payloadFile };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function resolveHost(payload) {
  return payload?.host || process.env.OLLAMA_HOST || "http://localhost:11434";
}

function truthyEnv(value) {
  return ["truth", "true", "yes", "1", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function gpuMindTimeoutMs(pendingQueueDepth = 1) {
  return resolveGpuQueueWaitTimeoutMs({
    queueDepth: pendingQueueDepth,
    baseTimeoutMs: Number(process.env.PYA_COMMAND_TIMEOUT_MS) || 900000,
    explicitTimeoutMs: process.env.PYA_GPU_MIND_TIMEOUT_MS
  });
}

/**
 * The world whose GPU queue this call joins.
 *
 * A GPU job is a file dropped in a world's holding lane, and only the worker
 * for that world picks it up. So the world has to be the one a worker drains —
 * getting it wrong does not fail, it queues forever, and the caller reads that
 * as a mind that never answers.
 *
 * The order is: the caller's own world, then the environment, then the house's
 * configuration, and only then the world beside the current directory. The
 * last fallback is what goes wrong: a checkout that is not the world the worker
 * serves queues into its own `world/` and waits until it times out.
 */
function resolveGpuWorldRoot(payload) {
  const explicit = payload?.worldRoot || process.env.PYA_WORLD_ROOT || process.env.PYA_WORLD || "";
  if (String(explicit).trim()) return path.resolve(String(explicit));
  const configured = resolveConfiguredText("world root");
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), "world");
}

function makeGpuHandleId(payload) {
  const hash = crypto
    .createHash("sha1")
    .update(JSON.stringify(payload ?? {}))
    .update(String(Date.now()))
    .update(String(process.pid))
    .digest("hex")
    .slice(0, 12);
  return `mind-${hash}`;
}

function gpuPayloadSentence(payload) {
  const mode = payload?.mode === "chat" ? "chat" : "generate";
  const prompt = mode === "chat"
    ? `${Array.isArray(payload?.messages) ? payload.messages.length : 0} messages`
    : String(payload?.prompt ?? "").slice(0, 160);
  return {
    mood: "do",
    be: "gpu mind",
    ob: { text: prompt },
    as: { name: mode }
  };
}

function gpuJobKind(payload) {
  return payload?.mode === "chat" ? "ollama-chat" : "ollama-generate";
}

function parseJsonText(text, fallback = null) {
  const value = String(text ?? "").trim();
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, Math.max(1, ms)));
}

async function waitForGpuMindResult(worldRoot, handleId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const status = await readGpuHandleStatus(worldRoot, handleId);
    if (status && isTerminalHandleStatus(status.status)) {
      if (status.status === "success") {
        return parseJsonText(status.result, {});
      }
      const parsedError = parseJsonText(status.error, status.message);
      throw new Error(`mind_ollama_runner gpu queue failed: ${typeof parsedError === "string" ? parsedError : JSON.stringify(parsedError)}`);
    }
    await delay(250);
  }
  throw new Error(`mind_ollama_runner gpu queue timed out waiting for ${handleId}`);
}

async function runQueuedGpuMind(payload) {
  const worldRoot = resolveGpuWorldRoot(payload);
  const handleId = makeGpuHandleId(payload);
  const queuedAt = new Date().toISOString();
  const model = String(payload?.model ?? "").trim();
  const gpuId = process.env.PYA_GPU_ID || "gpu-0";
  if (!model) throw new Error("mind_ollama_runner gpu queue: model is required");

  await writeGpuHandleStatus(worldRoot, handleId, {
    status: "queued",
    agentName: "mind-ollama-runner",
    gpuId,
    intent: "mind",
    lane: "durable",
    queuedAt,
    startedAt: "",
    finishedAt: "",
    retryCount: 0,
    outcome: "queued",
    message: "queued",
    result: "",
    error: ""
  });

  await enqueueInputEnvelope(worldRoot, {
    queuedAt,
    handleId,
    agentName: "mind-ollama-runner",
    gpuId,
    intent: "mind",
    lane: "durable",
    payloadSentence: gpuPayloadSentence(payload),
    serviceName: "ollama",
    residencyName: model,
    residencyRequired: true,
    beginRequired: true,
    dischargeAllowed: true,
    jobSpec: {
      kind: gpuJobKind(payload),
      payload
    }
  });

  const depth = await queueDepth(worldRoot);
  return waitForGpuMindResult(worldRoot, handleId, gpuMindTimeoutMs(depth.total));
}

async function resolveIpv4Endpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    if (url.hostname !== "host.docker.internal") return null;
    const result = await dns.promises.lookup(url.hostname, { family: 4 });
    if (!result?.address) return null;
    url.hostname = result.address;
    return url.toString();
  } catch {
    return null;
  }
}

function runCurl(endpoint, body, { stream } = {}) {
  const args = ["-sS", "-X", "POST", endpoint, "-H", "Content-Type: application/json"];
  if (stream) args.push("--no-buffer");
  args.push("-d", "@-");
  if (stream) {
    const proc = spawn("curl", args, { stdio: ["pipe", "pipe", "pipe"] });
    proc.stdin.end(JSON.stringify(body));
    return proc;
  }
  const proc = spawnSync("curl", args, { input: JSON.stringify(body), encoding: "utf8" });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    const errText = String(proc.stderr || "").trim();
    throw new Error(`ollama curl failed: ${errText || `status=${proc.status}`}`);
  }
  return String(proc.stdout ?? "");
}

async function requestJson(endpoint, body) {
  let res;
  const payload = JSON.stringify(body);
  const controller = new AbortController();
  let timeout = setTimeout(() => controller.abort(), requestTimeoutMs());
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timeout);
    const fallback = await resolveIpv4Endpoint(endpoint);
    if (fallback) {
      try {
        const retryController = new AbortController();
        timeout = setTimeout(() => retryController.abort(), requestTimeoutMs());
        res = await fetch(fallback, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal: retryController.signal
        });
        clearTimeout(timeout);
      } catch (retryErr) {
        clearTimeout(timeout);
        try {
          const text = runCurl(endpoint, body, { stream: false });
          return parseOllamaResponseText(text, endpoint);
        } catch (curlErr) {
          throw new Error(`ollama fetch failed: ${endpoint} (${curlErr?.message ?? retryErr})`);
        }
      }
    } else {
      try {
        const text = runCurl(endpoint, body, { stream: false });
        return parseOllamaResponseText(text, endpoint);
      } catch (curlErr) {
        throw new Error(`ollama fetch failed: ${endpoint} (${curlErr?.message ?? err})`);
      }
    }
  }
  clearTimeout(timeout);
  if (!res.ok) {
    throw new Error(`ollama request failed: ${res.status} ${res.statusText ?? ""} (${endpoint})`.trim());
  }
  const text = await res.text();
  return parseOllamaResponseText(text, endpoint);
}

function writeStreamRecord(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function streamPayloadState() {
  return { text: "", thinking: "", terminal: null };
}

function consumeStreamPayload(payload, state) {
  if (!payload || typeof payload !== "object") {
    throw new Error("ollama stream malformed JSON record");
  }
  if (payload.error) throw new Error(`ollama request error: ${payload.error}`);
  const textChunk = payload.response ?? payload.message?.content ?? "";
  const thinkingChunk = payload.thinking ?? payload.message?.thinking ?? "";
  if (textChunk) {
    const text = String(textChunk);
    state.text += text;
    writeStreamRecord({ type: "chunk", text });
  }
  if (thinkingChunk) state.thinking += String(thinkingChunk);
  state.terminal = payload;
}

function finishStreamState(state) {
  if (!state.terminal || state.terminal.done !== true) {
    throw new Error("ollama stream truncated before terminal record");
  }
  const envelope = {
    ...state.terminal,
    response: state.text
  };
  if (state.thinking) envelope.thinking = state.thinking;
  writeStreamRecord({ type: "terminal", ok: true, envelope });
  return envelope;
}

async function consumeResponseBody(body) {
  if (!body) throw new Error("ollama stream missing response body");
  const state = streamPayloadState();
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      if (part.trim()) consumeStreamPayload(JSON.parse(part), state);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeStreamPayload(JSON.parse(buffer), state);
  return finishStreamState(state);
}

async function requestStream(endpoint, body) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs());
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (!res.ok) {
      throw new Error(`ollama request failed: ${res.status} ${res.statusText ?? ""} (${endpoint})`.trim());
    }
    const envelope = await consumeResponseBody(res.body);
    return { ok: true, envelope };
  } catch (err) {
    const error = { name: "mind stream failed", message: err?.message ?? String(err) };
    writeStreamRecord({
      type: "terminal",
      ok: false,
      error
    });
    return { ok: false, error };
  }
}

function streamFromProcess(proc) {
  return new Promise((resolve) => {
    const state = streamPayloadState();
    let buffer = "";
    const fail = (err) => {
      writeStreamRecord({ type: "terminal", ok: false, error: { name: "mind stream failed", message: err.message } });
      resolve();
    };
    proc.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (!part.trim()) continue;
        try { consumeStreamPayload(JSON.parse(part), state); }
        catch (err) { fail(err); proc.kill(); return; }
      }
    });
    proc.stderr.on("data", (chunk) => {
      const message = chunk.toString("utf8").trim();
      if (message) fail(new Error(message));
    });
    proc.on("error", fail);
    proc.on("close", (status) => {
      if (status && status !== 0) return fail(new Error(`ollama curl failed: status=${status}`));
      try {
        if (buffer.trim()) consumeStreamPayload(JSON.parse(buffer), state);
        finishStreamState(state);
        resolve();
      } catch (err) {
        fail(err);
      }
    });
  });
}

function parseOllamaResponseText(text, endpoint) {
  try {
    return JSON.parse(text);
  } catch {
    const lines = String(text ?? "").split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) {
      throw new Error(`ollama request failed: empty response (${endpoint})`);
    }
    let combined = "";
    for (const line of lines) {
      try {
        const payload = JSON.parse(line);
        if (payload?.response) combined += payload.response;
        if (payload?.message?.content) combined += payload.message.content;
      } catch {
        // ignore malformed line
      }
    }
    if (!combined) {
      throw new Error(`ollama request failed: unparseable response (${endpoint})`);
    }
    return { response: combined };
  }
}

function usageRequestHash(payload) {
  return sha256Text(stableJson({
    mode: payload?.mode ?? "generate",
    model: payload?.model ?? "",
    host: payload?.host ?? process.env.OLLAMA_HOST ?? "",
    prompt: payload?.prompt ?? "",
    messages: payload?.messages ?? [],
    images: payload?.images ?? [],
    options: payload?.options ?? {},
    temperature: payload?.temperature,
    topP: payload?.topP,
    topK: payload?.topK,
    minP: payload?.minP,
    presencePenalty: payload?.presencePenalty,
    think: payload?.think,
    keep_alive: payload?.keep_alive,
    tools: payload?.tools ?? []
  }));
}

function usageEndpoint(payload) {
  const base = resolveHost(payload).replace(/\/$/u, "");
  return `${base}/api/${payload?.mode === "chat" ? "chat" : "generate"}`;
}

async function recordUsage({ payload, response, callId, startedAt, queueManaged, status = "completed", failureKind = "", error = "" } = {}) {
  const finishedAt = new Date();
  const responseForHash = response?.envelope ?? response;
  const errorText = typeof error === "string"
    ? error
    : (error?.message ?? (error ? JSON.stringify(error) : ""));
  const record = buildOllamaUsageRecord({
    callId,
    runId: payload?.runId || process.env.PYA_RUN_ID || "manual",
    payload,
    endpoint: usageEndpoint(payload),
    response,
    requestHash: usageRequestHash(payload),
    responseHash: responseForHash && typeof responseForHash === "object" ? sha256Text(stableJson(responseForHash)) : "",
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    elapsedMs: finishedAt.getTime() - startedAt.getTime(),
    status,
    failureKind,
    error: errorText,
    queueManaged
  });
  try {
    return await writeOllamaUsageRecord({ record, cwd: process.cwd(), runId: record.run_id });
  } catch (writeError) {
    fs.writeFileSync(2, `ollama usage ledger failed: ${writeError?.message ?? writeError}\n`, "utf8");
    return null;
  }
}

function ollamaOptions(payload) {
  const options = {};
  if (Number.isFinite(Number(payload?.temperature))) options.temperature = Number(payload.temperature);
  if (Number.isFinite(Number(payload?.topP))) options.top_p = Number(payload.topP);
  if (Number.isFinite(Number(payload?.topK))) options.top_k = Number(payload.topK);
  if (Number.isFinite(Number(payload?.minP))) options.min_p = Number(payload.minP);
  if (Number.isFinite(Number(payload?.presencePenalty))) options.presence_penalty = Number(payload.presencePenalty);
  if (payload?.options && typeof payload.options === "object") Object.assign(options, payload.options);
  return options;
}


function resolveContextRetryWindow(error, payload, options) {
  const message = String(error?.message ?? error);
  const match = message.match(/request\s*\((\d+)\s*tokens?\).*?available context size\s*\((\d+)\s*tokens?\)/iu);
  if (!match) return null;
  const requestedTokens = Number(match[1]);
  const availableContext = Number(match[2]);
  const configuredContext = Number(options?.num_ctx ?? payload?.options?.num_ctx ?? 0);
  const configuredOutput = Number(options?.num_predict ?? payload?.options?.num_predict ?? payload?.num_predict ?? 0);
  const outputReserve = Number.isSafeInteger(configuredOutput) && configuredOutput > 0
    ? configuredOutput
    : 4096;
  const currentContext = Math.max(
    Number.isSafeInteger(availableContext) ? availableContext : 0,
    Number.isSafeInteger(configuredContext) ? configuredContext : 0
  );
  return nextOllamaContextWindow({
    minimumTokens: requestedTokens + outputReserve,
    currentContextLength: currentContext
  });
}


async function runHousekeeperManagedMind(payload, { signal } = {}) {
  if (payload?.stream) {
    throw new Error("mind_ollama_runner: streaming cannot bypass the required GPU Housekeeper queue");
  }
  const managerUrl = String(process.env.PYA_GPU_HOUSEKEEPER_URL ?? "").trim();
  if (!managerUrl) throw new Error("mind_ollama_runner: GPU Housekeeper is required but PYA_GPU_HOUSEKEEPER_URL is missing");
  const model = String(payload?.model ?? "").trim();
  if (!model) throw new Error("mind_ollama_runner: model is required");
  const options = ollamaOptions(payload);
  const timeoutMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || "1800000"), 10) || 1800000;
  const pollIntervalMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_POLL_MS || "500"), 10) || 500;

  if (payload?.mode === "chat") {
    const { messages, images } = await normalizeChatMessages(payload.messages);
    const extraImages = Array.isArray(payload.images) ? payload.images : [];
    const ollamaMessages = attachImagesToMessages(messages, [...images, ...extraImages]);
    const requestChat = (requestOptions) => requestManagedOllamaChat({
      model,
      messages: ollamaMessages,
      tools: payload.tools,
      options: requestOptions,
      format: payload.format,
      think: payload.think,
      keepAlive: payload.keep_alive ?? 300,
      ollamaUrl: resolveHost(payload),
      managerUrl,
      timeoutMs,
      pollIntervalMs,
      signal,
      env: { ...process.env, PYA_GPU_MANAGER_REQUIRED: "true", PYA_GPU_MANAGER_ALLOW_DIRECT: "false" }
    });
    try {
      return await requestChat(options);
    } catch (error) {
      const retryContext = resolveContextRetryWindow(error, payload, options);
      if (!retryContext) throw error;
      const retryOptions = { ...options, num_ctx: retryContext };
      payload.options = { ...(payload.options && typeof payload.options === "object" ? payload.options : {}), num_ctx: retryContext };
      try {
        return await requestChat(retryOptions);
      } catch (retryError) {
        throw new Error(`${retryError?.message ?? retryError} (automatic context retry with num_ctx=${retryContext} also failed)`, { cause: retryError });
      }
    }
  }

  const request = {
    model,
    prompt: payload.prompt,
    stream: false,
    options,
    ...(payload.format !== undefined ? { format: payload.format } : {}),
    ...(payload.think !== undefined ? { think: payload.think } : {}),
    ...(payload.keep_alive !== undefined ? { keep_alive: payload.keep_alive } : {})
  };
  return submitManagedGpuJob({
    runtimeName: "ollama",
    profileName: model,
    managerUrl,
    providerUrl: resolveHost(payload),
    timeoutMs,
    pollIntervalMs,
    signal,
    jobSpec: { kind: "ollama-generate", payload: request }
  });
}

// A thinking model spends its token budget on its reasoning and returns the
// answer empty, which reads to the caller as a stage that never replied. A
// caller that wants the reasoning says so: the payload's own `think` wins, then
// the house's setting, and a model that has not asked is answered without it.
function thinkFor(payload) {
  return describeThink({ think: payload?.think, env: process.env });
}

async function runGenerate(payload) {
  const base = resolveHost(payload);
  const endpoint = `${base.replace(/\/$/, "")}/api/generate`;
  const body = { model: payload.model, prompt: payload.prompt, stream: !!payload.stream, think: thinkFor(payload) };
  const options = ollamaOptions(payload);
  if (Object.keys(options).length > 0) body.options = options;
  if (payload.think !== undefined) body.think = payload.think;
  if (payload.keep_alive !== undefined) body.keep_alive = payload.keep_alive;
  if (payload.stream) {
    return requestStream(endpoint, body);
  }
  return requestJson(endpoint, body);
}

async function runChat(payload) {
  const base = resolveHost(payload);
  const endpoint = `${base.replace(/\/$/, "")}/api/chat`;
  const { messages, images } = await normalizeChatMessages(payload.messages);
  const extraImages = Array.isArray(payload.images) ? payload.images : [];
  const allImages = [...images, ...extraImages];
  const ollamaMessages = attachImagesToMessages(messages, allImages);
  const body = {
    model: payload.model,
    messages: ollamaMessages,
    stream: !!payload.stream,
    think: thinkFor(payload)
  };
  const options = ollamaOptions(payload);
  if (Object.keys(options).length > 0) body.options = options;
  if (payload.think !== undefined) body.think = payload.think;
  if (Array.isArray(payload.tools) && payload.tools.length > 0) body.tools = payload.tools;
  if (payload.keep_alive !== undefined) body.keep_alive = payload.keep_alive;
  if (payload.stream) {
    return requestStream(endpoint, body);
  }
  return requestJson(endpoint, body);
}

async function normalizeChatMessages(rawMessages) {
  const messages = Array.isArray(rawMessages) ? rawMessages : [];
  const images = [];
  const out = [];
  for (const message of messages) {
    const next = { ...(message ?? {}) };
    const imageFiles = Array.isArray(next.imageFiles) ? next.imageFiles : [];
    delete next.imageFiles;
    if (Array.isArray(next.images) && next.images.length) {
      for (const encoded of next.images) {
        if (typeof encoded === "string" && encoded.trim()) images.push(encoded.trim());
      }
    }
    delete next.images;
    if (imageFiles.length) {
      for (const entry of imageFiles) {
        const filepath = String(entry?.filename ?? "").trim();
        if (!filepath) continue;
        const bytes = await fs.promises.readFile(filepath);
        images.push(bytes.toString("base64"));
      }
    }
    out.push(next);
  }
  return { messages: out, images };
}

async function run(signal) {
  dns.setDefaultResultOrder("ipv4first");
  const args = parseArgs(process.argv);
  let stdin = await readStdin();
  if ((!stdin || !stdin.trim()) && args.payloadFile) {
    stdin = fs.readFileSync(args.payloadFile, "utf8");
  }
  if ((!stdin || !stdin.trim()) && args.payload) {
    stdin = args.payload;
  }
  if (!stdin || !stdin.trim()) {
    throw new Error("mind_ollama_runner: missing request payload");
  }
  let payload = null;
  try {
    payload = JSON.parse(stdin);
  } catch (err) {
    throw new Error(`mind_ollama_runner: invalid JSON payload (${err?.message ?? err})`);
  }
  if (payload.stream === undefined) payload.stream = false;
  if (args.stream && !payload.stream) payload.stream = true;
  const mode = payload?.mode ?? "generate";
  const requireHousekeeper = truthyEnv(process.env.PYA_GPU_MANAGER_REQUIRED);
  const useGpuQueue = truthyEnv(process.env.PYA_GPU_MIND_QUEUE) && !payload?.stream;
  const queueManaged = requireHousekeeper || useGpuQueue;
  const callId = makeOllamaCallId();
  const startedAt = new Date();
  let response;
  try {
    response = requireHousekeeper
      ? await runHousekeeperManagedMind(payload, { signal })
      : useGpuQueue
        ? await runQueuedGpuMind(payload)
      : (mode === "chat" ? await runChat(payload) : await runGenerate(payload));
  } catch (error) {
    await recordUsage({
      payload,
      response: {},
      callId,
      startedAt,
      queueManaged,
      status: "failed",
      failureKind: "transport",
      error: error?.message ?? String(error)
    });
    throw error;
  }
  if (payload?.stream && response?.ok === false) {
    await recordUsage({
      payload,
      response,
      callId,
      startedAt,
      queueManaged,
      status: "failed",
      failureKind: "transport",
      error: response.error?.message ?? "mind stream failed"
    });
  } else {
    await recordUsage({
      payload,
      response,
      callId,
      startedAt,
      queueManaged,
      status: response?.error ? "failed" : "completed",
      failureKind: response?.error ? "model" : "",
      error: response?.error?.message ?? response?.error ?? ""
    });
  }
  if (payload?.stream) return;
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

async function main() {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("mind_ollama_runner interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await run(controller.signal);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

main().catch(err => {
  const message = err?.message ?? String(err ?? "unknown error");
  if (message) fs.writeFileSync(2, `${message}\n`, "utf8");
  process.exit(1);
});
