#!/usr/bin/env node

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectProviders, providerLines } from "./housekeeper_providers.mjs";

export const REQUEST_TIMEOUT_MS = 5_000;
export const HOSTS = Object.freeze([
  Object.freeze({ id: "mriczo", label: "mriczo", baseUrl: "http://mriczo:18886" }),
  Object.freeze({ id: "swac", label: "SWAC", baseUrl: "http://swac:18886" }),
  Object.freeze({ id: "macstudio", label: "Mac Studio", baseUrl: "http://macstudio:18886" }),
]);

const ENDPOINTS = Object.freeze(["health", "queue", "snapshot"]);
const numberFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOrNull(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function booleanOrNull(value) {
  return typeof value === "boolean" ? value : null;
}

function errorMessage(error, timeoutMs) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return `timed out after ${timeoutMs}ms`;
  return error?.message ?? String(error);
}

async function getJson(url, { fetchImpl, timeoutMs }) {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response?.ok) {
    const status = response?.status ?? "unknown";
    const statusText = textOrNull(response?.statusText);
    throw new Error(`HTTP ${status}${statusText ? ` ${statusText}` : ""}`);
  }

  let payload;
  try {
    payload = JSON.parse(await response.text());
  } catch (error) {
    throw new Error(`invalid JSON response: ${error?.message ?? String(error)}`);
  }
  if (!isRecord(payload)) throw new Error("invalid JSON response: expected an object");
  return payload;
}

function normalizePromptProgress(progress) {
  if (!isRecord(progress)) return null;
  const fields = ["promptTokens", "cachedTokens", "uncachedTokens", "uncachedLeft", "progressPercent"]
    .map((name) => numberOrNull(progress[name]));
  if (fields.some((value) => value === null)) return null;
  return {
    promptTokens: fields[0],
    cachedTokens: fields[1],
    uncachedTokens: fields[2],
    uncachedLeft: fields[3],
    progressPercent: fields[4],
  };
}

function normalizeHealth(payload) {
  return {
    status: textOrNull(payload.status) ?? "unknown",
    ready: booleanOrNull(payload.ready),
    acceptingJobs: booleanOrNull(payload.acceptingJobs),
    dispatchPaused: booleanOrNull(payload.dispatchPaused),
  };
}

function normalizeSnapshot(payload) {
  const devices = Array.isArray(payload.devices) ? payload.devices : [];
  const executionSlots = Array.isArray(payload.executionSlots) ? payload.executionSlots : [];
  const runtimes = Array.isArray(payload.runtimes) ? payload.runtimes : [];

  return {
    devices: devices.filter(isRecord).map((device) => ({
      deviceId: textOrNull(device.deviceId) ?? "unknown",
      vramTotalMb: numberOrNull(device.vramTotalMb),
      vramUsedMb: numberOrNull(device.vramUsedMb),
      vramFreeMb: numberOrNull(device.vramFreeMb),
      gpuUtilization: numberOrNull(device.gpuUtilization),
      utilizationProxy: textOrNull(device.utilizationProxy),
    })),
    executionSlots: executionSlots.filter(isRecord).map((slot) => ({
      deviceId: textOrNull(slot.deviceId) ?? "unknown",
      busy: booleanOrNull(slot.busy),
      jobCount: Array.isArray(slot.jobs) ? slot.jobs.length : null,
    })),
    runtimes: runtimes.filter(isRecord).map((runtime) => ({
      runtimeName: textOrNull(runtime.runtimeName) ?? "unknown",
      status: textOrNull(runtime.status) ?? "unknown",
      loaded: booleanOrNull(runtime.loaded),
      model: textOrNull(runtime.model),
      gpuObserved: booleanOrNull(runtime.gpuObserved),
      stage: textOrNull(runtime.stage),
      promptProgress: normalizePromptProgress(runtime.promptProgress),
      slotCount: numberOrNull(runtime.slotCount),
      cacheRamMb: numberOrNull(runtime.cacheRamMb),
      cacheRamKnown: booleanOrNull(runtime.cacheRamKnown),
      snapshotCache: booleanOrNull(runtime.snapshotCache),
      cacheDiskMb: numberOrNull(runtime.cacheDiskMb),
      snapshotSummary: isRecord(runtime.snapshotSummary) ? {
        lastAction: textOrNull(runtime.snapshotSummary.lastAction),
        count: numberOrNull(runtime.snapshotSummary.count),
        mostRecentTag: textOrNull(runtime.snapshotSummary.mostRecentTag) ?? "",
      } : null,
    })),
  };
}

function normalizeQueue(payload, hostId, runtimes) {
  if (!Array.isArray(payload.jobs)) throw new Error("invalid queue response: jobs must be an array");
  const localJobs = payload.jobs.filter((job) => isRecord(job) && job.executionHostId === hostId);

  return {
    localQueuedCount: numberOrNull(payload.localQueuedCount),
    localRunningCount: numberOrNull(payload.localRunningCount),
    dispatchPaused: booleanOrNull(payload.dispatchPaused),
    recentOffloads: Array.isArray(payload.recentOffloads)
      ? payload.recentOffloads.filter(isRecord).slice(0, 3).map((offload) => ({
          jobId: textOrNull(offload.jobId) ?? "",
          model: textOrNull(offload.model) ?? "",
          status: textOrNull(offload.status) ?? "",
          seconds: numberOrNull(offload.seconds),
        }))
      : [],
    jobs: localJobs.map((job) => {
      const runtimeName = textOrNull(job.runtimeName) ?? "unknown";
      const runtimeModel = runtimes.find((runtime) => runtime.runtimeName === runtimeName)?.model;
      const source = isRecord(job.source) ? textOrNull(job.source.hostId) : null;
      return {
        id: textOrNull(job.remoteJobId) ?? textOrNull(job.jobId) ?? textOrNull(job.id) ?? "unknown",
        status: textOrNull(job.status) ?? "unknown",
        runtimeName,
        model: textOrNull(job.model) ?? textOrNull(job.modelName) ?? runtimeModel ?? textOrNull(job.profileName),
        executionHostId: hostId,
        sourceHostId: source ?? textOrNull(job.originHostId),
        sessionTag: textOrNull(job.sessionTag) ?? "",
        submittedAt: textOrNull(job.submittedAt) ?? "",
        startedAt: textOrNull(job.startedAt) ?? "",
        snapshotRestore: isRecord(job.snapshotRestore) ? textOrNull(job.snapshotRestore.outcome) ?? "" : "",
        offload: runtimeName === "commandcode"
          || (isRecord(job.route) && textOrNull(job.route.selectionPolicy) === "commandcode-overflow"),
      };
    }),
  };
}

async function readEndpoint(host, endpoint, options) {
  const payload = await getJson(`${host.baseUrl}/${endpoint}`, options);
  if (endpoint === "health") return normalizeHealth(payload);
  if (endpoint === "queue") return payload;
  return normalizeSnapshot(payload);
}

export async function collectHousekeeperStatus({
  fetchImpl = globalThis.fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeoutMs must be a positive integer");

  const hosts = await Promise.all(HOSTS.map(async (host) => {
    const errors = {};
    const values = {};
    await Promise.all(ENDPOINTS.map(async (endpoint) => {
      try {
        values[endpoint] = await readEndpoint(host, endpoint, { fetchImpl, timeoutMs });
      } catch (error) {
        errors[endpoint] = errorMessage(error, timeoutMs);
      }
    }));

    const snapshot = values.snapshot ?? null;
    const runtimes = snapshot?.runtimes ?? [];
    let queue = null;
    if (values.queue) {
      try {
        queue = normalizeQueue(values.queue, host.id, runtimes);
      } catch (error) {
        errors.queue = errorMessage(error, timeoutMs);
      }
    }

    return {
      id: host.id,
      label: host.label,
      health: values.health ?? null,
      queue,
      snapshot,
      errors,
    };
  }));

  return { checkedAt: new Date().toISOString(), hosts };
}

function formatMb(value) {
  return value === null ? "?" : numberFormatter.format(value);
}

function hostState(host) {
  if (host.health?.ready === false || host.health?.acceptingJobs === false) return "NOT READY";
  if (Object.keys(host.errors).length > 0) return "PARTIAL";
  if (!host.queue || host.queue.localQueuedCount === null || host.queue.localRunningCount === null) return "UNKNOWN";
  if (host.queue.localQueuedCount > 0 || host.queue.localRunningCount > 0) return "QUEUE BUSY";
  return "QUEUE IDLE";
}

function formatHealth(host) {
  if (host.errors.health) return `unavailable (${host.errors.health})`;
  if (!host.health) return "unavailable";
  const parts = [host.health.status];
  if (host.health.ready !== null) parts.push(host.health.ready ? "ready" : "not ready");
  if (host.health.acceptingJobs !== null) parts.push(host.health.acceptingJobs ? "accepting jobs" : "not accepting jobs");
  return parts.join(" · ");
}

function formatDuration(seconds) {
  const total = Math.floor(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m${String(total % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}

function jobAgeSuffix(job, now) {
  // Queued jobs age from submission; running jobs from start (falling
  // back to submission when a host has not recorded a start yet).
  const stamp = job.status === "running"
    ? (job.startedAt || job.submittedAt)
    : (job.submittedAt || job.startedAt);
  if (!stamp) return "";
  const started = Date.parse(stamp);
  if (!Number.isFinite(started)) return "";
  return ` ${formatDuration(Math.max(0, Math.round((now.getTime() - started) / 1000)))}`;
}

function renderQueue(host, lines, now = new Date()) {
  if (host.errors.queue) {
    lines.push(`  Queue: unavailable (${host.errors.queue})`);
    return;
  }
  if (!host.queue) {
    lines.push("  Queue: unavailable");
    return;
  }
  lines.push(`  Queued: ${host.queue.localQueuedCount ?? "?"} · running: ${host.queue.localRunningCount ?? "?"}${host.queue.dispatchPaused === null ? "" : ` · dispatch ${host.queue.dispatchPaused ? "paused" : "active"}`}`);
  const offloadCount = host.queue.jobs.filter((job) => job.offload).length;
  if (offloadCount > 0) {
    lines.push(`  Offload: ${offloadCount} commandcode job${offloadCount === 1 ? "" : "s"} active`);
  }
  for (const offload of host.queue.recentOffloads ?? []) {
    const model = offload.model ? ` → ${offload.model}` : "";
    const seconds = offload.seconds !== null ? ` · ${offload.seconds.toFixed(1)}s` : "";
    lines.push(`  Recent offload: ${offload.jobId}${model} · ${offload.status}${seconds}`);
  }
  if (host.queue.jobs.length === 0) {
    lines.push("  Jobs: none assigned locally");
  } else {
    // Predecessor hints only when exactly one job of that runtime is
    // running: then the previous same-runtime job is its unambiguous
    // predecessor on an exclusive slot.
    const runningByRuntime = new Map();
    for (const job of host.queue.jobs) {
      if (job.status === "running") runningByRuntime.set(job.runtimeName, (runningByRuntime.get(job.runtimeName) ?? 0) + 1);
    }
    const predecessorByRuntime = new Map();
    for (const job of host.queue.jobs) {
      const previous = predecessorByRuntime.get(job.runtimeName);
      let hint = "";
      if (job.status === "queued" && previous?.status === "running" && runningByRuntime.get(job.runtimeName) === 1
          && previous.sessionTag && job.sessionTag) {
        hint = previous.sessionTag === job.sessionTag ? " · same session" : " · session change";
      }
      const session = job.sessionTag ? ` · session #${job.sessionTag}` : "";
      const restore = job.snapshotRestore && job.snapshotRestore !== "none" ? ` · restore ${job.snapshotRestore}` : "";
      const route = job.sourceHostId && job.sourceHostId !== "unknown" && job.sourceHostId !== job.executionHostId
        ? ` · from ${job.sourceHostId} → ${job.executionHostId}` : "";
      const offload = job.offload ? " · offload commandcode" : "";
      lines.push(`  ${job.id} · ${job.status}${jobAgeSuffix(job, now)} · ${job.runtimeName}${job.model ? ` · model ${job.model}` : ""}${session}${hint}${restore}${route}${offload}`);
      predecessorByRuntime.set(job.runtimeName, job);
    }
  }
}

function renderSnapshot(host, lines) {
  if (host.errors.snapshot) {
    lines.push(`  Snapshot: unavailable (${host.errors.snapshot})`);
    return;
  }
  if (!host.snapshot) {
    lines.push("  Snapshot: unavailable");
    return;
  }
  for (const device of host.snapshot.devices) {
    const gpu = device.gpuUtilization === null
      ? "GPU n/a"
      : device.utilizationProxy === "cpu"
        ? `CPU proxy ${formatMb(device.gpuUtilization)}%`
        : `GPU ${formatMb(device.gpuUtilization)}%`;
    lines.push(`  ${device.deviceId}: VRAM ${formatMb(device.vramUsedMb)}/${formatMb(device.vramTotalMb)} MB · ${formatMb(device.vramFreeMb)} MB free · ${gpu}`);
  }
  for (const slot of host.snapshot.executionSlots) {
    const busy = slot.busy === null ? "state unknown" : slot.busy ? "busy" : "idle";
    const jobs = slot.jobCount === null ? "" : ` · ${slot.jobCount} slot jobs`;
    lines.push(`  Slot ${slot.deviceId}: ${busy}${jobs}`);
  }
  for (const runtime of host.snapshot.runtimes) {
    const parts = [runtime.runtimeName, runtime.status];
    if (runtime.loaded !== null) parts.push(runtime.loaded ? "loaded" : "not loaded");
    if (runtime.model) parts.push(`model ${runtime.model}`);
    if (runtime.gpuObserved !== null) parts.push(runtime.gpuObserved ? "GPU observed" : "GPU not observed");
    lines.push(`  Runtime: ${parts.join(" · ")}`);
    // Detail rows keep the identity line short instead of wrapping one long
    // line: stage, prefill, cache and snapshot state each get their own row.
    const detail = [];
    if (runtime.stage) detail.push(`stage ${runtime.stage}`);
    if (runtime.promptProgress) {
      const p = runtime.promptProgress;
      detail.push(`prefill ${p.progressPercent}% · cached ${numberFormatter.format(p.cachedTokens)}/${numberFormatter.format(p.promptTokens)} · ${numberFormatter.format(p.uncachedLeft)} uncached left`);
    }
    if (runtime.slotCount) detail.push(`slots ${runtime.slotCount}`);
    if (runtime.cacheRamKnown === true) {
      detail.push(runtime.cacheRamMb ? `cache RAM ${numberFormatter.format(runtime.cacheRamMb)} MB` : "cache RAM off");
    }
    if (runtime.cacheDiskMb > 0) detail.push(`disk limit ${numberFormatter.format(runtime.cacheDiskMb)} MiB`);
    if (runtime.snapshotCache === true) detail.push(`snapshots ${runtime.snapshotSummary?.lastAction ?? "configured"}`);
    if (runtime.snapshotSummary?.count) {
      detail.push(`snapshot index: ${runtime.snapshotSummary.count} saved${runtime.snapshotSummary.mostRecentTag ? ` · latest #${runtime.snapshotSummary.mostRecentTag}` : ""}`);
    }
    for (const row of detail) lines.push(`    ${row}`);
  }
}

function fleetTotalsLine(hosts) {
  // Local counts only: a forwarded job is counted on its execution host,
  // so summing local queues counts every job exactly once.
  let totalQueued = 0;
  let totalRunning = 0;
  let unreported = 0;
  for (const host of hosts) {
    if (host.queue?.localQueuedCount == null || host.queue?.localRunningCount == null) {
      unreported += 1;
      continue;
    }
    totalQueued += host.queue.localQueuedCount;
    totalRunning += host.queue.localRunningCount;
  }
  return `Fleet totals · queued: ${totalQueued} · running: ${totalRunning}` +
    (unreported ? ` · ${unreported} host${unreported === 1 ? "" : "s"} unavailable` : "");
}

export function renderStatus(result, now = new Date()) {
  const timestamp = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const lines = [`Housekeeper fleet status · ${timestamp}`];
  lines.push("Routing precedence · mriczo → SWAC → Mac Studio → external backups");
  lines.push(fleetTotalsLine(result.hosts));
  for (const host of result.hosts) {
    lines.push(`\n${host.label} (${host.id}) · ${hostState(host)}`);
    lines.push(`  Health: ${formatHealth(host)}`);
    renderQueue(host, lines, now);
    renderSnapshot(host, lines);
    for (const [endpoint, message] of Object.entries(host.errors)) {
      if (!["health", "queue", "snapshot"].includes(endpoint)) lines.push(`  ${endpoint}: ${message}`);
    }
  }
  if (result.providers) lines.push(...providerLines(result.hosts, result.providers));
  return lines.join("\n");
}

export async function main({
  fetchImpl = globalThis.fetch,
  readProviders = collectProviders,
  write = (text) => process.stdout.write(text),
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  const [result, providers] = await Promise.all([
    collectHousekeeperStatus({ fetchImpl, timeoutMs }), readProviders(),
  ]);
  result.providers = providers;
  write(`${renderStatus(result)}\n`);
  return result.hosts.some((host) => Object.keys(host.errors).length > 0) ? 1 : 0;
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  }
}
