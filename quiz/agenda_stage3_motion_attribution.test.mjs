import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  unsupportedNamedMotionAttributions,
  verifyAgendaMotionAttributions,
} from "../program/library/reporter_shared/motion-attribution-verifier.mjs";
import {
  shouldUseMinutesTimelineActorRepair,
  summarizeGroundedUnit,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";
import { writePyaMapArtifact } from "../program/library/reporter_shared/agenda-stage-contracts.mjs";
import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";

test("final minutes actor repairs retain the minutes timeline contract", () => {
  assert.equal(shouldUseMinutesTimelineActorRepair({
    sourceLabel: "4.d Minutes of the Regular Council meeting",
    actorDefect: true,
  }), true);
  assert.equal(shouldUseMinutesTimelineActorRepair({
    sourceLabel: "4.d Minutes of the Regular Council meeting",
    actorDefect: false,
  }), false);
  assert.equal(shouldUseMinutesTimelineActorRepair({
    sourceLabel: "Annual staff report",
    actorDefect: true,
  }), false);
});

test("rejects a mover inferred from a nearby conflict declaration", () => {
  const sourceExcerpt = [
    "SPEAKER_251: I therefore move that City Council enter into a funding agreement.",
    "SPEAKER_009: Councillor Kukreja.",
    "SPEAKER_009: Through your chair I would declare a conflict of interest because I am employed with Georgian College.",
  ].join("\n");
  const defects = unsupportedNamedMotionAttributions({
    text: "Councillor Kukreja moved the funding motion.",
    sourceExcerpt,
  });
  assert.equal(defects.length, 1);
  assert.equal(defects[0].actor, "Councillor Kukreja");
});

test("accepts a mover only when a source line explicitly pairs name and role", () => {
  const sourceExcerpt = "Councillor Farmer: I move that Council receive the report.";
  const defects = unsupportedNamedMotionAttributions({
    text: "Councillor Farmer moved that Council receive the report.",
    sourceExcerpt,
  });
  assert.deepEqual(defects, []);
});

test("allows generic Council motion reporting when mover identity is unknown", () => {
  const defects = unsupportedNamedMotionAttributions({
    text: "Council approved the Georgian College funding agreement.",
    sourceExcerpt: "SPEAKER_251: I move the motion. The motion is carried.",
  });
  assert.deepEqual(defects, []);
});

test("publish artifact verification blocks an unsupported named mover", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motion-attribution-"));
  const summaryPath = path.join(dir, "summary.pya");
  const groundingPath = path.join(dir, "grounding.pya");
  writePyaMapArtifact(summaryPath, "agenda summary artifact", {
    sections: [{
      "unit id": "ground_001",
      summary: "Councillor Kukreja moved the funding motion.",
      chapters: [],
    }],
  });
  writePyaMapArtifact(groundingPath, "agenda section grounding artifact", {
    "grounded units": [{
      "unit id": "ground_001",
      "source excerpt": "SPEAKER_251: I move the motion.\nSPEAKER_009: Councillor Kukreja.\nSPEAKER_009: I declare a conflict of interest.",
    }],
  });
  const result = verifyAgendaMotionAttributions({
    agendaSummaryPyaPath: summaryPath,
    sectionGroundingPyaPath: groundingPath,
  });
  assert.equal(result.ok, false);
  assert.equal(result.defects[0].field, "summary");
});

test("stage3 varies motion-attribution retries and includes the rejected prose", async (t) => {
  let calls = 0;
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    const request = JSON.parse(options.body);
    prompts.push(request.messages[1].content);
    const generated = calls < 4
      ? {
          summary: "Councillor Carlton moved, seconded the recommendation.",
          "chapter text": "Councillor Carlton moved the recommendation",
          confidence: 0.9,
          notes: "",
        }
      : {
          summary: "Council adopted the recommendation after discussion.",
          "chapter text": "Recommendation adopted",
          confidence: 0.9,
          notes: "",
        };
    return { ok: true, async json() { return { message: { content: JSON.stringify(generated) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_motion",
      label: "Staff recommendation",
      "source excerpt": "The recommendation was discussed. The motion was carried.",
      "source words": 9,
      "source rows": 2,
      substantive: true,
    },
    focus: "",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(calls, 4);
  assert.equal(result.summary, "Council adopted the recommendation after discussion.");
  assert.match(prompts[2], /Rejected JSON/u);
  assert.match(prompts[3], /Delete the unsupported actor name/u);
});

test("stage3 starts fresh without personal names after repeated attribution defects", async (t) => {
  let calls = 0;
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    prompts.push(JSON.parse(options.body).messages[1].content);
    const generated = calls < 5
      ? {
          summary: "Councillor Carlton moved, seconded the recommendation.",
          "chapter text": "Councillor Carlton moved the recommendation",
          confidence: 0.9,
          notes: "",
        }
      : {
          summary: "The committee adopted the recommendation after discussion.",
          "chapter text": "Committee adopts the recommendation",
          confidence: 0.9,
          notes: "",
        };
    return { ok: true, async json() { return { message: { content: JSON.stringify(generated) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_motion_fresh",
      label: "Staff recommendation",
      "source excerpt": "The recommendation was discussed. The motion was carried.",
      "source words": 9,
      "source rows": 2,
      substantive: true,
    },
    focus: "",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(calls, 5);
  assert.equal(result.summary, "The committee adopted the recommendation after discussion.");
  assert.match(prompts[4], /Start over from the grounded source/u);
  assert.match(prompts[4], /Do not write any personal name/u);
  assert.match(prompts[4], /Councillor Carlton/u);
});

test("stage3 removes an unsupported mover reintroduced by downstream numeric repair", async (t) => {
  let calls = 0;
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    const prompt = JSON.parse(options.body).messages[1].content;
    prompts.push(prompt);
    let generated;
    if (calls === 1) {
      generated = { summary: "Council approved twenty-one homes.", "chapter text": "Twenty-one homes approved", confidence: 0.9, notes: "" };
    } else if (/downstream repair reintroduced/u.test(prompt)) {
      generated = { summary: "The committee approved the housing recommendation.", "chapter text": "Committee approves housing recommendation", confidence: 0.9, notes: "" };
    } else {
      generated = { summary: "Councillor Carlton moved the housing recommendation.", "chapter text": "Councillor Carlton moved the recommendation", "numeric valid": true };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(generated) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_motion_after_numeric",
      label: "Housing recommendation",
      "source excerpt": "The committee considered housing. The motion was carried.",
      "source words": 9,
      "source rows": 2,
      substantive: true,
    },
    focus: "",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(calls, 3);
  assert.equal(result.summary, "The committee approved the housing recommendation.");
  assert.match(prompts[2], /downstream repair reintroduced/u);
  assert.match(prompts[2], /Do not write any personal name/u);
});

test("minutes repair preserves a motion to confirm instead of upgrading it to adoption", async (t) => {
  const prompts = [];
  let repaired = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    prompts.push(prompt);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Minutes attendance-and-vote timeline repair/iu.test(prompt)) {
      repaired = true;
      content = {
        summary: "A motion to confirm the Committee of the Whole proceedings carried.",
        "chapter text": "A motion to confirm the Committee of the Whole proceedings carried",
        confidence: 0.9,
        notes: "",
      };
    } else if (/Independently verify every factual claim in CANDIDATE_SUMMARY/iu.test(prompt)
      && /agenda label/i.test(prompt)) {
      content = prompt.includes("Council adopted the Committee of the Whole proceedings")
        ? {
          grounded: false,
          "unsupported claims": ["The source records confirmation, not Council adoption."],
          notes: "The motion says the action taken in Committee of the Whole be confirmed by Council.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The motion verb and disposition match the source." };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt) && /grounded=true|grounded candidate|literal source/iu.test(system)) {
      content = { grounded: true, "unsupported claims": [], notes: "The motion verb and disposition match the source." };
    } else {
      content = {
        summary: "Council adopted the Committee of the Whole proceedings.",
        "chapter text": "Council adopted the proceedings",
        confidence: 0.9,
        notes: "",
      };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(content) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_confirm_motion",
      label: "Minutes of the Regular Council meeting",
      "agenda item": "4.d",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "R-261130-012",
        "Moved by Councillor Kukreja",
        "Seconded by Councillor Middlebro'",
        "THAT the action taken in Committee of the Whole be confirmed by this Council.",
        "Carried.",
      ].join("\n"),
      "source rows": 5,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repairPrompt = prompts.find((prompt) => /Minutes attendance-and-vote timeline repair/iu.test(prompt));
  assert.ok(repairPrompt);
  assert.match(repairPrompt, /MOTION-VERB FIDELITY.*Do not upgrade 'confirmed' to 'adopted'/iu);
  assert.equal(repaired, true);
  assert.match(result.summary, /motion to confirm.*carried/iu);
  assert.doesNotMatch(result.summary, /Council adopted/iu);
});

test("minutes repair keeps a bare carried result attached to the by-law motion", async (t) => {
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    prompts.push(prompt);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Minutes attendance-and-vote timeline repair/iu.test(prompt)) {
      content = {
        summary: "A motion to pass and enact By-law No. 42 confirming the meeting proceedings carried.",
        "chapter text": "Motion to pass and enact By-law No. 42 carried",
        confidence: 0.9,
        notes: "",
      };
    } else if (/Resolve a disputed grounding check for meeting minutes/iu.test(system)) {
      content = {
        grounded: !/Council passed By-law No\. 42/iu.test(prompt),
        "unsupported claims": /Council passed By-law No\. 42/iu.test(prompt)
          ? ["A bare carried result does not name Council as the actor passing the by-law."]
          : [],
        notes: "Attach the carried result to the motion subject.",
      };
    } else if (/Independently verify every factual claim in CANDIDATE_SUMMARY/iu.test(prompt)
      && /agenda label/i.test(prompt)) {
      const unsupported = /Council passed By-law No\. 42/iu.test(prompt);
      content = {
        grounded: !unsupported,
        "unsupported claims": unsupported ? ["The source does not state that Council passed the by-law as actor."] : [],
        notes: "Check the bare carried result against the motion subject.",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt)) {
      content = { grounded: true, "unsupported claims": [], notes: "The motion subject and disposition match." };
    } else {
      content = {
        summary: "Council passed By-law No. 42 confirming the meeting proceedings.",
        "chapter text": "Council passed By-law No. 42",
        confidence: 0.9,
        notes: "",
      };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(content) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_bylaw_motion",
      label: "Minutes of a special council meeting",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "Moved by a councillor",
        "Seconded by a councillor",
        "THAT By-law No. 42 be passed and enacted.",
        "Carried.",
      ].join("\n"),
      "source rows": 4,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
    governingBody: "Town Council",
  });

  const repairPrompt = prompts.find((prompt) => /Minutes attendance-and-vote timeline repair/iu.test(prompt));
  assert.ok(repairPrompt);
  assert.match(repairPrompt, /When motion wording says .*be passed, approved, or adopted.*retain the motion or its named object as the grammatical subject/iu);
  assert.match(result.summary, /motion to pass and enact By-law No\. 42.*carried/iu);
  assert.doesNotMatch(result.summary, /Council passed By-law/iu);
});

test("minutes timeline repair preserves a by-law motion as the disposition subject", async (t) => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    requests.push(request);
    const candidate = prompt.match(/CANDIDATE_SUMMARY:\s*([\s\S]*?)(?:\n\n|$)/u)?.[1] || "";
    const valid = /motion to pass and enact By-law No\. 42.*carried/iu.test(candidate);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Minutes attendance-and-vote timeline repair/iu.test(prompt)) {
      content = {
        summary: "A motion to pass and enact By-law No. 42 confirming the meeting proceedings carried.",
        "chapter text": "Motion to pass and enact By-law No. 42 carried",
        confidence: 0.9,
        notes: "",
      };
    } else if (/Resolve a disputed grounding check for meeting minutes/iu.test(system)) {
      content = {
        grounded: valid,
        "unsupported claims": valid ? [] : ["A bare carried result does not name Council as the actor passing the by-law."],
        notes: "Attach the disposition to the explicit motion subject.",
      };
    } else if (/Independently verify every factual claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      content = {
        grounded: valid,
        "unsupported claims": valid ? [] : ["The source does not state that Council passed the by-law as actor."],
        notes: "Check the bare carried result against the motion subject.",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt)) {
      content = { grounded: valid, "unsupported claims": valid ? [] : ["The body is not the grammatical subject of the bare carried result."], notes: "" };
    } else {
      content = {
        summary: "Council passed By-law No. 42 confirming the meeting proceedings.",
        "chapter text": "Council passed By-law No. 42",
        confidence: 0.9,
        notes: "",
      };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(content) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_bylaw_actor_repair",
      label: "Minutes of a special council meeting",
      "agenda item": "4.c",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "A By-law to confirm the proceedings of the Special Meeting.",
        "Moved by a councillor",
        "Seconded by a councillor",
        "THAT By-law No. 42 be passed and enacted.",
        "Carried.",
      ].join("\n"),
      "source rows": 5,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
    governingBody: "Town Council",
  });

  const repair = requests.find((request) => /Minutes attendance-and-vote timeline repair/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repair);
  assert.match(repair.messages[0].content, /MINUTES DOCUMENT-MOTION SUBJECT RULE/iu);
  assert.match(repair.messages[1].content, /when a moved motion's 'THAT' clause says that a by-law, document, or proposal.*bare 'Carried'.*the motion is what carried/iu);
  assert.match(result.summary, /motion to pass and enact By-law No\. 42.*carried/iu);
  assert.doesNotMatch(result.summary, /Council passed By-law/iu);
});

test("minutes repair does not turn a motion's requested body action into the disposition actor", async (t) => {
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    prompts.push(prompt);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Minutes attendance-and-vote timeline repair/iu.test(prompt)) {
      content = {
        summary: "A motion for the board to approve the service extension carried.",
        "chapter text": "Motion for the board to approve the extension carried",
        confidence: 0.9,
        notes: "",
      };
    } else if (/Resolve a disputed grounding check for meeting minutes/iu.test(system)) {
      const unsupported = /The board carried a motion/iu.test(prompt);
      content = {
        grounded: !unsupported,
        "unsupported claims": unsupported ? ["The bare carried result does not name the board as its actor."] : [],
        notes: "Keep the motion disposition attached to the motion.",
      };
    } else if (/Independently verify every factual claim in CANDIDATE_SUMMARY/iu.test(prompt)
      && /agenda label/i.test(prompt)) {
      const unsupported = /The board carried a motion/iu.test(prompt);
      content = {
        grounded: !unsupported,
        "unsupported claims": unsupported ? ["The source does not pair the board with the carried action."] : [],
        notes: "Check the requested body action separately from the motion disposition.",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt)) {
      content = { grounded: true, "unsupported claims": [], notes: "The motion subject and carried result match." };
    } else {
      content = {
        summary: "The board carried a motion to approve the service extension.",
        "chapter text": "The board carried the extension motion",
        confidence: 0.9,
        notes: "",
      };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(content) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_requested_body_action",
      label: "Minutes of a board meeting",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "Moved by a member",
        "THAT the board approve the service extension.",
        "Carried.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
    },
    focus: "clear, neutral civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repairPrompt = prompts.find((prompt) => /Minutes attendance-and-vote timeline repair/iu.test(prompt));
  assert.ok(repairPrompt);
  assert.match(repairPrompt, /requested action inside a motion's 'THAT' clause.*not the actor of a bare 'Carried'/iu);
  assert.match(result.summary, /motion for the board to approve the service extension carried/iu);
  assert.doesNotMatch(result.summary, /the board carried a motion|the board approved/iu);
});

test("minutes grounding accepts a source-supported 'passed into' transition", async (t) => {
  const prompts = [];
  let minutesTimelineAuditCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    prompts.push(prompt);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Resolve a disputed grounding check for meeting minutes/iu.test(system)) {
      minutesTimelineAuditCalls += 1;
      content = {
        grounded: false,
        "unsupported claims": ["The Council/pass actor-action pairing is not explicit."],
        notes: "The source says the resolution was carried after Council moved into closed session.",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt)) {
      content = { grounded: true, "unsupported claims": [], notes: "The motion disposition and meeting transition remain separate." };
    } else {
      content = {
        summary: "Council passed into closed session after the resolution carried, then returned to open session.",
        "chapter text": "Council passed into closed session; it returned to open session.",
        confidence: 0.9,
        notes: "",
      };
    }
    return { ok: true, async json() { return { message: { content: JSON.stringify(content) } }; } };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_transition_actor",
      label: "Minutes of the Special Council meeting",
      "agenda item": "4.e",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "Moved by Councillor O'Leary; seconded by Councillor Robertson.",
        "THAT City Council now moved into Closed Session to consider six matters.",
        "The resolution was carried with three votes in favour and two votes opposed.",
        "Mayor Thomas advised that Council returned to the open session at 1:58 p.m.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const candidateAuditPrompt = prompts.find((prompt) => /CANDIDATE_SUMMARY:/u.test(prompt));
  assert.ok(candidateAuditPrompt);
  assert.equal(minutesTimelineAuditCalls, 0);
  assert.equal(prompts.some((prompt) => /Minutes attendance-and-vote timeline repair/iu.test(prompt)), false);
  assert.match(candidateAuditPrompt, /phrasal use such as .*passed into closed session.*describes entry and can paraphrase/iu);
  assert.match(result.summary, /Council passed into closed session after the resolution carried/iu);
});
