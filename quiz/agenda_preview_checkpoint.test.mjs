import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  forceAgendaPreviewRebuild,
  hasAgendaPreviewArtifactsCheckpoint,
  shouldReuseWholeAgendaSummaryCheckpoint,
} from "../program/library/reporter_shared/agenda-preview-checkpoint.mjs";

test("agenda post force env rebuilds agenda preview and whole-summary checkpoints", () => {
  assert.equal(forceAgendaPreviewRebuild({}), false);
  assert.equal(forceAgendaPreviewRebuild({ PIPELINE_FORCE_POST: "1" }), true);
  assert.equal(forceAgendaPreviewRebuild({ GREY_PIPELINE_FORCE_POST: "true" }), true);
  assert.equal(forceAgendaPreviewRebuild({ GREY_AGENDA_FORCE_REBUILD: "yes" }), true);
  assert.equal(forceAgendaPreviewRebuild({ GREY_AGENDA_FORCE_WHOLE_SUMMARY: "0", GREY_PIPELINE_FORCE_WHOLE_SUMMARY: "1" }), true);
});

test("agenda preview checkpoint recognizes the canonical Stage 3 summary prefix", (t) => {
  const transcriptDir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-preview-checkpoint-"));
  t.after(() => fs.rmSync(transcriptDir, { recursive: true, force: true }));
  const agendaPrefix = "meeting-qwen-auto-normalized.agenda";
  for (const name of [
    "meeting-qwen-auto-normalized.agenda-summary.pya",
    `${agendaPrefix}.meeting-summary.md`,
    `${agendaPrefix}.meeting-hook.txt`,
  ]) {
    fs.writeFileSync(path.join(transcriptDir, name), "present\n", "utf8");
  }
  fs.writeFileSync(path.join(transcriptDir, "agenda-page.html"), "<!doctype html><title>Agenda</title>\n", "utf8");
  fs.writeFileSync(path.join(transcriptDir, `${agendaPrefix}.lemmy-post.json`), `${JSON.stringify({
    content_type: "agenda",
    title: "Agenda preview",
    body_markdown: "A grounded agenda preview.",
    agenda_url: "https://helpos.ca/agendas/owen-sound/board/2026-09-09",
    local_agenda_html: path.join(transcriptDir, "agenda-page.html"),
  })}\n`, "utf8");
  assert.equal(hasAgendaPreviewArtifactsCheckpoint(transcriptDir, agendaPrefix), true);
});

test("agenda preview checkpoint rejects a non-empty partial payload", (t) => {
  const transcriptDir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-preview-checkpoint-partial-"));
  t.after(() => fs.rmSync(transcriptDir, { recursive: true, force: true }));
  const agendaPrefix = "meeting-qwen-auto-normalized.agenda";
  for (const name of [
    "meeting-qwen-auto-normalized.agenda-summary.pya",
    `${agendaPrefix}.meeting-summary.md`,
    `${agendaPrefix}.meeting-hook.txt`,
  ]) {
    fs.writeFileSync(path.join(transcriptDir, name), "present\n", "utf8");
  }
  fs.writeFileSync(path.join(transcriptDir, `${agendaPrefix}.lemmy-post.json`), "{\"content_type\":\"agenda\"}\n", "utf8");
  assert.equal(hasAgendaPreviewArtifactsCheckpoint(transcriptDir, agendaPrefix), false);
});

test("whole agenda summary checkpoint reuses only complete, fresh generated summaries", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-whole-summary-checkpoint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const summaryPath = path.join(dir, "meeting-summary.md");
  const sourcePath = path.join(dir, "agenda-summary.md");
  const modulePath = path.join(dir, "whole-meeting-synthesis.mjs");
  const summary = [
    "# Whole Meeting Summary",
    "The generated opening covers the full agenda.",
    "## Top Newsworthy Developments",
    "- Generated development.",
    "## Why It Matters",
    "- Generated effect.",
    "## Watch Next",
    "No explicit follow-up was recorded.",
  ].join("\n");
  fs.writeFileSync(sourcePath, "generated agenda sections\n", "utf8");
  fs.writeFileSync(modulePath, "export {};\n", "utf8");
  fs.writeFileSync(summaryPath, summary, "utf8");
  fs.utimesSync(sourcePath, 10, 10);
  fs.utimesSync(modulePath, 10, 10);
  fs.utimesSync(summaryPath, 20, 20);
  const sections = [{ heading: "1 Bridge", summary: "Generated section summary." }];

  assert.equal(shouldReuseWholeAgendaSummaryCheckpoint(summaryPath, sections, { sourcePaths: [sourcePath, modulePath] }), true);
  assert.equal(shouldReuseWholeAgendaSummaryCheckpoint(summaryPath, sections, { force: true, sourcePaths: [sourcePath, modulePath] }), false);
  fs.utimesSync(sourcePath, 30, 30);
  assert.equal(shouldReuseWholeAgendaSummaryCheckpoint(summaryPath, sections, { sourcePaths: [sourcePath, modulePath] }), false);
});
