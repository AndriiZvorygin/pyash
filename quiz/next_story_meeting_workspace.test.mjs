import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { resolveMeetingDir } from "../program/library/reporter_shared/meeting-workspace.mjs";

test("next-story resolves the workspace created by the pipeline after a calendar-date mismatch", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "next-story-workspace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const meetingsDir = path.join(root, "meetings");
  fs.mkdirSync(meetingsDir, { recursive: true });
  const row = {
    since: "2026-01-01T23:30:00",
    payload: {
      meeting_id: "videoABC12345",
      meeting_name: "Regional Session",
    },
  };
  const pipelineStartedAtMs = Date.now();
  const beforeRun = resolveMeetingDir(row, meetingsDir);
  assert.equal(fs.existsSync(beforeRun.meetingDir), false);

  const actualFolder = "2026-01-02_regional-session_videoABC";
  const actualDir = path.join(meetingsDir, actualFolder);
  fs.mkdirSync(actualDir, { recursive: true });
  fs.writeFileSync(path.join(actualDir, "transcript.json"), "done", "utf8");
  const freshTime = new Date(Math.max(Date.now(), pipelineStartedAtMs + 1));
  fs.utimesSync(actualDir, freshTime, freshTime);

  const afterRun = resolveMeetingDir(row, meetingsDir, { modifiedSinceMs: pipelineStartedAtMs });
  assert.equal(afterRun.meetingDir, actualDir);
});
