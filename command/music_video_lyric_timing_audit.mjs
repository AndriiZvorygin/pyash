#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { parseItineraryPya, parseSrtToCuts, renderItineraryPya } from "./itinerary_io.mjs";
import { pyaFileToJson, pyaTextToJson } from "../program/library/pya_to_json.mjs";
import {
  probeAudioDurationSeconds,
  renderAudioChunk
} from "../program/verbs/hear/qwen_chunked.mjs";

const execFileAsync = promisify(execFile);
const DEFAULT_ANALYSIS_PAD_SECONDS = 0.5;
const DEFAULT_GAP_SECONDS = 0.9;
const DEFAULT_LEAD_IN_SECONDS = 0.12;
const DEFAULT_TAIL_OUT_SECONDS = 0.18;
const DEFAULT_SILENCE_TOLERANCE_SECONDS = 0.75;
const DEFAULT_BOUNDARY_TOLERANCE_SECONDS = 0.04;

function usage() {
  return "Usage: node command/music_video_lyric_timing_audit.mjs <request.pya> (or pass request PYA on stdin)";
}

function getValue(payload, name, fallback = undefined) {
  const entry = payload?.index?.[name];
  if (entry?.be === "vector" && Array.isArray(entry?.raw?.ob?.ve?.values)) {
    return entry.raw.ob.ve.values;
  }
  const value = entry?.ob;
  return value === undefined || value === null ? fallback : value;
}

function resolvePath(value, baseDirectory) {
  const text = String(value ?? "").trim();
  return text ? path.resolve(baseDirectory, text) : "";
}

async function canonicalPath(filename) {
  let cursor = path.resolve(filename);
  const suffix = [];
  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return path.join(real, ...suffix);
    } catch {}
    const parent = path.dirname(cursor);
    if (parent === cursor) return path.resolve(filename);
    suffix.unshift(path.basename(cursor));
    cursor = parent;
  }
}

async function assertDistinctPaths(entries) {
  const seen = new Map();
  for (const entry of entries) {
    if (!entry?.filename) continue;
    const canonical = await canonicalPath(entry.filename);
    const previous = seen.get(canonical);
    if (previous) {
      throw new Error(`lyric timing audit defective: ${entry.label} path aliases ${previous}`);
    }
    seen.set(canonical, entry.label);
  }
}

function parseExpectedCuts(text, filename) {
  if (path.extname(String(filename ?? "")).toLowerCase() === ".srt") return parseSrtToCuts(text);
  return parseItineraryPya(text).cuts;
}

function nonNegativeNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

export function parseSelectedCutIds(value) {
  const vectorValues = Array.isArray(value?.ve?.values)
    ? value.ve.values
    : Array.isArray(value?.values)
      ? value.values
      : null;
  let rawValues;
  if (Array.isArray(value)) {
    rawValues = value;
  } else if (vectorValues) {
    rawValues = vectorValues;
  } else if (typeof value === "number") {
    rawValues = [value];
  } else if (typeof value === "string") {
    rawValues = value.trim() ? value.trim().split(/[\s,]+/u) : [];
  } else if (value === undefined || value === null) {
    rawValues = [];
  } else {
    throw new Error(`lyric timing audit defective: invalid selected cut IDs ${String(value)}`);
  }
  const ids = [];
  const seen = new Set();
  for (const raw of rawValues) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`lyric timing audit defective: invalid selected cut id ${String(raw)}`);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function readAuditRequest(payload, { baseDirectory = process.cwd() } = {}) {
  const operation = String(getValue(payload, "audit operation", "")).trim().toLowerCase();
  if (operation !== "prepare" && operation !== "report") {
    throw new Error("lyric timing audit defective: audit operation must be prepare or report");
  }
  const request = {
    operation,
    selectedCutIds: parseSelectedCutIds(getValue(payload, "audit selected cut ids", [])),
    analysisPadSeconds: nonNegativeNumber(getValue(payload, "audit padding seconds"), DEFAULT_ANALYSIS_PAD_SECONDS),
    gapSeconds: nonNegativeNumber(getValue(payload, "audit gap seconds"), DEFAULT_GAP_SECONDS),
    leadInSeconds: nonNegativeNumber(getValue(payload, "audit lead in seconds"), DEFAULT_LEAD_IN_SECONDS),
    tailOutSeconds: nonNegativeNumber(getValue(payload, "audit tail out seconds"), DEFAULT_TAIL_OUT_SECONDS),
    silenceToleranceSeconds: nonNegativeNumber(getValue(payload, "audit silence tolerance seconds"), DEFAULT_SILENCE_TOLERANCE_SECONDS),
    boundaryToleranceSeconds: nonNegativeNumber(getValue(payload, "audit boundary tolerance seconds"), DEFAULT_BOUNDARY_TOLERANCE_SECONDS),
    audioFile: resolvePath(getValue(payload, "audit audio file"), baseDirectory),
    cutsFile: resolvePath(getValue(payload, "audit cuts file"), baseDirectory),
    clipDirectory: resolvePath(getValue(payload, "audit clip directory"), baseDirectory),
    montageFile: resolvePath(getValue(payload, "audit montage file"), baseDirectory),
    manifestFile: resolvePath(getValue(payload, "audit manifest file"), baseDirectory),
    reportRequestFile: resolvePath(getValue(payload, "audit report request file"), baseDirectory),
    asrCaptionsFile: resolvePath(getValue(payload, "audit ASR captions file"), baseDirectory),
    reportFile: resolvePath(getValue(payload, "audit report file"), baseDirectory),
    candidateCaptionsFile: resolvePath(getValue(payload, "audit candidate captions file"), baseDirectory),
    candidateCutsFile: resolvePath(getValue(payload, "audit candidate cuts file"), baseDirectory)
  };

  if (operation === "prepare") {
    for (const [field, label] of [["audioFile", "audit audio file"], ["cutsFile", "audit cuts file"], ["montageFile", "audit montage file"], ["manifestFile", "audit manifest file"]]) {
      if (!request[field]) throw new Error(`lyric timing audit defective: missing ${label}`);
    }
    if (!request.selectedCutIds.length) throw new Error("lyric timing audit defective: select at least one cut ID");
    if (request.reportRequestFile && (!request.asrCaptionsFile || !request.reportFile)) {
      throw new Error("lyric timing audit defective: report request needs ASR captions and report paths");
    }
    if (!request.clipDirectory) request.clipDirectory = path.join(path.dirname(request.montageFile), "timing-audit-clips");
  } else {
    for (const [field, label] of [["manifestFile", "audit manifest file"], ["asrCaptionsFile", "audit ASR captions file"], ["reportFile", "audit report file"]]) {
      if (!request[field]) throw new Error(`lyric timing audit defective: missing ${label}`);
    }
  }
  return request;
}

function tokenize(text = "") {
  return String(text ?? "")
    .normalize("NFKC")
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)
    ?.map((token) => token.toLocaleLowerCase("en-US").replace(/’/gu, "'")) ?? [];
}

export function alignTokens(expectedTokens = [], actualTokens = []) {
  const expected = Array.isArray(expectedTokens) ? expectedTokens : [];
  const actual = Array.isArray(actualTokens) ? actualTokens : [];
  const rows = expected.length + 1;
  const columns = actual.length + 1;
  const costs = Array.from({ length: rows }, () => Array(columns).fill(0));
  const steps = Array.from({ length: rows }, () => Array(columns).fill(""));

  for (let i = expected.length; i >= 0; i -= 1) {
    for (let j = actual.length; j >= 0; j -= 1) {
      if (i === expected.length && j === actual.length) continue;
      if (i === expected.length) {
        costs[i][j] = actual.length - j;
        steps[i][j] = "extra";
        continue;
      }
      if (j === actual.length) {
        costs[i][j] = expected.length - i;
        steps[i][j] = "missing";
        continue;
      }

      const same = expected[i] === actual[j];
      const candidates = same
        ? [{ cost: costs[i + 1][j + 1], step: "match", order: 0 }]
        : [
          { cost: costs[i + 1][j + 1] + 1, step: "substitution", order: 0 },
          { cost: costs[i + 1][j] + 1, step: "missing", order: 1 },
          { cost: costs[i][j + 1] + 1, step: "extra", order: 2 }
        ];
      candidates.sort((a, b) => a.cost - b.cost || a.order - b.order);
      costs[i][j] = candidates[0].cost;
      steps[i][j] = candidates[0].step;
    }
  }

  const operations = [];
  let i = 0;
  let j = 0;
  while (i < expected.length || j < actual.length) {
    const step = steps[i]?.[j] ?? (i < expected.length ? "missing" : "extra");
    if (step === "match" || step === "substitution") {
      operations.push({ type: step, expected: expected[i], actual: actual[j], expectedIndex: i, actualIndex: j });
      i += 1;
      j += 1;
    } else if (step === "missing") {
      operations.push({ type: step, expected: expected[i], expectedIndex: i });
      i += 1;
    } else {
      operations.push({ type: "extra", actual: actual[j], actualIndex: j });
      j += 1;
    }
  }
  return {
    operations,
    editDistance: costs[0][0],
    exact: costs[0][0] === 0,
    matched: operations.filter((row) => row.type === "match"),
    missing: operations.filter((row) => row.type === "missing"),
    extra: operations.filter((row) => row.type === "extra"),
    substitutions: operations.filter((row) => row.type === "substitution")
  };
}

function normalizedSegments(segments = []) {
  return (Array.isArray(segments) ? segments : [])
    .map((segment) => ({
      start: Number(segment?.start),
      end: Number(segment?.end),
      text: String(segment?.text ?? "").trim()
    }))
    .filter((segment) => Number.isFinite(segment.start)
      && Number.isFinite(segment.end)
      && segment.end > segment.start
      && segment.text)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function tokensForSegments(segments, windowStart, cut) {
  const timedTokens = [];
  const coreSegments = [];
  const contextBefore = [];
  const contextAfter = [];
  for (const [segmentIndex, segment] of segments.entries()) {
    const start = segment.start + windowStart;
    const end = segment.end + windowStart;
    const segmentTokens = tokenize(segment.text);
    if (!segmentTokens.length) continue;
    // Midpoint attribution keeps a neighboring padded word from becoming a lyric extra at a cut edge.
    const midpoint = (start + end) / 2;
    const location = midpoint < cut.since ? "before" : midpoint >= cut.until ? "after" : "core";
    if (location === "before") {
      contextBefore.push(...segmentTokens);
    } else if (location === "after") {
      contextAfter.push(...segmentTokens);
    } else {
      coreSegments.push({ ...segment, start, end, segmentIndex });
    }
    for (const token of segmentTokens) timedTokens.push({ token, start, end, location, segmentIndex });
  }
  return {
    allTokens: timedTokens.map((row) => row.token),
    coreTokens: timedTokens.filter((row) => row.location === "core").map((row) => row.token),
    timedTokens,
    coreSegments,
    contextBefore,
    contextAfter
  };
}

function filterContextExtras(alignment, timedTokens) {
  const operations = [];
  const contextOperations = [];
  for (const operation of alignment.operations) {
    const actual = Number.isInteger(operation.actualIndex) ? timedTokens[operation.actualIndex] : null;
    if (operation.type === "extra" && actual && actual.location !== "core") {
      contextOperations.push({ ...operation, context: actual.location });
    } else {
      operations.push(operation);
    }
  }
  const matched = operations.filter((row) => row.type === "match");
  const missing = operations.filter((row) => row.type === "missing");
  const extra = operations.filter((row) => row.type === "extra");
  const substitutions = operations.filter((row) => row.type === "substitution");
  const editDistance = missing.length + extra.length + substitutions.length;
  return {
    ...alignment,
    operations,
    contextOperations,
    matched,
    missing,
    extra,
    substitutions,
    editDistance,
    exact: editDistance === 0
  };
}

function formatSeconds(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "";
}

export function analyzeCutTiming({
  cut,
  transcript = "",
  segments: rawSegments = [],
  windowStart = 0,
  audioDuration,
  silenceToleranceSeconds = DEFAULT_SILENCE_TOLERANCE_SECONDS,
  boundaryToleranceSeconds = DEFAULT_BOUNDARY_TOLERANCE_SECONDS,
  leadInSeconds = DEFAULT_LEAD_IN_SECONDS,
  tailOutSeconds = DEFAULT_TAIL_OUT_SECONDS,
  previousCut = null,
  nextCut = null,
  extraFlags = []
}) {
  const segments = normalizedSegments(rawSegments);
  const expectedTokens = tokenize(cut?.obText);
  const transcriptText = String(transcript ?? "").trim() || segments.map((row) => row.text).join(" ").trim();
  const extracted = tokensForSegments(segments, windowStart, cut);
  const actualTokens = segments.length ? extracted.allTokens : tokenize(transcriptText);
  const fullAlignment = alignTokens(expectedTokens, actualTokens);
  const alignment = segments.length ? filterContextExtras(fullAlignment, extracted.timedTokens) : fullAlignment;
  const cutDuration = Math.max(0, Number(cut?.until) - Number(cut?.since));
  const sourceSegments = segments.map((segment) => ({
    ...segment,
    start: segment.start + windowStart,
    end: segment.end + windowStart
  }));
  const speechStart = extracted.coreSegments.length ? extracted.coreSegments[0].start : null;
  const speechEnd = extracted.coreSegments.length ? extracted.coreSegments.at(-1).end : null;
  const speechDuration = speechStart !== null && speechEnd !== null ? Math.max(0, speechEnd - speechStart) : null;
  const leadSilence = speechStart === null ? null : Math.max(0, speechStart - Number(cut.since));
  const tailSilence = speechEnd === null ? null : Math.max(0, Number(cut.until) - speechEnd);
  const expectedEvidence = alignment.operations
    .filter((operation) => operation.type === "match" || operation.type === "substitution")
    .map((operation) => extracted.timedTokens[operation.actualIndex])
    .filter(Boolean);
  const matchedTimedTokens = alignment.matched
    .map((operation) => extracted.timedTokens[operation.actualIndex])
    .filter(Boolean);
  const expectedStarts = expectedEvidence.map((token) => token.start);
  const expectedEnds = expectedEvidence.map((token) => token.end);
  const spillBefore = expectedStarts.length ? Math.max(0, Number(cut.since) - Math.min(...expectedStarts)) : null;
  const spillAfter = expectedEnds.length ? Math.max(0, Math.max(...expectedEnds) - Number(cut.until)) : null;
  const wordsPerSecond = speechDuration > 0 ? extracted.coreTokens.length / speechDuration : null;
  const flags = [];

  if (!transcriptText && !segments.length) flags.push("asr-empty");
  if (alignment.missing.length) flags.push("missing-expected-words");
  if (alignment.extra.length) flags.push("extra-asr-words");
  if (alignment.substitutions.length) flags.push("substituted-words");
  if (leadSilence !== null && leadSilence > silenceToleranceSeconds) flags.push("long-leading-silence");
  if (tailSilence !== null && tailSilence > silenceToleranceSeconds) flags.push("long-trailing-silence");
  if (spillBefore !== null && spillBefore > boundaryToleranceSeconds) flags.push("speech-spills-before-cut");
  if (spillAfter !== null && spillAfter > boundaryToleranceSeconds) flags.push("speech-spills-after-cut");
  if (segments.some((segment) => {
    const start = segment.start + windowStart;
    const end = segment.end + windowStart;
    return (start < Number(cut.since) && end > Number(cut.since))
      || (start < Number(cut.until) && end > Number(cut.until));
  })) flags.push("asr-segment-crosses-cut-boundary");
  if (!segments.length) flags.push("asr-timestamps-missing");
  if (Number.isFinite(Number(audioDuration)) && Number(cut.until) > Number(audioDuration) + boundaryToleranceSeconds) {
    flags.push("cut-exceeds-audio-duration");
  }
  flags.push(...extraFlags);

  const wordLevelTimestamps = expectedEvidence.length > 0
    && expectedEvidence.every((token) => tokenize(segments[token.segmentIndex]?.text).length === 1);
  if (segments.length && !wordLevelTimestamps) flags.push("timestamps-coarser-than-word-level");

  let candidate = null;
  let candidateIssue = "";
  if (alignment.exact && wordLevelTimestamps && expectedTokens.length > 0 && matchedTimedTokens.length === expectedTokens.length && extraFlags.length === 0) {
    const candidateStart = Math.max(0, Math.min(...matchedTimedTokens.map((token) => token.start)) - leadInSeconds);
    const candidateEnd = Math.min(Number(audioDuration), Math.max(...matchedTimedTokens.map((token) => token.end)) + tailOutSeconds);
    const overlapsPrevious = previousCut && candidateStart < Number(previousCut.until) - boundaryToleranceSeconds;
    const overlapsNext = nextCut && candidateEnd > Number(nextCut.since) + boundaryToleranceSeconds;
    if (candidateEnd <= candidateStart) {
      candidateIssue = "candidate interval is empty";
    } else if (overlapsPrevious || overlapsNext) {
      candidateIssue = overlapsPrevious && overlapsNext
        ? "candidate overlaps both neighboring cuts"
        : overlapsPrevious
          ? "candidate overlaps the previous cut"
          : "candidate overlaps the next cut";
      flags.push("candidate-boundary-conflict");
    } else {
      candidate = { since: candidateStart, until: candidateEnd };
    }
  } else if (extraFlags.length && alignment.exact) {
    candidateIssue = "ambiguous ASR window mapping; manual review required";
  } else if (!alignment.exact) {
    candidateIssue = "text mismatch; manual review required";
  } else if (!wordLevelTimestamps) {
    candidateIssue = "word-level timestamps unavailable; manual review required";
  }

  const distinctFlags = [...new Set(flags)];
  const status = distinctFlags.length || candidate ? "review" : "likely-fit";
  const recommendation = candidate
    ? `review candidate ${formatSeconds(candidate.since)}-${formatSeconds(candidate.until)}s`
    : candidateIssue || (status === "likely-fit" ? "no timing correction suggested" : "inspect transcript and boundaries");

  return {
    cutId: Number(cut?.index),
    cutName: String(cut?.name ?? ""),
    since: Number(cut?.since),
    until: Number(cut?.until),
    durationSeconds: cutDuration,
    expectedText: String(cut?.obText ?? ""),
    expectedTokens,
    transcript: transcriptText,
    actualTokens,
    contextBefore: extracted.contextBefore,
    contextAfter: extracted.contextAfter,
    alignment,
    segments: sourceSegments,
    speechStartSeconds: speechStart,
    speechEndSeconds: speechEnd,
    speechDurationSeconds: speechDuration,
    leadSilenceSeconds: leadSilence,
    tailSilenceSeconds: tailSilence,
    spillBeforeSeconds: spillBefore,
    spillAfterSeconds: spillAfter,
    wordsPerSecond,
    wordLevelTimestamps,
    flags: distinctFlags,
    status,
    candidate,
    candidateIssue,
    recommendation
  };
}

function pyaText(value) {
  return JSON.stringify(String(value ?? ""));
}

function pyaNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "0.000";
}

function pushTextFact(lines, name, value) {
  lines.push(`exists su name ${name} ob text ${pyaText(value)} be default ya`);
}

function pushNumberFact(lines, name, value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return;
  lines.push(`exists su name ${name} ob num ${pyaNumber(value)} be default ya`);
}

function pushIdsFact(lines, name, ids) {
  const values = Array.isArray(ids) ? ids : [];
  if (values.length) lines.push(`exists su name ${name} ob ve num ${values.join(" ")} be vector ya`);
  else lines.push(`exists su name ${name} ob text "" be default ya`);
}

function renderPreparedManifestPya({ request, audioDuration, audioHash, cutsHash, clips, montageDuration }) {
  const lines = [];
  pushTextFact(lines, "audit prepared source audio", request.audioFile);
  pushTextFact(lines, "audit prepared source cuts", request.cutsFile);
  pushTextFact(lines, "audit prepared source audio sha256", audioHash);
  pushTextFact(lines, "audit prepared source cuts sha256", cutsHash);
  pushTextFact(lines, "audit prepared montage audio", request.montageFile);
  pushNumberFact(lines, "audit prepared source duration seconds", audioDuration);
  pushNumberFact(lines, "audit prepared padding seconds", request.analysisPadSeconds);
  pushNumberFact(lines, "audit prepared gap seconds", request.gapSeconds);
  pushNumberFact(lines, "audit prepared montage duration seconds", montageDuration);
  pushIdsFact(lines, "audit prepared selected cut ids", clips.map((clip) => clip.cut.index));
  for (const clip of clips) {
    const prefix = `audit prepared cut ${String(clip.cut.index).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} name`, clip.cut.name);
    pushTextFact(lines, `${prefix} expected lyric`, clip.cut.obText);
    pushTextFact(lines, `${prefix} audio clip file`, clip.clipFile);
    pushNumberFact(lines, `${prefix} source start seconds`, clip.cut.since);
    pushNumberFact(lines, `${prefix} source end seconds`, clip.cut.until);
    pushNumberFact(lines, `${prefix} window start seconds`, clip.windowStartSeconds);
    pushNumberFact(lines, `${prefix} window end seconds`, clip.windowEndSeconds);
    pushNumberFact(lines, `${prefix} montage start seconds`, clip.montageStartSeconds);
    pushNumberFact(lines, `${prefix} montage end seconds`, clip.montageEndSeconds);
  }
  return `${lines.join("\n")}\n`;
}

function renderReportRequestPya(request) {
  const lines = [];
  pushTextFact(lines, "audit operation", "report");
  pushTextFact(lines, "audit manifest file", request.manifestFile);
  pushTextFact(lines, "audit ASR captions file", request.asrCaptionsFile);
  pushTextFact(lines, "audit report file", request.reportFile);
  pushTextFact(lines, "audit candidate captions file", request.candidateCaptionsFile);
  pushTextFact(lines, "audit candidate cuts file", request.candidateCutsFile);
  pushNumberFact(lines, "audit lead in seconds", request.leadInSeconds);
  pushNumberFact(lines, "audit tail out seconds", request.tailOutSeconds);
  pushNumberFact(lines, "audit silence tolerance seconds", request.silenceToleranceSeconds);
  pushNumberFact(lines, "audit boundary tolerance seconds", request.boundaryToleranceSeconds);
  return `${lines.join("\n")}\n`;
}

function readPreparedManifest(payload, { baseDirectory = process.cwd() } = {}) {
  const ids = parseSelectedCutIds(getValue(payload, "audit prepared selected cut ids", []));
  const clips = ids.map((id) => {
    const prefix = `audit prepared cut ${String(id).padStart(3, "0")}`;
    const requiredNumber = (field) => {
      const value = getValue(payload, `${prefix} ${field}`);
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error(`lyric timing audit defective: missing ${prefix} ${field}`);
      return number;
    };
    const requiredText = (field) => {
      const value = getValue(payload, `${prefix} ${field}`);
      if (value === undefined || value === null) throw new Error(`lyric timing audit defective: missing ${prefix} ${field}`);
      return String(value);
    };
    return {
      cut: {
        index: id,
        name: requiredText("name"),
        obText: requiredText("expected lyric"),
        since: requiredNumber("source start seconds"),
        until: requiredNumber("source end seconds")
      },
      windowStartSeconds: requiredNumber("window start seconds"),
      windowEndSeconds: requiredNumber("window end seconds"),
      montageStartSeconds: requiredNumber("montage start seconds"),
      montageEndSeconds: requiredNumber("montage end seconds"),
      clipFile: resolvePath(getValue(payload, `${prefix} audio clip file`), baseDirectory)
    };
  });
  return {
    sourceAudioFile: String(getValue(payload, "audit prepared source audio", "")),
    sourceCutsFile: resolvePath(getValue(payload, "audit prepared source cuts"), baseDirectory),
    sourceAudioSha256: String(getValue(payload, "audit prepared source audio sha256", "")),
    sourceCutsSha256: String(getValue(payload, "audit prepared source cuts sha256", "")),
    montageFile: String(getValue(payload, "audit prepared montage audio", "")),
    sourceDurationSeconds: Number(getValue(payload, "audit prepared source duration seconds")),
    clips
  };
}

function normalizeCuts(cuts, { allowEmpty = false } = {}) {
  if (!Array.isArray(cuts) || (!allowEmpty && cuts.length === 0)) {
    throw new Error("lyric timing audit defective: source cut series is empty");
  }
  const seenIds = new Set();
  const normalized = cuts.map((cut, ordinal) => {
    const index = Number(cut.index ?? ordinal + 1);
    const since = Number(cut.since);
    const until = Number(cut.until);
    if (!Number.isSafeInteger(index) || index <= 0) {
      throw new Error(`lyric timing audit defective: invalid source cut ID ${String(cut.index)}`);
    }
    if (seenIds.has(index)) throw new Error(`lyric timing audit defective: duplicate source cut ID ${index}`);
    seenIds.add(index);
    if (!Number.isFinite(since) || !Number.isFinite(until) || since < 0 || until <= since) {
      throw new Error(`lyric timing audit defective: invalid interval for source cut ${index}`);
    }
    return {
      ...cut,
      index,
      name: String(cut.name ?? `cut ${String(index).padStart(3, "0")}`),
      since,
      until,
      obText: String(cut.obText ?? "")
    };
  });
  return normalized.sort((a, b) => a.since - b.since || a.index - b.index);
}

async function sha256File(filename) {
  const bytes = await fs.readFile(filename);
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Text(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

function makeClipFilename(cut, audioHash, windowStart, windowEnd) {
  const startMs = Math.max(0, Math.round(windowStart * 1000));
  const endMs = Math.max(startMs, Math.round(windowEnd * 1000));
  return `cut-${String(cut.index).padStart(3, "0")}-${audioHash.slice(0, 10)}-${startMs}-${endMs}.wav`;
}

async function concatAudioFiles({ clips, gapSeconds, outputFile }) {
  if (!clips.length) throw new Error("lyric timing audit defective: cannot create an empty montage");
  const expectedDuration = clips.reduce((sum, clip) => sum + clip.windowEndSeconds - clip.windowStartSeconds, 0)
    + Math.max(0, clips.length - 1) * gapSeconds;
  const temporaryFile = `${outputFile}.tmp-${randomUUID()}.wav`;
  try {
    if (clips.length === 1) {
      await fs.copyFile(clips[0].clipFile, temporaryFile);
    } else {
      const args = ["-hide_banner", "-loglevel", "error", "-y"];
      const filters = [];
      const concatLabels = [];
      let inputIndex = 0;
      for (let index = 0; index < clips.length; index += 1) {
        args.push("-i", clips[index].clipFile);
        filters.push(`[${inputIndex}:a]asetpts=PTS-STARTPTS[clip${index}]`);
        concatLabels.push(`[clip${index}]`);
        inputIndex += 1;
        if (index < clips.length - 1 && gapSeconds > 0) {
          args.push("-f", "lavfi", "-i", `anullsrc=r=16000:cl=mono:d=${gapSeconds}`);
          filters.push(`[${inputIndex}:a]asetpts=PTS-STARTPTS[gap${index}]`);
          concatLabels.push(`[gap${index}]`);
          inputIndex += 1;
        }
      }
      filters.push(`${concatLabels.join("")}concat=n=${concatLabels.length}:v=0:a=1[out]`);
      args.push(
        "-filter_complex", filters.join(";"),
        "-map", "[out]",
        "-ac", "1",
        "-ar", "16000",
        "-c:a", "pcm_s16le",
        temporaryFile
      );
      await execFileAsync("ffmpeg", args, { maxBuffer: 4 * 1024 * 1024 });
    }
    const actualDuration = await probeAudioDurationSeconds(temporaryFile);
    const tolerance = Math.max(0.05, expectedDuration * 0.01);
    if (!Number.isFinite(actualDuration) || Math.abs(actualDuration - expectedDuration) > tolerance) {
      throw new Error(`lyric timing audit defective: montage duration ${actualDuration} differs from expected ${expectedDuration}`);
    }
    await fs.rename(temporaryFile, outputFile);
  } catch (error) {
    await fs.rm(temporaryFile, { force: true });
    throw error;
  }
}

export async function prepareSelectedAudio(request, adapters = {}) {
  const readFile = adapters.readFile ?? fs.readFile;
  const statFile = adapters.statFile ?? fs.stat;
  const probeDuration = adapters.probeAudioDurationSeconds ?? probeAudioDurationSeconds;
  const renderChunk = adapters.renderAudioChunk ?? renderAudioChunk;
  const concatAudio = adapters.concatAudioFiles ?? concatAudioFiles;
  const writeFile = adapters.writeFile ?? fs.writeFile;
  const mkdir = adapters.mkdir ?? fs.mkdir;

  await assertDistinctPaths([
    { label: "source cuts", filename: request.cutsFile },
    { label: "source audio", filename: request.audioFile },
    { label: "clip directory", filename: request.clipDirectory },
    { label: "montage output", filename: request.montageFile },
    { label: "manifest output", filename: request.manifestFile },
    { label: "report request output", filename: request.reportRequestFile },
    { label: "ASR captions output", filename: request.asrCaptionsFile },
    { label: "report output", filename: request.reportFile },
    { label: "candidate captions output", filename: request.candidateCaptionsFile },
    { label: "candidate cuts output", filename: request.candidateCutsFile }
  ]);
  const cutsText = await readFile(request.cutsFile, "utf8");
  const allCuts = normalizeCuts(parseExpectedCuts(cutsText, request.cutsFile));
  const cutById = new Map(allCuts.map((cut) => [cut.index, cut]));
  const missingIds = request.selectedCutIds.filter((id) => !cutById.has(id));
  if (missingIds.length) throw new Error(`lyric timing audit defective: selected cut ids not found: ${missingIds.join(", ")}`);

  const audioDuration = await probeDuration(request.audioFile);
  const audioHash = await sha256File(request.audioFile);
  const cutsHash = sha256Text(cutsText);
  await mkdir(request.clipDirectory, { recursive: true });
  await mkdir(path.dirname(request.montageFile), { recursive: true });
  await mkdir(path.dirname(request.manifestFile), { recursive: true });

  const selectedCuts = request.selectedCutIds
    .map((id) => cutById.get(id))
    .sort((a, b) => a.since - b.since || a.index - b.index);
  const clips = [];
  let montageCursor = 0;
  for (let index = 0; index < selectedCuts.length; index += 1) {
    const cut = selectedCuts[index];
    if (!Number.isFinite(cut.since) || !Number.isFinite(cut.until) || cut.until <= cut.since) {
      throw new Error(`lyric timing audit defective: invalid interval for cut ${cut.index}`);
    }
    if (cut.since >= audioDuration) {
      throw new Error(`lyric timing audit defective: cut ${cut.index} starts after source audio ends`);
    }
    const windowStartSeconds = Math.max(0, cut.since - request.analysisPadSeconds);
    const windowEndSeconds = Math.min(audioDuration, cut.until + request.analysisPadSeconds);
    const clipFile = path.join(request.clipDirectory, makeClipFilename(cut, audioHash, windowStartSeconds, windowEndSeconds));
    await assertDistinctPaths([
      { label: "source audio", filename: request.audioFile },
      { label: "source cuts", filename: request.cutsFile },
      { label: "clip cache", filename: clipFile },
      { label: "montage output", filename: request.montageFile },
      { label: "manifest output", filename: request.manifestFile },
      { label: "report request output", filename: request.reportRequestFile },
      { label: "ASR captions output", filename: request.asrCaptionsFile },
      { label: "report output", filename: request.reportFile },
      { label: "candidate captions output", filename: request.candidateCaptionsFile },
      { label: "candidate cuts output", filename: request.candidateCutsFile }
    ]);
    let clipExists = false;
    try {
      const stat = await statFile(clipFile);
      const cachedDuration = stat.isFile() && stat.size > 44 ? await probeDuration(clipFile) : NaN;
      const expectedDuration = windowEndSeconds - windowStartSeconds;
      clipExists = Number.isFinite(cachedDuration) && Math.abs(cachedDuration - expectedDuration) <= Math.max(0.05, expectedDuration * 0.01);
    } catch {
      clipExists = false;
    }
    if (!clipExists) {
      await fs.rm(clipFile, { force: true });
      const temporaryClipFile = `${clipFile}.tmp-${randomUUID()}.wav`;
      try {
        await renderChunk({
          inputPath: request.audioFile,
          outputPath: temporaryClipFile,
          startSeconds: windowStartSeconds,
          durationSeconds: windowEndSeconds - windowStartSeconds
        });
        const renderedDuration = await probeDuration(temporaryClipFile);
        const expectedDuration = windowEndSeconds - windowStartSeconds;
        if (!Number.isFinite(renderedDuration) || Math.abs(renderedDuration - expectedDuration) > Math.max(0.05, expectedDuration * 0.01)) {
          throw new Error(`lyric timing audit defective: rendered clip ${cut.index} has duration ${renderedDuration}; expected ${expectedDuration}`);
        }
        await fs.rename(temporaryClipFile, clipFile);
      } catch (error) {
        await fs.rm(temporaryClipFile, { force: true });
        throw error;
      }
    }
    const montageStartSeconds = montageCursor;
    const montageEndSeconds = montageStartSeconds + windowEndSeconds - windowStartSeconds;
    clips.push({
      cut,
      clipFile,
      windowStartSeconds,
      windowEndSeconds,
      montageStartSeconds,
      montageEndSeconds
    });
    montageCursor = montageEndSeconds + (index < selectedCuts.length - 1 ? request.gapSeconds : 0);
  }

  await concatAudio({ clips, gapSeconds: request.gapSeconds, outputFile: request.montageFile });
  const manifestText = renderPreparedManifestPya({
    request,
    audioDuration,
    audioHash,
    cutsHash,
    clips,
    montageDuration: montageCursor
  });
  await writeFile(request.manifestFile, manifestText, "utf8");
  if (request.reportRequestFile) {
    await mkdir(path.dirname(request.reportRequestFile), { recursive: true });
    await writeFile(request.reportRequestFile, renderReportRequestPya(request), "utf8");
  }
  return { audioDuration, clips, montageDuration: montageCursor, montageFile: request.montageFile, manifestFile: request.manifestFile };
}

export function assignAsrCues(asrCues, clips, boundaryToleranceSeconds = DEFAULT_BOUNDARY_TOLERANCE_SECONDS) {
  const assigned = new Map(clips.map((clip) => [clip.cut.index, []]));
  const ambiguousCutIds = new Set();
  const gapCutIds = new Set();
  const outsideCutIds = new Set();
  for (const cue of asrCues) {
    const overlaps = clips.map((clip) => ({
      clip,
      overlap: Math.max(0, Math.min(cue.until, clip.montageEndSeconds) - Math.max(cue.since, clip.montageStartSeconds))
    })).filter((row) => row.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap);
    if (!overlaps.length) {
      let belongsToGap = false;
      for (let index = 0; index < clips.length - 1; index += 1) {
        const left = clips[index];
        const right = clips[index + 1];
        if (cue.since < right.montageStartSeconds && cue.until > left.montageEndSeconds) {
          ambiguousCutIds.add(left.cut.index);
          ambiguousCutIds.add(right.cut.index);
          gapCutIds.add(left.cut.index);
          gapCutIds.add(right.cut.index);
          belongsToGap = true;
          break;
        }
      }
      if (!belongsToGap && cue.until <= clips[0].montageStartSeconds) {
        ambiguousCutIds.add(clips[0].cut.index);
        outsideCutIds.add(clips[0].cut.index);
      }
      if (!belongsToGap && cue.since >= clips.at(-1).montageEndSeconds) {
        ambiguousCutIds.add(clips.at(-1).cut.index);
        outsideCutIds.add(clips.at(-1).cut.index);
      }
      continue;
    }
    const chosen = overlaps[0].clip;
    const crossesSelectedWindows = overlaps.length > 1;
    const overhangsWindow = cue.since < chosen.montageStartSeconds - boundaryToleranceSeconds
      || cue.until > chosen.montageEndSeconds + boundaryToleranceSeconds;
    if (crossesSelectedWindows) ambiguousCutIds.add(chosen.cut.index);
    if (overhangsWindow) ambiguousCutIds.add(chosen.cut.index);
    assigned.get(chosen.cut.index).push({
      start: cue.since - chosen.montageStartSeconds,
      end: cue.until - chosen.montageStartSeconds,
      text: cue.obText,
      crossesSelectedWindows,
      crossesMontageGap: overhangsWindow && !crossesSelectedWindows
    });
  }
  return { assigned, ambiguousCutIds, gapCutIds, outsideCutIds };
}

function formatSrtTime(seconds) {
  const totalMs = Math.max(0, Math.round(Number(seconds) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secondsPart = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secondsPart).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function renderSrt(cuts) {
  return `${cuts.map((cut, index) => [
    String(index + 1),
    `${formatSrtTime(cut.since)} --> ${formatSrtTime(cut.until)}`,
    String(cut.obText ?? "")
  ].join("\n")).join("\n\n")}\n`;
}

export function renderAuditReportPya({ request, results, audioDuration }) {
  const reviewCount = results.filter((result) => result.status === "review").length;
  const candidateCount = results.filter((result) => result.candidate).length;
  const ids = results.map((result) => result.cutId);
  const lines = [];
  pushTextFact(lines, "audit summary", `Selected ${results.length} cuts; ${reviewCount} need review; ${candidateCount} have candidate intervals.`);
  pushTextFact(lines, "audit source audio", request.sourceAudioFile ?? "");
  pushTextFact(lines, "audit source cuts", request.sourceCutsFile ?? "");
  pushTextFact(lines, "audit ASR captions", request.asrCaptionsFile ?? "");
  pushNumberFact(lines, "audit source duration seconds", audioDuration);
  pushIdsFact(lines, "audit selected cut ids", ids);
  for (const result of results) {
    const prefix = `audit cut ${String(result.cutId).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} status`, result.status);
    pushTextFact(lines, `${prefix} expected lyric`, result.expectedText);
    pushTextFact(lines, `${prefix} ASR transcript`, result.transcript);
    pushTextFact(lines, `${prefix} ASR context before`, result.contextBefore.join(" "));
    pushTextFact(lines, `${prefix} ASR context after`, result.contextAfter.join(" "));
    pushTextFact(lines, `${prefix} alignment`, result.alignment.operations.map((op) => {
      if (op.type === "match") return `=${op.expected}`;
      if (op.type === "missing") return `-${op.expected}`;
      if (op.type === "extra") return `+${op.actual}`;
      return `${op.expected}->${op.actual}`;
    }).join(" "));
    pushTextFact(lines, `${prefix} flags`, result.flags.join(", "));
    pushTextFact(lines, `${prefix} recommendation`, result.recommendation);
    if (result.candidateIssue) pushTextFact(lines, `${prefix} candidate issue`, result.candidateIssue);
    pushNumberFact(lines, `${prefix} current start seconds`, result.since);
    pushNumberFact(lines, `${prefix} current end seconds`, result.until);
    pushNumberFact(lines, `${prefix} current duration seconds`, result.durationSeconds);
    pushNumberFact(lines, `${prefix} speech start seconds`, result.speechStartSeconds);
    pushNumberFact(lines, `${prefix} speech end seconds`, result.speechEndSeconds);
    pushNumberFact(lines, `${prefix} speech duration seconds`, result.speechDurationSeconds);
    pushNumberFact(lines, `${prefix} lead silence seconds`, result.leadSilenceSeconds);
    pushNumberFact(lines, `${prefix} tail silence seconds`, result.tailSilenceSeconds);
    pushNumberFact(lines, `${prefix} spill before seconds`, result.spillBeforeSeconds);
    pushNumberFact(lines, `${prefix} spill after seconds`, result.spillAfterSeconds);
    pushNumberFact(lines, `${prefix} words per second`, result.wordsPerSecond);
    pushTextFact(lines, `${prefix} word level timestamps`, result.wordLevelTimestamps ? "true" : "false");
    pushTextFact(lines, `${prefix} ASR segments`, result.segments.map((segment) =>
      `${formatSeconds(segment.start)}-${formatSeconds(segment.end)}:${segment.text}`
    ).join(" | "));
    if (result.candidate) {
      pushNumberFact(lines, `${prefix} candidate start seconds`, result.candidate.since);
      pushNumberFact(lines, `${prefix} candidate end seconds`, result.candidate.until);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function reconcileCandidateIntervals(results, boundaryToleranceSeconds = DEFAULT_BOUNDARY_TOLERANCE_SECONDS) {
  const tolerance = nonNegativeNumber(boundaryToleranceSeconds, DEFAULT_BOUNDARY_TOLERANCE_SECONDS);
  const ordered = results
    .filter((result) => result.candidate)
    .slice()
    .sort((a, b) => a.candidate.since - b.candidate.since || a.cutId - b.cutId);
  const conflictIds = new Set();
  // Reject every overlapping pair rather than arbitrarily preferring one proposed interval.
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const current = ordered[index];
    for (let nextIndex = index + 1; nextIndex < ordered.length; nextIndex += 1) {
      const next = ordered[nextIndex];
      if (current.candidate.until <= next.candidate.since + tolerance) break;
      conflictIds.add(current.cutId);
      conflictIds.add(next.cutId);
    }
  }
  return results.map((result) => {
    if (!conflictIds.has(result.cutId)) return result;
    const flags = [...new Set([...result.flags, "candidate-boundary-conflict"])];
    return {
      ...result,
      candidate: null,
      candidateIssue: "candidate interval overlaps another proposed interval; manual review required",
      flags,
      status: "review",
      recommendation: "candidate intervals overlap; inspect both cut boundaries manually"
    };
  });
}

export async function reportAsrTiming(request, adapters = {}) {
  const readFile = adapters.readFile ?? fs.readFile;
  const writeFile = adapters.writeFile ?? fs.writeFile;
  const mkdir = adapters.mkdir ?? fs.mkdir;
  const manifestPayload = await pyaFileToJson(request.manifestFile);
  const manifest = readPreparedManifest(manifestPayload);
  if (!manifest.clips.length) throw new Error("lyric timing audit defective: prepared manifest has no selected clips");
  await assertDistinctPaths([
    { label: "source audio", filename: manifest.sourceAudioFile },
    { label: "source cuts", filename: manifest.sourceCutsFile },
    { label: "prepared manifest", filename: request.manifestFile },
    { label: "ASR captions", filename: request.asrCaptionsFile },
    { label: "report output", filename: request.reportFile },
    { label: "candidate captions output", filename: request.candidateCaptionsFile },
    { label: "candidate cuts output", filename: request.candidateCutsFile }
  ]);
  if (!manifest.sourceAudioSha256 || !manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: prepared manifest is missing source fingerprints");
  }
  const [currentAudioHash, currentCutsHash] = await Promise.all([
    sha256File(manifest.sourceAudioFile),
    sha256File(manifest.sourceCutsFile)
  ]);
  if (currentAudioHash !== manifest.sourceAudioSha256 || currentCutsHash !== manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: source audio or cut series changed after preparation");
  }
  const asrText = await readFile(request.asrCaptionsFile, "utf8");
  const asrCues = normalizeCuts(parseSrtToCuts(asrText), { allowEmpty: true });
  const { assigned: cuesByCut, ambiguousCutIds, gapCutIds, outsideCutIds } = assignAsrCues(asrCues, manifest.clips, request.boundaryToleranceSeconds);
  const sourceCutsText = await readFile(manifest.sourceCutsFile, "utf8");
  const allCuts = normalizeCuts(parseExpectedCuts(sourceCutsText, manifest.sourceCutsFile));
  const sourceCutById = new Map(allCuts.map((cut) => [cut.index, cut]));
  for (const clip of manifest.clips) {
    const current = sourceCutById.get(clip.cut.index);
    if (!current
      || current.since !== clip.cut.since
      || current.until !== clip.cut.until
      || current.obText !== clip.cut.obText) {
      throw new Error(`lyric timing audit defective: prepared source cut ${clip.cut.index} no longer matches`);
    }
  }
  const cutPositions = new Map(allCuts.map((cut, index) => [cut.index, index]));

  const results = manifest.clips.map((clip) => {
    const relativeSegments = cuesByCut.get(clip.cut.index) ?? [];
    const cutPosition = cutPositions.get(clip.cut.index);
    const overlappingAsrSegments = relativeSegments.some((segment) => segment.crossesSelectedWindows);
    const gapAsrSegments = relativeSegments.some((segment) => segment.crossesMontageGap);
    const extraFlags = [
      ...(overlappingAsrSegments ? ["asr-segment-crosses-selected-windows"] : []),
      ...(gapAsrSegments ? ["asr-segment-overhangs-montage-window"] : []),
      ...(gapCutIds.has(clip.cut.index) ? ["asr-cue-in-montage-gap"] : []),
      ...(outsideCutIds.has(clip.cut.index) ? ["asr-cue-outside-montage-window"] : []),
      ...(ambiguousCutIds.has(clip.cut.index) ? ["asr-mapping-ambiguous"] : [])
    ];
    const analysis = analyzeCutTiming({
      cut: clip.cut,
      transcript: relativeSegments.map((segment) => segment.text).join(" "),
      segments: relativeSegments,
      windowStart: clip.windowStartSeconds,
      audioDuration: manifest.sourceDurationSeconds,
      silenceToleranceSeconds: request.silenceToleranceSeconds,
      boundaryToleranceSeconds: request.boundaryToleranceSeconds,
      leadInSeconds: request.leadInSeconds,
      tailOutSeconds: request.tailOutSeconds,
      previousCut: cutPosition > 0 ? allCuts[cutPosition - 1] : null,
      nextCut: cutPosition >= 0 ? allCuts[cutPosition + 1] ?? null : null,
      extraFlags
    });
    return {
      ...analysis,
      windowStartSeconds: clip.windowStartSeconds,
      windowEndSeconds: clip.windowEndSeconds,
      montageStartSeconds: clip.montageStartSeconds,
      montageEndSeconds: clip.montageEndSeconds,
      clipFile: clip.clipFile
    };
  });

  const reconciledResults = reconcileCandidateIntervals(results, request.boundaryToleranceSeconds);

  const proposals = new Map(reconciledResults.filter((result) => result.candidate).map((result) => [result.cutId, result.candidate]));
  const candidateCuts = allCuts.map((cut) => ({ ...cut, ...(proposals.get(cut.index) ?? {}) }));
  if (request.candidateCaptionsFile) {
    await mkdir(path.dirname(request.candidateCaptionsFile), { recursive: true });
    await writeFile(request.candidateCaptionsFile, renderSrt(candidateCuts), "utf8");
  }
  if (request.candidateCutsFile) {
    await mkdir(path.dirname(request.candidateCutsFile), { recursive: true });
    await writeFile(request.candidateCutsFile, renderItineraryPya({
      itineraryName: "candidate lyric cuts from timing audit",
      cuts: candidateCuts
    }), "utf8");
  }

  const reportText = renderAuditReportPya({
    request: {
      sourceAudioFile: manifest.sourceAudioFile,
      sourceCutsFile: manifest.sourceCutsFile,
      asrCaptionsFile: request.asrCaptionsFile
    },
    results: reconciledResults,
    audioDuration: manifest.sourceDurationSeconds
  });
  await mkdir(path.dirname(request.reportFile), { recursive: true });
  await writeFile(request.reportFile, reportText, "utf8");
  return {
    results: reconciledResults,
    reportFile: request.reportFile,
    candidateCount: proposals.size,
    candidateCaptionsFile: request.candidateCaptionsFile,
    candidateCutsFile: request.candidateCutsFile
  };
}

export async function runAuditRequest(request, adapters = {}) {
  if (request.operation === "prepare") return prepareSelectedAudio(request, adapters);
  if (request.operation === "report") return reportAsrTiming(request, adapters);
  throw new Error(`lyric timing audit defective: unknown operation ${String(request.operation)}`);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error(usage());
  const payload = args[0]
    ? await pyaFileToJson(args[0])
    : await pyaTextToJson(await readStdin());
  const request = readAuditRequest(payload);
  const result = await runAuditRequest(request);
  process.stdout.write(`${request.operation}: ${request.operation === "prepare" ? result.montageFile : result.reportFile}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${String(error?.message ?? error)}\n`);
    process.exit(1);
  });
}
