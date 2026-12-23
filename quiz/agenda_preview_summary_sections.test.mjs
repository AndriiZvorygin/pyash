import assert from "node:assert/strict";
import test from "node:test";

import {
  composeAgendaPreviewSummaryWithGeneratedLead,
  readGeneratedAgendaPreviewSummarySections,
  validateAgendaPreviewSummaryCoverage,
  validateGeneratedAgendaPreviewSummaryCoverage,
  validateGeneratedAgendaPreviewSummary,
} from "../program/library/reporter_shared/agenda-preview-summary-sections.mjs";

test("agenda preview summary uses a generated whole-meeting lead and preserves generated sections", () => {
  const candidate = [
    "# Whole Meeting Summary",
    "Existing generated lead which has partial coverage.",
    "## Top Newsworthy Developments",
    "Generated news section.",
    "## Why It Matters",
    "Generated context section.",
    "## Watch Next",
    "Generated follow-up section.",
  ].join("\n\n");
  const generatedLead = "A newly generated summary covers the full substantive agenda and its chronology.";
  assert.equal(composeAgendaPreviewSummaryWithGeneratedLead(candidate, generatedLead), [
    "# Whole Meeting Summary",
    generatedLead,
    "## Top Newsworthy Developments",
    "Generated news section.",
    "## Why It Matters",
    "Generated context section.",
    "## Watch Next",
    "Generated follow-up section.",
  ].join("\n\n"));
});

test("agenda preview summary composition rejects empty generated prose or candidate sections", () => {
  const candidate = "# Whole Meeting Summary\n\nLead only.";
  assert.throws(() => composeAgendaPreviewSummaryWithGeneratedLead(candidate, ""), /lead is empty/u);
  assert.throws(() => composeAgendaPreviewSummaryWithGeneratedLead(candidate, "Generated complete lead."), /missing a generated section/u);
});

test("agenda preview summary reader preserves generated lead and section prose", () => {
  const result = readGeneratedAgendaPreviewSummarySections([
    "# Whole Meeting Summary",
    "",
    "The opening paragraph covers the full agenda chronology.",
    "",
    "## Top Newsworthy Developments",
    "- First generated development.",
    "- Later generated development.",
    "",
    "## Why It Matters",
    "- Generated impact.",
    "",
    "## Watch Next",
    "Staff will return with the requested report.",
  ].join("\n"));

  assert.deepEqual(result, {
    lead: "The opening paragraph covers the full agenda chronology.",
    topNews: "- First generated development.\n- Later generated development.",
    whyMatters: "- Generated impact.",
    watchNext: "Staff will return with the requested report.",
  });
});

test("agenda preview summary reader accepts CRLF and returns empty fields for missing sections", () => {
  const result = readGeneratedAgendaPreviewSummarySections(
    "# Whole Meeting Summary\r\n\r\nGenerated opening.\r\n\r\n## Watch Next\r\nFollow-up is listed.\r\n",
  );

  assert.deepEqual(result, {
    lead: "Generated opening.",
    topNews: "",
    whyMatters: "",
    watchNext: "Follow-up is listed.",
  });
  assert.deepEqual(readGeneratedAgendaPreviewSummarySections("Generated prose without the required structure."), {
    lead: "",
    topNews: "",
    whyMatters: "",
    watchNext: "",
  });
});

test("agenda preview summary validator requires the complete generated heading structure", () => {
  const valid = [
    "# Whole Meeting Summary",
    "A complete opening paragraph that covers the complete meeting agenda and its substantive scheduled items.",
    "## Top Newsworthy Developments",
    "Generated developments.",
    "## Why It Matters",
    "Generated context.",
    "## Watch Next",
    "Generated follow-up.",
  ].join("\n");

  assert.equal(validateGeneratedAgendaPreviewSummary(valid), "");
  assert.match(validateGeneratedAgendaPreviewSummary("A prose summary without headings."), /exact heading `# Whole Meeting Summary`/u);
  assert.match(validateGeneratedAgendaPreviewSummary("# Whole Meeting Summary\nOpening only."), /exact Markdown headings/u);
});

test("agenda preview coverage validator catches omitted substantive structured items", () => {
  const items = [
    { item: "6.a", title: "Municipal Engineers Association - Ontario Provincial Standard Specifications Harmonization", sourceEvidenceStatus: "substantive" },
    { item: "6.c", title: "SWIFT Board Member Representation", sourceEvidenceStatus: "substantive" },
    { item: "1", title: "Call to Order", sourceEvidenceStatus: "non-substantive" },
  ];
  const partial = "The meeting will address other reports and appointments.";
  const issue = validateAgendaPreviewSummaryCoverage(partial, items);

  assert.match(issue, /6\.a Municipal Engineers Association/u);
  assert.match(issue, /6\.c SWIFT Board Member Representation/u);
  assert.match(
    validateAgendaPreviewSummaryCoverage("The meeting considers Ontario provincial standards for municipal works.", items),
    /6\.a Municipal Engineers Association/u,
  );
  assert.equal(validateAgendaPreviewSummaryCoverage(
    "The Municipal Engineers Association addressed Ontario Provincial Standard Specifications Harmonization. SWIFT Board vacancy representation is also listed.",
    items,
  ), "");
});

test("whole-meeting coverage must appear in the opening summary, not only Top News", () => {
  const items = [
    { item: "6.a", title: "Municipal Engineers Association - Ontario Provincial Standard Specifications Harmonization", sourceEvidenceStatus: "substantive" },
  ];
  const summary = [
    "# Whole Meeting Summary",
    "The Committee will consider county funding and the Official Plan.",
    "## Top Newsworthy Developments",
    "The Municipal Engineers Association asks for harmonization of Ontario standards.",
    "## Why It Matters",
    "Standards affect municipalities.",
    "## Watch Next",
    "No follow-up is listed.",
  ].join("\n");

  assert.match(validateGeneratedAgendaPreviewSummaryCoverage(summary, items), /6\.a Municipal Engineers Association/u);
  assert.equal(validateGeneratedAgendaPreviewSummaryCoverage(
    summary.replace("county funding and the Official Plan", "municipal engineers request standards harmonization"),
    items,
  ), "");
});
