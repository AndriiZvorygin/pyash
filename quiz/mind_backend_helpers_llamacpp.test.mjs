import test from "node:test";
import assert from "node:assert/strict";
import {
  MIND_BACKEND_CHOICES,
  canonicalizeMindBackend,
  defaultMindHostForSource,
  defaultMindModelForSource,
  fetchLlamaCppModels,
  findMindBackendChoice
} from "../command/pyash/mind_backend_helpers.mjs";

test("llama.cpp is selectable with a local model endpoint", () => {
  assert.equal(findMindBackendChoice("llama.cpp")?.value, "local model command mind");
  assert.equal(canonicalizeMindBackend("llama-cpp"), "local model command mind");
  assert.equal(defaultMindHostForSource("llama.cpp"), "http://127.0.0.1:8082");
  assert.equal(defaultMindModelForSource("llama.cpp"), "local-model");
  assert.ok(MIND_BACKEND_CHOICES.some(({ key }) => key === "llama.cpp"));
});

test("llama.cpp model discovery returns unique OpenAI model IDs with configured auth", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.LLAMACPP_API_KEY;
  const calls = [];
  process.env.LLAMACPP_API_KEY = "local-test-key";
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), authorization: options.headers.Authorization });
    return {
      ok: true,
      async json() {
        return { data: [{ id: "qwen3.8:9b" }, { id: "qwen3.5:9b" }, { id: "qwen3.8:9b" }] };
      }
    };
  };
  try {
    const models = await fetchLlamaCppModels("http://swac:8082/");
    assert.deepEqual(calls, [{ url: "http://swac:8082/v1/models", authorization: "Bearer local-test-key" }]);
    assert.deepEqual(models, { ok: true, models: ["qwen3.8:9b", "qwen3.5:9b"] });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.LLAMACPP_API_KEY;
    else process.env.LLAMACPP_API_KEY = originalKey;
  }
});
