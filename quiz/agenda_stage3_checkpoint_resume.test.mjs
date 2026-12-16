import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  agendaStage3CheckpointPath,
  agendaStage3GroundingFingerprint,
  reusableAgendaStage3Sections,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("agenda Stage 3 checkpoint helpers retain only completed current sections", () => {
  const checkpointPath = agendaStage3CheckpointPath("/tmp/agenda-summary.pya");
  assert.equal(checkpointPath, "/tmp/agenda-summary.pya.checkpoint.pya");
  const sections = reusableAgendaStage3Sections({
    "schema version": "agenda_summary_checkpoint_v1",
    sections: [
      { "unit id": "ground_001", summary: "first" },
      { "unit id": "ground_001", summary: "duplicate" },
      { "unit id": "ground_002", summary: "" },
      { "unit id": "stale", summary: "old" },
    ],
  }, [
    { "unit id": "ground_001" },
    { "unit id": "ground_002" },
  ]);
  assert.deepEqual(sections.map((section) => section["unit id"]), ["ground_001"]);
});

test("agenda Stage 3 grounding fingerprint changes when the source changes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-stage3-checkpoint-"));
  const file = path.join(dir, "grounding.pya");
  fs.writeFileSync(file, "grounding one", "utf8");
  const first = agendaStage3GroundingFingerprint(file);
  fs.writeFileSync(file, "grounding two", "utf8");
  const second = agendaStage3GroundingFingerprint(file);
  assert.notEqual(first, second);
  fs.rmSync(dir, { recursive: true, force: true });
});
