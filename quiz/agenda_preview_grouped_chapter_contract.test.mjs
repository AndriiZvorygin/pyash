import assert from "node:assert/strict";
import test from "node:test";

import {
  groupAgendaPreviewChapters,
  mapAgendaPreviewChapterLineage,
} from "../program/library/reporter_shared/agenda-preview-source-chunks.mjs";
import { validateAgendaSummaryStrict } from "../program/library/reporter_shared/agenda-stage-contracts.mjs";

const makeChapter = (index) => ({
  "chapter id": `ground_001_chapter_${String(index).padStart(2, "0")}`,
  "parent unit id": "ground_001",
  "ordering index": index,
  "row start": index * 10,
  "row end": index * 10 + 9,
  "source rows": 10,
  since: index * 60,
  until: index * 60 + 59,
  "source excerpt": `Attachment: 2027 draft budget\n\nSource content ${index}.`,
  "source chars": 100,
  "structured attachment title": "2027 Draft Budget",
  "source boundary index": index * 100,
});

function makeSummary(chapters) {
  return {
    "schema version": "agenda_summary_v1",
    "source section grounding": "grounding.pya",
    "transcript dir": "transcript",
    prefix: "meeting",
    focus: "source-faithful reporting",
    "generated time": "2026-12-15T00:00:00.000Z",
    sections: [{
      index: 1,
      "unit id": "ground_001",
      "parent unit id": "",
      "part index": 0,
      "part total": 1,
      heading: "6.a Draft Budget Documents",
      summary: "The draft budget documents were provided.",
      "chapter text": chapters[0]?.title || "Budget documents",
      chapters,
    }],
  };
}

test("grouped agenda chapters retain their original source chapter ids", () => {
  const grouped = groupAgendaPreviewChapters([makeChapter(1), makeChapter(2)], { maxChars: 2_000 });

  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0]["source chapter ids"], [
    "ground_001_chapter_01",
    "ground_001_chapter_02",
  ]);
});

test("stage3 contract accepts a generated summary that explicitly covers grouped source chapters", () => {
  const chapters = [makeChapter(1), makeChapter(2)];
  const grouped = groupAgendaPreviewChapters(chapters, { maxChars: 2_000 })[0];
  const grounding = {
    "grounded units": [{
      "unit id": "ground_001",
      "child chapters": chapters,
    }],
  };
  const generated = [{
    "chapter id": grouped["chapter id"],
    "parent unit id": "ground_001",
    "ordering index": 1,
    title: "Draft budget documents",
    text: "The draft documents list proposed funds and expenditures.",
    "source chapter ids": grouped["source chapter ids"],
  }];

  assert.doesNotThrow(() => validateAgendaSummaryStrict(grounding, makeSummary(generated)));
});

test("stage3 contract accepts rebuilt spans whose row ranges overlap adjacent source chapters", () => {
  const chapters = [makeChapter(1), makeChapter(2), makeChapter(3)];
  const rebuilt = mapAgendaPreviewChapterLineage([
    { "chapter id": "rebuilt_01", "row start": 10, "row end": 24 },
    { "chapter id": "rebuilt_02", "row start": 25, "row end": 39 },
  ], chapters);
  const grounding = {
    "grounded units": [{
      "unit id": "ground_001",
      "child chapters": chapters,
    }],
  };
  const generated = rebuilt.map((chapter, index) => ({
    "chapter id": chapter["chapter id"],
    "parent unit id": "ground_001",
    "ordering index": index + 1,
    title: `Draft budget span ${index + 1}`,
    text: `The draft documents list proposed funds and expenditures for span ${index + 1}.`,
    "source chapter ids": chapter["source chapter ids"],
  }));

  assert.deepEqual(rebuilt.map((chapter) => chapter["source chapter ids"]), [
    ["ground_001_chapter_01", "ground_001_chapter_02"],
    ["ground_001_chapter_02", "ground_001_chapter_03"],
  ]);
  assert.doesNotThrow(() => validateAgendaSummaryStrict(grounding, makeSummary(generated)));
});

test("stage3 contract rejects a grouped chapter lineage that skips source chapters", () => {
  const chapters = [makeChapter(1), makeChapter(2), makeChapter(3)];
  const grounding = {
    "grounded units": [{
      "unit id": "ground_001",
      "child chapters": chapters,
    }],
  };
  const generated = [{
    "chapter id": "ground_001_chapter_01..ground_001_chapter_03",
    "parent unit id": "ground_001",
    "ordering index": 1,
    title: "Draft budget documents",
    text: "The draft documents list proposed funds and expenditures.",
    "source chapter ids": [
      "ground_001_chapter_01",
      "ground_001_chapter_03",
    ],
  }];

  assert.throws(
    () => validateAgendaSummaryStrict(grounding, makeSummary(generated)),
    /grouped chapter source ids must be contiguous/u,
  );
});

test("stage3 contract still accepts parts generated from one oversized source chapter", () => {
  const chapter = makeChapter(1);
  const grounding = {
    "grounded units": [{
      "unit id": "ground_001",
      "child chapters": [chapter],
    }],
  };
  const generated = [1, 2].map((part) => ({
    "chapter id": `${chapter["chapter id"]}_part_${part}`,
    "parent unit id": "ground_001",
    "ordering index": part,
    title: `Budget document part ${part}`,
    text: `The source excerpt includes budget detail from part ${part}.`,
  }));

  assert.doesNotThrow(() => validateAgendaSummaryStrict(grounding, makeSummary(generated)));
});
