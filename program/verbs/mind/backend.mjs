import { throwErrorSentence } from "../../error.mjs";

const MIND_BACKEND_ALIASES = new Map([
  ["ollama", "ollama command mind"],
  ["litellm", "litellm command mind"],
  ["openai", "openai command mind"],
  ["openai-api", "openai command mind"],
  ["openai-codex", "openai command mind"],
  ["openrouter", "openrouter command mind"],
  ["minimax", "minimax command mind"],
  ["zai", "zai command mind"],
  ["z.ai", "zai command mind"],
  ["zai-codex", "zai command mind"],
  ["vllm", "vllm command mind"],
  ["strata", "strata command mind"],
  ["llama.cpp", "local model command mind"],
  ["llama-cpp", "local model command mind"],
  ["llm", "llm pool command mind"],
  ["llm pool", "llm pool command mind"]
]);

function normalizeMindBackendName(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return MIND_BACKEND_ALIASES.get(text.toLowerCase()) ?? text;
}

function resolveMindBackendHost({
  backendName = "",
  runtimeHost = "",
  configuredHost = "",
  ollamaHost = "",
  aiHost = ""
} = {}) {
  const runtime = String(runtimeHost ?? "").trim();
  if (runtime) return runtime;
  const configured = String(configuredHost ?? "").trim();
  if (configured) return configured;
  const backend = normalizeMindBackendName(backendName).toLowerCase();
  const preferred = backend === "ollama command mind" ? ollamaHost : aiHost;
  const fallback = backend === "ollama command mind" ? aiHost : ollamaHost;
  return String(preferred ?? "").trim() || String(fallback ?? "").trim() || null;
}

async function resolveInterpret() {
  const mod = await import("../../bridge/index.mjs");
  return mod.interpret;
}

async function callMindBackend({ backendName, payload, debug }) {
  if (!backendName) return null;
  const interpret = await resolveInterpret();
  const response = await interpret({
    mood: "do",
    be: backendName,
    ob: { text: JSON.stringify(payload) }
  });
  if (debug) {
    const obText = response?.ob?.text;
    const valueText = response?.value?.text;
    const resultText = response?.result?.text ?? response?.result?.ob?.text;
    const summary = {
      label: "backend-raw",
      type: typeof response,
      keys: response && typeof response === "object" ? Object.keys(response) : [],
      obTextLength: typeof obText === "string" ? obText.length : null,
      valueTextLength: typeof valueText === "string" ? valueText.length : null,
      resultTextLength: typeof resultText === "string" ? resultText.length : null
    };
    // eslint-disable-next-line no-console
    console.error(`[mind debug] ${JSON.stringify(summary)}`);
  }
  const rawText =
    response?.ob?.text ??
    response?.value?.text ??
    response?.result?.text ??
    response?.result?.ob?.text ??
    response?.ob?.name ??
    "";
  if (!rawText) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return { response: rawText };
  }
}

async function callMindBackendStream({ backendName, payload }) {
  if (!backendName) {
    throwErrorSentence({
      name: "mind defective",
      message: "mind backend missing",
      from: { name: "mind" }
    });
  }
  const interpret = await resolveInterpret();
  return interpret({
    mood: "do",
    be: backendName,
    ob: { text: JSON.stringify(payload) },
    vyah: { ve: { type: "name", values: ["stream"] } }
  });
}

export {
  resolveInterpret,
  callMindBackend,
  callMindBackendStream,
  normalizeMindBackendName,
  resolveMindBackendHost
};
