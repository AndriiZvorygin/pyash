import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseItineraryPya, renderItineraryPya } from "./itinerary_io.mjs";
import { resolveTextModel } from "../program/runtime/gpu/text-model.mjs";
import { resolveConfigText } from "../program/configure/env.mjs";
import { resolveGpuHousekeeperUrl, submitManagedGpuJob } from "../program/runtime/gpu/managed-ollama.mjs";

function usage() {
  return "Usage: node command/itinerary_promptify.mjs <input-itinerary.pya> <output-itinerary.pya> [--model <name>] [--host <url>] [--system <text>]";
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.length < 2) throw new Error(usage());
  const out = {
    inputFile: args[0],
    outputFile: args[1],
    model: resolveTextModel(process.env.PYA_MIND_MODEL || ""),
    host: process.env.OLLAMA_HOST || "http://localhost:11434",
    systemPrompt: "Use the provided fields to generate one image prompt. Follow instruction exactly and return only prompt text."
  };
  for (let i = 2; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--model") out.model = String(args[++i] ?? out.model);
    else if (arg === "--host") out.host = String(args[++i] ?? out.host);
    else if (arg === "--system") out.systemPrompt = String(args[++i] ?? out.systemPrompt);
    else throw new Error(usage());
  }
  return out;
}

function normalizeHost(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "http://localhost:11434";
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function resolveNonNegativeInt(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function resolvePositiveInt(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function sleep(ms) {
  const delay = Math.max(0, Number(ms) || 0);
  if (!delay) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, delay));
}

function isRetryablePromptifyError(error) {
  const status = Number(error?.status);
  if (Number.isFinite(status) && [408, 425, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  const msg = String(error?.message || "").toLowerCase();
  return (
    msg.includes("fetch failed")
    || msg.includes("network")
    || msg.includes("timed out")
    || msg.includes("timeout")
    || msg.includes("econnreset")
    || msg.includes("socket hang up")
    || msg.includes("connection reset")
    || msg.includes("connection refused")
  );
}

function cleanPrompt(text) {
  const normalized = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized;
}

function packetValue(value) {
  const text = String(value ?? "").trim();
  return text || "EMPTY";
}

const PACKET_PLACEHOLDER_KEYS = [
  "instruction",
  "current_cut",
  "previous_cut",
  "next_cut",
  "full_script",
  "previous_prompt_1",
  "previous_prompt_2"
];

const DEFAULT_PACKET_TEMPLATE = [
  "instruction: [[instruction]]",
  "current_cut: [[current_cut]]",
  "previous_cut: [[previous_cut]]",
  "next_cut: [[next_cut]]",
  "full_script: [[full_script]]",
  "previous_prompt_1: [[previous_prompt_1]]",
  "previous_prompt_2: [[previous_prompt_2]]"
].join("\n");

function hasPacketPlaceholders(template = "") {
  const text = String(template ?? "");
  return PACKET_PLACEHOLDER_KEYS.some((key) => text.includes(`[[${key}]]`));
}

function renderPacketTemplate(template = "", values = {}) {
  let out = String(template ?? "");
  for (const key of PACKET_PLACEHOLDER_KEYS) {
    const token = `[[${key}]]`;
    out = out.split(token).join(packetValue(values[key]));
  }
  return out;
}

function cutTextAt(cuts, index) {
  if (!Array.isArray(cuts)) return "";
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0 || at >= cuts.length) return "";
  return String(cuts[at]?.obText ?? "").trim();
}

function normalizeCutText(text) {
  return String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function findDistinctNeighborCutText(cuts, index, step) {
  if (!Array.isArray(cuts)) return "";
  const current = cutTextAt(cuts, index);
  const currentNorm = normalizeCutText(current);
  let at = Number(index) + Number(step);
  while (at >= 0 && at < cuts.length) {
    const candidate = cutTextAt(cuts, at);
    if (candidate && normalizeCutText(candidate) !== currentNorm) return candidate;
    at += Number(step);
  }
  return "";
}

function buildDistinctFullScript(cuts = []) {
  const out = [];
  let lastNorm = "";
  for (const cut of cuts) {
    const text = String(cut?.obText ?? "").trim();
    if (!text) continue;
    const norm = normalizeCutText(text);
    if (!norm || norm === lastNorm) continue;
    out.push(text);
    lastNorm = norm;
  }
  return out.join(" ");
}

function buildPromptifyPacket({
  cuts = [],
  index = 0,
  instruction = "",
  fullScript = "",
  previousPrompts = [],
  packetTemplate = ""
} = {}) {
  const currentText = cutTextAt(cuts, index);
  const previousText = findDistinctNeighborCutText(cuts, index, -1);
  const nextText = findDistinctNeighborCutText(cuts, index, 1);
  const priorPrompts = Array.isArray(previousPrompts)
    ? previousPrompts.map(value => String(value ?? "").trim()).filter(Boolean)
    : [];
  const previousPrompt1 = priorPrompts.length ? priorPrompts[priorPrompts.length - 1] : "";
  const previousPrompt2 = priorPrompts.length > 1 ? priorPrompts[priorPrompts.length - 2] : "";
  const values = {
    instruction,
    current_cut: currentText,
    previous_cut: previousText,
    next_cut: nextText,
    full_script: fullScript,
    previous_prompt_1: previousPrompt1,
    previous_prompt_2: previousPrompt2
  };
  const templateText = String(packetTemplate ?? "").trim();
  if (templateText && hasPacketPlaceholders(templateText)) {
    return renderPacketTemplate(templateText, values);
  }
  if (templateText) values.instruction = templateText;
  return renderPacketTemplate(DEFAULT_PACKET_TEMPLATE, values);
}

// The strata mind backend is Housekeeper-managed by contract, so promptify
// jobs for that backend go through the Housekeeper queue instead of calling
// an ollama endpoint directly. Other backends keep the direct endpoint path.
function resolvePromptifyManagedRoute({ host = "" } = {}) {
  const backend = String(resolveConfigText("mind backend") || "").trim().toLowerCase();
  if (backend !== "strata command mind" && backend !== "strata") return null;
  return { managerUrl: resolveGpuHousekeeperUrl({ ollamaUrl: host }) };
}

async function callPromptMindManaged({ managerUrl, host, model, systemPrompt, cutText }) {
  const result = await submitManagedGpuJob({
    runtimeName: "strata",
    profileName: model,
    managerUrl,
    providerUrl: host,
    timeoutMs: resolvePositiveInt(process.env.PYA_GPU_MANAGER_TIMEOUT_MS, 1800000),
    jobSpec: {
      kind: "strata-chat",
      payload: {
        model,
        stream: false,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: cutText }
        ]
      }
    }
  });
  const prompt = cleanPrompt(String(result?.choices?.[0]?.message?.content ?? result?.response ?? ""));
  if (!prompt) throw new Error("promptify defective: empty prompt");
  return prompt;
}

async function callPromptMind({ host, model, systemPrompt, cutText }) {
  const managedRoute = resolvePromptifyManagedRoute({ host });
  const endpoint = `${normalizeHost(host)}/api/chat`;
  const timeoutMs = resolvePositiveInt(process.env.PYA_PROMPTIFY_TIMEOUT_MS, 45000);
  const maxRetries = resolveNonNegativeInt(process.env.PYA_PROMPTIFY_RETRIES, 3);
  const retryDelayMs = resolvePositiveInt(process.env.PYA_PROMPTIFY_RETRY_DELAY_MS, 600);
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      if (managedRoute) {
        return await callPromptMindManaged({
          managerUrl: managedRoute.managerUrl,
          host,
          model,
          systemPrompt,
          cutText
        });
      }
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          think: false,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: cutText }
          ]
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      let payload = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      if (!response.ok) {
        const error = new Error(`promptify defective: status=${response.status} error=${payload?.error || response.statusText}`);
        error.status = response.status;
        throw error;
      }
      const text = payload?.message?.content ?? payload?.response ?? "";
      const prompt = cleanPrompt(text);
      if (!prompt) throw new Error("promptify defective: empty prompt");
      return prompt;
    } catch (error) {
      lastError = error;
      const shouldRetry = isRetryablePromptifyError(error) && attempt < maxRetries;
      if (!shouldRetry) throw error;
      await sleep(retryDelayMs * (attempt + 1));
    }
  }
  throw lastError || new Error("promptify defective: unknown error");
}

export { parseArgs, callPromptMind, cleanPrompt, buildPromptifyPacket, buildDistinctFullScript };

export async function main(argv = process.argv) {
  const opts = parseArgs(argv);
  const inputText = await fs.readFile(opts.inputFile, "utf8");
  const itinerary = parseItineraryPya(inputText);
  const promptedCuts = [];
  const fullScript = buildDistinctFullScript(itinerary.cuts);
  const promptHistory = [];
  for (let i = 0; i < itinerary.cuts.length; i += 1) {
    const packet = buildPromptifyPacket({
      cuts: itinerary.cuts,
      index: i,
      instruction: "Turn this transcript cut into one concise visual image prompt for generation.",
      fullScript,
      previousPrompts: promptHistory.slice(-2)
    });
    const prompt = await callPromptMind({
      host: opts.host,
      model: opts.model,
      systemPrompt: opts.systemPrompt,
      cutText: packet
    });
    promptHistory.push(prompt);
    const cut = itinerary.cuts[i];
    promptedCuts.push({
      ...cut,
      obText: prompt
    });
  }
  const outputText = renderItineraryPya({
    itineraryName: `${itinerary.itineraryName} prompts`,
    cuts: promptedCuts
  });
  await fs.mkdir(path.dirname(path.resolve(opts.outputFile)), { recursive: true });
  await fs.writeFile(opts.outputFile, outputText, "utf8");
  process.stdout.write(`${opts.outputFile}\n`);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((err) => {
    process.stderr.write(`${err?.message ?? String(err)}\n`);
    process.exit(1);
  });
}
