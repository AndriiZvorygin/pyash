import assert from "node:assert/strict";
import test from "node:test";
import { apply } from "../index.js";

test("registers the qwen4 pool alias without changing the profile default", async () => {
  let registration;
  let cleanup;
  const ctx = {
    llm: {
      registerAdapter(providers, adapter) {
        registration = { providers, adapter };
        return () => {};
      }
    },
    effect(effect) {
      cleanup = effect();
    }
  };
  const config = {
    managerUrl: "http://housekeeper.test",
    model: "qwen4",
    contextWindow: 262144,
    maxTokens: 8192,
    vramRequiredMb: 20000,
    requestTimeoutMs: 3600000
  };

  apply(ctx, config);
  assert.deepEqual(registration.providers, ["pyash-gpu-housekeeper"]);
  assert.equal(registration.adapter.providerInfo("pyash-gpu-housekeeper").name, "Pyash GPU Housekeeper");
  assert.deepEqual(await registration.adapter.listModels("pyash-gpu-housekeeper"), [{
    provider: "pyash-gpu-housekeeper",
    id: "qwen4",
    name: "qwen4",
    description: "Strata model executed by Pyash GPU Housekeeper",
    inputModalities: ["text"]
  }]);
  const model = await registration.adapter.resolveModel("pyash-gpu-housekeeper", "qwen4");
  assert.equal(model.context.contextWindow, 262144);
  assert.deepEqual(model.inputModalities, ["text"]);
  assert.equal(registration.adapter.providerRetryPolicy("pyash-gpu-housekeeper").maxRetries, 0);
  cleanup();
});
