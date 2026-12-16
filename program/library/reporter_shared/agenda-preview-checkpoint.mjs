import fs from "node:fs";
import path from "node:path";

function isEnabled(value) {
  return /^(1|true|yes)$/iu.test(String(value || ""));
}

export function forceAgendaPreviewRebuild(env = process.env) {
  return [
    env?.GREY_AGENDA_FORCE_REBUILD,
    env?.GREY_AGENDA_FORCE_WHOLE_SUMMARY,
    env?.GREY_PIPELINE_FORCE_WHOLE_SUMMARY,
    env?.GREY_PIPELINE_FORCE_POST,
    env?.PIPELINE_FORCE_POST,
  ].some(isEnabled);
}

function readNonEmptyFile(filePath) {
  try {
    return fs.existsSync(filePath) && String(fs.readFileSync(filePath, "utf8") || "").trim();
  } catch {
    return "";
  }
}

function hasCompleteAgendaPayload(payloadPath, transcriptDir) {
  const raw = readNonEmptyFile(payloadPath);
  if (!raw) return false;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return false;
  }
  if (String(payload?.content_type || "").trim().toLowerCase() !== "agenda") return false;
  for (const field of ["title", "body_markdown", "agenda_url"]) {
    if (!String(payload?.[field] || "").trim()) return false;
  }
  const htmlPath = String(payload?.local_agenda_html || "").trim();
  if (!htmlPath) return false;
  const resolvedHtml = path.isAbsolute(htmlPath)
    ? htmlPath
    : path.resolve(transcriptDir, htmlPath);
  return Boolean(readNonEmptyFile(resolvedHtml));
}

export function hasAgendaPreviewArtifactsCheckpoint(transcriptDir, agendaPrefix) {
  const canonicalPrefix = String(agendaPrefix || "").replace(/\.agenda$/u, "");
  const hasSummaryArtifact = [...new Set([agendaPrefix, canonicalPrefix])]
    .flatMap((prefix) => [
      path.join(transcriptDir, `${prefix}.agenda-summary.json`),
      path.join(transcriptDir, `${prefix}.agenda-summary.pya`),
      path.join(transcriptDir, `${prefix}.agenda-summary.md`),
    ])
    .some((filePath) => fs.existsSync(filePath) && String(fs.readFileSync(filePath, "utf8") || "").trim());
  if (!hasSummaryArtifact) return false;

  const required = [
    path.join(transcriptDir, `${agendaPrefix}.meeting-summary.md`),
    path.join(transcriptDir, `${agendaPrefix}.meeting-hook.txt`),
    path.join(transcriptDir, `${agendaPrefix}.lemmy-post.json`),
  ];
  if (!required
    .filter((filePath) => !filePath.endsWith(".lemmy-post.json"))
    .every((filePath) => Boolean(readNonEmptyFile(filePath)))) return false;
  return hasCompleteAgendaPayload(
    path.join(transcriptDir, `${agendaPrefix}.lemmy-post.json`),
    transcriptDir,
  );
}

export function hasWholeAgendaSummaryCheckpoint(summaryPath, agendaSections = []) {
  const summary = readNonEmptyFile(summaryPath);
  if (!summary) return false;
  if (!Array.isArray(agendaSections) || !agendaSections.length) return false;
  if (!agendaSections.every((section) => String(section?.summary || "").trim())) return false;
  return [
    "# Whole Meeting Summary",
    "## Top Newsworthy Developments",
    "## Why It Matters",
    "## Watch Next",
  ].every((heading) => summary.includes(heading));
}

export function shouldReuseWholeAgendaSummaryCheckpoint(summaryPath, agendaSections = [], {
  force = false,
  sourcePaths = [],
} = {}) {
  if (force || !hasWholeAgendaSummaryCheckpoint(summaryPath, agendaSections)) return false;
  let summaryStat;
  try {
    summaryStat = fs.statSync(summaryPath);
    if (!summaryStat.isFile()) return false;
  } catch {
    return false;
  }

  for (const sourcePath of [...new Set((Array.isArray(sourcePaths) ? sourcePaths : [])
    .map((value) => String(value || "").trim())
    .filter(Boolean))]) {
    try {
      const sourceStat = fs.statSync(sourcePath);
      if (!sourceStat.isFile() || summaryStat.mtimeMs < sourceStat.mtimeMs) return false;
    } catch {
      return false;
    }
  }
  return true;
}
