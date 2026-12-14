import crypto from "node:crypto";
import path from "node:path";

import { resolveConfiguredGpuHousekeeperUrl, resolveProfile } from "./ollama.mjs";
import { stripThinking } from "./metrics.mjs";
import { enqueueInputEnvelope } from "../gpu/queue.mjs";
import { runGpuWorkerOnce } from "../gpu/worker.mjs";
import { isTerminalHandleStatus, readGpuHandleStatus, writeGpuHandleStatus } from "../gpu/handle_status.mjs";
import { createGpuHousekeeperAdapter } from "../gpu/housekeeper_adapter.mjs";

export const DEFAULT_STRATA_BASE_URL = "http://127.0.0.1:8081";

function normalizeBaseUrl(value) {
  return String(value ?? DEFAULT_STRATA_BASE_URL).trim().replace(/\/$/u, "") || DEFAULT_STRATA_BASE_URL;
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function responseError(response, endpoint, payload = {}) {
  const message = payload?.error?.message ?? payload?.error ?? response.statusText ?? "request failed";
  const error = new Error(`Strata request failed: ${response.status} ${String(message).trim()} (${endpoint})`);
  error.status = response.status;
  return error;
}

function requestSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Strata request timeout")), Math.max(1, Number(timeoutMs) || 180000));
  const abort = () => controller.abort(parentSignal.reason);
  if (parentSignal) {
    if (parentSignal.aborted) abort();
    else parentSignal.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      parentSignal?.removeEventListener?.("abort", abort);
    }
  };
}

async function readJsonResponse(response, endpoint) {
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) throw responseError(response, endpoint, payload);
  return payload;
}

function timingFromResponse(payload, elapsedMs) {
  const usage = payload?.usage ?? {};
  const promptTokens = finiteNumber(usage.prompt_tokens ?? payload?.prompt_tokens ?? payload?.prompt_eval_count);
  const outputTokens = finiteNumber(usage.completion_tokens ?? payload?.completion_tokens ?? payload?.eval_count);
  const promptDurationMs = finiteNumber(payload?.prompt_eval_duration ?? payload?.timings?.prompt_eval_duration);
  const outputDurationMs = finiteNumber(payload?.eval_duration ?? payload?.timings?.eval_duration);
  const perSecond = (tokens, durationMs) => tokens !== null && durationMs > 0 ? tokens / (durationMs / 1000) : null;
  return {
    promptTokens,
    outputTokens,
    promptTokensPerSecond: perSecond(promptTokens, promptDurationMs),
    generationTokensPerSecond: perSecond(outputTokens, outputDurationMs),
    totalElapsedMs: elapsedMs,
    promptEvalDurationMs: promptDurationMs,
    evalDurationMs: outputDurationMs
  };
}

export async function runStrataChat({
  model,
  prompt,
  profile = "summary_direct",
  contextLength,
  sampling = {},
  baseUrl,
  apiKey = process.env.STRATA_API_KEY || "pyash-local",
  fetchImpl = globalThis.fetch,
  requestTimeoutMs = Number(process.env.PYA_CRITERION_STRATA_TIMEOUT_MS || 180000),
  signal,
  now = () => Date.now()
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("Strata criterion execution requires fetch");
  if (!model) throw new Error("Strata criterion execution requires a model");
  const settings = resolveProfile(profile, { ...sampling, contextLength });
  const endpoint = `${normalizeBaseUrl(baseUrl)}/v1/chat/completions`;
  const startedAtMs = now();
  const request = requestSignal(signal, requestTimeoutMs);
  try {
    const body = {
      model,
      messages: [{ role: "user", content: String(prompt ?? "") }],
      stream: false,
      ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
      ...(settings.top_p === null ? {} : { top_p: settings.top_p }),
      ...(settings.top_k === null ? {} : { top_k: settings.top_k }),
      ...(sampling.max_tokens || sampling.num_predict ? { max_tokens: Number(sampling.max_tokens ?? sampling.num_predict) } : {})
    };
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${String(apiKey || "pyash-local")}`
      },
      signal: request.signal,
      body: JSON.stringify(body)
    });
    const payload = await readJsonResponse(response, endpoint);
    const message = payload?.choices?.[0]?.message ?? {};
    const rawText = typeof message.content === "string" ? message.content : String(payload?.response ?? "");
    const finishedAtMs = now();
    return {
      text: stripThinking(rawText),
      thinking: message.reasoning_content ?? payload?.thinking ?? "",
      payload,
      timing: timingFromResponse(payload, Math.max(0, finishedAtMs - startedAtMs)),
      request: { endpoint, model },
      effectiveThink: false,
      reasoningMode: settings.reasoningMode,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      metadata: { engine: "strata", runtime: "strata", baseUrl: normalizeBaseUrl(baseUrl) }
    };
  } finally {
    request.clear();
  }
}

function queuedStrataHandleId({ runId, model, identity, prompt }) {
  const digest = crypto.createHash("sha256")
    .update(`${runId}\u0000${model}\u0000${identity || prompt || Date.now()}`)
    .digest("hex")
    .slice(0, 24);
  return `criterion-strata-${digest}`;
}

function parseQueuedStrataResult(status) {
  if (status?.result && typeof status.result === "object") return status.result;
  try {
    const value = JSON.parse(String(status?.result ?? ""));
    return value && typeof value === "object" ? value : {};
  } catch {
    throw new Error(`queued Strata result was not JSON: ${String(status?.result ?? "").slice(0, 300)}`);
  }
}

async function waitForQueuedStrata({
  worldRoot,
  handleId,
  housekeeperUrl,
  gpuId,
  hostId,
  workerRunner,
  readStatus,
  remoteJobTimeoutMs,
  pollMs,
  workerTag
}) {
  const workerMaxPolls = Math.max(1200, Math.ceil(remoteJobTimeoutMs / 250) + 1);
  while (true) {
    const status = await readStatus(worldRoot, handleId);
    if (status && isTerminalHandleStatus(status.status)) {
      if (status.status === "success") return parseQueuedStrataResult(status);
      throw new Error(status.error || status.message || "queued Strata job failed");
    }
    await workerRunner({
      worldRoot,
      housekeeperUrl,
      hostId,
      workerTag,
      owner: workerTag,
      gpuId,
      lane: "durable",
      pollIntervalMs: 250,
      maxPolls: workerMaxPolls,
      remoteJobTimeoutMs,
      leaseTtlMs: remoteJobTimeoutMs + 60000
    });
    await new Promise(resolve => setTimeout(resolve, Math.max(1, Number(pollMs) || 100)));
  }
}

export function createStrataExecutor({
  root = process.cwd(),
  runId = "criterion",
  baseUrl = process.env.STRATA_HOST ?? DEFAULT_STRATA_BASE_URL,
  housekeeperUrl = process.env.PYA_GPU_HOUSEKEEPER_URL ?? "",
  vramRequiredMb = process.env.PYA_CRITERION_STRATA_VRAM_REQUIRED_MB ?? process.env.PYASH_STRATA_VRAM_REQUIRED_MIB ?? null,
  gpuId = process.env.PYA_CRITERION_GPU_ID ?? process.env.PYA_GPU_ID ?? "gpu-0",
  hostId = process.env.PYA_GPU_HOST_ID ?? "",
  requestTimeoutMs,
  pollIntervalMs = Number(process.env.PYA_GPU_MANAGER_POLL_MS || 500),
  workerRunner = runGpuWorkerOnce,
  readStatus = readGpuHandleStatus,
  writeStatus = writeGpuHandleStatus,
  enqueue = enqueueInputEnvelope,
  housekeeperAdapter = null,
  now = () => new Date()
} = {}) {
  const worldRoot = path.resolve(root, "world");
  const normalizedHousekeeperUrl = resolveConfiguredGpuHousekeeperUrl({ housekeeperUrl });
  if (!normalizedHousekeeperUrl) throw new Error("queued Strata execution requires PYA_GPU_HOUSEKEEPER_URL");
  const normalizedGpuId = String(gpuId || "gpu-0").trim() || "gpu-0";
  const normalizedHostId = String(hostId || "").trim();
  const timeoutCandidate = Number(requestTimeoutMs ?? process.env.PYA_GPU_MANAGER_TIMEOUT_MS ?? 1800000);
  const normalizedTimeout = Number.isFinite(timeoutCandidate) && timeoutCandidate > 0
    ? Math.trunc(timeoutCandidate)
    : 1800000;
  const normalizedPollMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) > 0
    ? Math.trunc(Number(pollIntervalMs))
    : 500;
  const normalizedVram = Number(vramRequiredMb) > 0 ? Math.trunc(Number(vramRequiredMb)) : null;
  const metadataHousekeeper = normalizedHousekeeperUrl
    ? (housekeeperAdapter ?? createGpuHousekeeperAdapter({ baseUrl: normalizedHousekeeperUrl }))
    : null;
  let used = false;
  let closed = false;

  const executor = async ({
    model,
    prompt,
    profile = "summary_direct",
    contextLength,
    sampling = {},
    identity = ""
  } = {}) => {
    used = true;
    if (!model) throw new Error("Strata Criterion execution requires a model");
    const settings = resolveProfile(profile, { ...sampling, contextLength });
    const startedAtMs = Date.now();
    const payload = {
      model,
      messages: [{ role: "user", content: String(prompt ?? "") }],
      stream: false,
      ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
      ...(settings.top_p === null ? {} : { top_p: settings.top_p }),
      ...(settings.top_k === null ? {} : { top_k: settings.top_k }),
      ...(sampling.max_tokens || sampling.num_predict
        ? { max_tokens: Number(sampling.max_tokens ?? sampling.num_predict) }
        : {})
    };
    const handleId = queuedStrataHandleId({ runId, model, identity, prompt });
    const queuedAt = new Date(now()).toISOString();
    const requestVram = Number(sampling.vramRequiredMb ?? normalizedVram);
    const resourceRequest = Number.isFinite(requestVram) && requestVram > 0
      ? { vramRequiredMb: Math.trunc(requestVram) }
      : null;
    await writeStatus(worldRoot, handleId, {
      status: "queued",
      agentName: "criterion-strata",
      gpuId: normalizedGpuId,
      intent: "criterion",
      lane: "durable",
      queuedAt,
      startedAt: "",
      finishedAt: "",
      retryCount: 0,
      outcome: "queued",
      message: "queued",
      result: "",
      error: ""
    });
    await enqueue(worldRoot, {
      queuedAt,
      handleId,
      agentName: "criterion-strata",
      gpuId: normalizedGpuId,
      hostId: normalizedHostId,
      intent: "criterion",
      lane: "durable",
      payloadSentence: {
        mood: "do",
        be: "gpu criterion",
        ob: { text: `${model}: inference` },
        as: { name: "strata" }
      },
      serviceName: "strata",
      residencyName: model,
      residencyRequired: true,
      beginRequired: true,
      dischargeAllowed: false,
      jobSpec: {
        kind: "strata-chat",
        ...(resourceRequest ? { resourceRequest } : {}),
        payload
      }
    });
    const response = await waitForQueuedStrata({
      worldRoot,
      handleId,
      housekeeperUrl: normalizedHousekeeperUrl,
      gpuId: normalizedGpuId,
      hostId: normalizedHostId,
      workerRunner,
      readStatus,
      remoteJobTimeoutMs: normalizedTimeout,
      pollMs: normalizedPollMs,
      workerTag: `criterion-strata-${process.pid}`
    });
    const finishedAtMs = Date.now();
    const message = response?.choices?.[0]?.message ?? {};
    const rawText = typeof message.content === "string"
      ? message.content
      : String(response?.response ?? "");
    return {
      text: stripThinking(rawText),
      thinking: message.reasoning_content ?? response?.thinking ?? "",
      payload: response,
      timing: timingFromResponse(response, Math.max(0, finishedAtMs - startedAtMs)),
      request: { endpoint: `${normalizedHousekeeperUrl}/submit`, model, runtime: "strata", handleId },
      effectiveThink: false,
      reasoningMode: settings.reasoningMode,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      metadata: {
        engine: "strata",
        runtime: "strata",
        managedBy: "gpu-housekeeper",
        housekeeperUrl: normalizedHousekeeperUrl,
        resourceRequest
      }
    };
  };

  const metadataProvider = async ({ model }) => {
    try {
      const response = metadataHousekeeper ? await metadataHousekeeper.getStrataModels() : {};
      const listed = Array.isArray(response?.models)
        ? response.models.find(entry => entry?.name === model || entry?.id === model)
        : null;
      return {
        model,
        engine: "strata",
        runtime: "strata",
        managedBy: "gpu-housekeeper",
        housekeeperUrl: normalizedHousekeeperUrl,
        baseUrl: normalizeBaseUrl(baseUrl),
        modelDigest: listed?.digest ?? null,
        quantization: listed?.details?.quantization_level ?? listed?.details?.quantization ?? null,
        contextLength: listed?.details?.context_length ?? null
      };
    } catch (error) {
      return {
        model,
        engine: "strata",
        runtime: "strata",
        managedBy: "gpu-housekeeper",
        housekeeperUrl: normalizedHousekeeperUrl,
        baseUrl: normalizeBaseUrl(baseUrl),
        modelDigest: null,
        quantization: null,
        metadataError: String(error?.message ?? error)
      };
    }
  };

  async function close() {
    if (closed) return { status: "already-closed" };
    closed = true;
    if (!used) return { status: "not-used" };
    return { status: "kept-warm", reason: "Strata residency is managed by Housekeeper keep-warm; close does not discharge it" };
  }

  return { executor, metadataProvider, close };
}
