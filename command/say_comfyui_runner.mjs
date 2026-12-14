import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { resolveGpuHousekeeperUrl, submitManagedGpuJob } from "../program/runtime/gpu/managed-ollama.mjs";
import { resolveComfyUiVramRequiredMb } from "../program/runtime/gpu/comfyui-resources.mjs";

function parseArgs(argv) {
  const args = argv.slice(2);
  const out = {
    textStdin: false,
    text: null,
    instruct: null,
    host: null,
    backend: null,
    workflowRoot: null,
    workflowName: null,
    workflowFile: null,
    output: null,
    returnTranscript: false,
    seed: null
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--text-stdin") out.textStdin = true;
    else if (arg === "--text") out.text = args[++i] ?? null;
    else if (arg === "--instruct") out.instruct = args[++i] ?? null;
    else if (arg === "--host") out.host = args[++i] ?? null;
    else if (arg === "--backend") out.backend = args[++i] ?? null;
    else if (arg === "--workflow-root") out.workflowRoot = args[++i] ?? null;
    else if (arg === "--workflow-name") out.workflowName = args[++i] ?? null;
    else if (arg === "--workflow-file") out.workflowFile = args[++i] ?? null;
    else if (arg === "--output") out.output = args[++i] ?? null;
    else if (arg === "--return-transcript") out.returnTranscript = String(args[++i] ?? "true").trim().toLowerCase() !== "false";
    else if (arg === "--seed") out.seed = args[++i] ?? null;
  }
  return out;
}

function resolveHost(opts) {
  return opts.host ?? process.env.PYA_SAY_HOST ?? process.env.PYA_DRAW_HOST ?? "http://localhost:8188";
}

function resolveBackend(opts) {
  return opts.backend ?? process.env.PYA_SAY_BACKEND ?? "comfyui";
}

function resolveWorkflowRoot(opts) {
  return opts.workflowRoot ?? process.env.PYA_SAY_WORKFLOW_ROOT ?? "./say/";
}

function resolveWorkflowName(opts) {
  return opts.workflowName ?? process.env.PYA_SAY_WORKFLOW_DEFAULT ?? "andrii_teaching_voice_qwen3_TTS";
}

function resolveText(opts) {
  if (opts.text !== null) return String(opts.text);
  if (opts.textStdin) return fsSync.readFileSync(0, "utf8");
  return "";
}

function defaultOutputPath() {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return path.join("artifacts", "say", `qwen-say-${stamp}-${rand}.wav`);
}

async function resolveWorkflowFile(opts) {
  if (opts.workflowFile) return opts.workflowFile;
  const root = resolveWorkflowRoot(opts);
  const backend = resolveBackend(opts);
  const name = resolveWorkflowName(opts);
  return path.join(root, backend, `${name}.json`);
}

async function readWorkflowJson(filename) {
  const text = await fs.readFile(filename, "utf8");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`say_comfyui_runner: invalid workflow json (${err?.message ?? err})`);
  }
}

async function readMappingPya(workflowFile) {
  const ext = path.extname(workflowFile);
  const mappingFile = workflowFile.slice(0, workflowFile.length - ext.length) + ".pya";
  try {
    const text = await fs.readFile(mappingFile, "utf8");
    const result = {};
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      const m = /^su name (.+?) ob text "([^"]*)" ya$/u.exec(trimmed);
      if (!m) continue;
      const key = String(m[1] ?? "").trim().toLowerCase();
      const value = String(m[2] ?? "");
      if (key === "text path") result.textPath = value;
      if (key === "instruct path") result.instructPath = value;
      if (key === "default instruct path") result.instructPath = value;
      if (key === "tone path") result.instructPath = value;
      if (key === "audio path") result.audioPath = value;
      if (key === "transcript path") result.transcriptPath = value;
      if (key === "timestamps path") result.timestampsPath = value;
      if (key === "seed path") result.seedPath = value;
      if (key === "save audio prefix path") result.saveAudioPrefixPath = value;
    }
    return result;
  } catch {
    return {};
  }
}

function normalizePromptObject(workflow) {
  if (workflow && typeof workflow === "object" && workflow.prompt && typeof workflow.prompt === "object") {
    return workflow.prompt;
  }
  if (!Array.isArray(workflow?.nodes)) {
    throw new Error("say_comfyui_runner: workflow missing nodes");
  }
  const links = Array.isArray(workflow.links) ? workflow.links : [];
  const linkById = new Map();
  for (const link of links) {
    if (!Array.isArray(link) || link.length < 5) continue;
    linkById.set(Number(link[0]), link);
  }
  const prompt = {};
  for (const node of workflow.nodes) {
    const id = String(node?.id ?? "");
    if (!id) continue;
    const classType = String(node?.type ?? "");
    if (!classType || classType === "Note") continue;
    const inputs = Array.isArray(node?.inputs) ? node.inputs : [];
    const widgets = Array.isArray(node?.widgets_values) ? node.widgets_values : [];
    let widgetIndex = 0;
    const widgetInputNames = inputs.filter(inp => inp?.widget?.name).map(inp => String(inp.name));
    const hasSeedWidget = widgetInputNames.includes("seed");
    const seedModeToken = widgets.length > 1 ? String(widgets[1] ?? "") : "";
    const hasQwenSeedModeShape =
      hasSeedWidget &&
      (seedModeToken === "randomize" || seedModeToken === "fixed" || seedModeToken === "increment") &&
      widgets.length === widgetInputNames.length + 1;
    const entry = { class_type: classType, inputs: {} };
    for (const input of inputs) {
      const inputName = String(input?.name ?? "");
      if (!inputName) continue;
      const linkId = Number(input?.link);
      const link = Number.isFinite(linkId) ? linkById.get(linkId) : null;
      if (Array.isArray(link)) {
        entry.inputs[inputName] = [String(link[1]), Number(link[2])];
        continue;
      }
      if (input?.widget?.name) {
        let value = widgets[widgetIndex];
        if (hasQwenSeedModeShape && inputName !== "seed" && widgetIndex === 1) {
          widgetIndex += 1;
          value = widgets[widgetIndex];
        }
        if (value !== undefined) entry.inputs[inputName] = value;
        widgetIndex += 1;
      }
    }
    prompt[id] = entry;
  }
  return prompt;
}

function setAtPath(obj, dottedPath, value) {
  const parts = String(dottedPath).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (cur[key] === undefined || cur[key] === null || typeof cur[key] !== "object") cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

function detectTextPath(workflow, promptObject) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  for (const node of nodes) {
    const nodeId = String(node?.id ?? "");
    if (!nodeId) continue;
    const inputs = Array.isArray(node?.inputs) ? node.inputs : [];
    const hasText = inputs.some((input) => String(input?.name ?? "").toLowerCase() === "text");
    if (hasText) return `${nodeId}.inputs.text`;
  }
  for (const [id, entry] of Object.entries(promptObject ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const input = entry.inputs;
    if (input && typeof input === "object" && Object.prototype.hasOwnProperty.call(input, "text")) {
      return `${id}.inputs.text`;
    }
  }
  return null;
}

function detectInstructPath(workflow, promptObject) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  for (const node of nodes) {
    const nodeId = String(node?.id ?? "");
    if (!nodeId) continue;
    const inputs = Array.isArray(node?.inputs) ? node.inputs : [];
    const hasInstruct = inputs.some((input) => String(input?.name ?? "").toLowerCase() === "default_instruct");
    if (hasInstruct) return `${nodeId}.inputs.default_instruct`;
  }
  for (const [id, entry] of Object.entries(promptObject ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const input = entry.inputs;
    if (input && typeof input === "object" && Object.prototype.hasOwnProperty.call(input, "default_instruct")) {
      return `${id}.inputs.default_instruct`;
    }
  }
  return null;
}

function detectSeedPath(workflow, promptObject) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  for (const node of nodes) {
    const nodeId = String(node?.id ?? "");
    if (!nodeId) continue;
    const inputs = Array.isArray(node?.inputs) ? node.inputs : [];
    const hasSeed = inputs.some((input) => String(input?.name ?? "").toLowerCase() === "seed");
    if (hasSeed) return `${nodeId}.inputs.seed`;
  }
  for (const [id, entry] of Object.entries(promptObject ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const input = entry.inputs;
    if (input && typeof input === "object" && Object.prototype.hasOwnProperty.call(input, "seed")) {
      return `${id}.inputs.seed`;
    }
  }
  return null;
}

function extractExecutionError(historyEntry) {
  const status = historyEntry?.status;
  const messages = Array.isArray(status?.messages) ? status.messages : [];
  for (const pair of messages) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const kind = String(pair[0] ?? "");
    const payload = pair[1] ?? {};
    if (kind !== "execution_error") continue;
    const nodeType = String(payload?.node_type ?? "");
    const message = String(payload?.exception_message ?? payload?.error ?? "").trim();
    if (nodeType && message) return `${nodeType}: ${message}`;
    if (message) return message;
  }
  return "";
}

function pickFirstAudio(historyEntry) {
  const outputs = historyEntry?.outputs;
  if (!outputs || typeof outputs !== "object") return null;
  for (const value of Object.values(outputs)) {
    if (!value || typeof value !== "object") continue;
    const pools = [];
    if (Array.isArray(value.audios)) pools.push(...value.audios);
    if (Array.isArray(value.audio)) pools.push(...value.audio);
    if (value.audio && typeof value.audio === "object") pools.push(value.audio);
    if (Array.isArray(value.sounds)) pools.push(...value.sounds);
    if (Array.isArray(value.files)) pools.push(...value.files);
    for (const item of pools) {
      const filename = String(item?.filename ?? "");
      if (!filename) continue;
      return {
        filename,
        subfolder: String(item?.subfolder ?? ""),
        type: String(item?.type ?? "output")
      };
    }
  }
  return null;
}

function getAtPath(obj, dottedPath) {
  if (!dottedPath) return undefined;
  const parts = String(dottedPath).split(".");
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      cur = Number.isFinite(idx) ? cur[idx] : undefined;
      continue;
    }
    cur = cur[part];
  }
  return cur;
}

function normalizeText(value) {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(normalizeText).join("\n");
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (typeof value.string === "string") return value.string;
    if (typeof value.value === "string") return value.value;
    return JSON.stringify(value);
  }
  return String(value);
}

function collectStrings(value, out = []) {
  if (value === null || value === undefined) return out;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return out;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
    return out;
  }
  return out;
}

function looksLikeTimestamps(text = "") {
  const value = String(text ?? "");
  if (!value.trim()) return false;
  if (/-->/u.test(value)) return true;
  if (/\[\s*\d+(?:\.\d+)?\s*[,|-]\s*\d+(?:\.\d+)?/u.test(value)) return true;
  if (/\b\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*:/u.test(value)) return true;
  if (/<\|\d+(?:\.\d+)?\|>/u.test(value)) return true;
  if (/"start"|"end"|"timestamp"/u.test(value)) return true;
  return false;
}

function resolveResultTexts(historyEntry, mapping = {}) {
  const outputs = historyEntry?.outputs ?? {};
  const transcriptMapped = normalizeText(getAtPath(outputs, mapping.transcriptPath) ?? getAtPath(historyEntry, mapping.transcriptPath));
  const timestampsMapped = normalizeText(getAtPath(outputs, mapping.timestampsPath) ?? getAtPath(historyEntry, mapping.timestampsPath));
  if (transcriptMapped.trim() || timestampsMapped.trim()) {
    return { transcript: transcriptMapped.trim(), timestamps: timestampsMapped.trim() };
  }

  const strings = collectStrings(outputs && typeof outputs === "object" ? outputs : historyEntry, []);
  let transcript = "";
  let timestamps = "";
  for (const candidate of strings) {
    if (!timestamps && looksLikeTimestamps(candidate)) {
      timestamps = candidate;
      continue;
    }
    if (!transcript && candidate.length >= 3) {
      transcript = candidate;
    }
  }
  return { transcript: transcript.trim(), timestamps: timestamps.trim() };
}

async function requestJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`say_comfyui_runner: request failed ${res.status} ${res.statusText}: ${text}`);
  }
  return res.json();
}

async function requestText(url) {
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`say_comfyui_runner: request failed ${res.status} ${res.statusText}: ${text}`);
  }
  return res.text();
}

async function requestBytes(url) {
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`say_comfyui_runner: request failed ${res.status} ${res.statusText}: ${text}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

function resolvePollTimeoutMs() {
  const raw = Number(process.env.PYA_SAY_COMFYUI_TIMEOUT_MS ?? "");
  if (Number.isFinite(raw) && raw > 0) return Math.max(1000, Math.trunc(raw));
  return 900000;
}

async function pollHistoryForOutput(host, promptId, timeoutMs = resolvePollTimeoutMs()) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const text = await requestText(`${host.replace(/\/$/, "")}/history/${encodeURIComponent(promptId)}`);
    let payload = {};
    try {
      payload = JSON.parse(text);
    } catch {
      payload = {};
    }
    const entry = payload?.[promptId] ?? payload?.[String(promptId)] ?? null;
    const errorMessage = extractExecutionError(entry);
    if (errorMessage) {
      throw new Error(`say_comfyui_runner: execution failed: ${errorMessage}`);
    }
    const audio = pickFirstAudio(entry);
    if (audio) return { audio, entry };
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("say_comfyui_runner: timed out waiting for generated audio");
}

async function copyFixtureToOutput(outputPath) {
  const fixtureFile = process.env.PYA_SAY_COMFYUI_FIXTURE_FILE;
  if (!fixtureFile) return false;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.copyFile(fixtureFile, outputPath);
  return true;
}

async function main() {
  const opts = parseArgs(process.argv);
  const text = String(resolveText(opts) ?? "").trim();
  if (!text) throw new Error("say_comfyui_runner: missing text");
  const outputPath = opts.output ? String(opts.output) : defaultOutputPath();

  if (await copyFixtureToOutput(outputPath)) {
    if (opts.returnTranscript) {
      fsSync.writeFileSync(1, `${JSON.stringify({ output: outputPath, transcript: "", timestamps: "" })}\n`, "utf8");
      return;
    }
    fsSync.writeFileSync(1, `${outputPath}\n`, "utf8");
    return;
  }

  const host = resolveHost(opts);
  const workflowFile = await resolveWorkflowFile(opts);
  const workflow = await readWorkflowJson(workflowFile);
  const promptObject = normalizePromptObject(workflow);
  const mapping = await readMappingPya(workflowFile);
  const instruct = String(opts.instruct ?? "").trim();

  const textPath = mapping.textPath || detectTextPath(workflow, promptObject);
  if (!textPath) throw new Error("say_comfyui_runner: text path unresolved");
  setAtPath(promptObject, textPath, text);
  if (instruct) {
    const instructPath = mapping.instructPath || detectInstructPath(workflow, promptObject);
    if (instructPath) setAtPath(promptObject, instructPath, instruct);
  }
  if (opts.seed !== null && opts.seed !== undefined) {
    const seedValue = Number(opts.seed);
    if (Number.isFinite(seedValue)) {
      const seedPath = mapping.seedPath || detectSeedPath(workflow, promptObject);
      if (seedPath) setAtPath(promptObject, seedPath, Math.trunc(seedValue));
    }
  }

  if (mapping.saveAudioPrefixPath) {
    const base = path.basename(outputPath, path.extname(outputPath));
    setAtPath(promptObject, mapping.saveAudioPrefixPath, base);
  }

  const managerUrl = resolveGpuHousekeeperUrl({ managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || "", ollamaUrl: host });
  let promptId = "";
  let historyOutput;
  if (managerUrl) {
    const managed = await submitManagedGpuJob({
      runtimeName: "comfyui",
      profileName: resolveWorkflowName(opts),
      providerUrl: host,
      managerUrl,
      jobSpec: {
        kind: "comfyui-say",
        resourceRequest: { vramRequiredMb: resolveComfyUiVramRequiredMb({ prompt: promptObject, configuredVramRequiredMb: process.env.PYA_COMFYUI_VRAM_REQUIRED_MB }) },
        prompt: promptObject,
        clientId: `pyash-${crypto.randomBytes(6).toString("hex")}`,
        timeoutSec: Math.ceil(resolvePollTimeoutMs() / 1000),
      },
      timeoutMs: resolvePollTimeoutMs() + 120_000,
    });
    promptId = String(managed?.promptId || "");
    const entry = managed?.history || managed;
    const audio = pickFirstAudio(entry);
    historyOutput = { audio, entry };
  } else {
    const queued = await requestJson(`${host.replace(/\/$/, "")}/prompt`, {
      client_id: `pyash-${crypto.randomBytes(6).toString("hex")}`,
      prompt: promptObject
    });
    if (queued?.error) {
      const message = String(queued.error?.message ?? queued.error ?? "prompt rejected");
      throw new Error(`say_comfyui_runner: prompt rejected: ${message}`);
    }
    if (queued?.node_errors && typeof queued.node_errors === "object" && Object.keys(queued.node_errors).length > 0) {
      throw new Error(`say_comfyui_runner: prompt node_errors: ${JSON.stringify(queued.node_errors)}`);
    }
    promptId = queued?.prompt_id;
    if (!promptId) throw new Error("say_comfyui_runner: missing prompt_id from ComfyUI");
    historyOutput = await pollHistoryForOutput(host, promptId);
  }
  let audio = historyOutput?.audio ?? null;
  if (mapping.audioPath) {
    const filename = String(audio?.filename ?? "");
    if (!filename) throw new Error("say_comfyui_runner: history audio missing filename");
  }
  const filename = String(audio?.filename ?? "");
  if (!filename) throw new Error("say_comfyui_runner: history audio missing filename");
  const subfolder = String(audio?.subfolder ?? "");
  const type = String(audio?.type ?? "output");
  const viewUrl =
    `${host.replace(/\/$/, "")}/view?filename=${encodeURIComponent(filename)}` +
    `&subfolder=${encodeURIComponent(subfolder)}&type=${encodeURIComponent(type)}`;
  const bytes = await requestBytes(viewUrl);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, bytes);
  if (opts.returnTranscript) {
    const result = resolveResultTexts(historyOutput?.entry ?? {}, mapping);
    fsSync.writeFileSync(1, `${JSON.stringify({
      output: outputPath,
      transcript: String(result?.transcript ?? ""),
      timestamps: String(result?.timestamps ?? "")
    })}\n`, "utf8");
    return;
  }
  fsSync.writeFileSync(1, `${outputPath}\n`, "utf8");
}

main().catch((err) => {
  const message = err?.message ?? String(err);
  if (message) fsSync.writeFileSync(2, `${message}\n`, "utf8");
  process.exit(1);
});
