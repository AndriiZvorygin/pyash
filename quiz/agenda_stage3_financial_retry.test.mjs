import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFinalFinancialQualificationRepairPrompt,
  retryFinalFinancialQualification,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("final financial repair prompt preserves row, amount, and period ownership", () => {
  const prompt = buildFinalFinancialQualificationRepairPrompt({
    attempt: 1,
    feedback: "The candidate assigns Project B's projected amount to Project A.",
    rejectedOutput: "Project A has the projected amount.",
    label: "Capital forecast",
    sourceExcerpt: "Project A: 2027 $10,000; Project B: 2028 $3,000.",
  });

  assert.match(prompt, /Project B's projected amount/iu);
  assert.match(prompt, /same explicit source row/iu);
  assert.match(prompt, /Never transfer an amount across adjacent rows or columns/iu);
  assert.match(prompt, /forecasted, projected, requested, estimated, or reported/iu);
  assert.match(prompt, /Project A: 2027 \$10,000; Project B: 2028 \$3,000/iu);
  assert.match(prompt, /PRIOR_REJECTED_OUTPUT:/iu);

  const finalPrompt = buildFinalFinancialQualificationRepairPrompt({
    attempt: 3,
    feedback: "The row and amount pairing is unsupported.",
    rejectedOutput: "Do not repeat this candidate.",
    sourceExcerpt: "A capital forecast lists two projects.",
  });
  assert.match(finalPrompt, /omit financial claims, amounts, and financial terminology/iu);
  assert.doesNotMatch(finalPrompt, /PRIOR_REJECTED_OUTPUT:/iu);
  assert.doesNotMatch(finalPrompt, /Do not repeat this candidate/iu);
});

test("final downstream financial rejection retries generated prose before returning", async () => {
  const repairs = [];
  const audits = [];
  const result = await retryFinalFinancialQualification({
    initialAudit: {
      verdict: "REVISE",
      feedback: "A forecast amount is attached to the wrong project row.",
    },
    candidate: {
      summary: "The report forecasts an amount for the wrong project.",
      chapterText: "Capital forecast",
    },
    unitId: "ground_financial_downstream",
    generateRepair: async ({ attempt, feedback, rejectedCandidate }) => {
      repairs.push({ attempt, feedback, rejectedCandidate });
      return {
        summary: "The report lists a projected amount for Project B in its forecast year.",
        chapterText: "Project B forecast",
      };
    },
    auditCandidate: async (candidate) => {
      audits.push(candidate);
      return { verdict: "PASS", feedback: "The projected amount is attached to its source row." };
    },
  });

  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].attempt, 1);
  assert.match(repairs[0].feedback, /wrong project row/iu);
  assert.match(repairs[0].rejectedCandidate.summary, /wrong project/iu);
  assert.equal(audits.length, 1);
  assert.match(result.candidate.summary, /Project B/iu);
  assert.equal(result.audit.verdict, "PASS");
});

test("empty or persistently rejected financial repairs remain retryable", async () => {
  await assert.rejects(retryFinalFinancialQualification({
    initialAudit: { verdict: "REVISE", feedback: "The amount is misassigned." },
    candidate: { summary: "A generated financial summary." },
    unitId: "ground_empty_financial_repair",
    generateRepair: async () => ({ summary: "", chapterText: "" }),
    auditCandidate: async () => ({ verdict: "PASS", feedback: "" }),
  }), /stage3 retryable: final downstream financial repair produced an empty summary/iu);

  let attempts = 0;
  await assert.rejects(retryFinalFinancialQualification({
    initialAudit: { verdict: "REVISE", feedback: "The amount is misassigned." },
    candidate: { summary: "A generated financial summary." },
    unitId: "ground_unresolved_financial_repair",
    generateRepair: async ({ attempt }) => {
      attempts = attempt;
      return { summary: `Generated repair ${attempt}.`, chapterText: "Forecast" };
    },
    auditCandidate: async () => ({ verdict: "REVISE", feedback: "The financial row pairing is still unsupported." }),
  }), /stage3 retryable: final downstream grounding repair requires financial qualification/iu);
  assert.equal(attempts, 3);
});
