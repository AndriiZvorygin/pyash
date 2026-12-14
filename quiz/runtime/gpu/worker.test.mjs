import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { enqueueInputEnvelope, claimOldestInputEnvelope, gpuQueuePaths, queueDepth } from "../../../program/runtime/gpu/queue.mjs";
import { acquireGpuLease, releaseGpuLease } from "../../../program/runtime/gpu/lease.mjs";
import { readGpuHandleStatus, writeGpuHandleStatus } from "../../../program/runtime/gpu/handle_status.mjs";
import {
  DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS,
  reclaimStaleGpuRuntime,
  resolveGpuWorkerMaxPolls,
  resolveGpuQueueWaitTimeoutMs,
  runGpuWorkerBatch,
  runGpuWorkerOnce
} from "../../../program/runtime/gpu/worker.mjs";

function payload(text) {
  return {
    mood: "do",
    be: "gpu mind",
    ob: { text: String(text ?? "") }
  };
}

test("GPU worker default remote wait exceeds Housekeeper inference timeout", () => {
  assert.ok(DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS > 15 * 60 * 1000);
  assert.equal(resolveGpuWorkerMaxPolls(), Math.ceil(DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS / 250));
  assert.equal(resolveGpuWorkerMaxPolls({ pollIntervalMs: 1000, timeoutMs: 5000 }), 5);
  assert.equal(resolveGpuWorkerMaxPolls({ pollIntervalMs: 1000, timeoutMs: 5000, maxPolls: 3 }), 3);
  assert.equal(resolveGpuQueueWaitTimeoutMs({ queueDepth: 1 }), DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS);
  assert.equal(resolveGpuQueueWaitTimeoutMs({ queueDepth: 4 }), 4 * DEFAULT_GPU_REMOTE_JOB_TIMEOUT_MS);
  assert.equal(resolveGpuQueueWaitTimeoutMs({ queueDepth: 4, explicitTimeoutMs: 10000 }), 10000);
});

async function enqueueMind(worldRoot, overrides = {}) {
  await enqueueInputEnvelope(worldRoot, {
    queuedAt: "2026-03-10T10:00:00.000Z",
    handleId: "mind-job-one",
    agentName: "mind-ollama-runner",
    gpuId: "gpu-0",
    intent: "mind",
    lane: "durable",
    payloadSentence: payload("hello"),
    serviceName: "ollama",
    residencyName: "qwen-test",
    residencyRequired: true,
    beginRequired: true,
    dischargeAllowed: true,
    jobSpec: {
      kind: "ollama-generate",
      payload: { mode: "generate", model: "qwen-test", prompt: "hello" }
    },
    ...overrides
  });
}

test("gpu worker claims oldest envelope, submits to housekeeper, and writes success handle status", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-success-"));
  const worldRoot = path.join(root, "world");
  const calls = [];

  await enqueueMind(worldRoot, { deviceId: "gpu0", targetHostId: "swac" });
  const result = await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob(args) {
        calls.push(["submit", args]);
        return { remoteJobId: "remote-one" };
      },
      async getJobStatus(args) {
        calls.push(["status", args]);
        return {
          status: "success",
          message: "completed",
          result: { response: "hello back" },
          finishedAt: "2026-03-10T10:00:05.000Z"
        };
      }
    }
  });

  assert.equal(result.received, 1);
  assert.equal(result.handled, 1);
  assert.equal(calls[0][0], "submit");
  assert.equal(calls[0][1].runtimeName, "ollama");
  assert.equal(calls[0][1].profileName, "qwen-test");
  assert.equal(calls[0][1].targetHostId, "swac");
  assert.equal(calls[0][1].jobSpec.kind, "ollama-generate");
  assert.equal(calls[0][1].deviceId, "gpu0");
  assert.equal(calls[0][1].dischargeAllowed, true);

  const status = await readGpuHandleStatus(worldRoot, "mind-job-one");
  assert.equal(status?.status, "success");
  assert.deepEqual(JSON.parse(status.result), { response: "hello back" });

  const depth = await queueDepth(worldRoot);
  assert.equal(depth.total, 0);
});

test("GPU worker preserves negative zero in durable Housekeeper results", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-negative-zero-"));
  const worldRoot = path.join(root, "world");

  await enqueueMind(worldRoot);
  await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob() {
        return { remoteJobId: "remote-negative-zero" };
      },
      async getJobStatus() {
        return {
          status: "success",
          result: { values: [{ type: "vector", elementType: "float64", values: [Math.PI, -0] }] }
        };
      }
    }
  });

  const status = await readGpuHandleStatus(worldRoot, "mind-job-one");
  const result = JSON.parse(status.result);
  assert.ok(Object.is(result.values[0].values[1], -0));
});

test("gpu worker requeues predictably when the gpu lease is busy", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-busy-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-busy" });
  const held = await acquireGpuLease(worldRoot, {
    gpuId: "gpu-0",
    owner: "other-worker",
    handleId: "held-job",
    ttlMs: 30000
  });
  assert.equal(held.acquired, true);

  const result = await runGpuWorkerOnce({
    worldRoot,
    adapter: {
      async submitJob() {
        throw new Error("should not submit while busy");
      },
      async getJobStatus() {
        throw new Error("should not poll while busy");
      }
    }
  });

  assert.equal(result.busy, true);
  const depth = await queueDepth(worldRoot);
  assert.equal(depth.input, 1);
  await releaseGpuLease(worldRoot, { gpuId: "gpu-0", owner: "other-worker", handleId: "held-job" });
});

test("gpu worker writes fail handle status when remote job fails", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-fail-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-fail" });

  const result = await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob() {
        return { remoteJobId: "remote-fail" };
      },
      async getJobStatus() {
        return {
          status: "fail",
          message: "remote boom",
          error: { message: "remote boom" },
          finishedAt: "2026-03-10T10:01:05.000Z"
        };
      }
    }
  });

  assert.equal(result.handled, 0);
  const status = await readGpuHandleStatus(worldRoot, "mind-job-fail");
  assert.equal(status?.status, "fail");
  assert.equal(status?.message, "remote boom");
  assert.deepEqual(JSON.parse(status.error), { message: "remote boom" });

  const depth = await queueDepth(worldRoot);
  assert.equal(depth.total, 0);
});

test("gpu worker requeues a Housekeeper fetch failure instead of failing the handle", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-fetch-retry-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-fetch-retry" });
  const error = new Error("gpu housekeeper transport failed: fetch failed");
  error.retryableTransport = true;

  const result = await runGpuWorkerOnce({
    worldRoot,
    adapter: {
      async submitJob() { throw error; },
      async getJobStatus() { throw new Error("status must not be polled after submit fails"); }
    }
  });

  assert.equal(result.requeued, 1);
  const status = await readGpuHandleStatus(worldRoot, "mind-job-fetch-retry");
  assert.equal(status?.status, "queued");
  assert.match(status?.message || "", /queued for retry/u);
  const depth = await queueDepth(worldRoot);
  assert.equal(depth.input, 1);
  assert.equal(depth.runtime, 0);
  const paths = await gpuQueuePaths(worldRoot);
  assert.equal((await fs.readdir(paths.produceFailDir)).length, 0);
});

test("gpu worker tolerates a transient remote status fetch failure", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-status-retry-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-status-retry" });
  let statusCalls = 0;

  const result = await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob() { return { remoteJobId: "remote-status-retry" }; },
      async getJobStatus() {
        statusCalls += 1;
        if (statusCalls === 1) throw new Error("temporary network failure");
        return { status: "success", message: "completed", result: { response: "recovered" } };
      }
    }
  });

  assert.equal(result.handled, 1);
  assert.equal(statusCalls, 2);
  const status = await readGpuHandleStatus(worldRoot, "mind-job-status-retry");
  assert.equal(status?.status, "success");
});

test("gpu worker requeues a remote status outage and resumes the same durable handle", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-status-requeue-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-status-requeue" });
  let submitCalls = 0;
  let statusCalls = 0;
  const adapter = {
    async submitJob({ handleId }) {
      submitCalls += 1;
      assert.equal(handleId, "mind-job-status-requeue");
      return { remoteJobId: "remote-stable" };
    },
    async getJobStatus() {
      statusCalls += 1;
      if (statusCalls === 1) {
        const error = new Error("fetch failed");
        error.retryableTransport = true;
        throw error;
      }
      return { status: "success", result: { response: "recovered" } };
    }
  };

  const first = await runGpuWorkerOnce({ worldRoot, pollIntervalMs: 1, maxPolls: 1, adapter });
  assert.equal(first.requeued, 1);
  const queued = await readGpuHandleStatus(worldRoot, "mind-job-status-requeue");
  assert.equal(queued?.status, "queued");
  assert.equal(queued?.remoteJobId, "remote-stable");
  assert.equal((await queueDepth(worldRoot)).input, 1);

  const second = await runGpuWorkerOnce({ worldRoot, pollIntervalMs: 1, maxPolls: 1, adapter });
  assert.equal(second.handled, 1);
  assert.equal(submitCalls, 2);
  assert.equal(statusCalls, 2);
  assert.equal((await readGpuHandleStatus(worldRoot, "mind-job-status-requeue"))?.status, "success");
  assert.equal((await queueDepth(worldRoot)).total, 0);
});

test("gpu worker resubmits its durable runtime envelope when a housekeeper restart loses the remote job", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-recover-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "mind-job-recover" });
  const submitted = [];
  const polled = [];
  const result = await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob(args) {
        submitted.push(args);
        return { remoteJobId: `remote-${submitted.length}` };
      },
      async getJobStatus({ remoteJobId }) {
        polled.push(remoteJobId);
        if (remoteJobId === "remote-1") {
          const error = new Error("gpu housekeeper adapter defective (404): job not found");
          error.statusCode = 404;
          throw error;
        }
        return { status: "success", result: { response: "resumed" } };
      }
    }
  });

  assert.equal(result.handled, 1);
  assert.equal(submitted.length, 2);
  assert.deepEqual(polled, ["remote-1", "remote-2"]);
  assert.equal(submitted[0].handleId, submitted[1].handleId);
  assert.deepEqual(submitted[0].jobSpec, submitted[1].jobSpec);
  assert.equal((await readGpuHandleStatus(worldRoot, "mind-job-recover"))?.status, "success");
  assert.equal((await queueDepth(worldRoot)).total, 0);
});

test("gpu worker leaves a dependency-waiting envelope and claims an independent one", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-dependency-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, {
    queuedAt: "2026-03-10T09:00:00.000Z",
    handleId: "dependent-job",
    dependsOnHandles: ["missing-job"]
  });
  await enqueueMind(worldRoot, {
    queuedAt: "2026-03-10T09:00:01.000Z",
    handleId: "independent-job"
  });

  const result = await runGpuWorkerOnce({
    worldRoot,
    pollIntervalMs: 1,
    maxPolls: 3,
    adapter: {
      async submitJob(args) {
        assert.equal(args.handleId, "independent-job");
        return { remoteJobId: "remote-independent" };
      },
      async getJobStatus() {
        return { status: "success", result: { response: "ok" } };
      }
    }
  });

  assert.equal(result.received, 1);
  assert.equal(result.handled, 1);
  assert.equal(result.dependencyWaiting[0].handleId, "dependent-job");
  assert.equal((await queueDepth(worldRoot)).input, 1);
});

test("bounded GPU worker batch fans out independent duties through the existing adapter", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-batch-"));
  const worldRoot = path.join(root, "world");
  for (let index = 1; index <= 10; index += 1) {
    await enqueueMind(worldRoot, {
      handleId: `batch-${index}`,
      queuedAt: `2026-03-10T08:00:${String(index).padStart(2, "0")}.000Z`
    });
  }

  let active = 0;
  let maximum = 0;
  let arrived = 0;
  let releaseGate = () => {};
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  // The gate only opens once every duty has reached the adapter, so the
  // overlap is measured deterministically. Racing a fixed sleep instead makes
  // the assertion depend on how fast the machine happens to do file work.
  const gateSafety = setTimeout(() => releaseGate(), 15000);
  const expectedConcurrency = 10;
  const result = await runGpuWorkerBatch({
    worldRoot,
    concurrency: 10,
    pollIntervalMs: 1,
    maxPolls: 5,
    adapter: {
      async submitJob({ handleId }) {
        return { remoteJobId: `remote-${handleId}` };
      },
      async getJobStatus() {
        active += 1;
        maximum = Math.max(maximum, active);
        arrived += 1;
        if (arrived >= expectedConcurrency) releaseGate();
        await gate;
        active -= 1;
        return { status: "success", result: { response: "ok" } };
      }
    }
  });
  clearTimeout(gateSafety);

  assert.equal(result.received, 10);
  assert.equal(result.handled, 10);
  assert.equal(arrived, expectedConcurrency, "every duty should reach the adapter exactly once");
  assert.equal(maximum, expectedConcurrency, "all duties should be in flight at the same time");
  assert.equal((await queueDepth(worldRoot)).total, 0);
});

test("GPU runtime GC protects a stale claim with a live lease", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-gc-live-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "gc-live" });
  const claim = await claimOldestInputEnvelope(worldRoot, { workerTag: "gpu-worker-slot-0" });
  const paths = gpuQueuePaths(worldRoot);
  const oldMs = Date.now() - (2 * 60 * 60 * 1000);
  await fs.utimes(claim.path, oldMs / 1000, oldMs / 1000);

  const lease = await acquireGpuLease(worldRoot, {
    gpuId: "dispatch:gpu-0:gc-live",
    owner: "gpu-worker-slot-0",
    handleId: "gc-live",
    ttlMs: 300000
  });
  assert.equal(lease.acquired, true);

  const result = await reclaimStaleGpuRuntime({ worldRoot, nowMs: Date.now() });

  assert.equal(result.protected, 1);
  assert.equal(result.reclaimed, 0);
  assert.equal((await queueDepth(worldRoot)).runtime, 1);
  await releaseGpuLease(worldRoot, {
    gpuId: "dispatch:gpu-0:gc-live",
    owner: "gpu-worker-slot-0",
    handleId: "gc-live"
  });
});

test("GPU runtime GC requeues abandoned claims and releases stale leases", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-gc-stale-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "gc-stale" });
  const claim = await claimOldestInputEnvelope(worldRoot, { workerTag: "gpu-worker-slot-0" });
  const paths = gpuQueuePaths(worldRoot);
  const oldMs = Date.now() - (2 * 60 * 60 * 1000);
  await fs.utimes(claim.path, oldMs / 1000, oldMs / 1000);

  const lease = await acquireGpuLease(worldRoot, {
    gpuId: "dispatch:gpu-0:gc-stale",
    owner: "gpu-worker-slot-0",
    handleId: "gc-stale",
    ttlMs: 1000
  });
  assert.equal(lease.acquired, true);

  const result = await reclaimStaleGpuRuntime({
    worldRoot,
    nowMs: Date.now() + 5000
  });

  assert.equal(result.reclaimed, 1);
  assert.equal((await queueDepth(worldRoot)).input, 1);
  assert.equal((await fs.readdir(paths.produceFailDir)).length, 0);
  assert.equal(await readGpuHandleStatus(worldRoot, "gc-stale").then((status) => status?.status), "queued");
  assert.equal(await readGpuHandleStatus(worldRoot, "gc-stale").then((status) => status?.message.includes("stale GPU runtime claim requeued")), true);
  assert.equal(await releaseGpuLease(worldRoot, {
    gpuId: "dispatch:gpu-0:gc-stale",
    owner: "gpu-worker-slot-0",
    handleId: "gc-stale"
  }), false);
});

test("GPU runtime GC preserves an already successful terminal handle", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-worker-gc-success-"));
  const worldRoot = path.join(root, "world");
  await enqueueMind(worldRoot, { handleId: "gc-success" });
  const claim = await claimOldestInputEnvelope(worldRoot, { workerTag: "gpu-worker-slot-0" });
  const paths = gpuQueuePaths(worldRoot);
  const oldMs = Date.now() - (2 * 60 * 60 * 1000);
  await fs.utimes(claim.path, oldMs / 1000, oldMs / 1000);
  await writeGpuHandleStatus(worldRoot, "gc-success", {
    status: "success",
    agentName: "mind-ollama-runner",
    gpuId: "gpu-0",
    intent: "mind",
    lane: "durable",
    queuedAt: "2026-03-10T10:00:00.000Z",
    finishedAt: "2026-03-10T10:01:00.000Z",
    outcome: "success",
    message: "completed",
    result: "{}",
    error: ""
  });

  const result = await reclaimStaleGpuRuntime({ worldRoot, nowMs: Date.now() });

  assert.equal(result.completed, 1);
  assert.equal(result.reclaimed, 0);
  assert.equal((await fs.readdir(paths.produceSuccessDir)).length, 1);
  assert.equal((await queueDepth(worldRoot)).total, 0);
});
