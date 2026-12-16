import assert from "node:assert/strict";
import test from "node:test";

import { summarizeGroundedUnit } from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";
import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";

test("numeric-conflict repair falls back to fresh LLM qualitative prose after repeated numeric output", async (t) => {
  const requests = [];
  let conflictRepairs = 0;
  let qualitativeRepairs = 0;
  let groundingAudits = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    requests.push(request);
    let content;
    if (/financial-claim verifier|Audit the financial meaning of a civic headline or summary/iu.test(system)) {
      content = {
        verdict: "PASS",
        claim_type: "none",
        source_support: "none",
        needs_attribution: false,
        needs_category_qualifier: false,
        feedback: "No supported numeric claim remains to review.",
      };
    } else if (/Numeric-conflict source-only repair/iu.test(prompt)) {
      conflictRepairs += 1;
      content = {
        summary: "The proposed partnership is listed at $10,000.",
        "chapter text": "Proposed partnership: $10,000",
        confidence: 0.9,
        notes: "",
      };
    } else if (/You write grounded civic summaries without numeric claims/iu.test(system)) {
      qualitativeRepairs += 1;
      content = {
        summary: "The document describes a proposed partnership to support the local program.",
        "chapter text": "Proposed partnership supports the local program",
      };
    } else if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      content = groundingAudits === 1
        ? {
          grounded: false,
          "unsupported claims": ["The source gives incompatible totals for the same contribution, and the candidate selects one amount."],
          notes: "The contribution is listed with conflicting amounts in separate sections.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The qualitative summary omits the conflicting totals." };
    } else {
      content = {
        summary: "The table lists a $10,000 contribution for the local program.",
        "chapter text": "Local program contribution: $10,000",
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
      "unit id": "ground_numeric_conflict_retry",
      label: "Budget appendix",
      "source kind": "attachment-backed",
      substantive: true,
      "source excerpt": [
        "The table lists a contribution of $10,000 for the local program.",
        "A later section lists $12,000 for the same contribution.",
        "The document describes a proposed partnership to support the local program.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  assert.equal(conflictRepairs, 4);
  assert.ok(qualitativeRepairs > 0);
  assert.equal(groundingAudits, 2);
  assert.match(result.summary, /proposed partnership/iu);
  assert.doesNotMatch(`${result.summary} ${result.chapterText}`, /\d|\$/u);
  const freshRepair = requests.find((request) => /You write grounded civic summaries without numeric claims/iu.test(request.messages?.[0]?.content || ""));
  assert.ok(freshRepair);
  assert.match(freshRepair.messages[1].content, /fresh qualitative civic prose/i);
});
