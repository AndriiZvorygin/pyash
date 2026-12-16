import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFinancialClaimAuditPrompt,
  containsFinancialClaimText,
  parseFinancialClaimAudit,
  auditFinancialClaim,
} from "../program/library/reporter_shared/financial-claim-audit.mjs";

test("financial claim detection is generic and recognizes aggregate monetary wording", () => {
  assert.equal(containsFinancialClaimText("X Million Savings From Modernization"), true);
  assert.equal(containsFinancialClaimText("Report Cites Combined Benefits From X Million"), true);
  assert.equal(containsFinancialClaimText("Cloud Permit Review"), false);
});

test("financial claim detection ignores generic implications paired with a year", () => {
  assert.equal(
    containsFinancialClaimText("The report notes no expected financial or staffing considerations in 2026."),
    false,
  );
});

test("financial audit parser accepts a qualified aggregate-benefits result", () => {
  const parsed = parseFinancialClaimAudit(JSON.stringify({
    verdict: "PASS",
    claim_type: "aggregate_benefits",
    source_support: "qualified",
    needs_attribution: true,
    needs_category_qualifier: true,
    feedback: "The report attribution and combined-benefits wording preserve the source.",
  }));
  assert.equal(parsed.valid, true);
  assert.equal(parsed.verdict, "PASS");
  assert.equal(parsed.claim_type, "aggregate_benefits");
  assert.equal(parsed.needs_attribution, true);
});

test("malformed financial audit output fails closed", () => {
  const parsed = parseFinancialClaimAudit("not json");
  assert.equal(parsed.valid, false);
  assert.equal(parsed.verdict, "REVISE");
  assert.equal(parsed.source_support, "unsupported");
});

test("a purported pass with unsupported source support is revised", () => {
  const parsed = parseFinancialClaimAudit(JSON.stringify({
    verdict: "PASS",
    claim_type: "aggregate_benefits",
    source_support: "unsupported",
    needs_attribution: true,
    needs_category_qualifier: true,
    feedback: "The amount is not supported.",
  }));
  assert.equal(parsed.valid, true);
  assert.equal(parsed.verdict, "REVISE");
});

test("financial audit prompt requires attribution for aggregate or projected claims", () => {
  const prompt = buildFinancialClaimAuditPrompt({
    sourceText: "The report combines savings, new revenue, efficiencies, and future cost avoidance.",
    candidateText: "X Million Savings From Modernization",
  });
  assert.match(prompt, /aggregate_benefits/u);
  assert.match(prompt, /forecast_or_target/u);
  assert.match(prompt, /require attribution/iu);
  assert.match(prompt, /presents an aggregate, projected, disputed, or merely reported figure as direct or approved savings/iu);
});

test("financial audit prompt preserves requested-cost direction separately from savings", () => {
  const prompt = buildFinancialClaimAuditPrompt({
    sourceText: "The report seeks additional funding for unforeseen repairs and says staff savings are expected elsewhere.",
    candidateText: "The project produced savings from the requested repairs.",
  });
  assert.match(prompt, /requested_funding_or_cost/u);
  assert.match(prompt, /repair or project cost.*not savings or reductions/iu);
  assert.match(prompt, /does not turn a requested cost into a saving/iu);
});

test("financial audit retries transient malformed model output", async () => {
  let calls = 0;
  const result = await auditFinancialClaim({
    ask: async () => {
      calls += 1;
      if (calls < 3) return "";
      return JSON.stringify({
        verdict: "PASS",
        claim_type: "aggregate_benefits",
        source_support: "qualified",
        needs_attribution: true,
        needs_category_qualifier: true,
        feedback: "Qualified source wording is preserved.",
      });
    },
    sourceText: "The report cites combined savings and revenue.",
    candidateText: "The report cites combined savings and revenue.",
  });
  assert.equal(calls, 3);
  assert.equal(result.valid, true);
  assert.equal(result.verdict, "PASS");
});
