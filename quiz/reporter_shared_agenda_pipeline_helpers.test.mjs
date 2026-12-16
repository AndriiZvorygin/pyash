import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { addPdfTableLayoutEvidenceToAgendaChunk, selectRelevantPdfLayoutPages } from "../program/library/reporter_shared/agenda-pdf-layout-evidence.mjs";
import {
  estimateAgendaPreviewFinalizerTokens,
  finalizeUpcomingAgendaPreviewText,
} from "../program/library/reporter_shared/agenda-preview-finalizer.mjs";
import {
  AGENDA_STAGE3_MAX_TIMEOUT_MS,
  AGENDA_STAGE3_MIN_TIMEOUT_MS,
  estimateAgendaStage3TimeoutMs,
} from "../program/library/reporter_shared/agenda-stage3-timeout.mjs";

test("agenda preview finalizer asks the LLM to repair empty output and keeps the full source", async () => {
  const outputs = ["", "The council will review the bridge plan and the staff report at its scheduled meeting."];
  const prompts = [];
  const result = await finalizeUpcomingAgendaPreviewText({
    candidateText: "A draft summary.",
    sourceText: "FIRST AGENDA TOPIC.\n\nLATER AGENDA TOPIC.",
    formatGuidance: "one complete sentence",
    agendaItems: [{ item: "3.1", title: "Bridge plan", attachments: [{ label: "Staff report" }] }],
    ask: async (messages) => {
      prompts.push(messages.at(-1).content);
      return outputs.shift();
    },
  });

  assert.equal(result, "The council will review the bridge plan and the staff report at its scheduled meeting.");
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /FIRST AGENDA TOPIC[\s\S]*LATER AGENDA TOPIC/u);
  assert.match(prompts[0], /3\.1 Bridge plan; source attachments: Staff report/u);
  assert.match(prompts[1], /previous response was empty/i);
});

test("agenda preview finalizer retries generated text that fails its output contract", async () => {
  const outputs = ["Agenda Items and Reports", "Paramedic Collective Bargaining Settlement"];
  const prompts = [];
  const result = await finalizeUpcomingAgendaPreviewText({
    candidateText: "Agenda Items and Reports",
    sourceText: "The committee will consider a paramedic collective bargaining settlement.",
    formatGuidance: "a concise 3-8 word headline naming a scheduled subject",
    maxRepairAttempts: 2,
    validateGenerated: (candidate) => /\bagenda items\b/iu.test(candidate)
      ? "The previous response is a generic agenda label. Name a substantive scheduled subject from the source."
      : "",
    ask: async (messages) => {
      prompts.push(messages.at(-1).content);
      return outputs.shift();
    },
  });

  assert.equal(result, "Paramedic Collective Bargaining Settlement");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /generic agenda label/u);
  assert.match(prompts[1], /Agenda Items and Reports/u);
});

test("agenda preview finalizer leaves empty generation retryable without a prose fallback", async () => {
  await assert.rejects(
    finalizeUpcomingAgendaPreviewText({
      sourceText: "Complete source stays available to the model.",
      maxRepairAttempts: 2,
      ask: async () => "  ",
    }),
    /returned no generated text.*remains retryable/u,
  );
});

test("agenda preview summary rewrite token budget scales with source topic and section counts", () => {
  assert.equal(estimateAgendaPreviewFinalizerTokens({ substantiveTopicCount: 20, sourceSectionCount: 24 }), 3200);
  assert.equal(estimateAgendaPreviewFinalizerTokens({ substantiveTopicCount: 40, sourceSectionCount: 40 }), 5460);
  assert.equal(estimateAgendaPreviewFinalizerTokens({ substantiveTopicCount: 1000, sourceSectionCount: 1000 }), 8000);
});

test("agenda Stage 3 timeout scales with chapter count and stays bounded", () => {
  const saved = {
    timeout: process.env.AGENDA_STAGE3_OLLAMA_TIMEOUT_MS,
    attempts: process.env.AGENDA_STAGE3_OLLAMA_ATTEMPTS,
    delay: process.env.AGENDA_STAGE3_OLLAMA_RETRY_DELAY_MS,
  };
  process.env.AGENDA_STAGE3_OLLAMA_TIMEOUT_MS = "300000";
  process.env.AGENDA_STAGE3_OLLAMA_ATTEMPTS = "2";
  process.env.AGENDA_STAGE3_OLLAMA_RETRY_DELAY_MS = "100";
  try {
    assert.equal(estimateAgendaStage3TimeoutMs([{ "child chapters": [{}, {}] }]), 1_200_200);
    assert.equal(estimateAgendaStage3TimeoutMs([]), AGENDA_STAGE3_MIN_TIMEOUT_MS);
    assert.equal(AGENDA_STAGE3_MIN_TIMEOUT_MS, 10 * 60 * 1000);
    assert.equal(AGENDA_STAGE3_MAX_TIMEOUT_MS, 8 * 60 * 60 * 1000);
    assert.equal(estimateAgendaStage3TimeoutMs(Array.from({ length: 500 }, () => ({}))), AGENDA_STAGE3_MAX_TIMEOUT_MS);
  } finally {
    if (saved.timeout === undefined) delete process.env.AGENDA_STAGE3_OLLAMA_TIMEOUT_MS;
    else process.env.AGENDA_STAGE3_OLLAMA_TIMEOUT_MS = saved.timeout;
    if (saved.attempts === undefined) delete process.env.AGENDA_STAGE3_OLLAMA_ATTEMPTS;
    else process.env.AGENDA_STAGE3_OLLAMA_ATTEMPTS = saved.attempts;
    if (saved.delay === undefined) delete process.env.AGENDA_STAGE3_OLLAMA_RETRY_DELAY_MS;
    else process.env.AGENDA_STAGE3_OLLAMA_RETRY_DELAY_MS = saved.delay;
  }
});

test("PDF table-layout evidence selects only source-matching pages", () => {
  const source = "The 2026 bridge replacement has an estimated project cost of 4.2 million dollars.";
  const pages = [
    "2026 BRIDGE REPLACEMENT\nEstimated project cost\n$4.2 million\nConstruction begins in 2027",
    "Community centre roof repairs\nEstimated project cost\n$1.8 million",
  ];

  assert.deepEqual(selectRelevantPdfLayoutPages(source, pages).map((row) => row.page), [1]);
});

test("PDF layout evidence follows exact attachment ownership and retains original source", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-pdf-layout-evidence-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pdfPath = path.join(dir, "staff-report.pdf");
  fs.writeFileSync(pdfPath, "%PDF-test");
  const layoutPage = "2026 BRIDGE REPLACEMENT\nEstimated project cost\n$4.2 million\nConstruction begins in 2027";
  const sourceText = "Attachment: Staff Report.pdf\nSource: https://example.test/staff-report.pdf\n\nThe 2026 bridge replacement has an estimated project cost of 4.2 million dollars.";
  const result = addPdfTableLayoutEvidenceToAgendaChunk({
    sourceText,
    structuredAttachmentTitle: "Staff Report.pdf",
    attachments: [{ label: "Staff Report.pdf", url: "https://example.test/staff-report.pdf" }],
    attachmentDiagnostics: [{ local_file: pdfPath }],
    readLayoutPages: () => [layoutPage],
  });

  assert.match(result.sourceExcerpt, /The 2026 bridge replacement/u);
  assert.match(result.sourceExcerpt, /PDF TABLE-LAYOUT SOURCE EVIDENCE — Staff Report\.pdf, page 1/u);
  assert.match(result.sourceExcerpt, /Estimated project cost/u);

  const ambiguous = addPdfTableLayoutEvidenceToAgendaChunk({
    sourceText,
    structuredAttachmentTitle: "Staff Report.pdf",
    attachments: [
      { label: "Staff Report.pdf", url: "https://example.test/one.pdf" },
      { label: "Staff Report.pdf", url: "https://example.test/two.pdf" },
    ],
    attachmentDiagnostics: [{ local_file: pdfPath }, { local_file: pdfPath }],
    readLayoutPages: () => [layoutPage],
  });
  assert.equal(ambiguous.sourceExcerpt, sourceText);
});
