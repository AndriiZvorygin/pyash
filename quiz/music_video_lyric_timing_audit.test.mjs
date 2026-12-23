import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  alignTokens,
  analyzeCutTiming,
  discoverUnmatchedLyricCuts,
  alignTimedTokens,
  parseSelectedCutIds,
  prepareSelectedAudio,
  recutFromAsrPhrases,
  recutFromAlignedLyrics,
  retimeCutsFromAsr,
  recoverUncoveredLyricRuns,
  reportAsrRetime,
  reconcileCandidateIntervals,
  readAuditRequest,
  reportAsrTiming,
  mergeAsrPreferOffsetAtBoundaries
} from "../command/music_video_lyric_timing_audit.mjs";
import { pyaFileToJson, pyaTextToJson } from "../program/library/pya_to_json.mjs";

const sourceCaptions = [
  "1\n00:00:01,000 --> 00:00:02,000\nI am\n",
  "2\n00:00:03,000 --> 00:00:04,000\nready now\n"
].join("\n");
const sourceItinerary = [
  "su name lyric cuts be series def",
  'su name cut 001 since num 1.000 until num 2.000 ob text "I am" ya',
  'su name cut 002 since num 3.000 until num 4.000 ob text "ready now" ya'
].join("\n");

async function makeTempDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-lyric-audit-"));
  t.after(async () => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function activityFixture(label = "vocal-likely", duration = 10) {
  return {
    sampleRate: 16_000,
    frameMs: 30,
    hopMs: 10,
    energyFloorDbfs: -52,
    duration,
    frameCount: 1,
    spans: [{
      start: 0,
      end: duration,
      label,
      rmsDbfs: label === "near-silence" ? -80 : -18,
      pitchHz: label === "near-silence" ? 0 : 180,
      periodicity: label === "near-silence" ? 0 : 0.9,
      voiceScore: label === "vocal-likely" ? 0.9 : 0,
      spectralPeakCount: label === "vocal-likely" ? 6 : 0
    }]
  };
}

function activityAdapters(activity = activityFixture()) {
  return {
    decodeAudioPcm: async () => Buffer.alloc(2),
    analyzeAudioActivity: () => activity
  };
}

test("lyric timing audit request reads Pyash paths and selected cut vector", async () => {
  const payload = await pyaTextToJson([
    'exists su name audit operation ob text "prepare" be default ya',
    'exists su name audit audio file ob filename "source.wav" be default ya',
    'exists su name audit cuts file ob filename "captions.srt" be default ya',
    "exists su name audit selected cut ids ob ve num 2 4 2 be vector ya",
    'exists su name audit montage file ob filename "selected.wav" be default ya',
    'exists su name audit manifest file ob filename "manifest.pya" be default ya'
  ].join("\n"));

  const request = readAuditRequest(payload, { baseDirectory: "/tmp/example" });
  assert.equal(request.operation, "prepare");
  assert.deepEqual(request.selectedCutIds, [2, 4]);
  assert.equal(request.audioFile, "/tmp/example/source.wav");
  assert.equal(request.analysisPadSeconds, 0.5);
  assert.equal(request.gapSeconds, 0.9);
});

test("audit scope supports every source cut without a hardcoded ID vector", async () => {
  const payload = await pyaTextToJson([
    'exists su name audit operation ob text "prepare" be default ya',
    'exists su name audit scope ob text "all" be default ya',
    'exists su name audit audio file ob filename "source.wav" be default ya',
    'exists su name audit cuts file ob filename "cuts.series.pya" be default ya',
    'exists su name audit montage file ob filename "selected.wav" be default ya',
    'exists su name audit manifest file ob filename "manifest.pya" be default ya'
  ].join("\n"));
  const request = readAuditRequest(payload, { baseDirectory: "/tmp/example" });
  assert.equal(request.scope, "all");
  assert.deepEqual(request.selectedCutIds, []);
});

test("audit request rejects nonpositive ASR chunks and invalid DSP hops", async () => {
  const payload = await pyaTextToJson([
    'exists su name audit operation ob text "prepare" be default ya',
    'exists su name audit scope ob text "all" be default ya',
    'exists su name audit audio file ob filename "source.wav" be default ya',
    'exists su name audit cuts file ob filename "cuts.series.pya" be default ya',
    'exists su name audit montage file ob filename "selected.wav" be default ya',
    'exists su name audit manifest file ob filename "manifest.pya" be default ya',
    "exists su name audit ASR chunk max seconds ob num 0 be default ya",
    "exists su name audit activity frame milliseconds ob num 20 be default ya",
    "exists su name audit activity hop milliseconds ob num 30 be default ya"
  ].join("\n"));
  assert.throws(() => readAuditRequest(payload, { baseDirectory: "/tmp/example" }), /ASR chunk max seconds must be positive/u);
});

test("unmatched vocal ASR words become reviewable draft cuts", () => {
  const result = discoverUnmatchedLyricCuts({
    cuts: [
      { index: 2, name: "cut 002", since: 1, until: 2, obText: "hello world" },
      { index: 8, name: "cut 008", since: 6, until: 7, obText: "good night" }
    ],
    segments: [
      { start: 1.2, end: 1.35, text: "hello" },
      { start: 1.5, end: 1.72, text: "world" },
      { start: 3.1, end: 3.25, text: "Sing" },
      { start: 3.3, end: 3.42, text: "a" },
      { start: 3.48, end: 3.8, text: "song" },
      { start: 6.2, end: 6.32, text: "good" },
      { start: 6.5, end: 6.75, text: "night" }
    ],
    activitySegments: [{ start: 3.0, end: 3.9, label: "vocal-likely" }],
    audioDuration: 10,
    maxGapSeconds: 0.5,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15
  });

  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].cut.index, 9);
  assert.equal(result.proposals[0].cut.obText, "Sing a song");
  assert.ok(Math.abs(result.proposals[0].cut.since - 3.0) < 1e-9);
  assert.ok(Math.abs(result.proposals[0].cut.until - 3.95) < 1e-9);
  assert.equal(result.proposals[0].status, "review");
});

test("global repeated lyrics align to the closest source-time prior", () => {
  const result = alignTimedTokens([
    { token: "stay", since: 1, until: 2 },
    { token: "stay", since: 7, until: 8 }
  ], [{ token: "stay", start: 7.2, end: 7.4 }]);
  assert.equal(result.matched.length, 1);
  assert.equal(result.matched[0].expectedIndex, 1);
  assert.equal(result.missing[0].expectedIndex, 0);
  assert.equal(result.ambiguous, false);
});

test("global repeated-lyric ties are marked ambiguous", () => {
  const result = alignTimedTokens([
    { token: "stay", since: 1, until: 2 },
    { token: "stay", since: 7, until: 8 }
  ], [{ token: "stay", start: 4.4, end: 4.6 }]);
  assert.equal(result.ambiguous, true);
});

test("isolated unmatched tokens remain report-only without corroboration", () => {
  const result = discoverUnmatchedLyricCuts({
    cuts: [{ index: 4, since: 1, until: 2, obText: "hello world" }],
    segments: [
      { start: 1.2, end: 1.35, text: "hello" },
      { start: 1.5, end: 1.7, text: "world" },
      { start: 4.1, end: 4.2, text: "oh" }
    ],
    activitySegments: [{ start: 4, end: 4.3, label: "uncertain" }],
    audioDuration: 8
  });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].cut, null);
  assert.match(result.proposals[0].candidateIssue, /isolated unmatched token/u);
});

test("ASR words in near-silence do not become missing-cut drafts", () => {
  const result = discoverUnmatchedLyricCuts({
    cuts: [{ index: 4, since: 1, until: 2, obText: "hello world" }],
    segments: [
      { start: 1.2, end: 1.35, text: "hello" },
      { start: 1.5, end: 1.7, text: "world" },
      { start: 4.1, end: 4.2, text: "sing" },
      { start: 4.3, end: 4.45, text: "again" }
    ],
    activitySegments: [{ start: 4, end: 4.6, label: "near-silence" }],
    audioDuration: 8
  });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].cut, null);
  assert.match(result.proposals[0].candidateIssue, /non-silent audio evidence/u);
});

test("Claudia example request is parser-readable and selects every cut", async () => {
  const requestFile = path.resolve("examples/pyash/music-video-claudia-clip-timing-audit-request.pya");
  const payload = await pyaFileToJson(requestFile);
  const request = readAuditRequest(payload);
  assert.equal(request.operation, "prepare");
  assert.equal(request.scope, "all");
  assert.deepEqual(request.selectedCutIds, []);
  assert.match(request.cutsFile, /lyric-cuts\.series\.pya$/u);
  assert.match(request.audioFile, /audio\.wav$/u);
  assert.match(request.fullTrackAsrFile, /full-track\.srt$/u);
  assert.match(request.hearBatchFile, /hear-batch\.pya$/u);
  assert.equal(request.montageFile, "");
});

test("selected cut ID parsing rejects zero and deduplicates", () => {
  assert.deepEqual(parseSelectedCutIds("4, 2 4"), [4, 2]);
  assert.throws(() => parseSelectedCutIds([0]), /invalid selected cut id 0/u);
  assert.throws(() => parseSelectedCutIds(true), /invalid selected cut IDs/u);
  assert.throws(() => parseSelectedCutIds("2.5"), /invalid selected cut id/u);
});

test("zero padding and montage gap are valid explicit settings", async () => {
  const payload = await pyaTextToJson([
    'exists su name audit operation ob text "prepare" be default ya',
    'exists su name audit audio file ob filename "source.wav" be default ya',
    'exists su name audit cuts file ob filename "cuts.srt" be default ya',
    "exists su name audit selected cut ids ob ve num 1 be vector ya",
    'exists su name audit montage file ob filename "selected.wav" be default ya',
    'exists su name audit manifest file ob filename "manifest.pya" be default ya',
    "exists su name audit padding seconds ob num 0 be default ya",
    "exists su name audit gap seconds ob num 0 be default ya"
  ].join("\n"));
  const request = readAuditRequest(payload, { baseDirectory: "/tmp/example" });
  assert.equal(request.analysisPadSeconds, 0);
  assert.equal(request.gapSeconds, 0);
});

test("token alignment identifies missing, extra, and substituted words", () => {
  const missing = alignTokens(["i", "am", "ready"], ["i", "ready"]);
  assert.deepEqual(missing.missing.map((row) => row.expected), ["am"]);
  assert.equal(missing.exact, false);

  const extra = alignTokens(["i", "am"], ["i", "really", "am"]);
  assert.deepEqual(extra.extra.map((row) => row.actual), ["really"]);

  const substitution = alignTokens(["i", "am"], ["i", "was"]);
  assert.deepEqual(substitution.substitutions.map((row) => [row.expected, row.actual]), [["am", "was"]]);
});

test("cut timing analysis flags speech outside the cue and suggests review only for clean word timestamps", () => {
  const result = analyzeCutTiming({
    cut: { index: 2, name: "cut 002", since: 3, until: 4, obText: "ready now" },
    transcript: "ready now",
    windowStart: 2.6,
    audioDuration: 10,
    segments: [
      { start: 0.2, end: 0.4, text: "ready" },
      { start: 0.5, end: 0.7, text: "now" }
    ],
    previousCut: { index: 1, since: 1, until: 2 },
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15
  });
  assert.equal(result.alignment.exact, true);
  assert.ok(result.flags.includes("speech-spills-before-cut"));
  assert.ok(Math.abs(result.candidate.since - 2.7) < 1e-9);
  assert.ok(Math.abs(result.candidate.until - 3.45) < 1e-9);
  assert.equal(result.status, "review");
});

test("phrase-level ASR timestamps never produce an exact edit suggestion", () => {
  const result = analyzeCutTiming({
    cut: { index: 1, name: "cut 001", since: 1, until: 2, obText: "we are one" },
    transcript: "we are one",
    windowStart: 0.5,
    audioDuration: 10,
    segments: [{ start: 0.55, end: 1.35, text: "We are one" }]
  });
  assert.equal(result.alignment.exact, true);
  assert.equal(result.candidate, null);
  assert.ok(result.flags.includes("timestamps-coarser-than-word-level"));
});

test("padded context words are reported separately from cut alignment", () => {
  const result = analyzeCutTiming({
    cut: { index: 1, name: "cut 001", since: 1, until: 2, obText: "we are one" },
    transcript: "near we are one next",
    audioDuration: 10,
    segments: [
      { start: 0.2, end: 0.4, text: "near" },
      { start: 1.1, end: 1.2, text: "we" },
      { start: 1.3, end: 1.4, text: "are" },
      { start: 1.5, end: 1.6, text: "one" },
      { start: 2.2, end: 2.4, text: "next" }
    ]
  });
  assert.equal(result.alignment.exact, true);
  assert.deepEqual(result.contextBefore, ["near"]);
  assert.deepEqual(result.contextAfter, ["next"]);
  assert.equal(result.speechStartSeconds, 1.1);
  assert.equal(result.speechEndSeconds, 1.6);
  assert.ok(result.candidate);
});

test("ambiguous per-cut ASR timing blocks candidate intervals", () => {
  const result = analyzeCutTiming({
    cut: { index: 1, name: "cut 001", since: 1, until: 2, obText: "we are one" },
    transcript: "we are one",
    audioDuration: 10,
    segments: [
      { start: 1.1, end: 1.2, text: "we" },
      { start: 1.3, end: 1.4, text: "are" },
      { start: 1.5, end: 1.6, text: "one" }
    ],
    extraFlags: ["asr-timestamp-outside-source-window"]
  });
  assert.equal(result.alignment.exact, true);
  assert.equal(result.candidate, null);
  assert.ok(result.flags.includes("asr-timestamp-outside-source-window"));
});

test("candidate interval is withheld when it reaches a neighboring cut", () => {
  const result = analyzeCutTiming({
    cut: { index: 1, name: "cut 001", since: 1, until: 2, obText: "we are one" },
    transcript: "we are one",
    windowStart: 0.5,
    audioDuration: 10,
    segments: [
      { start: 0.6, end: 0.8, text: "we" },
      { start: 1.0, end: 1.2, text: "are" },
      { start: 1.4, end: 1.7, text: "one" }
    ],
    nextCut: { index: 2, since: 1.8, until: 3 }
  });
  assert.equal(result.alignment.exact, true);
  assert.equal(result.candidate, null);
  assert.ok(result.flags.includes("candidate-boundary-conflict"));
});

test("candidate-series reconciliation withholds overlapping proposals", () => {
  const results = [1, 2, 3, 4].map((cutId) => ({
    cutId,
    status: "likely-fit",
    flags: [],
    recommendation: "review candidate",
    candidateIssue: "",
    candidate: cutId === 1 ? { since: 1.6, until: 5 }
      : cutId === 2 ? { since: 2.3, until: 2.8 }
        : cutId === 3 ? { since: 4, until: 4.5 }
          : { since: 6, until: 7 }
  }));
  const reconciled = reconcileCandidateIntervals(results, 0.04);
  assert.equal(reconciled[0].candidate, null);
  assert.equal(reconciled[1].candidate, null);
  assert.ok(reconciled[0].flags.includes("candidate-boundary-conflict"));
  assert.ok(reconciled[1].flags.includes("candidate-boundary-conflict"));
  assert.equal(reconciled[2].candidate, null);
  assert.deepEqual(reconciled[3].candidate, { since: 6, until: 7 });
});

test("preparation extracts only selected clips and writes a parser-readable manifest", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "captions.srt");
  const montageFile = path.join(directory, "selected.wav");
  const manifestFile = path.join(directory, "selected.series.pya");
  const reportRequestFile = path.join(directory, "report-request.pya");
  const fullTrackAsrFile = path.join(directory, "full-track.srt");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  const missingCutProposalsFile = path.join(directory, "missing-cuts.pya");
  const reportFile = path.join(directory, "report.pya");
  const clipDirectory = path.join(directory, "clips");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceCaptions);

  const extracted = [];
  const result = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory,
    montageFile,
    manifestFile,
    reportRequestFile,
    fullTrackAsrFile,
    transcriptManifestFile,
    activityReportFile,
    missingCutProposalsFile,
    reportFile,
    candidateCaptionsFile: "",
    candidateCutsFile: "",
    leadInSeconds: 0.12,
    tailOutSeconds: 0.18,
    silenceToleranceSeconds: 0.75,
    boundaryToleranceSeconds: 0.04
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ inputPath, outputPath, startSeconds, durationSeconds }) => {
      extracted.push({ inputPath, outputPath, startSeconds, durationSeconds });
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, Buffer.alloc(64));
    },
    concatAudioFiles: async ({ clips, outputFile }) => {
      assert.equal(clips.length, 1);
      await fs.writeFile(outputFile, Buffer.from("prepared-audio"));
    },
    ...activityAdapters(activityFixture("near-silence", 10))
  });

  assert.equal(result.clips.length, 1);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].startSeconds, 2.6);
  assert.ok(Math.abs(extracted[0].durationSeconds - 1.8) < 1e-9);
  const manifest = await pyaFileToJson(manifestFile);
  assert.equal(manifest.index["audit prepared selected cut ids"].raw.ob.ve.values[0], 2);
  assert.equal(manifest.index["audit prepared cut 002 expected lyric"].ob, "ready now");
  assert.equal(manifest.index["audit prepared cut 002 ASR transcript file"].ob, path.join(path.dirname(manifestFile), "transcripts", path.basename(result.clips[0].clipFile, ".wav") + ".srt"));
  assert.equal(manifest.index["audit prepared cut 002 source start seconds"].ob, 3);
  const reportRequest = await pyaFileToJson(reportRequestFile);
  assert.equal(reportRequest.index["audit operation"].ob, "report");
  const parsedReportRequest = readAuditRequest(reportRequest);
  assert.equal(parsedReportRequest.activityReportFile, activityReportFile);
  assert.match(reportRequest.index["audit full track ASR captions file"].ob, /full-track-[a-f0-9]{10}\.srt$/u);
  assert.ok(reportRequest.index["audit transcript manifest file"].ob.endsWith("transcript-manifest.pya"));
  const hearBatch = await fs.readFile(path.join(path.dirname(manifestFile), "hear-batch.pya"), "utf8");
  assert.match(hearBatch, /from filename ".*source\.wav" become wo srt to filename .*full-track-[a-f0-9]{10}\.srt/u);
  assert.match(hearBatch, /hear backend default ob text "qwen"/u);
  assert.match(hearBatch, /transcripts.*\.srt/u);
});

test("all-scope preparation extracts every source lyric cut", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const montageFile = path.join(directory, "all.wav");
  const manifestFile = path.join(directory, "all.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const extracted = [];

  const result = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    scope: "all",
    selectedCutIds: [],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    manifestFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath, startSeconds, durationSeconds }) => {
      extracted.push({ startSeconds, durationSeconds });
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, Buffer.alloc(64));
    },
    concatAudioFiles: async () => assert.fail("montage must remain optional for all-cut ASR")
  });

  assert.deepEqual(result.selectedCutIds, [1, 2]);
  assert.equal(extracted.length, 2);
  assert.deepEqual(result.clips.map((clip) => clip.cut.index), [1, 2]);
  assert.equal(result.montageFile, "");
  await assert.rejects(() => fs.stat(montageFile), { code: "ENOENT" });
});

test("preparation rejects nonexistent selected IDs before probing or extracting", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.srt");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceCaptions);
  let probed = false;
  await assert.rejects(() => prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [99],
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile: path.join(directory, "manifest.pya")
  }, {
    probeAudioDurationSeconds: async () => { probed = true; return 10; }
  }), /selected cut ids not found: 99/u);
  assert.equal(probed, false);
});

test("preparation rejects duplicate source cut IDs before extracting", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "duplicate.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, [
    "su name lyric cuts be series def",
    'su name cut 001 since num 1 until num 2 ob text "first" ya',
    'su name cut 001 since num 3 until num 4 ob text "duplicate" ya',
    "prah"
  ].join("\n"));
  let probed = false;
  await assert.rejects(() => prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [1],
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile: path.join(directory, "manifest.pya")
  }, {
    probeAudioDurationSeconds: async () => { probed = true; return 10; }
  }), /duplicate source cut ID 1/u);
  assert.equal(probed, false);
});

test("preparation rejects negative source cut intervals", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "negative.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, [
    "su name lyric cuts be series def",
    'su name cut 001 since num -0.5 until num 1 ob text "first" ya',
    "prah"
  ].join("\n"));
  let probed = false;
  await assert.rejects(() => prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [1],
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile: path.join(directory, "manifest.pya")
  }, {
    probeAudioDurationSeconds: async () => { probed = true; return 10; }
  }), /invalid interval for source cut 1/u);
  assert.equal(probed, false);
});

test("preparation rejects output paths that alias source media", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.srt");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceCaptions);
  let probed = false;
  await assert.rejects(() => prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [1],
    clipDirectory: path.join(directory, "clips"),
    montageFile: audioFile,
    manifestFile: path.join(directory, "manifest.pya")
  }, {
    probeAudioDurationSeconds: async () => { probed = true; return 10; }
  }), /montage output path aliases source audio/u);
  assert.equal(probed, false);
  assert.equal((await fs.readFile(audioFile)).toString(), "fake-source-audio");
});

test("partial cached extracts are rejected and rendered again", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.srt");
  const clipDirectory = path.join(directory, "clips");
  const request = {
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory,
    montageFile: path.join(directory, "selected.wav"),
    manifestFile: path.join(directory, "manifest.pya")
  };
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceCaptions);
  let renderCount = 0;
  const adapters = {
    probeAudioDurationSeconds: async (filename) => {
      if (filename === audioFile) return 10;
      return filename.includes(".tmp-") ? 1.8 : NaN;
    },
    renderAudioChunk: async ({ outputPath }) => {
      renderCount += 1;
      await fs.writeFile(outputPath, Buffer.alloc(64));
    },
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio"))
  };
  const first = await prepareSelectedAudio(request, adapters);
  await fs.writeFile(first.clips[0].clipFile, Buffer.alloc(100));
  await prepareSelectedAudio(request, adapters);
  assert.equal(renderCount, 2);
  assert.deepEqual((await fs.readdir(clipDirectory)).filter((name) => name.includes(".tmp-")), []);
});

test("report aligns local SRTs, drafts omitted lyrics, and seals transcript hashes", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const montageFile = path.join(directory, "selected.wav");
  const manifestFile = path.join(directory, "selected.series.pya");
  const clipDirectory = path.join(directory, "clips");
  const fullTrackAsrBase = path.join(directory, "full-track.srt");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  const missingCutProposalsFile = path.join(directory, "missing-cuts.series.pya");
  const reportFile = path.join(directory, "audit-report.pya");
  const candidateCaptionsFile = path.join(directory, "candidate.srt");
  const candidateCutsFile = path.join(directory, "candidate.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const sourceAudioSnapshot = await fs.readFile(audioFile);
  const sourceCutsSnapshot = await fs.readFile(cutsFile);

  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory,
    montageFile,
    manifestFile,
    fullTrackAsrFile: fullTrackAsrBase,
    transcriptManifestFile,
    activityReportFile,
    missingCutProposalsFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => {
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, Buffer.alloc(64));
    },
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio")),
    ...activityAdapters(activityFixture("vocal-likely", 10))
  });
  await fs.writeFile(prepared.fullTrackAsrFile, [
    "1\n00:00:01,200 --> 00:00:01,400\nI\n",
    "2\n00:00:01,500 --> 00:00:01,700\nam\n",
    "3\n00:00:03,050 --> 00:00:03,200\nready\n",
    "4\n00:00:03,300 --> 00:00:03,500\nnow\n",
    "5\n00:00:05,100 --> 00:00:05,250\nSing\n",
    "6\n00:00:05,300 --> 00:00:05,400\na\n",
    "7\n00:00:05,450 --> 00:00:05,700\nsong\n"
  ].join("\n"));
  await fs.writeFile(prepared.clips[0].transcriptFile, [
    "1\n00:00:00,200 --> 00:00:00,400\nready\n",
    "2\n00:00:00,500 --> 00:00:00,700\nnow\n"
  ].join("\n"));

  const result = await reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    missingCutProposalsFile,
    reportFile,
    candidateCaptionsFile,
    candidateCutsFile,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15,
    silenceToleranceSeconds: 0.75,
    boundaryToleranceSeconds: 0.04
  });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].alignment.exact, true);
  assert.ok(result.results[0].flags.includes("speech-spills-before-cut"));
  assert.ok(Math.abs(result.results[0].segments[0].start - 2.8) < 1e-9);
  assert.equal(result.missingProposals.length, 1);
  assert.equal(result.missingProposals[0].text, "Sing a song");
  assert.equal(result.missingProposals[0].cut.index, 3);
  assert.equal(result.candidateCount, 2);
  assert.equal((await pyaFileToJson(reportFile)).index["audit cut 002 expected lyric"].ob, "ready now");
  assert.match(await fs.readFile(candidateCaptionsFile, "utf8"), /00:00:02,700 --> 00:00:03,450/u);
  assert.match(await fs.readFile(candidateCutsFile, "utf8"), /candidate lyric cuts from timing audit/u);
  const drafts = await pyaFileToJson(missingCutProposalsFile);
  assert.equal(drafts.index["audit missing cut proposal count"].ob, 1);
  assert.equal(drafts.index["audit missing cut proposal 001 draft ASR text"].ob, "Sing a song");
  assert.equal(drafts.index["audit missing cut proposal 001 proposed cut id"].ob, 3);
  assert.equal((await pyaFileToJson(transcriptManifestFile)).index["audit transcript manifest status"].ob, "sealed");
  assert.deepEqual(await fs.readFile(audioFile), sourceAudioSnapshot);
  assert.deepEqual(await fs.readFile(cutsFile), sourceCutsSnapshot);
  await fs.writeFile(prepared.clips[0].transcriptFile, "1\n00:00:00,200 --> 00:00:00,400\nchanged\n");
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    missingCutProposalsFile,
    reportFile,
    candidateCaptionsFile,
    candidateCutsFile
  }), /changed after sealing/u);
});

test("empty ASR keeps instrumental and silence spans unassigned", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "manifest.pya");
  const fullTrackAsrBase = path.join(directory, "full-track.srt");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  const missingCutProposalsFile = path.join(directory, "missing-cuts.pya");
  const reportFile = path.join(directory, "report.pya");
  const candidateCaptionsFile = path.join(directory, "candidate.srt");
  const candidateCutsFile = path.join(directory, "candidate.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const activity = {
    ...activityFixture("near-silence", 10),
    frameCount: 3,
    spans: [
      { start: 0, end: 1, label: "near-silence", rmsDbfs: -80, pitchHz: 0, periodicity: 0, voiceScore: 0, spectralPeakCount: 0 },
      { start: 1, end: 2.5, label: "music/no-vocal-likely", rmsDbfs: -20, pitchHz: 220, periodicity: 0.9, voiceScore: 0.1, spectralPeakCount: 2 },
      { start: 2.5, end: 10, label: "uncertain", rmsDbfs: -25, pitchHz: 180, periodicity: 0.6, voiceScore: 0.2, spectralPeakCount: 2 }
    ]
  };
  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile,
    fullTrackAsrFile: fullTrackAsrBase,
    transcriptManifestFile,
    activityReportFile,
    missingCutProposalsFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio")),
    ...activityAdapters(activity)
  });
  await fs.writeFile(prepared.fullTrackAsrFile, "");
  await fs.writeFile(prepared.clips[0].transcriptFile, "");
  const result = await reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    missingCutProposalsFile,
    reportFile,
    candidateCaptionsFile,
    candidateCutsFile
  });
  assert.equal(result.missingProposals.length, 0);
  assert.equal(result.candidateCount, 0);
  assert.equal((await pyaFileToJson(missingCutProposalsFile)).index["audit missing cut proposal count"].ob, 0);
  assert.match(await fs.readFile(candidateCaptionsFile, "utf8"), /00:00:03,000 --> 00:00:04,000/u);
  const report = await pyaFileToJson(reportFile);
  assert.equal(report.index["audit activity span 001 class"].ob, "near-silence");
  assert.equal(report.index["audit activity span 002 class"].ob, "music/no-vocal-likely");
  assert.equal(report.index["audit activity span 002 unassigned no-ASR interval"].ob, "true");
  assert.equal(report.index["audit activity span 003 class"].ob, "uncertain");
});

test("report rejects activity data changed after preparation", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "manifest.pya");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: path.join(directory, "full-track.srt"),
    activityReportFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async () => {},
    ...activityAdapters(activityFixture("vocal-likely", 10))
  });
  await fs.writeFile(prepared.fullTrackAsrFile, "");
  await fs.writeFile(prepared.clips[0].transcriptFile, "");
  await fs.appendFile(activityReportFile, "\n");
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    reportFile: path.join(directory, "report.pya")
  }), /activity report changed after preparation/u);
});

test("report rejects source audio or cuts changed after preparation", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "selected.series.pya");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  const reportFile = path.join(directory, "audit-report.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: path.join(directory, "full-track.srt"),
    activityReportFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio")),
    ...activityAdapters(activityFixture("vocal-likely", 10))
  });
  await fs.writeFile(cutsFile, sourceItinerary.replace("ready now", "changed now"));
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    reportFile,
    candidateCaptionsFile: path.join(directory, "candidate.srt"),
    candidateCutsFile: path.join(directory, "candidate.series.pya")
  }), /source audio or cut series changed after preparation/u);
  await assert.rejects(() => fs.access(reportFile), { code: "ENOENT" });
});

test("report rejects candidate output aliases without overwriting full-track ASR", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "selected.series.pya");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: path.join(directory, "full-track.srt"),
    activityReportFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio")),
    ...activityAdapters(activityFixture("vocal-likely", 10))
  });
  const originalAsr = "1\n00:00:00,200 --> 00:00:00,400\nready\n";
  await fs.writeFile(prepared.fullTrackAsrFile, originalAsr);
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    transcriptManifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    reportFile: path.join(directory, "audit-report.pya"),
    candidateCaptionsFile: prepared.fullTrackAsrFile,
    candidateCutsFile: path.join(directory, "candidate.series.pya")
  }), /candidate captions output path aliases full-track ASR captions/u);
  assert.equal(await fs.readFile(prepared.fullTrackAsrFile, "utf8"), originalAsr);
});

test("retimeCutsFromAsr re-times cuts to matched full-track ASR tokens", () => {
  const cuts = [
    { index: 1, since: 1.0, until: 2.0, obText: "I am" },
    { index: 2, since: 3.0, until: 4.0, obText: "ready now" }
  ];
  const segments = [
    { start: 1.2, end: 1.4, text: "I" },
    { start: 1.5, end: 1.7, text: "am" },
    { start: 3.05, end: 3.2, text: "ready" },
    { start: 3.3, end: 3.5, text: "now" }
  ];
  const result = retimeCutsFromAsr({ cuts, segments, audioDuration: 10, leadInSeconds: 0.1, tailOutSeconds: 0.15 });
  assert.equal(result.retimed.length, 2);
  assert.equal(result.retimed[0].status, "retimed");
  assert.ok(Math.abs(result.retimed[0].since - 1.1) < 1e-9);
  assert.ok(Math.abs(result.retimed[0].until - 1.85) < 1e-9);
  assert.equal(result.retimed[1].status, "retimed");
  assert.ok(Math.abs(result.retimed[1].since - 2.95) < 1e-9);
  assert.ok(Math.abs(result.retimed[1].until - 3.65) < 1e-9);
});

test("retimeCutsFromAsr keeps unmatched cuts at original timing", () => {
  const cuts = [{ index: 1, since: 5.0, until: 6.0, obText: "missing words" }];
  const segments = [{ start: 1.2, end: 1.4, text: "I" }];
  const result = retimeCutsFromAsr({ cuts, segments, audioDuration: 10 });
  assert.equal(result.retimed[0].status, "unverified");
  assert.equal(result.retimed[0].since, 5.0);
  assert.equal(result.retimed[0].until, 6.0);
});

test("recutFromAsrPhrases partitions at pauses and splits dense runs by word count", () => {
  const segments = [
    { start: 1.0, end: 1.2, text: "I" },
    { start: 1.3, end: 1.5, text: "am" },
    { start: 2.0, end: 2.15, text: "w0" },
    { start: 2.2, end: 2.35, text: "w1" },
    { start: 2.4, end: 2.55, text: "w2" },
    { start: 2.6, end: 2.75, text: "w3" },
    { start: 2.8, end: 2.95, text: "w4" },
    { start: 3.0, end: 3.15, text: "w5" },
    { start: 3.2, end: 3.35, text: "w6" },
    { start: 3.4, end: 3.55, text: "w7" },
    { start: 3.6, end: 3.75, text: "w8" },
    { start: 3.8, end: 3.95, text: "w9" },
    { start: 4.0, end: 4.15, text: "w10" },
    { start: 4.2, end: 4.35, text: "w11" },
    { start: 4.4, end: 4.55, text: "w12" },
    { start: 4.6, end: 4.75, text: "w13" },
    { start: 4.8, end: 4.95, text: "w14" }
  ];
  const result = recutFromAsrPhrases({ segments, originalCuts: [], audioDuration: 10, maxWordsPerPhrase: 8 });
  assert.equal(result.cuts.length, 3);
  assert.equal(result.cuts[0].obText, "I am");
  assert.equal(result.cuts[1].obText.split(/\s+/).length, 8);
  assert.equal(result.cuts[2].obText.split(/\s+/).length, 7);
});

test("recutFromAsrPhrases keeps a sustained note as a single cut", () => {
  const segments = [
    { start: 1.0, end: 6.0, text: "Love" },
    { start: 6.5, end: 7.0, text: "light" }
  ];
  const result = recutFromAsrPhrases({ segments, originalCuts: [], audioDuration: 10 });
  assert.equal(result.cuts.length, 2);
  assert.equal(result.cuts[0].obText, "Love");
  assert.equal(result.cuts[1].obText, "light");
});

test("recutFromAsrPhrases correlates phrase text to the matching original lyric", () => {
  const segments = [
    { start: 1.0, end: 1.2, text: "love" },
    { start: 1.3, end: 1.5, text: "creates" },
    { start: 1.6, end: 1.8, text: "and" },
    { start: 1.9, end: 2.1, text: "love" },
    { start: 2.2, end: 2.4, text: "devours" }
  ];
  const originalCuts = [{ index: 1, since: 0.9, until: 2.5, obText: "Love creates and love devours" }];
  const result = recutFromAsrPhrases({ segments, originalCuts, audioDuration: 10 });
  assert.equal(result.cuts.length, 1);
  assert.equal(result.cuts[0].obText, "Love creates and love devours");
  assert.equal(result.cuts[0].source, "recut-correlated");
});

test("recutFromAlignedLyrics re-times each cut to its matched ASR span", () => {
  const originalCuts = [
    { index: 1, since: 10.0, until: 12.0, obText: "I am unity" },
    { index: 2, since: 13.0, until: 15.0, obText: "love light" }
  ];
  // ASR hears the words well before the stale original windows.
  const segments = [
    { start: 5.0, end: 5.2, text: "I" },
    { start: 5.3, end: 5.5, text: "am" },
    { start: 5.6, end: 6.0, text: "unity" },
    { start: 8.0, end: 8.4, text: "love" },
    { start: 8.5, end: 8.9, text: "light" }
  ];
  const result = recutFromAlignedLyrics({ originalCuts, segments, audioDuration: 20 });
  assert.equal(result.cuts.length, 2);
  assert.equal(result.cuts[0].since, 5.0);
  assert.equal(result.cuts[0].until, 6.0);
  assert.equal(result.cuts[0].status, "recut");
  assert.equal(result.cuts[1].since, 8.0);
  assert.equal(result.cuts[1].until, 8.9);
  assert.equal(result.cuts[1].status, "recut");
});

test("recutFromAlignedLyrics keeps an unmatched cut at its original window", () => {
  const originalCuts = [
    { index: 1, since: 10.0, until: 12.0, obText: "I am unity" },
    { index: 2, since: 13.0, until: 15.0, obText: "never sung here" }
  ];
  const segments = [
    { start: 5.0, end: 5.2, text: "I" },
    { start: 5.3, end: 5.5, text: "am" },
    { start: 5.6, end: 6.0, text: "unity" }
  ];
  const result = recutFromAlignedLyrics({ originalCuts, segments, audioDuration: 20 });
  assert.equal(result.cuts.length, 2);
  const unmatched = result.cuts.find((cut) => cut.index === 2);
  assert.equal(unmatched.status, "unmatched");
  assert.equal(unmatched.since, 13.0);
  assert.equal(unmatched.until, 15.0);
});

test("recutFromAlignedLyrics keeps a weakly-matched cut at its original window", () => {
  const originalCuts = [
    { index: 1, since: 182.4, until: 185.2, obText: "I am unity, I am infinity" },
    { index: 2, since: 186.0, until: 188.6, obText: "The stars attend my shoulders" }
  ];
  // The ASR dropped the sung phrase and only caught the single tail word, so the matched span is a
  // 0.04s sliver far below the source window. A weak match must not collapse the cut onto it.
  const segments = [
    { start: 188.38, end: 188.42, text: "infinity" },
    { start: 188.7, end: 189.1, text: "stars" },
    { start: 189.1, end: 190.0, text: "attend" }
  ];
  const result = recutFromAlignedLyrics({ originalCuts, segments, audioDuration: 200 });
  const weak = result.cuts.find((cut) => cut.index === 1);
  assert.equal(weak.status, "unmatched");
  assert.equal(weak.since, 182.4);
  assert.equal(weak.until, 185.2);
});

test("recutFromAlignedLyrics re-times a repeated chorus line to its later occurrence", () => {
  const originalCuts = [
    { index: 1, since: 70.0, until: 76.0, obText: "I am unity, I am infinity" },
    { index: 2, since: 76.0, until: 82.0, obText: "One original thought in the palm of my hand" }
  ];
  // The same chorus phrase is sung twice. The first occurrence (60s) must not claim the cut whose
  // source window sits at 70s; the aligner's cut-time prior should prefer the later occurrence.
  const segments = [
    { start: 60.0, end: 60.3, text: "I" },
    { start: 60.3, end: 60.6, text: "am" },
    { start: 60.6, end: 61.0, text: "unity" },
    { start: 61.0, end: 61.3, text: "I" },
    { start: 61.3, end: 61.6, text: "am" },
    { start: 61.6, end: 62.0, text: "infinity" },
    { start: 70.0, end: 70.3, text: "I" },
    { start: 70.3, end: 70.6, text: "am" },
    { start: 70.6, end: 71.0, text: "unity" },
    { start: 71.0, end: 71.3, text: "I" },
    { start: 71.3, end: 71.6, text: "am" },
    { start: 71.6, end: 72.0, text: "infinity" },
    { start: 76.0, end: 76.4, text: "One" },
    { start: 76.4, end: 76.8, text: "original" }
  ];
  const result = recutFromAlignedLyrics({ originalCuts, segments, audioDuration: 90 });
  const cut1 = result.cuts.find((cut) => cut.index === 1);
  assert.equal(cut1.since, 70.0);
  assert.equal(cut1.until, 72.0);
});

test("mergeAsrPreferOffsetAtBoundaries trusts the offset pass at baseline seams and drops misplaced baseline slivers", () => {
  // Baseline chunk seam at 15s. The baseline mis-times "everywhere" as a late 0.04s sliver; the
  // offset pass (audio shifted so the word lands mid-chunk) places it correctly at 14.5. The merge
  // keeps the offset timing, drops the baseline's stray sliver copy, and leaves non-seam baseline
  // words ("you") untouched.
  const baselineSegments = [
    { start: 13.0, end: 13.5, text: "remains" },
    { start: 19.5, end: 19.54, text: "everywhere" },
    { start: 20.0, end: 20.5, text: "you" }
  ];
  const offsetSegments = [
    { start: 24.0, end: 24.5, text: "remains" },
    { start: 24.5, end: 25.1, text: "everywhere" },
    { start: 30.0, end: 30.5, text: "you" }
  ];
  const merged = mergeAsrPreferOffsetAtBoundaries({
    baselineSegments,
    offsetSegments,
    offsetShiftSeconds: -10,
    seamSeconds: 15,
    windowSeconds: 3
  });
  const everywhere = merged.filter((segment) => segment.text === "everywhere");
  assert.equal(everywhere.length, 1);
  assert.equal(everywhere[0].start, 14.5);
  assert.ok(merged.some((segment) => segment.text === "you" && segment.start === 20.0));
});

test("recutFromAlignedLyrics merges a lead-in fragment into the next cut", () => {
  const originalCuts = [
    { index: 1, since: 10.0, until: 10.5, obText: "I am" },
    { index: 2, since: 10.5, until: 12.0, obText: "I am what I see" }
  ];
  const segments = [
    { start: 10.0, end: 10.5, text: "I am" },
    { start: 10.5, end: 12.0, text: "I am what I see" }
  ];
  const result = recutFromAlignedLyrics({ originalCuts, segments, audioDuration: 20 });
  // Cut 1 "I am" is a lead-in fragment; cut 2 already starts with "I am", so they merge.
  assert.equal(result.cuts.length, 1);
  assert.equal(result.cuts[0].obText, "I am what I see");
  assert.equal(result.cuts[0].since, 10.0);
});

test("recoverUncoveredLyricRuns proposes only vocal-backed gap runs", () => {
  const retimedCuts = [
    { index: 1, since: 1.1, until: 1.85 },
    { index: 2, since: 2.95, until: 3.65 }
  ];
  const segments = [
    { start: 5.1, end: 5.2, text: "Sing" },
    { start: 5.3, end: 5.4, text: "a" },
    { start: 5.45, end: 5.7, text: "song" }
  ];
  const recovered = recoverUncoveredLyricRuns({
    retimedCuts,
    segments,
    activitySegments: activityFixture("vocal-likely", 10).spans,
    audioDuration: 10,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15,
    startIndex: 2
  });
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].obText, "Sing a song");
  assert.equal(recovered[0].index, 3);
  assert.ok(Math.abs(recovered[0].since - 5.0) < 1e-9);
  assert.ok(Math.abs(recovered[0].until - 5.85) < 1e-9);
});

test("recoverUncoveredLyricRuns ignores runs inside existing cuts", () => {
  const retimedCuts = [{ index: 1, since: 1.0, until: 6.0 }];
  const segments = [{ start: 2.0, end: 2.2, text: "inside" }];
  const recovered = recoverUncoveredLyricRuns({
    retimedCuts,
    segments,
    activitySegments: activityFixture("vocal-likely", 10).spans,
    audioDuration: 10,
    startIndex: 1
  });
  assert.equal(recovered.length, 0);
});

test("recoverUncoveredLyricRuns drops runs that overlap retimed cuts after padding", () => {
  const retimedCuts = [{ index: 1, since: 5.0, until: 5.2 }];
  const segments = [
    { start: 4.9, end: 5.0, text: "edge" },
    { start: 5.05, end: 5.15, text: "word" }
  ];
  const recovered = recoverUncoveredLyricRuns({
    retimedCuts,
    segments,
    activitySegments: activityFixture("vocal-likely", 10).spans,
    audioDuration: 10,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15,
    startIndex: 1
  });
  assert.equal(recovered.length, 0);
});

test("retime operation writes retimed series and leaves source untouched", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "manifest.pya");
  const fullTrackAsrBase = path.join(directory, "full-track.srt");
  const transcriptManifestFile = path.join(directory, "transcript-manifest.pya");
  const activityReportFile = path.join(directory, "activity-report.pya");
  const missingCutProposalsFile = path.join(directory, "missing-cuts.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  const sourceAudioSnapshot = await fs.readFile(audioFile);
  const sourceCutsSnapshot = await fs.readFile(cutsFile);
  const prepared = await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [1, 2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile,
    fullTrackAsrFile: fullTrackAsrBase,
    transcriptManifestFile,
    activityReportFile,
    missingCutProposalsFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio")),
    ...activityAdapters(activityFixture("vocal-likely", 10))
  });
  await fs.writeFile(prepared.fullTrackAsrFile, [
    "1\n00:00:01,200 --> 00:00:01,400\nI\n",
    "2\n00:00:01,500 --> 00:00:01,700\nam\n",
    "3\n00:00:03,050 --> 00:00:03,200\nready\n",
    "4\n00:00:03,300 --> 00:00:03,500\nnow\n",
    "5\n00:00:05,100 --> 00:00:05,250\nSing\n",
    "6\n00:00:05,300 --> 00:00:05,400\na\n",
    "7\n00:00:05,450 --> 00:00:05,700\nsong\n"
  ].join("\n"));
  await fs.writeFile(prepared.clips[0].transcriptFile, "1\n00:00:00,200 --> 00:00:00,400\nI am\n");
  await fs.writeFile(prepared.clips[1].transcriptFile, "1\n00:00:00,200 --> 00:00:00,400\nready now\n");
  const retimedCutsFile = path.join(directory, "retimed.series.pya");
  const retimedCaptionsFile = path.join(directory, "retimed.srt");
  const realignmentReportFile = path.join(directory, "realignment.pya");
  const result = await reportAsrRetime({
    manifestFile,
    fullTrackAsrFile: prepared.fullTrackAsrFile,
    activityReportFile,
    retimedCutsFile,
    retimedCaptionsFile,
    realignmentReportFile,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15
  });
  assert.equal(result.retimed.length, 2);
  assert.equal(result.recovered.length, 1);
  assert.equal(result.recovered[0].obText, "Sing a song");
  const seriesText = await fs.readFile(retimedCutsFile, "utf8");
  assert.match(seriesText, /retimed lyric cuts from full-track ASR/u);
  assert.match(seriesText, /Sing a song/u);
  const report = await pyaFileToJson(realignmentReportFile);
  assert.match(report.index["realignment summary"].ob, /recovered 1 lyric runs/u);
  assert.match(await fs.readFile(retimedCaptionsFile, "utf8"), /Sing a song/u);
  assert.deepEqual(await fs.readFile(audioFile), sourceAudioSnapshot);
  assert.deepEqual(await fs.readFile(cutsFile), sourceCutsSnapshot);
});
