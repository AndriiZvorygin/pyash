import {
  claimOldestInputEnvelope,
  ackRuntimeEnvelopeSuccess,
  ackRuntimeEnvelopeFail,
  requeueRuntimeEnvelope,
  listGpuRuntimeEnvelopes,
  queueDepth
} from "./queue.mjs";
import { acquireGpuLease, heartbeatGpuLease, readGpuLease, releaseGpuLease } from "./lease.mjs";
import { isTerminalHandleStatus, readGpuHandleStatus, writeGpuHandleStatus } from "./handle_status.mjs";
import { createGpuHousekeeperAdapter } from "./housekeeper_adapter.mjs";
import { gpuEnvelopeDependencyStatus } from "./readiness.mjs";
import { MAX_GPU_WORKER_CONCURRENCY } from "./worker_capacity.mjs";

export const DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS = 20 * 60 * 1000;
export const DEFAULT_GPU_REMOTE_JOB_RECOVERIES = 3;
export const DEFAULT_GPU_RUNTIME_STALE_MS = 60 * 60 * 1000;
export const DEFAULT_GPU_RUNTIME_GC_INTERVAL_MS = 60 * 1000;

const runtimeGcState = new Map();

function normalizeText(value) {
  if (value == null) return "";
  return String(value).trim();
}

function parseSpecMap(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return { ...value };
  if (typeof value !== "string") return {};
  const text = value.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // string specs are allowed by the queue contract but not executable here
  }
  return {};
}

function jsonText(value) {
  if (value === undefined) return "";
  try {
    const initial = JSON.stringify(value);
    if (typeof initial !== "string") return initial;
    let marker = "__PYASH_GPU_NEGATIVE_ZERO__";
    while (initial.includes(marker)) marker += "_";
    const serialized = JSON.stringify(value, (_key, item) => Object.is(item, -0) ? marker : item);
    return serialized.replaceAll(JSON.stringify(marker), "-0");
  } catch {
    return JSON.stringify(String(value));
  }
}

function shortError(err) {
  return normalizeText(err?.message ?? err) || "gpu worker failed";
}

function isRetryableHousekeeperFailure(error) {
  if (error?.retryable === true || error?.retryableTransport === true || error?.retryableRemoteStatus === true) return true;
  const statusCode = Number(error?.statusCode);
  return statusCode === 408 || statusCode === 429 || (statusCode >= 500 && statusCode < 600);
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(ms) || 1)));
}

function resolveAdapter({ adapter = null, housekeeperUrl = "", hostId = "" } = {}) {
  if (adapter) return adapter;
  return createGpuHousekeeperAdapter({ baseUrl: housekeeperUrl, hostId });
}

function dispatchLeaseId(envelope, leaseScope = "physical") {
  if (leaseScope !== "dispatch") return envelope.gpuId;
  return `dispatch:${envelope.gpuId}:${envelope.handleId}`;
}

function remoteJobIdFromSubmit(result = {}) {
  return normalizeText(result.remoteJobId ?? result.jobId ?? result.id);
}

function terminalStatus(raw = "") {
  const status = normalizeText(raw).toLowerCase();
  if (["success", "succeeded", "complete", "completed", "done"].includes(status)) return "success";
  if (["fail", "failed", "error", "defective"].includes(status)) return "fail";
  return "";
}

function parsePositiveMs(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

export function resolveGpuRuntimeStaleMs(value = process.env.PYA_GPU_RUNTIME_STALE_MS) {
  return parsePositiveMs(value, DEFAULT_GPU_RUNTIME_STALE_MS);
}

function leaseIsFresh(lease, nowMs) {
  if (!lease) return false;
  const heartbeatMs = Date.parse(String(lease.heartbeatAt || lease.acquiredAt || ""));
  const ttlMs = parsePositiveMs(lease.ttlMs, 30000);
  return Number.isFinite(heartbeatMs) && (nowMs - heartbeatMs) <= ttlMs;
}

async function activeGpuLease(worldRoot, envelope, nowMs) {
  const leaseIds = [
    dispatchLeaseId(envelope, "dispatch"),
    dispatchLeaseId(envelope, "physical")
  ].filter(Boolean);
  const seen = new Set();
  for (const leaseId of leaseIds) {
    if (seen.has(leaseId)) continue;
    seen.add(leaseId);
    const lease = await readGpuLease(worldRoot, { gpuId: leaseId });
    if (leaseIsFresh(lease, nowMs)) return lease;
  }
  return null;
}

function staleRuntimeMessage(ageMs) {
  const ageMinutes = Math.max(1, Math.round(ageMs / 60000));
  return `stale GPU runtime claim requeued after ${ageMinutes} minutes without a live lease`;
}

export async function reclaimStaleGpuRuntime({
  worldRoot,
  staleMs = resolveGpuRuntimeStaleMs(),
  nowMs = Date.now()
} = {}) {
  if (!worldRoot) throw new Error("gpu runtime GC defective: worldRoot is required");
  const thresholdMs = parsePositiveMs(staleMs, DEFAULT_GPU_RUNTIME_STALE_MS);
  const runtime = await listGpuRuntimeEnvelopes(worldRoot);
  const result = {
    scanned: runtime.length,
    protected: 0,
    reclaimed: 0,
    completed: 0,
    malformed: 0,
    entries: []
  };

  for (const candidate of runtime) {
    const ageMs = Math.max(0, nowMs - Number(candidate.mtimeMs || 0));
    if (ageMs < thresholdMs) continue;

    const envelope = candidate.envelope;
    if (envelope) {
      const liveLease = await activeGpuLease(worldRoot, envelope, nowMs);
      if (liveLease) {
        result.protected += 1;
        continue;
      }

      const current = await readGpuHandleStatus(worldRoot, envelope.handleId);
      if (isTerminalHandleStatus(current?.status)) {
        if (String(current.status).toLowerCase() === "success") {
          await ackRuntimeEnvelopeSuccess(worldRoot, { runtimePath: candidate.path });
          result.completed += 1;
          result.entries.push({ handleId: envelope.handleId, action: "completed_success" });
        } else {
          await ackRuntimeEnvelopeFail(worldRoot, {
            runtimePath: candidate.path,
            retryCount: envelope.retryCount,
            maxRetries: envelope.retryCount,
            requeuePhase: "input"
          });
          result.reclaimed += 1;
          result.entries.push({ handleId: envelope.handleId, action: "moved_terminal_failure" });
        }
        continue;
      }

      const message = staleRuntimeMessage(ageMs);
      await writeGpuHandleStatus(worldRoot, envelope.handleId, {
        status: "queued",
        agentName: envelope.agentName,
        gpuId: envelope.gpuId,
        intent: envelope.intent,
        lane: envelope.lane,
        queuedAt: envelope.queuedAt,
        startedAt: "",
        finishedAt: "",
        retryCount: Math.max(envelope.retryCount, Number(current?.retryCount) || 0) + 1,
        outcome: "queued",
        message,
        result: "",
        error: ""
      });
      await requeueRuntimeEnvelope(worldRoot, { runtimePath: candidate.path, requeuePhase: "input" });
      for (const leaseId of [
        dispatchLeaseId(envelope, "dispatch"),
        dispatchLeaseId(envelope, "physical")
      ]) {
        const lease = await readGpuLease(worldRoot, { gpuId: leaseId });
        if (!lease || leaseIsFresh(lease, nowMs)) continue;
        await releaseGpuLease(worldRoot, {
          gpuId: leaseId,
          owner: lease.owner,
          handleId: lease.handleId
        });
      }
      result.reclaimed += 1;
      result.entries.push({ handleId: envelope.handleId, action: "requeued_stale_runtime", message });
      continue;
    }

    await ackRuntimeEnvelopeFail(worldRoot, {
      runtimePath: candidate.path,
      retryCount: 0,
      maxRetries: 0,
      requeuePhase: "input"
    });
    result.malformed += 1;
    result.reclaimed += 1;
    result.entries.push({ filename: candidate.filename, action: "failed_malformed_runtime", error: candidate.error });
  }

  return result;
}

export function resolveGpuWorkerMaxPolls({
  pollIntervalMs = 250,
  maxPolls,
  timeoutMs = DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS
} = {}) {
  const explicitMaxPolls = Number(maxPolls);
  if (Number.isFinite(explicitMaxPolls) && explicitMaxPolls > 0) {
    return Math.max(1, Math.trunc(explicitMaxPolls));
  }
  const interval = Math.max(1, Number(pollIntervalMs) || 250);
  const timeout = Number(timeoutMs);
  const safeTimeout = Number.isFinite(timeout) && timeout > 0
    ? timeout
    : DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS;
  return Math.max(1, Math.ceil(safeTimeout / interval));
}

export function resolveGpuQueueWaitTimeoutMs({
  queueDepth = 1,
  baseTimeoutMs = 15 * 60 * 1000,
  explicitTimeoutMs,
  remoteJobTimeoutMs = DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS
} = {}) {
  const explicitTimeout = Number(explicitTimeoutMs);
  if (Number.isFinite(explicitTimeout) && explicitTimeout > 0) {
    return Math.trunc(explicitTimeout);
  }
  const depth = Math.max(1, Math.trunc(Number(queueDepth) || 1));
  const baseTimeout = Number(baseTimeoutMs);
  const safeBaseTimeout = Number.isFinite(baseTimeout) && baseTimeout > 0
    ? baseTimeout
    : 15 * 60 * 1000;
  const perJobTimeout = Number(remoteJobTimeoutMs);
  const safePerJobTimeout = Number.isFinite(perJobTimeout) && perJobTimeout > 0
    ? perJobTimeout
    : DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS;
  return Math.max(safeBaseTimeout, depth * safePerJobTimeout);
}

async function pollRemoteJob({ adapter, remoteJobId, pollIntervalMs, maxPolls, heartbeat }) {
  let lastPollError = null;
  for (let index = 0; index < maxPolls; index += 1) {
    let status;
    try {
      status = await adapter.getJobStatus({ remoteJobId });
      lastPollError = null;
    } catch (error) {
      if (Number(error?.statusCode) === 404) throw error;
      lastPollError = error;
      if (typeof heartbeat === "function") await heartbeat();
      await delay(pollIntervalMs);
      continue;
    }
    const terminal = terminalStatus(status?.status);
    if (terminal) return { ...status, status: terminal };
    if (typeof heartbeat === "function") await heartbeat();
    await delay(pollIntervalMs);
  }
  if (lastPollError) {
    const error = new Error(`gpu worker could not read remote job ${remoteJobId}: ${shortError(lastPollError)}`, { cause: lastPollError });
    if (lastPollError?.retryableTransport === true) error.retryableTransport = true;
    if (lastPollError?.retryable === true) error.retryable = true;
    if (lastPollError?.statusCode != null) error.statusCode = lastPollError.statusCode;
    if (lastPollError?.retryAfterMs != null) error.retryAfterMs = lastPollError.retryAfterMs;
    throw error;
  }
  const error = new Error(`gpu worker timed out waiting for remote job ${remoteJobId}`);
  error.retryableRemoteStatus = true;
  throw error;
}

async function persistedRetryCount(worldRoot, envelope) {
  const previous = await readGpuHandleStatus(worldRoot, envelope.handleId);
  return Math.max(envelope.retryCount, Number(previous?.retryCount) || 0);
}

async function markQueued(worldRoot, envelope) {
  await writeGpuHandleStatus(worldRoot, envelope.handleId, {
    status: "queued",
    agentName: envelope.agentName,
    gpuId: envelope.gpuId,
    intent: envelope.intent,
    lane: envelope.lane,
    queuedAt: envelope.queuedAt,
    startedAt: "",
    finishedAt: "",
    retryCount: await persistedRetryCount(worldRoot, envelope),
    outcome: "queued",
    message: "queued",
    result: "",
    error: ""
  });
}

async function markRunning(worldRoot, envelope) {
  await writeGpuHandleStatus(worldRoot, envelope.handleId, {
    status: "running",
    agentName: envelope.agentName,
    gpuId: envelope.gpuId,
    intent: envelope.intent,
    lane: envelope.lane,
    queuedAt: envelope.queuedAt,
    startedAt: new Date().toISOString(),
    retryCount: await persistedRetryCount(worldRoot, envelope),
    outcome: "running",
    message: "running",
    error: ""
  });
}

export async function runGpuWorkerOnce({
  worldRoot,
  housekeeperUrl = "",
  adapter = null,
  workerTag = "gpu-worker",
  owner = "gpu-worker",
  hostId = "",
  gpuId = "",
  lane = "durable",
  pollIntervalMs = 250,
  maxPolls,
  remoteJobTimeoutMs = Number(process.env.PYA_GPU_WORKER_TIMEOUT_MS) || DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS,
  remoteJobRecoveries = DEFAULT_GPU_REMOTE_JOB_RECOVERIES,
  leaseTtlMs = 300000,
  retryMax = 0,
  leaseScope = "physical"
} = {}) {
  if (!worldRoot) throw new Error("gpu worker defective: worldRoot is required");
  if (!adapter && !normalizeText(housekeeperUrl)) {
    throw new Error("gpu worker defective: PYA_GPU_HOUSEKEEPER_URL is required");
  }

  const dependencySkips = [];
  const claimed = await claimOldestInputEnvelope(worldRoot, {
    workerTag,
    gpuId,
    lane,
    dependencyReady: async (envelope) => {
      const readiness = await gpuEnvelopeDependencyStatus(worldRoot, envelope);
      if (!readiness.ready) dependencySkips.push({
        handleId: envelope.handleId,
        reason: readiness.reason,
        dependencies: readiness.dependencies
      });
      return readiness;
    }
  });
  if (!claimed) {
    const depth = await queueDepth(worldRoot);
    return {
      received: 0,
      handled: 0,
      sent: 0,
      dependencyWaiting: dependencySkips,
      queueDepth: depth.total
    };
  }

  const envelope = claimed.envelope;
  await markQueued(worldRoot, envelope);
  const leaseId = dispatchLeaseId(envelope, leaseScope);
  const lease = await acquireGpuLease(worldRoot, {
    gpuId: leaseId,
    owner,
    handleId: envelope.handleId,
    ttlMs: leaseTtlMs
  });

  if (!lease.acquired) {
    await ackRuntimeEnvelopeFail(worldRoot, {
      runtimePath: claimed.path,
      retryCount: 0,
      maxRetries: 1,
      requeuePhase: "input"
    });
    const depth = await queueDepth(worldRoot);
    return { received: 1, handled: 0, sent: 0, busy: true, dependencyWaiting: dependencySkips, queueDepth: depth.total };
  }

  const housekeeper = resolveAdapter({ adapter, housekeeperUrl, hostId });
  const jobSpec = parseSpecMap(envelope.jobSpec);
  const runtimeName = normalizeText(envelope.serviceName || jobSpec.runtimeName);
  const profileName = normalizeText(envelope.residencyName || jobSpec.profileName);
  let success = false;
  let requeued = false;
  let recoveredRemoteJobs = 0;

  try {
    if (!runtimeName || !profileName) {
      throw new Error("gpu worker defective: envelope missing serviceName/residencyName for housekeeper job");
    }

    await markRunning(worldRoot, envelope);
    const submitArgs = {
      handleId: envelope.handleId,
      runtimeName,
      profileName,
      jobSpec,
      targetHostId: envelope.targetHostId,
      deviceId: envelope.deviceId,
      dischargeAllowed: envelope.dischargeAllowed
    };
    const submit = await housekeeper.submitJob(submitArgs);
    let remoteJobId = remoteJobIdFromSubmit(submit);
    if (!remoteJobId) throw new Error("gpu worker defective: housekeeper did not return remoteJobId");
    await writeGpuHandleStatus(worldRoot, envelope.handleId, {
      remoteJobId,
      remoteSubmittedAt: normalizeText(submit.submittedAt)
    });

    const effectiveMaxPolls = resolveGpuWorkerMaxPolls({
      pollIntervalMs,
      maxPolls,
      timeoutMs: remoteJobTimeoutMs
    });
    let remote;
    while (true) {
      try {
        remote = await pollRemoteJob({
          adapter: housekeeper,
          remoteJobId,
          pollIntervalMs,
          maxPolls: effectiveMaxPolls,
          heartbeat: () => heartbeatGpuLease(worldRoot, {
            gpuId: leaseId,
            owner,
            handleId: envelope.handleId
          })
        });
        break;
      } catch (error) {
        const recoveryLimit = Math.max(0, Math.trunc(Number(remoteJobRecoveries) || 0));
        if (Number(error?.statusCode) !== 404) throw error;
        if (recoveredRemoteJobs >= recoveryLimit) {
          error.retryableRemoteStatus = true;
          throw error;
        }
        recoveredRemoteJobs += 1;
        console.warn(
          `[gpu worker] Housekeeper no longer has remote job ${remoteJobId}; resubmitting durable handle ${envelope.handleId} (${recoveredRemoteJobs}/${recoveryLimit})`
        );
        const recoveredSubmit = await housekeeper.submitJob(submitArgs);
        remoteJobId = remoteJobIdFromSubmit(recoveredSubmit);
        if (!remoteJobId) throw new Error("gpu worker defective: Housekeeper recovery did not return remoteJobId");
        await writeGpuHandleStatus(worldRoot, envelope.handleId, {
          remoteJobId,
          remoteSubmittedAt: normalizeText(recoveredSubmit.submittedAt)
        });
      }
    }

    const finishedAt = new Date().toISOString();
    const message = normalizeText(remote.message) || remote.status;
    const remoteTiming = {
      remoteJobId,
      remoteSubmittedAt: normalizeText(remote.submittedAt) || normalizeText(submit.submittedAt),
      remoteStartedAt: normalizeText(remote.startedAt),
      remoteFinishedAt: normalizeText(remote.finishedAt)
    };
    if (remote.status === "success") {
      success = true;
      await writeGpuHandleStatus(worldRoot, envelope.handleId, {
        status: "success",
        finishedAt,
        ...remoteTiming,
        outcome: "success",
        message,
        result: jsonText(remote.result),
        error: ""
      });
      await ackRuntimeEnvelopeSuccess(worldRoot, { runtimePath: claimed.path });
    } else {
      await writeGpuHandleStatus(worldRoot, envelope.handleId, {
        status: "fail",
        finishedAt,
        ...remoteTiming,
        retryCount: envelope.retryCount + 1,
        outcome: "fail",
        message,
        result: jsonText(remote.result),
        error: jsonText(remote.error ?? message)
      });
      await ackRuntimeEnvelopeFail(worldRoot, {
        runtimePath: claimed.path,
        retryCount: envelope.retryCount,
        maxRetries: retryMax,
        requeuePhase: "input"
      });
    }
  } catch (err) {
    if (isRetryableHousekeeperFailure(err)) {
      const previous = await readGpuHandleStatus(worldRoot, envelope.handleId);
      const message = `waiting for Housekeeper; queued for retry: ${shortError(err)}`;
      await writeGpuHandleStatus(worldRoot, envelope.handleId, {
        status: "queued",
        startedAt: "",
        finishedAt: "",
        retryCount: Math.max(envelope.retryCount, Number(previous?.retryCount) || 0) + 1,
        outcome: "queued",
        message,
        result: "",
        error: ""
      });
      await requeueRuntimeEnvelope(worldRoot, { runtimePath: claimed.path, requeuePhase: "input" });
      requeued = true;
      console.warn(`[gpu worker] retained ${envelope.handleId} in the GPU queue: ${shortError(err)}`);
    } else {
      await writeGpuHandleStatus(worldRoot, envelope.handleId, {
        status: "fail",
        finishedAt: new Date().toISOString(),
        retryCount: envelope.retryCount + 1,
        outcome: "fail",
        message: shortError(err),
        error: jsonText(shortError(err))
      });
      await ackRuntimeEnvelopeFail(worldRoot, {
        runtimePath: claimed.path,
        retryCount: envelope.retryCount,
        maxRetries: retryMax,
        requeuePhase: "input"
      });
    }
  } finally {
    await releaseGpuLease(worldRoot, {
      gpuId: leaseId,
      owner,
      handleId: envelope.handleId
    });
  }

  const depth = await queueDepth(worldRoot);
  return {
    received: 1,
    handled: success ? 1 : 0,
    sent: success ? 1 : 0,
    requeued: requeued ? 1 : 0,
    recoveredRemoteJobs: typeof recoveredRemoteJobs === "number" ? recoveredRemoteJobs : 0,
    dependencyWaiting: dependencySkips,
    queueDepth: depth.total
  };
}

async function runWorkerSafely(options) {
  try {
    return await runGpuWorkerOnce(options);
  } catch (error) {
    return {
      received: 0,
      handled: 0,
      sent: 0,
      queueDepth: 0,
      error: shortError(error)
    };
  }
}

export async function runGpuWorkerBatch({ concurrency = 1, ...options } = {}) {
  const limit = Math.max(1, Math.min(MAX_GPU_WORKER_CONCURRENCY, Math.trunc(Number(concurrency) || 1)));
  let staleRuntime = {
    scanned: 0,
    protected: 0,
    reclaimed: 0,
    completed: 0,
    malformed: 0,
    entries: []
  };
  const nowMs = Date.now();
  const gcIntervalMs = parsePositiveMs(options.staleRuntimeGcIntervalMs, DEFAULT_GPU_RUNTIME_GC_INTERVAL_MS);
  const lastGcAt = runtimeGcState.get(options.worldRoot) || 0;
  if (options.worldRoot && (nowMs - lastGcAt >= gcIntervalMs)) {
    runtimeGcState.set(options.worldRoot, nowMs);
    try {
      staleRuntime = await reclaimStaleGpuRuntime({
        worldRoot: options.worldRoot,
        staleMs: options.staleRuntimeMs,
        nowMs
      });
    } catch (error) {
      staleRuntime = {
        ...staleRuntime,
        error: shortError(error)
      };
    }
  }

  const pending = new Map();
  const results = [];
  let nextSlot = 0;
  let noWork = false;

  const start = () => {
    const slot = nextSlot++;
    const promise = runWorkerSafely({
      ...options,
      leaseScope: "dispatch",
      workerTag: `${options.workerTag || "gpu-worker"}-slot-${slot}`,
      owner: `${options.owner || "gpu-worker"}-slot-${slot}`
    });
    pending.set(promise, slot);
  };

  while (pending.size < limit) start();
  while (pending.size) {
    const completed = await Promise.race([...pending.keys()].map(async (promise) => ({
      promise,
      result: await promise
    })));
    pending.delete(completed.promise);
    results.push(completed.result);
    if (Number(completed.result?.received || 0) === 0) noWork = true;
    if (!noWork) start();
  }

  const summary = results.reduce((total, result) => ({
    received: total.received + Number(result?.received || 0),
    handled: total.handled + Number(result?.handled || 0),
    sent: total.sent + Number(result?.sent || 0),
    recoveredRemoteJobs: total.recoveredRemoteJobs + Number(result?.recoveredRemoteJobs || 0),
    queueDepth: Math.max(total.queueDepth, Number(result?.queueDepth || 0)),
    dependencyWaiting: [...total.dependencyWaiting, ...(result?.dependencyWaiting || [])],
    errors: [...total.errors, ...(result?.error ? [result.error] : [])],
    busy: total.busy || result?.busy === true
  }), {
    received: 0,
    handled: 0,
    sent: 0,
    recoveredRemoteJobs: 0,
    queueDepth: 0,
    dependencyWaiting: [],
    errors: [],
    busy: false
  });

  return { ...summary, staleRuntime };
}
