import assert from "node:assert/strict";
import test from "node:test";

import { summarizeGroundedUnit } from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";
import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";

test("minutes actor repair keeps retrying when the body remains the disposition actor", async (t) => {
  const requests = [];
  let repairs = 0;
  let groundingAudits = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    requests.push(request);
    let content;
    if (/financial-claim verifier/iu.test(system)) {
      content = { verdict: "PASS", feedback: "No financial claim is present." };
    } else if (/Minutes attendance-and-vote timeline repair/iu.test(prompt)) {
      repairs += 1;
      content = repairs < 7
        ? {
          summary: "Council passed and enacted By-law No. 2026-124.",
          "chapter text": "Council passes the by-law",
          confidence: 0.9,
          notes: "",
        }
        : {
          summary: "A motion to pass and enact By-law No. 2026-124 carried.",
          "chapter text": "Motion to pass and enact By-law No. 2026-124 carried",
          confidence: 0.9,
          notes: "",
        };
    } else if (/Resolve a disputed grounding check for meeting minutes/iu.test(system)) {
      content = {
        grounded: false,
        "unsupported claims": ["The source records a carried motion but does not name Council as the actor who passed the by-law."],
        notes: "Keep the motion as the grammatical subject of its carried disposition.",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt) && /audit|adjudicat|literal/iu.test(system)) {
      groundingAudits += 1;
      content = groundingAudits <= 2
        ? {
          grounded: false,
          "unsupported claims": ["The candidate assigns a procedural announcement or transition to an unsupported chair or body actor."],
          notes: "Structured actor/action screen: motion disposition: candidate council/pass pair is not explicit in the bounded source.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The motion subject carries the recorded disposition." };
    } else {
      content = {
        summary: "Council passed and enacted By-law No. 2026-124.",
        "chapter text": "Council passes the by-law",
        confidence: 0.9,
        notes: "",
      };
    }
    return {
      ok: true,
      async json() {
        return { message: { content: JSON.stringify(content) } };
      },
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_minutes_motion_actor_retry",
      label: "4.c Minutes of the Special Council meeting",
      "agenda item": "4.c",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "Consent agenda: City Council approves the recommendation in the staff report.",
        "Moved by Councillor A. Seconded by Councillor B.",
        "THAT By-law No. 2026-124 be passed and enacted.",
        "Carried.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
    },
    isChild: true,
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repairsUsed = requests.filter((request) => /Minutes attendance-and-vote timeline repair/iu.test(request.messages?.[1]?.content || ""));
  assert.equal(repairs, 7);
  assert.equal(groundingAudits, 3);
  assert.match(repairsUsed[1].messages[1].content, /previous repair still assigns the disposition to the body/i);
  assert.match(repairsUsed[1].messages[1].content, /audit the summary and chapter text separately/i);
  assert.match(repairsUsed[2].messages[1].content, /HARD FINAL MINUTES-ACTOR REBUILD/i);
  assert.match(repairsUsed[6].messages[1].content, /HARD LAST MINUTES-ACTOR REPAIR/i);
  assert.match(repairsUsed[6].messages[1].content, /STRUCTURED ACTOR\/ACTION REJECTION: motion disposition: actor council is paired with action pass/i);
  assert.match(repairsUsed[6].messages[0].content, /HARD SYSTEM ACTOR\/ACTION PAIR BAN:.*actor council is paired with action pass/is);
  assert.ok(repairsUsed[6].options.temperature >= 0.35);
  assert.match(repairsUsed[1].messages[1].content, /STRUCTURED_ITEM_IDENTITY: 4\.c Minutes of the Special Council meeting/iu);
  assert.match(result.summary, /motion to pass and enact By-law No\. 2026-124 carried/iu);
  assert.doesNotMatch(result.summary, /Council passed/iu);
});
