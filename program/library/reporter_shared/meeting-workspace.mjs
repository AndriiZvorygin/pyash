import fs from "node:fs";
import path from "node:path";

export function slugify(input) {
  return String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70) || "meeting";
}

export function inferFolder(row = {}) {
  const payload = row.payload || {};
  const day = String(row.since || "").slice(0, 10) || "unknown-day";
  const id = String(payload.meeting_id || "unknown-id");
  return `${day}_${slugify(payload.meeting_name)}_${id.slice(0, 8)}`;
}

export function resolveMeetingDir(row, meetingsDir, { modifiedSinceMs = null } = {}) {
  const inferredFolder = inferFolder(row);
  const inferredDir = path.join(meetingsDir, inferredFolder);
  const payload = row.payload || {};
  const id8 = String(payload.meeting_id || "unknown-id").slice(0, 8);
  const suffix = `_${id8}`;

  if (modifiedSinceMs !== null && Number.isFinite(Number(modifiedSinceMs)) && id8) {
    const freshMatches = fs.existsSync(meetingsDir)
      ? fs.readdirSync(meetingsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith(suffix))
        .map((entry) => ({
          folder: entry.name,
          modifiedAtMs: fs.statSync(path.join(meetingsDir, entry.name)).mtimeMs,
        }))
        .filter((entry) => entry.modifiedAtMs >= Number(modifiedSinceMs))
        .sort((left, right) => right.modifiedAtMs - left.modifiedAtMs || left.folder.localeCompare(right.folder))
      : [];
    if (freshMatches.length) {
      const { folder } = freshMatches[0];
      return { folder, meetingDir: path.join(meetingsDir, folder) };
    }
  }

  if (fs.existsSync(inferredDir)) {
    return { folder: inferredFolder, meetingDir: inferredDir };
  }

  const day = String(row.since || "").slice(0, 10) || "unknown-day";
  if (!fs.existsSync(meetingsDir) || !day || !id8) {
    return { folder: inferredFolder, meetingDir: inferredDir };
  }

  const matches = fs.readdirSync(meetingsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name.startsWith(`${day}_`) && name.endsWith(suffix))
    .sort();
  if (matches.length) {
    const folder = matches[matches.length - 1];
    return { folder, meetingDir: path.join(meetingsDir, folder) };
  }

  // Stable meeting identity outranks a UTC-derived day when the pipeline uses
  // a local calendar date for its workspace name.
  const idMatches = fs.readdirSync(meetingsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name.endsWith(suffix))
    .sort();
  if (idMatches.length === 1) {
    const folder = idMatches[0];
    return { folder, meetingDir: path.join(meetingsDir, folder) };
  }

  return { folder: inferredFolder, meetingDir: inferredDir };
}
