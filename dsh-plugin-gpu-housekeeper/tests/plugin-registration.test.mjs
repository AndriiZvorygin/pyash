import assert from "node:assert/strict";
import test from "node:test";
import { apply, Config } from "../index.js";

test("registers the qwen4 pool alias with a 12 GiB-host-compatible admission default", async () => {
  let registration;
  let cleanup;
  const attachmentsService = {
    readImageRequest: async () => { throw new Error("not used in this registration test"); }
  };
  const ctx = {
    get(name) {
      return name === "attachments" ? attachmentsService : undefined;
    },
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
  const config = Config({
    managerUrl: "http://housekeeper.test",
  });
  assert.equal(config.model, "qwen4");
  assert.equal(config.contextWindow, 262144);
  assert.equal(config.maxTokens, 8192);
  assert.equal(config.vramRequiredMb, 10000);

  apply(ctx, config);
  assert.deepEqual(registration.providers, ["pyash-gpu-housekeeper"]);
  assert.equal(registration.adapter.providerInfo("pyash-gpu-housekeeper").name, "Pyash GPU Housekeeper");
  assert.deepEqual(await registration.adapter.listModels("pyash-gpu-housekeeper"), [{
    provider: "pyash-gpu-housekeeper",
    id: "qwen4",
    name: "qwen4",
    description: "Strata model executed by Pyash GPU Housekeeper",
    inputModalities: ["text", "image"]
  }]);
  const model = await registration.adapter.resolveModel("pyash-gpu-housekeeper", "qwen4");
  assert.equal(model.context.contextWindow, 262144);
  assert.deepEqual(model.inputModalities, ["text", "image"]);
  assert.equal(model.reasoning.defaultEffort, "high");
  assert.equal(registration.adapter.providerRetryPolicy("pyash-gpu-housekeeper").maxRetries, 0);
  cleanup();
});
