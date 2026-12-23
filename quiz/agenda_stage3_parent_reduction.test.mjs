import assert from "node:assert/strict";
import test from "node:test";

import { buildParentOverviewReductionBatches } from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("parent overview reduction packs sequential windows from one attachment across source offsets", () => {
  const sourceParts = Array.from({ length: 41 }, (_, index) => ({
    sourceBoundaryIndex: index * 32000,
    attachmentTitle: "Annual Report.pdf",
    text: `Chapter ${index + 1}: ${"grounded fact ".repeat(24)}`,
  }));

  const batches = buildParentOverviewReductionBatches(sourceParts);
  const reassembled = batches.flatMap((batch) => batch.text.split("\n\n"));

  assert.ok(batches.length < sourceParts.length);
  assert.deepEqual(reassembled, sourceParts.map((part) => part.text));
  assert.ok(batches.every((batch) => batch.attachmentTitle === "Annual Report.pdf"));
});

test("parent overview reduction keeps adjacent attachment owners in separate batches", () => {
  const batches = buildParentOverviewReductionBatches([
    { sourceBoundaryIndex: 0, attachmentTitle: "Minutes.pdf", text: "Minutes source window." },
    { sourceBoundaryIndex: 9000, attachmentTitle: "Minutes.pdf", text: "Later minutes source window." },
    { sourceBoundaryIndex: 15000, attachmentTitle: "Staff Report.pdf", text: "Staff report source window." },
  ]);

  assert.equal(batches.length, 2);
  assert.match(batches[0].text, /Minutes source window[\s\S]*Later minutes source window/u);
  assert.equal(batches[0].attachmentTitle, "Minutes.pdf");
  assert.equal(batches[1].text, "Staff report source window.");
  assert.equal(batches[1].attachmentTitle, "Staff Report.pdf");
});
