#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from "node:url";
import {
  deriveCoverOverlayText,
  verifyCoverOverlayText,
  renderDeterministicOverlay,
  runCoverOverlayStage,
  writePyaReport,
} from "../program/library/reporter_shared/cover-overlay-stage.mjs";
import { runCoverPromptifyStage, buildRetryPromptForBackgroundRisk } from "../program/library/reporter_shared/cover-promptify-stage.mjs";
import { selectCoverOverlaySource } from "../program/library/reporter_shared/cover-overlay-source.mjs";
import { diagnoseCoverBackground } from "../program/library/reporter_shared/cover-background-diagnostics.mjs";
import { resolveVisionModel } from "../program/runtime/gpu/text-model.mjs";
import { appendYoutubeExtractorArgs } from "../program/library/reporter_shared/youtube-extractor-args.mjs";

const COMMAND_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(COMMAND_DIR, "..");
const DEFAULT_STYLE = 'bold civic poster background, high contrast, simple geometry, strong readability';
const ALLOW_SYMBOLIC_FALLBACK = String(process.env.COVER_ALLOW_SYMBOLIC_FALLBACK || "0").trim() === "1";
const NEGATIVE_PROMPT_BASE = [
  "text",
  "letters",
  "words",
  "numbers",
  "typography",
  "caption",
  "headline",
  "title",
  "sign",
  "signage",
  "banner",
  "logo",
  "watermark",
  "ui",
  "interface",
].join(", ");
const NEGATIVE_PROMPT_STRICT = `${NEGATIVE_PROMPT_BASE}, paragraph, sentence, subtitle, label, document, newspaper, poster`;

function usage() {
  return [
    'Usage: node command/draw_meeting_cover_from_transcript_folder.mjs <transcript_dir> [prefix] [style]',
    'Example: node command/draw_meeting_cover_from_transcript_folder.mjs world/house/owen-sound-reporter/artifacts/.../transcript meeting-qwen-auto-normalized',
  ].join('\n');
}

function existsFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function safeReadText(filePath, fallback = '') {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return fallback;
  }
}

function safeReadJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function firstHttpUrl(values) {
  const list = Array.isArray(values) ? values : [values];
  return String(list.find((value) => /^https?:\/\//iu.test(String(value || '').trim())) || '').trim();
}

function findLocalSourceVideo(meetingDir) {
  const videoExt = /\.(?:mp4|mkv|webm|mov|m4v)$/iu;
  for (const dir of [path.join(meetingDir, 'source'), path.join(meetingDir, 'transcript')]) {
    if (!fs.existsSync(dir)) continue;
    const found = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && videoExt.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .find(existsFile);
    if (found) return found;
  }
  return '';
}

function youtubeVideoId(sourceUrl) {
  try {
    const url = new URL(String(sourceUrl || '').trim());
    if (url.hostname === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] || '';
    if (!/(?:^|\.)youtube\.com$/iu.test(url.hostname)) return '';
    const queryId = String(url.searchParams.get('v') || '').trim();
    if (queryId) return queryId;
    const parts = url.pathname.split('/').filter(Boolean);
    if (['embed', 'shorts', 'live'].includes(parts[0])) return parts[1] || '';
  } catch {
    return '';
  }
  return '';
}

export function ytDlpExtractorArgs(sourceUrl = "", extractorArgs = undefined) {
  const configured = extractorArgs === undefined
    ? (process.env.ANDRII_YTDLP_EXTRACTOR_ARGS || process.env.YTDLP_EXTRACTOR_ARGS || "")
    : extractorArgs;
  return appendYoutubeExtractorArgs([], sourceUrl, configured);
}

async function downloadYoutubeSourceThumbnail(sourceUrl, sourceDir) {
  const videoId = youtubeVideoId(sourceUrl);
  if (!videoId) return '';
  const outputPath = path.join(sourceDir, 'meeting-cover-source-thumbnail.jpg');
  if (existsFile(outputPath) && fs.statSync(outputPath).size >= 10_000) return outputPath;
  for (const quality of ['maxresdefault', 'sddefault', 'hqdefault']) {
    try {
      const res = await fetch(`https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/${quality}.jpg`, {
        signal: AbortSignal.timeout(30_000),
      });
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !contentType.startsWith('image/')) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length < 10_000) continue;
      fs.writeFileSync(outputPath, bytes);
      process.stdout.write(`[meeting-cover] downloaded source thumbnail: ${quality} (${bytes.length} bytes)\n`);
      return outputPath;
    } catch {
      // Try the next official YouTube thumbnail size.
    }
  }
  return '';
}

function candidateVideoTimes(durationSeconds) {
  const duration = Number(durationSeconds);
  const maxStart = Number.isFinite(duration) && duration > 3 ? Math.max(0, duration - 3) : 3600;
  const points = [0, 30, 120, 300, 900, 1800, 3600];
  if (Number.isFinite(duration) && duration > 3) {
    points.push(duration * 0.75);
  }
  return [...new Set(points
    .map((value) => Math.max(0, Math.min(maxStart, Math.floor(Number(value) || 0)))))]
    .sort((a, b) => a - b);
}

async function sourceVideoDuration(sourceUrl, drawRunCwd) {
  if (!sourceUrl || !youtubeVideoId(sourceUrl)) return 0;
  try {
    const result = await runWithStreaming({
      cmd: 'yt-dlp',
      args: ['--quiet', '--no-warnings', '--no-playlist', '--dump-single-json', '--skip-download', ...ytDlpExtractorArgs(sourceUrl), sourceUrl],
      cwd: drawRunCwd,
      timeoutMs: 90 * 1000,
      label: 'meeting-cover-probe-video-duration',
    });
    const raw = String(result.stdout || '').trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return 0;
    return Number(JSON.parse(raw.slice(start, end + 1))?.duration || 0) || 0;
  } catch {
    return 0;
  }
}

function findCandidateClip(sourceDir, startSeconds) {
  const stem = `meeting-cover-source-clip-candidate-${startSeconds}`;
  try {
    const found = fs.readdirSync(sourceDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith(stem) && /\.(?:mp4|mkv|webm|mov|m4v)$/iu.test(entry.name))
      .map((entry) => path.join(sourceDir, entry.name))
      .find(existsFile);
    return found || '';
  } catch {
    return '';
  }
}

async function downloadCandidateClip({ sourceUrl, sourceDir, startSeconds, drawRunCwd }) {
  const existing = findCandidateClip(sourceDir, startSeconds);
  if (existing) return existing;
  const clipTemplate = path.join(sourceDir, `meeting-cover-source-clip-candidate-${startSeconds}.%(ext)s`);
  try {
    await runWithStreaming({
      cmd: 'yt-dlp',
      args: [
        '--no-playlist',
        '--download-sections', `*${startSeconds}-${startSeconds + 3}`,
        '--force-keyframes-at-cuts',
        '-f', 'bestvideo[height<=720]/best[height<=720]',
        '-o', clipTemplate,
        ...ytDlpExtractorArgs(sourceUrl),
        sourceUrl,
      ],
      cwd: drawRunCwd,
      timeoutMs: 15 * 60 * 1000,
      label: `meeting-cover-download-video-segment-${startSeconds}`,
    });
  } catch (err) {
    process.stdout.write(`[meeting-cover] warn source segment ${startSeconds}s unavailable: ${String(err?.message || err)}\n`);
  }
  return findCandidateClip(sourceDir, startSeconds);
}

async function extractCandidateFrame(videoPath, framePath, drawRunCwd) {
  if (existsFile(framePath)) return framePath;
  try {
    await runWithStreaming({
      cmd: 'ffmpeg',
      args: ['-y', '-ss', '1', '-i', videoPath, '-frames:v', '1', '-update', '1', framePath],
      cwd: drawRunCwd,
      timeoutMs: 3 * 60 * 1000,
      label: 'meeting-cover-extract-candidate-frame',
    });
  } catch {}
  return existsFile(framePath) ? framePath : '';
}

async function selectYoutubeVideoClip({ sourceUrl, sourceDir, drawRunCwd }) {
  const duration = await sourceVideoDuration(sourceUrl, drawRunCwd);
  const starts = candidateVideoTimes(duration);
  let best = null;
  for (const startSeconds of starts) {
    const clipPath = await downloadCandidateClip({ sourceUrl, sourceDir, startSeconds, drawRunCwd });
    if (!clipPath) continue;
    const framePath = path.join(sourceDir, `meeting-cover-source-frame-candidate-${startSeconds}.png`);
    const extracted = await extractCandidateFrame(clipPath, framePath, drawRunCwd);
    if (!extracted) continue;
    let diagnostic = null;
    try {
      diagnostic = await diagnoseCoverBackground({
        backgroundPath: extracted,
        backgroundKind: 'source_video_frame',
      });
    } catch {}
    const metrics = diagnostic?.visualUsefulnessMetrics || {};
    const score = (diagnostic?.backgroundUseful ? 100000 : 0)
      + Number(metrics.edgeDetailScore || 0)
      + Number(metrics.luminanceVariance || 0) * 0.05
      + Number(metrics.colourVariance || 0) * 0.01
      - Number(metrics.nearBlackPixelRatio || 1) * 100;
    process.stdout.write(`[meeting-cover] candidate ${startSeconds}s score=${score.toFixed(2)} useful=${String(Boolean(diagnostic?.backgroundUseful))}\n`);
    if (!best || score > best.score) best = { clipPath, startSeconds, score };
  }
  return best?.clipPath || '';
}

async function prepareVideoFrameBackground({ transcriptDir, prefix, drawRunCwd }) {
  const meetingDir = path.resolve(transcriptDir, '..');
  const meeting = safeReadJson(path.join(meetingDir, 'meeting.json'), {});
  const payload = meeting?.payload || {};
  const sourceUrl = firstHttpUrl([
    payload?.video_direct,
    payload?.video,
    payload?.video_player,
    payload?.source_url,
    payload?.meeting_url,
  ].flat());
  const sourceDir = path.join(meetingDir, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });

  let videoPath = findLocalSourceVideo(meetingDir);
  if (sourceUrl && youtubeVideoId(sourceUrl)) {
    const selected = await selectYoutubeVideoClip({ sourceUrl, sourceDir, drawRunCwd });
    if (selected) videoPath = selected;
  }
  if (!videoPath && sourceUrl && /\.(?:mp4|mkv|webm|mov|m4v)(?:[?#].*)?$/iu.test(sourceUrl)) {
    // Direct media URLs are already valid ffmpeg inputs and usually support
    // range seeking. Avoid yt-dlp format selection, which can reject generic
    // MP4 endpoints even though the media itself is available.
    videoPath = sourceUrl;
  }
  if (!videoPath && sourceUrl) {
    const clipTemplate = path.join(sourceDir, 'meeting-cover-source-clip.%(ext)s');
    try {
      await runWithStreaming({
        cmd: 'yt-dlp',
        args: [
          '--no-playlist',
          '--download-sections', '*120-123',
          '--force-keyframes-at-cuts',
          '-f', 'bestvideo[height<=720]/best[height<=720]',
          '-o', clipTemplate,
          ...ytDlpExtractorArgs(sourceUrl),
          sourceUrl,
        ],
        cwd: drawRunCwd,
        timeoutMs: 15 * 60 * 1000,
        label: 'meeting-cover-download-video-segment',
      });
      videoPath = findLocalSourceVideo(meetingDir);
    } catch (err) {
      process.stdout.write(`[meeting-cover] warn source video segment unavailable: ${String(err?.message || err)}\n`);
    }
  }
  // A YouTube transcript must use an actual frame from its recording. A
  // channel thumbnail is not a substitute for a video screengrab and can
  // silently turn a failed media download into an unrelated cover.
  const sourceImagePath = videoPath || (sourceUrl && youtubeVideoId(sourceUrl))
    ? ''
    : await downloadYoutubeSourceThumbnail(sourceUrl, sourceDir);
  const sourceMediaPath = videoPath || sourceImagePath;
  if (!sourceMediaPath) return { backgroundPath: '', sourceUrl, videoPath: '', sourceImagePath: '' };

  const framePath = path.join(transcriptDir, `${prefix}.meeting-cover.background.video-frame.png`);
  const videoName = path.basename(videoPath);
  const seekArgs = sourceImagePath
    ? []
    : videoName.includes('meeting-cover-source-clip-candidate-')
      ? ['-ss', '1']
      : videoName.startsWith('meeting-cover-source-clip.') ? [] : ['-ss', '120'];
  await runWithStreaming({
    cmd: 'ffmpeg',
    args: [
      '-y',
      ...seekArgs,
      '-i', sourceMediaPath,
      '-filter_complex',
      '[0:v]crop=iw:min(ih\\,iw*9/16):0:(ih-min(ih\\,iw*9/16))/2,split=2[fg][bg];'
        + '[bg]scale=512:512:force_original_aspect_ratio=increase,crop=512:512,boxblur=18:2[blur];'
        + '[fg]scale=512:-2[front];[blur][front]overlay=(W-w)/2:(H-h)/2',
      '-frames:v', '1',
      '-update', '1',
      framePath,
    ],
    cwd: drawRunCwd,
    timeoutMs: 5 * 60 * 1000,
    label: 'meeting-cover-extract-video-frame',
  });
  return {
    backgroundPath: existsFile(framePath) ? framePath : '',
    sourceUrl,
    videoPath,
    sourceImagePath,
  };
}

function extractMarkdownSection(mdText, headingText) {
  const lines = String(mdText || '').split(/\r?\n/u);
  const target = String(headingText || '').trim().toLowerCase();
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^##\s+(.+?)\s*$/u);
    if (!m) continue;
    if (m[1].trim().toLowerCase() === target) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start; i < lines.length; i += 1) {
    if (/^##\s+/u.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}

function sanitizeStem(input) {
  const base = path.basename(String(input || ''), path.extname(String(input || '')));
  let out = base.replace(/[^A-Za-z0-9_-]/gu, '_').replace(/_+/gu, '_').replace(/^_+|_+$/gu, '');
  if (!out) out = 'output';
  return out.slice(0, 96);
}

function parseGeneratedImagePath(drawStdout, sourceFilename, runCwd = ROOT) {
  const text = String(drawStdout || '');
  const escapedRoot = ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const imagePathAbsRe = new RegExp(`${escapedRoot}\\/(?:artifacts)\\/[^\\s"']+\\.png`, 'gu');
  const imagePathRelRe = /(?:^|[\s"'`])((?:artifacts)\/[^\s"'`]+\.png)(?=$|[\s"'`])/gu;
  const matches = [
    ...[...text.matchAll(imagePathAbsRe)].map((m) => m[0]),
    ...[...text.matchAll(imagePathRelRe)].map((m) => path.resolve(runCwd, m[1])),
  ];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    if (existsFile(matches[i])) return matches[i];
  }
  return '';
}

function countWords(text) {
  return String(text || '').trim().split(/\s+/u).filter(Boolean).length;
}

function verifyOverlayWordRange(overlay, minWords = 3, maxWords = 6) {
  const n = countWords(overlay);
  if (n < minWords || n > maxWords) {
    throw new Error(`thumbnail overlay defective: expected ${minWords}-${maxWords} words, got ${n} ("${overlay}")`);
  }
}

function extractOverlayCandidate(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return "";
  const quoted = text.match(/["“]([^"”\n]{2,96})["”]/u);
  if (quoted?.[1]) return quoted[1].trim();

  const line = text.split(/\r?\n/u).map((x) => x.trim()).find(Boolean) || "";
  const overlayLead = line.match(/(?:overlay|text|phrase)\s*[:\-]\s*(.+)$/iu);
  if (overlayLead?.[1]) return overlayLead[1].trim();
  return line;
}

function normalizeOverlayText(text) {
  return String(text || "")
    .replace(/^[\s"'“”‘’`]+|[\s"'“”‘’`]+$/gu, "")
    .replace(/[^A-Za-z0-9\s-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

async function observeVisibleTextRaw(imagePath) {
  if (String(process.env.COVER_BACKGROUND_OCR || '').trim() !== '1') return '';
  const verifyHost = String(process.env.OLLAMA_HOST || "http://mriczo:11434").trim();
  // Overlay OCR is a vision request; keep its independently configured
  // multimodal model separate from the text-generation default.
  const model = resolveVisionModel(process.env.DRAW_OVERLAY_VERIFY_MODEL || "");
  const prompt = [
    "Read this image and extract all visible readable text.",
    "Return one line with text exactly as visible.",
    "If there is no readable text, return EMPTY.",
  ].join(" ");
  try {
    const res = await runWithStreaming({
      cmd: "node",
      args: [path.join(ROOT, "command/see_vl_runner.mjs"), "--host", verifyHost, "--model", model, "--image", imagePath, "--prompt", prompt],
      cwd: ROOT,
      timeoutMs: 120000,
      label: "background-ocr",
    });
    const observed = normalizeOverlayText(String(res.stdout || ""));
    if (/^empty$/iu.test(observed)) return "";
    return observed;
  } catch {
    return "";
  }
}

async function verifyRenderedOverlayWords({
  imagePath,
  expectedOverlay,
  minWords = 3,
  maxWords = 8,
}) {
  const verifyHost = String(process.env.OLLAMA_HOST || "http://mriczo:11434").trim();
  const verifyModels = [
    String(process.env.DRAW_OVERLAY_VERIFY_MODEL || "").trim(),
    resolveVisionModel(),
  ].filter(Boolean);
  const uniqModels = [...new Set(verifyModels)];

  const prompt = [
    "Read this image and extract all visible readable text.",
    "Return one line with text exactly as visible.",
    "If multiple text regions exist, include them all in reading order.",
  ].join(" ");

  let lastError = "";
  for (const model of uniqModels) {
    try {
      const res = await runWithStreaming({
        cmd: "node",
        args: [
          path.join(ROOT, "command/see_vl_runner.mjs"),
          "--host",
          verifyHost,
          "--model",
          model,
          "--image",
          imagePath,
          "--prompt",
          prompt,
        ],
        cwd: ROOT,
        timeoutMs: 2 * 60 * 1000,
        label: "verify-overlay-ocr",
      });
      const observedAll = normalizeOverlayText(String(res.stdout || ""));
      const candidate = normalizeOverlayText(extractOverlayCandidate(observedAll));
      if (!candidate) throw new Error(`empty overlay text from model ${model}`);
      const lc = candidate.toLowerCase();
      if (
        /\b(no|none|cannot|unable|did not|could not)\b/iu.test(lc) ||
        /\b(detect|detected|visible|headline text|overlay text)\b/iu.test(lc)
      ) {
        throw new Error(`model ${model} returned non-overlay/meta text "${candidate}"`);
      }
      const verify = verifyCoverOverlayText({
        expectedText: expectedOverlay,
        observedText: candidate,
        observedAllText: observedAll,
        minWords,
        maxWords,
      });
      if (!verify.pass) {
        throw new Error(`model ${model} extracted "${candidate}" but verify failed: ${verify.failures.join(", ")}`);
      }
      process.stdout.write(
        `[meeting-cover] overlay verify model=${model} expected="${expectedOverlay}" extracted="${candidate}" words=${countWords(candidate)}\n`
      );
      return { model, extracted: candidate, observedAll };
    } catch (err) {
      lastError = String(err?.message || err);
    }
  }
  throw new Error(`thumbnail overlay verification failed: ${lastError || "no successful vision extraction"}`);
}

function runWithStreaming({ cmd, args, cwd = ROOT, timeoutMs = 45 * 60 * 1000, label = 'draw' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = String(chunk ?? '');
      stdout += text;
      process.stdout.write(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk ?? '');
      stderr += text;
      process.stderr.write(text);
    });

    const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(10_000, Number(timeoutMs) || 10_000));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ stdout, stderr });
      reject(new Error(`${label} failed (code=${code ?? 'null'} signal=${signal ?? ''})\n${stderr || stdout}`.trim()));
    });
  });
}

async function forceSquare512(inputPath, outputPath, cwd = ROOT) {
  await runWithStreaming({
    cmd: 'ffmpeg',
    args: [
      '-y',
      '-i',
      inputPath,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=increase,crop=512:512',
      '-frames:v',
      '1',
      '-update',
      '1',
      outputPath,
    ],
    cwd,
    timeoutMs: 3 * 60 * 1000,
    label: 'meeting-cover-square-512',
  });
}


async function dischargeDrawBackend(cwd = ROOT) {
  try {
    await runWithStreaming({
      cmd: path.join(ROOT, 'run'),
      args: [path.join(ROOT, 'examples/pyash/discharge-draw-backend.pya')],
      cwd: ROOT,
      timeoutMs: 60 * 1000,
      label: 'discharge-draw-backend',
    });
  } catch (err) {
    process.stdout.write(`[meeting-cover] warn discharge draw failed: ${String(err?.message || err)}\n`);
  }
}

async function dischargeMindBackend(cwd = ROOT) {
  try {
    await runWithStreaming({
      cmd: path.join(ROOT, 'run'),
      args: [path.join(ROOT, 'examples/pyash/discharge-mind-backend.pya')],
      cwd: ROOT,
      timeoutMs: 60 * 1000,
      label: 'discharge-mind-backend',
    });
  } catch (err) {
    process.stdout.write(`[meeting-cover] warn discharge mind failed: ${String(err?.message || err)}\n`);
  }
}

function deriveRunCwdFromTranscriptDir(transcriptDir) {
  const abs = path.resolve(String(transcriptDir || ''));
  const marker = `${path.sep}artifacts${path.sep}`;
  const idx = abs.indexOf(marker);
  if (idx > 0) {
    const candidate = abs.slice(0, idx);
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return ROOT;
}

function inferCoverContextFromTranscriptDir(transcriptDir) {
  const lower = String(transcriptDir || '').toLowerCase();
  if (lower.includes('grey-county-reporter') || lower.includes(`${path.sep}grey-county${path.sep}`)) {
    return {
      jurisdiction: 'Grey County',
      meetingType: 'county council meeting',
    };
  }
  if (lower.includes('owen-sound-reporter') || lower.includes(`${path.sep}owen-sound${path.sep}`)) {
    return {
      jurisdiction: 'Owen Sound',
      meetingType: 'council meeting',
    };
  }
  return {
    jurisdiction: 'local government',
    meetingType: 'public meeting',
  };
}

async function main() {
  const transcriptDirArg = process.argv[2];
  const prefix = String(process.argv[3] || 'meeting-qwen-auto-normalized').trim();
  const style = String(process.argv[4] || process.env.OWEN_DRAW_STYLE || DEFAULT_STYLE).trim();
  if (!transcriptDirArg) {
    process.stdout.write(`${usage()}\n`);
    process.exit(2);
  }

  const transcriptDir = path.resolve(process.cwd(), transcriptDirArg);
  const inferredCoverContext = inferCoverContextFromTranscriptDir(transcriptDir);
  const drawRunCwd = deriveRunCwdFromTranscriptDir(transcriptDir);
  const hookPath = path.join(transcriptDir, `${prefix}.meeting-hook.txt`);
  const meetingSummaryPath = path.join(transcriptDir, `${prefix}.meeting-summary.md`);
  const lemmyPostJsonPath = path.join(transcriptDir, `${prefix}.lemmy-post.json`);
  const thumbnailSourcePath = path.join(transcriptDir, `${prefix}.thumbnail-source.md`);
  const coverImagePath = path.join(transcriptDir, `${prefix}.meeting-cover.png`);
  const coverImageStablePath = path.join(transcriptDir, 'meeting-cover.png');
  const overlayInputPath = path.join(transcriptDir, `${prefix}.cover-overlay.input.pya`);
  const overlayDerivedPath = path.join(transcriptDir, `${prefix}.cover-overlay.derived.pya`);
  const overlayVerifyPath = path.join(transcriptDir, `${prefix}.cover-overlay.verify.pya`);
  const overlayFinalPath = path.join(transcriptDir, `${prefix}.cover-overlay.final.pya`);
  const coverPromptifyPath = path.join(transcriptDir, `${prefix}.cover-promptify.pya`);
  const coverBackgroundDiagnosticPath = path.join(transcriptDir, `${prefix}.cover-background.diagnostic.pya`);
  const coverBackgroundAttemptsPath = path.join(transcriptDir, `${prefix}.cover-background.attempts.pya`);

  const gracefulShutdown = async (signal) => {
    process.stdout.write(`[meeting-cover] received ${signal}; discharging backends before exit\n`);
    await dischargeDrawBackend(drawRunCwd);
    await dischargeMindBackend(drawRunCwd);
    process.exit(130);
  };
  process.once('SIGINT', () => { void gracefulShutdown('SIGINT'); });
  process.once('SIGTERM', () => { void gracefulShutdown('SIGTERM'); });

  try {
  const hookText = safeReadText(hookPath, '').trim();
  const meetingSummaryText = safeReadText(meetingSummaryPath, '').trim();
  const topNewsworthy = extractMarkdownSection(meetingSummaryText, 'Top Newsworthy Developments');
  const oneSentenceSummary = extractMarkdownSection(meetingSummaryText, "One-Sentence Summary").split("\n").find((line) => line.trim()) || "";

  const overlayDecision = selectCoverOverlaySource({
    lemmyPostJsonPath,
    meetingSummaryMd: meetingSummaryText,
    meetingHookText: hookText,
  });
  const hookPreferredOverlay = String(hookText || "").trim();
  const overlayDecisionUsed = hookPreferredOverlay
    ? {
        ...overlayDecision,
        overlaySource: "meeting_hook_txt",
        overlaySourcePath: hookPath,
        overlaySourceFreshness: "final_hook",
        selectedOverlayText: hookPreferredOverlay,
        sourceDisagreementDetected: false,
      }
    : overlayDecision;
  const overlaySourceText = overlayDecisionUsed.selectedOverlayText || "City Meeting Update";
  const topNewsForPrompt = String(topNewsworthy || meetingSummaryText || overlaySourceText || "").trim();
  const overlayDerived = deriveCoverOverlayText({ sourceText: overlaySourceText, minWords: 3, maxWords: 6 });
  const shortOverlay = overlayDerived.finalOverlayText;
  verifyOverlayWordRange(shortOverlay, 3, 6);

  const videoFrame = await prepareVideoFrameBackground({ transcriptDir, prefix, drawRunCwd });
  if (videoFrame.backgroundPath) {
    const thumbnailSource = [
      '# Thumbnail Brief',
      'Source-video screenshot with deterministic text overlay.',
      '',
      `Source media: ${videoFrame.sourceUrl || videoFrame.videoPath || videoFrame.sourceImagePath}`,
      `Frame: ${videoFrame.backgroundPath}`,
      `Overlay: ${shortOverlay}`,
    ].join('\n');
    fs.writeFileSync(thumbnailSourcePath, `${thumbnailSource}\n`, 'utf8');
    await renderDeterministicOverlay({
      backgroundPath: videoFrame.backgroundPath,
      overlayText: shortOverlay,
      outputPath: coverImagePath,
      size: 512,
      cwd: drawRunCwd,
    });
    fs.copyFileSync(coverImagePath, coverImageStablePath);
    writePyaReport(coverBackgroundDiagnosticPath, {
      backgroundKind: 'source_video_frame',
      backgroundPath: videoFrame.backgroundPath,
      sourceVideoPath: videoFrame.videoPath,
      sourceImagePath: videoFrame.sourceImagePath,
      sourceVideoUrl: videoFrame.sourceUrl,
      selectedOverlayText: shortOverlay,
      backgroundUseful: true,
      backgroundRelevancePass: true,
    });
    process.stdout.write(`[meeting-cover] source media: ${videoFrame.videoPath || videoFrame.sourceImagePath || videoFrame.sourceUrl}\n`);
    process.stdout.write(`[meeting-cover] source frame: ${videoFrame.backgroundPath}\n`);
    process.stdout.write(`[meeting-cover] wrote: ${coverImagePath}\n`);
    process.stdout.write(`[meeting-cover] wrote: ${coverImageStablePath}\n`);
    return;
  }
  if (
    String(process.env.COVER_REQUIRE_SOURCE_VIDEO || '').trim() === '1'
    || (videoFrame.sourceUrl && youtubeVideoId(videoFrame.sourceUrl))
  ) {
    throw new Error('meeting-cover source video required but no usable video frame was available');
  }

  const coverJurisdiction = String(process.env.COVER_JURISDICTION || inferredCoverContext.jurisdiction).trim();
  const coverMeetingType = String(process.env.COVER_MEETING_TYPE || inferredCoverContext.meetingType).trim();
  const promptify = await runCoverPromptifyStage({
    hookText: shortOverlay,
    oneSentenceSummary,
    topNews: topNewsForPrompt,
    jurisdiction: coverJurisdiction,
    meetingType: coverMeetingType,
    style,
    overlayText: shortOverlay,
    reportPath: coverPromptifyPath,
  });
  const promptSpec = {
    positivePrompt: promptify.positivePrompt,
  };

  const thumbnailSource = [
    '# Thumbnail Brief',
    promptSpec.positivePrompt,
    '',
    '# Context',
    hookText || 'Council Meeting Highlights',
    topNewsForPrompt,
  ].join('\n').trim();
  fs.writeFileSync(thumbnailSourcePath, `${thumbnailSource}\n`, 'utf8');

  const backgroundAttempts = [];
  async function renderBackgroundAttempt(outputPath, attemptLabel, strictNegative = false, promptOverride = "") {
    const neg = strictNegative ? NEGATIVE_PROMPT_STRICT : NEGATIVE_PROMPT_BASE;
    await runWithStreaming({
      cmd: 'node',
      args: [
        path.join(ROOT, 'command/draw_comfyui_runner.mjs'),
        '--prompt',
        (promptOverride || promptSpec.positivePrompt),
        '--negative-prompt',
        neg,
        '--workflow-root',
        path.join(ROOT, 'draw'),
        '--workflow-name',
        String(process.env.PYA_DRAW_WORKFLOW_DEFAULT || 'Z-Image-TSV'),
        '--host',
        String(process.env.PYA_DRAW_HOST || 'http://mriczo:8188'),
        '--output',
        outputPath,
        '--width',
        '1024',
        '--height',
        '1024',
      ],
      cwd: drawRunCwd,
      timeoutMs: 45 * 60 * 1000,
      label: 'draw-meeting-cover-background',
    });

    const squarePath = `${outputPath}.square.tmp.png`;
    await forceSquare512(outputPath, squarePath, drawRunCwd);
    const observedText = await observeVisibleTextRaw(squarePath);
    const diag = await diagnoseCoverBackground({
      backgroundPath: squarePath,
      observedBackgroundText: observedText,
      selectedOverlayText: shortOverlay,
      rejectedOverlayTexts: overlayDecisionUsed.rejectedOverlayTexts,
      sourceDisagreementDetected: overlayDecisionUsed.sourceDisagreementDetected,
      backgroundKind: 'generated_scene',
      visualSubject: promptify.selectedVisualSubject,
      abstractFallbackAllowed: ALLOW_SYMBOLIC_FALLBACK,
      promptText: String(promptOverride || promptSpec.positivePrompt),
      selectedOverlayTextHash: '',
      reportPath: '',
    });

    backgroundAttempts.push({
      label: attemptLabel,
      outputPath,
      squarePath,
      observedText,
      diagnostics: diag,
      accepted: Boolean(diag.backgroundUseful && diag.backgroundRelevancePass),
      rejectionReasons: diag.failureReasons,
    });
    return { squarePath, observedText, diag };
  }

  const backgroundOutputPath = path.join(transcriptDir, prefix + '.meeting-cover.background.generated.png');
  const retryBackgroundOutputPath = path.join(transcriptDir, prefix + '.meeting-cover.background.generated.retry-1.png');

  let chosenBackgroundPath = '';
  let backgroundDiagnostic = null;

  const first = await renderBackgroundAttempt(backgroundOutputPath, 'generated_attempt_1', false);
  backgroundDiagnostic = first.diag;
  if (backgroundDiagnostic.backgroundUseful && backgroundDiagnostic.backgroundRelevancePass) {
    chosenBackgroundPath = first.squarePath;
  } else {
    const retryPrompt = buildRetryPromptForBackgroundRisk({ visualSubject: promptify.selectedVisualSubject, positivePrompt: promptSpec.positivePrompt });
    const second = await renderBackgroundAttempt(retryBackgroundOutputPath, 'generated_attempt_2_strict_negative', true, retryPrompt);
    backgroundDiagnostic = second.diag;
    if (backgroundDiagnostic.backgroundUseful && backgroundDiagnostic.backgroundRelevancePass) {
      chosenBackgroundPath = second.squarePath;
    }
  }

  if (!chosenBackgroundPath) {
    throw new Error("meeting-cover generation failed: no acceptable generated background");
  }

  writePyaReport(coverBackgroundAttemptsPath, {
    selectedOverlayText: shortOverlay,
    visualSubject: promptify.selectedVisualSubject,
    attempts: backgroundAttempts,
  });

  backgroundDiagnostic = await diagnoseCoverBackground({
    backgroundPath: chosenBackgroundPath,
    observedBackgroundText: '',
    selectedOverlayText: shortOverlay,
    rejectedOverlayTexts: overlayDecisionUsed.rejectedOverlayTexts,
    sourceDisagreementDetected: overlayDecisionUsed.sourceDisagreementDetected,
    backgroundKind: backgroundDiagnostic?.backgroundKind || (String(chosenBackgroundPath).includes('.background.safe.') ? 'abstract_fallback' : 'generated_scene'),
    visualSubject: promptify.selectedVisualSubject,
    abstractFallbackAllowed: ALLOW_SYMBOLIC_FALLBACK,
    promptText: String(promptSpec.positivePrompt),
    selectedOverlayTextHash: '',
    reportPath: coverBackgroundDiagnosticPath,
  });

  await runCoverOverlayStage({
    stageInput: {
      backgroundPath: chosenBackgroundPath,
      overlayText: overlaySourceText,
      outputPath: coverImagePath,
      imageSizeTarget: 512,
      imageTextMode: "deterministic",
      legacyModelTextUsed: false,
      hookText,
      contextTopNews: topNewsForPrompt,
      backgroundPrompt: promptSpec.positivePrompt,
      overlaySource: overlayDecisionUsed.overlaySource,
      overlaySourcePath: overlayDecisionUsed.overlaySourcePath,
      overlaySourceFreshness: overlayDecisionUsed.overlaySourceFreshness,
      candidateOverlayTexts: overlayDecisionUsed.candidateOverlayTexts,
      selectedOverlayText: overlayDecisionUsed.selectedOverlayText,
      rejectedOverlayTexts: overlayDecisionUsed.rejectedOverlayTexts,
      sourceDisagreementDetected: overlayDecisionUsed.sourceDisagreementDetected,
      backgroundUseful: backgroundDiagnostic.backgroundUseful,
      backgroundDiagnosticPath: coverBackgroundDiagnosticPath,
      backgroundFailureReasons: backgroundDiagnostic.failureReasons,
      safeBackgroundFallbackUsed: String(chosenBackgroundPath).includes(".background.safe."),
      safeBackgroundPath: String(chosenBackgroundPath).includes(".background.safe.") ? chosenBackgroundPath : "",
      backgroundKind: String(chosenBackgroundPath).includes(".background.safe.") ? "abstract_fallback" : "generated_scene",
      backgroundRelevancePass: Boolean(backgroundDiagnostic?.backgroundRelevancePass),
      backgroundRelevanceReason: String(backgroundDiagnostic?.backgroundRelevanceReason || ""),
      abstractFallbackUsed: String(chosenBackgroundPath).includes(".background.safe."),
      abstractFallbackAllowed: ALLOW_SYMBOLIC_FALLBACK,
      visualSubject: String(promptify.selectedVisualSubject || ""),
      coverBackgroundAttemptsPath,
    },
    deriveOverlay: () => overlayDerived,
    observeOverlay: async () => ({
      observedText: "",
      observedAllText: "",
      outsideOverlayText: "",
      observeError: "overlay_ocr_skipped_deterministic_mode",
    }),
    verifyOverlay: ({ finalOverlayText, observedText, observedAllText, outsideOverlayText }) => verifyCoverOverlayText({
      expectedText: finalOverlayText,
      observedText,
      observedAllText,
      outsideOverlayText,
      minWords: 3,
      maxWords: 8,
      requireNoExtraVisibleText: true,
    }),
    renderDeterministic: async ({ backgroundPath, finalOverlayText, outputPath }) => renderDeterministicOverlay({
      backgroundPath,
      overlayText: finalOverlayText,
      outputPath,
      size: 512,
      cwd: drawRunCwd,
    }),
    reports: {
      input: overlayInputPath,
      derived: overlayDerivedPath,
      verify: overlayVerifyPath,
      final: overlayFinalPath,
    },
    diagnoseFinalBackground: async ({ finalImagePath }) => diagnoseCoverBackground({
      backgroundPath: finalImagePath,
      observedBackgroundText: "",
      selectedOverlayText: shortOverlay,
      rejectedOverlayTexts: overlayDecisionUsed.rejectedOverlayTexts,
      sourceDisagreementDetected: false,
      backgroundKind: String(chosenBackgroundPath).includes(".background.safe.") ? "abstract_fallback" : "transformed_generated_scene",
      visualSubject: String(promptify.selectedVisualSubject || ""),
      abstractFallbackAllowed: ALLOW_SYMBOLIC_FALLBACK,
      promptText: "final_composite_check",
      reportPath: "",
    }),
  });

  for (const a of backgroundAttempts) {
    try { if (String(a.squarePath || "").endsWith(".square.tmp.png")) fs.unlinkSync(a.squarePath); } catch {}
  }
  fs.copyFileSync(coverImagePath, coverImageStablePath);

  process.stdout.write(`[meeting-cover] source: ${chosenBackgroundPath}\n`);
  process.stdout.write(`[meeting-cover] thumbnail source: ${thumbnailSourcePath}\n`);
  process.stdout.write(`[meeting-cover] wrote: ${coverImagePath}\n`);
  process.stdout.write(`[meeting-cover] wrote: ${coverImageStablePath}\n`);
  } finally {
    await dischargeDrawBackend(drawRunCwd);
    await dischargeMindBackend(drawRunCwd);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    process.stderr.write(`${String(err?.stack || err?.message || err)}\n`);
    process.exit(1);
  });
}
