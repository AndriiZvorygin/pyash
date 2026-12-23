import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  readPyaMapArtifact,
  writePyaMapArtifact,
  validateMeetingSummaryChunksStrict,
  validateMeetingSummaryArtifactStrict,
} from "./agenda-stage-contracts.mjs";
import { unsupportedNumericTokens } from "./grounded-numeric-fidelity.mjs";
import { agendaPreviewPriorityAdjustment } from "./agenda-preview-priority.mjs";
import {
  auditFinancialClaim,
  containsFinancialClaimText,
} from "./financial-claim-audit.mjs";
import { parseStage3JsonObject } from "./agenda-stage3-summary-renderer.mjs";
import { requestManagedOllamaChat } from "../../runtime/gpu/managed-ollama.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const OLLAMA_URL = process.env.OLLAMA_HOST?.replace(/\/$/u, "")
  ? `${process.env.OLLAMA_HOST.replace(/\/$/u, "")}/api/chat`
  : "http://mriczo:11434/api/chat";
const RESOLVED_OLLAMA_HOST = OLLAMA_URL.replace(/\/api\/chat$/u, "");
const MAX_ATTEMPTS = Math.max(
  1,
  Number.parseInt(String(process.env.MEETING_SUMMARY_OLLAMA_ATTEMPTS || "4"), 10) || 4,
);
const OLLAMA_RETRY_ATTEMPTS = Math.max(
  1,
  Number.parseInt(String(process.env.MEETING_SUMMARY_OLLAMA_RETRY_ATTEMPTS || "3"), 10) || 3,
);
const OLLAMA_RETRY_DELAY_MS = Math.max(
  0,
  Number.parseInt(String(process.env.MEETING_SUMMARY_OLLAMA_RETRY_DELAY_MS || "2500"), 10) || 2500,
);
const OLLAMA_TIMEOUT_MS = Math.max(
  5000,
  Number.parseInt(String(process.env.MEETING_SUMMARY_OLLAMA_TIMEOUT_MS || "300000"), 10) || 300000,
);
const PASS_THRESHOLD = 0.8;
const SUMMARY_TIME_MODE = String(process.env.AGENDA_SUMMARY_TIME_MODE || "standard").trim().toLowerCase();

const STAGE_A_TARGET_BYTES = Number.parseInt(String(process.env.MEETING_SUMMARY_STAGE_A_TARGET_BYTES || "2500"), 10);
const STAGE_A_HARD_MAX_BYTES = Number.parseInt(String(process.env.MEETING_SUMMARY_STAGE_A_HARD_MAX_BYTES || "4500"), 10);

const AGENDA_SUMMARY_ROOT = "agenda summary artifact";
const MEETING_SUMMARY_CHUNKS_ROOT = "meeting summary chunks artifact";
const MEETING_SUMMARY_ROOT = "meeting summary artifact";
const BANNED_RECAP_PHRASES = [
  "distributive justice",
  "ring-fenced",
  "reclamation",
  "spirited debate",
  "stark reality check",
  "no unresolved issues",
  "complex landscape",
];

const MONTHS = new Map([
  ["january", 1], ["february", 2], ["march", 3], ["april", 4],
  ["may", 5], ["june", 6], ["july", 7], ["august", 8],
  ["september", 9], ["october", 10], ["november", 11], ["december", 12],
]);

function parseExplicitDate(value = "") {
  const text = String(value || "");
  const candidates = [];
  for (const match of text.matchAll(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/gu)) {
    candidates.push([Number(match[1]), Number(match[2]), Number(match[3])]);
  }
  for (const match of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/gu)) {
    candidates.push([Number(match[3]), Number(match[1]), Number(match[2])]);
  }
  for (const match of text.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(20\d{2})\b/giu)) {
    candidates.push([Number(match[3]), MONTHS.get(match[1].toLowerCase()), Number(match[2])]);
  }
  for (const [year, month, day] of candidates) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return date;
  }
  return null;
}

function itemIdentityText(item = {}) {
  const labels = (Array.isArray(item?.attachments) ? item.attachments : [])
    .map((attachment) => String(attachment?.label || "").trim());
  return [item?.title, ...labels].map((value) => String(value || "").trim()).filter(Boolean).join(" ");
}

export function filterUpcomingDatedPriorMinutesItems(topItems = [], displayItems = [], meetingDate = "", { upcoming = false } = {}) {
  const items = Array.isArray(topItems) ? topItems : [];
  if (!upcoming) return items;
  const cutoff = parseExplicitDate(meetingDate);
  if (!cutoff) return items;
  const displayByCode = new Map((Array.isArray(displayItems) ? displayItems : [])
    .map((item) => [String(item?.item || "").trim().toLowerCase(), item]));
  return items.filter((item) => {
    const display = displayByCode.get(String(item?.item || "").trim().toLowerCase()) || {};
    const identity = itemIdentityText({
      ...display,
      ...item,
      attachments: Array.isArray(item?.attachments) && item.attachments.length
        ? item.attachments
        : display?.attachments,
    });
    if (!/\bminutes?\b/iu.test(identity)) return true;
    const dated = parseExplicitDate(identity);
    return !dated || dated >= cutoff;
  });
}

export function stripUpcomingProceedingsConfirmationBylawAttachmentText(sourceText = "", attachmentLabels = [], { upcoming = false } = {}) {
  const source = String(sourceText || "");
  if (!upcoming || !source.trim()) return source;
  const labels = new Set((Array.isArray(attachmentLabels) ? attachmentLabels : [])
    .map((label) => String(label || "").trim().toLocaleLowerCase("en-CA"))
    .filter(Boolean));
  if (!labels.size) return source;
  return source.split(/\n\n---\n\n/u).map((block, index) => {
    if (index === 0) return block;
    const title = String(block.match(/^Attachment:\s*([^\r\n]+)/iu)?.[1] || "").trim();
    if (!title || !labels.has(title.toLocaleLowerCase("en-CA"))) return block;
    const isProceedingsConfirmationBylaw = /\bby[-\s]?law\b[\s\S]{0,500}\bconfirm(?:ation|ing)?\s+(?:the\s+)?proceedings\b/iu.test(`${title}\n${block}`)
      || /\bconfirm(?:ation|ing)?\s+of\s+proceedings\b[\s\S]{0,500}\bby[-\s]?law\b/iu.test(`${title}\n${block}`);
    if (!isProceedingsConfirmationBylaw) return block;
    const bodyStart = block.indexOf("\n\n");
    return bodyStart >= 0 ? block.slice(0, bodyStart) : block;
  }).join("\n\n---\n\n");
}

function usage() {
  return [
    "Usage: node command/summarize_whole_meeting_from_agenda_summary.mjs <transcript_dir> [prefix] [focus]",
    "Example: node command/summarize_whole_meeting_from_agenda_summary.mjs artifacts/.../transcript auto \"the newsworthy juicy bits and whats unusual\"",
  ].join("\n");
}

function nowIso() {
  return new Date().toISOString();
}

function ensureDir(dirPath) {
  const st = fs.statSync(dirPath, { throwIfNoEntry: false });
  if (!st || !st.isDirectory()) throw new Error(`transcript directory not found: ${dirPath}`);
}

function resolvePathFromRoot(inputPath) {
  if (path.isAbsolute(inputPath)) return path.normalize(inputPath);
  const fromCwd = path.resolve(process.cwd(), inputPath);
  if (fs.existsSync(fromCwd)) return fromCwd;
  return path.resolve(ROOT, inputPath);
}

function readNormalizeCheckpoint(transcriptDir, prefix) {
  const metaPath = path.join(transcriptDir, `${prefix}.normalize.metadata.json`);
  if (!fs.existsSync(metaPath)) return { exists: false, complete: false };
  try {
    const obj = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    const total = Number(obj?.chunks_total);
    const done = Number(obj?.chunks_processed);
    const complete = Number.isFinite(total) && total > 0 && done === total;
    return { exists: true, complete };
  } catch {
    return { exists: true, complete: false };
  }
}

function pickAgendaSummaryArtifact(transcriptDir, prefix = "auto") {
  const wantsAuto = !prefix || /^auto$/iu.test(String(prefix));
  if (!wantsAuto) {
    const preferredPya = path.join(transcriptDir, `${prefix}.agenda-summary.pya`);
    if (fs.existsSync(preferredPya)) return { summaryPath: preferredPya, resolvedPrefix: prefix };
    throw new Error(`canonical agenda summary missing: ${preferredPya}`);
  }

  const pyaCandidates = fs.readdirSync(transcriptDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .filter((name) => name.endsWith(".agenda-summary.pya"));
  if (!pyaCandidates.length) {
    throw new Error(`no *.agenda-summary.pya found in ${transcriptDir}`);
  }
  const rankedPya = pyaCandidates.map((name) => {
    const full = path.join(transcriptDir, name);
    const st = fs.statSync(full);
    const pfx = name.replace(/\.agenda-summary\.pya$/u, "");
    const cp = readNormalizeCheckpoint(transcriptDir, pfx);
    let score = 0;
    if (cp.complete) score += 400;
    if (cp.exists && !cp.complete) score -= 300;
    if (/normalized/iu.test(pfx)) score += 150;
    if (/test|tmp|partial/iu.test(pfx)) score -= 250;
    return { full, pfx, score, mtimeMs: Number(st.mtimeMs || 0), size: Number(st.size || 0), name };
  }).sort((a, b) =>
    b.score - a.score
    || b.mtimeMs - a.mtimeMs
    || b.size - a.size
    || a.name.localeCompare(b.name),
  );
  const chosen = rankedPya[0];
  return { summaryPath: chosen.full, resolvedPrefix: chosen.pfx };
}

function ollamaStatusRetryable(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function ollamaErrorRetryable(error) {
  if (error?.retryable === true) return true;
  const message = String(error?.message || error || "");
  return /AbortError|fetch failed|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|timed out|gpu-managed.*(?:failed|timed out)|status\s+(?:408|425|429|5\d\d)/iu.test(message);
}

function waitMs(durationMs) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(durationMs) || 0)));
}

export async function requestOllamaChat(messages, {
  numPredict = 520,
  format = "",
  env = process.env,
  fetchImpl = globalThis.fetch,
  retryAttempts = OLLAMA_RETRY_ATTEMPTS,
  retryDelayMs = OLLAMA_RETRY_DELAY_MS,
  sleepImpl = waitMs,
} = {}) {
  const attempts = Math.max(1, Number.parseInt(String(retryAttempts), 10) || 1);
  const delay = Math.max(0, Number(retryDelayMs) || 0);
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const json = await requestManagedOllamaChat({
        ollamaUrl: OLLAMA_URL,
        managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || "",
        messages,
        format,
        env,
        think: false,
        keepAlive: 300,
        options: { num_predict: numPredict },
        fetchImpl,
        timeoutMs: OLLAMA_TIMEOUT_MS,
      });
      const content = String(json?.message?.content || json?.response || "").trim();
      // Managed workers can occasionally return a successful HTTP response
      // with an empty assistant message while the model is still warming or
      // the queue is recovering.  Treat that exactly like a retryable
      // transport failure; callers must never interpret an empty completion
      // as a valid summary.
      if (!content) {
        const emptyResponse = new Error("empty assistant response from managed Ollama");
        emptyResponse.retryable = true;
        throw emptyResponse;
      }
      return content;
    } catch (error) {
      lastError = error;
      if (!ollamaErrorRetryable(error) || attempt >= attempts) break;
      await sleepImpl(delay * (2 ** (attempt - 1)));
    }
  }

  if (lastError && !/^ollama status \d+$/u.test(String(lastError.message || ""))) {
    throw new Error(`Ollama fetch failed for whole-meeting-summary using OLLAMA_HOST=${RESOLVED_OLLAMA_HOST} endpoint=${OLLAMA_URL}; check reachability to mriczo:11434 (${String(lastError?.message || lastError)})`);
  }
  throw lastError || new Error("ollama request failed for whole-meeting-summary");
}

async function ask(messages, options = {}) {
  return requestOllamaChat(messages, options);
}

function sectionContent(mdText, heading) {
  const lines = String(mdText || "").split(/\r?\n/u);
  const target = String(heading || "").trim().toLowerCase();
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^##\s+(.+?)\s*$/u);
    if (!m) continue;
    if (m[1].trim().toLowerCase() === target) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start; i < lines.length; i += 1) {
    if (/^##\s+/u.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

function hasCompleteRequiredSections(mdText, minTopLength = 180) {
  const text = String(mdText || "");
  const hasH1 = /^#\s+Whole Meeting Summary\b/mu.test(text);
  const hasTop = /^##\s+Top Newsworthy Developments\b/mu.test(text);
  const hasWhy = /^##\s+Why It Matters\b/mu.test(text);
  const hasWatch = /^##\s+Watch Next\b/mu.test(text);
  if (!hasH1 || !hasTop || !hasWhy || !hasWatch) return false;
  const top = sectionContent(text, "Top Newsworthy Developments");
  const why = sectionContent(text, "Why It Matters");
  const watch = sectionContent(text, "Watch Next");
  return top.length >= Math.max(0, Number(minTopLength) || 0) && why.length >= 30 && watch.length >= 20;
}

function normalizeRequiredSummaryHeadings(mdText = "") {
  let out = String(mdText || "");
  out = out.replace(/^##\s+Top\s+Newsworthy\s+Developements\b/gimu, "## Top Newsworthy Developments");
  out = out.replace(/^##\s+Most\s+Newsworthy\s+Items\b/gimu, "## Top Newsworthy Developments");
  out = out.replace(/^##\s+Why\s+it\s+Matters\b/gimu, "## Why It Matters");
  out = out.replace(/^##\s+Watch\s+next\b/gimu, "## Watch Next");
  return out;
}

function matchesAnyPattern(text, patterns = []) {
  const value = String(text || "").toLowerCase();
  return patterns.some((p) => {
    if (!p) return false;
    if (p instanceof RegExp) return p.test(value);
    return value.includes(String(p).toLowerCase());
  });
}

function proceduralHeading(heading = "") {
  return matchesAnyPattern(heading, [
    /^\s*\d+(?:\.[a-z0-9]+)?\s+o canada\b/u,
    /^\s*\d+(?:\.[a-z0-9]+)?\s+roll call\b/u,
    /^\s*\d+(?:\.[a-z0-9]+)?\s+land acknowledgement\b/u,
    /^\s*\d+(?:\.[a-z0-9]+)?\s+declaration of interest\b/u,
    /call to order/u,
    /additional business/u,
    /declarations of interest/u,
    /confirmation of .*minutes/u,
    /move .*committee of the whole/u,
    /adjournment/u,
    /correspondence received/u,
  ]);
}

function lowSignalSummary(summary = "", heading = "") {
  const s = String(summary || "").toLowerCase().replace(/\s+/gu, " ").trim();
  const h = String(heading || "").toLowerCase().replace(/\s+/gu, " ").trim();
  if (!s) return true;
  if (/\bother business\b/u.test(h) && /\bno items? (?:were )?(?:presented|submitted)\b/u.test(s)) return true;
  if (/\bnotices? of motion\b/u.test(h)
    && /\b(?:no notices? of motion|no motions? (?:were )?served|seeing no hands(?: go up)?|no hands (?:were )?(?:raised|up))\b/u.test(s)) {
    return true;
  }
  return /\b(no submissions?|none submitted|no deputations?|none scheduled|no scheduled sessions?|for information only|no correspondence(?:\s+items?)?\s+(?:were\s+presented|for\s+consideration)|meeting then proceeded)\b/u.test(s);
}

function scoreNewsCandidate(section = {}) {
  const heading = String(section?.heading || "");
  const summary = String(section?.summary || "");
  const hay = `${heading} ${summary}`.toLowerCase();
  let score = 0;
  if (proceduralHeading(heading)) score -= 12;
  if (lowSignalSummary(summary)) score -= 20;
  if (/\bby-?laws?\b/u.test(hay)) score += 5;
  if (/\bfirefighters?\b/u.test(hay)) score += 7;
  if (/\bpublic forum\b/u.test(hay)) score += 6;
  if (/\bfourth avenue|roadway|one-way|infrastructure\b/u.test(hay)) score += 8;
  if (/\bdefer|deferred|defeated|carried|approved|passed|rejected\b/u.test(hay)) score += 5;
  if (/\bstaff report|report\b/u.test(hay)) score += 3;
  if (/\bcost|budget|funding|tax|surplus\b/u.test(hay)) score += 4;
  if (/\b(food|hunger|food insecurity|wheelchair|accessibility|hospital|taxi|housing|rent|safety|health|poverty)\b/u.test(hay)) score += 14;
  if (/\bconsent agenda|administrative|for information only|correspondence\b/u.test(hay)) score -= 8;
  if (/\bdiscussed|considered|presented\b/u.test(hay)) score += 2;
  const words = summary.split(/\s+/u).filter(Boolean).length;
  if (words >= 22) score += 2;
  if (words < 8) score -= 3;
  return score + agendaPreviewPriorityAdjustment({ title: heading, summary });
}

function humanImpactPriority(section = {}) {
  const heading = String(section?.heading || "");
  const summary = String(section?.summary || "");
  const hay = `${heading} ${summary}`.toLowerCase();
  let p = 0;
  if (/\b(wheelchair|accessibility|hospital|taxi|mobility)\b/u.test(hay)) p += 10;
  if (/\b(food insecurity|food security|hunger|poverty|housing|rent|cost of living)\b/u.test(hay)) p += 9;
  if (/\b(health|safety)\b/u.test(hay)) p += 5;
  if (/\b(consent agenda|administrative|lease assignment|business license|for information only)\b/u.test(hay)) p -= 8;
  return p;
}

export function buildNewsPriorityItems(sections = [], topN = 8) {
  return (Array.isArray(sections) ? sections : [])
    .map((section, i) => {
      const heading = String(section?.heading || "").trim();
      const summary = String(section?.summary || "").trim();
      return {
        index: Number(section?.index || i + 1),
        heading,
        summary,
        score: scoreNewsCandidate(section),
      };
    })
    .filter((row) => row.heading && row.summary && !proceduralHeading(row.heading) && !lowSignalSummary(row.summary, row.heading))
    .sort((a, b) => humanImpactPriority(b) - humanImpactPriority(a) || b.score - a.score || a.index - b.index)
    .slice(0, topN);
}

function synthesisPenalty(mdText = "") {
  const text = String(mdText || "");
  const lower = text.toLowerCase();
  let penalty = 0;
  for (const phrase of BANNED_RECAP_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) penalty += 0.14;
  }
  const opener = text.split(/\n\n/u).find((x) => x.trim() && !x.trim().startsWith("#")) || "";
  if (/\bmove into committee of the whole\b/iu.test(opener)) penalty += 0.22;
  return Math.min(0.7, penalty);
}

export function governingBodyDefects(mdText = "", bodyLabel = "", authoritativeSource = "") {
  const text = String(mdText || "");
  const source = String(authoritativeSource || "").toLowerCase();
  const body = String(bodyLabel || "").toLowerCase();
  const action = String.raw`(?:members?\s+)?(?:convened|met|heard|reviewed|considered|approved|adopted|voted|directed|received|discussed|deliberated|authorized|awarded|supported|expressed\s+support)`;
  const sourceActionForms = {
    approved: "(?:approved|approving|approval|approve|passed|carried|endorsed)",
    adopted: "(?:adopted|adopting|adoption|passed|carried|endorsed)",
    voted: "(?:voted|vote|voting|carried|approved|adopted)",
    authorized: "(?:authorized|authorizing|authorization|approved|adopted|passed|carried)",
    awarded: "(?:awarded|awarding|award|approved|passed|carried)",
    supported: "(?:supported|supporting|support|endorsed|approving|approved)",
    "expressed support": "(?:expressed\\s+support|supported|supporting|endorsed)",
  };
  const defects = [];
  const sourceSentences = source.split(/(?<=[.!?])\s+/u);
  const sourceSupportsActingBody = (matchText) => {
    const match = String(matchText || "").match(/\b(council|committee|board)\b[\s\S]*?\b(convened|met|heard|reviewed|considered|approved|adopted|voted|directed|received|discussed|deliberated|authorized|awarded|supported|expressed\s+support)\b/iu);
    if (!match) return false;
    const actingBody = match[1];
    const verb = match[2];
    const sourceVerb = sourceActionForms[verb.toLowerCase()] || verb;
    const sentencePattern = new RegExp(
      `\\b(?:[\\p{L}][\\p{L}'’-]*\\s+){0,5}${actingBody}\\b[^.!?\\n]{0,180}\\b${sourceVerb}\\b`,
      "iu",
    );
    return sourceSentences.some((sentence) => sentencePattern.test(sentence));
  };
  const collectUnsupported = (pattern) => Array.from(text.matchAll(pattern), (match) => match[0])
    .filter((match) => !source.includes(match.toLowerCase()) && !sourceSupportsActingBody(match));
  if (!body.includes("council")) {
    defects.push(...collectUnsupported(new RegExp(String.raw`\bcouncil\s+${action}\b`, "giu")));
  }
  if (!body.includes("committee")) {
    defects.push(...collectUnsupported(new RegExp(String.raw`\bcommittee\s+${action}\b`, "giu")));
  }
  if (!body.includes("board")) {
    defects.push(...collectUnsupported(new RegExp(String.raw`\bboard\s+${action}\b`, "giu")));
  }
  return [...new Set(defects)];
}

export function previewTemporalDefects(mdText = "") {
  const text = String(mdText || "");
  const patterns = [
    /\b(?:council|committee(?:\s*-\s*[a-z][a-z -]*)?|board(?:\s*-\s*[a-z][a-z -]*)?)(?: members)?\s+(?:called(?:\s+the\s+meeting)?\s+to\s+order|convened|met|heard|reviewed|considered|approved|adopted|voted|directed|received|confirmed|transitioned|discussed)\b/giu,
    /\b(?:the )?(?:meeting|session)\s+(?:convened|met|opened|prioritized|focused|heard|reviewed|considered|approved|adopted|transitioned|discussed)\b/giu,
    /\b(?:the )?(?:morning|afternoon|evening)\s+(?:also\s+)?saw\b/giu,
    /\bofficials\s+moved\s+forward\b/giu,
  ];
  return [...new Set(patterns.flatMap((pattern) => Array.from(text.matchAll(pattern), (match) => match[0])))];
}

function extractHeadings(mdText) {
  return String(mdText || "").split(/\r?\n/u)
    .filter((line) => /^#{1,2}\s+/u.test(line))
    .map((line) => line.trim());
}

function deriveMeetingDateFromTranscriptDir(transcriptDir) {
  const meetingDir = path.basename(path.dirname(String(transcriptDir || "")));
  const m = meetingDir.match(/^(\d{4})-(\d{2})-(\d{2})/u);
  if (!m) return { iso: "", long: "" };
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const dt = new Date(`${iso}T12:00:00Z`);
  const long = dt.toLocaleDateString("en-CA", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  return { iso, long };
}

function deriveMeetingContext(transcriptDir) {
  const meetingDir = path.dirname(String(transcriptDir || ""));
  const meetingJsonPath = path.join(meetingDir, "meeting.json");
  let bodyLabel = "";
  let jurisdiction = "";
  const normalizeBodyLabel = (label) => {
    let out = String(label || "").trim().replace(/\s+/gu, " ");
    out = out.replace(/^((?:Council Meeting|Committee|Board))\s*-\s*\1\s*-\s*/iu, "$1 - ");
    out = out.replace(/^Committee\s*-\s*Committee of\s+/iu, "Committee of ");
    out = out.replace(/^Board\s*-\s*Board of\s+/iu, "Board of ");
    out = out.replace(/\s*-\s*/gu, " - ");
    return out.trim();
  };
  const envJurisdiction = String(process.env.MEETING_JURISDICTION || process.env.JURISDICTION || "").trim();
  if (envJurisdiction) jurisdiction = envJurisdiction;
  try {
    const meeting = JSON.parse(fs.readFileSync(meetingJsonPath, "utf8"));
    const payload = meeting?.payload || {};
    bodyLabel = normalizeBodyLabel(String(payload?.meeting_name || payload?.meeting_type || "").trim());
    if (!jurisdiction) {
      jurisdiction = String(payload?.jurisdiction || payload?.municipality || payload?.county || "").trim();
    }
  } catch {}

  if (!jurisdiction) {
    const slug = String(path.basename(path.dirname(path.dirname(meetingDir))) || "").trim();
    jurisdiction = slug
      ? slug.split("-").map((part) => part ? (part[0].toUpperCase() + part.slice(1)) : "").join(" ")
      : "Local Municipality";
  }

  if (!bodyLabel) {
    const dirName = path.basename(meetingDir);
    if (/committee-corporate-services/iu.test(dirName)) bodyLabel = "Committee - Corporate Services";
    else if (/committee-operations/iu.test(dirName)) bodyLabel = "Committee - Operations";
    else if (/committee-community-services/iu.test(dirName)) bodyLabel = "Committee - Community Services";
    else if (/council/iu.test(dirName)) bodyLabel = "Council Meeting - Regular";
    else bodyLabel = "Council";
  }
  bodyLabel = normalizeBodyLabel(bodyLabel);
  return { bodyLabel, jurisdiction };
}

function asPositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function byteLengthUtf8(text) {
  return Buffer.byteLength(String(text || ""), "utf8");
}

function toSectionSourceBlock(section = {}, sectionIndex = 1) {
  const heading = String(section.heading || `Section ${sectionIndex}`).trim();
  const summary = String(section.summary || "").trim();
  const chapterText = String(section["chapter text"] || "").trim();
  const partIndex = Number(section["part index"] || 0);
  const partTotal = Number(section["part total"] || 1);
  const lines = [
    `Section ${sectionIndex}: ${heading}`,
    `Part: ${partIndex > 0 ? partIndex : 1}/${partTotal > 0 ? partTotal : 1}`,
    `Summary: ${summary || "(none)"}`,
  ];
  if (chapterText) lines.push(`Chapter text: ${chapterText}`);
  const chapters = Array.isArray(section.chapters) ? section.chapters : [];
  for (const chapter of chapters) {
    const title = String(chapter?.title || "").trim();
    const text = String(chapter?.text || "").trim();
    if (!title && !text) continue;
    // Child summaries are useful for the agenda artifact, but they are a
    // second generated prose layer and can repeat a neighboring or disputed
    // outcome. Whole-meeting synthesis receives the independently audited
    // parent section summary; retain child headings only as identity cues.
    lines.push(`Child topic: ${title || "(untitled)"}`);
  }
  return lines.join("\n");
}

function buildChunkUnitsFromSections(sections = [], {
  targetBytes = STAGE_A_TARGET_BYTES,
  hardMaxBytes = STAGE_A_HARD_MAX_BYTES,
} = {}) {
  if (!Array.isArray(sections) || !sections.length) {
    throw new Error("meeting summary stage A defective: no sections available");
  }
  const safeTarget = asPositiveInt(targetBytes, 12000);
  const safeHardMax = Math.max(asPositiveInt(hardMaxBytes, 16000), safeTarget);

  const units = [];
  let current = null;

  function pushCurrent() {
    if (!current) return;
    current["source section count"] = current.sections.length;
    current["source byte count"] = current["source text bytes"];
    current["covered headings"] = current.sections.map((s) => s.heading);
    current["section start index"] = current.sections[0].index;
    current["section end index"] = current.sections[current.sections.length - 1].index;
    units.push(current);
    current = null;
  }

  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i] || {};
    const index = i + 1;
    const heading = String(sec.heading || `Section ${index}`).trim();
    const textBlock = toSectionSourceBlock(sec, index);
    const blockBytes = byteLengthUtf8(textBlock);
    const entry = { index, heading, text: textBlock, bytes: blockBytes };

    if (!current) {
      current = {
        sections: [entry],
        source: textBlock,
        "source text bytes": blockBytes,
      };
      continue;
    }

    const joiner = "\n\n---\n\n";
    const projectedSource = `${current.source}${joiner}${textBlock}`;
    const projectedBytes = byteLengthUtf8(projectedSource);
    const exceedsTarget = projectedBytes > safeTarget;
    const currentAtLeastOne = current.sections.length >= 1;
    if (exceedsTarget && currentAtLeastOne) {
      pushCurrent();
      current = {
        sections: [entry],
        source: textBlock,
        "source text bytes": blockBytes,
      };
      continue;
    }
    current.sections.push(entry);
    current.source = projectedSource;
    current["source text bytes"] = projectedBytes;
  }
  pushCurrent();

  for (let i = 0; i < units.length; i += 1) {
    const chunkId = `chunk_${String(i + 1).padStart(3, "0")}`;
    units[i]["chunk id"] = chunkId;
    units[i]["source byte count"] = Number(units[i]["source byte count"] || 0);
    units[i]["over hard max"] = units[i]["source byte count"] > safeHardMax;
  }

  return { units, safeTarget, safeHardMax };
}

function validateChunkCoverage(units = [], sectionTotal = 0) {
  let expectedStart = 1;
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i] || {};
    const start = Number(unit["section start index"]);
    const end = Number(unit["section end index"]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new Error(`meeting summary stage A defective: invalid chunk range at chunk=${i + 1}`);
    }
    if (start !== expectedStart) {
      throw new Error(`meeting summary stage A defective: section omission/overlap at chunk=${i + 1} expected=${expectedStart} got=${start}`);
    }
    expectedStart = end + 1;
  }
  if (expectedStart !== sectionTotal + 1) {
    throw new Error(`meeting summary stage A defective: section coverage ended at ${expectedStart - 1} expected ${sectionTotal}`);
  }
}

function buildChunkSummaryPrompt({
  chunkId,
  sectionStartIndex,
  sectionEndIndex,
  coveredHeadings,
  chunkSource,
  focus,
  meetingDateIso,
  meetingDateLong,
  bodyLabel,
  jurisdiction,
}) {
  const focusLine = String(focus || "").trim() || "factual civic reporting";
  const headings = (Array.isArray(coveredHeadings) ? coveredHeadings : []).map((h) => `- ${h}`).join("\n");
  return [
    "Create a grounded, readable local-news chunk summary for whole-meeting synthesis.",
    "",
    `Chunk id: ${chunkId}`,
    `Covered sections: ${sectionStartIndex} to ${sectionEndIndex}`,
    `Meeting date: ${meetingDateLong || meetingDateIso || "unknown"}`,
    `Governing body: ${bodyLabel || "unknown"}`,
    `Jurisdiction: ${jurisdiction || "unknown"}`,
    `Focus: ${focusLine}`,
    "",
    "Covered headings:",
    headings || "- (none)",
    "",
    "Required coverage:",
    ...(SUMMARY_TIME_MODE === "upcoming"
      ? [
        "- Major topics scheduled or proposed for consideration in this range.",
        "- Decisions requested in the agenda package; do not claim Council has voted or acted.",
      ]
      : [
        "- Major topics discussed in this range.",
        "- Important decisions / vote outcomes, and clearly state when no decision was taken.",
      ]),
    "- Unresolved issues / follow-up requested by council/staff.",
    "- Notable events that matter to readers.",
    "",
    "Style constraints:",
    "- Readable local-news style: clear, specific, and human.",
    "- Keep tone grounded; avoid ideological framing or invented drama.",
    "- Do not use: distributive justice, ring-fenced, reclamation, spirited debate, stark reality check, no unresolved issues.",
    "",
    "Output constraints:",
    "- Output one labeled bullet for every covered heading, in the same order.",
    "- Begin each bullet with the exact covered heading, followed by a colon.",
    "- Give each substantive bullet 1 to 2 sentences. Keep procedural bullets to one short clause.",
    "- Never combine two covered headings in one bullet.",
    "- Source-faithful and concrete.",
    "- No invented facts.",
    `- Refer to the meeting's governing body as "${bodyLabel || "the governing body"}"; do not substitute Council, county council, or another body label.`,
    "- The meeting date, governing body, jurisdiction, focus, and chunk metadata above are routing context only. Do not state them as facts unless the same detail appears verbatim in SOURCE_SECTION_SUMMARIES.",
    "- Preserve an action by a subordinate committee or board only when that acting body and action are explicit in the source.",
    "- Do not name individual councillors, motion movers, or seconders. Describe the committee, staff, presenter, report, or correspondence instead.",
    "- Do not add a person's name merely to make a sentence sound specific. A presenter or correspondence author's name is allowed only when it appears verbatim in the source and is essential to understanding the topic.",
    "- One agenda heading may contain several unrelated subtopics, events, speakers, or child chapters. Keep each source-supported actor, action, event, and location paired only as the source pairs them; chronology or proximity alone does not establish a relationship.",
    "- Do not attach an event, venue, cause, purpose, or participant to the preceding organization or topic unless the source explicitly links them. State distinct topics in separate sentences when their relationship is not explicit.",
    "- Do not turn reviewed, discussed, proposed, considered, or received items into approved, adopted, awarded, authorized, or funded outcomes.",
    "- Preserve status and tense exactly: do not change cleared/completed/authorized into targeting/planned/pending, or change a proposal into a completed outcome.",
    "- If a person's name in a heading differs from a person's name in its summary, omit both names rather than merging or choosing between them.",
    "- Canonical covered headings are authoritative for agenda item names, report codes, projects, and locations. If body text conflicts with a heading on one of those identifiers, use the heading value and omit the conflicting value.",
    "- Do not combine separate agenda items into one motion, outcome, cause, or attribution.",
    "- Do not combine separate subtopics, events, or speaker turns within one agenda item into a shared claim. The same heading or nearby placement does not prove that one organization hosted, sponsored, caused, or participated in another event.",
    ...(SUMMARY_TIME_MODE === "upcoming"
      ? [
        "- This is an upcoming agenda preview before the meeting occurs.",
        "- Use present/future framing such as is scheduled, will consider, or the agenda proposes.",
        "- Never say the meeting convened, Council heard/reviewed/approved/directed, the session prioritized, or the afternoon saw an event.",
        "- Past actions described inside supporting reports must be clearly attributed to those reports or earlier dated meetings.",
      ]
      : []),
    "",
    "SOURCE_SECTION_SUMMARIES:",
    chunkSource,
  ].join("\n");
}

function buildFreshChunkRetryPrompt({
  chunkId,
  sectionStartIndex,
  sectionEndIndex,
  coveredHeadings,
  chunkSource,
  bodyLabel,
} = {}) {
  const headings = (Array.isArray(coveredHeadings) ? coveredHeadings : []).map((h) => `- ${h}`).join("\n");
  return [
    "Write a fresh, source-grounded local-news chunk summary from the supplied section summaries.",
    "Return one bullet for each covered heading, in the exact order, with the exact heading followed by a colon.",
    "Use one or two factual sentences for substantive headings and one short clause for procedural headings.",
    "Use only SOURCE_SECTION_SUMMARIES as evidence. Do not copy or repair any earlier draft.",
    "Do not mention the meeting date, jurisdiction, governing body, or focus unless that exact detail appears in SOURCE_SECTION_SUMMARIES.",
    "Do not invent names, locations, causes, approvals, vote outcomes, or relationships; preserve proposal-versus-decision status.",
    `If a body label is needed, use only "${bodyLabel || "the governing body"}" and only when the source supports it.`,
    `Chunk id: ${chunkId}`,
    `Covered sections: ${sectionStartIndex} to ${sectionEndIndex}`,
    "Covered headings:",
    headings || "- (none)",
    "SOURCE_SECTION_SUMMARIES:",
    chunkSource,
  ].join("\n");
}

function buildChunkScorePrompt({ chunkSource = "", chunkSummary = "", bodyLabel = "" }) {
  return [
    "Score CHUNK_SUMMARY for strict semantic faithfulness to CHUNK_SOURCE.",
    "",
    "Rules:",
    "- Penalize inverted amounts, terms, dates, directions, approvals, or outcomes.",
    "- Penalize invented causality, funding links, motives, constraints, and vote results.",
    "- Penalize facts moved or linked across separate agenda topics, subtopics, child chapters, speakers, or events without an explicit source relationship.",
    "- Penalize named councillors, motion movers, or seconders.",
    `- Penalize unsupported substitution of the meeting body "${bodyLabel || "the supplied governing body"}".`,
    "- Do not penalize a subordinate committee or board action explicitly stated in CHUNK_SOURCE.",
    "- Do not penalize concise omission; this is a bounded intermediate summary.",
    "",
    "Output:",
    "- Return exactly two lines and no analysis.",
    "- First line: FINAL_SCORE: <number from 0.00 to 1.00>.",
    "- Second line: FEEDBACK: <one short correction sentence>.",
    "",
    "CHUNK_SOURCE:",
    chunkSource,
    "",
    "CHUNK_SUMMARY:",
    chunkSummary,
  ].join("\n");
}

function buildChunkReviewAdjudicationPrompt({
  chunkSource = "",
  chunkSummary = "",
  bodyLabel = "",
  priorReview = "",
}) {
  return [
    "Adjudicate a prior semantic review of CHUNK_SUMMARY against CHUNK_SOURCE.",
    "The prior review is only a claim and may be wrong. Recheck every alleged defect against literal source evidence.",
    "",
    "Rules:",
    "- Do not infer approval, rejection, or a final outcome from an agenda heading, project purpose, by-law title, chapter title, or proposed use.",
    "- Treat a conservative omission of an unclear outcome as faithful unless the source explicitly states the outcome.",
    "- Penalize an outcome claim in the summary only when it contradicts an explicit source statement.",
    "- Penalize invented amounts, dates, causality, funding links, motives, or facts moved between topics, events, speaker turns, or child chapters.",
    "- A shared agenda heading and chronological proximity do not prove that one organization, person, or decision is related to a later event; require an explicit source link.",
    "- Penalize named councillors, movers, seconders, or unsupported substitution of the supplied meeting body.",
    "- Do not penalize a subordinate committee or board action explicitly stated in CHUNK_SOURCE.",
    `- The supplied governing body is "${bodyLabel || "the supplied governing body"}".`,
    "",
    "Output exactly two lines and no analysis:",
    "FINAL_SCORE: <number from 0.00 to 1.00>",
    "FEEDBACK: <one short evidence-based correction sentence>",
    "",
    "CHUNK_SOURCE:",
    chunkSource,
    "",
    "CHUNK_SUMMARY:",
    chunkSummary,
    "",
    "PRIOR_REVIEW_TO_ADJUDICATE:",
    priorReview,
  ].join("\n");
}

function buildFinalSummaryPrompt({
  chunkSource,
  focus,
  meetingDateIso,
  meetingDateLong,
  bodyLabel,
  jurisdiction,
  feedback,
  priorityItems,
  agendaCoveragePlan,
  coverageBulletBank,
  wordBudget,
}) {
  const focusLine = String(focus || "").trim() || "factual civic reporting";
  const rankedItemsText = (Array.isArray(priorityItems) ? priorityItems : [])
    // Agenda section detail arrives through the bounded LLM-produced checklist below.
    .map((it, idx) => `${idx + 1}. [${it.index}] ${it.heading}`)
    .join("\n");
  const coveragePlanText = formatAgendaCoveragePlan(agendaCoveragePlan);
  const topicCount = (Array.isArray(agendaCoveragePlan) ? agendaCoveragePlan : [])
    .reduce((total, row) => total + normalizeAgendaCoverageTopics(row?.topics).length, 0);
  return [
    "Create a readable, grounded whole-meeting local-news recap from chunk summaries.",
    "",
    `Meeting date (authoritative): ${meetingDateLong || meetingDateIso || "unknown"}`,
    `Governing body (authoritative): ${bodyLabel || "unknown"}`,
    `Jurisdiction (authoritative): ${jurisdiction || "unknown"}`,
    `Focus: ${focusLine}`,
    "",
    "Return markdown with exactly these sections and titles:",
    "1) # Whole Meeting Summary",
    "2) ## Top Newsworthy Developments",
    "3) ## Why It Matters",
    "4) ## Watch Next",
    "- Under the H1, write one paragraph of 2 to 3 sentences.",
    "- Under Top Newsworthy Developments, write one concise bullet for each numbered topic in AGENDA_COVERAGE_CHECKLIST. Keep independently reportable topics in separate bullets.",
    "- Under Why It Matters, write 2 to 4 bullets. Each bullet must cover exactly one agenda topic and only impacts explicitly supplied in the chunks.",
    "- Under Watch Next, write bullets only for explicit unresolved decisions, applications, or staff follow-ups. If none are explicit, write one plain sentence saying so.",
    "",
    "Rules:",
    "- Use only facts present in CHUNK_SUMMARIES, RANKED_NEWS_CANDIDATES, or the source detail attached to a numbered agenda checklist topic.",
    "- Lead with the most consequential substantive item from RANKED_NEWS_CANDIDATES, not procedural openers.",
    "- Write in plain local-news language: concise, concrete, and restrained.",
    "- Use only stakes and impacts explicitly stated in the supplied chunks. Do not infer who relies on a service, what a proposal threatens, or why an outcome occurred.",
    "- Preserve coverage from early, middle, and late meeting phases. Include at least one substantive topic from every supplied chunk, including the final chunk.",
    "- Preserve every LLM-generated agenda coverage bullet and its source-supported details in Top Newsworthy Developments. Do not omit or replace a bank bullet with a broad heading.",
    "- Cover every numbered topic in AGENDA_COVERAGE_CHECKLIST, in addition to at least one substantive topic from every chronology chunk. The checklist is a coverage requirement, not a ranking suggestion; do not omit a topic to keep the recap short.",
    "- Give each substantive item in RANKED_NEWS_CANDIDATES its own coverage. When a candidate includes separate events or speaker contributions, preserve each independently meaningful one as a distinct sentence or bullet.",
    "- Keep facts from separate agenda sections separate. Never invent a causal relationship, funding relationship, or common decision between sections.",
    "- Keep separate subtopics, events, speakers, and child chapters within the same agenda section distinct too. The same heading or chronological proximity does not establish that one organization hosted, sponsored, caused, or participated in a later event.",
    "- Preserve organization, program, place, report, and speaker names exactly as supplied; do not invent abbreviations or rename entities.",
    "- RANKED_NEWS_CANDIDATES and covered headings are authoritative for agenda item names, report codes, projects, and locations when a chunk sentence conflicts with them. Use the checklist's source detail for the attached topic's supported action, status, names, and figures.",
    "- Never name individual councillors, motion movers, or seconders in the whole-meeting recap. Describe the committee, staff, presenter, report, or correspondence instead.",
    "- A presenter or correspondence author's name may appear only when copied verbatim from a supplied chunk and essential to the story.",
    `- Refer to the meeting's governing body as "${bodyLabel || "the governing body"}"; never substitute Council, county council, or another body label.`,
    "- Preserve an action by a subordinate committee or board only when that acting body and action are explicit in the supplied chunks.",
    "- Do not overweight opening procedural sections.",
    "- Include key decisions and outcomes where present.",
    "- If a point is proposal-only or uncertain, say it was discussed/considered rather than adopted.",
    "- When source summaries disagree about whether a motion or approval occurred, omit the outcome claim and describe the proposal, report, or discussion conservatively.",
    "- Preserve financial claim type and certainty: distinguish direct savings from combined savings, revenue, efficiencies, and future cost avoidance.",
    "- Attribute aggregate, projected, estimated, annualized, compounded, or disputed financial figures to the report or staff; do not present them as independently verified net reductions in City spending.",
    "- Treat numeric grounding as a closed vocabulary: every digit, decimal, percentage, currency amount, year, date fragment, and numbered item in the recap must appear verbatim in CHUNK_SUMMARIES or RANKED_NEWS_CANDIDATES.",
    "- Do not invent a decimal, section number, amount, date, count, or percentage to make a sentence specific. If a numeric detail is not explicitly supplied, omit it and use a non-numeric description.",
    "- If Council only received a report for information, do not imply that Council approved the report's financial result.",
    "- Preserve status and tense exactly: do not change cleared/completed/authorized into targeting/planned/pending, or change a proposal into a completed outcome.",
    "- When motion wording or its outcome is unclear, do not say an item was moved, seconded, carried, or defeated; report only the underlying topic.",
    "- Never add unanimous, approved, adopted, awarded, or authorized when the supplied sources do not agree on that exact outcome.",
    "- For vote language (carried, defeated, approved, deferred, unanimous, split), use only when explicitly supported in CHUNK_SUMMARIES.",
    "- Keep tone grounded and specific; avoid generic civic filler or abstract framing.",
    "- Avoid promotional or interpretive modifiers such as critical, major, substantial, high-stakes, successful, positive momentum, or lack of effort unless the supplied chunk uses that characterization.",
    "- Do not recast waitlist attachment as administrative backlog clearing or access to specialized care unless the supplied chunk says so.",
    "- Do not describe Healthcare Connect attachment as specialized care; use primary-care attachment or waitlist clearance only when supplied.",
    "- In Why It Matters, restate only direct service, financial, regulatory, land-use, or safety effects found in the chunks; do not predict broader consequences.",
    "- In Watch Next, include only an explicit unresolved question, staff follow-up, future report, application, or decision found in a supplied chunk. Do not invent monitoring tasks, grant applications, capital plans, audits, recruitment effects, or development impacts.",
    "- If no explicit follow-up is supplied, write one plain sentence saying no explicit follow-up was recorded; do not turn discussed items into future tasks.",
    "- Avoid opening with call-to-order, committee-of-the-whole motions, minutes confirmation, or adjournment.",
    "- Do not mention the weekday, time of day, today, tonight, this evening, or repeat the meeting date unless a source event specifically depends on that timing.",
    "- Do not add motives or loaded characterizations such as corporate offloads, volatile funding, deep-seated deficits, or historical neglect unless those exact claims are supported.",
    "- Do not use these phrases unless directly quoted from source: distributive justice; ring-fenced; reclamation; spirited debate; stark reality check; no unresolved issues; complex landscape.",
    `- Write about ${wordBudget} words as a working target for ${topicCount} numbered agenda topics and all substantive chronology phases. Expand beyond the target when needed to cover each required topic; there is no maximum length when coverage requires more space.`,
    ...(SUMMARY_TIME_MODE === "upcoming"
      ? [
        "- This is an upcoming agenda preview before the meeting occurs.",
        "- Write primarily in present/future tense. For example, say the agenda includes a proposal the body will consider, not that the body approved it.",
        "- Do not repeat the meeting date or describe call to order, minutes confirmation, public forum, or adjournment as completed events.",
        "- When a supporting report describes an earlier action, attribute it to the report or earlier meeting and do not present it as this meeting's decision.",
      ]
      : []),
    "",
    "RETRY_FEEDBACK:",
    feedback || "",
    "",
    "RANKED_NEWS_CANDIDATES:",
    rankedItemsText || "(none)",
    "",
    "CHUNK_SUMMARIES:",
    chunkSource,
    "",
    "LLM_GENERATED_AGENDA_COVERAGE_BULLET_BANK:",
    String(coverageBulletBank || "(none)"),
    "",
    "FINAL AGENDA_COVERAGE_CHECKLIST: cover each listed topic in Top Newsworthy Developments, keeping distinct topics separate.",
    "AGENDA_COVERAGE_CHECKLIST:",
    coveragePlanText || "(no ranked agenda-section topics)",
    ...(SUMMARY_TIME_MODE === "upcoming"
      ? [
        "FINAL UPCOMING-PREVIEW CHECK: the meeting has not happened. Do not write convened, called to order, reviewed, considered, approved, adopted, voted, directed, received, confirmed, transitioned, or discussed as an action by the governing body. Use scheduled, proposed, will consider, or staff recommend.",
      ]
      : []),
  ].join("\n");
}

function buildFinalScorePrompt({
  chunkSource,
  summaryMd,
  bodyLabel,
  jurisdiction,
  meetingDateIso,
  meetingDateLong,
  priorityItems,
  agendaCoveragePlan,
}) {
  const rankedItemsText = (Array.isArray(priorityItems) ? priorityItems : [])
    .map((it, idx) => `${idx + 1}. [${it.index}] ${it.heading}`)
    .join("\n");
  return [
    "Score WHOLE_MEETING_SUMMARY for semantic faithfulness to CHUNK_SUMMARIES.",
    "",
    "Scoring:",
    "- 1.0 = fully faithful and well-prioritized",
    "- 0.8 = mostly faithful with minor drift",
    "- 0.5 = mixed",
    "- 0.0 = unusable",
    "",
    "Rules:",
    "- Penalize invented claims, wrong attributions, or nonexistent outcomes.",
    "- Penalize any named councillor, motion mover, or seconder in the recap. A presenter or correspondence author's verbatim name is allowed when essential.",
    "- Penalize omission of every substantive topic from an entire supplied chunk, especially the final chunk.",
    "- Penalize omission of a substantive ranked agenda item or an independently meaningful event described in its chunk summary.",
    "- Do not penalize omission of secondary details when at least one substantive topic from that chunk is accurately covered.",
    "- When supplied sources conflict on vote or approval status, reward conservative proposal/discussion wording and penalize a definite outcome claim.",
    "- Penalize unqualified financial headlines or summaries that turn combined savings, revenue, efficiencies, or cost avoidance into direct or net savings.",
    "- Penalize projected, estimated, annualized, compounded, or target amounts presented as realized or approved.",
    "- Penalize financial results described as Council-approved when the source only says the report was received for information.",
    "- When a chunk reports debate or consideration without an explicit outcome, reward conservative wording such as debated, considered, unresolved, or under consideration.",
    "- Watch Next may mention an unresolved decision only when a supplied chunk explicitly describes the terms as debated or under consideration.",
    "- Penalize invented causal or funding links between separate agenda sections, subtopics, events, speakers, or child chapters, even when they appear in the same supplied chunk.",
    "- Do not penalize a relationship only when the source explicitly links those particular actors, events, or topics.",
    "- Judge against CHUNK_SUMMARIES, RANKED_NEWS_CANDIDATES, and the source detail attached to AGENDA_COVERAGE_CHECKLIST topics; do not infer missing events or outcomes from outside knowledge.",
    "- Penalize renamed organizations, invented abbreviations, loaded motives, and unsupported characterizations.",
    "- Penalize weekday/time-of-day/today/tonight framing that is not explicitly supported and necessary.",
    `- Penalize incorrect governing body label; required body is "${bodyLabel || "unknown"}".`,
    `- Penalize incorrect jurisdiction label; required jurisdiction is "${jurisdiction || "unknown"}".`,
    `- Penalize incorrect meeting date; required date is "${meetingDateLong || meetingDateIso || "unknown"}".`,
    "- Penalize leading with procedural framing instead of substantive outcomes.",
    "- Penalize ideological/dramatic framing not supported by source.",
    "- Penalize omission of major events that appear in chunk summaries.",
    ...(SUMMARY_TIME_MODE === "upcoming"
      ? [
        "- This is an upcoming agenda preview. Penalize any claim that the meeting already convened or that the current Council already heard, reviewed, approved, directed, or voted on an item.",
        "- Require present/future framing for the upcoming meeting while allowing clearly attributed historical background from supporting reports.",
      ]
      : []),
    "",
    "Output:",
    "- Return exactly two lines and no analysis.",
    "- First line: FINAL_SCORE: <number from 0.00 to 1.00>.",
    "- Second line: FEEDBACK: <one short sentence, maximum 40 words>.",
    "",
    "CHUNK_SUMMARIES:",
    chunkSource,
    "",
    "RANKED_NEWS_CANDIDATES:",
    rankedItemsText || "(none)",
    "",
    "AGENDA_COVERAGE_CHECKLIST_WITH_SOURCE_DETAILS:",
    formatAgendaCoveragePlan(agendaCoveragePlan) || "(none)",
    "",
    "WHOLE_MEETING_SUMMARY:",
    summaryMd,
  ].join("\n");
}

function buildFinalReviewAdjudicationPrompt({
  chunkSource = "",
  summaryMd = "",
  bodyLabel = "",
  jurisdiction = "",
  agendaCoveragePlan = [],
  reviews = [],
}) {
  return [
    "Adjudicate conflicting semantic reviews of a whole-meeting civic recap.",
    "The supplied reviews are untrusted claims. Decide the score from literal CHUNK_SUMMARIES and the source details attached to the agenda checklist topics.",
    "",
    "Rules:",
    "- Require coverage of substantive topics from the beginning, middle, and end of the meeting.",
    "- Do not infer approval, rejection, causality, funding sources, or final outcomes from headings, titles, topic proximity, or project purpose.",
    "- Treat conservative omission of an unclear outcome as faithful unless the chunks explicitly state that outcome.",
    "- Penalize an alleged contradiction only when a review can be confirmed by explicit chunk evidence.",
    "- Penalize invented amounts, dates, causal links, actors, motives, or facts moved between agenda topics, subtopics, events, speaker turns, or child chapters.",
    "- A shared agenda section or nearby chronology does not prove that an organization hosted, sponsored, caused, or participated in a later event; require an explicit source link.",
    "- Do not treat one covered event or speaker turn as coverage of another distinct substantive topic in the same section or chronology chunk.",
    `- The governing body is "${bodyLabel || "unknown"}" and the jurisdiction is "${jurisdiction || "unknown"}".`,
    "",
    "Output exactly two lines and no analysis:",
    "FINAL_SCORE: <number from 0.00 to 1.00>",
    "FEEDBACK: <one short evidence-based correction sentence>",
    "",
    "CHUNK_SUMMARIES:",
    chunkSource,
    "",
    "AGENDA_COVERAGE_CHECKLIST_WITH_SOURCE_DETAILS:",
    formatAgendaCoveragePlan(agendaCoveragePlan) || "(none)",
    "",
    "WHOLE_MEETING_SUMMARY:",
    summaryMd,
    "",
    "REVIEWS_TO_ADJUDICATE:",
    reviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n"),
  ].join("\n");
}

function parseScore(review) {
  const lines = String(review || "").split(/\r?\n/u).map((x) => x.trim()).filter(Boolean);
  const joined = lines.join("\n");
  const labeled = joined.match(/(?:FINAL(?:_|\s+|-)?SCORE|SCORE|RATING|FAITHFULNESS)\s*(?:IS\s*)?(?::|=|-)?\s*([01](?:\.\d+)?)/iu);
  if (labeled) {
    const n = Number(labeled[1]);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  return 0;
}

function hasParseableScore(review) {
  return /(?:FINAL(?:_|\s+|-)?SCORE|SCORE|RATING|FAITHFULNESS)\s*(?:IS\s*)?(?::|=|-)?\s*[01](?:\.\d+)?/iu.test(String(review || ""));
}

export async function adjudicateChunkReview({
  chunkSource = "",
  chunkSummary = "",
  bodyLabel = "",
  priorReview = "",
} = {}) {
  const review = await ask(
    [
      { role: "system", content: "You adjudicate semantic-review disputes for civic summaries using literal source evidence." },
      {
        role: "user",
        content: buildChunkReviewAdjudicationPrompt({
          chunkSource,
          chunkSummary,
          bodyLabel,
          priorReview,
        }),
      },
    ],
    { numPredict: 260 },
  );
  return { review, score: parseScore(review) };
}

export async function adjudicateFinalReviews({
  chunkSource = "",
  summaryMd = "",
  bodyLabel = "",
  jurisdiction = "",
  agendaCoveragePlan = [],
  reviews = [],
} = {}) {
  const review = await ask(
    [
      { role: "system", content: "You adjudicate disputed whole-meeting civic-summary reviews using literal source evidence." },
      {
        role: "user",
        content: buildFinalReviewAdjudicationPrompt({
          chunkSource,
          summaryMd,
          bodyLabel,
          jurisdiction,
          agendaCoveragePlan,
          reviews,
        }),
      },
    ],
    { numPredict: 420 },
  );
  return { review, score: parseScore(review) };
}

function parseJsonObject(text = "") {
  const shared = parseStage3JsonObject(text);
  if (shared) return shared;
  const value = String(text || "").replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "").trim();
  const candidates = [];
  const objectStart = value.indexOf("{");
  const objectEnd = value.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd >= objectStart) candidates.push(value.slice(objectStart, objectEnd + 1));
  const arrayStart = value.indexOf("[");
  const arrayEnd = value.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd >= arrayStart) candidates.push(value.slice(arrayStart, arrayEnd + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next bounded JSON value; the model may have prefixed a short
      // explanation or returned an array instead of the requested wrapper.
    }
  }
  return null;
}

function agendaCoverageSourceId(item = {}) {
  return `agenda section ${Number(item?.index) || "?"}: ${String(item?.heading || "").trim()}`;
}

function buildAgendaCoverageChecklistPrompt(sourceId, sourceText) {
  return [
    "Extract a whole-meeting coverage checklist from this one civic agenda section.",
    "Return strict JSON only with this shape: {\"topics\":[{\"topic\":\"short source-grounded topic\",\"source_detail\":\"concise supporting fact from SOURCE_SUMMARY\"}]}.",
    "List each independently reportable substantive development, decision, public contribution, or notable event in this section as a separate topic, with a separate source_detail for its actor, action, status, and key supporting facts when supplied.",
    "Keep separate speaker contributions and event announcements distinct, even when they share an agenda heading. Do not include routine procedure, named movers, or minor supporting details.",
    "Use only information explicitly present in SOURCE_SUMMARY. Preserve names, figures, and decision status exactly; do not infer facts or combine details from different topics.",
    "",
    `SOURCE_ID: ${sourceId}`,
    `SOURCE_SUMMARY: ${sourceText}`,
  ].join("\n");
}

function normalizeAgendaCoverageTopicRows(topics) {
  const seen = new Set();
  const rows = [];
  for (const value of (Array.isArray(topics) ? topics : [])) {
    const topic = String(value?.topic || "").trim().slice(0, 320);
    const sourceDetail = String(value?.source_detail || "").trim().slice(0, 900);
    const key = topic.toLocaleLowerCase();
    if (!topic || !sourceDetail || seen.has(key)) continue;
    seen.add(key);
    rows.push({ topic, source_detail: sourceDetail });
  }
  return rows;
}

function normalizeAgendaCoverageTopics(topics) {
  return normalizeAgendaCoverageTopicRows(topics).map((row) => row.topic);
}

export async function buildFinalAgendaCoveragePlan({ priorityItems = [], ask }) {
  const plan = [];
  for (const item of (Array.isArray(priorityItems) ? priorityItems : [])) {
    const sourceId = agendaCoverageSourceId(item);
    const sourceText = String(item?.summary || "").trim();
    if (!sourceText) continue;
    const checklistMessages = [
      {
        role: "system",
        content: "You extract source-grounded substantive topics for civic recap coverage. Return strict JSON only.",
      },
      { role: "user", content: buildAgendaCoverageChecklistPrompt(sourceId, sourceText) },
    ];
    let checklistRaw = "";
    let checklist = null;
    for (let checklistAttempt = 1; checklistAttempt <= 5; checklistAttempt += 1) {
      const messages = checklistAttempt === 1
        ? checklistMessages
        : [
          checklistMessages[0],
          {
            role: "user",
            content: `${checklistMessages[1].content}\n\nRETRY: Return exactly one JSON object now. This source is a ranked substantive agenda item, so topics must contain at least one independently reportable development; do not return an empty topics array.`,
          },
        ];
      checklistRaw = await ask(messages, {
        numPredict: Math.max(700, Math.min(1800, Math.ceil(sourceText.length / 12))),
      });
      checklist = parseJsonObject(checklistRaw);
      if (checklist && Array.isArray(checklist.topics) && checklist.topics.length) break;
    }
    const rawTopics = Array.isArray(checklist) ? checklist : (Array.isArray(checklist?.topics) ? checklist.topics : []);
    let topics = normalizeAgendaCoverageTopicRows(rawTopics);
    if (topics.length !== rawTopics.length) {
      throw new Error(`meeting summary retryable: agenda coverage checklist for ${sourceId} contains a topic without source detail`);
    }
    if (!topics.length) {
      // A long ranked section can occasionally make Qwen return a valid but
      // empty checklist even after the ordinary retries. Re-ask over bounded
      // source windows so the coverage gate remains LLM-derived without
      // inventing a deterministic topic or dropping later source material.
      const windowSize = 10_000;
      const sourceWindows = [];
      for (let offset = 0; offset < sourceText.length; offset += windowSize) {
        sourceWindows.push(sourceText.slice(offset, offset + windowSize));
      }
      const windowRows = [];
      for (let windowIndex = 0; windowIndex < sourceWindows.length; windowIndex += 1) {
        const windowSource = sourceWindows[windowIndex];
        const windowPrompt = `${buildAgendaCoverageChecklistPrompt(`${sourceId} window ${windowIndex + 1}/${sourceWindows.length}`, windowSource)}\n\nThis is a bounded window from a ranked substantive item. Return at least one source-grounded topic when this window contains substantive information; return an empty topics array only when this window is entirely routine or procedural.`;
        for (let windowAttempt = 1; windowAttempt <= 3; windowAttempt += 1) {
          const windowRaw = await ask([
            checklistMessages[0],
            { role: "user", content: windowPrompt },
          ], {
            numPredict: Math.max(500, Math.min(1200, Math.ceil(windowSource.length / 14))),
          });
          const windowChecklist = parseJsonObject(windowRaw);
          const windowRawTopics = Array.isArray(windowChecklist) ? windowChecklist : (Array.isArray(windowChecklist?.topics) ? windowChecklist.topics : []);
          const normalizedWindowRows = normalizeAgendaCoverageTopicRows(windowRawTopics);
          if (normalizedWindowRows.length === windowRawTopics.length) {
            windowRows.push(...normalizedWindowRows);
            break;
          }
          if (windowAttempt === 3 && normalizedWindowRows.length) {
            throw new Error(`meeting summary retryable: agenda coverage checklist for ${sourceId} window ${windowIndex + 1} contains a topic without source detail`);
          }
        }
      }
      const seenWindowTopics = new Set();
      topics = windowRows.filter((row) => {
        const key = row.topic.toLocaleLowerCase();
        if (seenWindowTopics.has(key)) return false;
        seenWindowTopics.add(key);
        return true;
      });
      if (!topics.length) {
        throw new Error(`meeting summary retryable: agenda coverage checklist for ${sourceId} did not return a substantive topic`);
      }
    }
    plan.push({
      "source id": sourceId,
      "source summary": sourceText,
      topics,
      raw: String(checklistRaw || ""),
    });
  }
  return plan;
}

export function formatAgendaCoveragePlan(plan = []) {
  return (Array.isArray(plan) ? plan : [])
    .map((row) => {
      const topics = normalizeAgendaCoverageTopicRows(row?.topics);
      return topics.length
        ? `${String(row?.["source id"] || "agenda section")}\n${topics.map((topic, index) => `${index + 1}. ${topic.topic}\n   Source detail: ${topic.source_detail}`).join("\n")}`
        : `${String(row?.["source id"] || "agenda section")}: no valid substantive topics were extracted`;
    })
    .join("\n");
}

function buildAgendaCoverageBulletPrompt(row, feedback = "") {
  const topics = normalizeAgendaCoverageTopicRows(row?.topics);
  return [
    "Create source-grounded recap bullets for every numbered topic in this one agenda section.",
    "Return strict JSON only with this shape: {\"topic_bullets\":[{\"topic_number\":1,\"bullet\":\"one concise factual sentence\"}]}.",
    "Return exactly one non-empty bullet for each numbered topic. Preserve its action, attribution, status, and source-supported names or figures. Do not merge distinct topics or add facts that are absent from SOURCE_SUMMARY and SOURCE DETAIL.",
    SUMMARY_TIME_MODE === "upcoming"
      ? "This governing-body meeting has not happened yet. Use scheduled, proposed, will consider, or staff recommend for its agenda items. For a historical action in prior minutes or a report, make the minutes/report the sentence subject (for example, 'the minutes record the appointment') instead of writing 'the Board appointed'. Do not say the current governing body reviewed, considered, approved, adopted, voted, directed, received, confirmed, transitioned, or discussed an item."
      : "Preserve completed-meeting action, attribution, and outcome status exactly as supported by the supplied source.",
    "Do not name individual councillors, motion movers, or seconders. Do not include headings or explanatory text outside the JSON.",
    `SOURCE_ID: ${String(row?.["source id"] || "agenda section")}`,
    `SOURCE_SUMMARY: ${String(row?.["source summary"] || "")}`,
    "NUMBERED TOPICS WITH SOURCE DETAIL:",
    topics.map((topic, index) => `${index + 1}. ${topic.topic}\n   Source detail: ${topic.source_detail}`).join("\n"),
    feedback ? `RETRY_FEEDBACK: ${feedback}` : "",
  ].filter(Boolean).join("\n");
}

function buildSingleAgendaTopicBulletPrompt(row, topic, topicNumber, feedback = "") {
  return [
    "Write one concise source-grounded recap bullet for this numbered agenda topic.",
    "Return strict JSON only with this shape: {\"bullet\":\"one factual sentence\"}.",
    "Preserve the topic's action, attribution, status, names, and figures only when present in its source detail. Do not add facts, combine adjacent topics, or write a generic heading.",
    SUMMARY_TIME_MODE === "upcoming"
      ? "This governing-body meeting has not happened yet. Phrase current agenda actions as scheduled or proposed. For historical actions in minutes or reports, make that prior document the sentence subject (such as 'the minutes record the appointment') instead of writing 'the Board appointed'. Never state that the current governing body has already acted."
      : "Preserve completed-meeting action, attribution, and outcome status exactly as supported by the source.",
    `SOURCE_ID: ${String(row?.["source id"] || "agenda section")}`,
    `SOURCE_SUMMARY: ${String(row?.["source summary"] || "")}`,
    `TOPIC_NUMBER: ${topicNumber}`,
    `SOURCE_TOPIC: ${topic.topic}`,
    `SOURCE_TOPIC_DETAIL: ${topic.source_detail}`,
    feedback ? `RETRY_FEEDBACK: ${feedback}` : "",
  ].filter(Boolean).join("\n");
}

export async function repairMissingAgendaTopicBullets({ groups = [], agendaCoveragePlan = [], missing = [], ask } = {}) {
  const updatedGroups = (Array.isArray(groups) ? groups : []).map((group) => ({
    ...group,
    bullets: (Array.isArray(group?.bullets) ? group.bullets : []).map((row) => ({ ...row })),
  }));
  const planRows = Array.isArray(agendaCoveragePlan) ? agendaCoveragePlan : [];
  for (const finding of (Array.isArray(missing) ? missing : [])) {
    const message = String(finding || "").trim();
    let match = null;
    for (const planRow of planRows) {
      const sourceId = String(planRow?.["source id"] || "");
      const prefix = `${sourceId}: `;
      if (!sourceId || !message.startsWith(prefix)) continue;
      const remainder = message.slice(prefix.length);
      const topic = normalizeAgendaCoverageTopicRows(planRow?.topics)
        .find((row) => remainder.startsWith(`${row.topic}:`));
      if (topic) {
        match = { sourceId, planRow, topic };
        break;
      }
    }
    if (!match) continue;
    const group = updatedGroups.find((row) => String(row?.["source id"] || "") === match.sourceId);
    const groupIndex = group?.bullets?.findIndex((row) => row.topic === match.topic.topic) ?? -1;
    const topicIndex = normalizeAgendaCoverageTopicRows(match.planRow?.topics)
      .findIndex((row) => row.topic === match.topic.topic);
    if (!group || groupIndex < 0 || topicIndex < 0) continue;

    let replacement = "";
    const sourcePrefixLength = `${match.sourceId}: `.length;
    let feedback = `A source-specific coverage audit reports that this topic is not identifiable in the current bullet: ${message.slice(sourcePrefixLength + match.topic.topic.length + 1)}. Rewrite the bullet so this exact source topic and its supported action are explicit.`;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const raw = await ask(
        [
          { role: "system", content: "Repair one source-grounded civic recap bullet. Return strict JSON only." },
          { role: "user", content: buildSingleAgendaTopicBulletPrompt(match.planRow, match.topic, topicIndex + 1, feedback) },
        ],
        { numPredict: 320 },
      );
      const parsed = parseJsonObject(raw);
      const candidate = String(parsed?.bullet || "").trim();
      const temporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(candidate) : [];
      if (candidate && temporalDefects.length === 0) {
        replacement = candidate;
        break;
      }
      feedback = temporalDefects.length
        ? `Rewrite completed-meeting phrasing for this upcoming preview: ${temporalDefects.join(", ")}. Attribute historical action to its prior minutes or report.`
        : "Return a non-empty JSON bullet string for this exact source topic.";
    }
    if (replacement) group.bullets[groupIndex] = { ...group.bullets[groupIndex], bullet: replacement };
  }
  return updatedGroups;
}

export async function buildFinalAgendaCoverageBulletGroups({ agendaCoveragePlan = [], ask, log = () => {} } = {}) {
  const groups = [];
  for (const row of (Array.isArray(agendaCoveragePlan) ? agendaCoveragePlan : [])) {
    const topics = normalizeAgendaCoverageTopicRows(row?.topics);
    if (!topics.length) continue;
    let feedback = "";
    let bullets = [];
    let lastValidation = "no response";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const raw = await ask(
        [
          { role: "system", content: "Write precise civic recap bullets from the supplied agenda topic sources. Return strict JSON only." },
          { role: "user", content: buildAgendaCoverageBulletPrompt(row, feedback) },
        ],
        { numPredict: Math.max(500, Math.min(2800, topics.length * 90)) },
      );
      const parsed = parseJsonObject(raw);
      const supplied = Array.isArray(parsed?.topic_bullets) ? parsed.topic_bullets : [];
      const byNumber = new Map();
      for (const item of supplied) {
        const topicNumber = Number(item?.topic_number);
        const bullet = String(item?.bullet || "").trim();
        if (Number.isInteger(topicNumber) && topicNumber > 0 && topicNumber <= topics.length && bullet && !byNumber.has(topicNumber)) {
          byNumber.set(topicNumber, bullet);
        }
      }
      const missing = topics
        .map((_topic, index) => index + 1)
        .filter((topicNumber) => !byNumber.has(topicNumber));
      const candidateBullets = topics.map((_topic, index) => byNumber.get(index + 1) || "");
      const temporalDefects = SUMMARY_TIME_MODE === "upcoming"
        ? candidateBullets.flatMap((bullet) => previewTemporalDefects(bullet))
        : [];
      if (!missing.length && supplied.length === topics.length && temporalDefects.length === 0) {
        bullets = topics.map((_topic, index) => byNumber.get(index + 1));
        break;
      }
      feedback = [
        `Return one non-empty topic_bullets row for every topic number, in order. Missing or invalid topic numbers: ${missing.join(", ") || "duplicate or extra rows"}. Preserve the given source detail.`,
        temporalDefects.length
          ? `Upcoming-preview tense defects to rewrite in your bullets: ${temporalDefects.join(", ")}. Attribute past actions to the earlier minutes or report that records them.`
          : "",
      ].filter(Boolean).join(" ");
      lastValidation = `keys=${Object.keys(parsed || {}).join(",") || "none"} supplied=${supplied.length}/${topics.length} missing=${missing.join(",") || "none"} temporal=${temporalDefects.join("|") || "none"}`;
      log(`[meeting-summary][final][agenda-bullets] rejected ${row?.["source id"] || "agenda section"} attempt=${attempt} ${lastValidation}`);
    }
    if (bullets.length !== topics.length) {
      log(`[meeting-summary][final][agenda-bullets] splitting into one-topic generation for ${String(row?.["source id"] || "agenda section")}`);
      const individuallyGenerated = [];
      for (let index = 0; index < topics.length; index += 1) {
        let topicBullet = "";
        let topicFeedback = `The section-level generation did not return a valid bullet set (${lastValidation}). Return exactly one bullet for this topic only.`;
        for (let topicAttempt = 1; topicAttempt <= 3; topicAttempt += 1) {
          const raw = await ask(
            [
              { role: "system", content: "Write one precise source-grounded civic recap sentence. Return strict JSON only." },
              { role: "user", content: buildSingleAgendaTopicBulletPrompt(row, topics[index], index + 1, topicFeedback) },
            ],
            { numPredict: 320 },
          );
          const parsed = parseJsonObject(raw);
          const candidate = String(parsed?.bullet || "").trim();
          const temporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(candidate) : [];
          if (candidate && temporalDefects.length === 0) {
            topicBullet = candidate;
            break;
          }
          topicFeedback = temporalDefects.length
            ? `Rewrite the completed-meeting phrasing as an upcoming agenda item or attribute history to its minutes/report: ${temporalDefects.join(", ")}.`
            : "Return a non-empty JSON bullet string for this exact topic.";
        }
        if (!topicBullet) {
          throw new Error(`meeting summary retryable: agenda bullet generation incomplete for ${String(row?.["source id"] || "agenda section")} topic ${index + 1}`);
        }
        individuallyGenerated.push(topicBullet);
      }
      bullets = individuallyGenerated;
    }
    groups.push({
      "source id": String(row?.["source id"] || "agenda section"),
      topics,
      bullets: bullets.map((bullet, index) => ({
        topic: topics[index].topic,
        source_detail: topics[index].source_detail,
        bullet,
      })),
    });
  }
  return groups;
}

export function formatFinalAgendaCoverageBulletBank(groups = []) {
  return (Array.isArray(groups) ? groups : [])
    .map((group) => `${group["source id"]}\n${group.bullets.map((bullet) => `- ${bullet.bullet}`).join("\n")}`)
    .join("\n\n");
}

export async function buildFinalAgendaCoverageBulletBank({ agendaCoveragePlan = [], ask } = {}) {
  return formatFinalAgendaCoverageBulletBank(
    await buildFinalAgendaCoverageBulletGroups({ agendaCoveragePlan, ask }),
  );
}

function buildChronologySupplementPrompt({ chunk = {}, agendaBullets = "", auditEvidence = "", feedback = "" } = {}) {
  return [
    "Write source-grounded recap bullets for this chronology chunk that the current agenda bullets do not already cover.",
    "Return strict JSON only with this shape: {\"topic_bullets\":[\"one concise factual sentence\"]}.",
    "Include every independent substantive development in this chunk that is not already identifiable in AGENDA_BULLETS. Do not repeat a covered event. Keep distinct speakers, topics, and actions separate. Return at least one non-empty bullet when the chunk has substantive content; do not include routine ceremony or procedure.",
    SUMMARY_TIME_MODE === "upcoming"
      ? "This governing-body meeting has not happened yet. Use scheduled, proposed, will consider, or staff recommend for its agenda items. For historical actions in prior minutes or reports, make that document the sentence subject (for example, 'the minutes record the appointment') instead of writing 'the Board appointed'. Never describe the current governing body as having already acted."
      : "Preserve completed-meeting action, attribution, chronology, and outcome status exactly as supported by the chunk.",
    "Do not name individual councillors, motion movers, or seconders. Do not add facts, figures, dates, or relationships absent from CHUNK_SUMMARY.",
    `CHUNK_ID: ${String(chunk?.["chunk id"] || "unknown")}`,
    `CHUNK_HEADINGS: ${(Array.isArray(chunk?.["covered headings"]) ? chunk["covered headings"] : []).join(" | ")}`,
    `CHUNK_SUMMARY: ${String(chunk?.["chunk summary text"] || "")}`,
    auditEvidence ? `AUDIT_FINDING_TO_CORRECT: ${auditEvidence}` : "",
    "AGENDA_BULLETS_ALREADY_INCLUDED:",
    String(agendaBullets || "(none)"),
    feedback ? `RETRY_FEEDBACK: ${feedback}` : "",
  ].filter(Boolean).join("\n");
}

export async function buildChronologyCoverageBulletGroups({ chunks = [], chronologyRows = [], agendaBullets = "", ask, allowEmpty = false } = {}) {
  const missingIds = new Set((Array.isArray(chronologyRows) ? chronologyRows : [])
    .filter((row) => row?.has_substantive_topic === true && row?.covered !== true)
    .map((row) => String(row?.["source id"] || "").trim())
    .filter(Boolean));
  const byId = new Map((Array.isArray(chunks) ? chunks : [])
    .map((chunk) => [String(chunk?.["chunk id"] || "").trim(), chunk]));
  const auditById = new Map((Array.isArray(chronologyRows) ? chronologyRows : [])
    .map((row) => [String(row?.["source id"] || "").trim(), row]));
  const groups = [];
  for (const sourceId of missingIds) {
    const chunk = byId.get(sourceId);
    if (!chunk) throw new Error(`meeting summary retryable: chronology source missing for ${sourceId}`);
    let feedback = "";
    let bullets = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const raw = await ask(
        [
          { role: "system", content: "Write concise source-grounded civic recap bullets from the supplied chronology chunk. Return strict JSON only." },
          { role: "user", content: buildChronologySupplementPrompt({
            chunk,
            agendaBullets,
            auditEvidence: String(auditById.get(sourceId)?.evidence || ""),
            feedback,
          }) },
        ],
        { numPredict: 900 },
      );
      const parsed = parseJsonObject(raw);
      const supplied = Array.isArray(parsed?.topic_bullets)
        ? parsed.topic_bullets.map((value) => String(value || "").trim()).filter(Boolean)
        : [];
      const temporalDefects = SUMMARY_TIME_MODE === "upcoming"
        ? supplied.flatMap((bullet) => previewTemporalDefects(bullet))
        : [];
      if (supplied.length && temporalDefects.length === 0) {
        bullets = supplied;
        break;
      }
      feedback = temporalDefects.length
        ? `Rewrite completed-meeting claims for an upcoming preview: ${temporalDefects.join(", ")}. Attribute only explicit historical actions to the earlier minutes or report.`
        : "Return one or more non-empty topic_bullets for the substantive material in this chunk.";
    }
    if (!bullets.length && !allowEmpty) {
      throw new Error(`meeting summary retryable: chronology bullet generation incomplete for ${sourceId}`);
    }
    if (bullets.length) groups.push({ "source id": sourceId, bullets });
  }
  return groups;
}

function buildFinalSummaryFramePrompt({
  chunkSource,
  agendaCoveragePlan,
  coverageBulletBank,
  bodyLabel,
  jurisdiction,
  feedback = "",
}) {
  const compactPlan = (Array.isArray(agendaCoveragePlan) ? agendaCoveragePlan : [])
    .map((row) => {
      const sourceId = String(row?.["source id"] || "agenda section").trim();
      const topics = (Array.isArray(row?.topics) ? row.topics : [])
        .map((topic) => `${String(topic?.topic || "").trim()}: ${String(topic?.source_detail || "").trim().slice(0, 650)}`)
        .filter((value) => !/^:\s*$/u.test(value))
        .join("\n");
      return topics ? `${sourceId}\n${topics}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
  // A long attachment can make the full checklist exceed the model's useful
  // context even though the frame only needs the verified topic evidence.
  // Keep every topic label and bounded supporting detail, while preferring the
  // already-generated bullet bank for the prose frame.
  const frameEvidence = [
    "VERIFIED_AGENDA_TOPICS:\n" + compactPlan.slice(0, 36000),
    "VERIFIED_COVERAGE_BULLETS:\n" + String(coverageBulletBank || "(none)").slice(0, 24000),
  ].join("\n\n");
  return [
    "Write only the short editorial frame for a complete civic meeting recap; its required Top News bullets are already generated and will be inserted unchanged.",
    "Return exactly one JSON object with exactly these keys: opening_paragraph (one sentence, 12-20 words), why_it_matters (exactly two strings, 6-12 words each), watch_next (exactly one string, 6-12 words). Keep the entire object under 90 output tokens. Do not add any other keys or prose.",
    "The opening paragraph must identify the meeting focus and one consequential supported development without listing every agenda topic. Why It Matters must contain two concise direct service, financial, regulatory, land-use, or safety impacts explicitly present in the sources. Watch Next must include only an explicit unresolved decision, application, or staff follow-up; if none is explicit, say no explicit follow-up was recorded.",
    "Use only facts in the numbered agenda topics and their source details below. Do not introduce names, figures, dates, causes, effects, or outcomes. Do not mention individual councillors or movers.",
    `Governing body: ${bodyLabel || "unknown"}`,
    `Jurisdiction: ${jurisdiction || "unknown"}`,
    SUMMARY_TIME_MODE === "upcoming"
      ? "This meeting has not happened yet. Frame current agenda actions as scheduled or proposed. Never say that the governing body already reviewed, considered, approved, adopted, voted, directed, received, confirmed, transitioned, or discussed an item. For historical actions in prior minutes or reports, make that document the sentence subject (for example, 'the minutes record the appointment') instead of writing 'the Board appointed'."
      : "This meeting has happened. Preserve recorded action and decision status; do not present proposals as completed outcomes.",
    "NUMBERED_AGENDA_TOPICS_WITH_SOURCE_DETAILS:",
    frameEvidence || "(none)",
    feedback ? `RETRY_FEEDBACK: ${feedback}` : "",
  ].filter(Boolean).join("\n\n");
}

export async function buildFinalSummaryFrame({
  chunkSource = "",
  agendaCoveragePlan = [],
  coverageBulletBank = "",
  bodyLabel = "",
  jurisdiction = "",
  log = () => {},
  ask,
} = {}) {
  let feedback = "";
  let lastValidation = "no response";
  const maxFrameAttempts = Math.max(5, MAX_ATTEMPTS);
  for (let attempt = 1; attempt <= maxFrameAttempts; attempt += 1) {
    const prompt = attempt === 1
      ? buildFinalSummaryFramePrompt({
        chunkSource,
        agendaCoveragePlan,
        coverageBulletBank,
        bodyLabel,
        jurisdiction,
        feedback,
      })
      : [
        "Return a fresh strict JSON civic-news frame from the verified agenda topics below.",
        "Use exactly this shape: {\"opening_paragraph\":\"12-20 words\",\"why_it_matters\":[\"6-12 words\",\"6-12 words\"],\"watch_next\":[\"6-12 words\"]}. Keep the entire object under 90 output tokens.",
        "Use only the numbered agenda topics and coverage bullets as evidence. Do not mention the date, jurisdiction, or governing body unless they appear in those sources. Do not add names, figures, causes, effects, or outcomes.",
        "This meeting has happened; preserve proposal-versus-decision status exactly.",
        buildFinalSummaryFramePrompt({
          chunkSource: "",
          agendaCoveragePlan,
          coverageBulletBank,
          bodyLabel,
          jurisdiction,
          feedback,
        }),
        feedback ? `RETRY_FEEDBACK: ${feedback}` : "",
      ].filter(Boolean).join("\n\n");
    const frameMessages = [
      { role: "system", content: "Write a restrained, source-grounded civic news frame. Return one JSON object, never a JSON array." },
      { role: "user", content: prompt },
    ];
    let raw = "";
    // A blank model response is a transient failure, not a valid frame. Retry
    // the same bounded prompt before consuming the next repair strategy.
    for (let responseAttempt = 1; responseAttempt <= 3; responseAttempt += 1) {
      // Ollama's generic JSON mode is more portable across the managed
      // backends than a nested response-format schema. The prompt still
      // supplies the exact object contract, and parseJsonObject remains the
      // authoritative shape gate.
      raw = await ask(frameMessages, { numPredict: 180, format: "json" });
      const candidate = parseJsonObject(raw);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) break;
    }
    const candidate = parseJsonObject(raw);
    const parsed = candidate && typeof candidate === "object" && !Array.isArray(candidate)
      ? candidate
      : null;
    const readStringField = (keys) => {
      for (const key of keys) {
        const value = parsed?.[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
      return "";
    };
    const readListField = (keys) => {
      for (const key of keys) {
        const value = parsed?.[key];
        if (Array.isArray(value)) {
          return value.map((entry) => String(entry || "").trim()).filter(Boolean);
        }
        if (typeof value === "string" && value.trim()) return [value.trim()];
      }
      return [];
    };
    const opening = readStringField(["opening_paragraph", "Opening Paragraph"]);
    const why = readListField(["why_it_matters", "Why It Matters"]);
    const watch = readListField(["watch_next", "Watch Next"]);
    const frameText = [opening, ...why, ...watch].join("\n");
    const temporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(frameText) : [];
    if (opening && why.length >= 2 && why.length <= 4 && watch.length && temporalDefects.length === 0) {
      return { opening_paragraph: opening, why_it_matters: why, watch_next: watch };
    }
    lastValidation = `keys=${Object.keys(parsed || {}).join(",") || "none"} opening=${opening ? "yes" : "no"} why=${why.length} watch=${watch.length} temporal=${temporalDefects.join("|") || "none"}`;
    const rawText = String(raw || "").replace(/\s+/gu, " ").trim();
    const rawPreview = rawText.slice(0, 360);
    const rawTail = rawText.length > 460 ? rawText.slice(-100) : "";
    log(`[meeting-summary][final][frame] rejected attempt=${attempt} ${lastValidation} raw_len=${rawText.length} raw=${rawPreview || "(empty)"}${rawTail ? ` ...tail=${rawTail}` : ""}`);
    feedback = [
      "Return non-empty opening_paragraph, 2 to 4 why_it_matters strings, and at least one watch_next string in the required JSON shape.",
      temporalDefects.length ? `Rewrite upcoming-preview tense defects: ${temporalDefects.join(", ")}.` : "",
    ].filter(Boolean).join(" ");
  }
  throw new Error(`meeting summary retryable: final summary frame generation incomplete or temporally invalid (${lastValidation})`);
}

export function formatStructuredWholeMeetingSummary({ frame, agendaBullets = [], chronologyBullets = [] } = {}) {
  const topNews = [
    ...(Array.isArray(agendaBullets) ? agendaBullets : []),
    ...(Array.isArray(chronologyBullets) ? chronologyBullets : []),
  ].map((bullet) => String(bullet || "").trim()).filter(Boolean);
  const why = (Array.isArray(frame?.why_it_matters) ? frame.why_it_matters : [])
    .map((bullet) => String(bullet || "").trim()).filter(Boolean);
  const watch = (Array.isArray(frame?.watch_next) ? frame.watch_next : [])
    .map((bullet) => String(bullet || "").trim()).filter(Boolean);
  return [
    "# Whole Meeting Summary",
    String(frame?.opening_paragraph || "").trim(),
    "",
    "## Top Newsworthy Developments",
    topNews.map((bullet) => `- ${bullet}`).join("\n"),
    "",
    "## Why It Matters",
    why.map((bullet) => `- ${bullet}`).join("\n"),
    "",
    "## Watch Next",
    watch.map((bullet) => `- ${bullet}`).join("\n"),
  ].join("\n").trim();
}

export function estimateWholeMeetingSummaryBudget({ chunks = [], agendaCoveragePlan = [] } = {}) {
  const topicCount = (Array.isArray(agendaCoveragePlan) ? agendaCoveragePlan : [])
    .reduce((total, row) => total + normalizeAgendaCoverageTopics(row?.topics).length, 0);
  const chunkCount = Array.isArray(chunks) ? chunks.length : 0;
  // The recap must carry every independently reportable agenda topic and the
  // early/middle/late chronology phases. The smaller target routinely hit the
  // model output ceiling and left final bullets truncated.
  const wordBudget = Math.max(1100, 320 + (topicCount * 62) + (chunkCount * 30));
  return {
    topicCount,
    wordBudget,
    numPredict: Math.max(2400, Math.ceil(wordBudget * 2.4)),
  };
}

export async function auditFinalChunkCoverage({
  chunks = [],
  priorityItems = [],
  agendaCoveragePlan,
  summaryMd = "",
}) {
  const missing = [];
  const rawRows = [];
  const adjudicationRows = [];
  const chronologyRows = [];
  const sources = [
    ...(Array.isArray(chunks) ? chunks : []).map((chunk) => ({
      id: String(chunk?.["chunk id"] || "").trim(),
      label: "chronology chunk",
      source: String(chunk?.["chunk summary text"] || "").trim(),
    })),
    ...(Array.isArray(priorityItems) ? priorityItems : []).map((item) => ({
      id: agendaCoverageSourceId(item),
      label: "agenda section",
      source: String(item?.summary || "").trim(),
    })),
  ].filter((source) => source.id && source.source);
  const plannedRows = Array.isArray(agendaCoveragePlan)
    ? new Map(agendaCoveragePlan.map((row) => [String(row?.["source id"] || ""), row]))
    : null;

  for (const source of sources) {
    const sourceId = source.id;
    const sourceLabel = source.label;
    const sourceText = source.source;
    if (sourceLabel === "agenda section") {
      const planned = plannedRows?.get(sourceId);
      let topicRows;
      if (planned) {
        topicRows = normalizeAgendaCoverageTopicRows(planned.topics);
        rawRows.push({ "source id": sourceId, "topic checklist": planned.raw || "reused compiled checklist" });
      } else {
        const checklistMessages = [
          {
            role: "system",
            content: "You extract source-grounded substantive topics for civic recap coverage. Return strict JSON only.",
          },
          { role: "user", content: buildAgendaCoverageChecklistPrompt(sourceId, sourceText) },
        ];
        let checklistRaw = "";
        let checklist = null;
        for (let checklistAttempt = 1; checklistAttempt <= 5; checklistAttempt += 1) {
          const retryMessages = checklistAttempt === 1
            ? checklistMessages
            : [
              checklistMessages[0],
              {
                role: "user",
                content: `${checklistMessages[1].content}\n\nRETRY: Return one JSON object now. If SOURCE_SUMMARY contains any deputation, report, motion, decision, public contribution, or other substantive development, topics must contain at least one item; never return an empty topics array for substantive source text.`,
              },
            ];
          checklistRaw = await ask(retryMessages, {
            numPredict: Math.max(700, Math.min(1800, Math.ceil(sourceText.length / 12))),
          });
          checklist = parseJsonObject(checklistRaw);
          if (checklist && Array.isArray(checklist.topics)) break;
        }
        const rawTopics = Array.isArray(checklist) ? checklist : (Array.isArray(checklist?.topics) ? checklist.topics : []);
        topicRows = normalizeAgendaCoverageTopicRows(rawTopics);
        rawRows.push({ "source id": sourceId, "topic checklist": checklistRaw });
        if (topicRows.length !== rawTopics.length) {
          missing.push(`${sourceId}: agenda coverage topic is missing source detail`);
          continue;
        }
      }
      const topics = topicRows.map((row) => row.topic);
      if (!topics.length) {
        missing.push(`${sourceId}: no valid substantive topic checklist`);
        continue;
      }

      for (const topic of topics) {
        const topicDetail = topicRows
          .find((row) => row.topic === topic)?.source_detail || "";
        const topicPrompt = [
          "Check whether FINAL_SUMMARY includes this one source-grounded agenda topic.",
          "Return strict JSON only: {\"covered\":true,\"evidence\":\"short phrase\"} or {\"covered\":false,\"evidence\":\"missing topic\"}.",
          "This is an inclusion check for SOURCE_TOPIC. FINAL_SUMMARY may also cover other agenda sections; ignore every other topic and do not call it unsupported because it is absent from this section.",
          "Set covered=true only when this particular substantive topic is identifiable in FINAL_SUMMARY. Use SOURCE_TOPIC_DETAIL as additional source evidence and do not require exact wording.",
          "",
          `SOURCE_ID: ${sourceId}`,
          `SOURCE_SUMMARY: ${sourceText}`,
          `SOURCE_TOPIC: ${topic}`,
          ...(topicDetail ? [`SOURCE_TOPIC_DETAIL: ${topicDetail}`] : []),
          "",
          "FINAL_SUMMARY:",
          summaryMd,
        ].join("\n");
        const topicRaw = await ask(
          [
            {
              role: "system",
              content: "You check one source-grounded topic for inclusion in a civic recap. Ignore unrelated agenda topics. Return strict JSON only.",
            },
            { role: "user", content: topicPrompt },
          ],
          { numPredict: 180 },
        );
        rawRows.push({ "source id": sourceId, topic, raw: topicRaw });
        const coverage = parseJsonObject(topicRaw);
        if (coverage?.covered !== true) {
          const evidence = String(coverage?.evidence || "topic not present").trim();
          missing.push(`${sourceId}: ${topic}: ${evidence}`);
        }
      }
      continue;
    }

    const buildPrompt = ({ priorAudit = "" } = {}) => [
      priorAudit
        ? `Adjudicate a disputed semantic coverage result for one ${sourceLabel}.`
        : `Decide semantic topic coverage for one ${sourceLabel}.`,
      priorAudit ? "The prior audit is an untrusted claim; recheck against literal evidence." : "",
      "A chronology chunk can contain several agenda sections. First classify whether SOURCE_SUMMARY contains any substantive reportable development, then check coverage only when it does.",
      "Return strict JSON with all fields: {\"has_substantive_topic\":false,\"covered\":true,\"evidence\":\"no substantive topic is present\"} when SOURCE_SUMMARY contains only routine ceremony, procedure, an empty agenda placeholder, or a transition; otherwise use {\"has_substantive_topic\":true,\"covered\":true|false,\"evidence\":\"short phrase\"}.",
      "When has_substantive_topic=false, do not require FINAL_SUMMARY to mention the chunk. When true, require at least one identifiable substantive topic from this chunk in FINAL_SUMMARY; do not exempt it merely because routine procedure also appears.",
      "For a substantive source, at least one substantive topic from this chunk must be identifiable in FINAL_SUMMARY; covered must be true.",
      "If FINAL_SUMMARY contains any substantive topic from this chunk, covered must be true even if other details or topics are omitted; ranked agenda sections are checked separately.",
      "Do not accept coverage from an earlier chunk as coverage of this chunk.",
      "Coverage may be concise and paraphrased; do not require exact wording.",
      "",
      `SOURCE_ID: ${sourceId}`,
      `SOURCE_SUMMARY: ${sourceText}`,
      "",
      "FINAL_SUMMARY:",
      summaryMd,
      priorAudit ? `\nPRIOR_AUDIT:\n${priorAudit}` : "",
    ].filter(Boolean).join("\n");
    const chronologyMessages = [
      {
        role: "system",
        content: "You classify one chronology source for substantive reportable content and, only if present, audit its coverage in a recap. Return strict JSON only.",
      },
      {
        role: "user",
        content: buildPrompt(),
      },
    ];
    let raw = "";
    let parsed = null;
    for (let chronologyAttempt = 1; chronologyAttempt <= 5; chronologyAttempt += 1) {
      const retryMessages = chronologyAttempt === 1
        ? chronologyMessages
        : [
          chronologyMessages[0],
          {
            role: "user",
            content: `${chronologyMessages[1].content}\n\nRETRY: Return exactly one JSON object with boolean has_substantive_topic and covered fields. Do not return prose, markdown, or an empty response.`,
          },
        ];
      raw = await ask(retryMessages, { numPredict: 220 });
      parsed = parseJsonObject(raw);
      if (parsed && typeof parsed.has_substantive_topic === "boolean" && typeof parsed.covered === "boolean") break;
    }
    rawRows.push({ "source id": sourceId, raw });
    if (parsed?.has_substantive_topic === false) {
      chronologyRows.push({ "source id": sourceId, has_substantive_topic: false, covered: true, evidence: String(parsed?.evidence || "").trim() });
      continue;
    }
    if (parsed?.has_substantive_topic !== true) {
      chronologyRows.push({ "source id": sourceId, has_substantive_topic: null, covered: false, evidence: String(parsed?.evidence || "LLM did not classify substantive content").trim() });
      missing.push(`${sourceId}: LLM did not classify substantive content`);
      continue;
    }
    const initiallyCovered = parsed?.covered === true;
    const missingEvidence = String(parsed?.evidence || "").trim();
    if (parsed?.covered !== true) {
      const adjudication = await ask(
        [
          {
            role: "system",
            content: "You adjudicate one disputed agenda-source coverage result against literal evidence. Return strict JSON only.",
          },
          {
            role: "user",
            content: buildPrompt({ priorAudit: raw }),
          },
        ],
        { numPredict: 260 },
      );
      adjudicationRows.push({ "source id": sourceId, raw: adjudication });
      parsed = parseJsonObject(adjudication);
    }
    // A disputed omission is retryable. The adjudicator can add evidence, but
    // it cannot turn the initial audit's missing-topic finding into coverage.
    if (!initiallyCovered || parsed?.has_substantive_topic !== true || parsed?.covered !== true) {
      missing.push(`${sourceId}: ${missingEvidence || "substantive topic not represented"}`);
    }
    chronologyRows.push({
      "source id": sourceId,
      has_substantive_topic: true,
      covered: initiallyCovered && parsed?.has_substantive_topic === true && parsed?.covered === true,
      evidence: missingEvidence,
    });
  }
  return {
    missing,
    chronologyRows,
    raw: JSON.stringify(rawRows),
    adjudication: JSON.stringify(adjudicationRows),
  };
}

export function namedCouncilActorDefects(text = "", authoritativeHeadings = []) {
  let candidate = String(text || "");
  for (const heading of (Array.isArray(authoritativeHeadings) ? authoritativeHeadings : [])) {
    const exact = String(heading || "").trim();
    if (!exact) continue;
    const escaped = exact.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    candidate = candidate.replace(
      new RegExp(`(^|\\n)\\s*[-*]?\\s*${escaped}(?=\\s*:)`, "giu"),
      "$1",
    );
  }
  return [
    ...Array.from(
      candidate.matchAll(/\b(?:Chair|chair|Councillor|councillor|Councilor|councilor)\s+\p{Lu}[\p{L}'’-]*/gu),
      (match) => match[0],
    ),
    ...Array.from(
      candidate.matchAll(/\b\p{Lu}[\p{L}'’-]+\s+\p{Lu}[\p{L}'’-]+\s+(?:moved|seconded)\b/gu),
      (match) => match[0],
    ),
  ];
}

export function buildChunkRetryGuidance({
  candidate = "",
  forbiddenNames = [],
  wrongBody = [],
  bodyLabel = "",
  semanticReview = "",
  attempt = 1,
} = {}) {
  const rejectedDraft = String(candidate || "").trim().slice(0, 6000);
  const freshActorRepair = Number(attempt) >= 3 && forbiddenNames.length;
  const repeatedActorRepair = Number(attempt) >= 2 && forbiddenNames.length
    ? [
      "Use a third-pass repair strategy for the repeated actor defect.",
      "Delete every listed named-actor occurrence, then rewrite only the affected clause with a generic body, staff, presenter, or report attribution supported by the source.",
      "Scan the full corrected draft before returning it and ensure none of the listed occurrences remain outside an exact required heading.",
      "The listed strings are an absolute output blocklist: do not copy or repeat them even when the source mentions an absent, former, quoted, or otherwise non-acting person.",
      freshActorRepair
        ? "Do not edit or quote the rejected draft. Write a fresh summary from the grounded source using no personal names anywhere in prose."
        : "",
    ].join(" ")
    : "";
  return [
    freshActorRepair
      ? "Write a fresh source-grounded replacement that preserves the required headings and topic coverage while fixing every listed defect."
      : "Revise the rejected draft below instead of generating an unrelated replacement. Preserve every correct heading and grounded fact while fixing every listed defect.",
    "Keep distinct subtopics, events, speakers, and their source-paired actions separate. Do not use chronology or proximity to invent a relationship between them.",
    repeatedActorRepair,
    forbiddenNames.length ? `Remove named councillors/movers: ${forbiddenNames.join(", ")}.` : "",
    wrongBody.length ? `Use only "${bodyLabel}" as the acting body: ${wrongBody.join(", ")}.` : "",
    semanticReview ? `SEMANTIC_RETRY:\n${semanticReview}` : "",
    freshActorRepair ? "Do not include the rejected draft in the replacement." : (rejectedDraft ? `REJECTED_DRAFT:\n${rejectedDraft}` : ""),
  ].filter(Boolean).join("\n\n");
}

export async function rewriteChunkWithoutForbiddenActors({
  candidate = "",
  forbiddenNames = [],
  coveredHeadings = [],
  bodyLabel = "",
} = {}) {
  const blocked = [...new Set((Array.isArray(forbiddenNames) ? forbiddenNames : []).map((value) => String(value || "").trim()).filter(Boolean))];
  const draft = String(candidate || "").trim();
  if (!draft || !blocked.length) return draft;
  const messages = [
    {
      role: "system",
      content: "You are a constrained civic-copy editor. Return only the rewritten summary text, with no analysis or code fences.",
    },
    {
      role: "user",
      content: [
        "Rewrite this already source-grounded chunk summary only to remove forbidden named council actors.",
        "Preserve the required heading bullets, topics, facts, amounts, dates, status, and tense. Do not add facts or change outcomes.",
        `Governing body: ${bodyLabel || "the supplied governing body"}`,
        `Required headings: ${(Array.isArray(coveredHeadings) ? coveredHeadings : []).join(" | ") || "(none)"}`,
        `ABSOLUTE OUTPUT BLOCKLIST: ${blocked.join(" | ")}`,
        "Do not repeat, quote, or partially repeat any blocklisted string. Use generic references such as the chair, the board, staff, the presenter, or the report. Do not use any personal names in the rewritten text.",
        "Return the complete replacement summary text and nothing else.",
        `CANDIDATE SUMMARY:\n${draft}`,
      ].join("\n\n"),
    },
  ];
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const rewritten = String(await ask(messages, { numPredict: 700 }) || "").trim();
    last = rewritten;
    if (rewritten && namedCouncilActorDefects(rewritten, coveredHeadings).length === 0) return rewritten;
  }
  return last;
}

async function synthesizeChunkSummaries({
  units,
  focus,
  meetingDateIso,
  meetingDateLong,
  bodyLabel,
  jurisdiction,
  log,
}) {
  const chunks = [];
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i] || {};
    log(
      `[meeting-summary][chunk] ${i + 1}/${units.length} sections ${u["section start index"]}-${u["section end index"]} bytes=${u["source byte count"]}`,
    );
    let cleaned = "";
    let chunkFeedback = "";
    const accumulatedForbiddenNames = new Set();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const retryFromSourceOnly = attempt > 1;
      const chunkPrompt = retryFromSourceOnly
        ? buildFreshChunkRetryPrompt({
          chunkId: u["chunk id"],
          sectionStartIndex: u["section start index"],
          sectionEndIndex: u["section end index"],
          coveredHeadings: u["covered headings"],
          chunkSource: u.source,
          bodyLabel,
        })
        : buildChunkSummaryPrompt({
          chunkId: u["chunk id"],
          sectionStartIndex: u["section start index"],
          sectionEndIndex: u["section end index"],
          coveredHeadings: u["covered headings"],
          chunkSource: u.source,
          focus,
          meetingDateIso,
          meetingDateLong,
          bodyLabel,
          jurisdiction,
        });
      const summaryText = await ask(
        [
          { role: "system", content: "You are a strict local-news summarizer. Stay source-faithful." },
          {
            role: "user",
            content: [
              chunkPrompt,
              retryFromSourceOnly
                ? "\nSOURCE_ONLY_RETRY: Ignore all previous drafts and write the complete replacement from the source above."
                : "",
              chunkFeedback && !retryFromSourceOnly ? `\nRETRY_FEEDBACK:\n${chunkFeedback}` : "",
            ].join("\n"),
          },
        ],
        { numPredict: 700 },
      );
      let candidate = String(summaryText || "").trim();
      // A successful-looking response can still be an opening fragment when
      // the model stops early.  Treat that as retryable rather than allowing a
      // tiny fragment to become the canonical source for the whole-meeting
      // summary.  The bound scales with the supplied source and is only a
      // completeness check; it never manufactures prose.
      const minimumCandidateChars = Math.min(
        520,
        Math.max(160, Math.ceil(String(u.source || "").length * 0.12)),
      );
      const undersizedCandidate = candidate.length < minimumCandidateChars;
      let forbiddenNames = namedCouncilActorDefects(candidate, u["covered headings"]);
      if (attempt >= 3 && forbiddenNames.length) {
        const repaired = await rewriteChunkWithoutForbiddenActors({
          candidate,
          forbiddenNames: [...accumulatedForbiddenNames, ...forbiddenNames],
          coveredHeadings: u["covered headings"],
          bodyLabel,
        });
        if (repaired) {
          candidate = String(repaired).trim();
          forbiddenNames = namedCouncilActorDefects(candidate, u["covered headings"]);
        }
      }
      for (const name of forbiddenNames) accumulatedForbiddenNames.add(name);
      // The canonical agenda-section summaries are the bounded source for
      // this chunk. Preserve an explicitly sourced subordinate committee or
      // board action while rejecting unsupported governing-body substitution.
      const wrongBody = governingBodyDefects(candidate, bodyLabel, u.source);
      let semanticReview = "";
      let semanticScore = 0;
      if (candidate && !undersizedCandidate && forbiddenNames.length === 0 && wrongBody.length === 0) {
        const verifierMessages = [
          { role: "system", content: "You are a strict semantic verifier for civic source summaries." },
          {
            role: "user",
            content: buildChunkScorePrompt({
              chunkSource: u.source,
              chunkSummary: candidate,
              bodyLabel,
            }),
          },
        ];
        // Empty verifier responses are transport/model transients, not a
        // semantic score. Retry the same bounded verification before spending
        // another full generation attempt.
        for (let verifierAttempt = 1; verifierAttempt <= 4; verifierAttempt += 1) {
          semanticReview = await ask(verifierMessages, { numPredict: 260 });
          if (hasParseableScore(semanticReview)) break;
        }
        semanticScore = parseScore(semanticReview);
        if (semanticScore < PASS_THRESHOLD) {
          const adjudication = await adjudicateChunkReview({
            chunkSource: u.source,
            chunkSummary: candidate,
            bodyLabel,
            priorReview: semanticReview,
          });
          semanticReview = adjudication.review;
          semanticScore = adjudication.score;
        }
        if (semanticScore >= PASS_THRESHOLD) {
          cleaned = candidate;
          break;
        }
      }
      chunkFeedback = buildChunkRetryGuidance({
        candidate,
        forbiddenNames: [...accumulatedForbiddenNames],
        wrongBody,
        bodyLabel,
        semanticReview,
        attempt,
      });
      if (undersizedCandidate) {
        chunkFeedback = `${chunkFeedback} The candidate is only ${candidate.length} characters; rewrite the complete chunk and cover every supplied heading and substantive event (minimum ${minimumCandidateChars} characters).`;
      }
      log(
        `[meeting-summary][chunk] rejected ${u["chunk id"]} attempt=${attempt} `
        + `empty=${candidate ? "no" : "yes"} undersized=${undersizedCandidate ? "yes" : "no"} actor_defects=${forbiddenNames.length} `
        + `body_defects=${wrongBody.length} semantic_score=${semanticScore.toFixed(3)} `
        + `actor_feedback=${forbiddenNames.join(" | ") || "(none)"} `
        + `body_feedback=${wrongBody.join(" | ") || "(none)"} `
        + `feedback=${String(semanticReview || "").replace(/\s+/gu, " ").trim().slice(0, 500) || "(none)"}`,
      );
    }
    if (!cleaned) {
      throw new Error(`meeting summary stage A defective: no constraint-safe chunk summary for ${u["chunk id"]}`);
    }
    chunks.push({
      "chunk id": u["chunk id"],
      "section start index": u["section start index"],
      "section end index": u["section end index"],
      "covered headings": u["covered headings"],
      "source section count": u["source section count"],
      "source byte count": u["source byte count"],
      "chunk summary text": cleaned,
    });
  }
  return chunks;
}

export function buildChunkSourceForStageB(chunks = []) {
  return chunks.map((chunk) => {
    const headings = (Array.isArray(chunk["covered headings"]) ? chunk["covered headings"] : []).join(" | ");
    return [
      `${chunk["chunk id"]} [sections ${chunk["section start index"]}-${chunk["section end index"]}]`,
      `Headings: ${headings || "(none)"}`,
      `Summary: ${String(chunk["chunk summary text"] || "").trim() || "(none)"}`,
    ].join("\n");
  }).join("\n\n---\n\n");
}

export function buildFinalNumericGroundingSource(chunkSource = "", priorityItems = [], authoritativeContext = []) {
  const rankedSource = (Array.isArray(priorityItems) ? priorityItems : [])
    .map((item) => [
      String(item?.heading || "").trim(),
      String(item?.summary || "").trim(),
    ].filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
  const contextSource = (Array.isArray(authoritativeContext) ? authoritativeContext : [authoritativeContext])
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join("\n");
  return [String(chunkSource || "").trim(), rankedSource, contextSource]
    .filter(Boolean)
    .join("\n\n---\n\n");
}

async function synthesizeFinalMeetingSummary({
  chunksArtifact,
  focus,
  meetingDateIso,
  meetingDateLong,
  bodyLabel,
  jurisdiction,
  priorityItems,
  log = () => {},
}) {
  const chunkSource = buildChunkSourceForStageB(chunksArtifact?.chunks || []);
  const agendaCoveragePlan = await buildFinalAgendaCoveragePlan({ priorityItems, ask });
  const coverageBulletGroups = await buildFinalAgendaCoverageBulletGroups({ agendaCoveragePlan, ask, log });
  let coverageBulletBank = formatFinalAgendaCoverageBulletBank(coverageBulletGroups);
  const summaryBudget = estimateWholeMeetingSummaryBudget({
    chunks: chunksArtifact?.chunks || [],
    agendaCoveragePlan,
  });
  log(`[meeting-summary][final] agenda_bullet_bank_ready topics=${summaryBudget.topicCount}`);
  log(`[meeting-summary][final] required_agenda_topics=${summaryBudget.topicCount} target_words=${summaryBudget.wordBudget} output_tokens=${summaryBudget.numPredict}`);
  const numericGroundingSource = buildFinalNumericGroundingSource(
    chunkSource,
    priorityItems,
    [
      meetingDateIso,
      meetingDateLong,
      // Coverage topic details and their validated bullet bank are themselves
      // source-grounded LLM outputs. Include them so numeric fidelity checks
      // do not reject a faithful normalization of a supplied number.
      formatAgendaCoveragePlan(agendaCoveragePlan),
      coverageBulletBank,
    ],
  );

  const frame = await buildFinalSummaryFrame({
    chunkSource,
    agendaCoveragePlan,
    coverageBulletBank,
    bodyLabel,
    jurisdiction,
    log,
    ask,
  });
  let agendaBullets = coverageBulletGroups.flatMap((group) => group.bullets.map((row) => row.bullet));
  // Generate bounded chronology supplements for every chunk before the first
  // coverage audit. This keeps early, middle, and late substantive material in
  // the structured recap even when a one-shot coverage classifier returns an
  // empty or malformed response. Each supplement is still LLM-written from
  // its literal chunk summary; routine-only chunks simply produce no bullet.
  const allChronologyRows = (Array.isArray(chunksArtifact?.chunks) ? chunksArtifact.chunks : [])
    .map((chunk) => ({
      "source id": String(chunk?.["chunk id"] || "").trim(),
      has_substantive_topic: true,
      covered: false,
      evidence: "",
    }))
    .filter((row) => row["source id"]);
  let chronologyBulletGroups = await buildChronologyCoverageBulletGroups({
    chunks: chunksArtifact?.chunks || [],
    chronologyRows: allChronologyRows,
    agendaBullets: agendaBullets.join("\n"),
    ask,
    allowEmpty: true,
  });
  let structuredDraft = formatStructuredWholeMeetingSummary({
    frame,
    agendaBullets,
    chronologyBullets: chronologyBulletGroups.flatMap((group) => group.bullets),
  });
  let structuredCoverageAudit = await auditFinalChunkCoverage({
    chunks: chunksArtifact?.chunks || [],
    priorityItems,
    agendaCoveragePlan,
    summaryMd: structuredDraft,
  });
  for (let coverageRepairAttempt = 1; coverageRepairAttempt <= 2 && structuredCoverageAudit.missing.length; coverageRepairAttempt += 1) {
    const repairedAgendaGroups = await repairMissingAgendaTopicBullets({
      groups: coverageBulletGroups,
      agendaCoveragePlan,
      missing: structuredCoverageAudit.missing,
      ask,
    });
    if (JSON.stringify(repairedAgendaGroups) !== JSON.stringify(coverageBulletGroups)) {
      coverageBulletGroups.splice(0, coverageBulletGroups.length, ...repairedAgendaGroups);
      agendaBullets = coverageBulletGroups.flatMap((group) => group.bullets.map((row) => row.bullet));
      coverageBulletBank = formatFinalAgendaCoverageBulletBank(coverageBulletGroups);
    }

    const currentChronologyBullets = chronologyBulletGroups.flatMap((group) => group.bullets);
    if (structuredCoverageAudit.chronologyRows.some((row) => row.has_substantive_topic === true && row.covered !== true)) {
      const additions = await buildChronologyCoverageBulletGroups({
        chunks: chunksArtifact?.chunks || [],
        chronologyRows: structuredCoverageAudit.chronologyRows,
        agendaBullets: [...agendaBullets, ...currentChronologyBullets].join("\n"),
        ask,
      });
      for (const addition of additions) {
        const existing = chronologyBulletGroups.find((group) => group["source id"] === addition["source id"]);
        if (existing) {
          existing.bullets.push(...addition.bullets.filter((bullet) => !existing.bullets.includes(bullet)));
        } else {
          chronologyBulletGroups.push(addition);
        }
      }
      chronologyBulletGroups.sort((a, b) =>
        chunksArtifact.chunks.findIndex((chunk) => chunk["chunk id"] === a["source id"])
        - chunksArtifact.chunks.findIndex((chunk) => chunk["chunk id"] === b["source id"]),
      );
    }
    structuredDraft = formatStructuredWholeMeetingSummary({
      frame,
      agendaBullets,
      chronologyBullets: chronologyBulletGroups.flatMap((group) => group.bullets),
    });
    structuredCoverageAudit = await auditFinalChunkCoverage({
      chunks: chunksArtifact?.chunks || [],
      priorityItems,
      agendaCoveragePlan,
      summaryMd: structuredDraft,
    });
    log(`[meeting-summary][final][coverage-repair] attempt=${coverageRepairAttempt} missing=${structuredCoverageAudit.missing.length} findings=${structuredCoverageAudit.missing.join(" | ").slice(0, 1400) || "(none)"}`);
  }
  const structuredTemporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(structuredDraft) : [];
  const structuredNumericDefects = unsupportedNumericTokens(structuredDraft, numericGroundingSource);
  const structuredBodyDefects = governingBodyDefects(structuredDraft, bodyLabel, chunkSource);
  const structuredFinancialAudit = await auditFinancialClaim({
    ask,
    sourceText: numericGroundingSource,
    candidateText: structuredDraft,
    context: `Structured whole-meeting ${SUMMARY_TIME_MODE === "upcoming" ? "preview" : "recap"}; preserve financial category, certainty, attribution, and governing-body decision status.`,
  });
  const structuredReviews = [];
  for (let reviewIndex = 0; reviewIndex < 3; reviewIndex += 1) {
    structuredReviews.push(await ask(
      [
        { role: "system", content: "You are a strict semantic verifier for civic meeting summaries. Judge only against the supplied sources." },
        {
          role: "user",
          content: buildFinalScorePrompt({
            chunkSource,
            summaryMd: structuredDraft,
            bodyLabel,
            jurisdiction,
            meetingDateIso,
            meetingDateLong,
            priorityItems,
            agendaCoveragePlan,
          }),
        },
      ],
      { numPredict: 360 },
    ));
  }
  const structuredReviewScores = structuredReviews.map(parseScore).sort((a, b) => a - b);
  let structuredVerifierScore = structuredReviewScores[Math.floor(structuredReviewScores.length / 2)] || 0;
  let structuredReview = structuredReviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n");
  if (structuredVerifierScore < PASS_THRESHOLD
    || (structuredReviewScores.at(-1) || 0) - (structuredReviewScores[0] || 0) >= 0.2) {
    const adjudication = await adjudicateFinalReviews({
      chunkSource,
      summaryMd: structuredDraft,
      bodyLabel,
      jurisdiction,
      agendaCoveragePlan,
      reviews: structuredReviews,
    });
    structuredVerifierScore = adjudication.score;
    structuredReview = [structuredReview, `ADJUDICATION:\n${adjudication.review}`].join("\n\n");
  }
  const structuredTopLength = Math.min(180, Math.max(80, summaryBudget.topicCount * 45));
  const structuredPenalty = (hasCompleteRequiredSections(structuredDraft, structuredTopLength) ? 0 : 0.4)
    + synthesisPenalty(structuredDraft)
    + (structuredTemporalDefects.length ? 0.6 : 0)
    + (structuredBodyDefects.length ? 0.6 : 0)
    + (structuredNumericDefects.length ? 0.6 : 0)
    + (structuredCoverageAudit.missing.length ? 1 : 0)
    + (structuredFinancialAudit.verdict === "PASS" ? 0 : 0.7);
  const structuredScore = Math.max(0, structuredVerifierScore - structuredPenalty);
  log(`[meeting-summary][final][segmented] verifier=${structuredVerifierScore.toFixed(3)} score=${structuredScore.toFixed(3)} agenda_topics=${agendaBullets.length} chronology_supplements=${chronologyBulletGroups.length} missing=${structuredCoverageAudit.missing.length} findings=${structuredCoverageAudit.missing.join(" | ").slice(0, 1800) || "(none)"}`);
  const structuredValid = structuredScore >= PASS_THRESHOLD
    && structuredTemporalDefects.length === 0
    && structuredNumericDefects.length === 0
    && structuredBodyDefects.length === 0
    && structuredCoverageAudit.missing.length === 0
    && structuredFinancialAudit.verdict === "PASS";
  if (structuredValid) {
    return {
      markdown: structuredDraft,
      score: Number(structuredScore.toFixed(3)),
      verifierFeedback: structuredReview,
    };
  }
  log(`[meeting-summary][final][segmented] rejected; entering full-draft LLM repair path feedback=${structuredReview.replace(/\s+/gu, " ").trim().slice(0, 400) || "(none)"}`);

  let feedback = "";
  let bestText = "";
  let bestScore = -1;
  let bestReview = "";
  let bestDiagnostics = "";
  let bestFinancialAudit = null;
  let bestCoverageMissing = [];

  for (let i = 1; i <= MAX_ATTEMPTS; i += 1) {
    const draftRaw = await ask(
      [
        { role: "system", content: "You are a strict local-news meeting brief writer." },
        {
          role: "user",
          content: buildFinalSummaryPrompt({
            chunkSource,
            focus,
            meetingDateIso,
            meetingDateLong,
            bodyLabel,
            jurisdiction,
            feedback,
            priorityItems,
            agendaCoveragePlan,
            coverageBulletBank,
            wordBudget: summaryBudget.wordBudget,
          }),
        },
      ],
      { numPredict: summaryBudget.numPredict },
    );
    const draft = normalizeRequiredSummaryHeadings(String(draftRaw || "").trim());
    const coverageAudit = await auditFinalChunkCoverage({
      chunks: chunksArtifact?.chunks || [],
      priorityItems,
      agendaCoveragePlan,
      summaryMd: draft,
    });
    const financialAudit = await auditFinancialClaim({
      ask,
      sourceText: numericGroundingSource,
      candidateText: draft,
      context: `Whole-meeting ${SUMMARY_TIME_MODE === "upcoming" ? "preview" : "recap"}; preserve financial category, certainty, attribution, and governing-body decision status.`,
    });

    const reviews = [];
    for (let reviewIndex = 0; reviewIndex < 3; reviewIndex += 1) {
      reviews.push(await ask(
        [
          { role: "system", content: "You are a strict semantic verifier for civic summaries. Judge only against the supplied sources." },
          {
            role: "user",
            content: buildFinalScorePrompt({
              chunkSource,
              summaryMd: draft,
              bodyLabel,
              jurisdiction,
              meetingDateIso,
              meetingDateLong,
              priorityItems,
              agendaCoveragePlan,
            }),
          },
        ],
        // Leave enough room for the mandatory trailing score. Truncating a
        // detailed critique before FINAL_SCORE silently parses as zero.
        { numPredict: 360 },
      ));
    }
    const reviewScores = reviews.map(parseScore).sort((a, b) => a - b);
    let verifierScore = reviewScores[Math.floor(reviewScores.length / 2)] || 0;
    let review = reviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n");
    if (verifierScore < PASS_THRESHOLD
      || (reviewScores.at(-1) || 0) - (reviewScores[0] || 0) >= 0.2) {
      const adjudication = await adjudicateFinalReviews({
        chunkSource,
        summaryMd: draft,
        bodyLabel,
        jurisdiction,
        agendaCoveragePlan,
        reviews,
      });
      verifierScore = adjudication.score;
      review = [
        review,
        `ADJUDICATION:\n${adjudication.review}`,
      ].join("\n\n");
    }

    const completenessPenalty = hasCompleteRequiredSections(draft) ? 0 : 0.4;
    const stylePenalty = synthesisPenalty(draft);
    const temporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(draft) : [];
    const temporalPenalty = temporalDefects.length ? 0.6 : 0;
    const bodyDefects = governingBodyDefects(draft, bodyLabel, chunkSource);
    const bodyPenalty = bodyDefects.length ? 0.6 : 0;
    const numericDefects = unsupportedNumericTokens(draft, numericGroundingSource);
    const numericPenalty = numericDefects.length ? 0.6 : 0;
    const coveragePenalty = coverageAudit.missing.length ? 1 : 0;
    const financialPenalty = financialAudit.verdict === "PASS" ? 0 : 0.7;
    const score = Math.max(0, verifierScore - completenessPenalty - stylePenalty - temporalPenalty - bodyPenalty - numericPenalty - coveragePenalty - financialPenalty);
    const diagnostics = [
      `attempt=${i}`,
      `verifier=${verifierScore.toFixed(3)}`,
      `completeness_penalty=${completenessPenalty.toFixed(3)}`,
      `style_penalty=${stylePenalty.toFixed(3)}`,
      `temporal_penalty=${temporalPenalty.toFixed(3)}`,
      `body_penalty=${bodyPenalty.toFixed(3)}`,
      `numeric_penalty=${numericPenalty.toFixed(3)}`,
      `coverage_penalty=${coveragePenalty.toFixed(3)}`,
      `financial_penalty=${financialPenalty.toFixed(3)}`,
      `missing_coverage_sources=${coverageAudit.missing.join(",") || "(none)"}`,
      `score=${score.toFixed(3)}`,
    ].join(" ");
    log(`[meeting-summary][final] ${diagnostics}`);
    if (bestText === "" || score > bestScore) {
      bestText = draft;
      bestScore = score;
      bestReview = review;
      bestDiagnostics = diagnostics;
      bestFinancialAudit = financialAudit;
      bestCoverageMissing = coverageAudit.missing;
    }
    feedback = [
      review,
      temporalDefects.length ? `UPCOMING_TENSE_RETRY: Rewrite without completed-meeting claims: ${temporalDefects.join(", ")}.` : "",
      bodyDefects.length ? `GOVERNING_BODY_RETRY: Use only "${bodyLabel}" as the acting body; remove: ${bodyDefects.join(", ")}.` : "",
      numericDefects.length ? `NUMERIC_GROUNDING_RETRY: Remove or correct numeric tokens absent from source: ${numericDefects.join(", ")}.` : "",
      coverageAudit.missing.length ? `COVERAGE_RETRY: Add the missing substantive topics from these reviewed sources: ${coverageAudit.missing.join(", ")}.` : "",
      financialAudit.verdict !== "PASS" ? `FINANCIAL_CLAIM_RETRY: ${financialAudit.feedback}` : "",
    ].filter(Boolean).join("\n");
    if (score >= PASS_THRESHOLD) break;
  }

  if (!bestFinancialAudit || bestFinancialAudit.verdict !== "PASS") {
    for (let financialRepairAttempt = 1; financialRepairAttempt <= 3; financialRepairAttempt += 1) {
      const rejectedDraft = String(bestText || "").trim();
      const repairedRaw = await ask(
        [
          { role: "system", content: "Write a fresh source-grounded whole-meeting civic recap after a financial-claim rejection. Return markdown only." },
          {
            role: "user",
            content: [
              `Financial repair attempt ${financialRepairAttempt}: start over from the literal chunk summaries and rewrite the complete markdown recap.`,
              "The prior recap was rejected by a financial-claim audit. Preserve all required headings, every agenda topic in AGENDA_COVERAGE_CHECKLIST, coverage across every chronology chunk, decision status, and explicit follow-ups while correcting only unsupported financial framing.",
              `Write about ${summaryBudget.wordBudget} words as a working target for ${summaryBudget.topicCount} numbered agenda topics and all substantive chronology phases; expand beyond it when needed for complete coverage.`,
              "Classify each financial statement against the supplied chunks. Distinguish direct costs or transfers from combined savings, revenue, efficiencies, projected amounts, and future cost avoidance.",
              "Attribute reported, projected, estimated, combined, or disputed figures to the report, staff, presenter, or agreement when the chunks support that attribution.",
              "Treat numeric grounding as a closed vocabulary: do not introduce any digit, decimal, percentage, currency amount, year, date fragment, or numbered item absent from the supplied chunks.",
              "Do not describe mixed financial items as direct savings, reduced funding, net savings, or a net reduction unless the chunks explicitly establish that exact net effect. If no net effect is established, state the concrete proposal or cost terms without a directional financial label.",
              financialRepairAttempt === 1
                ? "Use concrete source-supported proposal terms and amounts rather than evaluative financial language."
                : financialRepairAttempt === 2
                  ? "Use conservative institutional subjects and retain the source's uncertainty; do not repeat the rejected wording or a close variant."
                  : "Write the shortest complete recap that preserves whole-meeting coverage and passes the financial audit.",
              `REJECTION_REASON: ${bestFinancialAudit?.feedback || "Financial claim audit failed."}`,
              `PRIOR_REJECTED_RECAP:\n${rejectedDraft}`,
              "Return exactly these headings: # Whole Meeting Summary, ## Top Newsworthy Developments, ## Why It Matters, ## Watch Next.",
              "CHUNK_SUMMARIES:",
              chunkSource,
              "LLM_GENERATED_AGENDA_COVERAGE_BULLET_BANK:",
              coverageBulletBank || "(none)",
              "RANKED_NEWS_CANDIDATES:",
              (Array.isArray(priorityItems) ? priorityItems : [])
                .map((it, idx) => `${idx + 1}. [${it.index}] ${it.heading}`)
                .join("\n") || "(none)",
              "AGENDA_COVERAGE_CHECKLIST:",
              formatAgendaCoveragePlan(agendaCoveragePlan) || "(no ranked agenda-section topics)",
              SUMMARY_TIME_MODE === "upcoming"
                ? "FINAL REMINDER: the meeting has not happened. Use scheduled/proposed/will consider/staff recommend; never use convened, called to order, reviewed, considered, approved, adopted, voted, directed, received, confirmed, transitioned, or discussed for the governing body."
                : "FINAL REMINDER: this is a recap of the completed meeting. Preserve source-supported action and decision status; do not invent approval, adoption, direction, unanimity, or a result that the chunk summaries do not state.",
            ].join("\n\n"),
          },
        ],
        { numPredict: summaryBudget.numPredict },
      );
      const repairedDraft = normalizeRequiredSummaryHeadings(String(repairedRaw || "").trim());
      const repairedFinancialAudit = await auditFinancialClaim({
        ask,
        sourceText: numericGroundingSource,
        candidateText: repairedDraft,
        context: `Whole-meeting ${SUMMARY_TIME_MODE === "upcoming" ? "preview" : "recap"} financial repair; preserve category, certainty, attribution, and decision status.`,
      });
      if (repairedFinancialAudit.verdict !== "PASS") {
        continue;
      }

      const coverageAudit = await auditFinalChunkCoverage({
        chunks: chunksArtifact?.chunks || [],
        priorityItems,
        agendaCoveragePlan,
        summaryMd: repairedDraft,
      });
      const repairedNumericDefects = unsupportedNumericTokens(repairedDraft, numericGroundingSource);
      const repairedBodyDefects = governingBodyDefects(repairedDraft, bodyLabel, chunkSource);
      const repairedTemporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(repairedDraft) : [];
      const repairedReviews = [];
      for (let reviewIndex = 0; reviewIndex < 3; reviewIndex += 1) {
        repairedReviews.push(await ask(
          [
            { role: "system", content: "You are a strict semantic verifier for civic summaries. Judge only against the supplied sources." },
            {
              role: "user",
              content: buildFinalScorePrompt({
                chunkSource,
                summaryMd: repairedDraft,
                bodyLabel,
                jurisdiction,
                meetingDateIso,
                meetingDateLong,
                priorityItems,
                agendaCoveragePlan,
              }),
            },
          ],
          { numPredict: 360 },
        ));
      }
      const repairedReviewScores = repairedReviews.map(parseScore).sort((a, b) => a - b);
      let repairedVerifierScore = repairedReviewScores[Math.floor(repairedReviewScores.length / 2)] || 0;
      let repairedReview = repairedReviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n");
      if (repairedVerifierScore < PASS_THRESHOLD
        || (repairedReviewScores.at(-1) || 0) - (repairedReviewScores[0] || 0) >= 0.2) {
        const adjudication = await adjudicateFinalReviews({
          chunkSource,
          summaryMd: repairedDraft,
          bodyLabel,
          jurisdiction,
          agendaCoveragePlan,
          reviews: repairedReviews,
        });
        repairedVerifierScore = adjudication.score;
        repairedReview = [repairedReview, `ADJUDICATION:\n${adjudication.review}`].join("\n\n");
      }
      const completenessPenalty = hasCompleteRequiredSections(repairedDraft) ? 0 : 0.4;
      const stylePenalty = synthesisPenalty(repairedDraft);
      const temporalPenalty = repairedTemporalDefects.length ? 0.6 : 0;
      const bodyPenalty = repairedBodyDefects.length ? 0.6 : 0;
      const numericPenalty = repairedNumericDefects.length ? 0.6 : 0;
      const coveragePenalty = coverageAudit.missing.length ? 1 : 0;
      const repairedScore = Math.max(0, repairedVerifierScore - completenessPenalty - stylePenalty - temporalPenalty - bodyPenalty - numericPenalty - coveragePenalty);
      const diagnostics = [
        `financial_repair_attempt=${financialRepairAttempt}`,
        `verifier=${repairedVerifierScore.toFixed(3)}`,
        `completeness_penalty=${completenessPenalty.toFixed(3)}`,
        `style_penalty=${stylePenalty.toFixed(3)}`,
        `temporal_penalty=${temporalPenalty.toFixed(3)}`,
        `body_penalty=${bodyPenalty.toFixed(3)}`,
        `numeric_penalty=${numericPenalty.toFixed(3)}`,
        `coverage_penalty=${coveragePenalty.toFixed(3)}`,
        `score=${repairedScore.toFixed(3)}`,
      ].join(" ");
      log(`[meeting-summary][financial-repair] ${diagnostics}`);
      if (repairedScore > bestScore || !bestFinancialAudit || bestFinancialAudit.verdict !== "PASS") {
        bestText = repairedDraft;
        bestScore = repairedScore;
        bestReview = repairedReview;
        bestDiagnostics = diagnostics;
        bestFinancialAudit = repairedFinancialAudit;
      }
      if (bestFinancialAudit.verdict === "PASS" && bestScore >= PASS_THRESHOLD) break;
    }
  }

  // Upcoming previews can inherit past-tense wording from historical reports
  // embedded in agenda attachments. Give the model a dedicated repair pass so
  // the temporal gate remains strict without falling back to deterministic
  // sentence editing.
  if (SUMMARY_TIME_MODE === "upcoming" && previewTemporalDefects(bestText).length) {
    for (let temporalRepairAttempt = 1; temporalRepairAttempt <= 3; temporalRepairAttempt += 1) {
      const temporalDefects = previewTemporalDefects(bestText);
      const repairedRaw = await ask(
        [
          { role: "system", content: "Write a source-grounded upcoming civic agenda preview. Return markdown only." },
          {
            role: "user",
            content: [
              "Rewrite the complete whole-meeting preview from the supplied chunk summaries.",
              "The meeting has not occurred yet. Use present or future framing for agenda items: is scheduled, will consider, the agenda proposes, or staff recommend.",
              "Never state that the governing body reviewed, considered, approved, adopted, voted, directed, received, discussed, or acted on an upcoming item.",
              "Historical actions inside supporting reports may remain only when explicitly attributed to the report, staff, presenter, or an earlier meeting.",
              "Preserve all required headings and coverage of early, middle, and late chunks.",
              "Treat numeric grounding as a closed vocabulary: do not introduce any digit, decimal, percentage, currency amount, year, date fragment, or numbered item absent from the supplied chunks.",
              "Omit financial figures and disputed historical details unless they are essential, directly supported, and clearly attributed.",
              `Write one concise bullet for each numbered topic in AGENDA_COVERAGE_CHECKLIST and include each substantive chronology phase. Use about ${summaryBudget.wordBudget} words as a working target for ${summaryBudget.topicCount} topics; expand beyond it when coverage needs more space.`,
              `TEMPORAL_DEFECTS_TO_REMOVE: ${temporalDefects.join(", ")}`,
              `REJECTED_PREVIEW:\n${String(bestText || "").trim()}`,
              "Return exactly these headings: # Whole Meeting Summary, ## Top Newsworthy Developments, ## Why It Matters, ## Watch Next.",
              "CHUNK_SUMMARIES:",
              chunkSource,
              "LLM_GENERATED_AGENDA_COVERAGE_BULLET_BANK:",
              coverageBulletBank || "(none)",
              "RANKED_NEWS_CANDIDATES:",
              (Array.isArray(priorityItems) ? priorityItems : [])
                .map((it, idx) => `${idx + 1}. [${it.index}] ${it.heading}`)
                .join("\n") || "(none)",
              "AGENDA_COVERAGE_CHECKLIST:",
              formatAgendaCoveragePlan(agendaCoveragePlan) || "(no ranked agenda-section topics)",
              SUMMARY_TIME_MODE === "upcoming"
                ? "FINAL REMINDER: the meeting has not happened. Use scheduled/proposed/will consider/staff recommend; never use completed-meeting verbs for the governing body."
                : "FINAL REMINDER: preserve source-supported status and attribution.",
            ].join("\n\n"),
          },
        ],
        { numPredict: summaryBudget.numPredict },
      );
      const repairedDraft = normalizeRequiredSummaryHeadings(String(repairedRaw || "").trim());
      const repairedTemporalDefects = previewTemporalDefects(repairedDraft);
      const repairedNumericDefects = unsupportedNumericTokens(repairedDraft, numericGroundingSource);
      const repairedBodyDefects = governingBodyDefects(repairedDraft, bodyLabel, chunkSource);
      const repairedFinancialAudit = await auditFinancialClaim({
        ask,
        sourceText: numericGroundingSource,
        candidateText: repairedDraft,
        context: "Upcoming whole-meeting preview temporal repair; preserve financial category, certainty, attribution, and decision status.",
      });
      const coverageAudit = await auditFinalChunkCoverage({
        chunks: chunksArtifact?.chunks || [],
        priorityItems,
        agendaCoveragePlan,
        summaryMd: repairedDraft,
      });
      const repairedReviews = [];
      for (let reviewIndex = 0; reviewIndex < 3; reviewIndex += 1) {
        repairedReviews.push(await ask(
          [
            { role: "system", content: "You are a strict semantic verifier for civic agenda previews. Judge only against the supplied sources." },
            {
              role: "user",
              content: buildFinalScorePrompt({
                chunkSource,
                summaryMd: repairedDraft,
                bodyLabel,
                jurisdiction,
                meetingDateIso,
                meetingDateLong,
                priorityItems,
                agendaCoveragePlan,
              }),
            },
          ],
          { numPredict: 360 },
        ));
      }
      const repairedReviewScores = repairedReviews.map(parseScore).sort((a, b) => a - b);
      const repairedVerifierScore = repairedReviewScores[Math.floor(repairedReviewScores.length / 2)] || 0;
      const repairedReview = repairedReviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n");
      const completenessPenalty = hasCompleteRequiredSections(repairedDraft) ? 0 : 0.4;
      const stylePenalty = synthesisPenalty(repairedDraft);
      const temporalPenalty = repairedTemporalDefects.length ? 0.6 : 0;
      const bodyPenalty = repairedBodyDefects.length ? 0.6 : 0;
      const numericPenalty = repairedNumericDefects.length ? 0.6 : 0;
      const coveragePenalty = coverageAudit.missing.length ? 1 : 0;
      const financialPenalty = repairedFinancialAudit.verdict === "PASS" ? 0 : 0.7;
      const repairedScore = Math.max(0, repairedVerifierScore - completenessPenalty - stylePenalty - temporalPenalty - bodyPenalty - numericPenalty - coveragePenalty - financialPenalty);
      const diagnostics = [
        `temporal_repair_attempt=${temporalRepairAttempt}`,
        `verifier=${repairedVerifierScore.toFixed(3)}`,
        `temporal_penalty=${temporalPenalty.toFixed(3)}`,
        `numeric_penalty=${numericPenalty.toFixed(3)}`,
        `financial_penalty=${financialPenalty.toFixed(3)}`,
        `coverage_penalty=${coveragePenalty.toFixed(3)}`,
        `score=${repairedScore.toFixed(3)}`,
      ].join(" ");
      log(`[meeting-summary][temporal-repair] ${diagnostics}`);
      const repairedIsClean = repairedTemporalDefects.length === 0
        && repairedNumericDefects.length === 0
        && repairedBodyDefects.length === 0
        && coverageAudit.missing.length === 0
        && repairedFinancialAudit.verdict === "PASS";
      if (repairedIsClean || repairedScore > bestScore) {
        bestText = repairedDraft;
        bestScore = repairedScore;
        bestReview = repairedReview;
        bestDiagnostics = diagnostics;
        bestFinancialAudit = repairedFinancialAudit;
      }
      if (repairedScore >= PASS_THRESHOLD
        && repairedTemporalDefects.length === 0
        && repairedNumericDefects.length === 0
        && repairedBodyDefects.length === 0
        && coverageAudit.missing.length === 0
        && repairedFinancialAudit.verdict === "PASS") {
        break;
      }
    }
  }

  const qualityCoverageAudit = { missing: [...bestCoverageMissing] };
  let rejectedQualityDraft = String(bestText || "").trim();
  let rejectedQualityReview = String(bestReview || "").trim();
  const qualityDefects = () => [
    ...(SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(bestText) : []),
    ...unsupportedNumericTokens(bestText, numericGroundingSource),
    ...governingBodyDefects(bestText, bodyLabel, chunkSource),
    ...(qualityCoverageAudit.missing || []).map((chunkId) => `missing ${chunkId}`),
    ...(bestFinancialAudit?.verdict === "PASS" ? [] : ["financial claim audit failed"]),
  ];
  const qualityGateNeedsRepair = bestScore < PASS_THRESHOLD || qualityDefects().length;
  if (qualityGateNeedsRepair) {
    for (let qualityRepairAttempt = 1; qualityRepairAttempt <= 3; qualityRepairAttempt += 1) {
      const defects = qualityDefects();
      const repairApproach = [
        "Source-audit retry: check each reviewer finding against its cited chunk, correct unsupported status, attribution, and causal links, and preserve every separately grounded topic.",
        "Fresh chronology pass: rebuild from the source chunks in order. Pair each action, event, and outcome with its own evidence, and do not carry forward rejected framing.",
        "Conservative final pass: remove only claims that cannot be paired with the supplied sources while retaining every other grounded event and whole-meeting coverage.",
      ][qualityRepairAttempt - 1];
      const repairedRaw = await ask(
        [
          { role: "system", content: "Write a fresh, complete, source-grounded civic meeting summary. Return markdown only." },
          {
            role: "user",
            content: [
              `Quality repair attempt ${qualityRepairAttempt}. ${repairApproach}`,
              "Start from the supplied chunk summaries and write a complete whole-meeting summary.",
              "Preserve the exact four required headings and cover at least one substantive topic from every supplied chunk that contains substantive material, including the first and last chunks.",
              SUMMARY_TIME_MODE === "upcoming"
                ? "This is an upcoming preview. Use scheduled/proposed/future wording; never say the governing body reviewed, considered, approved, adopted, voted, directed, received, confirmed, or discussed an upcoming item. In particular, do not write that the Board approved an item; say the agenda lists a proposal the Board will consider. Do not repeat the meeting date or describe call to order, minutes confirmation, public forum, or adjournment as completed events."
                : "This is a recap. Preserve source-supported decision status and attribution.",
              "Use only facts and numeric tokens present in the supplied chunks or ranked candidates. Omit unsupported numbers rather than guessing.",
              "Omit financial figures and disputed historical details unless they are essential, directly supported, and clearly attributed.",
              `Write one concise bullet for each numbered topic in AGENDA_COVERAGE_CHECKLIST and include each substantive chronology phase. Use about ${summaryBudget.wordBudget} words as a working target for ${summaryBudget.topicCount} topics; expand beyond it when coverage needs more space.`,
              `REPAIR_DEFECTS: ${defects.join(", ") || "low quality score"}`,
              `PRIOR_REJECTED_RECAP:\n${rejectedQualityDraft || "(no prior recap)"}`,
              `SEMANTIC_REVIEW_FINDINGS_TO_CHECK_AGAINST_THE_CHUNKS:\n${rejectedQualityReview.slice(0, 6000) || "(no semantic reviewer feedback)"}`,
              "Return exactly these headings: # Whole Meeting Summary, ## Top Newsworthy Developments, ## Why It Matters, ## Watch Next.",
              "CHUNK_SUMMARIES:",
              chunkSource,
              "LLM_GENERATED_AGENDA_COVERAGE_BULLET_BANK:",
              coverageBulletBank || "(none)",
              "RANKED_NEWS_CANDIDATES:",
              (Array.isArray(priorityItems) ? priorityItems : [])
                .map((it, idx) => `${idx + 1}. [${it.index}] ${it.heading}`)
                .join("\n") || "(none)",
              "AGENDA_COVERAGE_CHECKLIST:",
              formatAgendaCoveragePlan(agendaCoveragePlan) || "(no ranked agenda-section topics)",
              SUMMARY_TIME_MODE === "upcoming"
                ? "FINAL REMINDER: the meeting has not happened. Use scheduled/proposed/will consider/staff recommend; never use completed-meeting verbs for the governing body."
                : "FINAL REMINDER: preserve source-supported status and attribution.",
            ].join("\n\n"),
          },
        ],
        { numPredict: summaryBudget.numPredict },
      );
      const repairedDraft = normalizeRequiredSummaryHeadings(String(repairedRaw || "").trim());
      const repairedCoverageAudit = await auditFinalChunkCoverage({
        chunks: chunksArtifact?.chunks || [],
        priorityItems,
        agendaCoveragePlan,
        summaryMd: repairedDraft,
      });
      const repairedTemporalDefects = SUMMARY_TIME_MODE === "upcoming" ? previewTemporalDefects(repairedDraft) : [];
      const repairedNumericDefects = unsupportedNumericTokens(repairedDraft, numericGroundingSource);
      const repairedBodyDefects = governingBodyDefects(repairedDraft, bodyLabel, chunkSource);
      const repairedFinancialAudit = await auditFinancialClaim({
        ask,
        sourceText: numericGroundingSource,
        candidateText: repairedDraft,
        context: "Whole-meeting quality repair; preserve financial category, certainty, attribution, and decision status.",
      });
      const repairedReviews = [];
      for (let reviewIndex = 0; reviewIndex < 3; reviewIndex += 1) {
        repairedReviews.push(await ask(
          [
            { role: "system", content: "You are a strict semantic verifier for civic meeting summaries. Judge only against the supplied sources." },
            {
              role: "user",
              content: buildFinalScorePrompt({
                chunkSource,
                summaryMd: repairedDraft,
                bodyLabel,
                jurisdiction,
                meetingDateIso,
                meetingDateLong,
                priorityItems,
                agendaCoveragePlan,
              }),
            },
          ],
          { numPredict: 360 },
        ));
      }
      const repairedReviewScores = repairedReviews.map(parseScore).sort((a, b) => a - b);
      const repairedVerifierScore = repairedReviewScores[Math.floor(repairedReviewScores.length / 2)] || 0;
      const repairedReview = repairedReviews.map((value, index) => `REVIEW_${index + 1}:\n${value}`).join("\n\n");
      rejectedQualityDraft = repairedDraft;
      rejectedQualityReview = repairedReview;
      const repairedPenalty = (hasCompleteRequiredSections(repairedDraft) ? 0 : 0.4)
        + synthesisPenalty(repairedDraft)
        + (repairedTemporalDefects.length ? 0.6 : 0)
        + (repairedBodyDefects.length ? 0.6 : 0)
        + (repairedNumericDefects.length ? 0.6 : 0)
        + (repairedCoverageAudit.missing.length ? 1 : 0)
        + (repairedFinancialAudit.verdict === "PASS" ? 0 : 0.7);
      const repairedScore = Math.max(0, repairedVerifierScore - repairedPenalty);
      log(`[meeting-summary][quality-repair] attempt=${qualityRepairAttempt} verifier=${repairedVerifierScore.toFixed(3)} score=${repairedScore.toFixed(3)} missing_coverage_sources=${repairedCoverageAudit.missing.join(",") || "(none)"}`);
      const repairedIsClean = repairedTemporalDefects.length === 0
        && repairedNumericDefects.length === 0
        && repairedBodyDefects.length === 0
        && repairedCoverageAudit.missing.length === 0
        && repairedFinancialAudit.verdict === "PASS";
      if (repairedIsClean || repairedScore > bestScore) {
        bestText = repairedDraft;
        bestScore = repairedScore;
        bestReview = repairedReview;
        bestDiagnostics = `quality_repair_attempt=${qualityRepairAttempt} score=${repairedScore.toFixed(3)}`;
        bestFinancialAudit = repairedFinancialAudit;
        qualityCoverageAudit.missing = repairedCoverageAudit.missing;
      }
      if (repairedScore >= PASS_THRESHOLD
        && repairedTemporalDefects.length === 0
        && repairedNumericDefects.length === 0
        && repairedBodyDefects.length === 0
        && repairedCoverageAudit.missing.length === 0
        && repairedFinancialAudit.verdict === "PASS") {
        break;
      }
    }
  }

  if (SUMMARY_TIME_MODE === "upcoming") {
    const defects = previewTemporalDefects(bestText);
    if (defects.length) {
      throw new Error(`meeting summary retryable: upcoming preview contains completed-meeting claims: ${defects.join(", ")}`);
    }
  }
  const unsupported = unsupportedNumericTokens(bestText, numericGroundingSource);
  if (unsupported.length) {
    throw new Error(`meeting summary retryable: unsupported numeric claims: ${unsupported.join(", ")}`);
  }
  const bodyDefects = governingBodyDefects(bestText, bodyLabel, chunkSource);
  if (bodyDefects.length) {
    throw new Error(`meeting summary retryable: incorrect governing body attribution for "${bodyLabel}": ${bodyDefects.join(", ")}`);
  }
  if (containsFinancialClaimText(bestText) && (!bestFinancialAudit || bestFinancialAudit.verdict !== "PASS")) {
    throw new Error(`meeting summary retryable: financial claim requires source-faithful qualification: ${bestFinancialAudit?.feedback || "audit unavailable"}`);
  }
  if (!bestText || bestScore < PASS_THRESHOLD) {
    throw new Error(`meeting summary retryable: Qwen synthesis score ${Number(bestScore || 0).toFixed(3)} below publish threshold ${PASS_THRESHOLD.toFixed(2)} diagnostics=${bestDiagnostics} feedback=${String(bestReview || "").replace(/\s+/gu, " ").trim()}`);
  }

  return {
    markdown: bestText,
    score: Number(bestScore.toFixed(3)),
    verifierFeedback: bestReview,
  };
}

export async function summarizeWholeMeetingArtifacts({
  transcriptDirArg,
  prefixArg = "auto",
  focusArg = "",
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const focusText = String(focusArg || "").trim();
  if (!transcriptDirArg) {
    throw new Error(usage());
  }

  const transcriptDir = resolvePathFromRoot(transcriptDirArg);
  ensureDir(transcriptDir);

  const { summaryPath, resolvedPrefix } = pickAgendaSummaryArtifact(transcriptDir, prefixArg);
  const outChunksPya = path.join(transcriptDir, `${resolvedPrefix}.meeting-summary.chunks.pya`);
  const outMd = path.join(transcriptDir, `${resolvedPrefix}.meeting-summary.md`);
  const outSummaryPya = path.join(transcriptDir, `${resolvedPrefix}.meeting-summary.pya`);
  const meetingDate = deriveMeetingDateFromTranscriptDir(transcriptDir);
  const meetingContext = deriveMeetingContext(transcriptDir);

  log(`[meeting-summary] source agenda summary: ${summaryPath}`);
  log(`[llm] ollama host: ${RESOLVED_OLLAMA_HOST}`);
  log(`[meeting-summary] output chunks: ${outChunksPya}`);
  log(`[meeting-summary] output md: ${outMd}`);
  log(`[meeting-summary] output pya: ${outSummaryPya}`);

  const sourceObj = await readPyaMapArtifact(summaryPath, AGENDA_SUMMARY_ROOT);
  if (String(sourceObj?.["schema version"] || "") !== "agenda_summary_v1") {
    throw new Error(`invalid canonical agenda summary schema: ${summaryPath}`);
  }
  const sections = (() => {
    if (Array.isArray(sourceObj?.sections)) return sourceObj.sections;
    const raw = String(sourceObj?.sections || "").trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      if (typeof parsed === "string") {
        const reparsed = JSON.parse(parsed);
        return Array.isArray(reparsed) ? reparsed : [];
      }
    } catch {
      return [];
    }
    return [];
  })();
  if (!sections.length) {
    throw new Error(`invalid canonical agenda summary (missing sections): ${summaryPath}`);
  }

  const stageABuilt = buildChunkUnitsFromSections(sections);
  const priorityItems = buildNewsPriorityItems(sections, 8);
  validateChunkCoverage(stageABuilt.units, sections.length);
  const chunkSummaries = await synthesizeChunkSummaries({
    units: stageABuilt.units,
    focus: focusText,
    meetingDateIso: meetingDate.iso,
    meetingDateLong: meetingDate.long,
    bodyLabel: meetingContext.bodyLabel,
    jurisdiction: meetingContext.jurisdiction,
    log,
  });
  const chunksArtifact = {
    "schema version": "meeting_summary_chunks_v1",
    "source agenda summary": summaryPath,
    "transcript dir": transcriptDir,
    prefix: resolvedPrefix,
    focus: focusText,
    "generated time": nowIso(),
    "source sections total": sections.length,
    chunks: chunkSummaries,
  };
  validateMeetingSummaryChunksStrict(chunksArtifact);
  writePyaMapArtifact(outChunksPya, MEETING_SUMMARY_CHUNKS_ROOT, chunksArtifact);

  const stageB = await synthesizeFinalMeetingSummary({
    chunksArtifact,
    focus: focusText,
    meetingDateIso: meetingDate.iso,
    meetingDateLong: meetingDate.long,
    bodyLabel: meetingContext.bodyLabel,
    jurisdiction: meetingContext.jurisdiction,
    priorityItems,
    log,
  });
  fs.writeFileSync(outMd, `${String(stageB.markdown || "").trim()}\n`, "utf8");

  const meetingSummaryArtifact = {
    "schema version": "meeting_summary_v1",
    "source meeting summary chunks": outChunksPya,
    focus: focusText,
    score: stageB.score,
    "generated time": nowIso(),
    headings: extractHeadings(stageB.markdown),
    markdown: String(stageB.markdown || "").trim(),
    "verifier feedback": stageB.verifierFeedback,
    "chunk count": chunkSummaries.length,
  };
  validateMeetingSummaryArtifactStrict(meetingSummaryArtifact, chunksArtifact);
  writePyaMapArtifact(outSummaryPya, MEETING_SUMMARY_ROOT, meetingSummaryArtifact);

  log(`[meeting-summary] stage-a chunks: ${chunkSummaries.length}`);
  log(`[meeting-summary] stage-a target bytes: ${stageABuilt.safeTarget}`);
  log(`[meeting-summary] stage-a hard max bytes: ${stageABuilt.safeHardMax}`);
  for (const chunk of chunkSummaries) {
    log(
      `[meeting-summary] chunk ${chunk["chunk id"]}: sections=${chunk["section start index"]}-${chunk["section end index"]} count=${chunk["source section count"]} bytes=${chunk["source byte count"]}`,
    );
  }
  log(`[meeting-summary] score: ${stageB.score.toFixed(3)}`);
  log(`[meeting-summary] wrote: ${outChunksPya}`);
  log(`[meeting-summary] wrote: ${outMd}`);
  log(`[meeting-summary] wrote: ${outSummaryPya}`);
  return { outChunksPya, outMd, outSummaryPya, score: stageB.score, chunkCount: chunkSummaries.length };
}
