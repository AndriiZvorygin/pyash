import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";
import { summarizeGroundedUnit } from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("minutes tally retry removes vague vote-direction wording when a tally is disputed", async (t) => {
  const requests = [];
  let repaired = false;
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
      repaired = true;
      content = {
        summary: "The resolution to move into closed session carried 3-2.",
        "chapter text": "Closed-session resolution carried 3-2",
        confidence: 0.9,
        notes: "",
      };
    } else if (/CANDIDATE_SUMMARY:/u.test(prompt) && /audit|adjudicat|literal/iu.test(system)) {
      content = repaired
        ? { grounded: true, "unsupported claims": [], notes: "The source supports the motion and tally." }
        : {
          grounded: false,
          "unsupported claims": [
            "The candidate's generic vote wording implies an unspecified tally, while the source explicitly records three votes in favour and two opposed.",
          ],
          notes: "The candidate should either preserve the explicit tally or omit vote-direction wording.",
        };
    } else {
      content = {
        summary: "The resolution was carried with votes in favour and opposed.",
        "chapter text": "Resolution carried with votes in favour and opposed",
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
      "unit id": "ground_minutes_split_vote",
      label: "4 Minutes of the Special Council meeting held on April 14, 2025",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "A motion was made to move into closed session for member education and training.",
        "The recorded vote was three (3) votes in favour and two (2) votes opposed.",
        "The resolution was carried.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repair = requests.find((request) => /Minutes attendance-and-vote timeline repair/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repair);
  assert.match(repair.messages[0].content, /Do not replace an omitted numeric count with vague split-vote wording/iu);
  assert.equal(repaired, true);
  assert.match(result.summary, /carried 3-2/u);
  assert.doesNotMatch(result.summary, /votes in favour and opposed/iu);
});
