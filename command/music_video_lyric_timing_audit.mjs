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
import { analyzeAudioActivity, decodeAudioPcm } from "./lyric_audio_activity.mjs";

const execFileAsync = promisify(execFile);
const DEFAULT_ANALYSIS_PAD_SECONDS = 0.5;
const DEFAULT_GAP_SECONDS = 0.9;
const DEFAULT_LEAD_IN_SECONDS = 0.12;
const DEFAULT_TAIL_OUT_SECONDS = 0.18;
const DEFAULT_SILENCE_TOLERANCE_SECONDS = 0.75;
const DEFAULT_BOUNDARY_TOLERANCE_SECONDS = 0.04;
const DEFAULT_UNMATCHED_GAP_SECONDS = 0.75;
const DEFAULT_ACTIVITY_FRAME_MS = 30;
const DEFAULT_ACTIVITY_HOP_MS = 10;
const DEFAULT_ACTIVITY_ENERGY_FLOOR_DBFS = -52;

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

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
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
  if (operation !== "prepare" && operation !== "report" && operation !== "retime") {
    throw new Error("lyric timing audit defective: audit operation must be prepare, report, or retime");
  }
  const scope = String(getValue(payload, "audit scope", "selected")).trim().toLowerCase();
  if (scope !== "all" && scope !== "selected") {
    throw new Error("lyric timing audit defective: audit scope must be all or selected");
  }
  const request = {
    operation,
    scope,
    selectedCutIds: parseSelectedCutIds(getValue(payload, "audit selected cut ids", [])),
    asrChunkMaxSeconds: nonNegativeNumber(getValue(payload, "audit ASR chunk max seconds"), 30),
    unmatchedGapSeconds: nonNegativeNumber(getValue(payload, "audit unmatched word gap seconds"), DEFAULT_UNMATCHED_GAP_SECONDS),
    minVocalCoverageRatio: Math.max(0, Math.min(1, finiteNumber(getValue(payload, "audit minimum vocal coverage ratio"), 0.5))),
    activityFrameMs: nonNegativeNumber(getValue(payload, "audit activity frame milliseconds"), DEFAULT_ACTIVITY_FRAME_MS),
    activityHopMs: nonNegativeNumber(getValue(payload, "audit activity hop milliseconds"), DEFAULT_ACTIVITY_HOP_MS),
    activityEnergyFloorDbfs: finiteNumber(getValue(payload, "audit activity energy floor dbfs"), DEFAULT_ACTIVITY_ENERGY_FLOOR_DBFS),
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
    hearBatchFile: resolvePath(getValue(payload, "audit generated hear batch file"), baseDirectory),
    transcriptDirectory: resolvePath(getValue(payload, "audit transcript directory"), baseDirectory),
    transcriptManifestFile: resolvePath(getValue(payload, "audit transcript manifest file"), baseDirectory),
    fullTrackAsrFile: resolvePath(getValue(payload, "audit full track ASR captions file"), baseDirectory),
    activityReportFile: resolvePath(getValue(payload, "audit activity report file"), baseDirectory),
    missingCutProposalsFile: resolvePath(getValue(payload, "audit missing cut proposals file"), baseDirectory),
    reportRequestFile: resolvePath(getValue(payload, "audit report request file"), baseDirectory),
    reportFile: resolvePath(getValue(payload, "audit report file"), baseDirectory),
    candidateCaptionsFile: resolvePath(getValue(payload, "audit candidate captions file"), baseDirectory),
    candidateCutsFile: resolvePath(getValue(payload, "audit candidate cuts file"), baseDirectory),
    retimedCutsFile: resolvePath(getValue(payload, "audit retimed cuts file"), baseDirectory),
    retimedCaptionsFile: resolvePath(getValue(payload, "audit retimed captions file"), baseDirectory),
    realignmentReportFile: resolvePath(getValue(payload, "audit realignment report file"), baseDirectory),
    minMatchRatio: Math.max(0, Math.min(1, finiteNumber(getValue(payload, "audit minimum match ratio"), 0.5)))
  };

  if (operation === "prepare") {
    for (const [field, label] of [["audioFile", "audit audio file"], ["cutsFile", "audit cuts file"], ["manifestFile", "audit manifest file"]]) {
      if (!request[field]) throw new Error(`lyric timing audit defective: missing ${label}`);
    }
    if (request.scope === "selected" && !request.selectedCutIds.length) {
      throw new Error("lyric timing audit defective: selected scope needs at least one cut ID");
    }
    if (request.asrChunkMaxSeconds <= 0) {
      throw new Error("lyric timing audit defective: ASR chunk max seconds must be positive");
    }
    if (request.activityFrameMs <= 0 || request.activityHopMs <= 0 || request.activityHopMs > request.activityFrameMs) {
      throw new Error("lyric timing audit defective: activity hop must be positive and no longer than the frame");
    }
    if (request.activityEnergyFloorDbfs < -120 || request.activityEnergyFloorDbfs > 0) {
      throw new Error("lyric timing audit defective: activity energy floor must be between -120 and 0 dBFS");
    }
    if (!request.hearBatchFile) request.hearBatchFile = path.join(path.dirname(request.manifestFile), "hear-batch.pya");
    if (!request.transcriptDirectory) request.transcriptDirectory = path.join(path.dirname(request.manifestFile), "transcripts");
    if (!request.transcriptManifestFile) request.transcriptManifestFile = path.join(path.dirname(request.manifestFile), "transcript-manifest.pya");
    if (!request.fullTrackAsrFile) request.fullTrackAsrFile = path.join(path.dirname(request.manifestFile), "full-track.srt");
    if (!request.activityReportFile) request.activityReportFile = path.join(path.dirname(request.manifestFile), "activity-report.pya");
    if (!request.missingCutProposalsFile) request.missingCutProposalsFile = path.join(path.dirname(request.manifestFile), "missing-cut-proposals.pya");
    if (request.reportRequestFile && (!request.fullTrackAsrFile || !request.reportFile)) {
      throw new Error("lyric timing audit defective: report request needs full-track ASR and report paths");
    }
    if (!request.clipDirectory) request.clipDirectory = path.join(path.dirname(request.manifestFile), "clips");
    if (!request.transcriptDirectory) request.transcriptDirectory = path.join(path.dirname(request.manifestFile), "transcripts");
  } else if (operation === "retime") {
    for (const [field, label] of [["manifestFile", "audit manifest file"], ["fullTrackAsrFile", "audit full track ASR captions file"], ["activityReportFile", "audit activity report file"]]) {
      if (!request[field]) throw new Error(`lyric timing audit defective: missing ${label}`);
    }
    if (!request.retimedCutsFile) request.retimedCutsFile = path.join(path.dirname(request.manifestFile), "retimed-cuts.series.pya");
    if (!request.retimedCaptionsFile) request.retimedCaptionsFile = path.join(path.dirname(request.manifestFile), "retimed-cuts.srt");
    if (!request.realignmentReportFile) request.realignmentReportFile = path.join(path.dirname(request.manifestFile), "realignment-report.pya");
  } else {
    for (const [field, label] of [["manifestFile", "audit manifest file"], ["transcriptManifestFile", "audit transcript manifest file"], ["fullTrackAsrFile", "audit full track ASR captions file"], ["activityReportFile", "audit activity report file"], ["reportFile", "audit report file"]]) {
      if (!request[field]) throw new Error(`lyric timing audit defective: missing ${label}`);
    }
  }
  return request;
}

function tokenSurfaces(text = "") {
  return String(text ?? "")
    .normalize("NFKC")
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
}

function normalizeToken(token) {
  return String(token ?? "").toLowerCase().replace(/’/gu, "'");
}

function tokenize(text = "") {
  return tokenSurfaces(text).map(normalizeToken);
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

function expectedTimePenalty(actual, expected, scaleSeconds) {
  const midpoint = (Number(actual.start) + Number(actual.end)) / 2;
  const distance = midpoint < expected.since
    ? expected.since - midpoint
    : midpoint > expected.until
      ? midpoint - expected.until
      : 0;
  // Penalize out-of-window tokens so a distant wrong-cut match is more expensive than a
  // substitution, but do NOT add a flat base: a token just outside the (often stale) original
  // window is the signature of a cut that must move earlier, and a flat base would make that
  // correct early match lose to a shifted substitution. The retime guards still block
  // cross-cut consumption; this penalty only biases the DP toward the closest occurrence.
  return distance > 0 ? Math.min(3.0, distance / scaleSeconds) : 0;
}

export function alignTimedTokens(expectedWords = [], actualWords = [], { timePenaltyScaleSeconds = 2 } = {}) {
  const expected = Array.isArray(expectedWords) ? expectedWords : [];
  const actual = Array.isArray(actualWords) ? actualWords : [];
  const scale = Number.isFinite(Number(timePenaltyScaleSeconds)) && Number(timePenaltyScaleSeconds) > 0
    ? Number(timePenaltyScaleSeconds)
    : 2;
  const rows = expected.length + 1;
  const columns = actual.length + 1;
  const costs = Array.from({ length: rows }, () => Array(columns).fill(0));
  const steps = Array.from({ length: rows }, () => Array(columns).fill(""));
  const tied = Array.from({ length: rows }, () => Array(columns).fill(false));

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

      const same = expected[i].token === actual[j].token;
      const matchPenalty = same ? expectedTimePenalty(actual[j], expected[i], scale) : Infinity;
      const candidates = same
        ? [
          { cost: costs[i + 1][j + 1] + matchPenalty, step: "match", order: 0, matchPenalty },
          { cost: costs[i + 1][j] + 1, step: "missing", order: 1 },
          { cost: costs[i][j + 1] + 1, step: "extra", order: 2 }
        ]
        : [
          { cost: costs[i + 1][j + 1] + 1, step: "substitution", order: 0 },
          { cost: costs[i + 1][j] + 1, step: "missing", order: 1 },
          { cost: costs[i][j + 1] + 1, step: "extra", order: 2 }
        ];
      candidates.sort((a, b) => a.cost - b.cost || a.order - b.order);
      costs[i][j] = candidates[0].cost;
      steps[i][j] = candidates[0].step;
      tied[i][j] = candidates.length > 1 && Math.abs(candidates[1].cost - candidates[0].cost) <= 1e-9;
    }
  }

  const operations = [];
  let i = 0;
  let j = 0;
  while (i < expected.length || j < actual.length) {
    const step = steps[i]?.[j] ?? (i < expected.length ? "missing" : "extra");
    if (step === "match" || step === "substitution") {
      const operation = {
        type: step,
        expected: expected[i].token,
        actual: actual[j].token,
        expectedIndex: i,
        actualIndex: j,
        ambiguous: Boolean(tied[i][j])
      };
      if (step === "match") operation.timePenalty = expectedTimePenalty(actual[j], expected[i], scale);
      operations.push(operation);
      i += 1;
      j += 1;
    } else if (step === "missing") {
      operations.push({ type: step, expected: expected[i].token, expectedIndex: i, ambiguous: Boolean(tied[i][j]) });
      i += 1;
    } else {
      operations.push({ type: "extra", actual: actual[j].token, actualIndex: j, ambiguous: Boolean(tied[i][j]) });
      j += 1;
    }
  }
  const matched = operations.filter((row) => row.type === "match");
  const missing = operations.filter((row) => row.type === "missing");
  const extra = operations.filter((row) => row.type === "extra");
  const substitutions = operations.filter((row) => row.type === "substitution");
  return {
    operations,
    editDistance: missing.length + extra.length + substitutions.length,
    cost: costs[0][0],
    exact: missing.length === 0 && extra.length === 0 && substitutions.length === 0,
    ambiguous: operations.some((operation) => operation.ambiguous),
    matched,
    missing,
    extra,
    substitutions
  };
}

function transcriptWords(segments = []) {
  const words = [];
  for (const [segmentIndex, segment] of normalizedSegments(segments).entries()) {
    const surfaces = tokenSurfaces(segment.text);
    for (const surface of surfaces) {
      words.push({
        token: normalizeToken(surface),
        surface,
        start: segment.start,
        end: segment.end,
        segmentIndex,
        segmentWordCount: surfaces.length
      });
    }
  }
  return words;
}

function activityCoverage(start, end, activitySegments = []) {
  const duration = Math.max(0, end - start);
  if (duration <= 0) return { activeSeconds: 0, activeRatio: 0, vocalSeconds: 0, vocalRatio: 0 };
  const intervals = (Array.isArray(activitySegments) ? activitySegments : [])
    .map((segment) => ({
      label: String(segment?.label ?? segment?.classification ?? "uncertain"),
      start: Math.max(start, Number(segment.start)),
      end: Math.min(end, Number(segment.end))
    }))
    .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start)
    .sort((a, b) => a.start - b.start);
  const unionSeconds = (rows) => {
    let total = 0;
    let cursorStart = null;
    let cursorEnd = null;
    for (const row of rows) {
      if (cursorStart === null) {
        cursorStart = row.start;
        cursorEnd = row.end;
      } else if (row.start > cursorEnd) {
        total += cursorEnd - cursorStart;
        cursorStart = row.start;
        cursorEnd = row.end;
      } else {
        cursorEnd = Math.max(cursorEnd, row.end);
      }
    }
    if (cursorStart !== null) total += cursorEnd - cursorStart;
    return total;
  };
  const activeSeconds = unionSeconds(intervals.filter((segment) => segment.label !== "near-silence"));
  const vocalSeconds = unionSeconds(intervals.filter((segment) => ["vocal-likely", "speech-likely"].includes(segment.label)));
  return {
    activeSeconds,
    activeRatio: Math.min(1, activeSeconds / duration),
    vocalSeconds,
    vocalRatio: Math.min(1, vocalSeconds / duration)
  };
}

export function discoverUnmatchedLyricCuts({
  cuts = [],
  segments = [],
  activitySegments = [],
  audioDuration = Infinity,
  maxGapSeconds = 0.8,
  minVocalCoverageRatio = 0.5,
  leadInSeconds = DEFAULT_LEAD_IN_SECONDS,
  tailOutSeconds = DEFAULT_TAIL_OUT_SECONDS
} = {}) {
  const normalizedCuts = normalizeCuts(cuts, { allowEmpty: true });
  const expectedWords = normalizedCuts.flatMap((cut) => tokenize(cut.obText).map((token) => ({
    token,
    cutId: cut.index,
    since: cut.since,
    until: cut.until
  })));
  const actualWords = transcriptWords(segments);
  // The time penalty only biases the DP toward the closest occurrence; it must NOT anchor to the
  // stale original windows, because retimeCutsFromAsr exists precisely to move those windows. A
  // tight scale made a run of tokens that shifted earlier together lose to a scattered in-window
  // occurrence (e.g. "I am unity, I am infinity" sung ~3s before its stale window). A wide scale
  // keeps the penalty as a weak tiebreaker for repeated lyrics while letting contiguous runs win.
  const alignment = alignTimedTokens(expectedWords, actualWords, { timePenaltyScaleSeconds: 8 });
  const unmatched = alignment.extra
    .map((operation) => ({ ...actualWords[operation.actualIndex], alignmentAmbiguous: operation.ambiguous }))
    .filter(Boolean);
  const maxGap = nonNegativeNumber(maxGapSeconds, 0.8);
  const clusters = [];
  for (const word of unmatched) {
    const current = clusters.at(-1);
    if (current && word.start - current.words.at(-1).end <= maxGap) {
      current.words.push(word);
    } else {
      clusters.push({ words: [word] });
    }
  }

  let nextId = normalizedCuts.reduce((maximum, cut) => Math.max(maximum, cut.index), 0) + 1;
  const minCoverage = Math.min(1, Math.max(0, Number(minVocalCoverageRatio) || 0));
  const proposals = clusters.map(({ words }) => {
    const sinceWord = Math.min(...words.map((word) => word.start));
    const untilWord = Math.max(...words.map((word) => word.end));
    const coverage = activityCoverage(sinceWord, untilWord, activitySegments);
    const overlapsCutIds = normalizedCuts
      .filter((cut) => sinceWord < cut.until && untilWord > cut.since)
      .map((cut) => cut.index);
    const wordLevel = words.every((word) => word.segmentWordCount === 1);
    const alignmentAmbiguous = words.some((word) => word.alignmentAmbiguous);
    const candidateSince = Math.max(0, sinceWord - nonNegativeNumber(leadInSeconds, DEFAULT_LEAD_IN_SECONDS));
    const candidateUntil = Math.min(Number(audioDuration), untilWord + nonNegativeNumber(tailOutSeconds, DEFAULT_TAIL_OUT_SECONDS));
    const candidateOverlapsCut = normalizedCuts.some((cut) => candidateSince < cut.until && candidateUntil > cut.since);
    const vocalConfirmed = coverage.vocalRatio >= minCoverage && coverage.vocalSeconds > 0;
    const hasAudioEvidence = coverage.activeRatio >= 0.5 && coverage.activeSeconds > 0;
    const sufficientRunEvidence = words.length >= 2 || (untilWord - sinceWord >= 0.35 && vocalConfirmed);
    const canPropose = hasAudioEvidence && sufficientRunEvidence && wordLevel && !alignmentAmbiguous
      && overlapsCutIds.length === 0 && !candidateOverlapsCut && candidateUntil > candidateSince;
    const cut = canPropose
      ? {
        index: nextId,
        name: `cut ${String(nextId).padStart(3, "0")}`,
        since: candidateSince,
        until: candidateUntil,
        obText: words.map((word) => word.surface).join(" ")
      }
      : null;
    if (cut) nextId += 1;
    return {
      status: "review",
      words,
      text: words.map((word) => word.surface).join(" "),
      sinceWord,
      untilWord,
      activity: coverage,
      vocalConfirmed,
      hasAudioEvidence,
      sufficientRunEvidence,
      wordLevel,
      alignmentAmbiguous,
      overlapsCutIds,
      cut,
      candidateIssue: cut ? vocalConfirmed
        ? "unmatched vocal ASR run; draft text and interval require review"
        : "unmatched ASR run in active audio; vocal classification uncertain, review required"
        : alignmentAmbiguous
          ? "global alignment has a tie; manual review required"
        : !sufficientRunEvidence
          ? "isolated unmatched token lacks sufficient duration and vocal corroboration"
        : vocalConfirmed
        ? "unmatched run overlaps a cut or has coarse timing; manual review required"
        : hasAudioEvidence
          ? "unmatched ASR run has coarse timing or overlaps a cut; manual review required"
          : "unmatched ASR run lacks sufficient non-silent audio evidence"
    };
  });
  return { alignment, expectedWords, actualWords, proposals };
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

function tokensWithinCut(segments, windowStart, cut) {
  const timedTokens = [];
  for (const [segmentIndex, segment] of segments.entries()) {
    const start = segment.start + windowStart;
    const end = segment.end + windowStart;
    const segmentTokens = tokenize(segment.text);
    if (!segmentTokens.length) continue;
    const midpoint = (start + end) / 2;
    // Only include tokens whose midpoint falls within the cut's actual time window.
    if (midpoint >= cut.since && midpoint < cut.until) {
      for (const token of segmentTokens) timedTokens.push({ token, start, end, segmentIndex });
    }
  }
  return timedTokens;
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

function renderPreparedManifestPya({ request, audioDuration, audioHash, cutsHash, activityHash, clips, montageDuration, scope }) {
  const lines = [];
  pushTextFact(lines, "audit prepared source audio", request.audioFile);
  pushTextFact(lines, "audit prepared source cuts", request.cutsFile);
  pushTextFact(lines, "audit prepared source audio sha256", audioHash);
  pushTextFact(lines, "audit prepared source cuts sha256", cutsHash);
  pushTextFact(lines, "audit prepared montage audio", request.montageFile);
  pushTextFact(lines, "audit prepared scope", scope ?? request.scope ?? "selected");
  pushTextFact(lines, "audit prepared hear batch file", request.hearBatchFile);
  pushTextFact(lines, "audit prepared transcript manifest file", request.transcriptManifestFile);
  pushTextFact(lines, "audit prepared full track ASR captions", request.fullTrackAsrFile);
  pushTextFact(lines, "audit prepared activity report", request.activityReportFile);
  pushTextFact(lines, "audit prepared activity report sha256", activityHash ?? "");
  pushTextFact(lines, "audit prepared ASR backend", "qwen");
  pushNumberFact(lines, "audit prepared ASR chunk max seconds", request.asrChunkMaxSeconds ?? 30);
  pushNumberFact(lines, "audit prepared unmatched word gap seconds", request.unmatchedGapSeconds ?? DEFAULT_UNMATCHED_GAP_SECONDS);
  pushNumberFact(lines, "audit prepared minimum vocal coverage ratio", request.minVocalCoverageRatio ?? 0.5);
  pushNumberFact(lines, "audit prepared activity frame milliseconds", request.activityFrameMs ?? DEFAULT_ACTIVITY_FRAME_MS);
  pushNumberFact(lines, "audit prepared activity hop milliseconds", request.activityHopMs ?? DEFAULT_ACTIVITY_HOP_MS);
  pushNumberFact(lines, "audit prepared activity energy floor dbfs", request.activityEnergyFloorDbfs ?? DEFAULT_ACTIVITY_ENERGY_FLOOR_DBFS);
  pushNumberFact(lines, "audit prepared source duration seconds", audioDuration);
  pushNumberFact(lines, "audit prepared padding seconds", request.analysisPadSeconds);
  pushNumberFact(lines, "audit prepared gap seconds", request.gapSeconds);
  pushNumberFact(lines, "audit prepared montage duration seconds", request.montageFile ? montageDuration : 0);
  pushIdsFact(lines, "audit prepared selected cut ids", clips.map((clip) => clip.cut.index));
  for (const clip of clips) {
    const prefix = `audit prepared cut ${String(clip.cut.index).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} name`, clip.cut.name);
    pushTextFact(lines, `${prefix} expected lyric`, clip.cut.obText);
    pushTextFact(lines, `${prefix} audio clip file`, clip.clipFile);
    pushTextFact(lines, `${prefix} ASR transcript file`, clip.transcriptFile);
    pushTextFact(lines, `${prefix} audio sha256`, clip.audioSha256);
    pushNumberFact(lines, `${prefix} source start seconds`, clip.cut.since);
    pushNumberFact(lines, `${prefix} source end seconds`, clip.cut.until);
    pushNumberFact(lines, `${prefix} window start seconds`, clip.windowStartSeconds);
    pushNumberFact(lines, `${prefix} window end seconds`, clip.windowEndSeconds);
    pushNumberFact(lines, `${prefix} montage start seconds`, request.montageFile ? clip.montageStartSeconds : 0);
    pushNumberFact(lines, `${prefix} montage end seconds`, request.montageFile ? clip.montageEndSeconds : 0);
  }
  return `${lines.join("\n")}\n`;
}

export function renderHearBatchPya({ request, clips }) {
  const chunkSeconds = Number(request.asrChunkMaxSeconds ?? 30);
  const lines = [
    'exists su name hear backend default ob text "qwen" be default ya',
    `exists su name hear qwen chunk max seconds ob num ${pyaNumber(chunkSeconds)} be default ya`,
    `from filename ${pyaText(request.audioFile)} become wo srt to filename ${pyaText(request.fullTrackAsrFile)} be hear do`
  ];
  for (const clip of clips) {
    lines.push(`from filename ${pyaText(clip.clipFile)} become wo srt to filename ${pyaText(clip.transcriptFile)} be hear do`);
  }
  return `${lines.join("\n")}\n`;
}

function renderTranscriptManifestPya({ manifest, records, status }) {
  const lines = [];
  pushTextFact(lines, "audit transcript manifest status", status);
  pushTextFact(lines, "audit transcript source audio sha256", manifest.sourceAudioSha256);
  pushTextFact(lines, "audit transcript source cuts sha256", manifest.sourceCutsSha256);
  pushTextFact(lines, "audit transcript ASR backend", manifest.asrBackend ?? "qwen");
  pushNumberFact(lines, "audit transcript ASR chunk max seconds", manifest.asrChunkMaxSeconds ?? 30);
  pushIdsFact(lines, "audit transcript record ids", records.map((_, index) => index + 1));
  for (const [index, record] of records.entries()) {
    const prefix = `audit transcript record ${String(index + 1).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} kind`, record.kind);
    pushNumberFact(lines, `${prefix} cut id`, record.cutId ?? 0);
    pushTextFact(lines, `${prefix} input file`, record.inputFile);
    pushTextFact(lines, `${prefix} input sha256`, record.inputSha256);
    pushTextFact(lines, `${prefix} output file`, record.outputFile);
    pushTextFact(lines, `${prefix} output sha256`, record.outputSha256 ?? "");
    pushNumberFact(lines, `${prefix} source offset seconds`, record.sourceOffsetSeconds ?? 0);
  }
  return `${lines.join("\n")}\n`;
}

function readTranscriptManifest(payload, { baseDirectory = process.cwd() } = {}) {
  const ids = parseSelectedCutIds(getValue(payload, "audit transcript record ids", []));
  const records = ids.map((id) => {
    const prefix = `audit transcript record ${String(id).padStart(3, "0")}`;
    return {
      kind: String(getValue(payload, `${prefix} kind`, "")),
      cutId: Number(getValue(payload, `${prefix} cut id`, 0)),
      inputFile: resolvePath(getValue(payload, `${prefix} input file`), baseDirectory),
      inputSha256: String(getValue(payload, `${prefix} input sha256`, "")),
      outputFile: resolvePath(getValue(payload, `${prefix} output file`), baseDirectory),
      outputSha256: String(getValue(payload, `${prefix} output sha256`, "")),
      sourceOffsetSeconds: Number(getValue(payload, `${prefix} source offset seconds`, 0))
    };
  });
  return {
    status: String(getValue(payload, "audit transcript manifest status", "")),
    sourceAudioSha256: String(getValue(payload, "audit transcript source audio sha256", "")),
    sourceCutsSha256: String(getValue(payload, "audit transcript source cuts sha256", "")),
    asrBackend: String(getValue(payload, "audit transcript ASR backend", "")),
    asrChunkMaxSeconds: Number(getValue(payload, "audit transcript ASR chunk max seconds", 0)),
    records
  };
}

function renderActivityReportPya({ audioFile, audioSha256, activity }) {
  const lines = [];
  pushTextFact(lines, "audit activity source audio", audioFile);
  pushTextFact(lines, "audit activity source audio sha256", audioSha256);
  pushTextFact(lines, "audit activity detector", "deterministic-dsp-v1");
  pushNumberFact(lines, "audit activity sample rate", activity.sampleRate);
  pushNumberFact(lines, "audit activity frame milliseconds", activity.frameMs);
  pushNumberFact(lines, "audit activity hop milliseconds", activity.hopMs);
  pushNumberFact(lines, "audit activity energy floor dbfs", activity.energyFloorDbfs);
  pushNumberFact(lines, "audit activity duration seconds", activity.duration);
  pushIdsFact(lines, "audit activity span ids", activity.spans.map((_, index) => index + 1));
  for (const [index, span] of activity.spans.entries()) {
    const prefix = `audit activity span ${String(index + 1).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} label`, span.label);
    pushNumberFact(lines, `${prefix} start seconds`, span.start);
    pushNumberFact(lines, `${prefix} end seconds`, span.end);
    pushNumberFact(lines, `${prefix} rms dbfs`, span.rmsDbfs);
    pushNumberFact(lines, `${prefix} pitch hz`, span.pitchHz);
    pushNumberFact(lines, `${prefix} periodicity`, span.periodicity);
    pushNumberFact(lines, `${prefix} voice score`, span.voiceScore);
    pushNumberFact(lines, `${prefix} spectral peak count`, span.spectralPeakCount);
  }
  return `${lines.join("\n")}\n`;
}

function readActivityReport(payload) {
  const ids = parseSelectedCutIds(getValue(payload, "audit activity span ids", []));
  const spans = ids.map((id) => {
    const prefix = `audit activity span ${String(id).padStart(3, "0")}`;
    return {
      label: String(getValue(payload, `${prefix} label`, "uncertain")),
      start: Number(getValue(payload, `${prefix} start seconds`)),
      end: Number(getValue(payload, `${prefix} end seconds`)),
      rmsDbfs: Number(getValue(payload, `${prefix} rms dbfs`)),
      pitchHz: Number(getValue(payload, `${prefix} pitch hz`)),
      periodicity: Number(getValue(payload, `${prefix} periodicity`)),
      voiceScore: Number(getValue(payload, `${prefix} voice score`))
    };
  });
  return {
    sourceAudio: String(getValue(payload, "audit activity source audio", "")),
    sourceAudioSha256: String(getValue(payload, "audit activity source audio sha256", "")),
    detector: String(getValue(payload, "audit activity detector", "")),
    sampleRate: Number(getValue(payload, "audit activity sample rate", 0)),
    frameMs: Number(getValue(payload, "audit activity frame milliseconds", 0)),
    hopMs: Number(getValue(payload, "audit activity hop milliseconds", 0)),
    duration: Number(getValue(payload, "audit activity duration seconds", 0)),
    spans
  };
}

function renderMissingCutProposalsPya(proposals) {
  const lines = [];
  pushNumberFact(lines, "audit missing cut proposal count", proposals.length);
  pushIdsFact(lines, "audit missing cut proposal ids", proposals.map((_, index) => index + 1));
  for (const [index, proposal] of proposals.entries()) {
    const prefix = `audit missing cut proposal ${String(index + 1).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} status`, proposal.status);
    pushTextFact(lines, `${prefix} draft ASR text`, proposal.text);
    pushTextFact(lines, `${prefix} candidate included`, proposal.candidateIncluded ? "true" : "false");
    pushTextFact(lines, `${prefix} candidate issue`, proposal.candidateIssue);
    pushTextFact(lines, `${prefix} alignment ambiguous`, proposal.alignmentAmbiguous ? "true" : "false");
    pushNumberFact(lines, `${prefix} active audio ratio`, proposal.activity.activeRatio);
    pushNumberFact(lines, `${prefix} vocal likely ratio`, proposal.activity.vocalRatio);
    pushNumberFact(lines, `${prefix} word start seconds`, proposal.sinceWord);
    pushNumberFact(lines, `${prefix} word end seconds`, proposal.untilWord);
    if (proposal.cut) {
      pushNumberFact(lines, `${prefix} proposed cut id`, proposal.cut.index);
      pushNumberFact(lines, `${prefix} proposed start seconds`, proposal.cut.since);
      pushNumberFact(lines, `${prefix} proposed end seconds`, proposal.cut.until);
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderReportRequestPya(request) {
  const lines = [];
  pushTextFact(lines, "audit operation", "report");
  pushTextFact(lines, "audit scope", request.scope ?? "selected");
  pushTextFact(lines, "audit manifest file", request.manifestFile);
  pushTextFact(lines, "audit transcript manifest file", request.transcriptManifestFile);
  pushTextFact(lines, "audit full track ASR captions file", request.fullTrackAsrFile);
  pushTextFact(lines, "audit activity report file", request.activityReportFile);
  pushTextFact(lines, "audit missing cut proposals file", request.missingCutProposalsFile);
  pushTextFact(lines, "audit report file", request.reportFile);
  pushTextFact(lines, "audit candidate captions file", request.candidateCaptionsFile);
  pushTextFact(lines, "audit candidate cuts file", request.candidateCutsFile);
  pushNumberFact(lines, "audit lead in seconds", request.leadInSeconds);
  pushNumberFact(lines, "audit tail out seconds", request.tailOutSeconds);
  pushNumberFact(lines, "audit silence tolerance seconds", request.silenceToleranceSeconds);
  pushNumberFact(lines, "audit boundary tolerance seconds", request.boundaryToleranceSeconds);
  pushNumberFact(lines, "audit unmatched word gap seconds", request.unmatchedGapSeconds ?? DEFAULT_UNMATCHED_GAP_SECONDS);
  pushNumberFact(lines, "audit minimum vocal coverage ratio", request.minVocalCoverageRatio ?? 0.5);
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
      clipFile: resolvePath(getValue(payload, `${prefix} audio clip file`), baseDirectory),
      transcriptFile: resolvePath(getValue(payload, `${prefix} ASR transcript file`), baseDirectory),
      audioSha256: String(getValue(payload, `${prefix} audio sha256`, ""))
    };
  });
  return {
    sourceAudioFile: String(getValue(payload, "audit prepared source audio", "")),
    sourceCutsFile: resolvePath(getValue(payload, "audit prepared source cuts"), baseDirectory),
    sourceAudioSha256: String(getValue(payload, "audit prepared source audio sha256", "")),
    sourceCutsSha256: String(getValue(payload, "audit prepared source cuts sha256", "")),
    montageFile: String(getValue(payload, "audit prepared montage audio", "")),
    scope: String(getValue(payload, "audit prepared scope", "selected")),
    hearBatchFile: resolvePath(getValue(payload, "audit prepared hear batch file"), baseDirectory),
    transcriptManifestFile: resolvePath(getValue(payload, "audit prepared transcript manifest file"), baseDirectory),
    fullTrackAsrFile: resolvePath(getValue(payload, "audit prepared full track ASR captions"), baseDirectory),
    activityReportFile: resolvePath(getValue(payload, "audit prepared activity report"), baseDirectory),
    activityReportSha256: String(getValue(payload, "audit prepared activity report sha256", "")),
    asrBackend: String(getValue(payload, "audit prepared ASR backend", "qwen")),
    asrChunkMaxSeconds: Number(getValue(payload, "audit prepared ASR chunk max seconds", 30)),
    unmatchedGapSeconds: Number(getValue(payload, "audit prepared unmatched word gap seconds", DEFAULT_UNMATCHED_GAP_SECONDS)),
    minVocalCoverageRatio: Number(getValue(payload, "audit prepared minimum vocal coverage ratio", 0.5)),
    activityFrameMs: Number(getValue(payload, "audit prepared activity frame milliseconds", DEFAULT_ACTIVITY_FRAME_MS)),
    activityHopMs: Number(getValue(payload, "audit prepared activity hop milliseconds", DEFAULT_ACTIVITY_HOP_MS)),
    activityEnergyFloorDbfs: Number(getValue(payload, "audit prepared activity energy floor dbfs", DEFAULT_ACTIVITY_ENERGY_FLOOR_DBFS)),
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

function appendHashToFilename(filename, hash) {
  const extension = path.extname(filename);
  const stem = path.basename(filename, extension);
  const suffix = `-${String(hash).slice(0, 10)}`;
  const hashedStem = stem.endsWith(suffix) ? stem : `${stem}${suffix}`;
  return path.join(path.dirname(filename), `${hashedStem}${extension}`);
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
  request = {
    ...request,
    scope: request.scope ?? "selected",
    clipDirectory: request.clipDirectory || path.join(path.dirname(request.manifestFile), "clips"),
    montageFile: request.montageFile || "",
    hearBatchFile: request.hearBatchFile || path.join(path.dirname(request.manifestFile), "hear-batch.pya"),
    transcriptDirectory: request.transcriptDirectory || path.join(path.dirname(request.manifestFile), "transcripts"),
    transcriptManifestFile: request.transcriptManifestFile || path.join(path.dirname(request.manifestFile), "transcript-manifest.pya"),
    fullTrackAsrFile: request.fullTrackAsrFile || path.join(path.dirname(request.manifestFile), "full-track.srt"),
    missingCutProposalsFile: request.missingCutProposalsFile || path.join(path.dirname(request.manifestFile), "missing-cut-proposals.pya"),
    asrChunkMaxSeconds: request.asrChunkMaxSeconds ?? 30
  };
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
    { label: "generated hear batch output", filename: request.hearBatchFile },
    { label: "transcript manifest output", filename: request.transcriptManifestFile },
    { label: "full-track ASR output", filename: request.fullTrackAsrFile },
    { label: "transcript directory", filename: request.transcriptDirectory },
    { label: "activity report output", filename: request.activityReportFile },
    { label: "missing-cut proposals output", filename: request.missingCutProposalsFile },
    { label: "report request output", filename: request.reportRequestFile },
    { label: "report output", filename: request.reportFile },
    { label: "candidate captions output", filename: request.candidateCaptionsFile },
    { label: "candidate cuts output", filename: request.candidateCutsFile }
  ]);
  const cutsText = await readFile(request.cutsFile, "utf8");
  const allCuts = normalizeCuts(parseExpectedCuts(cutsText, request.cutsFile));
  const cutById = new Map(allCuts.map((cut) => [cut.index, cut]));
  const selectedCutIds = request.scope === "all" ? allCuts.map((cut) => cut.index) : request.selectedCutIds;
  const missingIds = selectedCutIds.filter((id) => !cutById.has(id));
  if (missingIds.length) throw new Error(`lyric timing audit defective: selected cut ids not found: ${missingIds.join(", ")}`);

  const audioDuration = await probeDuration(request.audioFile);
  const audioHash = await sha256File(request.audioFile);
  request.fullTrackAsrFile = appendHashToFilename(request.fullTrackAsrFile, audioHash);
  const cutsHash = sha256Text(cutsText);
  await assertDistinctPaths([
    { label: "source audio", filename: request.audioFile },
    { label: "source cuts", filename: request.cutsFile },
    { label: "clip directory", filename: request.clipDirectory },
    { label: "montage output", filename: request.montageFile },
    { label: "manifest output", filename: request.manifestFile },
    { label: "generated hear batch output", filename: request.hearBatchFile },
    { label: "full-track ASR output", filename: request.fullTrackAsrFile },
    { label: "transcript directory", filename: request.transcriptDirectory },
    { label: "transcript manifest output", filename: request.transcriptManifestFile },
    { label: "activity report output", filename: request.activityReportFile },
    { label: "missing-cut proposals output", filename: request.missingCutProposalsFile },
    { label: "report request output", filename: request.reportRequestFile },
    { label: "report output", filename: request.reportFile },
    { label: "candidate captions output", filename: request.candidateCaptionsFile },
    { label: "candidate cuts output", filename: request.candidateCutsFile }
  ]);
  await mkdir(request.clipDirectory, { recursive: true });
  if (request.montageFile) await mkdir(path.dirname(request.montageFile), { recursive: true });
  await mkdir(path.dirname(request.manifestFile), { recursive: true });
  await mkdir(request.transcriptDirectory, { recursive: true });
  await mkdir(path.dirname(request.hearBatchFile), { recursive: true });
  await mkdir(path.dirname(request.fullTrackAsrFile), { recursive: true });
  if (request.activityReportFile) await mkdir(path.dirname(request.activityReportFile), { recursive: true });

  const selectedCuts = selectedCutIds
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
    const transcriptFile = path.join(request.transcriptDirectory, `${path.basename(clipFile, path.extname(clipFile))}.srt`);
    await assertDistinctPaths([
      { label: "source audio", filename: request.audioFile },
      { label: "source cuts", filename: request.cutsFile },
      { label: "clip cache", filename: clipFile },
      { label: "per-cut ASR output", filename: transcriptFile },
      { label: "montage output", filename: request.montageFile },
      { label: "manifest output", filename: request.manifestFile },
      { label: "generated hear batch output", filename: request.hearBatchFile },
      { label: "full-track ASR output", filename: request.fullTrackAsrFile },
      { label: "activity report output", filename: request.activityReportFile },
      { label: "missing-cut proposals output", filename: request.missingCutProposalsFile },
      { label: "report request output", filename: request.reportRequestFile },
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
    const audioSha256 = await sha256File(clipFile);
    clips.push({
      cut,
      clipFile,
      transcriptFile,
      audioSha256,
      windowStartSeconds,
      windowEndSeconds,
      montageStartSeconds,
      montageEndSeconds
    });
    montageCursor = montageEndSeconds + (index < selectedCuts.length - 1 ? request.gapSeconds : 0);
  }

  if (request.montageFile) await concatAudio({ clips, gapSeconds: request.gapSeconds, outputFile: request.montageFile });
  if (request.activityReportFile) {
    const decodePcm = adapters.decodeAudioPcm ?? decodeAudioPcm;
    const analyzeActivity = adapters.analyzeAudioActivity ?? analyzeAudioActivity;
    const pcmBytes = await decodePcm(request.audioFile);
    const activity = analyzeActivity(pcmBytes, {
      frameMs: request.activityFrameMs ?? DEFAULT_ACTIVITY_FRAME_MS,
      hopMs: request.activityHopMs ?? DEFAULT_ACTIVITY_HOP_MS,
      energyFloorDbfs: request.activityEnergyFloorDbfs ?? DEFAULT_ACTIVITY_ENERGY_FLOOR_DBFS
    });
    await writeFile(request.activityReportFile, renderActivityReportPya({
      audioFile: request.audioFile,
      audioSha256: audioHash,
      activity
    }), "utf8");
  }
  const activityHash = request.activityReportFile ? await sha256File(request.activityReportFile) : "";
  const manifestText = renderPreparedManifestPya({
    request,
    audioDuration,
    audioHash,
    cutsHash,
    activityHash,
    clips,
    scope: request.scope ?? "selected",
    montageDuration: montageCursor
  });
  await writeFile(request.hearBatchFile, renderHearBatchPya({ request, clips }), "utf8");
  await writeFile(request.manifestFile, manifestText, "utf8");
  const transcriptRecords = [
    {
      kind: "full-track",
      cutId: 0,
      inputFile: request.audioFile,
      inputSha256: audioHash,
      outputFile: request.fullTrackAsrFile,
      outputSha256: "",
      sourceOffsetSeconds: 0
    },
    ...clips.map((clip) => ({
      kind: "cut",
      cutId: clip.cut.index,
      inputFile: clip.clipFile,
      inputSha256: clip.audioSha256,
      outputFile: clip.transcriptFile,
      outputSha256: "",
      sourceOffsetSeconds: clip.windowStartSeconds
    }))
  ];
  await writeFile(request.transcriptManifestFile, renderTranscriptManifestPya({
    manifest: {
      sourceAudioSha256: audioHash,
      sourceCutsSha256: cutsHash,
      asrBackend: "qwen",
      asrChunkMaxSeconds: request.asrChunkMaxSeconds
    },
    records: transcriptRecords,
    status: "pending"
  }), "utf8");
  if (request.reportRequestFile) {
    await mkdir(path.dirname(request.reportRequestFile), { recursive: true });
    await writeFile(request.reportRequestFile, renderReportRequestPya(request), "utf8");
  }
  return {
    audioDuration,
    clips,
    selectedCutIds,
    montageDuration: request.montageFile ? montageCursor : 0,
    montageFile: request.montageFile,
    manifestFile: request.manifestFile,
    hearBatchFile: request.hearBatchFile,
    transcriptDirectory: request.transcriptDirectory,
    transcriptManifestFile: request.transcriptManifestFile,
    fullTrackAsrFile: request.fullTrackAsrFile,
    activityReportFile: request.activityReportFile,
    missingCutProposalsFile: request.missingCutProposalsFile
  };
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

export function renderAuditReportPya({ request, results, audioDuration, missingProposals = [], activitySpans = [], globalAlignment = null }) {
  const reviewCount = results.filter((result) => result.status === "review").length + missingProposals.length;
  const candidateCount = results.filter((result) => result.candidate).length
    + missingProposals.filter((proposal) => proposal.candidateIncluded).length;
  const instrumentalCount = activitySpans.filter((span) => span.label === "music/no-vocal-likely").length;
  const lines = [];
  pushTextFact(lines, "audit summary", `Audited ${results.length} selected cuts; ${reviewCount} review items; ${candidateCount} candidate intervals; ${instrumentalCount} likely no-vocal spans.`);
  pushTextFact(lines, "audit source audio", request.sourceAudioFile ?? "");
  pushTextFact(lines, "audit source cuts", request.sourceCutsFile ?? "");
  pushTextFact(lines, "audit full track ASR captions", request.fullTrackAsrFile ?? "");
  pushTextFact(lines, "audit activity report", request.activityReportFile ?? "");
  pushTextFact(lines, "audit activity report sha256", request.activityReportSha256 ?? "");
  pushTextFact(lines, "audit transcript manifest", request.transcriptManifestFile ?? "");
  pushNumberFact(lines, "audit source duration seconds", audioDuration);
  pushIdsFact(lines, "audit selected cut ids", results.map((result) => result.cutId));
  if (globalAlignment) {
    pushNumberFact(lines, "audit global expected token count", globalAlignment.expectedWords.length);
    pushNumberFact(lines, "audit global ASR token count", globalAlignment.actualWords.length);
    pushNumberFact(lines, "audit global matched token count", globalAlignment.alignment.matched.length);
    pushNumberFact(lines, "audit global missing token count", globalAlignment.alignment.missing.length);
    pushNumberFact(lines, "audit global unmatched token count", globalAlignment.alignment.extra.length);
    pushTextFact(lines, "audit global alignment ambiguous", globalAlignment.alignment.ambiguous ? "true" : "false");
  }
  for (const result of results) {
    const prefix = `audit cut ${String(result.cutId).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} status`, result.status);
    pushTextFact(lines, `${prefix} expected lyric`, result.expectedText);
    pushTextFact(lines, `${prefix} ASR transcript`, result.transcript);
    pushTextFact(lines, `${prefix} ASR context before`, result.contextBefore.join(" "));
    pushTextFact(lines, `${prefix} ASR context after`, result.contextAfter.join(" "));
    pushTextFact(lines, `${prefix} alignment`, result.alignment.operations.map((op) => {
      if (op.type === "match") return `${op.ambiguous ? "?" : "="}${op.expected}`;
      if (op.type === "missing") return `-${op.expected}`;
      if (op.type === "extra") return `+${op.actual}`;
      return `${op.expected}->${op.actual}`;
    }).join(" "));
    pushTextFact(lines, `${prefix} flags`, result.flags.join(", "));
    pushTextFact(lines, `${prefix} recommendation`, result.recommendation);
    if (result.candidateIssue) pushTextFact(lines, `${prefix} candidate issue`, result.candidateIssue);
    pushNumberFact(lines, `${prefix} current start seconds`, result.since);
    pushNumberFact(lines, `${prefix} current end seconds`, result.until);
    pushNumberFact(lines, `${prefix} speech start seconds`, result.speechStartSeconds);
    pushNumberFact(lines, `${prefix} speech end seconds`, result.speechEndSeconds);
    pushNumberFact(lines, `${prefix} lead silence seconds`, result.leadSilenceSeconds);
    pushNumberFact(lines, `${prefix} tail silence seconds`, result.tailSilenceSeconds);
    pushNumberFact(lines, `${prefix} spill before seconds`, result.spillBeforeSeconds);
    pushNumberFact(lines, `${prefix} spill after seconds`, result.spillAfterSeconds);
    pushNumberFact(lines, `${prefix} words per second`, result.wordsPerSecond);
    pushTextFact(lines, `${prefix} word level timestamps`, result.wordLevelTimestamps ? "true" : "false");
    pushTextFact(lines, `${prefix} transcript file`, result.transcriptFile ?? "");
    pushTextFact(lines, `${prefix} transcript sha256`, result.transcriptSha256 ?? "");
    pushTextFact(lines, `${prefix} ASR segments`, result.segments.map((segment) =>
      `${formatSeconds(segment.start)}-${formatSeconds(segment.end)}:${segment.text}`
    ).join(" | "));
    if (result.candidate) {
      pushNumberFact(lines, `${prefix} candidate start seconds`, result.candidate.since);
      pushNumberFact(lines, `${prefix} candidate end seconds`, result.candidate.until);
    }
  }
  pushIdsFact(lines, "audit missing lyric ids", missingProposals.map((_, index) => index + 1));
  for (const [index, proposal] of missingProposals.entries()) {
    const prefix = `audit missing lyric ${String(index + 1).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} status`, proposal.status);
    pushTextFact(lines, `${prefix} draft ASR text`, proposal.text);
    pushNumberFact(lines, `${prefix} word start seconds`, proposal.sinceWord);
    pushNumberFact(lines, `${prefix} word end seconds`, proposal.untilWord);
    pushNumberFact(lines, `${prefix} active audio ratio`, proposal.activity.activeRatio);
    pushNumberFact(lines, `${prefix} vocal likely ratio`, proposal.activity.vocalRatio);
    pushTextFact(lines, `${prefix} sufficient run evidence`, proposal.sufficientRunEvidence ? "true" : "false");
    pushTextFact(lines, `${prefix} alignment ambiguous`, proposal.alignmentAmbiguous ? "true" : "false");
    pushTextFact(lines, `${prefix} candidate included`, proposal.candidateIncluded ? "true" : "false");
    pushTextFact(lines, `${prefix} candidate issue`, proposal.candidateIssue);
    if (proposal.cut) {
      pushNumberFact(lines, `${prefix} proposed cut id`, proposal.cut.index);
      pushNumberFact(lines, `${prefix} proposed start seconds`, proposal.cut.since);
      pushNumberFact(lines, `${prefix} proposed end seconds`, proposal.cut.until);
    }
  }
  pushIdsFact(lines, "audit activity span ids", activitySpans.map((_, index) => index + 1));
  for (const [index, span] of activitySpans.entries()) {
    const prefix = `audit activity span ${String(index + 1).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} class`, span.label);
    pushTextFact(lines, `${prefix} DSP class`, span.dspLabel);
    pushTextFact(lines, `${prefix} ASR words present`, span.asrWordCount > 0 ? "true" : "false");
    pushTextFact(lines, `${prefix} unassigned no-ASR interval`, span.asrWordCount === 0 ? "true" : "false");
    pushNumberFact(lines, `${prefix} start seconds`, span.start);
    pushNumberFact(lines, `${prefix} end seconds`, span.end);
    pushNumberFact(lines, `${prefix} rms dbfs`, span.rmsDbfs);
    pushNumberFact(lines, `${prefix} pitch hz`, span.pitchHz);
    pushNumberFact(lines, `${prefix} voice score`, span.voiceScore);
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

function parseSrtSegments(text) {
  return normalizedSegments(parseSrtToCuts(text).map((cue) => ({
    start: cue.since,
    end: cue.until,
    text: cue.obText
  })));
}

function activitySpansWithTranscript(activitySpans, transcriptSegments) {
  return activitySpans.map((span) => {
    const asrWordCount = transcriptSegments.filter((segment) => segment.start < span.end && segment.end > span.start).length;
    const dspLabel = span.label;
    return {
      ...span,
      dspLabel,
      asrWordCount,
      label: asrWordCount > 0 ? "vocal-likely" : dspLabel === "vocal-likely" ? "uncertain" : dspLabel
    };
  });
}

function reconcileCandidateSetWithMissing(results, missingProposals) {
  const resultConflicts = new Set();
  const missingConflicts = new Set();
  const intervals = [
    ...results.filter((result) => result.candidate).map((result) => ({
      kind: "existing",
      cutId: result.cutId,
      start: result.candidate.since,
      end: result.candidate.until
    })),
    ...missingProposals.map((proposal, index) => proposal.cut ? ({
      kind: "missing",
      index,
      cutId: proposal.cut.index,
      start: proposal.cut.since,
      end: proposal.cut.until
    }) : null).filter(Boolean)
  ].sort((a, b) => a.start - b.start || a.cutId - b.cutId);
  for (let index = 0; index < intervals.length - 1; index += 1) {
    for (let nextIndex = index + 1; nextIndex < intervals.length; nextIndex += 1) {
      const current = intervals[index];
      const next = intervals[nextIndex];
      if (current.end <= next.start) break;
      if (current.kind === "existing") resultConflicts.add(current.cutId);
      else missingConflicts.add(current.index);
      if (next.kind === "existing") resultConflicts.add(next.cutId);
      else missingConflicts.add(next.index);
    }
  }
  const reconciledResults = results.map((result) => {
    if (!resultConflicts.has(result.cutId)) return result;
    return {
      ...result,
      candidate: null,
      candidateIssue: "candidate interval overlaps another existing or missing-lyric proposal; manual review required",
      flags: [...new Set([...result.flags, "candidate-boundary-conflict"])],
      status: "review",
      recommendation: "candidate interval overlaps another proposed interval; inspect the neighboring lyric cuts manually"
    };
  });
  const reconciledMissing = missingProposals.map((proposal, index) => missingConflicts.has(index)
    ? {
      ...proposal,
      candidateIncluded: false,
      candidateIssue: `${proposal.candidateIssue}; proposed interval overlaps another candidate`
    }
    : { ...proposal, candidateIncluded: Boolean(proposal.cut) });
  return { results: reconciledResults, missingProposals: reconciledMissing };
}

function expectedTranscriptRecords(manifest) {
  return [
    {
      kind: "full-track",
      cutId: 0,
      inputFile: manifest.sourceAudioFile,
      inputSha256: manifest.sourceAudioSha256,
      outputFile: manifest.fullTrackAsrFile,
      sourceOffsetSeconds: 0
    },
    ...manifest.clips.map((clip) => ({
      kind: "cut",
      cutId: clip.cut.index,
      inputFile: clip.clipFile,
      inputSha256: clip.audioSha256,
      outputFile: clip.transcriptFile,
      sourceOffsetSeconds: clip.windowStartSeconds
    }))
  ];
}

async function readTranscriptSet({ manifest, request, readFile }) {
  const transcriptManifestFile = request.transcriptManifestFile || manifest.transcriptManifestFile;
  if (!transcriptManifestFile || path.resolve(transcriptManifestFile) !== path.resolve(manifest.transcriptManifestFile)) {
    throw new Error("lyric timing audit defective: transcript manifest path differs from preparation");
  }
  if (!request.fullTrackAsrFile || path.resolve(request.fullTrackAsrFile) !== path.resolve(manifest.fullTrackAsrFile)) {
    throw new Error("lyric timing audit defective: full-track ASR path differs from preparation");
  }
  const payload = await pyaFileToJson(transcriptManifestFile);
  const transcriptManifest = readTranscriptManifest(payload);
  if (transcriptManifest.sourceAudioSha256 !== manifest.sourceAudioSha256
    || transcriptManifest.sourceCutsSha256 !== manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: transcript manifest source fingerprints do not match preparation");
  }
  if (!["pending", "sealed"].includes(transcriptManifest.status)) {
    throw new Error(`lyric timing audit defective: invalid transcript manifest status ${transcriptManifest.status}`);
  }
  if (transcriptManifest.asrBackend !== manifest.asrBackend
    || transcriptManifest.asrChunkMaxSeconds !== manifest.asrChunkMaxSeconds) {
    throw new Error("lyric timing audit defective: transcript manifest ASR configuration differs from preparation");
  }
  const expectedRecords = expectedTranscriptRecords(manifest);
  if (transcriptManifest.records.length !== expectedRecords.length) {
    throw new Error("lyric timing audit defective: transcript manifest record count differs from preparation");
  }
  const outputs = new Map();
  const sealedRecords = [];
  for (const expected of expectedRecords) {
    const record = transcriptManifest.records.find((candidate) => candidate.kind === expected.kind && candidate.cutId === expected.cutId);
    if (!record
      || path.resolve(record.inputFile) !== path.resolve(expected.inputFile)
      || record.inputSha256 !== expected.inputSha256
      || path.resolve(record.outputFile) !== path.resolve(expected.outputFile)
      || Math.abs(record.sourceOffsetSeconds - expected.sourceOffsetSeconds) > 1e-6) {
      throw new Error(`lyric timing audit defective: transcript manifest mapping mismatch for ${expected.kind} ${expected.cutId}`);
    }
    if (expected.kind === "cut") {
      const currentClipHash = await sha256File(expected.inputFile);
      if (currentClipHash !== expected.inputSha256) {
        throw new Error(`lyric timing audit defective: prepared audio clip ${expected.cutId} changed after preparation`);
      }
    }
    const text = await readFile(expected.outputFile, "utf8");
    const outputSha256 = sha256Text(text);
    if (transcriptManifest.status === "sealed" && record.outputSha256 !== outputSha256) {
      throw new Error(`lyric timing audit defective: ASR transcript ${expected.kind} ${expected.cutId} changed after sealing`);
    }
    const key = expected.kind === "full-track" ? "full-track" : `cut:${expected.cutId}`;
    outputs.set(key, { text, outputSha256, outputFile: expected.outputFile });
    sealedRecords.push({ ...expected, outputSha256 });
  }
  return { transcriptManifestFile, transcriptManifest, outputs, sealedRecords };
}

async function readAndValidateActivityReport(request, manifest) {
  const activityReportFile = request.activityReportFile || manifest.activityReportFile;
  if (!activityReportFile || path.resolve(activityReportFile) !== path.resolve(manifest.activityReportFile)) {
    throw new Error("lyric timing audit defective: activity report path differs from preparation");
  }
  if (!manifest.activityReportSha256 || await sha256File(activityReportFile) !== manifest.activityReportSha256) {
    throw new Error("lyric timing audit defective: activity report changed after preparation");
  }
  const payload = await pyaFileToJson(activityReportFile);
  const activity = readActivityReport(payload);
  if (activity.detector !== "deterministic-dsp-v1"
    || activity.sourceAudioSha256 !== manifest.sourceAudioSha256
    || path.resolve(activity.sourceAudio) !== path.resolve(manifest.sourceAudioFile)
    || !Number.isFinite(activity.duration)
    || Math.abs(activity.duration - manifest.sourceDurationSeconds) > Math.max(0.05, manifest.sourceDurationSeconds * 0.001)) {
    throw new Error("lyric timing audit defective: activity report does not match source audio");
  }
  const allowedLabels = new Set(["near-silence", "music/no-vocal-likely", "vocal-likely", "uncertain"]);
  let previousEnd = 0;
  for (const span of activity.spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)
      || span.start < previousEnd - 1e-6 || span.end <= span.start
      || span.end > manifest.sourceDurationSeconds + 0.1 || !allowedLabels.has(span.label)) {
      throw new Error("lyric timing audit defective: activity report has invalid or overlapping spans");
    }
    previousEnd = span.end;
  }
  return activity;
}

export function retimeCutsFromAsr({
  cuts = [],
  segments = [],
  audioDuration = Infinity,
  leadInSeconds = DEFAULT_LEAD_IN_SECONDS,
  tailOutSeconds = DEFAULT_TAIL_OUT_SECONDS,
  minMatchRatio = 0.5,
  boundaryToleranceSeconds = DEFAULT_BOUNDARY_TOLERANCE_SECONDS
}) {
  const normalizedCuts = normalizeCuts(cuts, { allowEmpty: true });
  const expectedWords = normalizedCuts.flatMap((cut) => tokenize(cut.obText).map((token) => ({
    token,
    cutId: cut.index,
    since: cut.since,
    until: cut.until
  })));
  const actualWords = transcriptWords(segments);
  const alignment = alignTimedTokens(expectedWords, actualWords);
  const timingByCut = new Map();
  for (const operation of alignment.operations) {
    if (operation.type !== "match" && operation.type !== "substitution") continue;
    const expected = expectedWords[operation.expectedIndex];
    const actual = actualWords[operation.actualIndex];
    if (!expected || !actual) continue;
    const bucket = timingByCut.get(expected.cutId) ?? { starts: [], ends: [], matchedStarts: [], matchedEnds: [], matched: 0, substituted: 0, ambiguous: false };
    bucket.starts.push(actual.start);
    bucket.ends.push(actual.end);
    // Only exact matches anchor the window; a substitution means the ASR heard a different
    // word, which is evidence of misalignment rather than a trustworthy timing anchor.
    if (operation.type === "match") {
      bucket.matchedStarts.push(actual.start);
      bucket.matchedEnds.push(actual.end);
    }
    if (operation.type === "match") bucket.matched += 1;
    else bucket.substituted += 1;
    if (operation.ambiguous) bucket.ambiguous = true;
    timingByCut.set(expected.cutId, bucket);
  }
  // Pass 1: derive each cut's candidate window straight from its matched ASR span. The
  // alignment already tags every token with its cut, so no stale original-window filter is
  // needed here; filtering by the original window discarded the leading words that prove a
  // cut must move earlier.
  const candidateByCut = new Map();
  for (const cut of normalizedCuts) {
    const bucket = timingByCut.get(cut.index);
    if (!bucket || bucket.matchedStarts.length === 0) {
      candidateByCut.set(cut.index, { since: cut.since, until: cut.until });
      continue;
    }
    candidateByCut.set(cut.index, {
      since: Math.max(0, Math.min(...bucket.matchedStarts) - leadInSeconds),
      until: Math.min(Number(audioDuration), Math.max(...bucket.matchedEnds) + tailOutSeconds)
    });
  }
  const retimed = normalizedCuts.map((cut, position) => {
    const expectedCount = tokenize(cut.obText).length;
    const bucket = timingByCut.get(cut.index);
    const matchedCount = bucket ? bucket.matched + bucket.substituted : 0;
    const matchRatio = expectedCount > 0 ? matchedCount / expectedCount : 0;
    const candidate = candidateByCut.get(cut.index);
    const candidateSince = candidate.since;
    const candidateUntil = candidate.until;
    const ratioOk = Boolean(bucket) && matchedCount > 0 && matchRatio >= minMatchRatio && !bucket.ambiguous;
    const previousCandidate = position > 0 ? candidateByCut.get(normalizedCuts[position - 1].index) : null;
    const nextCandidate = position < normalizedCuts.length - 1 ? candidateByCut.get(normalizedCuts[position + 1].index) : null;
    const tolerance = nonNegativeNumber(boundaryToleranceSeconds, DEFAULT_BOUNDARY_TOLERANCE_SECONDS);
    // Trust a re-time when the matched ASR span is contiguous with the preceding cut's candidate,
    // not merely when it overlaps the stale original window. A cut whose lyric is sung earlier than
    // its stale window lands entirely before that window; requiring overlap rejected exactly the
    // early-start corrections this pass exists to make. Cross-cut jumps are still blocked by
    // keepsNeighbours below, which compares candidate windows on both sides.
    const matchedIsPlausible = Boolean(bucket)
      && Math.min(...bucket.starts) < cut.until
      && (!previousCandidate || Math.min(...bucket.starts) >= previousCandidate.until - tolerance);
    // Compare neighbours on their CANDIDATE windows, not the stale originals: a run of cuts
    // that all shift earlier together must not be rejected for overlapping the pre-shift map.
    const keepsNeighbours = (!previousCandidate || candidateSince >= previousCandidate.until - tolerance)
      && (!nextCandidate || candidateUntil <= nextCandidate.since + tolerance);
    const verified = ratioOk && matchedIsPlausible && keepsNeighbours;
    const since = verified ? candidateSince : cut.since;
    const until = verified ? candidateUntil : cut.until;
    const moved = Math.abs(since - cut.since) > 0.001 || Math.abs(until - cut.until) > 0.001;
    return {
      ...cut,
      originalSince: cut.since,
      originalUntil: cut.until,
      since,
      until,
      expectedCount,
      matchedCount,
      matchRatio,
      ambiguous: Boolean(bucket?.ambiguous),
      matchedIsPlausible,
      status: !verified ? "unverified" : moved ? "retimed" : "unchanged"
    };
  });
  // Reconciliation: padding can make adjacent cuts overlap. Sort by start time and clamp
  // each cut's end to the next cut's start so the corrected series stays monotonic.
  retimed.sort((a, b) => a.since - b.since || a.index - b.index);
  for (let index = 0; index < retimed.length - 1; index += 1) {
    const nextStart = retimed[index + 1].since;
    if (retimed[index].until > nextStart) retimed[index].until = nextStart;
  }
  return { alignment, expectedWords, actualWords, retimed };
}

export function recoverUncoveredLyricRuns({
  retimedCuts = [],
  segments = [],
  activitySegments = [],
  audioDuration = Infinity,
  maxGapSeconds = DEFAULT_UNMATCHED_GAP_SECONDS,
  minVocalCoverageRatio = 0.5,
  leadInSeconds = DEFAULT_LEAD_IN_SECONDS,
  tailOutSeconds = DEFAULT_TAIL_OUT_SECONDS,
  boundaryToleranceSeconds = DEFAULT_BOUNDARY_TOLERANCE_SECONDS,
  startIndex = 1
}) {
  const actualWords = transcriptWords(segments);
  const intervals = retimedCuts.map((cut) => ({ since: Number(cut.since), until: Number(cut.until) }));
  const uncovered = actualWords.filter((word) => !intervals.some((interval) => word.start < interval.until && word.end > interval.since));
  const clusters = [];
  for (const word of uncovered) {
    const current = clusters.at(-1);
    if (current && word.start - current.words.at(-1).end <= maxGapSeconds) current.words.push(word);
    else clusters.push({ words: [word] });
  }
  const minCoverage = Math.min(1, Math.max(0, Number(minVocalCoverageRatio) || 0));
  let nextId = Math.max(startIndex, ...retimedCuts.map((cut) => Number(cut.index) || 0)) + 1;
  const recovered = [];
  for (const { words } of clusters) {
    const sinceWord = Math.min(...words.map((word) => word.start));
    const untilWord = Math.max(...words.map((word) => word.end));
    const coverage = activityCoverage(sinceWord, untilWord, activitySegments);
    const wordLevel = words.every((word) => word.segmentWordCount === 1);
    const vocalConfirmed = coverage.vocalRatio >= minCoverage && coverage.vocalSeconds > 0;
    const hasAudioEvidence = coverage.activeRatio >= 0.5 && coverage.activeSeconds > 0;
    const sufficientRun = words.length >= 2 || (untilWord - sinceWord >= 0.35 && vocalConfirmed);
    if (!hasAudioEvidence || !sufficientRun || !wordLevel) continue;
    const since = Math.max(0, sinceWord - leadInSeconds);
    const until = Math.min(Number(audioDuration), untilWord + tailOutSeconds);
    if (until <= since) continue;
    const tolerance = nonNegativeNumber(boundaryToleranceSeconds, DEFAULT_BOUNDARY_TOLERANCE_SECONDS);
    const overlapsRetimed = intervals.some((interval) => since < interval.until - tolerance && until > interval.since + tolerance);
    if (overlapsRetimed) continue;
    recovered.push({
      index: nextId,
      name: `cut ${String(nextId).padStart(3, "0")}`,
      since,
      until,
      obText: words.map((word) => word.surface).join(" "),
      source: "recovered",
      matchRatio: 1,
      matchedCount: words.length,
      expectedCount: words.length,
      ambiguous: false,
      status: "recovered",
      vocalRatio: coverage.vocalRatio,
      activeRatio: coverage.activeRatio
    });
    nextId += 1;
  }
  return recovered;
}

function partitionAsrPhrases(words, pauseThresholdSeconds) {
  const phrases = [];
  let current = [words[0]];
  for (let i = 1; i < words.length; i += 1) {
    if (words[i].start - words[i - 1].end >= pauseThresholdSeconds) {
      phrases.push(current);
      current = [words[i]];
    } else {
      current.push(words[i]);
    }
  }
  phrases.push(current);
  return phrases;
}

function splitPhraseByWordCount(phrase, maxWords) {
  if (phrase.length <= maxWords) return [phrase];
  let bestGap = -1;
  let bestIndex = -1;
  for (let i = 1; i < phrase.length; i += 1) {
    const gap = phrase[i].start - phrase[i - 1].end;
    if (gap > bestGap) {
      bestGap = gap;
      bestIndex = i;
    }
  }
  if (bestIndex > 0 && bestGap >= 0.1) {
    return [
      ...splitPhraseByWordCount(phrase.slice(0, bestIndex), maxWords),
      ...splitPhraseByWordCount(phrase.slice(bestIndex), maxWords)
    ];
  }
  const chunks = [];
  for (let i = 0; i < phrase.length; i += maxWords) chunks.push(phrase.slice(i, i + maxWords));
  return chunks;
}

function correlateRecutPhraseText(phrase, originalCuts) {
  const phraseTokens = phrase.map((word) => normalizeToken(word.surface)).filter(Boolean);
  let bestCut = null;
  let bestScore = 0;
  for (const cut of originalCuts) {
    const cutTokens = tokenize(cut.obText);
    if (!cutTokens.length) continue;
    const cutSet = new Set(cutTokens);
    const overlap = phraseTokens.filter((token) => cutSet.has(token)).length;
    const score = overlap / Math.max(phraseTokens.length, cutTokens.length);
    if (score > bestScore) {
      bestScore = score;
      bestCut = cut;
    }
  }
  if (bestCut && bestScore >= 0.5) {
    return { text: bestCut.obText, source: "recut-correlated" };
  }
  return { text: phrase.map((word) => word.surface).join(" "), source: "recut-asr" };
}

export function recutFromAsrPhrases({
  segments = [],
  originalCuts = [],
  audioDuration = Infinity,
  pauseThresholdSeconds = 0.25,
  maxWordsPerPhrase = 12,
  // The recut series is contiguous, so pad to the exact matched ASR span; padding pushes cuts
  // into their neighbours (matches the retime path's zero-padding choice).
  leadInSeconds = 0,
  tailOutSeconds = 0,
  startIndex = 1
}) {
  const words = transcriptWords(segments);
  if (!words.length) return { cuts: [], phrases: [] };
  const phrases = partitionAsrPhrases(words, pauseThresholdSeconds);
  const capped = phrases.flatMap((phrase) => splitPhraseByWordCount(phrase, maxWordsPerPhrase));
  const cuts = capped.map((phrase, position) => {
    const index = startIndex + position;
    const text = correlateRecutPhraseText(phrase, originalCuts);
    return {
      index,
      name: `cut ${String(index).padStart(3, "0")}`,
      since: Math.max(0, phrase[0].start - nonNegativeNumber(leadInSeconds, DEFAULT_LEAD_IN_SECONDS)),
      until: Math.min(Number(audioDuration), phrase.at(-1).end + nonNegativeNumber(tailOutSeconds, DEFAULT_TAIL_OUT_SECONDS)),
      obText: text.text,
      source: text.source,
      matchRatio: 1,
      matchedCount: phrase.length,
      expectedCount: phrase.length,
      ambiguous: false,
      status: "recut"
    };
  });
  return { cuts, phrases: capped };
}

// Recut driven by known-lyric → ASR alignment instead of the ASR's own transcription. The lyric
// supplies the cut structure and text; alignTimedTokens maps each lyric word onto the ASR word
// stream, and each cut is re-timed to the span of its matched ASR words. Substitutions are not
// trusted as timing anchors (they mean the ASR heard a different word). Cuts whose lyric never
// matched keep their original window so the series stays complete.
export function recutFromAlignedLyrics({
  originalCuts = [],
  segments = [],
  audioDuration = Infinity,
  leadInSeconds = 0,
  tailOutSeconds = 0
}) {
  const normalizedCuts = normalizeCuts(originalCuts, { allowEmpty: true });
  const expectedWords = normalizedCuts.flatMap((cut) => tokenize(cut.obText).map((token) => ({
    token,
    cutId: cut.index,
    since: cut.since,
    until: cut.until
  })));
  const actualWords = transcriptWords(segments);
  // A soft time prior (scale 8) biases repeated "i am"/"love" tokens toward the occurrence nearest
  // each cut's source window without making a correct-but-early match cost more than a substitution.
  const alignment = alignTimedTokens(expectedWords, actualWords, { timePenaltyScaleSeconds: 8 });
  const matchedByCut = new Map();
  for (const operation of alignment.operations) {
    if (operation.type !== "match") continue;
    const expected = expectedWords[operation.expectedIndex];
    const actual = actualWords[operation.actualIndex];
    if (!expected || !actual) continue;
    const bucket = matchedByCut.get(expected.cutId) ?? { starts: [], ends: [] };
    bucket.starts.push(actual.start);
    bucket.ends.push(actual.end);
    matchedByCut.set(expected.cutId, bucket);
  }
  const cuts = normalizedCuts.map((cut) => {
    const bucket = matchedByCut.get(cut.index);
    const expectedCount = tokenize(cut.obText).length;
    const matchedCount = bucket ? bucket.starts.length : 0;
    const matchRatio = expectedCount > 0 ? matchedCount / expectedCount : 0;
    // A match is only trusted when it covers most of the cut's words. When the ASR skipped a sung
    // phrase and only caught a stray tail word, the matched span is a sliver; keep the proven source
    // window instead of collapsing the cut onto it.
    const hasMatch = Boolean(bucket) && bucket.starts.length > 0 && matchRatio >= 0.5;
    return {
      index: cut.index,
      name: cut.name,
      since: hasMatch ? Math.max(0, Math.min(...bucket.starts) - nonNegativeNumber(leadInSeconds, 0)) : cut.since,
      until: hasMatch ? Math.min(Number(audioDuration), Math.max(...bucket.ends) + nonNegativeNumber(tailOutSeconds, 0)) : cut.until,
      obText: cut.obText,
      matchRatio,
      matchedCount,
      expectedCount,
      status: hasMatch ? "recut" : "unmatched"
    };
  });
  // Merge a lead-in fragment into the following cut when the next lyric already starts with the
  // fragment's words (e.g. "I am" right before "I am what I see, I see what I am"). Applied in
  // original cut order so the re-timed ordering never drives the merge.
  const merged = [];
  for (let index = 0; index < cuts.length; index += 1) {
    const current = cuts[index];
    const next = cuts[index + 1];
    const currentTokens = tokenize(current.obText);
    const nextTokens = tokenize(next?.obText ?? "");
    const isLeadIn = Boolean(next)
      && currentTokens.length > 0
      && nextTokens.length >= currentTokens.length
      && currentTokens.every((token, position) => nextTokens[position] === token);
    if (isLeadIn) {
      merged.push({ ...next, since: Math.min(current.since, next.since) });
      index += 1;
    } else {
      merged.push(current);
    }
  }
  merged.sort((a, b) => a.since - b.since || a.index - b.index);
  for (let index = 0; index < merged.length - 1; index += 1) {
    const nextStart = merged[index + 1].since;
    if (merged[index].until > nextStart) merged[index].until = nextStart;
  }
  return { cuts: merged, alignment };
}

// Merge two ASR passes of the same track, trusting the re-chunked "offset" pass around the
// baseline pass's chunk seams and the baseline everywhere else. Whisper mis-times words that
// straddle a fixed 15s chunk boundary; the offset pass (audio shifted so those words land
// mid-chunk) recovers them. Baseline slivers that duplicate an offset word placed at a seam are
// dropped so a mis-timed stray token cannot survive beside its corrected copy.
export function mergeAsrPreferOffsetAtBoundaries({
  baselineSegments = [],
  offsetSegments = [],
  offsetShiftSeconds = 0,
  seamSeconds = 15,
  windowSeconds = 3,
  sliverSeconds = 0.15,
  dedupHorizonSeconds = 8
}) {
  const baseline = normalizedSegments(baselineSegments);
  const rawShift = finiteNumber(offsetShiftSeconds, 0);
  const offset = normalizedSegments(offsetSegments).map((segment) => ({
    start: segment.start + rawShift,
    end: segment.end + rawShift,
    text: segment.text
  }));
  const seamStep = finiteNumber(seamSeconds, 15) > 0 ? finiteNumber(seamSeconds, 15) : 15;
  const window = Math.max(0, finiteNumber(windowSeconds, 3));
  const times = [...baseline, ...offset].flatMap((segment) => [segment.start, segment.end]);
  const maxTime = times.length ? Math.max(...times) : 0;
  const seams = [];
  for (let seam = seamStep; seam <= maxTime + seamStep; seam += seamStep) seams.push(seam);
  const inWindow = (time) => seams.some((seam) => Math.abs(time - seam) <= window);

  // Only offset segments that START inside a seam window are spliced in. Accepting a segment whose
  // end merely grazes the window would overlap a baseline token the merge already kept and corrupt
  // the recut alignment downstream.
  const offsetUsed = offset.filter((segment) => inWindow(segment.start));
  // A baseline segment is only surrendered to the offset pass when it lies entirely inside a seam
  // window. A straddler (e.g. a sustained note whose tail grazes the window) stays on the baseline
  // side, otherwise the merge would delete a long baseline token the offset pass never re-heard.
  const entirelyInWindow = (segment) => seams.some((seam) =>
    segment.start >= seam - window && segment.end <= seam + window
  );
  const baselineKept = baseline.filter((segment) => !entirelyInWindow(segment));
  const sliverCap = Math.max(0, finiteNumber(sliverSeconds, 0.15));
  const horizon = Math.max(0, finiteNumber(dedupHorizonSeconds, 8));
  const baselineMerged = baselineKept.filter((segment) => {
    if (segment.end - segment.start > sliverCap) return true;
    const duplicatedByOffset = offsetUsed.some((other) =>
      normalizeToken(other.text) === normalizeToken(segment.text)
        && Math.abs(other.start - segment.start) <= horizon
    );
    return !duplicatedByOffset;
  });
  return [...offsetUsed, ...baselineMerged].sort((a, b) => a.start - b.start || a.end - b.end);
}

function renderRealignmentReportPya({ request, retimed, recovered, alignment, audioDuration }) {
  const retimedCount = retimed.filter((cut) => cut.status === "retimed").length;
  const unchangedCount = retimed.filter((cut) => cut.status === "unchanged").length;
  const unverifiedCount = retimed.filter((cut) => cut.status === "unverified").length;
  const lines = [];
  pushTextFact(lines, "realignment summary", `Re-timed ${retimedCount} cuts; ${unchangedCount} unchanged; ${unverifiedCount} unverified; recovered ${recovered.length} lyric runs from full-track ASR.`);
  pushTextFact(lines, "realignment source audio", request.sourceAudioFile ?? "");
  pushTextFact(lines, "realignment source cuts", request.sourceCutsFile ?? "");
  pushTextFact(lines, "realignment full track ASR", request.fullTrackAsrFile ?? "");
  pushTextFact(lines, "realignment retimed cuts file", request.retimedCutsFile ?? "");
  pushNumberFact(lines, "realignment source duration seconds", audioDuration);
  pushNumberFact(lines, "realignment global expected tokens", alignment.expectedWords.length);
  pushNumberFact(lines, "realignment global ASR tokens", alignment.actualWords.length);
  pushNumberFact(lines, "realignment global matched tokens", alignment.alignment.matched.length);
  pushTextFact(lines, "realignment global alignment ambiguous", alignment.alignment.ambiguous ? "true" : "false");
  pushIdsFact(lines, "realignment cut ids", retimed.map((cut) => cut.index));
  for (const cut of retimed) {
    const prefix = `realignment cut ${String(cut.index).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} status`, cut.status);
    pushTextFact(lines, `${prefix} expected lyric`, cut.obText);
    pushNumberFact(lines, `${prefix} original start seconds`, cut.originalSince);
    pushNumberFact(lines, `${prefix} original end seconds`, cut.originalUntil);
    pushNumberFact(lines, `${prefix} retimed start seconds`, cut.since);
    pushNumberFact(lines, `${prefix} retimed end seconds`, cut.until);
    pushNumberFact(lines, `${prefix} match ratio`, cut.matchRatio);
    pushTextFact(lines, `${prefix} alignment ambiguous`, cut.ambiguous ? "true" : "false");
  }
  pushIdsFact(lines, "realignment recovered ids", recovered.map((cut) => cut.index));
  for (const cut of recovered) {
    const prefix = `realignment recovered ${String(cut.index).padStart(3, "0")}`;
    pushTextFact(lines, `${prefix} draft ASR text`, cut.obText);
    pushNumberFact(lines, `${prefix} start seconds`, cut.since);
    pushNumberFact(lines, `${prefix} end seconds`, cut.until);
    pushNumberFact(lines, `${prefix} vocal likely ratio`, cut.vocalRatio);
    pushNumberFact(lines, `${prefix} active audio ratio`, cut.activeRatio);
  }
  return `${lines.join("\n")}\n`;
}

export async function reportAsrRetime(request, adapters = {}) {
  const readFile = adapters.readFile ?? fs.readFile;
  const writeFile = adapters.writeFile ?? fs.writeFile;
  const mkdir = adapters.mkdir ?? fs.mkdir;
  const manifestPayload = await pyaFileToJson(request.manifestFile);
  const manifest = readPreparedManifest(manifestPayload);
  if (!manifest.clips.length) throw new Error("lyric timing audit defective: prepared manifest has no selected clips");
  if (request.audioFile && path.resolve(request.audioFile) !== path.resolve(manifest.sourceAudioFile)) {
    throw new Error("lyric timing audit defective: retime source audio differs from preparation");
  }
  if (request.cutsFile && path.resolve(request.cutsFile) !== path.resolve(manifest.sourceCutsFile)) {
    throw new Error("lyric timing audit defective: retime source cuts differ from preparation");
  }
  await assertDistinctPaths([
    { label: "source audio", filename: manifest.sourceAudioFile },
    { label: "source cuts", filename: manifest.sourceCutsFile },
    { label: "full-track ASR captions", filename: request.fullTrackAsrFile },
    { label: "activity report", filename: request.activityReportFile },
    { label: "retimed cuts output", filename: request.retimedCutsFile },
    { label: "retimed captions output", filename: request.retimedCaptionsFile },
    { label: "realignment report output", filename: request.realignmentReportFile }
  ]);
  if (!manifest.sourceAudioSha256 || !manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: prepared manifest is missing source fingerprints");
  }
  const [currentAudioHash, sourceCutsText] = await Promise.all([
    sha256File(manifest.sourceAudioFile),
    readFile(manifest.sourceCutsFile, "utf8")
  ]);
  if (currentAudioHash !== manifest.sourceAudioSha256 || sha256Text(sourceCutsText) !== manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: source audio or cut series changed after preparation");
  }
  const activity = await readAndValidateActivityReport(request, manifest);
  const fullTrackSegments = parseSrtSegments(await readFile(request.fullTrackAsrFile, "utf8"));
  const allCuts = normalizeCuts(parseExpectedCuts(sourceCutsText, manifest.sourceCutsFile));
  const retime = retimeCutsFromAsr({
    cuts: allCuts,
    segments: fullTrackSegments,
    audioDuration: manifest.sourceDurationSeconds,
    // The corrected series is contiguous, so re-time to the exact matched ASR span.
    // Lead-in/tail-out padding would push cuts into their neighbours.
    leadInSeconds: 0,
    tailOutSeconds: 0,
    minMatchRatio: request.minMatchRatio,
    boundaryToleranceSeconds: request.boundaryToleranceSeconds
  });
  const recovered = recoverUncoveredLyricRuns({
    retimedCuts: retime.retimed,
    segments: fullTrackSegments,
    activitySegments: activity.spans,
    audioDuration: manifest.sourceDurationSeconds,
    maxGapSeconds: request.unmatchedGapSeconds ?? manifest.unmatchedGapSeconds ?? DEFAULT_UNMATCHED_GAP_SECONDS,
    minVocalCoverageRatio: request.minVocalCoverageRatio ?? manifest.minVocalCoverageRatio ?? 0.5,
    leadInSeconds: request.leadInSeconds,
    tailOutSeconds: request.tailOutSeconds,
    boundaryToleranceSeconds: request.boundaryToleranceSeconds,
    startIndex: allCuts.reduce((maximum, cut) => Math.max(maximum, cut.index), 0)
  });
  const seriesCuts = [...retime.retimed, ...recovered].sort((a, b) => a.since - b.since || a.index - b.index);
  await mkdir(path.dirname(request.retimedCutsFile), { recursive: true });
  await writeFile(request.retimedCutsFile, renderItineraryPya({
    itineraryName: "retimed lyric cuts from full-track ASR",
    cuts: seriesCuts
  }), "utf8");
  await mkdir(path.dirname(request.retimedCaptionsFile), { recursive: true });
  await writeFile(request.retimedCaptionsFile, renderSrt(seriesCuts), "utf8");
  await mkdir(path.dirname(request.realignmentReportFile), { recursive: true });
  await writeFile(request.realignmentReportFile, renderRealignmentReportPya({
    request: {
      sourceAudioFile: manifest.sourceAudioFile,
      sourceCutsFile: manifest.sourceCutsFile,
      fullTrackAsrFile: request.fullTrackAsrFile,
      retimedCutsFile: request.retimedCutsFile
    },
    retimed: retime.retimed,
    recovered,
    alignment: retime,
    audioDuration: manifest.sourceDurationSeconds
  }), "utf8");
  return {
    retimed: retime.retimed,
    recovered,
    retimedCutsFile: request.retimedCutsFile,
    retimedCaptionsFile: request.retimedCaptionsFile,
    realignmentReportFile: request.realignmentReportFile
  };
}

export async function reportAsrTiming(request, adapters = {}) {
  const readFile = adapters.readFile ?? fs.readFile;
  const writeFile = adapters.writeFile ?? fs.writeFile;
  const mkdir = adapters.mkdir ?? fs.mkdir;
  const missingCutProposalsFile = request.missingCutProposalsFile
    || path.join(path.dirname(request.reportFile), "missing-cut-proposals.pya");
  const manifestPayload = await pyaFileToJson(request.manifestFile);
  const manifest = readPreparedManifest(manifestPayload);
  if (!manifest.clips.length) throw new Error("lyric timing audit defective: prepared manifest has no selected clips");
  if (request.audioFile && path.resolve(request.audioFile) !== path.resolve(manifest.sourceAudioFile)) {
    throw new Error("lyric timing audit defective: report source audio differs from preparation");
  }
  if (request.cutsFile && path.resolve(request.cutsFile) !== path.resolve(manifest.sourceCutsFile)) {
    throw new Error("lyric timing audit defective: report source cuts differ from preparation");
  }
  const transcriptManifestFile = request.transcriptManifestFile || manifest.transcriptManifestFile;
  await assertDistinctPaths([
    { label: "source audio", filename: manifest.sourceAudioFile },
    { label: "source cuts", filename: manifest.sourceCutsFile },
    { label: "prepared manifest", filename: request.manifestFile },
    { label: "transcript manifest", filename: transcriptManifestFile },
    { label: "full-track ASR captions", filename: request.fullTrackAsrFile },
    { label: "activity report", filename: request.activityReportFile },
    { label: "missing-cut proposals output", filename: missingCutProposalsFile },
    { label: "report output", filename: request.reportFile },
    { label: "candidate captions output", filename: request.candidateCaptionsFile },
    { label: "candidate cuts output", filename: request.candidateCutsFile },
    ...manifest.clips.map((clip) => ({ label: `per-cut ASR transcript ${clip.cut.index}`, filename: clip.transcriptFile }))
  ]);
  if (!manifest.sourceAudioSha256 || !manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: prepared manifest is missing source fingerprints");
  }
  const [currentAudioHash, sourceCutsText] = await Promise.all([
    sha256File(manifest.sourceAudioFile),
    readFile(manifest.sourceCutsFile, "utf8")
  ]);
  if (currentAudioHash !== manifest.sourceAudioSha256 || sha256Text(sourceCutsText) !== manifest.sourceCutsSha256) {
    throw new Error("lyric timing audit defective: source audio or cut series changed after preparation");
  }

  const transcriptSet = await readTranscriptSet({ manifest, request: { ...request, transcriptManifestFile }, readFile });
  const activity = await readAndValidateActivityReport(request, manifest);
  const fullTrackTranscript = transcriptSet.outputs.get("full-track");
  const fullTrackSegments = parseSrtSegments(fullTrackTranscript.text);
  const activitySpans = activitySpansWithTranscript(activity.spans, fullTrackSegments);
  const allCuts = normalizeCuts(parseExpectedCuts(sourceCutsText, manifest.sourceCutsFile));
  const sourceCutById = new Map(allCuts.map((cut) => [cut.index, cut]));
  for (const clip of manifest.clips) {
    const current = sourceCutById.get(clip.cut.index);
    if (!current || current.since !== clip.cut.since || current.until !== clip.cut.until || current.obText !== clip.cut.obText) {
      throw new Error(`lyric timing audit defective: prepared source cut ${clip.cut.index} no longer matches`);
    }
  }
  const cutPositions = new Map(allCuts.map((cut, index) => [cut.index, index]));
  const boundaryToleranceSeconds = nonNegativeNumber(request.boundaryToleranceSeconds, DEFAULT_BOUNDARY_TOLERANCE_SECONDS);
  const results = manifest.clips.map((clip) => {
    const transcript = transcriptSet.outputs.get(`cut:${clip.cut.index}`);
    const relativeSegments = parseSrtSegments(transcript.text);
    const cutPosition = cutPositions.get(clip.cut.index);
    const clipDuration = clip.windowEndSeconds - clip.windowStartSeconds;
    const outOfClipSegments = relativeSegments.some((segment) => segment.start < -boundaryToleranceSeconds
      || segment.end > clipDuration + boundaryToleranceSeconds);
    const analysis = analyzeCutTiming({
      cut: clip.cut,
      transcript: relativeSegments.map((segment) => segment.text).join(" "),
      segments: relativeSegments,
      windowStart: clip.windowStartSeconds,
      audioDuration: manifest.sourceDurationSeconds,
      silenceToleranceSeconds: request.silenceToleranceSeconds,
      boundaryToleranceSeconds,
      leadInSeconds: request.leadInSeconds,
      tailOutSeconds: request.tailOutSeconds,
      previousCut: cutPosition > 0 ? allCuts[cutPosition - 1] : null,
      nextCut: cutPosition >= 0 ? allCuts[cutPosition + 1] ?? null : null,
      extraFlags: outOfClipSegments ? ["asr-timestamp-outside-source-window"] : []
    });
    return {
      ...analysis,
      transcriptFile: transcript.outputFile,
      transcriptSha256: transcript.outputSha256,
      windowStartSeconds: clip.windowStartSeconds,
      windowEndSeconds: clip.windowEndSeconds,
      clipFile: clip.clipFile
    };
  });

  const globalDiscovery = discoverUnmatchedLyricCuts({
    cuts: allCuts,
    segments: fullTrackSegments,
    activitySegments: activity.spans,
    audioDuration: manifest.sourceDurationSeconds,
    maxGapSeconds: request.unmatchedGapSeconds ?? manifest.unmatchedGapSeconds ?? DEFAULT_UNMATCHED_GAP_SECONDS,
    minVocalCoverageRatio: request.minVocalCoverageRatio ?? manifest.minVocalCoverageRatio ?? 0.5,
    leadInSeconds: request.leadInSeconds,
    tailOutSeconds: request.tailOutSeconds
  });
  const existingResults = reconcileCandidateIntervals(results, 0);
  const { results: reconciledResults, missingProposals } = reconcileCandidateSetWithMissing(
    existingResults,
    globalDiscovery.proposals
  );
  const existingCandidates = new Map(reconciledResults
    .filter((result) => result.candidate)
    .map((result) => [result.cutId, result.candidate]));
  const candidateCuts = allCuts.map((cut) => ({ ...cut, ...(existingCandidates.get(cut.index) ?? {}) }));
  candidateCuts.push(...missingProposals.filter((proposal) => proposal.candidateIncluded).map((proposal) => proposal.cut));
  candidateCuts.sort((a, b) => a.since - b.since || a.index - b.index);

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
  await mkdir(path.dirname(missingCutProposalsFile), { recursive: true });
  await writeFile(missingCutProposalsFile, renderMissingCutProposalsPya(missingProposals), "utf8");

  const reportText = renderAuditReportPya({
    request: {
      sourceAudioFile: manifest.sourceAudioFile,
      sourceCutsFile: manifest.sourceCutsFile,
      fullTrackAsrFile: request.fullTrackAsrFile,
      activityReportFile: request.activityReportFile,
      activityReportSha256: manifest.activityReportSha256,
      transcriptManifestFile
    },
    results: reconciledResults,
    audioDuration: manifest.sourceDurationSeconds,
    missingProposals,
    activitySpans,
    globalAlignment: globalDiscovery
  });
  await mkdir(path.dirname(request.reportFile), { recursive: true });
  await writeFile(request.reportFile, reportText, "utf8");
  await writeFile(transcriptSet.transcriptManifestFile, renderTranscriptManifestPya({
    manifest: {
      sourceAudioSha256: manifest.sourceAudioSha256,
      sourceCutsSha256: manifest.sourceCutsSha256,
      asrBackend: manifest.asrBackend,
      asrChunkMaxSeconds: manifest.asrChunkMaxSeconds
    },
    records: transcriptSet.sealedRecords,
    status: "sealed"
  }), "utf8");
  return {
    results: reconciledResults,
    missingProposals,
    activitySpans,
    reportFile: request.reportFile,
    transcriptManifestFile: transcriptSet.transcriptManifestFile,
    missingCutProposalsFile,
    candidateCount: reconciledResults.filter((result) => result.candidate).length
      + missingProposals.filter((proposal) => proposal.candidateIncluded).length,
    candidateCaptionsFile: request.candidateCaptionsFile,
    candidateCutsFile: request.candidateCutsFile
  };
}

export async function runAuditRequest(request, adapters = {}) {
  if (request.operation === "prepare") return prepareSelectedAudio(request, adapters);
  if (request.operation === "report") return reportAsrTiming(request, adapters);
  if (request.operation === "retime") return reportAsrRetime(request, adapters);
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
  const primary = request.operation === "prepare"
    ? result.hearBatchFile
    : request.operation === "retime"
      ? result.retimedCutsFile
      : result.reportFile;
  process.stdout.write(`${request.operation}: ${primary}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${String(error?.message ?? error)}\n`);
    process.exit(1);
  });
}
