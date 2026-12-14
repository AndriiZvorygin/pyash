import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";

import { createGpuHousekeeperAdapter } from "../../../program/runtime/gpu/housekeeper_adapter.mjs";

function makeJsonResponse({ status = 200, body = {}, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERR",
    headers: { get(name) { return headers[String(name).toLowerCase()] || null; } },
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    }
  };
}

function withMockFetch(handler, run) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const call = { url: String(url), options: { ...options } };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return Promise.resolve()
    .then(() => run(calls))
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test("housekeeper adapter getHealth calls GET /health and parses response", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { status: "ok", timestamp: "2026-04-01T00:00:00.000Z" } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090/" });
      const result = await adapter.getHealth();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/health");
      assert.equal(calls[0].options.method, "GET");
      assert.deepEqual(result, { status: "ok", timestamp: "2026-04-01T00:00:00.000Z" });
    }
  );
});

test("housekeeper adapter getSnapshot calls GET /snapshot", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { hostId: "renderbox", queueDepth: 0, devices: [], profiles: [] } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getSnapshot();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/snapshot");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.hostId, "renderbox");
    }
  );
});

test("housekeeper adapter getQueue calls GET /queue", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { queueDepth: 1, jobs: [{ remoteJobId: "job-1" }] } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getQueue();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/queue");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.queueDepth, 1);
    }
  );
});

test("housekeeper adapter reads the exact Ollama model catalog", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { available: true, models: [{ name: "qwen3.5:9b" }] } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getOllamaModels();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/runtime/ollama/models");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.models[0].name, "qwen3.5:9b");
    }
  );
});

test("housekeeper adapter reads Strata context options from the managed runtime", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: {
      runtimeName: "strata", contextLength: 32768, defaultContextLength: 32768,
      options: [8192, 16384, 32768, 65536], configured: true
    } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:18886" });
      const result = await adapter.getStrataContext();
      assert.equal(calls[0].url, "http://housekeeper:18886/runtime/strata/context");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.contextLength, 32768);
      assert.deepEqual(result.options, [8192, 16384, 32768, 65536]);
    }
  );
});

test("housekeeper adapter requests Strata context changes through the manager", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { changed: true, contextLength: 65536 } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:18886" });
      const result = await adapter.setStrataContext({ contextLength: 65536 });
      assert.equal(calls[0].url, "http://housekeeper:18886/runtime/strata/context");
      assert.equal(calls[0].options.method, "POST");
      assert.deepEqual(JSON.parse(calls[0].options.body), { contextLength: 65536 });
      assert.equal(result.contextLength, 65536);
    }
  );
});

test("housekeeper adapter reads Strata model availability from the manager", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { available: true, models: [{ name: "qwen3.8-flash-next-coder-iq1_m" }] } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getStrataModels();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/runtime/strata/models");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.models[0].name, "qwen3.8-flash-next-coder-iq1_m");
    }
  );
});

test("housekeeper adapter reads managed runtime status", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { runtimes: [{ runtimeName: "strata", status: "running", loaded: false }] } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getRuntimes();

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/runtime");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.runtimes[0].runtimeName, "strata");
    }
  );
});

test("housekeeper adapter submitJob posts expected payload", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { remoteJobId: "job-abc", accepted: true } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({
        baseUrl: "http://housekeeper:8090",
        hostId: "renderbox",
        username: "htaf"
      });
      const result = await adapter.submitJob({
        handleId: "h-1",
        runtimeName: "ollama",
        profileName: "qwen2.5",
        jobSpec: { prompt: "hello" },
        targetHostId: "SWAC"
      });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/submit");
      assert.equal(calls[0].options.method, "POST");
      assert.equal(calls[0].options.headers["content-type"], "application/json");
      assert.deepEqual(JSON.parse(calls[0].options.body), {
        handleId: "h-1",
        runtimeName: "ollama",
        profileName: "qwen2.5",
        jobSpec: { prompt: "hello" },
        targetHostId: "swac",
        hostId: "renderbox",
        source: {
          hostId: "renderbox",
          username: "htaf",
          workerId: "pyash-gpu-worker",
          processId: process.pid
        }
      });
      assert.deepEqual(result, { remoteJobId: "job-abc", accepted: true });
    }
  );
});

test("housekeeper adapter retries submit startup failures with the same handle", async () => {
  await withMockFetch(
    async (_call, index) => {
      if (index === 0) throw new Error("connection refused");
      if (index === 1) return makeJsonResponse({
        status: 503,
        body: { code: "housekeeper_starting" },
        headers: { "retry-after": "0.05" }
      });
      return makeJsonResponse({ body: { remoteJobId: "job-retried", accepted: true } });
    },
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:18886" });
      const result = await adapter.submitJob({
        handleId: "adapter-retry-handle",
        runtimeName: "ollama",
        profileName: "test-model",
        jobSpec: { kind: "ollama-chat" }
      });

      assert.equal(calls.length, 3);
      const submitted = calls.map((call) => JSON.parse(call.options.body));
      assert.deepEqual(submitted[1], submitted[0]);
      assert.deepEqual(submitted[2], submitted[0]);
      assert.equal(submitted[0].handleId, "adapter-retry-handle");
      assert.equal(result.remoteJobId, "job-retried");
    }
  );
});

test("housekeeper adapter forwards optional capacity controls", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { remoteJobId: "job-capacity", accepted: true } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090", hostId: "renderbox" });
      await adapter.submitJob({
        handleId: "h-capacity",
        runtimeName: "huggingface",
        profileName: "large-model",
        deviceId: "gpu0",
        dischargeAllowed: true,
        jobSpec: {
          kind: "huggingface-generate",
          resourceRequest: { vramRequiredMb: 22000 }
        }
      });

      assert.deepEqual(JSON.parse(calls[0].options.body), {
        handleId: "h-capacity",
        runtimeName: "huggingface",
        profileName: "large-model",
        deviceId: "gpu0",
        dischargeAllowed: true,
        jobSpec: {
          kind: "huggingface-generate",
          resourceRequest: { vramRequiredMb: 22000 }
        },
        hostId: "renderbox",
        source: {
          hostId: "renderbox",
          username: os.userInfo().username,
          workerId: "pyash-gpu-worker",
          processId: process.pid
        }
      });
    }
  );
});

test("housekeeper adapter forwards optional federation routing metadata", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { remoteJobId: "job-route", accepted: true, forwarded: true } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090", hostId: "mriczo" });
      await adapter.submitJob({
        handleId: "h-route",
        runtimeName: "ollama",
        profileName: "qwen3.5:9b",
        routing: { originHostId: "mriczo", forwardDepth: 1, visitedHosts: ["mriczo"] },
        jobSpec: { kind: "ollama-generate", payload: { model: "qwen3.5:9b", prompt: "hello" } }
      });

      assert.deepEqual(JSON.parse(calls[0].options.body).routing, {
        originHostId: "mriczo",
        forwardDepth: 1,
        visitedHosts: ["mriczo"]
      });
    }
  );
});

test("housekeeper adapter previews capacity without submitting a job", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { dryRun: true, decision: "reclaim-available" } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.previewCapacity({
        runtimeName: "huggingface",
        profileName: "large-model",
        jobSpec: { resourceRequest: { vramRequiredMb: 22000 } }
      });

      assert.equal(calls[0].url, "http://housekeeper:8090/capacity/preview");
      assert.equal(calls[0].options.method, "POST");
      assert.equal(result.dryRun, true);
    }
  );
});

test("housekeeper adapter getJobStatus calls GET /job/<id>", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { status: "running", message: "working", startedAt: "", finishedAt: "" } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      const result = await adapter.getJobStatus({ remoteJobId: "job/one" });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/job/job%2Fone");
      assert.equal(calls[0].options.method, "GET");
      assert.equal(result.status, "running");
    }
  );
});

test("housekeeper adapter preserves HTTP status so missing remote jobs can be resumed", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ status: 404, body: { error: "job not found" } }),
    async () => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:18886" });
      await assert.rejects(
        adapter.getJobStatus({ remoteJobId: "lost-job" }),
        (error) => error.statusCode === 404 && /job not found/u.test(error.message)
      );
    }
  );
});

test("housekeeper adapter discharge posts expected payload", async () => {
  await withMockFetch(
    async () => makeJsonResponse({ body: { success: true } }),
    async (calls) => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090", hostId: "renderbox" });
      const result = await adapter.discharge({ profileName: "qwen2.5" });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "http://housekeeper:8090/discharge");
      assert.equal(calls[0].options.method, "POST");
      assert.deepEqual(JSON.parse(calls[0].options.body), {
        profileName: "qwen2.5",
        hostId: "renderbox"
      });
      assert.deepEqual(result, { success: true });
    }
  );
});

test("housekeeper adapter throws on non-200 responses", async () => {
  await withMockFetch(
    async (call, index) => {
      if (index === 0) return makeJsonResponse({ status: 500, body: { error: "boom" } });
      return makeJsonResponse({ status: 404, body: { error: "missing" } });
    },
    async () => {
      const adapter = createGpuHousekeeperAdapter({ baseUrl: "http://housekeeper:8090" });
      await assert.rejects(
        () => adapter.getHealth(),
        /gpu housekeeper adapter defective \(500\)/
      );
      await assert.rejects(
        () => adapter.submitJob({ handleId: "h", runtimeName: "r", profileName: "p", jobSpec: {} }),
        /gpu housekeeper adapter defective \(404\)/
      );
    }
  );
});
