import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Qwen ASR workflow uses portable SDPA attention for CUDA and MPS hosts", async () => {
  const workflowPath = path.join(ROOT, "hear", "comfyui", "qwen3-asr-timestamps-attn2.json");
  const workflow = JSON.parse(await fs.readFile(workflowPath, "utf8"));
  const loaders = (workflow.nodes ?? [])
    .filter((node) => node?.type === "Qwen3ASRLoader");

  assert.equal(loaders.length, 1);
  assert.equal(loaders[0].widgets_values[3], "sdpa");
});
