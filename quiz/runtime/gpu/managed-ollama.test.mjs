import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_TEXT_MODEL,
  ensureManagedOllamaModel,
  normalizeManagedMessageContent,
  requestManagedOllamaChat,
  resolveManagedComfyUiProviderUrl,
  resolveGpuHousekeeperUrl,
  submitManagedGpuJob,
} from "../../../program/runtime/gpu/managed-ollama.mjs";
import { resolveConfiguredNumber } from "../../../program/runtime/gpu/configured-endpoints.mjs";
import { resolveTextModel, resolveVisionModel } from "../../../program/runtime/gpu/text-model.mjs";

function response(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "error",
    headers: { get(name) { return headers[String(name).toLowerCase()] || null; } },
    async json() { return payload; },
    async text() { return JSON.stringify(payload); },
  };
}

test("remote Ollama requests leave Qwen resource demand to the host housekeeper", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ accepted: true, remoteJobId: "job-abc" });
    if (url.includes("/job/job-abc/wait?")) return response({ status: "success", result: { message: { content: "ok" } } });
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await requestManagedOllamaChat({
    ollamaUrl: "http://mriczo:11434/api/chat",
    managerUrl: "http://test-housekeeper:8090",
    env: { PYA_TEXT_BACKEND: "ollama" },
    hostId: "debtcollecting",
    messages: [{ role: "user", content: "Say ok" }],
    sessionAffinityKey: "coding-session-1",
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(result.message.content, "ok");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://test-housekeeper:8090/submit");
  assert.equal(calls[0].body.runtimeName, "ollama");
  assert.equal(calls[0].body.hostId, "debtcollecting");
  assert.deepEqual(calls[0].body.source, {
    hostId: "debtcollecting",
    username: os.userInfo().username,
    workerId: "pyash-managed-ollama",
    processId: process.pid,
  });
  assert.equal(calls[0].body.profileName, DEFAULT_TEXT_MODEL);
  assert.equal(calls[0].body.jobSpec.kind, "ollama-chat");
  assert.equal(calls[0].body.jobSpec.resourceRequest, undefined);
  assert.equal(calls[0].body.jobSpec.payload.model, DEFAULT_TEXT_MODEL);
  assert.equal(calls[0].body.sessionAffinityKey, "coding-session-1");
  assert.match(calls[1].url, /\/job\/job-abc\/wait\?timeoutMs=/u);
});

test("managed message content normalizes provider text blocks without inventing prose", () => {
  assert.equal(normalizeManagedMessageContent("plain"), "plain");
  assert.equal(normalizeManagedMessageContent([
    { type: "text", text: "{\"summary\":" },
    { type: "text", text: "\"ok\"}" },
  ]), '{"summary":"ok"}');
  assert.equal(normalizeManagedMessageContent({ content: "nested" }), "nested");
});

test("concurrent managed GPU submissions get unique idempotency handles", async () => {
  const calls = [];
  const registrations = new Map();
  let nextJob = 0;
  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith("/submit")) {
      const prior = registrations.get(body.handleId);
      if (prior && JSON.stringify(prior.body) !== JSON.stringify(body)) {
        return response({ accepted: false, error: "handleId is already registered with different job content" }, 400);
      }
      if (prior) return response({ accepted: true, remoteJobId: prior.remoteJobId });
      const remoteJobId = `job-concurrent-${++nextJob}`;
      registrations.set(body.handleId, { body, remoteJobId });
      return response({ accepted: true, remoteJobId });
    }
    const remoteJobId = url.match(/\/job\/([^/]+)\/wait\?/u)?.[1];
    return response({ status: "success", result: { remoteJobId } });
  };
  const originalNow = Date.now;
  Date.now = () => 123456789;
  try {
    const results = await Promise.all([1, 2].map((index) => submitManagedGpuJob({
      runtimeName: "strata",
      profileName: "qwen4",
      managerUrl: "http://test-housekeeper:8090",
      jobSpec: { kind: "strata-chat", payload: { model: "qwen4", prompt: `session ${index}` } },
      fetchImpl,
      pollIntervalMs: 1,
    })));

    const submitted = calls.filter((call) => call.url.endsWith("/submit"));
    assert.equal(submitted.length, 2);
    assert.equal(new Set(submitted.map((call) => call.body.handleId)).size, 2);
    assert.equal(new Set(results.map((result) => result.remoteJobId)).size, 2);
  } finally {
    Date.now = originalNow;
  }
});

test("managed Strata jobs use the 10GB capacity request for Qwen4 profiles", async () => {
  const calls = [];
  const priorGpu = process.env.PYA_GPU_VRAM_REQUIRED_MB;
  const priorOllama = process.env.PYA_OLLAMA_VRAM_REQUIRED_MB;
  delete process.env.PYA_GPU_VRAM_REQUIRED_MB;
  delete process.env.PYA_OLLAMA_VRAM_REQUIRED_MB;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "job-qwen4-strata" });
    return response({ status: "success", result: { message: "ok" } });
  };
  try {
    await submitManagedGpuJob({
      runtimeName: "strata",
      profileName: "qwen4-35b-a3b-compact",
      managerUrl: "http://test-housekeeper:8090",
      jobSpec: {
        kind: "strata-chat",
        payload: { model: "qwen4-35b-a3b-compact", messages: [] }
      },
      fetchImpl,
      pollIntervalMs: 1,
    });
  } finally {
    if (priorGpu === undefined) delete process.env.PYA_GPU_VRAM_REQUIRED_MB;
    else process.env.PYA_GPU_VRAM_REQUIRED_MB = priorGpu;
    if (priorOllama === undefined) delete process.env.PYA_OLLAMA_VRAM_REQUIRED_MB;
    else process.env.PYA_OLLAMA_VRAM_REQUIRED_MB = priorOllama;
  }

  const submitted = calls.find((call) => call.url.endsWith("/submit"));
  assert.ok(submitted);
  assert.equal(submitted.body.jobSpec.payload.model, "qwen4-35b-a3b-compact");
  assert.equal(submitted.body.jobSpec.resourceRequest.vramRequiredMb, 10000);
});

test("managed Ollama waits use the configured Housekeeper queue timeout, not the short caller timeout", async (t) => {
  const configRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-manager-queue-timeout-"));
  t.after(() => fs.rm(configRoot, { recursive: true, force: true }));
  const defaultsPath = path.join(configRoot, "configure", "default.pya");
  await fs.mkdir(path.dirname(defaultsPath), { recursive: true });
  await fs.writeFile(defaultsPath, [
    'exists su name gpu queue wait milliseconds ob num 1000 be default ya',
  ].join("\n"), "utf8");
  assert.equal(resolveConfiguredNumber("gpu queue wait milliseconds", { cwd: configRoot }), 1000);

  let polls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/submit")) return response({ remoteJobId: "job-after-queue" });
    if (url.includes("/job/job-after-queue/wait?")) {
      polls += 1;
      return response(polls < 4
        ? { status: "queued" }
        : { status: "success", result: { message: { content: "completed" } } });
    }
    if (url.endsWith("/job/job-after-queue")) {
      polls += 1;
      return response(polls < 4
        ? { status: "queued" }
        : { status: "success", result: { message: { content: "completed" } } });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await requestManagedOllamaChat({
    cwd: configRoot,
    env: { PYA_TEXT_BACKEND: "ollama" },
    ollamaUrl: "http://ollama.invalid:11434/api/chat",
    managerUrl: "http://housekeeper.invalid:18886",
    messages: [{ role: "user", content: "wait for the queued job" }],
    fetchImpl,
    timeoutMs: 1,
    pollIntervalMs: 5,
  });

  assert.equal(result.message.content, "completed");
  assert.ok(polls >= 4);
});

test("aborting a managed Ollama turn cancels its Housekeeper job before returning", async () => {
  const controller = new AbortController();
  const calls = [];
  let polling = false;
  let jobPolls = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ accepted: true, remoteJobId: "job-to-cancel" });
    if (url.includes("/job/job-to-cancel/wait?")) {
      jobPolls += 1;
      if (jobPolls > 1) return response({ status: "cancelled" });
      polling = true;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
    if (url.endsWith("/job/job-to-cancel")) {
      jobPolls += 1;
      return response({ status: jobPolls > 1 ? "cancelled" : "running" });
    }
    if (url.endsWith("/cancel")) return response({ accepted: true, status: "cancelling", remoteJobId: "job-to-cancel" });
    throw new Error(`unexpected URL ${url}`);
  };

  const pending = requestManagedOllamaChat({
    ollamaUrl: "http://mriczo:11434/api/chat",
    managerUrl: "http://test-housekeeper:8090",
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "original question" }],
    fetchImpl,
    signal: controller.signal,
  });
  for (let attempt = 0; !polling && attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!polling) {
    controller.abort(new Error("test timed out waiting for the Housekeeper job poll"));
    await pending.catch(() => {});
    assert.fail("managed Ollama request never began polling its submitted job");
  }
  controller.abort(new Error("user steered the active turn"));

  await assert.rejects(pending, /user steered the active turn/u);
  const cancellation = calls.find((call) => call.url.endsWith("/cancel"));
  assert.deepEqual(cancellation.body, {
    remoteJobId: "job-to-cancel",
    handleId: calls[0].body.handleId,
  });
});

test("managed Ollama retries transient Housekeeper transport failures with one submission handle", async () => {
  const calls = [];
  let submitAttempts = 0;
  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith("/submit")) {
      submitAttempts += 1;
      if (submitAttempts < 3) {
        const error = new TypeError("fetch failed");
        error.cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
        throw error;
      }
      return response({ accepted: true, remoteJobId: "job-after-retry" });
    }
    if (url.includes("/job/job-after-retry/wait?")) {
      return response({ status: "success", result: { message: { content: "ok" } } });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await requestManagedOllamaChat({
    ollamaUrl: "http://mriczo:11434/api/chat",
    managerUrl: "http://test-housekeeper:8090",
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "Say ok" }],
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(result.message.content, "ok");
  assert.equal(submitAttempts, 3);
  assert.equal(new Set(calls.filter((call) => call.url.endsWith("/submit")).map((call) => call.body.handleId)).size, 1);
  assert.equal(calls.length, 4);
});

test("managed Ollama retries a transient long-poll failure without resubmitting the job", async () => {
  const calls = [];
  let waitAttempts = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ accepted: true, remoteJobId: "job-wait-retry" });
    if (url.includes("/job/job-wait-retry/wait?")) {
      waitAttempts += 1;
      if (waitAttempts === 1) {
        const error = new TypeError("fetch failed");
        error.cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
        throw error;
      }
      return response({ status: "success", result: { message: { content: "recovered" } } });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await requestManagedOllamaChat({
    ollamaUrl: "http://mriczo:11434/api/chat",
    managerUrl: "http://test-housekeeper:8090",
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "Say recovered" }],
    fetchImpl,
    timeoutMs: 5000,
  });

  assert.equal(result.message.content, "recovered");
  assert.equal(calls.filter((call) => call.url.endsWith("/submit")).length, 1);
  assert.equal(waitAttempts, 2);
});

test("managed Ollama falls back to status polling when a peer lacks long-poll support", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/submit")) return response({ remoteJobId: "legacy-peer-job" });
    if (url.includes("/job/legacy-peer-job/wait?")) return response({ error: "not found" }, 404);
    if (url.endsWith("/job/legacy-peer-job")) {
      return response({ status: "success", result: { message: { content: "legacy ok" } } });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await requestManagedOllamaChat({
    model: "qwen3.5:9b",
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "Say ok" }],
    ollamaUrl: "http://ollama.invalid:11434",
    managerUrl: "http://housekeeper.invalid:18886",
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(result.message.content, "legacy ok");
  assert.equal(calls.length, 3);
  assert.ok(calls[1].includes("/wait?timeoutMs="));
  assert.ok(calls[2].endsWith("/job/legacy-peer-job"));
});

test("manager-required Ollama requests fail closed before any direct provider call", async () => {
  let providerCalls = 0;
  await assert.rejects(
    requestManagedOllamaChat({
      ollamaUrl: "http://mriczo:11434/api/chat",
      requireManager: true,
      env: { PYA_TEXT_BACKEND: "ollama" },
      fetchImpl: async () => {
        providerCalls += 1;
        return response({ message: { content: "direct" } });
      },
      messages: [{ role: "user", content: "Say no" }],
      pollIntervalMs: 1,
    }),
    /requires PYA_GPU_HOUSEKEEPER_URL/u
  );
  assert.equal(providerCalls, 0);
});

test("aborting a managed Ollama chat cancels its Housekeeper job and waits for terminal status", async () => {
  const controller = new AbortController();
  const calls = [];
  let statusReads = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "cancel-me" });
    if (url.includes("/job/cancel-me/wait?")) {
      return response({ error: "not found" }, 404);
    }
    if (url.endsWith("/job/cancel-me")) {
      statusReads += 1;
      return response({ status: statusReads === 1 ? "running" : "cancelled" });
    }
    if (url.endsWith("/cancel")) return response({ accepted: true, status: "cancelling", remoteJobId: "cancel-me" });
    throw new Error(`unexpected URL ${url}`);
  };

  const pending = requestManagedOllamaChat({
    model: "qwen3.5:9b",
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "hold" }],
    ollamaUrl: "http://ollama.invalid:11434",
    managerUrl: "http://housekeeper.invalid:18886",
    fetchImpl,
    signal: controller.signal,
    pollIntervalMs: 1000,
  });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error("steering input"));

  await assert.rejects(pending, /steering input/u);
  assert.equal(calls.some((call) => call.url.endsWith("/cancel")), true);
  assert.ok(statusReads >= 2, "the client must observe terminal cancellation before rejecting");
});

test("text and vision models are loaded from declarative pya configuration", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-model-config-"));
  const runtimePath = path.join(dir, "runtime.pya");
  await fs.writeFile(runtimePath, [
    'su name model ob text "runtime-text-model" ya',
    'su name see default mind ob text "runtime-vision-model" ya',
  ].join("\n"), "utf8");
  assert.equal(resolveTextModel("", { runtimePath, env: {} }), "runtime-text-model");
  assert.equal(resolveVisionModel("", { runtimePath, env: {} }), "runtime-vision-model");
  // The legacy environment-object call shape remains supported for callers
  // that have not migrated to the explicit options object.
  assert.equal(resolveTextModel("", { PYA_TEXT_MODEL: "env-text-model" }), "env-text-model");
  assert.equal(DEFAULT_TEXT_MODEL, "qwen4");
  assert.equal(resolveVisionModel(), "qwen4");

  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "configured-job" });
    return response({ status: "success", result: { message: { content: "configured" } } });
  };
  await requestManagedOllamaChat({
    ollamaUrl: "http://mriczo:11434/api/chat",
    managerUrl: "http://test-housekeeper:8090",
    runtimePath,
    env: { PYA_TEXT_BACKEND: "ollama" },
    messages: [{ role: "user", content: "hello" }],
    fetchImpl,
    pollIntervalMs: 1,
  });
  assert.equal(calls[0].body.jobSpec.payload.model, "runtime-text-model");
});

test("configured Strata text backends use the Housekeeper strata queue", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-strata-model-config-"));
  const runtimePath = path.join(dir, "runtime.pya");
  await fs.writeFile(runtimePath, [
    'su name backend ob text "strata command mind" ya',
    'su name model ob text "qwen4" ya',
  ].join("\n"), "utf8");
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "strata-job" });
    return response({
      status: "success",
      result: { choices: [{ message: { role: "assistant", content: "strata response" } }] },
    });
  };
  const result = await requestManagedOllamaChat({
    runtimePath,
    env: {},
    managerUrl: "http://test-housekeeper:18886",
    messages: [{ role: "user", content: "hello" }],
    fetchImpl,
    pollIntervalMs: 1,
  });
  assert.equal(result.message.content, "strata response");
  assert.equal(calls[0].body.runtimeName, "strata");
  assert.equal(calls[0].body.profileName, "qwen4");
  assert.equal(calls[0].body.jobSpec.kind, "strata-chat");
  assert.equal(calls[0].body.jobSpec.resourceRequest.vramRequiredMb, 20000);
  assert.equal(calls[0].body.jobSpec.payload.model, "qwen4");
  await fs.rm(dir, { recursive: true, force: true });
});

test("the repository default qwen4 model uses Strata without a house-local runtime file", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "default-strata-job" });
    return response({
      status: "success",
      result: { choices: [{ message: { role: "assistant", content: "default strata response" } }] },
    });
  };
  const result = await requestManagedOllamaChat({
    env: {},
    managerUrl: "http://test-housekeeper:18886",
    messages: [{ role: "user", content: "hello" }],
    fetchImpl,
    pollIntervalMs: 1,
  });
  assert.equal(result.message.content, "default strata response");
  assert.equal(calls[0].body.runtimeName, "strata");
  assert.equal(calls[0].body.profileName, "qwen4");
  assert.equal(calls[0].body.jobSpec.payload.model, "qwen4");
});

test("Strata converts Ollama JSON schemas to the supported JSON schema response format", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-strata-json-format-"));
  const runtimePath = path.join(dir, "runtime.pya");
  await fs.writeFile(runtimePath, 'su name backend ob text "strata command mind" ya\n', "utf8");
  const schema = {
    type: "object",
    properties: { summary: { type: "string" } },
    required: ["summary"],
    additionalProperties: false,
  };
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "strata-json-format-job" });
    return response({
      status: "success",
      result: { choices: [{ message: { role: "assistant", content: "{\\\"summary\\\":\\\"grounded\\\"}" } }] },
    });
  };

  await requestManagedOllamaChat({
    runtimePath,
    env: {},
    managerUrl: "http://test-housekeeper:18886",
    messages: [{ role: "user", content: "Return the summary." }],
    format: schema,
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(calls[0].body.profileName, DEFAULT_TEXT_MODEL);
  assert.deepEqual(calls[0].body.jobSpec.payload.response_format, {
    type: "json_schema",
    json_schema: {
      name: "pyash_response",
      schema,
    },
  });
  await fs.rm(dir, { recursive: true, force: true });
});

test("housekeeper URL comes from explicit configuration instead of provider host inference", async () => {
  const configRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-gpu-housekeeper-config-"));
  const configPath = path.join(configRoot, "configure", "default.pya");
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, 'exists su name gpu housekeeper url ob text "http://configured-manager:18886" be default ya\n', "utf8");
  assert.equal(resolveGpuHousekeeperUrl({ ollamaUrl: "http://mriczo:8188", configPaths: [configPath] }), "http://configured-manager:18886");
  assert.equal(resolveGpuHousekeeperUrl({ ollamaUrl: "http://localhost:11434", configPaths: [configPath] }), "http://configured-manager:18886");
  assert.equal(resolveGpuHousekeeperUrl({ managerUrl: "http://gpu-manager:8090/" }), "http://gpu-manager:8090");
});

test("generic ComfyUI jobs use the same manager queue and return the remote result", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "job-comfy" });
    return response({
      status: "completed",
      executionHostId: "macstudio",
      result: { promptId: "prompt-1", history: { outputs: {} } },
    });
  };
  const result = await submitManagedGpuJob({
    runtimeName: "comfyui",
    profileName: "qwen3-asr",
    providerUrl: "http://mriczo:8188",
    managerUrl: "http://test-housekeeper:8090",
    hostId: "debtcollecting",
    jobSpec: { kind: "comfyui-hear", prompt: { "1": { class_type: "LoadAudio", inputs: {} } } },
    fetchImpl,
    pollIntervalMs: 1,
  });
  assert.equal(result.promptId, "prompt-1");
  assert.equal(result.remoteJobId, "job-comfy");
  assert.equal(result.executionHostId, "macstudio");
  assert.equal(calls[0].url, "http://test-housekeeper:8090/submit");
  assert.equal(calls[0].body.runtimeName, "comfyui");
  assert.equal(calls[0].body.hostId, "debtcollecting");
  assert.deepEqual(calls[0].body.source, {
    hostId: "debtcollecting",
    username: os.userInfo().username,
    workerId: "pyash-managed-gpu-client",
    processId: process.pid,
  });
  assert.equal(calls[0].body.jobSpec.resourceRequest.vramRequiredMb, 12000);
});

test("managed ComfyUI output host follows the Housekeeper execution host", async () => {
  const calls = [];
  const url = await resolveManagedComfyUiProviderUrl({
    managerUrl: "http://mriczo:18886",
    providerUrl: "http://mriczo:8188",
    executionHostId: "MacStudio",
    fetchImpl: async (requestUrl) => {
      calls.push(requestUrl);
      return response({
        hostId: "mriczo",
        federation: {
          peers: [
            { hostId: "macstudio", url: "http://[2001:db8::1]:18886|http://172.25.0.1:18887" },
          ],
        },
      });
    },
  });

  assert.equal(url, "http://[2001:db8::1]:8188");
  assert.deepEqual(calls, ["http://mriczo:18886/snapshot"]);
});

test("managed GPU submit retries transport failures and readiness responses with the same handle", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith("/submit")) {
      const attempt = calls.filter((call) => call.url.endsWith("/submit")).length;
      if (attempt === 1) throw new Error("connection refused");
      if (attempt === 2) return response({ code: "housekeeper_starting" }, 503, { "retry-after": "0.05" });
      return response({ accepted: true, remoteJobId: "job-retried" });
    }
    return response({ status: "success", result: { text: "done" } });
  };

  const result = await submitManagedGpuJob({
    runtimeName: "comfyui",
    profileName: "test-profile",
    managerUrl: "http://test-housekeeper:8090",
    handleId: "stable-retry-handle",
    jobSpec: { kind: "test-job" },
    fetchImpl,
    pollIntervalMs: 1,
  });

  const submits = calls.filter((call) => call.url.endsWith("/submit"));
  assert.equal(submits.length, 3);
  assert.deepEqual(submits.map((call) => call.body), [submits[0].body, submits[0].body, submits[0].body]);
  assert.equal(submits[0].body.handleId, "stable-retry-handle");
  assert.equal(result.remoteJobId, "job-retried");
});

test("managed GPU jobs retry a terminal ComfyUI execution interruption once", async () => {
  const calls = [];
  let submissions = 0;
  const interrupted = {
    status_str: "error",
    completed: false,
    messages: [["execution_interrupted", { node_id: "5", node_type: "PreviewAny" }]],
  };
  const fetchImpl = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    if (url.endsWith("/submit")) {
      submissions += 1;
      return response({ remoteJobId: submissions === 1 ? "job-interrupted" : "job-recovered" });
    }
    if (url.includes("/job/job-interrupted/wait?")) {
      return response({ status: "error", error: { message: JSON.stringify(interrupted) } });
    }
    if (url.includes("/job/job-recovered/wait?")) {
      return response({ status: "success", result: { promptId: "prompt-recovered" } });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const result = await submitManagedGpuJob({
    runtimeName: "comfyui",
    profileName: "qwen3-asr",
    managerUrl: "http://test-housekeeper:8090",
    handleId: "stable-comfy-recovery",
    jobSpec: { kind: "comfyui-hear", prompt: { "1": { class_type: "LoadAudio", inputs: {} } } },
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(result.promptId, "prompt-recovered");
  assert.equal(submissions, 2);
  const submitted = calls.filter((call) => call.url.endsWith("/submit"));
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted.map((call) => call.body.handleId), [
    "stable-comfy-recovery",
    "stable-comfy-recovery-retry-1",
  ]);
});

test("managed GPU jobs do not retry a non-interrupted ComfyUI failure", async () => {
  let submissions = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/submit")) {
      submissions += 1;
      return response({ remoteJobId: "job-invalid-workflow" });
    }
    return response({ status: "error", error: "workflow node validation failed" });
  };

  await assert.rejects(submitManagedGpuJob({
    runtimeName: "comfyui",
    profileName: "qwen3-asr",
    managerUrl: "http://test-housekeeper:8090",
    jobSpec: { kind: "comfyui-hear", prompt: {} },
    fetchImpl,
    pollIntervalMs: 1,
  }), /workflow node validation failed/u);
  assert.equal(submissions, 1);
});

test("Ollama model provisioning uses one exact queued housekeeper job", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "job-ensure" });
    return response({
      status: "success",
      result: { state: "available", model: "qwen3.5:9b", pulled: false },
    });
  };

  const result = await ensureManagedOllamaModel({
    model: "qwen3.5:9b",
    managerUrl: "http://test-housekeeper:8090",
    vramRequiredMb: 7000,
    pullIfMissing: false,
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(result.state, "available");
  assert.equal(calls[0].body.runtimeName, "ollama");
  assert.equal(calls[0].body.hostId, os.hostname());
  assert.deepEqual(calls[0].body.source, {
    hostId: os.hostname(),
    username: os.userInfo().username,
    workerId: "pyash-managed-gpu-client",
    processId: process.pid,
  });
  assert.equal(calls[0].body.profileName, "qwen3.5:9b");
  assert.equal(calls[0].body.jobSpec.kind, "ollama-ensure-model");
  assert.equal(calls[0].body.jobSpec.payload.model, "qwen3.5:9b");
  assert.equal(calls[0].body.jobSpec.payload.pullIfMissing, false);
  assert.equal(calls[0].body.jobSpec.resourceRequest.vramRequiredMb, 7000);
});

test("Ollama model pulls carry an expected size and can target a remote host manager", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith("/submit")) return response({ remoteJobId: "job-pull" });
    return response({ status: "success", result: { state: "available", pulled: true } });
  };

  await ensureManagedOllamaModel({
    model: "hf.co/prometheus-eval/prometheus-7b-v2.0-GGUF:Q4_K_M",
    managerUrl: "http://mriczo:18886",
    targetHostId: "swac",
    vramRequiredMb: 6120,
    modelSizeEstimateMb: 4167.2,
    pullIfMissing: true,
    fetchImpl,
    pollIntervalMs: 1,
  });

  assert.equal(calls[0].url, "http://mriczo:18886/submit");
  assert.equal(calls[0].body.targetHostId, "swac");
  assert.equal(calls[0].body.jobSpec.resourceRequest.modelSizeEstimateMb, 4168);
  assert.equal(calls[0].body.jobSpec.payload.pullIfMissing, true);
});

test("Ollama model provisioning requires an explicit VRAM request", async () => {
  await assert.rejects(
    ensureManagedOllamaModel({ model: "qwen3.5:9b", fetchImpl: async () => response({}) }),
    /requires an explicit vramRequiredMb/u
  );
});
