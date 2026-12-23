import fs from "node:fs/promises";
import fss from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseItineraryPya } from "./itinerary_io.mjs";
import {
  buildTimelineItems,
  chooseMotionPreset,
  findImageForCut,
  getAudioDurationSeconds,
  getImageDimensions,
  chooseTargetDimensions,
  runFfmpegMotionClip,
  createVideoConcatListFile,
  runFfmpegConcatVideos
} from "./itinerary_to_video.mjs";
import { buildAssFromSrt } from "./footnote_video.mjs";

function usage() {
  return "Usage: node command/recut_footnote_video.mjs <recut-cuts.pya> <images-dir> <audio.wav> <output.mp4> [--prefix <text>] [--fps <num>] [--mode plain|karaoke|wordflow] [--margin-ratio <num>] [--start-delay-seconds <num>]";
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 4) throw new Error(usage());
  const out = {
    itineraryFile: args[0],
    imagesDir: args[1],
    audioFile: args[2],
    outputFile: args[3],
    prefix: "",
    fps: 30,
    mode: "karaoke",
    marginRatio: 0.1,
    startDelaySeconds: 0.05
  };
  for (let i = 4; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--prefix") out.prefix = String(args[++i] ?? "");
    else if (arg === "--fps") out.fps = Number(args[++i] ?? "30");
    else if (arg === "--mode") out.mode = String(args[++i] ?? "karaoke").trim().toLowerCase();
    else if (arg === "--margin-ratio") out.marginRatio = Number(args[++i] ?? "0.1");
    else if (arg === "--start-delay-seconds") out.startDelaySeconds = Number(args[++i] ?? "0.05");
    else throw new Error(usage());
  }
  if (!["plain", "karaoke", "wordflow"].includes(out.mode)) throw new Error("mode must be plain, karaoke, or wordflow");
  if (!Number.isFinite(out.fps) || out.fps <= 0) throw new Error("fps must be > 0");
  return out;
}

function runFfmpegBurnSilent({ inputVideo, outputVideo, assFile }) {
  const escapedAss = String(assFile ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
  const vf = `ass='${escapedAss}'`;
  const args = [
    "-y",
    "-i", inputVideo,
    "-vf", vf,
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-an",
    "-movflags", "+faststart",
    outputVideo
  ];
  return new Promise((resolve, reject) => {
    let stderr = "";
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    proc.stderr.on("data", (chunk) => { stderr += String(chunk ?? ""); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else {
        const clipped = stderr.length > 4000 ? `${stderr.slice(0, 2000)}\n...\n${stderr.slice(-2000)}` : stderr;
        reject(new Error(`ffmpeg burn failed status=${code}: ${clipped}`));
      }
    });
  });
}

function runFfmpegMuxAudioSilent({ videoFile, audioFile, outputFile }) {
  const args = [
    "-y",
    "-i", videoFile,
    "-i", audioFile,
    "-c:v", "copy",
    "-c:a", "aac",
    "-shortest",
    "-movflags", "+faststart",
    outputFile
  ];
  return new Promise((resolve, reject) => {
    let stderr = "";
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    proc.stderr.on("data", (chunk) => { stderr += String(chunk ?? ""); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else {
        const clipped = stderr.length > 4000 ? `${stderr.slice(0, 2000)}\n...\n${stderr.slice(-2000)}` : stderr;
        reject(new Error(`ffmpeg mux failed status=${code}: ${clipped}`));
      }
    });
  });
}

function toSrtTime(seconds) {
  const ms = Math.round(Math.max(0, Number(seconds) || 0) * 1000);
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const msPart = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${msPart}`;
}

export async function main() {
  const opts = parseArgs(process.argv);
  const text = await fs.readFile(opts.itineraryFile, "utf8");
  const itinerary = parseItineraryPya(text);
  const cuts = itinerary.cuts;
  if (!cuts.length) throw new Error("no cuts found");
  if (!fss.existsSync(opts.audioFile)) throw new Error(`audio file missing: ${opts.audioFile}`);

  const audioDurationSeconds = await getAudioDurationSeconds(opts.audioFile);
  const timeline = buildTimelineItems(cuts, audioDurationSeconds);
  const items = [];
  for (const cut of timeline) {
    const image = await findImageForCut(opts.imagesDir, opts.prefix, cut.index);
    items.push({ ...cut, image });
  }

  const imageDimensions = [];
  for (const item of items) {
    const dims = await getImageDimensions(item.image);
    imageDimensions.push(dims);
  }
  const { width, height } = chooseTargetDimensions(imageDimensions);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-recut-footnote-"));
  try {
    // 1. Render each cut as a motion clip, burn its footnote, keep per-cut clips.
    const footnoteClips = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const preset = chooseMotionPreset(i);
      const clipFile = path.join(workDir, `clip-${String(i).padStart(4, "0")}.mp4`);
      await runFfmpegMotionClip({
        imageFile: item.image,
        outputFile: clipFile,
        duration: item.duration,
        fps: opts.fps,
        targetWidth: width,
        targetHeight: height,
        preset
      });

      // Time this cut's footnote at its actual position within the clip.
      // Clip i (i>=1) starts at video time = its own since; clip 0 starts at 0 (lead-in prepended).
      // Within the clip the lyric is sung at (since-clipStart)..(until-clipStart).
      const clipStart = i === 0 ? 0 : Number(item.since ?? 0);
      const footnoteStart = Math.max(0, Number(item.since) - clipStart);
      const footnoteEnd = Math.max(footnoteStart + 0.05, Number(item.until) - clipStart);
      const srt = `1\n${toSrtTime(footnoteStart)} --> ${toSrtTime(footnoteEnd)}\n${item.obText}\n`;
      const marginV = Math.round(height * opts.marginRatio);
      const marginLR = Math.max(16, Math.round(width * 0.10));
      const fontSize = Math.round(height * 0.063);
      const assText = buildAssFromSrt(srt, {
        mode: opts.mode,
        fontName: "DejaVu Sans",
        fontSize,
        marginV,
        maxLineChars: opts.mode === "karaoke"
          ? Math.max(14, Math.min(42, Math.round((width * 0.61) / Math.max(10, fontSize * 0.42))))
          : 30,
        playResX: width,
        playResY: height,
        marginLR,
        startDelaySeconds: opts.startDelaySeconds
      });
      const assFile = path.join(workDir, `subtitle-${String(i).padStart(4, "0")}.ass`);
      await fs.writeFile(assFile, assText, "utf8");

      const footnotedClip = path.join(workDir, `footnoted-${String(i).padStart(4, "0")}.mp4`);
      await runFfmpegBurnSilent({ inputVideo: clipFile, outputVideo: footnotedClip, assFile });
      footnoteClips.push(footnotedClip);
      process.stderr.write(`burned footnote for cut ${item.index} (${item.duration.toFixed(2)}s)\n`);
    }

    // 2. Stitch the per-cut footnoted clips.
    const { dir: concatDir, file: concatList } = await createVideoConcatListFile(footnoteClips);
    try {
      await fs.mkdir(path.dirname(path.resolve(opts.outputFile)), { recursive: true });
      const stitchedVideo = path.join(workDir, "stitched-noaudio.mp4");
      await runFfmpegConcatVideos({ listFile: concatList, outputFile: stitchedVideo, stripAudio: true });

      // 3. Mux the full audio back in.
      await runFfmpegMuxAudioSilent({ videoFile: stitchedVideo, audioFile: opts.audioFile, outputFile: opts.outputFile });
      process.stdout.write(`${opts.outputFile}\n`);
    } finally {
      await fs.rm(concatDir, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((err) => {
    process.stderr.write(`${err?.message ?? String(err)}\n`);
    process.exit(1);
  });
}