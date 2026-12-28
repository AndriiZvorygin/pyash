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

// Start times are stored as UTC ISO stamps but shown in the operator's
// local time, so they line up with the wall clock. Returns "HH:MM:SS" or "".
function formatLocalClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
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
  const startup = isRecord(payload.startup) ? payload.startup : {};
  return {
    status: textOrNull(payload.status) ?? "unknown",
    ready: booleanOrNull(payload.ready),
    acceptingJobs: booleanOrNull(payload.acceptingJobs),
    dispatchPaused: booleanOrNull(payload.dispatchPaused),
    startupPhase: textOrNull(startup.phase) ?? "",
    startupState: textOrNull(startup.state) ?? "",
  };
}

function normalizeTokenUsage24h(payload) {
  if (!isRecord(payload)) return null;
  const numbers = ["windowHours", "jobCount", "promptTokens", "cachedPromptTokens",
    "cachedPromptShare", "outputTokens", "totalTokens"].map((name) => numberOrNull(payload[name]));
  const [windowHours, jobCount, promptTokens, cachedPromptTokens, cachedPromptShare, outputTokens, totalTokens] = numbers;
  if (windowHours === null || jobCount === null || promptTokens === null
    || outputTokens === null || totalTokens === null) return null;
  const rows = (value) => (Array.isArray(value) ? value : []).filter(isRecord);
  const usageRow = (row) => ({
    runtimeName: textOrNull(row.runtimeName) ?? "unknown",
    jobCount: numberOrNull(row.jobCount),
    promptTokens: numberOrNull(row.promptTokens),
    cachedPromptTokens: numberOrNull(row.cachedPromptTokens),
    outputTokens: numberOrNull(row.outputTokens),
    totalTokens: numberOrNull(row.totalTokens),
  });
  return {
    windowHours, jobCount, promptTokens, cachedPromptTokens, cachedPromptShare,
    outputTokens, totalTokens,
    byRuntime: rows(payload.byRuntime).map(usageRow),
    byModel: rows(payload.byModel).map((row) => ({ ...usageRow(row), modelName: textOrNull(row.modelName) })),
  };
}

function normalizeSnapshot(payload) {
  const devices = Array.isArray(payload.devices) ? payload.devices : [];
  const executionSlots = Array.isArray(payload.executionSlots) ? payload.executionSlots : [];
  const runtimes = Array.isArray(payload.runtimes) ? payload.runtimes : [];

  return {
    tokenUsage24h: normalizeTokenUsage24h(payload.tokenUsage24h),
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
          startedAt: textOrNull(offload.startedAt) ?? "",
          finishedAt: textOrNull(offload.finishedAt) ?? "",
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
        poolFamily: textOrNull(job.poolFamily) ?? "",
        submittedAt: textOrNull(job.submittedAt) ?? "",
        firstSubmittedAt: textOrNull(job.firstSubmittedAt) ?? textOrNull(job.submittedAt) ?? "",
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
  // While starting, show the sub-step so a slow startup is not
  // indistinguishable from a stuck one.
  if (!host.health.ready && host.health.startupPhase) parts.push(`starting: ${host.health.startupPhase}`);
  else if (!host.health.ready && host.health.startupState) parts.push(`starting: ${host.health.startupState}`);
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
  // Queue age runs from the first housekeeper arrival, not the current
  // host's receipt time; running jobs age from their start (falling back
  // to first submission when a host has not recorded a start yet).
  const firstSubmitted = job.firstSubmittedAt || job.submittedAt;
  const stamp = job.status === "running"
    ? (job.startedAt || firstSubmitted)
    : (firstSubmitted || job.startedAt);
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
    const when = offload.startedAt ? ` · start ${formatLocalClock(offload.startedAt)}`
      : offload.finishedAt ? ` · finished ${formatLocalClock(offload.finishedAt)}` : "";
    lines.push(`  Recent offload: ${offload.jobId}${model} · ${offload.status}${seconds}${when}`);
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
      // Order: job · status/age · session · start · pool/called · runtime model.
      // The runtime/model pair goes last; the start time is the original
      // call time across forwarding hops (the 30s/120s forwarding clocks run
      // from first arrival).
      const startStamp = job.firstSubmittedAt || job.submittedAt;
      const start = startStamp ? ` · start ${formatLocalClock(startStamp)}` : "";
      const pool = job.poolFamily ? ` · pool ${job.poolFamily}` : " · direct";
      const model = `${job.runtimeName}${job.model ? ` ${job.model}` : ""}`;
      const restore = job.snapshotRestore && job.snapshotRestore !== "none" ? ` · restore ${job.snapshotRestore}` : "";
      const route = job.sourceHostId && job.sourceHostId !== "unknown" && job.sourceHostId !== job.executionHostId
        ? ` · from ${job.sourceHostId} → ${job.executionHostId}` : "";
      const offload = job.offload ? " · offload commandcode" : "";
      lines.push(`  ${job.id} · ${job.status}${jobAgeSuffix(job, now)}${session}${start}${pool}${hint}${restore}${route}${offload} · ${model}`);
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
  renderTokenUsage(host, lines);
}

function renderTokenUsage(host, lines) {
  const usage = host.snapshot?.tokenUsage24h;
  if (!usage) return;
  const hours = Number.isFinite(usage.windowHours) ? usage.windowHours : 24;
  const summary = [`${numberFormatter.format(usage.jobCount)} job${usage.jobCount === 1 ? "" : "s"}`,
    `${numberFormatter.format(usage.totalTokens)} tokens`];
  // Input is the fresh (uncached) prompt share, so Input + Output + Cached
  // = total. Server-side cachedPromptTokens is a subset of promptTokens.
  if (usage.promptTokens !== null) {
    const input = Math.max(0, usage.promptTokens - (usage.cachedPromptTokens ?? 0));
    summary.push(`input ${numberFormatter.format(input)}`);
  }
  if (usage.outputTokens !== null) summary.push(`output ${numberFormatter.format(usage.outputTokens)}`);
  if (usage.cachedPromptTokens !== null) {
    const share = usage.cachedPromptShare === null ? "" : ` (${(usage.cachedPromptShare * 100).toFixed(1)}%)`;
    summary.push(`cached ${numberFormatter.format(usage.cachedPromptTokens)}${share}`);
  }
  lines.push(`  Usage ${hours}h: ${summary.join(" · ")}`);
  for (const row of usage.byRuntime) {
    lines.push(`    ${row.runtimeName} · ${numberFormatter.format(row.jobCount ?? 0)} jobs · ${numberFormatter.format(row.totalTokens ?? 0)} tokens`);
  }
  for (const row of usage.byModel) {
    const model = row.modelName ? `${row.runtimeName}/${row.modelName}` : row.runtimeName;
    lines.push(`    model ${model} · ${numberFormatter.format(row.jobCount ?? 0)} jobs · ${numberFormatter.format(row.totalTokens ?? 0)} tokens`);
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

function fleetUsageLines(hosts) {
  // Same exactly-once rule as fleetTotalsLine: each host counts its own
  // successful local calls, so summing the per-host windows counts every
  // job exactly once. Hosts without a usage window contribute nothing.
  const windows = [];
  for (const host of hosts) {
    const usage = host.snapshot?.tokenUsage24h;
    if (usage) windows.push(usage);
  }
  if (!windows.length) return [];
  const hours = Number.isFinite(windows[0].windowHours) ? windows[0].windowHours : 24;
  let jobCount = 0;
  let promptTokens = 0;
  let cachedPromptTokens = 0;
  let cachedKnown = false;
  let outputTokens = 0;
  let totalTokens = 0;
  const byRuntime = new Map();
  const byModel = new Map();
  const addRow = (map, key, row) => {
    const bucket = map.get(key) ?? {
      runtimeName: row.runtimeName, modelName: row.modelName ?? null,
      jobCount: 0, promptTokens: 0, cachedPromptTokens: 0, outputTokens: 0, totalTokens: 0,
    };
    bucket.jobCount += row.jobCount ?? 0;
    bucket.promptTokens += row.promptTokens ?? 0;
    bucket.cachedPromptTokens += row.cachedPromptTokens ?? 0;
    bucket.outputTokens += row.outputTokens ?? 0;
    bucket.totalTokens += row.totalTokens ?? 0;
    map.set(key, bucket);
  };
  for (const usage of windows) {
    jobCount += usage.jobCount ?? 0;
    promptTokens += usage.promptTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    totalTokens += usage.totalTokens ?? 0;
    if (usage.cachedPromptTokens !== null && usage.cachedPromptTokens !== undefined) {
      cachedKnown = true;
      cachedPromptTokens += usage.cachedPromptTokens;
    }
    for (const row of usage.byRuntime) addRow(byRuntime, row.runtimeName, row);
    for (const row of usage.byModel) addRow(byModel, `${row.runtimeName}\u0000${row.modelName ?? ""}`, row);
  }
  const summary = [`${numberFormatter.format(jobCount)} job${jobCount === 1 ? "" : "s"}`,
    `${numberFormatter.format(totalTokens)} tokens`];
  // Input is the fresh (uncached) prompt share, so Input + Output + Cached
  // = total. Server-side cachedPromptTokens is a subset of promptTokens.
  summary.push(`input ${numberFormatter.format(Math.max(0, promptTokens - cachedPromptTokens))}`);
  summary.push(`output ${numberFormatter.format(outputTokens)}`);
  if (cachedKnown) {
    const share = promptTokens > 0 ? cachedPromptTokens / promptTokens : null;
    summary.push(`cached ${numberFormatter.format(cachedPromptTokens)}` +
      (share === null ? "" : ` (${(share * 100).toFixed(1)}%)`));
  }
  const lines = [`Fleet usage ${hours}h: ${summary.join(" · ")}`];
  const runtimeRows = [...byRuntime.values()].sort((a, b) =>
    b.totalTokens - a.totalTokens || a.runtimeName.localeCompare(b.runtimeName));
  for (const row of runtimeRows) {
    lines.push(`    ${row.runtimeName} · ${numberFormatter.format(row.jobCount)} jobs · ${numberFormatter.format(row.totalTokens)} tokens`);
  }
  const modelRows = [...byModel.values()].sort((a, b) =>
    b.totalTokens - a.totalTokens || a.runtimeName.localeCompare(b.runtimeName)
    || (a.modelName ?? "").localeCompare(b.modelName ?? ""));
  for (const row of modelRows) {
    const model = row.modelName ? `${row.runtimeName}/${row.modelName}` : row.runtimeName;
    lines.push(`    model ${model} · ${numberFormatter.format(row.jobCount)} jobs · ${numberFormatter.format(row.totalTokens)} tokens`);
  }
  return lines;
}

export function renderStatus(result, now = new Date()) {
  const timestamp = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const lines = [`Housekeeper fleet status · ${timestamp}`];
  lines.push("Routing precedence · mriczo → SWAC → Mac Studio → external backups");
  lines.push(fleetTotalsLine(result.hosts));
  lines.push(...fleetUsageLines(result.hosts));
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
