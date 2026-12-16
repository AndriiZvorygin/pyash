#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readPyaTextValues } from "./pya_lookup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const POLICY_KEYS = [
  "disk housekeeping enabled",
  "disk housekeeping roots",
  "disk housekeeping fresh cache roots",
  "disk housekeeping video max age days",
  "disk housekeeping part max age days",
  "disk housekeeping temporary max age days",
  "disk housekeeping published meeting media max age days",
  "disk housekeeping fresh cache max bytes",
  "disk warning free gb",
  "disk minimum free gb",
  "disk download preflight enabled",
];

function usage() {
  return [
    "Usage: node command/disk_housekeeping.mjs [--pre-download] [--required-bytes <n>] [--mount <path>] [--json]",
    "",
    "Policy is inactive unless configure/policy.pya or configure/secret.pya explicitly sets:",
    '  su name disk housekeeping enabled ob text "true" ya',
    '  su name disk housekeeping roots ob text "/home/htaf/pyash/artifacts:/home/htaf/pyash/world/house/owen-sound-reporter/artifacts" ya',
    '  su name disk housekeeping fresh cache roots ob text "/home/htaf/pyash/world/library/fresh:/home/htaf/pyash/world/house/owen-sound-reporter/world/library/fresh" ya',
    '  su name disk warning free gb ob text "10" ya',
    '  su name disk minimum free gb ob text "10" ya',
    '  su name disk housekeeping temporary max age days ob text "1" ya',
    '  su name disk housekeeping published meeting media max age days ob text "30" ya',
  ].join("\n");
}

function parseArgs(argv) {
  const out = { preDownload: false, requiredBytes: 0, mount: os.homedir(), json: false };
  const args = [...argv];
  while (args.length) {
    const a = args.shift();
    if (a === "--pre-download") out.preDownload = true;
    else if (a === "--required-bytes") out.requiredBytes = Number(args.shift() || 0);
    else if (a === "--mount") out.mount = path.resolve(String(args.shift() || os.homedir()));
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    } else {
      throw new Error(`unknown arg: ${a}`);
    }
  }
  return out;
}

function configPaths() {
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, "configure/policy.pya"),
    path.join(cwd, "configure/secret.pya"),
    path.join(ROOT, "configure/policy.pya"),
    path.join(ROOT, "configure/secret.pya"),
  ];
  return [...new Set(candidates.map((p) => path.normalize(p)))];
}

function readPolicy() {
  const merged = Object.create(null);
  for (const key of POLICY_KEYS) merged[key] = "";
  const loaded = [];
  for (const filePath of configPaths()) {
    if (!fs.existsSync(filePath)) continue;
    const vals = readPyaTextValues(filePath, POLICY_KEYS);
    let used = false;
    for (const key of POLICY_KEYS) {
      const value = String(vals[key] || "").trim();
      if (!value) continue;
      merged[key] = value;
      used = true;
    }
    if (used) loaded.push(filePath);
  }
  return { values: merged, loaded };
}

function parseBool(value) {
  const s = String(value || "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return null;
}

function parseNumber(value) {
  const n = Number(String(value || "").trim());
  return Number.isFinite(n) ? n : null;
}

function parseRoots(value) {
  return String(value || "")
    .split(/[:\n,]/u)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p))
    .filter((p) => p.startsWith(os.homedir()) && fs.existsSync(p));
}

function loadPolicy() {
  const { values, loaded } = readPolicy();
  const enabled = parseBool(values["disk housekeeping enabled"]);
  const preDownloadEnabled = parseBool(values["disk download preflight enabled"]);
  const roots = parseRoots(values["disk housekeeping roots"]);
  const freshCacheRoots = parseRoots(values["disk housekeeping fresh cache roots"]);
  const videoMaxAgeDays = parseNumber(values["disk housekeeping video max age days"]);
  const partMaxAgeDays = parseNumber(values["disk housekeeping part max age days"]);
  const temporaryMaxAgeDays = parseNumber(values["disk housekeeping temporary max age days"]);
  const publishedMeetingMediaMaxAgeDays = parseNumber(values["disk housekeeping published meeting media max age days"]);
  const freshCacheMaxBytes = parseNumber(values["disk housekeeping fresh cache max bytes"]);
  const warningFreeGb = parseNumber(values["disk warning free gb"]);
  const minimumFreeGb = parseNumber(values["disk minimum free gb"]);

  return {
    active: enabled === true,
    preDownloadActive: preDownloadEnabled === true,
    loaded,
    roots,
    freshCacheRoots: freshCacheRoots.length > 0
      ? freshCacheRoots
      : [path.join(ROOT, "world", "library", "fresh")].filter((p) => fs.existsSync(p)),
    videoMaxAgeDays: videoMaxAgeDays !== null && videoMaxAgeDays >= 0 ? videoMaxAgeDays : null,
    partMaxAgeDays: partMaxAgeDays !== null && partMaxAgeDays >= 0 ? partMaxAgeDays : null,
    temporaryMaxAgeDays: temporaryMaxAgeDays !== null && temporaryMaxAgeDays >= 0 ? temporaryMaxAgeDays : null,
    publishedMeetingMediaMaxAgeDays: publishedMeetingMediaMaxAgeDays !== null && publishedMeetingMediaMaxAgeDays >= 0
      ? publishedMeetingMediaMaxAgeDays
      : null,
    freshCacheMaxBytes: freshCacheMaxBytes !== null && freshCacheMaxBytes >= 0 ? freshCacheMaxBytes : null,
    warningFreeGb: warningFreeGb !== null && warningFreeGb >= 0 ? warningFreeGb : null,
    minimumFreeGb: minimumFreeGb !== null && minimumFreeGb >= 0 ? minimumFreeGb : null,
  };
}

function diskFreeBytes(mountPath) {
  const res = spawnSync("df", ["-Pk", mountPath], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`df failed: ${String(res.stderr || "").trim()}`);
  const lines = String(res.stdout || "").trim().split(/\r?\n/u);
  const cols = String(lines.at(-1) || "").trim().split(/\s+/u);
  const availableKb = Number(cols[3]);
  if (!Number.isFinite(availableKb)) throw new Error(`cannot parse df output: ${res.stdout}`);
  return availableKb * 1024;
}

function cutoffMs(days) {
  return Date.now() - Math.floor(days * 24 * 60 * 60 * 1000);
}

function walkFiles(root, visit) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(p);
      else if (entry.isFile()) visit(p);
    }
  }
}

function removeFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    fs.unlinkSync(filePath);
    return Number(st.size || 0);
  } catch {
    return 0;
  }
}

function cleanupFiles({ roots, regex, maxAgeDays }) {
  if (maxAgeDays === null) return { count: 0, bytes: 0 };
  const cutoff = cutoffMs(maxAgeDays);
  let count = 0;
  let bytes = 0;
  for (const root of roots) {
    walkFiles(root, (filePath) => {
      if (!regex.test(path.basename(filePath))) return;
      let st = null;
      try {
        st = fs.statSync(filePath);
      } catch {
        return;
      }
      if (Number(st.mtimeMs || 0) > cutoff) return;
      const removed = removeFile(filePath);
      if (removed > 0) {
        count += 1;
        bytes += removed;
      }
    });
  }
  return { count, bytes };
}

function directoryBytes(dirPath) {
  let bytes = 0;
  walkFiles(dirPath, (filePath) => {
    try {
      bytes += Number(fs.statSync(filePath).size || 0);
    } catch {
      // A concurrent cleanup or transient file is not a housekeeping failure.
    }
  });
  return bytes;
}

function publishedMeetingMediaFileInfo(filePath) {
  const normalized = path.normalize(filePath);
  const match = normalized.match(
    /(?:^|[/\\])meetings[/\\](\d{4}-\d{2}-\d{2})_[^/\\]+[/\\]transcript[/\\](meeting-(?:audio|video)\.[^/\\]+)$/iu,
  );
  if (!match) return null;
  const transcriptDir = path.dirname(normalized);
  const markers = [
    ...fs.readdirSync(transcriptDir, { withFileTypes: true }).filter((entry) => (
      entry.isFile() && /\.lemmy-post\.meeting-publish\.response(?:\.attempt-\d+)?\.json$/iu.test(entry.name)
    )),
  ];
  for (const marker of markers) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(transcriptDir, marker.name), "utf8"));
      if (parsed?.ok === true && String(parsed?.post_url || parsed?.transcript_url || "").trim()) {
        return { meetingDate: match[1], marker: marker.name };
      }
    } catch {
      // A malformed marker is never evidence that a recording was published.
    }
  }
  return null;
}

function cleanupPublishedMeetingMedia({ roots, maxAgeDays }) {
  if (maxAgeDays === null) return { count: 0, bytes: 0 };
  const cutoff = new Date(cutoffMs(maxAgeDays)).toISOString().slice(0, 10);
  let count = 0;
  let bytes = 0;
  for (const root of roots) {
    walkFiles(root, (filePath) => {
      const info = publishedMeetingMediaFileInfo(filePath);
      if (!info || info.meetingDate >= cutoff) return;
      const removed = removeFile(filePath);
      if (removed > 0) {
        count += 1;
        bytes += removed;
      }
    });
  }
  return { count, bytes };
}

/** Remove only stale direct children created by reporter temporary stages. */
export function cleanupStaleTemporaryDirectories({ roots = [], maxAgeDays = null, nowMs = Date.now() } = {}) {
  if (maxAgeDays === null) return { count: 0, bytes: 0 };
  const cutoff = Number(nowMs) - Math.floor(maxAgeDays * 24 * 60 * 60 * 1000);
  let count = 0;
  let bytes = 0;
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      // Keep permanent directories such as world/temporary/speaker untouched.
      if (!/(?:qwen-predecode|speaker-sentence)-/iu.test(entry.name)) continue;
      const dirPath = path.join(root, entry.name);
      let stat;
      try {
        stat = fs.statSync(dirPath);
      } catch {
        continue;
      }
      if (Number(stat.mtimeMs || 0) > cutoff) continue;
      const size = directoryBytes(dirPath);
      try {
        fs.rmSync(dirPath, { recursive: true, force: true });
      } catch {
        continue;
      }
      count += 1;
      bytes += size;
    }
  }
  return { count, bytes };
}

function cleanupFreshCache(roots, maxBytes) {
  if (maxBytes === null) return { ran: false };
  const cacheRoots = roots.length > 0 ? roots : [path.join(ROOT, "world", "library", "fresh")];
  const results = cacheRoots.map((dir) => {
    const res = spawnSync("node", [
      path.join(ROOT, "command/cleanup-library-fresh-cache.mjs"),
      "--dir", dir,
      "--max-age-days", "30",
      "--max-bytes", String(Math.floor(maxBytes)),
    ], { cwd: ROOT, encoding: "utf8" });
    return {
      dir,
      status: res.status,
      stdout: String(res.stdout || "").trim(),
      stderr: String(res.stderr || "").trim(),
    };
  });
  return {
    ran: true,
    roots: cacheRoots,
    results,
  };
}

function formatGb(bytes) {
  return (bytes / 1024 / 1024 / 1024).toFixed(2);
}

function runHousekeeping({ policy, mount }) {
  const beforeFree = diskFreeBytes(mount);
  const video = cleanupFiles({
    roots: policy.roots,
    regex: /\.(mp4|webm|mkv|mov)$/iu,
    maxAgeDays: policy.videoMaxAgeDays,
  });
  const partial = cleanupFiles({
    roots: policy.roots,
    regex: /\.(part|tmp)$/iu,
    maxAgeDays: policy.partMaxAgeDays,
  });
  const temporary = cleanupStaleTemporaryDirectories({
    roots: policy.roots,
    maxAgeDays: policy.temporaryMaxAgeDays,
  });
  const publishedMeetingMedia = cleanupPublishedMeetingMedia({
    roots: policy.roots,
    maxAgeDays: policy.publishedMeetingMediaMaxAgeDays,
  });
  const fresh = cleanupFreshCache(policy.freshCacheRoots, policy.freshCacheMaxBytes);
  const afterFree = diskFreeBytes(mount);
  return { beforeFree, afterFree, video, partial, temporary, publishedMeetingMedia, fresh };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const policy = loadPolicy();
  const requiredBytes = Math.max(0, Number(args.requiredBytes || 0));
  const shouldRun = policy.active && (!args.preDownload || policy.preDownloadActive);

  let result = {
    active: shouldRun,
    policy_loaded: policy.loaded,
    roots: policy.roots,
    cleanup: null,
    free_bytes: diskFreeBytes(args.mount),
    warning: "",
  };

  if (shouldRun) {
    result.cleanup = runHousekeeping({ policy, mount: args.mount });
    result.free_bytes = result.cleanup.afterFree;
  }

  if (policy.warningFreeGb !== null && result.free_bytes < policy.warningFreeGb * 1024 * 1024 * 1024) {
    result.warning = `low disk space: free=${formatGb(result.free_bytes)}GiB threshold=${policy.warningFreeGb}GiB`;
    process.stderr.write(`[disk-housekeeping] warning ${result.warning}\n`);
  }

  const requiredFree = policy.minimumFreeGb !== null
    ? (policy.minimumFreeGb * 1024 * 1024 * 1024) + requiredBytes
    : 0;
  if (args.preDownload && policy.preDownloadActive && requiredFree > 0 && result.free_bytes < requiredFree) {
    const msg = `insufficient disk before download: free=${formatGb(result.free_bytes)}GiB required=${formatGb(requiredFree)}GiB`;
    if (args.json) process.stdout.write(`${JSON.stringify({ ...result, error: msg }, null, 2)}\n`);
    throw new Error(msg);
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const cleanup = result.cleanup;
    process.stdout.write(
      `[disk-housekeeping] active=${result.active ? "yes" : "no"} free=${formatGb(result.free_bytes)}GiB`
      + (cleanup ? ` video_deleted=${cleanup.video.count}/${cleanup.video.bytes} partial_deleted=${cleanup.partial.count}/${cleanup.partial.bytes} temporary_deleted=${cleanup.temporary.count}/${cleanup.temporary.bytes}` : "")
      + (cleanup ? ` published_media_deleted=${cleanup.publishedMeetingMedia.count}/${cleanup.publishedMeetingMedia.bytes}` : "")
      + "\n",
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`[disk-housekeeping] error ${String(err?.message || err)}\n`);
    process.exit(1);
  }
}
