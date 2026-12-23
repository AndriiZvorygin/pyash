#!/usr/bin/env node
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

import { interpret } from "../program/bridge/index.mjs";
import { remember, doRemember } from "../program/remember/index.mjs";
import { mind_to_name_text } from "../program/verbs/mind/mind.mjs";
import {
  ensureAgentDirs,
  ensureSessionFileAtPath,
  listSessionFiles,
  readSessionMessages
} from "../program/agent/session.mjs";
import {
  acceptCodingDuty,
  addCodingDutyMessage,
  claimCodingDutyMessage,
  codingDutyOwner,
  codingDutyView,
  completeCodingDutyMessage,
  createCodingDuty,
  dutyWorkerTokenMatches,
  failCodingDutyMessage,
  heartbeatCodingDuty,
  listCodingDuties,
  parseDutyWorkerHomeAccess,
  parseDutyWorkerTokens,
  parseDutyWorkerUsers,
  parseDutyWebUsers,
  publicCodingDutyMessage,
  publicDutyWorker,
  recordCodingDutyToolEvent,
  claimCodingDutyMessagesAtBoundary,
  readCodingDuty,
  readDutySessionText,
  setCodingDutyPermission
} from "../program/agent/coding_duty.mjs";
import { resolveConfigText } from "../program/configure/env.mjs";
import { createGpuHousekeeperAdapter } from "../program/runtime/gpu/housekeeper_adapter.mjs";
import { queueDepth } from "../program/runtime/gpu/queue.mjs";
import { readGpuHandleStatus } from "../program/runtime/gpu/handle_status.mjs";
import { DEFAULT_GPU_HOUSEKEEPER_URL } from "../program/runtime/gpu/managed-ollama.mjs";
import { resolveTextModel } from "../program/runtime/gpu/text-model.mjs";
import {
  buildRuntime,
  serializeResult,
  toolListFromSchemas
} from "./pyash_mcp_server.mjs";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;
const DEFAULT_TOOLS_MAP = "agent tools";
const MAX_CHAT_BYTES = 64 * 1024;
const MAX_JOB_BYTES = 2 * 1024 * 1024;
const MAX_DUTY_BYTES = 5 * 1024 * 1024;
const DUTY_WORKER_TTL_MS = 45000;
const SAFE_JOB_INTENTS = new Map([
  ["draw", "comfyui-draw"],
  ["hear", "comfyui-hear"]
]);
const PUBLIC_TOOL_WORDS = new Set([
  "search",
  "download",
  "read",
  "read markdown",
  "list",
  "list files",
  "exists"
]);
const markdown = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  typographer: true
});
markdown.linkify.set({ fuzzyLink: false });

const WEB_SYSTEM_PROMPT = [
  "You are the Pyash private web assistant.",
  "Answer clearly and honestly, using the available Pyash tools when the user asks for current information, web research, downloads, or local artifacts.",
  "For web research, search first, cite the returned source URLs in your answer, and distinguish retrieved evidence from your own synthesis.",
  "When the user asks which model or settings are active, call the read-only runtime status tool be_status_as_wo_runtime first; do not use command or curl for runtime introspection.",
  "Never claim that a search, download, file read, image job, or transcription job succeeded unless the tool result proves it.",
  "Do not expose raw Pyash sentences, protocol call chains, or internal tool serialization. Translate tool failures into a concise plain-language explanation.",
  "For local files, use only paths provided by the user or confirmed by a tool result; do not assume the full development repository is mounted in this web workspace.",
  "Do not expose secrets, private configuration, arbitrary filesystem contents, or internal tool arguments.",
  "When a request would require an unsafe or unavailable action, explain the boundary and offer a safe next step."
].join("\n");

function readArgValue(args, name, fallback = "") {
  const idx = args.indexOf(name);
  if (idx === -1) return fallback;
  return String(args[idx + 1] ?? "").trim() || fallback;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  return {
    root: path.resolve(readArgValue(args, "--root", process.env.PYA_WEB_ROOT || process.cwd())),
    host: readArgValue(args, "--host", process.env.PYA_WEB_HOST || DEFAULT_HOST),
    port: Number(readArgValue(args, "--port", process.env.PYA_WEB_PORT || DEFAULT_PORT)),
    toolsMap: readArgValue(args, "--tools-map", DEFAULT_TOOLS_MAP),
    assets: path.resolve(readArgValue(args, "--assets", path.resolve(process.cwd(), "web")))
  };
}

export function assertWebBindSecurity(host, proxyToken) {
  const normalizedHost = String(host ?? "").trim().replace(/^\[|\]$/gu, "").toLowerCase();
  const loopback = normalizedHost === "localhost" || normalizedHost === "127.0.0.1" || normalizedHost === "::1";
  if (!loopback && !String(proxyToken ?? "").trim()) {
    throw new Error("PYA_WEB_PROXY_TOKEN is required when the web server binds outside loopback");
  }
}

function workerIdForRequest(req, tokens, requestedId = "") {
  const authorization = String(req.headers.authorization ?? "");
  const match = authorization.match(/^Bearer\s+(.+)$/iu);
  if (!match) return "";
  const wanted = String(requestedId ?? "").trim();
  if (wanted) {
    const expected = tokens.get(wanted);
    return expected && dutyWorkerTokenMatches(expected, match[1]) ? wanted : "";
  }
  for (const [workerId, expected] of tokens) {
    if (dutyWorkerTokenMatches(expected, match[1])) return workerId;
  }
  return "";
}

function dutyUserForRequest(req, proxyToken, webUsers) {
  if (!proxyToken) return "local";
  const suppliedToken = String(req.headers["x-pyash-proxy-token"] ?? "");
  if (!proxyToken || !dutyWorkerTokenMatches(proxyToken, suppliedToken)) return "";
  const loginId = String(req.headers["x-pyash-user"] ?? "").trim().toLowerCase();
  return webUsers.get(loginId) || "";
}

function normalizedWorkerRepositories(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const repositories = [];
  for (const entry of value) {
    const id = String(entry?.id ?? "").trim();
    const root = String(entry?.root ?? "").trim();
    if (!/^[a-zA-Z0-9._-]{1,80}$/u.test(id) || !root || seen.has(id)) continue;
    seen.add(id);
    repositories.push({
      id,
      root: path.resolve(root),
      label: String(entry?.label ?? id).trim().slice(0, 120) || id
    });
  }
  return repositories;
}

function normalizeSessionId(raw = "web") {
  const normalized = String(raw ?? "web")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return normalized || "web";
}

function normalizeModelId(raw = "") {
  return String(raw ?? "").trim().slice(0, 160);
}

function sessionIdFromFilename(filename = "") {
  const base = path.basename(String(filename), ".pya");
  return base.replace(/^\d{8}-/, "") || "web";
}

function jsonResponse(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function errorResponse(res, status, message, code = "request_failed", details = {}) {
  jsonResponse(res, status, { ok: false, error: { code, message, ...details } });
}

function setSecurityHeaders(res) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("content-security-policy", "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'");
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("request body is too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req, maxBytes) {
  const raw = await readBody(req, maxBytes);
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON object required");
    return value;
  } catch (error) {
    const next = new Error(`invalid JSON body: ${error.message}`);
    next.statusCode = 400;
    throw next;
  }
}

function publicToolName(name) {
  const words = String(name ?? "")
    .replace(/^be[_ ]/, "")
    .split(/[_ ]+/)
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
  return words.some((word, index) => {
    const phrase = words.slice(0, index + 1).join(" ");
    return PUBLIC_TOOL_WORDS.has(phrase) || PUBLIC_TOOL_WORDS.has(word);
  });
}

export function filterPublicTools(tools = []) {
  return tools.filter((entry) => publicToolName(entry?.name));
}

export function renderAssistantMarkdown(text = "") {
  return markdown.render(String(text ?? ""));
}

function renderDuty(duty) {
  if (!duty) return null;
  return {
    ...duty,
    messages: (duty.messages || []).map((message) => ({
      ...message,
      html: message.role === "assistant" ? renderAssistantMarkdown(message.text) : null
    }))
  };
}

export function buildChatSentence({
  message,
  root,
  agentHouse,
  session = "web",
  model = "",
  backend = "",
  host = ""
}) {
  return {
    mood: "do",
    be: "write",
    for: { name: "web assistant" },
    ob: { text: String(message ?? "").trim(), ...(model ? { model } : {}) },
    to: { name: "text" },
    with: { name: "agent tools" },
    fromtext: { name: `session name ${normalizeSessionId(session)}` },
    ...(backend ? { fromstate: { text: backend } } : {}),
    ...(host ? { from: { text: host } } : {}),
    at: { filename: path.resolve(agentHouse || path.join(root, "world", "house", "web-assistant")) }
  };
}

async function readWebSessions(sessionDir) {
  const files = await listSessionFiles(sessionDir);
  const grouped = new Map();
  for (const filename of files) {
    const id = sessionIdFromFilename(filename);
    const filePath = path.join(sessionDir, filename);
    let stat;
    let history;
    try {
      [stat, history] = await Promise.all([
        fs.stat(filePath),
        readSessionMessages({ sessionFile: filePath, historyWindow: 100 })
      ]);
    } catch {
      continue;
    }
    const prior = grouped.get(id);
    grouped.set(id, {
      id,
      updatedAt: new Date(Math.max(prior ? Date.parse(prior.updatedAt) : 0, stat.mtimeMs)).toISOString(),
      messageCount: (prior?.messageCount ?? 0) + history.messages.length,
      model: history.lastSystemModel ?? prior?.model ?? null
    });
  }
  return [...grouped.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

async function readWebSession(sessionDir, sessionId) {
  const wanted = normalizeSessionId(sessionId);
  const files = (await listSessionFiles(sessionDir)).filter((filename) => sessionIdFromFilename(filename) === wanted);
  const messages = [];
  let updatedAt = null;
  let model = null;
  for (const filename of files.sort()) {
    const filePath = path.join(sessionDir, filename);
    try {
      const [stat, history] = await Promise.all([
        fs.stat(filePath),
        readSessionMessages({ sessionFile: filePath, historyWindow: 100 })
      ]);
      messages.push(...history.messages);
      model = history.lastSystemModel ?? model;
      updatedAt = new Date(Math.max(updatedAt ? Date.parse(updatedAt) : 0, stat.mtimeMs)).toISOString();
    } catch {
      // Ignore a session file that disappears during a concurrent append.
    }
  }
  return {
    id: wanted,
    updatedAt,
    model,
    messages: messages.slice(-200).map((message) => ({
      ...message,
      html: message.role === "assistant" ? renderAssistantMarkdown(message.content) : null
    }))
  };
}

function configuredWebModels() {
  return String(process.env.PYA_WEB_MODELS ?? "")
    .split(",")
    .map(normalizeModelId)
    .filter(Boolean);
}

function normalizeBackendId(value) {
  const backend = String(value ?? "").trim().toLowerCase();
  return backend.includes("strata") ? "strata" : "ollama";
}

function modelTargetValue(backend, model) {
  return normalizeBackendId(backend) === "strata" ? `strata::${normalizeModelId(model)}` : normalizeModelId(model);
}

function modelTargetFromValue(value, fallbackBackend = "ollama") {
  const raw = normalizeModelId(value);
  if (raw.startsWith("strata::")) {
    return { value: raw, backend: "strata", model: raw.slice("strata::".length) };
  }
  return { value: raw, backend: normalizeBackendId(fallbackBackend), model: raw };
}

function modelOption({
  backend,
  model,
  host,
  available = true,
  ready = available,
  status = ready ? "ready" : "unavailable",
  etaSeconds = null,
  statusMessage = ""
}) {
  const target = modelTargetValue(backend, model);
  return {
    value: target,
    label: normalizeBackendId(backend) === "strata" ? `Strata: ${model}` : model,
    backend: normalizeBackendId(backend),
    model: normalizeModelId(model),
    host: String(host ?? "").trim(),
    available: Boolean(available),
    ready: Boolean(ready),
    status: String(status || (ready ? "ready" : "unavailable")),
    etaSeconds: etaSeconds == null || etaSeconds === ""
      ? null
      : Number.isFinite(Number(etaSeconds)) ? Math.max(0, Math.ceil(Number(etaSeconds))) : null,
    statusMessage: String(statusMessage || "").trim()
  };
}

function normalizeModelCatalog(catalog, { defaultBackend = "ollama", defaultModel = "" } = {}) {
  const rawOptions = Array.isArray(catalog?.modelOptions) ? catalog.modelOptions : [];
  const sourceModels = Array.isArray(catalog?.models) ? catalog.models : [];
  const options = rawOptions.length
    ? rawOptions.map((entry) => {
      if (typeof entry === "string") return modelOption({
        ...modelTargetFromValue(entry, defaultBackend),
        available: catalog?.available !== false,
        ready: catalog?.available !== false
      });
      const target = entry?.model
        ? { backend: entry?.backend ?? defaultBackend, model: entry.model }
        : modelTargetFromValue(entry?.value ?? "", entry?.backend ?? defaultBackend);
      return modelOption({
        backend: target.backend,
        model: target.model,
        host: entry?.host,
        available: entry?.available !== false,
        ready: entry?.ready ?? entry?.available !== false,
        status: entry?.status,
        etaSeconds: entry?.etaSeconds,
        statusMessage: entry?.statusMessage
      });
    }).filter((entry) => entry.model)
    : sourceModels.map((entry) => {
      const target = modelTargetFromValue(entry, defaultBackend);
      return modelOption({
        ...target,
        available: catalog?.available !== false,
        ready: catalog?.available !== false
      });
    }).filter((entry) => entry.model);
  const deduped = [...new Map(options.map((entry) => [entry.value, entry])).values()];
  return {
    ...catalog,
    models: deduped.map((entry) => entry.value),
    modelOptions: deduped
  };
}

async function fetchOllamaModels(defaultModel) {
  const configured = configuredWebModels();
  const housekeeperUrl = webGpuHousekeeperUrl();
  const host = String(
    resolveConfigText("ollama host")
      || process.env.OLLAMA_HOST
      || process.env.OLLAMA_BASE_URL
      || "http://localhost:11434"
  ).replace(/\/$/u, "");
  try {
    const payload = await createGpuHousekeeperAdapter({ baseUrl: housekeeperUrl })
      .getOllamaModels({ timeoutMs: 4000 });
    const installed = (Array.isArray(payload?.models) ? payload.models : [])
      .map((entry) => normalizeModelId(typeof entry === "string" ? entry : entry?.name ?? entry?.model))
      .filter(Boolean);
    const allowed = configured.length ? installed.filter((name) => configured.includes(name)) : installed;
    const available = payload?.available !== false && allowed.length > 0;
    return {
      host,
      available,
      ready: available,
      status: available ? "ready" : "unavailable",
      models: allowed.length ? allowed : (configured.length ? configured : [defaultModel]),
      error: payload?.error || (allowed.length ? null : "no configured web models are installed on the GPU Housekeeper")
    };
  } catch (error) {
    return {
      host,
      available: false,
      ready: false,
      status: "unavailable",
      models: configured.length ? configured : [defaultModel],
      error: `GPU Housekeeper model catalog unavailable: ${String(error?.message ?? error)}`
    };
  }
}

function webGpuHousekeeperUrl() {
  return String(
    process.env.PYA_GPU_HOUSEKEEPER_URL
      || resolveConfigText("gpu housekeeper url")
      || DEFAULT_GPU_HOUSEKEEPER_URL
  ).replace(/\/+$/u, "");
}

async function fetchStrataModels() {
  try {
    const payload = await createGpuHousekeeperAdapter({ baseUrl: webGpuHousekeeperUrl() })
      .getStrataModels({ timeoutMs: 5000 });
    return {
      available: payload?.available === true,
      models: Array.isArray(payload?.models) ? payload.models : [],
      runtime: payload?.runtime ?? null,
      error: payload?.error || null
    };
  } catch (error) {
    return {
      available: false,
      models: [],
      runtime: null,
      error: `GPU Housekeeper runtime status unavailable: ${String(error?.message ?? error)}`
    };
  }
}

export async function fetchWebModels(defaultModel, defaultBackend = "ollama") {
  const [ollama, strata] = await Promise.all([
    fetchOllamaModels(defaultBackend === "ollama" ? defaultModel : ""),
    fetchStrataModels()
  ]);
  const strataRuntimeStatus = String(strata.runtime?.status ?? "").toLowerCase();
  const strataLoading = ["starting", "loading", "initializing"].includes(strataRuntimeStatus);
  const strataModels = strata.models.map((entry) => {
    const model = normalizeModelId(typeof entry === "string" ? entry : entry?.name ?? entry?.id ?? entry?.model);
    return modelOption({
      backend: "strata",
      model,
      available: strata.available,
      ready: strata.available,
      status: strata.available ? "ready" : strataLoading ? "loading" : "unavailable",
      statusMessage: strata.available
        ? "Available through the GPU Housekeeper queue; model loading is managed on submission"
        : (strata.error || strata.runtime?.message || "Strata model is unavailable in the GPU Housekeeper catalog")
    });
  }).filter((entry) => entry.model);
  const modelOptions = [
    ...(ollama.models || []).filter(Boolean).map((model) => modelOption({
      backend: "ollama",
      model,
      host: ollama.host,
      available: ollama.available
    })),
    ...strataModels
  ];
  return {
    available: ollama.available || strata.available,
    models: modelOptions.map((entry) => entry.value),
    modelOptions,
    errors: {
      ollama: ollama.error ?? null,
      strata: strata.available ? null : (strata.error || strata.runtime?.message || "Strata model catalog is unavailable in the GPU Housekeeper")
    }
  };
}

function extractUrls(events = []) {
  const urls = new Set();
  for (const event of events) {
    const text = String(event?.toolText ?? "");
    for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
      urls.add(match[0].replace(/[.,;:]+$/, ""));
    }
  }
  return [...urls].slice(0, 20);
}

export function validateMediaJobRequest(body = {}) {
  const intent = String(body.intent ?? "").trim().toLowerCase();
  const expectedKind = SAFE_JOB_INTENTS.get(intent);
  if (!expectedKind) {
    return { ok: false, message: "only draw and hear jobs are available through the private web gateway" };
  }
  const jobSpec = body.jobSpec;
  if (!jobSpec || typeof jobSpec !== "object" || Array.isArray(jobSpec)) {
    return { ok: false, message: "jobSpec must be a JSON object" };
  }
  if (String(jobSpec.kind ?? "").trim() !== expectedKind) {
    return { ok: false, message: `jobSpec.kind must be ${expectedKind}` };
  }
  const serialized = JSON.stringify(jobSpec);
  if (/\b(command|shell|exec|javascript|writeFile|unlink)\b/i.test(serialized)) {
    return { ok: false, message: "jobSpec contains a forbidden execution field" };
  }
  const profileName = String(body.profileName ?? jobSpec.profileName ?? jobSpec.workflow ?? intent).trim();
  if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(profileName)) {
    return { ok: false, message: "profileName contains unsupported characters" };
  }
  return { ok: true, intent, expectedKind, jobSpec, profileName };
}

function buildGpuJobSentence({ intent, jobSpec, profileName, handleId }) {
  return {
    mood: "do",
    su: { name: handleId },
    be: `gpu ${intent}`,
    ob: { text: JSON.stringify(jobSpec) },
    to: { name: profileName },
    for: { name: "web assistant" },
    vyah: { ve: { type: "name", values: ["start", "future"] } }
  };
}

function newHandleId(intent) {
  const seed = `${intent}:${Date.now()}:${crypto.randomUUID()}`;
  return `web-${intent}-${crypto.createHash("sha1").update(seed).digest("hex").slice(0, 16)}`;
}

function statusFromResult(result, handleId) {
  const serialized = serializeResult(result);
  return {
    handleId: result?.su?.name || handleId,
    text: serialized.text,
    sentence: serialized.sentence
  };
}

function makeMutex() {
  let tail = Promise.resolve();
  return (work) => {
    const next = tail.then(work, work);
    tail = next.catch(() => undefined);
    return next;
  };
}

async function serveStatic(res, assets, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
  if (!relative || relative.includes("..") || relative.includes("\\")) {
    errorResponse(res, 404, "not found", "not_found");
    return;
  }
  const target = path.resolve(assets, relative);
  const relativeTarget = path.relative(assets, target);
  if (relativeTarget.startsWith("..") || path.isAbsolute(relativeTarget)) {
    errorResponse(res, 404, "not found", "not_found");
    return;
  }
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8"
  };
  try {
    const body = await fs.readFile(target);
    res.writeHead(200, {
      "content-type": contentTypes[path.extname(target)] || "application/octet-stream",
      "cache-control": "no-cache",
      "content-length": body.length
    });
    res.end(body);
  } catch (error) {
    errorResponse(res, error?.code === "ENOENT" ? 404 : 500, "not found", "not_found");
  }
}

export async function createWebServer({
  root = process.cwd(),
  assets = path.resolve(process.cwd(), "web"),
  toolsMap = DEFAULT_TOOLS_MAP,
  runtime: providedRuntime = null,
  interpretFn = interpret,
  mindFn = mind_to_name_text,
  readStatusFn = readGpuHandleStatus,
  queueDepthFn = queueDepth,
  modelsFn = null,
  proxyToken = process.env.PYA_WEB_PROXY_TOKEN ?? "",
  webUsers: configuredWebUsers = process.env.PYA_WEB_AUTH_USERS ?? "",
  defaultWebUser = process.env.PYA_WEB_DEFAULT_USER ?? "local",
  workerTokens = process.env.PYA_DUTY_WORKER_TOKENS ?? "",
  workerUsers = process.env.PYA_DUTY_WORKER_USERS ?? "",
  workerHomeAccess = process.env.PYA_DUTY_WORKER_HOME_ACCESS ?? ""
} = {}) {
  const resolvedRoot = path.resolve(root);
  const runtime = providedRuntime || await buildRuntime({ root: resolvedRoot, toolsMap });
  const agentHouse = path.join(resolvedRoot, "world", "house", "web-assistant");
  await ensureAgentDirs(agentHouse);
  const defaultWorkspaceDir = path.join(agentHouse, "workspace");
  await fs.mkdir(defaultWorkspaceDir, { recursive: true });
  const configuredMind = remember("mind model");
  const configuredMindBackend = remember("mind backend");
  const model = String(process.env.PYA_WEB_MODEL ?? configuredMind?.as?.name ?? resolveTextModel()).trim();
  const backend = normalizeBackendId(
    process.env.PYA_WEB_BACKEND
      || configuredMindBackend?.ob?.name
      || configuredMindBackend?.ob?.text
      || "ollama"
  );
  const webSystemPrompt = [
    WEB_SYSTEM_PROMPT,
    "Use only the private workspace assigned to this authenticated user for downloaded or processed files.",
    "Keep temporary inputs and derived outputs under that workspace; do not assume unrelated repository paths are available."
  ].join("\n");
  doRemember({
    mood: "ya",
    su: { name: "web assistant" },
    be: "mind",
    as: { name: model },
    fromtext: { text: webSystemPrompt }
  });

  const publicTools = filterPublicTools(runtime.tools || toolListFromSchemas([]));
  const runExclusive = makeMutex();
  const dutyExclusive = makeMutex();
  const dutyWorldRoot = path.join(resolvedRoot, "world");
  const dutyWorkerTokens = parseDutyWorkerTokens(workerTokens);
  const dutyWorkerUsers = parseDutyWorkerUsers(workerUsers);
  const dutyWorkerHomeAccess = parseDutyWorkerHomeAccess(workerHomeAccess);
  const webUsers = parseDutyWebUsers(configuredWebUsers);
  const dutyWorkers = new Map();
  let modelCatalog = null;
  let modelCatalogAt = 0;

  function activeDutyWorker(workerId) {
    const worker = dutyWorkers.get(workerId);
    return worker && Date.now() - Date.parse(worker.lastSeen) <= DUTY_WORKER_TTL_MS ? worker : null;
  }

  async function userContext(userId) {
    const userHouse = userId === "local" || userId === defaultWebUser
      ? agentHouse
      : path.join(agentHouse, "users", userId);
    await ensureAgentDirs(userHouse);
    const workspaceDir = path.join(userHouse, "workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    return { agentHouse: userHouse, workspaceDir, sessionDir: path.join(userHouse, "session") };
  }

  function configureWebMind(workspaceDir) {
    doRemember({
      mood: "ya",
      su: { name: "web assistant" },
      be: "mind",
      as: { name: model },
      fromtext: { text: [webSystemPrompt, `Private user workspace: ${workspaceDir}.`].join("\n") }
    });
  }

  async function getModelCatalog({ force = false } = {}) {
    if (!force && modelCatalog && Date.now() - modelCatalogAt < 30000) return modelCatalog;
    const discovered = modelsFn
      ? await modelsFn(model)
      : await fetchWebModels(model, backend);
    modelCatalog = normalizeModelCatalog(discovered, { defaultBackend: backend, defaultModel: model });
    modelCatalogAt = Date.now();
    return modelCatalog;
  }

  async function handleRequest(req, res) {
    setSecurityHeaders(res);
    const requestUrl = new URL(req.url || "/", "http://pyash.local");
    const pathname = requestUrl.pathname;
    try {
      if (req.method === "GET" && pathname === "/healthz") {
        jsonResponse(res, 200, { ok: true, service: "pyash-web", model });
        return;
      }
      const isWorkerRequest = pathname.startsWith("/api/duty-workers/");
      const ownerId = isWorkerRequest ? "" : dutyUserForRequest(req, proxyToken, webUsers);
      if (pathname.startsWith("/api/") && !isWorkerRequest && !ownerId) {
        errorResponse(res, 401, "authenticated user identity is unavailable", "duty_user_unauthorized");
        return;
      }
      if (req.method === "GET" && pathname === "/api/tools") {
        jsonResponse(res, 200, { ok: true, tools: publicTools });
        return;
      }
      if (req.method === "GET" && pathname === "/api/models") {
        const catalog = await getModelCatalog({ force: requestUrl.searchParams.get("refresh") === "1" });
        jsonResponse(res, 200, {
          ok: true,
          selected: modelTargetValue(backend, model),
          selectedModel: model,
          selectedBackend: backend,
          models: catalog.models,
          modelOptions: catalog.modelOptions,
          available: catalog.available,
          error: catalog.error ?? null
        });
        return;
      }
      if (req.method === "GET" && pathname === "/api/duty-workers") {
        const workers = [...dutyWorkers.values()]
          .filter((worker) => activeDutyWorker(worker.id) && worker.ownerId === ownerId)
          .map(publicDutyWorker)
          .sort((left, right) => left.id.localeCompare(right.id));
        jsonResponse(res, 200, { ok: true, workers });
        return;
      }
      if (req.method === "GET" && pathname === "/api/duties") {
        jsonResponse(res, 200, { ok: true, duties: (await listCodingDuties(dutyWorldRoot, { ownerId })).map(renderDuty) });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duties") {
        const body = await readJsonBody(req, MAX_DUTY_BYTES);
        const title = String(body.title ?? "").trim();
        const initialMessage = String(body.initialMessage ?? "").trim();
        if (!title || title.length > 160 || !initialMessage || initialMessage.length > 32000) {
          errorResponse(res, 400, "duty title and first instruction are required and must fit their limits", "invalid_duty");
          return;
        }
        const workerId = String(body.workerId ?? "").trim();
        const repositoryId = String(body.repositoryId ?? "").trim();
        const permissionScope = String(body.permissionScope ?? "project").trim().toLowerCase();
        const worker = activeDutyWorker(workerId);
        if (!worker || worker.ownerId !== ownerId) {
          errorResponse(res, 409, "selected worker is offline", "duty_worker_offline");
          return;
        }
        if (!worker.repositories.some((repository) => repository.id === repositoryId)) {
          errorResponse(res, 400, "selected directory is not available on that worker", "duty_directory_unavailable");
          return;
        }
        if (!worker.permissionScopes.includes(permissionScope)) {
          errorResponse(res, 400, "selected permission scope is unavailable on that worker", "duty_permission_unavailable");
          return;
        }
        const catalog = await getModelCatalog({ force: true });
        const requestedTarget = normalizeModelId(body.model) || modelTargetValue(backend, model);
        const selected = catalog.modelOptions.find((entry) => entry.value === requestedTarget)
          || catalog.modelOptions.find((entry) => entry.model === requestedTarget && entry.backend === backend);
        if (!selected) {
          errorResponse(res, 400, `model is not available: ${requestedTarget}`, "model_unavailable");
          return;
        }
        if (!selected.ready) {
          errorResponse(res, 409, `${selected.label} is not ready`, "model_not_ready", {
            model: selected.model,
            backend: selected.backend,
            status: selected.status,
            etaSeconds: selected.etaSeconds
          });
          return;
        }
        const target = selected;
        const dutyId = `duty-${crypto.randomUUID()}`;
        const dutyUserContext = await userContext(ownerId);
        const sessionFile = path.join(dutyUserContext.sessionDir, `${dutyId}.pya`);
        const dutyPrompt = [
          "You are the Pyash coding saddle working on one durable duty.",
          `Repository directory: ${repositoryId}.`,
          `Filesystem permission scope: ${permissionScope}.`,
          "Use only the configured repository tools and preserve the duty's session continuity.",
          "Do not claim that code changed unless a tool result confirms it.",
          "Before reporting a completed change, run an appropriate focused check and report the evidence."
        ].join("\n");
        await ensureSessionFileAtPath({
          sessionFile,
          sessionName: dutyId,
          systemPrompt: dutyPrompt,
          model: target.model
        });
        const task = await dutyExclusive(() => createCodingDuty(dutyWorldRoot, {
          id: dutyId,
          ownerId,
          title,
          initialMessage,
          workerId,
          repositoryId,
          permissionScope,
          model: target.model,
          backend: target.backend,
          host: target.host,
          sessionName: dutyId,
          sessionFile
        }));
        jsonResponse(res, 201, { ok: true, duty: renderDuty(codingDutyView(task)) });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duty-workers/heartbeat") {
        const body = await readJsonBody(req, 64 * 1024);
        const workerId = String(body.workerId ?? "").trim();
        const ownerId = dutyWorkerUsers.get(workerId);
        if (!workerIdForRequest(req, dutyWorkerTokens, workerId) || !ownerId) {
          errorResponse(res, 401, "worker authentication failed", "duty_worker_unauthorized");
          return;
        }
        const repositories = normalizedWorkerRepositories(body.repositories);
        if (!repositories.length) {
          errorResponse(res, 400, "worker must advertise at least one configured directory", "duty_worker_invalid");
          return;
        }
        const worker = {
          id: workerId,
          ownerId,
          label: String(body.label ?? workerId).trim().slice(0, 120) || workerId,
          repositories,
          permissionScopes: ["project", ...(dutyWorkerHomeAccess.has(workerId) ? ["home"] : [])],
          lastSeen: new Date().toISOString()
        };
        dutyWorkers.set(workerId, worker);
        if (body.dutyId && body.messageId && body.claimId) {
          await dutyExclusive(() => heartbeatCodingDuty(
            dutyWorldRoot,
            body.dutyId,
            workerId,
            body.messageId,
            body.claimId,
            { ownerId }
          ));
        }
        jsonResponse(res, 200, { ok: true, worker: publicDutyWorker(worker) });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duty-workers/claim") {
        const body = await readJsonBody(req, 64 * 1024);
        const workerId = String(body.workerId ?? "").trim();
        const ownerId = dutyWorkerUsers.get(workerId);
        if (!workerIdForRequest(req, dutyWorkerTokens, workerId) || !ownerId) {
          errorResponse(res, 401, "worker authentication failed", "duty_worker_unauthorized");
          return;
        }
        const worker = activeDutyWorker(workerId);
        if (!worker) {
          errorResponse(res, 409, "worker must heartbeat before claiming a duty", "duty_worker_offline");
          return;
        }
        worker.lastSeen = new Date().toISOString();
        const claimed = await dutyExclusive(() => claimCodingDutyMessage(dutyWorldRoot, workerId, {
          repositoryIds: worker.repositories.map((repository) => repository.id),
          ownerId
        }));
        if (!claimed) {
          jsonResponse(res, 200, { ok: true, assignment: null });
          return;
        }
        const duty = codingDutyView(claimed.task, { includeMessages: false });
        const assignedRepository = worker.repositories.find((entry) => entry.id === duty.repositoryId);
        if (!assignedRepository) {
          await dutyExclusive(() => failCodingDutyMessage(
            dutyWorldRoot,
            duty.id,
            workerId,
            claimed.message.id,
            claimed.task.workSpec.codingDuty.claim.claimId,
            "assigned directory is no longer configured",
            { retry: false, ownerId }
          ));
          errorResponse(res, 409, "assigned directory is no longer configured on this worker", "duty_directory_unavailable");
          return;
        }
        jsonResponse(res, 200, {
          ok: true,
          assignment: {
            duty,
            message: publicCodingDutyMessage(claimed.message),
            claimId: claimed.task.workSpec.codingDuty.claim.claimId,
            repositoryLabel: assignedRepository.label,
            sessionText: await readDutySessionText(claimed.task)
          }
        });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duty-workers/result") {
        const body = await readJsonBody(req, MAX_DUTY_BYTES);
        const workerId = String(body.workerId ?? "").trim();
        const ownerId = dutyWorkerUsers.get(workerId);
        if (!workerIdForRequest(req, dutyWorkerTokens, workerId) || !ownerId) {
          errorResponse(res, 401, "worker authentication failed", "duty_worker_unauthorized");
          return;
        }
        if (Buffer.byteLength(String(body.sessionText ?? ""), "utf8") > 4 * 1024 * 1024) {
          errorResponse(res, 413, "duty session exceeds the synchronization limit", "duty_session_too_large");
          return;
        }
        const duty = await dutyExclusive(async () => {
          return completeCodingDutyMessage(
            dutyWorldRoot,
            body.dutyId,
            workerId,
            body.messageId,
            body.claimId,
            body.text,
            { sessionText: body.sessionText, ownerId }
          );
        });
        if (!duty) {
          errorResponse(res, 404, "duty not found", "duty_not_found");
          return;
        }
        jsonResponse(res, 200, { ok: true, duty: renderDuty(codingDutyView(duty)) });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duty-workers/event") {
        const body = await readJsonBody(req, 32 * 1024);
        const workerId = String(body.workerId ?? "").trim();
        const ownerId = dutyWorkerUsers.get(workerId);
        if (!workerIdForRequest(req, dutyWorkerTokens, workerId) || !ownerId) {
          errorResponse(res, 401, "worker authentication failed", "duty_worker_unauthorized");
          return;
        }
        const event = body.event && typeof body.event === "object" ? body.event : null;
        if (!event || !["call", "result", "ratify", "context_compacted"].includes(String(event.stage ?? ""))) {
          errorResponse(res, 400, "worker tool event is invalid", "duty_tool_event_invalid");
          return;
        }
        const recorded = await dutyExclusive(async () => {
          const task = await recordCodingDutyToolEvent(dutyWorldRoot, body.dutyId, workerId, {
            messageId: body.messageId,
            claimId: body.claimId,
            event
          });
          if (!task) return null;
          const saddleMessages = event.stage === "result"
            ? await claimCodingDutyMessagesAtBoundary(dutyWorldRoot, body.dutyId, workerId, {
              messageId: body.messageId,
              claimId: body.claimId,
              boundary: "tool-result"
            })
            : [];
          return { task, saddleMessages };
        });
        if (!recorded) {
          errorResponse(res, 404, "duty not found", "duty_not_found");
          return;
        }
        jsonResponse(res, 200, {
          ok: true,
          saddleMessages: recorded.saddleMessages,
          toolEvents: codingDutyView(recorded.task, { includeMessages: false }).toolEvents
        });
        return;
      }
      if (req.method === "POST" && pathname === "/api/duty-workers/failure") {
        const body = await readJsonBody(req, 64 * 1024);
        const workerId = String(body.workerId ?? "").trim();
        const ownerId = dutyWorkerUsers.get(workerId);
        if (!workerIdForRequest(req, dutyWorkerTokens, workerId) || !ownerId) {
          errorResponse(res, 401, "worker authentication failed", "duty_worker_unauthorized");
          return;
        }
        const duty = await dutyExclusive(() => failCodingDutyMessage(
          dutyWorldRoot,
          body.dutyId,
          workerId,
          body.messageId,
          body.claimId,
          body.error,
          { ownerId }
        ));
        if (!duty) {
          errorResponse(res, 404, "duty not found", "duty_not_found");
          return;
        }
        jsonResponse(res, 200, { ok: true, duty: renderDuty(codingDutyView(duty)) });
        return;
      }
      const dutyRoute = pathname.match(/^\/api\/duties\/([^/]+)(?:\/(messages|accept|permissions))?$/u);
      if (dutyRoute) {
        const dutyId = decodeURIComponent(dutyRoute[1]);
        const action = dutyRoute[2] || "show";
        if (req.method === "GET" && action === "show") {
          const task = await readCodingDuty(dutyWorldRoot, dutyId);
          if (!task) {
            errorResponse(res, 404, "duty not found", "duty_not_found");
            return;
          }
          if (codingDutyOwner(task) !== ownerId) {
            errorResponse(res, 404, "duty not found", "duty_not_found");
            return;
          }
          jsonResponse(res, 200, { ok: true, duty: renderDuty(codingDutyView(task)) });
          return;
        }
        if (req.method === "POST" && action === "messages") {
          const body = await readJsonBody(req, MAX_CHAT_BYTES);
          const task = await dutyExclusive(async () => {
            const current = await readCodingDuty(dutyWorldRoot, dutyId);
            if (!current || codingDutyOwner(current) !== ownerId) return null;
            return addCodingDutyMessage(dutyWorldRoot, dutyId, body.message, { delivery: body.delivery });
          });
          if (!task) {
            errorResponse(res, 404, "duty not found", "duty_not_found");
            return;
          }
          jsonResponse(res, 202, { ok: true, duty: renderDuty(codingDutyView(task)), queued: true });
          return;
        }
        if (req.method === "POST" && action === "permissions") {
          const body = await readJsonBody(req, 16 * 1024);
          const task = await dutyExclusive(async () => {
            const current = await readCodingDuty(dutyWorldRoot, dutyId);
            if (!current || codingDutyOwner(current) !== ownerId) return null;
            const workerId = current.workSpec.codingDuty.workerId;
            return setCodingDutyPermission(dutyWorldRoot, dutyId, body.permissionScope, {
              ownerId,
              homeAllowed: dutyWorkerHomeAccess.has(workerId)
            });
          });
          if (!task) {
            errorResponse(res, 404, "duty not found", "duty_not_found");
            return;
          }
          jsonResponse(res, 200, { ok: true, duty: renderDuty(codingDutyView(task)) });
          return;
        }
        if (req.method === "POST" && action === "accept") {
          const accepted = await dutyExclusive(async () => {
            const task = await readCodingDuty(dutyWorldRoot, dutyId);
            if (!task || codingDutyOwner(task) !== ownerId) return null;
            const state = task.workSpec.codingDuty;
            if (state.claim || state.messages.some((message) => message.role === "user" && ["pending", "running"].includes(message.state))) {
              throw Object.assign(new Error("duty has unfinished input or active work"), { statusCode: 409 });
            }
            return acceptCodingDuty(dutyWorldRoot, dutyId, { actor: "web operator" });
          });
          if (!accepted) {
            errorResponse(res, 404, "duty not found", "duty_not_found");
            return;
          }
          jsonResponse(res, 200, { ok: true, duty: renderDuty(codingDutyView(accepted)) });
          return;
        }
      }
      if (req.method === "GET" && pathname === "/api/sessions") {
        const context = await userContext(ownerId);
        jsonResponse(res, 200, {
          ok: true,
          selected: "web",
          sessions: await readWebSessions(context.sessionDir)
        });
        return;
      }
      if (req.method === "GET" && pathname.startsWith("/api/sessions/")) {
        const sessionId = normalizeSessionId(decodeURIComponent(pathname.slice("/api/sessions/".length)));
        const context = await userContext(ownerId);
        jsonResponse(res, 200, { ok: true, session: await readWebSession(context.sessionDir, sessionId) });
        return;
      }
      if (req.method === "GET" && pathname === "/api/gpu") {
        const worldRoot = path.join(resolvedRoot, "world");
        jsonResponse(res, 200, { ok: true, queue: await queueDepthFn(worldRoot) });
        return;
      }
      if (req.method === "GET" && pathname.startsWith("/api/jobs/")) {
        const handleId = decodeURIComponent(pathname.slice("/api/jobs/".length));
        if (!/^[a-zA-Z0-9._:-]{1,160}$/.test(handleId)) {
          errorResponse(res, 400, "invalid handle id", "invalid_handle");
          return;
        }
        const state = await readStatusFn(path.join(resolvedRoot, "world"), handleId);
        if (!state) {
          errorResponse(res, 404, "job not found", "job_not_found");
          return;
        }
        jsonResponse(res, 200, { ok: true, job: state });
        return;
      }
      if (req.method === "POST" && pathname === "/api/chat") {
        const body = await readJsonBody(req, MAX_CHAT_BYTES);
        const message = String(body.message ?? "").trim();
        if (!message) {
          errorResponse(res, 400, "message is required", "missing_message");
          return;
        }
        if (message.length > 32000) {
          errorResponse(res, 413, "message is too long", "message_too_large");
          return;
        }
        const catalog = await getModelCatalog({ force: true });
        const requestedTarget = normalizeModelId(body.model) || modelTargetValue(backend, model);
        const selectedOption = catalog.modelOptions.find((entry) => entry.value === requestedTarget)
          || catalog.modelOptions.find((entry) => entry.model === requestedTarget && entry.backend === backend)
          || catalog.modelOptions.find((entry) => entry.model === requestedTarget);
        if (!selectedOption) {
          errorResponse(res, 400, `model is not available to this web assistant: ${requestedTarget}`, "model_unavailable");
          return;
        }
        const selected = selectedOption;
        if (!selected.ready) {
          const loading = selected.status === "loading";
          const eta = selected.etaSeconds == null ? "" : ` ETA about ${selected.etaSeconds}s.`;
          errorResponse(
            res,
            409,
            `${selected.label} is ${loading ? "still loading" : "not ready"}. Please wait for the runtime to become ready.${eta}`,
            loading ? "model_loading" : "model_not_ready",
            {
              model: selected.model,
              backend: selected.backend,
              status: selected.status,
              etaSeconds: selected.etaSeconds
            }
          );
          return;
        }
        const session = normalizeSessionId(body.session);
        const context = await userContext(ownerId);
        const toolEvents = [];
        const sentence = buildChatSentence({
          message,
          root: resolvedRoot,
          agentHouse: context.agentHouse,
          session,
          model: selected.model,
          backend: selected.backend,
          host: selected.host
        });
        const answer = await runExclusive(async () => {
          configureWebMind(context.workspaceDir);
          return mindFn(sentence, {
            onToolCall: async (event) => {
              const safe = {
                stage: String(event?.stage ?? "").trim(),
                toolName: String(event?.toolName ?? "").trim(),
                toolText: String(event?.toolText ?? "").slice(0, 12000)
              };
              if (safe.stage && safe.toolName) toolEvents.push(safe);
            }
          });
        });
        const serialized = serializeResult(answer);
        jsonResponse(res, 200, {
          ok: true,
          text: serialized.text,
          html: renderAssistantMarkdown(serialized.text),
          toolEvents: toolEvents.map(({ stage, toolName }) => ({ stage, toolName })),
          sources: extractUrls(toolEvents),
          session,
          model: selected.model,
          backend: selected.backend
        });
        return;
      }
      if (req.method === "POST" && pathname === "/api/jobs") {
        const body = await readJsonBody(req, MAX_JOB_BYTES);
        const validated = validateMediaJobRequest(body);
        if (!validated.ok) {
          errorResponse(res, 400, validated.message, "invalid_job");
          return;
        }
        const handleId = newHandleId(validated.intent);
        const sentence = buildGpuJobSentence({
          intent: validated.intent,
          jobSpec: validated.jobSpec,
          profileName: validated.profileName,
          handleId
        });
        const result = await runExclusive(() => interpretFn(sentence));
        jsonResponse(res, 202, {
          ok: true,
          job: statusFromResult(result, handleId),
          statusUrl: `/api/jobs/${encodeURIComponent(handleId)}`
        });
        return;
      }
      if (req.method === "GET") {
        await serveStatic(res, assets, pathname);
        return;
      }
      errorResponse(res, 405, "method not allowed", "method_not_allowed");
    } catch (error) {
      errorResponse(res, Number(error?.statusCode) || 500, String(error?.message ?? error), "server_error");
    }
  }

  const server = http.createServer(handleRequest);
  return { server, runtime, agentHouse, workspaceDir: defaultWorkspaceDir };
}

async function main() {
  const config = parseArgs(process.argv);
  assertWebBindSecurity(config.host, process.env.PYA_WEB_PROXY_TOKEN);
  const { server } = await createWebServer(config);
  server.listen(config.port, config.host, () => {
    process.stdout.write(`pyash web listening on http://${config.host}:${config.port}\n`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`${String(error?.stack ?? error)}\n`);
    process.exit(1);
  });
}
