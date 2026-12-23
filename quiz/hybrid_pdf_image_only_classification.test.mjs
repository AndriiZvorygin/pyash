import assert from "node:assert/strict";
import test from "node:test";

import { extractHybridPdfText } from "../program/library/reporter_shared/hybrid-pdf-text.mjs";

function extractionOverrides({ classify }) {
  return {
    pdfPath: "unused-test-pdf.pdf",
    pageCountFn: () => 1,
    nativePageTextFn: () => "",
    renderedPageIsBlankFn: () => false,
    transcribePageFn: async () => "",
    classifyImageOnlyPageFn: classify,
    transcriptionAttempts: 3,
    retryDelayFn: () => 0,
  };
}

test("empty scanned-page OCR is skipped only after explicit image-only classification", async () => {
  const classificationRequests = [];
  const result = await extractHybridPdfText(extractionOverrides({
    classify: async (request) => {
      classificationRequests.push(request);
      return "[[IMAGE ONLY PAGE]]";
    },
  }));

  assert.deepEqual(classificationRequests.map(({ page }) => page), [1]);
  assert.equal(result.text, "");
  assert.deepEqual(result.imageOnlyPages, [1]);
  assert.deepEqual(result.unusableScannedPages, []);
});

test("uncertain or substantive page classification keeps scanned OCR retryable", async () => {
  for (const classification of ["[[UNCERTAIN PAGE]]", "[[SUBSTANTIVE DOCUMENT PAGE]]", ""]) {
    await assert.rejects(
      extractHybridPdfText(extractionOverrides({ classify: async () => classification })),
      /configured text model returned no usable transcription for scanned PDF page 1 of 1 after 3 attempts/u,
    );
  }
});
