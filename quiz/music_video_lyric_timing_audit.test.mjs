import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assignAsrCues,
  alignTokens,
  analyzeCutTiming,
  parseSelectedCutIds,
  prepareSelectedAudio,
  reconcileCandidateIntervals,
  readAuditRequest,
  reportAsrTiming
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

test("Claudia audit request is parser-readable and selects only configured cuts", async () => {
  const requestFile = path.resolve("examples/pyash/music-video-claudia-clip-timing-audit-request.pya");
  const payload = await pyaFileToJson(requestFile);
  const request = readAuditRequest(payload);
  assert.equal(request.operation, "prepare");
  assert.deepEqual(request.selectedCutIds, [35, 47]);
  assert.match(request.cutsFile, /lyric-cuts\.series\.pya$/u);
  assert.match(request.audioFile, /audio\.wav$/u);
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

test("ambiguous ASR window mapping blocks candidate intervals", () => {
  const result = analyzeCutTiming({
    cut: { index: 1, name: "cut 001", since: 1, until: 2, obText: "we are one" },
    transcript: "we are one",
    audioDuration: 10,
    segments: [
      { start: 1.1, end: 1.2, text: "we" },
      { start: 1.3, end: 1.4, text: "are" },
      { start: 1.5, end: 1.6, text: "one" }
    ],
    extraFlags: ["asr-segment-crosses-selected-windows"]
  });
  assert.equal(result.alignment.exact, true);
  assert.equal(result.candidate, null);
  assert.ok(result.flags.includes("asr-segment-crosses-selected-windows"));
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

test("ASR cues in montage gaps or beyond a clip are marked ambiguous", () => {
  const clips = [
    { cut: { index: 1 }, montageStartSeconds: 0, montageEndSeconds: 2 },
    { cut: { index: 2 }, montageStartSeconds: 2.9, montageEndSeconds: 5 }
  ];
  const assigned = assignAsrCues([
    { since: 2.2, until: 3.1, obText: "starts in gap" },
    { since: 2.2, until: 2.6, obText: "gap only" },
    { since: 4.8, until: 5.4, obText: "trails into gap" }
  ], clips);
  assert.ok(assigned.ambiguousCutIds.has(1));
  assert.ok(assigned.ambiguousCutIds.has(2));
  assert.ok(assigned.gapCutIds.has(1));
  assert.ok(assigned.gapCutIds.has(2));
  assert.ok(assigned.assigned.get(2)[0].crossesMontageGap);
  assert.ok(assigned.assigned.get(2)[1].crossesMontageGap);
});

test("preparation extracts only selected clips and writes a parser-readable manifest", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "captions.srt");
  const montageFile = path.join(directory, "selected.wav");
  const manifestFile = path.join(directory, "selected.series.pya");
  const reportRequestFile = path.join(directory, "report-request.pya");
  const asrCaptionsFile = path.join(directory, "asr.srt");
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
    asrCaptionsFile,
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
    }
  });

  assert.equal(result.clips.length, 1);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].startSeconds, 2.6);
  assert.ok(Math.abs(extracted[0].durationSeconds - 1.8) < 1e-9);
  const manifest = await pyaFileToJson(manifestFile);
  assert.equal(manifest.index["audit prepared selected cut ids"].raw.ob.ve.values[0], 2);
  assert.equal(manifest.index["audit prepared cut 002 expected lyric"].ob, "ready now");
  const reportRequest = await pyaFileToJson(reportRequestFile);
  assert.equal(reportRequest.index["audit operation"].ob, "report");
  assert.equal(reportRequest.index["audit ASR captions file"].ob, asrCaptionsFile);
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

test("report operation aligns Pyash hear SRT and writes separate review artifacts", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const montageFile = path.join(directory, "selected.wav");
  const manifestFile = path.join(directory, "selected.series.pya");
  const clipDirectory = path.join(directory, "clips");
  const asrCaptionsFile = path.join(directory, "asr.srt");
  const reportFile = path.join(directory, "audit-report.pya");
  const candidateCaptionsFile = path.join(directory, "candidate.srt");
  const candidateCutsFile = path.join(directory, "candidate.series.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  await fs.writeFile(asrCaptionsFile, [
    "1\n00:00:00,200 --> 00:00:00,400\nready\n",
    "2\n00:00:00,500 --> 00:00:00,700\nnow\n"
  ].join("\n"));

  await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory,
    montageFile,
    manifestFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => {
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, Buffer.alloc(64));
    },
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio"))
  });

  const result = await reportAsrTiming({
    manifestFile,
    asrCaptionsFile,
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
  assert.equal(result.candidateCount, 1);
  assert.equal((await pyaFileToJson(reportFile)).index["audit cut 002 expected lyric"].ob, "ready now");
  assert.match(await fs.readFile(candidateCaptionsFile, "utf8"), /00:00:02,700 --> 00:00:03,450/u);
  assert.match(await fs.readFile(candidateCutsFile, "utf8"), /candidate lyric cuts from timing audit/u);

  await fs.writeFile(asrCaptionsFile, "1\n00:00:00,200 --> 00:00:00,400\nwrong\n\n2\n00:00:00,500 --> 00:00:00,700\nnow\n");
  const rerun = await reportAsrTiming({
    manifestFile,
    asrCaptionsFile,
    reportFile,
    candidateCaptionsFile,
    candidateCutsFile,
    leadInSeconds: 0.1,
    tailOutSeconds: 0.15,
    silenceToleranceSeconds: 0.75,
    boundaryToleranceSeconds: 0.04
  });
  assert.equal(rerun.candidateCount, 0);
  assert.match(await fs.readFile(candidateCaptionsFile, "utf8"), /00:00:03,000 --> 00:00:04,000/u);
  assert.doesNotMatch(await fs.readFile(candidateCaptionsFile, "utf8"), /00:00:02,700 --> 00:00:03,450/u);
  assert.match(await fs.readFile(candidateCutsFile, "utf8"), /since num 3\.000 until num 4\.000/u);
});

test("report rejects source audio or cuts changed after preparation", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "selected.series.pya");
  const asrCaptionsFile = path.join(directory, "asr.srt");
  const reportFile = path.join(directory, "audit-report.pya");
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  await fs.writeFile(asrCaptionsFile, "");
  await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio"))
  });
  await fs.writeFile(cutsFile, sourceItinerary.replace("ready now", "changed now"));
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    asrCaptionsFile,
    reportFile,
    candidateCaptionsFile: path.join(directory, "candidate.srt"),
    candidateCutsFile: path.join(directory, "candidate.series.pya")
  }), /source audio or cut series changed after preparation/u);
  await assert.rejects(() => fs.access(reportFile), { code: "ENOENT" });
});

test("report rejects candidate output aliases without overwriting ASR captions", async (t) => {
  const directory = await makeTempDirectory(t);
  const audioFile = path.join(directory, "source.wav");
  const cutsFile = path.join(directory, "cuts.series.pya");
  const manifestFile = path.join(directory, "selected.series.pya");
  const asrCaptionsFile = path.join(directory, "asr.srt");
  const originalAsr = "1\n00:00:00,200 --> 00:00:00,400\nready\n";
  await fs.writeFile(audioFile, Buffer.from("fake-source-audio"));
  await fs.writeFile(cutsFile, sourceItinerary);
  await fs.writeFile(asrCaptionsFile, originalAsr);
  await prepareSelectedAudio({
    audioFile,
    cutsFile,
    selectedCutIds: [2],
    analysisPadSeconds: 0.4,
    gapSeconds: 0.9,
    clipDirectory: path.join(directory, "clips"),
    montageFile: path.join(directory, "selected.wav"),
    manifestFile
  }, {
    probeAudioDurationSeconds: async (filename) => filename === audioFile ? 10 : 1.8,
    renderAudioChunk: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.alloc(64)),
    concatAudioFiles: async ({ outputFile }) => fs.writeFile(outputFile, Buffer.from("prepared-audio"))
  });
  await assert.rejects(() => reportAsrTiming({
    manifestFile,
    asrCaptionsFile,
    reportFile: asrCaptionsFile,
    candidateCaptionsFile: path.join(directory, "candidate.srt"),
    candidateCutsFile: path.join(directory, "candidate.series.pya")
  }), /report output path aliases ASR captions/u);
  assert.equal(await fs.readFile(asrCaptionsFile, "utf8"), originalAsr);
});
