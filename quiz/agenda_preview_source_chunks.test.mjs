import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAgendaPreviewAttachmentChapterSpans,
  buildAgendaPreviewChunkSpans,
  chunkAgendaPreviewSource,
  groupAgendaPreviewChapters,
  mapAgendaPreviewChapterLineage,
  prepareAgendaPreviewSource,
} from "../program/library/reporter_shared/agenda-preview-source-chunks.mjs";
import { agendaChapterSourceLimit } from "../program/library/reporter_shared/agenda-source-limits.mjs";

function normalized(text = "") {
  return String(text || "").replace(/\s+/gu, " ").trim();
}

test("agenda preview chunking splits an oversized paragraph without losing source text", () => {
  const source = Array.from(
    { length: 2400 },
    (_, index) => `word${String(index).padStart(4, "0")}`,
  ).join(" ");

  const chunks = chunkAgendaPreviewSource(source, { maxChars: 9000, targetChars: 8000 });

  assert.ok(chunks.length >= 3);
  assert.equal(chunks.every((chunk) => chunk.length <= 9000), true);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
});

test("agenda preview chunking retains a short final source span", () => {
  const source = `${"context ".repeat(1100)}\n\nFinal recommendation carried.`;
  const chunks = chunkAgendaPreviewSource(source, { maxChars: 9000, targetChars: 8000 });

  assert.equal(chunks.at(-1).includes("Final recommendation carried."), true);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
});

test("agenda preview chunking keeps transcript rows intact when a line break is available", () => {
  const source = [
    `SPEAKER_1: ${"The report compared two assessment methods. ".repeat(12)}`,
    `SPEAKER_2: ${"The next report should identify the methodology. ".repeat(12)}`,
    `SPEAKER_3: ${"Because if there's a discrepancy, it should be explained. ".repeat(12)}`,
    `SPEAKER_4: ${"The meeting then moved to the next agenda item. ".repeat(12)}`,
  ].join("\n");

  const chunks = chunkAgendaPreviewSource(source, { maxChars: 1800, targetChars: 1500 });

  assert.ok(chunks.length >= 2);
  assert.equal(chunks.every((chunk) => !/\n[^\n]*$/u.test(chunk) || chunk.endsWith(".")), true);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
});

test("agenda preview chunking does not turn uppercase slide headings into tiny chapters", () => {
  const slide = (heading, detail) => `${heading}\n\n${detail.repeat(18)}`;
  const source = [
    slide("COMMUNITY NEED", "The outreach team provides a non-emergency response. "),
    slide("STRATEGIES", "Staff use harm reduction and de-escalation practices. "),
    slide("COMMUNITY SURVEY RESULTS", "Businesses described safety and service needs. "),
    slide("ACKNOWLEDGEMENTS", "The report recognizes project partners. "),
    slide("THANK YOU FOR FUNDING THIS PILOT PROGRAM", "The presentation closes with thanks. "),
  ].join("\n\n");

  const chunks = chunkAgendaPreviewSource(source, { maxChars: 9000, targetChars: 8000 });

  assert.equal(chunks.length, 1);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
});

test("agenda preview chunking is controlled by character capacity, not attachment markers", () => {
  const source = [
    "Attachment: Presentation.pdf",
    "Short presentation content. ".repeat(40),
    "Attachment: Staff Report.pdf",
    "Short staff report content. ".repeat(40),
    "Attachment: Letters of Support.pdf",
    "Short correspondence content. ".repeat(40),
  ].join("\n\n");

  const chunks = chunkAgendaPreviewSource(source, { maxChars: 9000, targetChars: 8000 });

  assert.equal(chunks.length, 1);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
});

test("agenda preview chunk spans divide the parent row and time ranges", () => {
  const source = Array.from(
    { length: 18 },
    (_, index) => `Paragraph ${index + 1}. ${"detail ".repeat(95)}`,
  ).join("\n\n");
  const spans = buildAgendaPreviewChunkSpans(source, {
    rowStart: 40,
    sourceRows: 18,
    since: 120,
    durationSeconds: 180,
    maxChars: 3000,
    targetChars: 2500,
  });

  assert.ok(spans.length >= 3);
  assert.equal(spans[0].rowStart, 40);
  assert.equal(spans.at(-1).rowEnd, 57);
  assert.equal(spans[0].since, 120);
  assert.equal(spans.at(-1).until, 300);
  for (let index = 1; index < spans.length; index += 1) {
    assert.equal(spans[index].rowStart, spans[index - 1].rowEnd + 1);
    assert.equal(spans[index].since, spans[index - 1].until);
  }
  assert.equal(normalized(spans.map((span) => span.text).join(" ")), normalized(source));
});

test("agenda preview chunk spans retain attachment ownership across split source blocks", () => {
  const source = [
    "---",
    "Attachment: Staff Report.pdf",
    "Source: https://example.test/staff-report.pdf",
    "",
    "The report describes a bridge replacement project. ".repeat(150),
    "",
    "---",
    "Attachment: Supporting Map.pdf",
    "Source: https://example.test/supporting-map.pdf",
    "",
    "The map identifies the project area. ".repeat(45),
  ].join("\n");
  const spans = buildAgendaPreviewChunkSpans(source, {
    sourceRows: 12,
    maxChars: 1_800,
    targetChars: 1_500,
    structuredAttachmentTitles: ["Staff Report.pdf", "Supporting Map.pdf"],
  });
  const staffStart = source.indexOf("Attachment: Staff Report.pdf");
  const mapStart = source.indexOf("Attachment: Supporting Map.pdf");
  const staffSpans = spans.filter((span) => span["source boundary index"] >= staffStart && span["source boundary index"] < mapStart);
  const mapSpans = spans.filter((span) => span["source boundary index"] >= mapStart);

  assert.ok(staffSpans.length > 1);
  assert.equal(staffSpans[0]["structured attachment title"], "Staff Report.pdf");
  assert.equal(mapSpans.at(-1)["structured attachment title"], "Supporting Map.pdf");
});

test("agenda attachment chapter spans follow exact structured titles and preserve full source", () => {
  const source = [
    "Agenda item introduction.",
    "---",
    "Attachment: Staff Report.pdf",
    "Source: https://example.test/staff-report.pdf",
    "",
    "STAFF REPORT SOURCE. ".repeat(180),
    "---",
    "Attachment: Capital Plan.pdf",
    "Source: https://example.test/capital-plan.pdf",
    "",
    "CAPITAL PLAN SOURCE. ".repeat(180),
  ].join("\n\n");

  const spans = buildAgendaPreviewAttachmentChapterSpans(source, {
    rowStart: 10,
    sourceRows: 20,
    maxChars: 2_000,
    targetChars: 1_600,
    structuredAttachmentTitles: ["Staff Report.pdf", "Capital Plan.pdf"],
  });

  assert.ok(spans.length >= 4);
  assert.equal(spans[0]["structured attachment title"], "");
  assert.ok(spans.some((span) => span["structured attachment title"] === "Staff Report.pdf"));
  assert.ok(spans.some((span) => span["structured attachment title"] === "Capital Plan.pdf"));
  assert.ok(spans.every((span) => span.text.length <= 2_000));
  assert.equal(normalized(spans.map((span) => span.text).join("\n\n")), normalized(source));
});

test("duplicate structured attachment markers stay unowned instead of being guessed", () => {
  const source = [
    "---",
    "Attachment: Shared Report.pdf",
    "",
    "FIRST SOURCE WINDOW.",
    "---",
    "Attachment: Shared Report.pdf",
    "",
    "SECOND SOURCE WINDOW.",
  ].join("\n\n");
  const spans = buildAgendaPreviewAttachmentChapterSpans(source, {
    maxChars: 2_000,
    structuredAttachmentTitles: ["Shared Report.pdf"],
  });

  assert.equal(spans.filter((span) => span["structured attachment title"]).length, 0);
  assert.equal(normalized(spans.map((span) => span.text).join("\n\n")), normalized(source));
});

test("agenda preview chunks inherit exact attachment ownership and absolute source offsets", () => {
  const source = Array.from(
    { length: 40 },
    (_, index) => `Report paragraph ${index + 1}: ${"The report recommends a staged bridge replacement. ".repeat(8)}`,
  ).join("\n\n");
  const sourceOffset = 120_000;
  const spans = buildAgendaPreviewChunkSpans(source, {
    sourceRows: 40,
    maxChars: 1_800,
    targetChars: 1_500,
    structuredAttachmentTitles: ["Annual Report.pdf"],
    inheritedAttachmentTitle: "Annual Report.pdf",
    inheritedSourceBoundaryIndex: sourceOffset,
  });

  assert.ok(spans.length > 1);
  assert.ok(spans.every((span) => span["structured attachment title"] === "Annual Report.pdf"));
  assert.equal(spans[0]["source boundary index"], sourceOffset);
  assert.ok(spans.at(-1)["source boundary index"] > sourceOffset);
});

test("agenda preview chunking preserves reports longer than the former 60000 character cap", () => {
  const source = Array.from(
    { length: 900 },
    (_, index) => `Report paragraph ${index + 1}: ${"substantive evidence ".repeat(5)}`,
  ).join("\n\n");
  assert.ok(source.length > 60000);

  const chunks = chunkAgendaPreviewSource(source);

  assert.equal(chunks.every((chunk) => chunk.length <= 16000), true);
  assert.equal(normalized(chunks.join(" ")), normalized(source));
  assert.match(chunks.at(-1), /Report paragraph 900:/u);
});

test("agenda preview chapter grouping is lossless and stays within one structured attachment", () => {
  const chapters = [
    {
      "chapter id": "chapter_1",
      "parent unit id": "ground_007",
      "ordering index": 1,
      "row start": 1,
      "row end": 10,
      "source rows": 10,
      since: 0,
      until: 10,
      "source boundary index": 100,
      "structured attachment title": "Forecast.pdf",
      "source excerpt": "FIRST FORECAST WINDOW.\n" + "detail ".repeat(6),
    },
    {
      "chapter id": "chapter_2",
      "parent unit id": "ground_007",
      "ordering index": 2,
      "row start": 11,
      "row end": 20,
      "source rows": 10,
      since: 10,
      until: 20,
      "source boundary index": 200,
      "structured attachment title": "Forecast.pdf",
      "source excerpt": "SECOND FORECAST WINDOW.\n" + "detail ".repeat(6),
    },
    {
      "chapter id": "chapter_3",
      "parent unit id": "ground_007",
      "ordering index": 3,
      "row start": 21,
      "row end": 30,
      "source rows": 10,
      since: 20,
      until: 30,
      "source boundary index": 300,
      "structured attachment title": "Capital Plan.pdf",
      "source excerpt": "OTHER ATTACHMENT WINDOW.\n" + "detail ".repeat(6),
    },
  ];

  const grouped = groupAgendaPreviewChapters(chapters, { maxChars: 2_000 });

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0]["structured attachment title"], "Forecast.pdf");
  assert.equal(grouped[0]["row start"], 1);
  assert.equal(grouped[0]["row end"], 20);
  assert.equal(grouped[0].since, 0);
  assert.equal(grouped[0].until, 20);
  assert.equal(grouped[0]["source rows"], 20);
  assert.equal(
    normalized(grouped[0]["source excerpt"]),
    normalized(`${chapters[0]["source excerpt"]}\n\n${chapters[1]["source excerpt"]}`),
  );
  assert.equal(grouped[1]["structured attachment title"], "Capital Plan.pdf");
  assert.equal(grouped[1]["source excerpt"], chapters[2]["source excerpt"]);
});

test("agenda preview source lineage maps rebuilt spans to overlapping grounding chapters", () => {
  const sourceChapters = [
    { "chapter id": "source_1", "row start": 0, "row end": 9 },
    { "chapter id": "source_2", "row start": 10, "row end": 19 },
    { "chapter id": "source_3", "row start": 20, "row end": 29 },
  ];
  const rebuilt = [
    { "chapter id": "attachment_1", "row start": 0, "row end": 14 },
    { "chapter id": "attachment_2", "row start": 15, "row end": 29 },
  ];

  assert.deepEqual(mapAgendaPreviewChapterLineage(rebuilt, sourceChapters).map((chapter) => chapter["source chapter ids"]), [
    ["source_1", "source_2"],
    ["source_2", "source_3"],
  ]);
});

test("agenda preview chapter grouping requires consecutive chapters and respects the source budget", () => {
  const makeChapter = (index, title = "Forecast.pdf") => ({
    "chapter id": `chapter_${index}`,
    "parent unit id": "ground_007",
    "ordering index": index,
    "structured attachment title": title,
    "source excerpt": `window ${index} ${"detail ".repeat(220)}`,
  });

  const grouped = groupAgendaPreviewChapters([
    makeChapter(1),
    makeChapter(3),
    makeChapter(4),
  ], { maxChars: 2_000 });

  assert.equal(grouped.length, 3);
  assert.ok(grouped.every((chapter) => chapter["source excerpt"].length <= 2_000));
});

test("agenda chapter source budget scales with the configured text runtime context", () => {
  assert.equal(agendaChapterSourceLimit({}, 262_144), 91_750);
  assert.equal(agendaChapterSourceLimit({}, 8_192), 2_867);
  assert.equal(agendaChapterSourceLimit({ AGENDA_CHAPTER_MAX_SOURCE_CHARS: "12000" }, 262_144), 12_000);
  assert.equal(agendaChapterSourceLimit({}, 0), 8_000);
});

test("agenda preview preparation omits only whitespace-padded image OCR blocks", () => {
  const narrative = "---\n\nAttachment: Staff report.pdf\n\nRecommendation: approve the land exchange.\n";
  const map = `---\n\nAttachment: Draft plan.pdf\n\n${(`${"          ".repeat(20)}30.123${"          ".repeat(20)}4890000.00${"          ".repeat(20)}PART 1\n`).repeat(1200)}`;
  const prepared = prepareAgendaPreviewSource(`${narrative}\n${map}`);
  assert.match(prepared, /Recommendation: approve the land exchange/u);
  assert.match(prepared, /Attachment: Draft plan\.pdf/u);
  assert.match(prepared, /image\/map OCR/u);
  assert.ok(prepared.length < narrative.length + map.length);
});
