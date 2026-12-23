import test from "node:test";
import assert from "node:assert/strict";

import {
  orthogonalityNotesExplicitlyAcceptDistinctCoverage,
  parseStage3JsonObject,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("Stage 3 accepts a fenced JSON object with a provider preamble", () => {
  assert.deepEqual(
    parseStage3JsonObject('Here is the result:\n```json\n{"summary":"ok","chapter text":"Topic","confidence":0.8,"notes":""}\n```'),
    { summary: "ok", "chapter text": "Topic", confidence: 0.8, notes: "" },
  );
});

test("Stage 3 selects a balanced JSON object instead of greedy unrelated braces", () => {
  assert.deepEqual(
    parseStage3JsonObject('analysis {discard this} answer {"summary":"ok","chapter text":"Topic"} trailing text'),
    { summary: "ok", "chapter text": "Topic" },
  );
});

test("Stage 3 removes a Qwen think block before parsing", () => {
  assert.deepEqual(
    parseStage3JsonObject('<think>{"internal":"discard"}</think>{"summary":"ok"}'),
    { summary: "ok" },
  );
});

test("Stage 3 drops only a truncated diagnostic notes field", () => {
  assert.deepEqual(
    parseStage3JsonObject('{"orthogonal":true,"duplicate chapter indices":[],"notes":"The substantive audit is complete but', { allowTruncatedNotes: true }),
    { orthogonal: true, "duplicate chapter indices": [], notes: "" },
  );
});

test("Stage 3 drops only a truncated financial-audit feedback field", () => {
  assert.deepEqual(
    parseStage3JsonObject('{"verdict":"REVISE","claim_type":"requested_funding_or_cost","source_support":"qualified","needs_attribution":false,"needs_category_qualifier":false,"feedback":"The amount is mis-paired because', { allowTruncatedDiagnostics: true }),
    {
      verdict: "REVISE",
      claim_type: "requested_funding_or_cost",
      source_support: "qualified",
      needs_attribution: false,
      needs_category_qualifier: false,
      feedback: "",
    },
  );
});

test("orthogonality audit honors an explicit distinct-coverage explanation", () => {
  assert.equal(
    orthogonalityNotesExplicitlyAcceptDistinctCoverage(
      "Chapters are not semantic duplicates: one covers rolled-forward reserve transfers and the other covers new lighting entries with distinct descriptions.",
    ),
    true,
  );
  assert.equal(
    orthogonalityNotesExplicitlyAcceptDistinctCoverage("Chapters remain semantic duplicates and should be regenerated."),
    false,
  );
});
