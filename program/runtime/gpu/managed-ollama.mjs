import crypto from "node:crypto";
import {
  resolveConfiguredGpuHousekeeperUrl,
  resolveDefaultGpuHousekeeperUrl,
  resolveConfiguredNumber,
  resolveConfiguredText,
} from "./configured-endpoints.mjs";
import { resolveTextBackend, resolveTextModel } from "./text-model.mjs";
import { resolveGpuSourceIdentity } from "./source_identity.mjs";
import { buildChatCompletionsRequest } from "../../motor/openai_mind.mjs";

export { DEFAULT_TEXT_MODEL } from "./text-model.mjs";

// The universal fallback is declared in configure/default.pya. House-local
// secret.pya files may override it without changing runtime code.
export const DEFAULT_GPU_HOUSEKEEPER_URL = resolveDefaultGpuHousekeeperUrl();

const DEFAULT_FETCH = globalThis.fetch;
// Exported for callers that need to distinguish an injected transport (tests
// and embedded runners) from the production global fetch implementation.
export { DEFAULT_FETCH };
const MANAGER_TRANSPORT_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000];

function isTransientTransportFailure(error) {
  const code = text(error?.cause?.code || error?.code).toUpperCase();
  if ([
    "ECONNRESET",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EAI_AGAIN",
    "ENOTFOUND",
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
  ].includes(code)) return true;
  return /fetch failed|connection\s+(?:refused|reset)|network|socket|timed?\s*out/iu.test(text(error?.message || error));
}

function text(value) {
  return String(value ?? "").trim();
}

// OpenAI-compatible providers normally return a string, but some Strata
// versions represent message content as an array of text blocks. Normalize
// that transport detail once so structured-output callers see the same text
// shape regardless of the selected managed backend.
export function normalizeManagedMessageContent(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") return part.text ?? part.content ?? "";
      return "";
    }).join("");
  }
  if (value && typeof value === "object") {
    return value.text ?? value.content ?? "";
  }
  return text(value);
}

function sourceFields({ hostId = "", username = "", workerId = "pyash-managed-gpu" } = {}) {
  const identity = resolveGpuSourceIdentity({ hostId, username });
  return {
    hostId: identity.hostId,
    source: {
      ...identity,
      workerId: text(workerId) || "pyash-managed-gpu",
      processId: process.pid,
    },
  };
}

function stripApiPath(value) {
  return text(value).replace(/\/api\/(?:chat|generate)\/?$/iu, "").replace(/\/+$/u, "");
}

function envFlag(value, fallback = false) {
  const normalized = text(value).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function normalizedTextBackend(value) {
  const normalized = text(value).toLowerCase();
  if (normalized === "strata" || normalized === "strata command mind") return "strata";
  if (normalized === "llm" || normalized === "llm pool" || normalized === "llm pool command mind") return "llm";
  if (normalized === "ollama" || normalized === "ollama command mind") return "ollama";
  return normalized;
}

export function resolveGpuHousekeeperUrl({ ollamaUrl = "", managerUrl = "", env = process.env, cwd = process.cwd(), configPaths = [] } = {}) {
  const explicit = text(managerUrl || env.PYA_GPU_HOUSEKEEPER_URL || env.GPU_HOUSEKEEPER_URL);
  if (explicit) return explicit.replace(/\/+$/u, "");
  return resolveConfiguredGpuHousekeeperUrl({ cwd, configPaths });
}

export async function resolveManagedComfyUiProviderUrl({
  managerUrl = "",
  providerUrl = "",
  executionHostId = "",
  fetchImpl = DEFAULT_FETCH,
} = {}) {
  const fallbackUrl = text(providerUrl).replace(/\/+$/u, "");
  const executionHost = text(executionHostId).toLowerCase();
  if (!executionHost) return fallbackUrl;

  const manager = text(managerUrl).replace(/\/+$/u, "");
  if (!manager) {
    throw new Error("managed ComfyUI output retrieval requires the Housekeeper URL");
  }

  const snapshot = await requestJson({
    fetchImpl,
    url: `${manager}/snapshot`,
    timeoutMs: 10000,
  });
  if (text(snapshot?.hostId).toLowerCase() === executionHost) return fallbackUrl;

  const peers = Array.isArray(snapshot?.federation?.peers) ? snapshot.federation.peers : [];
  const peer = peers.find((entry) => text(entry?.hostId).toLowerCase() === executionHost);
  const peerUrl = text(peer?.url).split("|").map((value) => value.trim()).find(Boolean);
  if (!peerUrl) {
    throw new Error(`Housekeeper has no provider endpoint for ComfyUI execution host ${executionHost}`);
  }

  try {
    const provider = new URL(fallbackUrl);
    const endpoint = new URL(peerUrl);
    endpoint.port = provider.port || "8188";
    endpoint.pathname = "";
    endpoint.search = "";
    endpoint.hash = "";
    return endpoint.origin;
  } catch (error) {
    throw new Error(`could not resolve ComfyUI provider for execution host ${executionHost}: ${text(error?.message || error)}`);
  }
}

function timeoutSignal(timeoutMs) {
  if (typeof AbortSignal?.timeout === "function") return AbortSignal.timeout(Math.max(1000, timeoutMs));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), Math.max(1000, timeoutMs)).unref?.();
  return controller.signal;
}

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error(text(reason) || "request aborted");
  error.name = "AbortError";
  return error;
}

function requestSignal(timeoutMs, signal) {
  const timeout = timeoutSignal(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal?.any === "function") return AbortSignal.any([timeout, signal]);
  const controller = new AbortController();
  const abortFrom = (source) => controller.abort(source.reason);
  for (const source of [timeout, signal]) {
    if (source.aborted) {
      abortFrom(source);
      break;
    }
    source.addEventListener("abort", () => abortFrom(source), { once: true });
  }
  return controller.signal;
}

async function requestJson({ fetchImpl, url, method = "GET", body, timeoutMs, signal }) {

  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: requestSignal(timeoutMs, signal),
    });
  } catch (cause) {
    if (signal?.aborted) throw abortError(signal);
    const error = new Error(`gpu-managed Ollama transport failed: ${text(cause?.message || cause)}`, { cause });
    error.retryableTransport = isTransientTransportFailure(cause);
    throw error;
  }

  if (!response.ok) {
    let detail = "";
    try { detail = text(await response.text()); } catch { /* diagnostic only */ }
    const error = new Error(`gpu-managed Ollama request failed (${response.status}): ${detail || response.statusText || url}`);
    error.statusCode = response.status;
    const retryAfter = Number.parseFloat(String(response.headers?.get?.("retry-after") || ""));
    if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfterMs = Math.ceil(retryAfter * 1000);
    throw error;
  }
  return response.json();
}

async function requestJsonWithRetry(options) {
  const deadline = Date.now() + Math.max(1000, Number(options.timeoutMs) || 3600000);
  let delayMs = 250;
  while (true) {
    const remainingMs = deadline - Date.now();
    try {
      return await requestJson({ ...options, timeoutMs: Math.min(30000, Math.max(1000, remainingMs)) });
    } catch (error) {
      if (options.signal?.aborted) throw abortError(options.signal);
      const retryable = error?.retryableTransport === true || [502, 503, 504].includes(error?.statusCode);
      if (!retryable || Date.now() >= deadline) throw error;
      const waitMs = Math.min(deadline - Date.now(), error.retryAfterMs || delayMs);
      await new Promise((resolve) => setTimeout(resolve, Math.max(50, waitMs)));
      delayMs = Math.min(5000, delayMs * 2);
    }
  }
}

function remoteJobId(result = {}) {
  return text(result.remoteJobId || result.jobId || result.id);
}

function terminalStatus(value = "") {
  const status = text(value).toLowerCase();
  if (["success", "succeeded", "complete", "completed", "done"].includes(status)) return "success";
  if (["cancel", "cancelled", "canceled"].includes(status)) return "cancelled";
  if (["fail", "failed", "error", "defective"].includes(status)) return "fail";
  return "";
}

function isInterruptedComfyUiResult(status = {}) {
  const detail = status?.error?.message ?? status?.error ?? status?.message ?? status;
  let result = detail;
  if (typeof detail === "string") {
    try { result = JSON.parse(detail); } catch { return false; }
  }
  if (!result || typeof result !== "object" || result.completed !== false) return false;
  return Array.isArray(result.messages)
    && result.messages.some((entry) => Array.isArray(entry) && entry[0] === "execution_interrupted");
}

function resultContent(result = {}) {
  if (result?.result && typeof result.result === "object") return result.result;
  return result;
}

function defaultHandleId(model, messages) {
  const digest = crypto.createHash("sha1")
    .update(`${model}\n${JSON.stringify(messages)}`)
    .digest("hex")
    .slice(0, 16);
  return `managed-ollama-${digest}-${Date.now().toString(36)}`;
}

async function cancelHousekeeperJob({ fetchImpl, managerUrl, remoteJobId = "", handleId = "" } = {}) {
  const body = {
    ...(text(remoteJobId) ? { remoteJobId: text(remoteJobId) } : {}),
    ...(text(handleId) ? { handleId: text(handleId) } : {}),
  };
  if (!Object.keys(body).length) return null;

  const cancellation = await requestJsonWithRetry({
    fetchImpl,
    url: `${text(managerUrl).replace(/\/+$/u, "")}/cancel`,

    method: "POST",
    body,
    timeoutMs: 5000,
  });
  if (!cancellation?.accepted) {
    throw new Error(`gpu-managed job cancellation was rejected: ${text(cancellation?.error || "unknown error")}`);
  }

  const initialStatus = terminalStatus(cancellation.status);
  if (initialStatus) return cancellation;
  const resolvedId = text(remoteJobId || cancellation.remoteJobId);
  if (!resolvedId) return cancellation;

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const status = await requestJsonWithRetry({
      fetchImpl,
      url: `${text(managerUrl).replace(/\/+$/u, "")}/job/${encodeURIComponent(resolvedId)}`,
      timeoutMs: Math.min(1000, Math.max(50, deadline - Date.now())),

    });
    if (terminalStatus(status?.status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`gpu-managed job ${resolvedId} did not stop after cancellation was requested`);
}


async function waitForManagedJob({
  fetchImpl,
  managerUrl,
  remoteId,
  timeoutMs,
  pollIntervalMs,
  signal,
  onStatus,
  jobLabel = "gpu-managed job",
} = {}) {

  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 3600000);
  let supportsLongPoll = true;
  while (Date.now() <= deadline) {
    if (signal?.aborted) throw abortError(signal);
    let status;
    if (supportsLongPoll) {
      const waitMs = Math.max(0, Math.min(20000, deadline - Date.now() - 250));
      try {
        status = await requestJsonWithRetry({
          fetchImpl,
          url: `${managerUrl}/job/${encodeURIComponent(remoteId)}/wait?timeoutMs=${waitMs}`,
          timeoutMs: Math.min(30000, Math.max(1000, waitMs + 1000)),
          signal,
        });
      } catch (error) {
        if (error?.statusCode !== 404) throw error;
        status = await requestJsonWithRetry({
          fetchImpl,
          url: `${managerUrl}/job/${encodeURIComponent(remoteId)}`,
          timeoutMs: Math.min(30000, Math.max(1000, deadline - Date.now())),
          signal,
        });
        supportsLongPoll = false;
      }
    } else {
      status = await requestJsonWithRetry({
        fetchImpl,
        url: `${managerUrl}/job/${encodeURIComponent(remoteId)}`,
        timeoutMs: Math.min(30000, Math.max(1000, deadline - Date.now())),
        signal,
      });
    }
    const terminal = terminalStatus(status?.status);
    if (terminal) onStatus?.(status);
    if (terminal === "success") {
      const content = resultContent(status);
      if (!content || typeof content !== "object" || Array.isArray(content)) return content;
      const executionHostId = text(status?.executionHostId);
      return executionHostId ? { ...content, executionHostId } : content;
    }
    if (terminal === "fail") {
      const error = new Error(`${jobLabel} failed: ${text(status?.error?.message || status?.error || status?.message || "unknown error")}`);
      error.jobStatus = status;
      throw error;
    }
    if (terminal === "cancelled") throw new Error("gpu-managed job was cancelled");
    if (supportsLongPoll) continue;
    const delayMs = Math.max(50, Number(pollIntervalMs) || 500);

    if (signal) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();

        }, delayMs);

        const onAbort = () => {
          clearTimeout(timer);
          reject(abortError(signal));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    } else {

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error(`${jobLabel} timed out after ${timeoutMs}ms`);

}

/** Submit a non-Ollama GPU job to the housekeeper and wait for its result. */
export async function submitManagedGpuJob({
  runtimeName,
  profileName,
  jobSpec,
  managerUrl = "",
  providerUrl = "",
  deviceId = process.env.PYA_GPU_DEVICE_ID || "",
  targetHostId = "",
  sessionAffinityKey = "",
  hostId = process.env.PYA_GPU_HOST_ID || "",
  username = process.env.PYA_GPU_USERNAME || "",
  workerId = "pyash-managed-gpu-client",
  dischargeAllowed = true,
  handleId = "",
  fetchImpl = globalThis.fetch,
  signal,
  onStatus,
  timeoutMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || "3600000"), 10) || 3600000,
  pollIntervalMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_POLL_MS || "500"), 10) || 500,
  vramRequiredMb,
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("managed GPU job requires fetch");
  const explicitManager = text(managerUrl || process.env.PYA_GPU_HOUSEKEEPER_URL || process.env.GPU_HOUSEKEEPER_URL);
  const resolvedManager = explicitManager
    ? explicitManager.replace(/\/+$/u, "")
    : (fetchImpl === DEFAULT_FETCH ? resolveGpuHousekeeperUrl({ ollamaUrl: providerUrl }) : "");
  if (!resolvedManager) throw new Error("managed GPU job requires PYA_GPU_HOUSEKEEPER_URL");
  const normalizedRuntime = text(runtimeName);
  const normalizedProfile = text(profileName) || normalizedRuntime;
  if (!normalizedRuntime || !normalizedProfile || !jobSpec || typeof jobSpec !== "object") {
    throw new Error("managed GPU job requires runtimeName, profileName, and jobSpec");
  }
  const inferenceKind = normalizedRuntime === "ollama"
    && ["ollama-chat", "ollama-generate"].includes(text(jobSpec.kind).toLowerCase());
  const provisioningKind = normalizedRuntime === "ollama" && text(jobSpec.kind).toLowerCase() === "ollama-ensure-model";
  // Strata/Qwen4 reserves 10GB; other managed GPU runtimes keep the 12GB default.
  const configuredVram = Number.parseInt(String(
    (inferenceKind ? process.env.PYA_OLLAMA_VRAM_REQUIRED_MB : "")
      || process.env.PYA_GPU_VRAM_REQUIRED_MB
      || (normalizedRuntime === "ollama" ? "" : (normalizedRuntime === "strata" ? "10000" : "12000"))
  ), 10);
  const requestedVram = Number(vramRequiredMb) > 0
    ? Math.trunc(Number(vramRequiredMb))
    : (Number.isFinite(configuredVram) && configuredVram > 0 ? configuredVram : 0);
  if (provisioningKind && requestedVram <= 0) {
    throw new Error("managed Ollama provisioning requires an explicit vramRequiredMb");
  }
  const resourceRequest = {
    ...(requestedVram > 0 ? { vramRequiredMb: requestedVram } : {}),
    ...(jobSpec.resourceRequest && typeof jobSpec.resourceRequest === "object" ? jobSpec.resourceRequest : {}),
  };
  const normalizedJobSpec = { ...jobSpec };
  if (Object.keys(resourceRequest).length) normalizedJobSpec.resourceRequest = resourceRequest;
  else delete normalizedJobSpec.resourceRequest;
  const baseHandleId = text(handleId) || `managed-${normalizedRuntime}-${crypto.randomUUID()}`;
  let interruptedRetries = 0;
  let id = "";
  let activeHandleId = baseHandleId;
  while (true) {
    activeHandleId = interruptedRetries
      ? `${baseHandleId}-retry-${interruptedRetries}`
      : baseHandleId;
    try {
      const submit = await requestJsonWithRetry({
        fetchImpl,
        url: `${resolvedManager}/submit`,
        method: "POST",
        timeoutMs,
        signal,
        body: {
          handleId: activeHandleId,
          ...sourceFields({ hostId, username, workerId }),
          runtimeName: normalizedRuntime,
          profileName: normalizedProfile,
          dischargeAllowed: dischargeAllowed !== false,
          ...(text(deviceId) ? { deviceId: text(deviceId) } : {}),
          ...(text(targetHostId) ? { targetHostId: text(targetHostId).toLowerCase() } : {}),
          ...(text(sessionAffinityKey) ? { sessionAffinityKey: text(sessionAffinityKey) } : {}),
          jobSpec: normalizedJobSpec,
        },
      });
      id = remoteJobId(submit);
      if (!id) throw new Error(`gpu-managed ${normalizedRuntime} submit returned no remote job id`);
      const result = await waitForManagedJob({
        fetchImpl,
        managerUrl: resolvedManager,
        remoteId: id,
        timeoutMs,
        pollIntervalMs,
        signal,
        onStatus,
        jobLabel: `gpu-managed ${normalizedRuntime} job`,
      });
      return { ...result, remoteJobId: id };
    } catch (error) {
      if (signal?.aborted) {
        try {
          await cancelHousekeeperJob({
            fetchImpl,
            managerUrl: resolvedManager,
            remoteJobId: id,
            handleId: activeHandleId,
          });
        } catch (cancelError) {
          throw new Error(`gpu-managed job cancellation failed: ${text(cancelError?.message || cancelError)}`, { cause: cancelError });
        }
        throw abortError(signal);
      }
      if (normalizedRuntime === "comfyui"
        && interruptedRetries === 0
        && isInterruptedComfyUiResult(error?.jobStatus)) {
        interruptedRetries += 1;
        id = "";
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      throw error;
    }
  }
}

/** Check or explicitly provision an exact Ollama tag through gpu-housekeeper. */
export async function ensureManagedOllamaModel({
  model = "",
  managerUrl = "",
  providerUrl = "",
  deviceId = process.env.PYA_GPU_DEVICE_ID || "",
  targetHostId = "",
  vramRequiredMb = Number.parseInt(String(
    process.env.PYA_OLLAMA_VRAM_REQUIRED_MB || process.env.PYA_GPU_VRAM_REQUIRED_MB || ""
  ), 10) || 0,
  ramRequiredMb = 0,
  diskRequiredMb = 0,
  modelSizeEstimateMb = 0,
  pullIfMissing = false,
  dischargeAllowed = true,
  handleId = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || "3600000"), 10) || 3600000,
  pollIntervalMs = Number.parseInt(String(process.env.PYA_GPU_MANAGER_POLL_MS || "500"), 10) || 500,
} = {}) {
  const exactModel = text(model);
  if (!exactModel) throw new Error("managed Ollama provisioning requires an exact model tag");
  if (!Number.isFinite(Number(vramRequiredMb)) || Number(vramRequiredMb) <= 0) {
    throw new Error("managed Ollama provisioning requires an explicit vramRequiredMb");
  }
  const hasModelSizeEstimate = Number.isFinite(Number(modelSizeEstimateMb)) && Number(modelSizeEstimateMb) > 0;
  const hasAbsoluteDiskRequirement = Number.isFinite(Number(diskRequiredMb)) && Number(diskRequiredMb) > 0;
  if (pullIfMissing && !hasModelSizeEstimate && !hasAbsoluteDiskRequirement) {
    throw new Error("managed Ollama model pulls require modelSizeEstimateMb or diskRequiredMb");
  }
  const resourceRequest = {
    vramRequiredMb: Math.trunc(Number(vramRequiredMb)),
    ...(Number(ramRequiredMb) > 0 ? { ramRequiredMb: Math.floor(Number(ramRequiredMb)) } : {}),
    ...(hasAbsoluteDiskRequirement ? { diskRequiredMb: Math.floor(Number(diskRequiredMb)) } : {}),
    ...(hasModelSizeEstimate ? { modelSizeEstimateMb: Math.ceil(Number(modelSizeEstimateMb)) } : {}),
    ...(text(deviceId) ? { deviceId: text(deviceId) } : {}),
  };
  return submitManagedGpuJob({
    runtimeName: "ollama",
    profileName: exactModel,
    managerUrl,
    providerUrl,
    deviceId,
    targetHostId,
    dischargeAllowed,
    handleId,
    fetchImpl,
    timeoutMs,
    pollIntervalMs,
    vramRequiredMb: resourceRequest.vramRequiredMb,
    jobSpec: {
      kind: "ollama-ensure-model",
      resourceRequest,
      payload: {
        model: exactModel,
        pullIfMissing: Boolean(pullIfMissing),
      },
    },
  });
}

/**
 * Submit a Strata text request through Housekeeper while preserving the
 * response shape used by the existing text-processing callers. The legacy
 * callers still use requestManagedOllamaChat; backend selection comes from
 * the nearest runtime.pya/default.pya rather than from a model-name branch.
 */
async function requestManagedStrataChat({
  model,
  messages = [],
  tools = [],
  options = {},
  format = "",
  managerUrl = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = 1800000,
  queueWaitTimeoutMs = 21600000,
  pollIntervalMs = 500,
  vramRequiredMb = 20000,
  deviceId = process.env.PYA_GPU_DEVICE_ID || "",
  hostId = process.env.PYA_GPU_HOST_ID || "",
  username = process.env.PYA_GPU_USERNAME || "",
  workerId = "pyash-managed-strata",
  dischargeAllowed = true,
  signal,
} = {}) {
  const normalizedFormat = format && typeof format === "object"
    ? (["text", "json_object", "json_schema"].includes(text(format.type).toLowerCase())
      ? format
      : {
        type: "json_schema",
        json_schema: {
          name: "pyash_response",
          schema: format,
        },
      })
    : (text(format).toLowerCase() === "json"
      ? { type: "json_object" }
      : (text(format).toLowerCase() === "text" ? { type: "text" } : null));
  const payloadOptions = options && typeof options === "object" ? options : {};
  const payload = {
    model: text(model),
    messages: Array.isArray(messages) ? messages : [],
    stream: false,
    ...(Array.isArray(tools) && tools.length ? { tools } : {}),
    ...(Number.isFinite(Number(payloadOptions.temperature)) ? { temperature: Number(payloadOptions.temperature) } : {}),
    ...(Number.isFinite(Number(payloadOptions.top_p)) ? { top_p: Number(payloadOptions.top_p) } : {}),
    ...(Number.isFinite(Number(payloadOptions.topP)) ? { top_p: Number(payloadOptions.topP) } : {}),
    ...(Number.isFinite(Number(payloadOptions.num_predict))
      ? { max_tokens: Number(payloadOptions.num_predict) }
      : Number.isFinite(Number(payloadOptions.max_tokens))
        ? { max_tokens: Number(payloadOptions.max_tokens) }
        : {}),
    ...(normalizedFormat ? { response_format: normalizedFormat } : {}),
  };
  const result = await submitManagedGpuJob({
    runtimeName: "strata",
    profileName: text(model),
    managerUrl,
    hostId,
    username,
    workerId,
    deviceId,
    dischargeAllowed,
    fetchImpl,
    signal,
    timeoutMs: Math.max(Number(timeoutMs) || 0, Number(queueWaitTimeoutMs) || 0, 1000),
    pollIntervalMs,
    vramRequiredMb: Number(vramRequiredMb) > 0 ? Number(vramRequiredMb) : 20000,
    jobSpec: {
      kind: "strata-chat",
      payload,
    },
  });
  const message = result?.choices?.[0]?.message ?? {};
  const content = normalizeManagedMessageContent(message.content)
    || normalizeManagedMessageContent(result?.response);
  return {
    response: content,
    message: {
      role: text(message.role) || "assistant",
      content,
      ...(Array.isArray(message.tool_calls) && message.tool_calls.length ? { tool_calls: message.tool_calls } : {}),
    },
    usage: result?.usage ?? null,
    raw: result,
  };
}

/** Submit a text request through Housekeeper's model-routing llm pool. */
async function requestManagedLlmChat({
  messages = [],
  tools = [],
  options = {},
  format = "",
  managerUrl = "",
  env = process.env,
  cwd = process.cwd(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 1800000,
  queueWaitTimeoutMs = 21600000,
  pollIntervalMs = 500,
  vramRequiredMb = Number.parseInt(String(env.PYA_LLM_VRAM_REQUIRED_MB || "11600"), 10) || 11600,
  deviceId = env.PYA_GPU_DEVICE_ID || "",
  sessionAffinityKey = "",
  hostId = env.PYA_GPU_HOST_ID || "",
  username = env.PYA_GPU_USERNAME || "",
  workerId = "pyash-managed-llm",
  dischargeAllowed = true,
  signal,
} = {}) {
  const payload = await buildChatCompletionsRequest({
    model: "llm",
    messages: Array.isArray(messages) ? messages : [],
    tools: Array.isArray(tools) ? tools : [],
    stream: false,
    ...(Number.isFinite(Number(options?.temperature)) ? { temperature: Number(options.temperature) } : {}),
    ...(Number.isFinite(Number(options?.top_p)) ? { topP: Number(options.top_p) } : {}),
    ...(Number.isFinite(Number(options?.topP)) ? { topP: Number(options.topP) } : {}),
  });
  const maxTokens = Number(options?.num_predict ?? options?.max_tokens);
  if (Number.isFinite(maxTokens) && maxTokens > 0) payload.max_tokens = Math.trunc(maxTokens);
  if (format && typeof format === "object") payload.response_format = format;
  else if (text(format).toLowerCase() === "json") payload.response_format = { type: "json_object" };

  const result = await submitManagedGpuJob({
    runtimeName: "llm",
    profileName: "llm",
    managerUrl: managerUrl || env.PYA_GPU_HOUSEKEEPER_URL || env.GPU_HOUSEKEEPER_URL
      || resolveGpuHousekeeperUrl({ env, cwd }),
    sessionAffinityKey,
    hostId,
    username,
    workerId,
    deviceId,
    dischargeAllowed,
    fetchImpl,
    signal,
    timeoutMs: Number(timeoutMs) || 1800000,
    queueWaitTimeoutMs,
    pollIntervalMs,
    vramRequiredMb: Number(vramRequiredMb) > 0 ? Number(vramRequiredMb) : 11600,
    jobSpec: { kind: "llm-chat", payload },
  });
  const message = result?.choices?.[0]?.message ?? {};
  const content = normalizeManagedMessageContent(message.content)
    || normalizeManagedMessageContent(result?.response);
  return {
    response: content,
    message: {
      role: text(message.role) || "assistant",
      content,
      ...(Array.isArray(message.tool_calls) && message.tool_calls.length ? { tool_calls: message.tool_calls } : {}),
    },
    usage: result?.usage ?? null,
    raw: result,
  };
}

export async function requestManagedOllamaChat({
  model = "",
  runtimePath = "",
  cwd = process.cwd(),
  env = process.env,
  messages = [],
  tools = [],
  options = {},
  format = "",
  think = false,
  keepAlive = 300,
  ollamaUrl = "",
  managerUrl = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = Number.parseInt(String(env.PYA_GPU_MANAGER_TIMEOUT_MS || process.env.PYA_GPU_MANAGER_TIMEOUT_MS || "1800000"), 10) || 1800000,
  queueWaitTimeoutMs = Number.parseInt(String(
    env.PYA_GPU_MANAGER_TIMEOUT_MS
      || process.env.PYA_GPU_MANAGER_TIMEOUT_MS
      || resolveConfiguredNumber("gpu queue wait milliseconds", { cwd })
      || "21600000"
  ), 10) || 21600000,
  pollIntervalMs = Number.parseInt(String(env.PYA_GPU_MANAGER_POLL_MS || process.env.PYA_GPU_MANAGER_POLL_MS || "500"), 10) || 500,
  vramRequiredMb = Number.parseInt(String(
    env.PYA_OLLAMA_VRAM_REQUIRED_MB
      || process.env.PYA_OLLAMA_VRAM_REQUIRED_MB
      || env.PYA_GPU_VRAM_REQUIRED_MB
      || process.env.PYA_GPU_VRAM_REQUIRED_MB
      || ""
  ), 10) || 0,
  deviceId = env.PYA_GPU_DEVICE_ID || process.env.PYA_GPU_DEVICE_ID || "",
  sessionAffinityKey = "",
  hostId = env.PYA_GPU_HOST_ID || process.env.PYA_GPU_HOST_ID || "",
  username = env.PYA_GPU_USERNAME || process.env.PYA_GPU_USERNAME || "",
  workerId = "pyash-managed-ollama",
  dischargeAllowed = true,
  requireManager = envFlag(env.PYA_GPU_MANAGER_REQUIRED, false),
  allowDirect = envFlag(env.PYA_GPU_MANAGER_ALLOW_DIRECT, false),
  signal,
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("managed Ollama requires fetch");
  const backend = normalizedTextBackend(resolveTextBackend("", { env, cwd, runtimePath }));
  if (backend === "llm") {
    return requestManagedLlmChat({
      messages,
      tools,
      options,
      format,
      managerUrl,
      env,
      cwd,
      fetchImpl,
      timeoutMs,
      queueWaitTimeoutMs,
      pollIntervalMs,
      vramRequiredMb: Number.parseInt(String(env.PYA_LLM_VRAM_REQUIRED_MB || "11600"), 10) || 11600,
      deviceId,
      sessionAffinityKey,
      hostId,
      username,
      workerId: "pyash-managed-llm",
      dischargeAllowed,
      signal,
    });
  }
  const normalizedModel = resolveTextModel(model, { env, cwd, runtimePath });
  if (!normalizedModel) throw new Error("managed Ollama requires a model");
  if (backend === "strata") {
    return requestManagedStrataChat({
      model: normalizedModel,
      messages,
      tools,
      options,
      format,
      managerUrl,
      fetchImpl,
      timeoutMs,
      queueWaitTimeoutMs,
      pollIntervalMs,
      vramRequiredMb: Number(vramRequiredMb) > 0 ? vramRequiredMb : 20000,
      deviceId,
      hostId,
      username,
      workerId,
      dischargeAllowed,
      signal,
    });
  }
  const base = stripApiPath(
    ollamaUrl
      || env.OLLAMA_HOST
      || process.env.OLLAMA_HOST
      || resolveConfiguredText("ollama host", { cwd }),
  );
  if (!base) throw new Error("managed Ollama requires a configured Ollama host");
  const explicitManager = text(managerUrl || process.env.PYA_GPU_HOUSEKEEPER_URL || process.env.GPU_HOUSEKEEPER_URL);
  // An explicit direct mode is useful for a single-flight recovery when the
  // housekeeper control plane is healthy but its one-slot queue is wedged.
  // Keep the opt-in guard here so ordinary reporter runs remain managed.
  const resolvedManager = allowDirect
    ? ""
    : (explicitManager
      ? explicitManager.replace(/\/+$/u, "")
      : (fetchImpl === DEFAULT_FETCH ? resolveGpuHousekeeperUrl({ ollamaUrl: base, env, cwd }) : ""));
  const payload = {
    model: normalizedModel,
    messages: Array.isArray(messages) ? messages : [],
    ...(Array.isArray(tools) && tools.length ? { tools } : {}),
    stream: false,
    think: Boolean(think),
    keep_alive: keepAlive,
    options: { ...options },
    ...(format && typeof format === "object"
      ? { format }
      : (text(format) ? { format: text(format) } : {})),
  };

  if (!resolvedManager) {
    if (requireManager && !allowDirect) {
      throw new Error("managed Ollama requires PYA_GPU_HOUSEKEEPER_URL; direct remote GPU requests are disabled");
    }
    const direct = await requestJson({
      fetchImpl,
      url: `${base}/api/chat`,
      method: "POST",
      body: payload,
      timeoutMs,
      signal,
    });
    if (direct?.message && typeof direct.message === "object") {
      direct.message.content = normalizeManagedMessageContent(direct.message.content);
    }
    if (direct && Object.prototype.hasOwnProperty.call(direct, "response")) {
      direct.response = normalizeManagedMessageContent(direct.response);
    }
    return direct;
  }

  const handleId = defaultHandleId(normalizedModel, payload.messages);
  let id = "";
  try {

    const submit = await requestJsonWithRetry({

      fetchImpl,
      url: `${resolvedManager}/submit`,
      method: "POST",
      timeoutMs,


      body: {
        handleId,
        ...sourceFields({ hostId, username, workerId }),
        runtimeName: "ollama",
        profileName: normalizedModel,
        dischargeAllowed: dischargeAllowed !== false,
        ...(text(deviceId) ? { deviceId: text(deviceId) } : {}),
        ...(text(sessionAffinityKey) ? { sessionAffinityKey: text(sessionAffinityKey) } : {}),
        jobSpec: {
          kind: "ollama-chat",
          ...(Number(vramRequiredMb) > 0 ? { resourceRequest: { vramRequiredMb: Math.trunc(Number(vramRequiredMb)) } } : {}),
          payload,
        },
      },
    });
    id = remoteJobId(submit);
    if (!id) {
      if (submit?.message?.content || submit?.response) return submit;
      throw new Error("gpu-managed Ollama submit returned no remote job id");
    }
    return await waitForManagedJob({
      fetchImpl,
      managerUrl: resolvedManager,
      remoteId: id,
      timeoutMs: Math.max(1000, Number(queueWaitTimeoutMs) || 21600000),
      pollIntervalMs,
      signal,

      jobLabel: "gpu-managed Ollama job",

    });
  } catch (error) {
    if (signal?.aborted) {
      try {

        await cancelHousekeeperJob({
          fetchImpl,
          managerUrl: resolvedManager,
          remoteJobId: id,
          handleId,
        });

      } catch (cancelError) {
        throw new Error(`gpu-managed Ollama cancellation failed: ${text(cancelError?.message || cancelError)}`, { cause: cancelError });
      }
      throw abortError(signal);
    }
    throw error;
  }
}
