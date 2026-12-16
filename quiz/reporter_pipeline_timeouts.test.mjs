import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AGENDA_STAGE3_MAX_TIMEOUT_MS } from "../program/library/reporter_shared/agenda-stage3-timeout.mjs";
import {
  REPORTER_ENTRY_TIMEOUT_MS,
  REPORTER_FULL_PIPELINE_TIMEOUT_MS,
  REPORTER_MEETING_TIMEOUT_MS,
} from "../program/library/reporter_shared/reporter-pipeline-timeouts.mjs";

test("reporter parent deadlines leave room beyond Stage 3 and inside the watchdog limit", () => {
  const watchdogTimeoutMs = 10 * 60 * 60 * 1000;
  assert.ok(REPORTER_FULL_PIPELINE_TIMEOUT_MS > AGENDA_STAGE3_MAX_TIMEOUT_MS);
  assert.ok(REPORTER_MEETING_TIMEOUT_MS > REPORTER_FULL_PIPELINE_TIMEOUT_MS);
  assert.ok(REPORTER_ENTRY_TIMEOUT_MS > REPORTER_MEETING_TIMEOUT_MS);
  assert.ok(REPORTER_ENTRY_TIMEOUT_MS < watchdogTimeoutMs);
});

test("reporter entry points use the shared timeout hierarchy", () => {
  const source = (relativePath) => fs.readFileSync(path.resolve(relativePath), "utf8");
  const unifiedWriter = source("command/unified-writer-cli.mjs");
  const municipalRunner = source("command/municipal_reporter_runner.mjs");
  assert.match(unifiedWriter, /timeoutMs = REPORTER_ENTRY_TIMEOUT_MS/u);
  assert.match(unifiedWriter, /String\(REPORTER_FULL_PIPELINE_TIMEOUT_MS\)/u);
  assert.match(municipalRunner, /req\.timeout_ms \|\| REPORTER_FULL_PIPELINE_TIMEOUT_MS/u);

  for (const reporter of ["owen-sound-reporter", "grey-county-reporter", "andrii-youtube-reporter"]) {
    const nextStory = source(`world/house/${reporter}/program/run-next-unposted-story.mjs`);
    assert.match(nextStory, /REPORTER_ENTRY_TIMEOUT_MS/u, `${reporter} entry wrapper uses shared entry timeout`);
    assert.doesNotMatch(nextStory, /8 \* 60 \* 60 \* 1000/u);
  }

  const andriiMeeting = source("world/house/andrii-youtube-reporter/program/run-andrii-youtube-meeting-from-ref.mjs");
  const andriiTranscript = source("world/house/andrii-youtube-reporter/program/run-full-transcript-pipeline.mjs");
  const andriiMeetingFolder = source("world/house/andrii-youtube-reporter/program/run-full-transcript-pipeline-from-meeting-folder.mjs");
  assert.match(andriiMeeting, /timeoutMs = REPORTER_MEETING_TIMEOUT_MS/u);
  assert.match(andriiTranscript, /timeoutMs = REPORTER_FULL_PIPELINE_TIMEOUT_MS/u);
  assert.match(andriiMeetingFolder, /timeoutMs = REPORTER_FULL_PIPELINE_TIMEOUT_MS/u);
});
