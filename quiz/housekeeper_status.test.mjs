// Start times render in local time; pin the zone so expectations are
// deterministic on any host (UTC-5 in December).
process.env.TZ = "America/Toronto";

import assert from "node:assert/strict";
import test from "node:test";

import {
  collectHousekeeperStatus,
  HOSTS,
  main,
  renderStatus,
} from "../command/housekeeper_status.mjs";

function queueFor(hostId, jobs = []) {
  return {
    localQueuedCount: hostId === "mriczo" ? 2 : 0,
    localRunningCount: hostId === "mriczo" ? 1 : 0,
    dispatchPaused: false,
    jobs,
  };
}

function snapshotFor(hostId) {
  if (hostId !== "mriczo") return { devices: [], executionSlots: [], runtimes: [] };
  return {
    devices: [{
      deviceId: "gpu0",
      vramTotalMb: 24576,
      vramUsedMb: 8192,
      vramFreeMb: 16384,
      gpuUtilization: 65,
      unrequestedField: "must not be rendered",
    }],
    executionSlots: [{ deviceId: "gpu0", busy: true, jobs: ["local-1"] }],
    runtimes: [{
      runtimeName: "ollama",
      status: "ready",
      loaded: true,
      model: "qwen3.5:9b",
      gpuObserved: true,
      stage: "prefill",
      unrequestedField: "must not be rendered",
    }],
  };
}

function createFetch({ failures = new Map() } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const failed = failures.get(String(url));
    if (failed instanceof Error) throw failed;
    if (typeof failed === "number") {
      return new Response(JSON.stringify({ error: "not exposed" }), { status: failed });
    }

    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    assert.ok(match, `unexpected Housekeeper URL: ${url}`);
    const hostId = match[1];
    if (match[2] === "health") {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    if (match[2] === "queue") {
      const jobs = hostId === "mriczo" ? [
        { remoteJobId: "local-1", executionHostId: "mriczo", status: "running", runtimeName: "ollama", profileName: "qwen-profile", source: { hostId: "swac" } },
        { remoteJobId: "forwarded-1", executionHostId: "swac", status: "queued", runtimeName: "ollama", profileName: "remote-profile" },
      ] : [
        { remoteJobId: `${hostId}-1`, executionHostId: hostId, status: "queued", runtimeName: "ollama", profileName: "test-profile" },
      ];
      return new Response(JSON.stringify(queueFor(hostId, jobs)), { status: 200 });
    }
    return new Response(JSON.stringify(snapshotFor(hostId)), { status: 200 });
  };
  return { calls, fetchImpl };
}

test("fleet status reads only the fixed hosts and read-only endpoints", async () => {
  const { calls, fetchImpl } = createFetch();
  const result = await collectHousekeeperStatus({ fetchImpl, timeoutMs: 1234 });

  assert.deepEqual(result.hosts.map(({ id }) => id), HOSTS.map(({ id }) => id));
  assert.deepEqual(calls.map(({ url }) => url).sort(), HOSTS.flatMap(({ baseUrl }) => [
    `${baseUrl}/health`,
    `${baseUrl}/queue`,
    `${baseUrl}/snapshot`,
  ]).sort());
  assert.ok(calls.every(({ options }) => options.method === "GET"));
  assert.ok(calls.every(({ options }) => options.redirect === "error"));
  assert.ok(calls.every(({ options }) => options.signal instanceof AbortSignal));
});

test("queue counts stay local and forwarded jobs are excluded", async () => {
  const { fetchImpl } = createFetch();
  const { hosts } = await collectHousekeeperStatus({ fetchImpl });
  const mriczo = hosts.find(({ id }) => id === "mriczo");

  assert.equal(mriczo.queue.localQueuedCount, 2);
  assert.equal(mriczo.queue.localRunningCount, 1);
  assert.deepEqual(mriczo.queue.jobs.map(({ id }) => id), ["local-1"]);
  assert.equal(mriczo.queue.jobs[0].executionHostId, "mriczo");
  assert.equal(mriczo.queue.jobs[0].model, "qwen3.5:9b");
  assert.equal(hosts.find(({ id }) => id === "swac").queue.jobs[0].id, "swac-1");
});

test("snapshot output keeps only GPU metrics and runtime status fields", async () => {
  const { fetchImpl } = createFetch();
  const { hosts } = await collectHousekeeperStatus({ fetchImpl });
  const snapshot = hosts.find(({ id }) => id === "mriczo").snapshot;

  assert.deepEqual(snapshot.devices, [{
    deviceId: "gpu0",
    vramTotalMb: 24576,
    vramUsedMb: 8192,
    vramFreeMb: 16384,
    gpuUtilization: 65,
    utilizationProxy: null,
  }]);
  assert.deepEqual(snapshot.runtimes, [{
    runtimeName: "ollama",
    status: "ready",
    loaded: true,
    model: "qwen3.5:9b",
    gpuObserved: true,
    stage: "prefill",
    promptProgress: null,
    slotCount: null,
    cacheRamMb: null,
    cacheRamKnown: null,
    snapshotCache: null, cacheDiskMb: null,
    snapshotSummary: null,
  }]);
});

test("one endpoint failure is reported without hiding other hosts", async () => {
  const { fetchImpl } = createFetch({
    failures: new Map([["http://swac:18886/queue", new Error("connection refused")]]),
  });
  const { hosts } = await collectHousekeeperStatus({ fetchImpl });

  assert.equal(hosts.length, 3);
  assert.match(hosts.find(({ id }) => id === "swac").errors.queue, /connection refused/u);
  assert.ok(hosts.find(({ id }) => id === "swac").snapshot);
  assert.ok(hosts.find(({ id }) => id === "macstudio").queue);
});

test("HTTP and malformed payload failures are isolated per endpoint", async () => {
  const { fetchImpl } = createFetch({ failures: new Map([
    ["http://mriczo:18886/queue", 503],
    ["http://swac:18886/snapshot", 200],
  ]) });
  const originalFetch = fetchImpl;
  const malformedFetch = async (url, options) => {
    if (String(url) === "http://swac:18886/snapshot") {
      return new Response("not json", { status: 200 });
    }
    return originalFetch(url, options);
  };
  const { hosts } = await collectHousekeeperStatus({ fetchImpl: malformedFetch });

  assert.match(hosts.find(({ id }) => id === "mriczo").errors.queue, /503/u);
  assert.match(hosts.find(({ id }) => id === "swac").errors.snapshot, /JSON/u);
  assert.ok(hosts.find(({ id }) => id === "swac").queue);
});

test("endpoint timeouts report the configured bound", async () => {
  const { fetchImpl } = createFetch({ failures: new Map([
    ["http://mriczo:18886/queue", new DOMException("request timed out", "TimeoutError")],
  ]) });
  const { hosts } = await collectHousekeeperStatus({ fetchImpl, timeoutMs: 1_234 });

  assert.match(hosts.find(({ id }) => id === "mriczo").errors.queue, /1,?234ms/u);
});

test("fleet totals sit under the routing precedence line", async () => {
  const { fetchImpl } = createFetch();
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-13T20:00:00.000Z"));

  const lines = output.split("\n");
  const precedence = lines.findIndex((line) => line.startsWith("Routing precedence"));
  assert.ok(precedence >= 0);
  assert.equal(lines[precedence + 1], "Fleet totals · queued: 2 · running: 1");
});

test("fleet totals sum local counts across hosts and flag unavailable queues", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      if (match[1] === "macstudio") {
        return new Response(JSON.stringify({ error: "not exposed" }), { status: 503 });
      }
      const counts = { mriczo: [2, 1], swac: [1, 0] }[match[1]] ?? [0, 0];
      return new Response(JSON.stringify({
        localQueuedCount: counts[0], localRunningCount: counts[1], dispatchPaused: false, jobs: [],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T01:00:00.000Z"));

  assert.match(output, /Fleet totals · queued: 3 · running: 1 · 1 host unavailable/u);
});

test("job lines show how long each job has been queued or running", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      const jobs = match[1] === "mriczo" ? [
        { remoteJobId: "job-waiting", executionHostId: "mriczo", status: "queued", runtimeName: "glimmer", profileName: "glimmer-model", submittedAt: "2026-12-24T12:58:30Z", startedAt: "" },
        { remoteJobId: "job-running", executionHostId: "mriczo", status: "running", runtimeName: "glimmer", profileName: "glimmer-model", submittedAt: "2026-12-24T12:59:00Z", startedAt: "2026-12-24T13:00:00Z" },
        { remoteJobId: "job-unknown", executionHostId: "mriczo", status: "queued", runtimeName: "glimmer", profileName: "glimmer-model" },
      ] : [];
      return new Response(JSON.stringify({ localQueuedCount: 2, localRunningCount: 1, dispatchPaused: false, jobs }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T13:01:00.000Z"));

  assert.match(output, /job-waiting · queued 2m30s · start 07:58:30 · direct · glimmer glimmer-model/u);
  assert.match(output, /job-running · running 1m00s · start 07:59:00 · direct · glimmer glimmer-model/u);
  assert.match(output, /job-unknown · queued · direct · glimmer glimmer-model/u);
});

test("forwarded job timer uses first arrival instead of host receipt time", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      const jobs = match[1] === "swac" ? [
        { remoteJobId: "job-rehomed", executionHostId: "swac", status: "queued", runtimeName: "llama.cpp", profileName: "qwen4",
          submittedAt: "2026-12-24T13:00:40Z", firstSubmittedAt: "2026-12-24T12:59:00Z", startedAt: "" },
        { remoteJobId: "job-running", executionHostId: "swac", status: "running", runtimeName: "llama.cpp", profileName: "qwen4",
          submittedAt: "2026-12-24T13:00:00Z", firstSubmittedAt: "2026-12-24T12:59:00Z", startedAt: "2026-12-24T13:00:10Z" },
      ] : [];
      return new Response(JSON.stringify({ localQueuedCount: 1, localRunningCount: 1, dispatchPaused: false, jobs }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T13:01:00.000Z"));

  assert.match(output, /job-rehomed · queued 2m00s · start 07:59:00/u);
  assert.match(output, /job-running · running 50s · start 07:59:00/u);
});

test("health line shows the startup phase while not ready", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") {
      return new Response(JSON.stringify({
        status: "starting", ready: false, acceptingJobs: false,
        startup: { state: "restoring", ready: false, restoredJobs: 0, phase: "warming metrics cache", error: "" },
      }), { status: 200 });
    }
    if (match[2] === "queue") {
      return new Response(JSON.stringify({ localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T13:01:00.000Z"));
  assert.match(output, /Health: starting · not ready · not accepting jobs · starting: warming metrics cache/u);
});

test("human-readable report includes counts, job status, GPU, and runtime", async () => {
  const { fetchImpl } = createFetch();
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-13T20:00:00.000Z"));

  assert.match(output, /Housekeeper fleet status/u);
  assert.match(output, /mriczo \(mriczo\) · QUEUE BUSY/u);
  assert.match(output, /SWAC \(swac\) · QUEUE IDLE/u);
  assert.match(output, /Queued: 2 · running: 1/u);
  assert.match(output, /local-1 · running · direct · from swac → mriczo · ollama qwen3\.5:9b/u);
  assert.doesNotMatch(output, /from unknown/u);
  assert.doesNotMatch(output, /swac-1 · queued · direct · from/u);
  assert.doesNotMatch(output, /forwarded-1/u);
  assert.match(output, /VRAM 8,192\/24,576 MB · 16,384 MB free · GPU 65%/u);
  assert.match(output, /ollama · ready · loaded · model qwen3\.5:9b · GPU observed/u);
  assert.match(output, /    stage prefill/um);
  assert.match(output, /SWAC \(swac\)/u);
  assert.match(output, /Mac Studio \(macstudio\)/u);
});

test("glimmer jobs show session tags, predecessor hints and prefill progress", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      const jobs = match[1] === "mriczo" ? [
        { remoteJobId: "job-run", executionHostId: "mriczo", status: "running", runtimeName: "glimmer", profileName: "glimmer", sessionTag: "a31f92bc" },
        { remoteJobId: "job-same", executionHostId: "mriczo", status: "queued", runtimeName: "glimmer", profileName: "glimmer", sessionTag: "a31f92bc" },
        { remoteJobId: "job-other", executionHostId: "mriczo", status: "queued", runtimeName: "glimmer", profileName: "glimmer", sessionTag: "c8920e41" },
        { remoteJobId: "job-anon", executionHostId: "mriczo", status: "queued", runtimeName: "glimmer", profileName: "glimmer" },
      ] : [];
      return new Response(JSON.stringify({ localQueuedCount: 3, localRunningCount: 1, dispatchPaused: false, jobs }), { status: 200 });
    }
    const runtimes = match[1] === "mriczo" ? [{
      runtimeName: "glimmer", status: "running", loaded: true, model: "glimmer-model",
      gpuObserved: true, stage: "prefill", slotCount: 1,
      promptProgress: { promptTokens: 130000, cachedTokens: 120000, uncachedTokens: 10000, uncachedLeft: 6600, progressPercent: 34 },
      cacheRamMb: 16384, cacheRamKnown: true, cacheDiskMb: 32768, snapshotCache: true,
    }] : [];
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-23T19:00:00.000Z"));

  assert.match(output, /job-run · running · session #a31f92bc · direct · glimmer glimmer-model/u);
  assert.match(output, /job-same · queued · session #a31f92bc · direct · same session · glimmer glimmer-model/u);
  assert.match(output, /job-other · queued · session #c8920e41 · direct · glimmer glimmer-model/u);
  assert.doesNotMatch(output, /job-other.*same session/u);
  assert.match(output, /job-anon · queued · direct · glimmer glimmer-model$/um);
  assert.match(output, /glimmer · running · loaded · model glimmer-model · GPU observed/u);
  assert.match(output, /    stage prefill/um);
  assert.match(output, /    prefill 34% · cached 120,000\/130,000 · 6,600 uncached left/um);
  assert.match(output, /    slots 1/um);
  assert.match(output, /    cache RAM 16,384 MB/um);
  assert.match(output, /    disk limit 32,768 MiB/um);
  assert.match(output, /    snapshots configured/um);
});

test("commandcode overflow jobs are marked as offload", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      const jobs = match[1] === "mriczo" ? [
        { remoteJobId: "job-gpu", executionHostId: "mriczo", status: "running", runtimeName: "glimmer", profileName: "glimmer" },
        { remoteJobId: "job-off", executionHostId: "mriczo", status: "running", runtimeName: "commandcode",
          profileName: "glimmer", route: { selectionPolicy: "commandcode-overflow" } },
      ] : [];
      return new Response(JSON.stringify({ localQueuedCount: 0, localRunningCount: jobs.length, dispatchPaused: false, jobs }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T01:00:00.000Z"));
  assert.match(output, /Offload: 1 commandcode job active/u);
  assert.match(output, /job-off · running · direct · offload commandcode · commandcode glimmer/u);
  assert.doesNotMatch(output, /job-gpu.*offload/u);
});

test("recent offloads render after the queue", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      return new Response(JSON.stringify({
        localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [],
        recentOffloads: [
          { jobId: "job-off-2", model: "reflection/beam-contributor:free", status: "success", seconds: 1.24 },
          { jobId: "job-off-1", model: "", status: "fail", seconds: 3.1 },
        ],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T01:00:00.000Z"));
  assert.match(output, /Recent offload: job-off-2 → reflection\/beam-contributor:free · success · 1\.2s/u);
  assert.match(output, /Recent offload: job-off-1 · fail · 3\.1s/u);
});

test("recent offloads show their start time", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") {
      return new Response(JSON.stringify({
        localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [],
        recentOffloads: [
          { jobId: "job-off-2", model: "reflection/beam-contributor:free", status: "success",
            seconds: 1.24, startedAt: "2026-12-24T00:59:58Z", finishedAt: "2026-12-24T01:00:00Z" },
          { jobId: "job-off-1", model: "", status: "fail", seconds: 3.1,
            finishedAt: "2026-12-24T00:58:10Z" },
        ],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T01:00:00.000Z"));
  assert.match(output, /Recent offload: job-off-2 → reflection\/beam-contributor:free · success · 1\.2s · start 19:59:58/u);
  assert.match(output, /Recent offload: job-off-1 · fail · 3\.1s · finished 19:58:10/u);
});

test("snapshotCache false renders no snapshots segment", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") return new Response(JSON.stringify({ localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [] }), { status: 200 });
    return new Response(JSON.stringify({ devices: [], executionSlots: [], runtimes: [{
      runtimeName: "glimmer", status: "running", loaded: true, model: "glimmer-model",
      gpuObserved: true, stage: "idle", slotCount: 1,
      cacheRamMb: 16384, cacheRamKnown: true, snapshotCache: false, snapshotSummary: null,
    }] }), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T01:00:00.000Z"));
  assert.match(output, /cache RAM 16,384 MB/u);
  assert.doesNotMatch(output, /snapshots/u);
});

test("CLI returns failure after printing all hosts when one host is unavailable", async () => {
  const { fetchImpl } = createFetch({
    failures: new Map([["http://swac:18886/health", new Error("host is down")]]),
  });
  let output = "";
  const exitCode = await main({ fetchImpl, readProviders: async () => null, write: (text) => { output += text; } });

  assert.equal(exitCode, 1);
  assert.match(output, /mriczo \(mriczo\)/u);
  assert.match(output, /SWAC \(swac\)/u);
  assert.match(output, /Mac Studio \(macstudio\)/u);
  assert.match(output, /host is down/u);
});

function usageSnapshot() {
  return {
    windowHours: 24, windowStart: "2026-12-23T13:00:00Z", windowEnd: "2026-12-24T13:00:00Z",
    basis: "successful calls only",
    jobCount: 12, promptTokens: 48210, cachedPromptTokens: 30115,
    cachedPromptShare: 0.6247, outputTokens: 6540, totalTokens: 54750,
    byRuntime: [
      { runtimeName: "glimmer", jobCount: 3, promptTokens: 12000, cachedPromptTokens: 8000, outputTokens: 900, totalTokens: 12900 },
      { runtimeName: "strata", jobCount: 9, promptTokens: 36210, cachedPromptTokens: 22115, outputTokens: 5640, totalTokens: 41850 },
    ],
    byModel: [
      { runtimeName: "strata", modelName: "qwen4-35b-a3b-ud-iq4_xs", jobCount: 9, promptTokens: 36210, cachedPromptTokens: 22115, outputTokens: 5640, totalTokens: 41850 },
      { runtimeName: "glimmer", modelName: "glimmer", jobCount: 3, promptTokens: 12000, cachedPromptTokens: 8000, outputTokens: 900, totalTokens: 12900 },
    ],
  };
}

test("token usage window is normalized and rendered per host", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") return new Response(JSON.stringify({ localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [] }), { status: 200 });
    const snapshot = { devices: [], executionSlots: [], runtimes: [] };
    if (match[1] === "mriczo") snapshot.tokenUsage24h = usageSnapshot();
    return new Response(JSON.stringify(snapshot), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const mriczo = result.hosts.find(({ id }) => id === "mriczo");

  assert.equal(mriczo.snapshot.tokenUsage24h.windowHours, 24);
  assert.equal(mriczo.snapshot.tokenUsage24h.totalTokens, 54750);
  assert.deepEqual(mriczo.snapshot.tokenUsage24h.byRuntime[0], {
    runtimeName: "glimmer", jobCount: 3, promptTokens: 12000,
    cachedPromptTokens: 8000, outputTokens: 900, totalTokens: 12900,
  });
  assert.equal(mriczo.snapshot.tokenUsage24h.byModel[0].modelName, "qwen4-35b-a3b-ud-iq4_xs");
  assert.equal(result.hosts.find(({ id }) => id === "swac").snapshot.tokenUsage24h, null);

  const output = renderStatus(result, new Date("2026-12-24T13:00:00.000Z"));
  assert.match(output, /Usage 24h: 12 jobs · 54,750 tokens · input 18,095 · output 6,540 · cached 30,115 \(62\.5%\)/u);
  assert.match(output, /    glimmer · 3 jobs · 12,900 tokens/u);
  assert.match(output, /    strata · 9 jobs · 41,850 tokens/u);
  assert.match(output, /    model strata\/qwen4-35b-a3b-ud-iq4_xs · 9 jobs · 41,850 tokens/u);
  assert.equal(output.split("\n").filter((line) => line.includes("Usage 24h")).length, 1);
});

test("hosts without a token usage window render no usage line", async () => {
  const { fetchImpl } = createFetch();
  const output = renderStatus(await collectHousekeeperStatus({ fetchImpl }), new Date("2026-12-24T13:00:00.000Z"));
  assert.doesNotMatch(output, /Usage 24h/u);
});

test("fleet usage line aggregates every host with a usage window", async () => {
  const fetchImpl = async (url) => {
    const match = /^http:\/\/([^/]+):18886\/(health|queue|snapshot)$/u.exec(String(url));
    if (match[2] === "health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (match[2] === "queue") return new Response(JSON.stringify({ localQueuedCount: 0, localRunningCount: 0, dispatchPaused: false, jobs: [] }), { status: 200 });
    const snapshot = { devices: [], executionSlots: [], runtimes: [] };
    if (match[1] === "mriczo") snapshot.tokenUsage24h = usageSnapshot();
    if (match[1] === "swac") snapshot.tokenUsage24h = {
      ...usageSnapshot(), jobCount: 5, promptTokens: 10000, cachedPromptTokens: 4000,
      cachedPromptShare: 0.4, outputTokens: 2000, totalTokens: 12000,
      byRuntime: [{ runtimeName: "strata", jobCount: 5, promptTokens: 10000, cachedPromptTokens: 4000, outputTokens: 2000, totalTokens: 12000 }],
      byModel: [{ runtimeName: "strata", modelName: "qwen4-35b-a3b-ud-iq4_xs", jobCount: 5, promptTokens: 10000, cachedPromptTokens: 4000, outputTokens: 2000, totalTokens: 12000 }],
    };
    return new Response(JSON.stringify(snapshot), { status: 200 });
  };
  const result = await collectHousekeeperStatus({ fetchImpl });
  const output = renderStatus(result, new Date("2026-12-24T13:00:00.000Z"));
  assert.match(output, /Fleet usage 24h: 17 jobs · 66,750 tokens · input 24,095 · output 8,540 · cached 34,115 \(58\.6%\)/u);
  assert.match(output, /    strata · 14 jobs · 53,850 tokens/u);
  assert.match(output, /    glimmer · 3 jobs · 12,900 tokens/u);
  // Model keys merge across hosts: mriczo's 9-job xs model plus swac's
  // 5-job xs model aggregate into one fleet row.
  assert.match(output, /    model strata\/qwen4-35b-a3b-ud-iq4_xs · 14 jobs · 53,850 tokens/u);
  assert.match(output, /    model glimmer\/glimmer · 3 jobs · 12,900 tokens/u);
  assert.doesNotMatch(output, /iq4_xxs/u);
});

test("fleet usage line is absent when no host reports a usage window", async () => {
  const { fetchImpl } = createFetch();
  const output = renderStatus(await collectHousekeeperStatus({ fetchImpl }), new Date("2026-12-24T13:00:00.000Z"));
  assert.doesNotMatch(output, /Fleet usage/u);
});
