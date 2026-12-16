import assert from "node:assert/strict";
import test from "node:test";

import {
  adjudicateGroundedSummaryLlm,
  auditCausalRelationshipLlm,
  auditGroundedSummaryLlm,
  confirmLiteralGroundingLlm,
  summarizeGroundedUnit,
  verifyCandidateClaimsWithLiteralEvidenceLlm,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";
import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";

test("stage3 keeps transfer recipient distinct from a stated service purpose", async (t) => {
  const sourceExcerpt = "All members of the Committee agree to provide financial support for the secretarial support for the Committee by forwarding an amount to the Municipality, as established by the Committee and approved by consensus of the participating Councils.";
  const summary = "The document outlines an agreement where members provide financial support to the Municipality for secretarial services.";
  const prompts = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = request.messages?.[1]?.content || "";
    const system = request.messages?.[0]?.content || "";
    prompts.push(prompt);
    const content = /Verify every civic-summary claim separately/iu.test(system)
      ? {
          claims: [{ claim: summary, grounded: true, evidence: [sourceExcerpt] }],
        }
      : /Audit only causal|Audit one generated|Adjudicate a disputed|Perform one final literal/iu.test(system)
        ? { grounded: true, "unsupported claims": [], notes: "" }
        : { summary, "chapter text": "Members fund committee secretarial support", confidence: 0.9, notes: "" };
    return {
      ok: true,
      async json() {
        return { message: { content: JSON.stringify(content) } };
      },
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const options = {
    label: "Terms of Reference",
    summary,
    sourceExcerpt,
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    documentSourceOnly: true,
  };
  const generated = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_fixture",
      label: options.label,
      "source excerpt": sourceExcerpt,
      "source words": 44,
      "source rows": 1,
      substantive: true,
    },
    focus: "",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: options.ollamaUrl,
  });
  await auditCausalRelationshipLlm(options);
  await auditGroundedSummaryLlm(options);
  await adjudicateGroundedSummaryLlm({ ...options, priorAudit: { grounded: false, notes: "The transfer recipient was confused with the service beneficiary." } });
  await confirmLiteralGroundingLlm(options);
  const verified = await verifyCandidateClaimsWithLiteralEvidenceLlm(options);

  assert.equal(generated.summary, summary);
  assert.equal(verified.grounded, true);
  assert.equal(prompts.length, 6);
  for (const prompt of prompts) {
    assert.match(prompt, /distinguish the payer, recipient, and stated purpose or beneficiary/iu);
    assert.match(prompt, /do not conflate the recipient and beneficiary/iu);
  }
});
