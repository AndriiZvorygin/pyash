import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import { parse } from "../program/understand/index.mjs";

const examples = [
  "examples/pyash/teaching-video-gpu-queue-mind-duty.pya",
  "examples/pyash/qwen4-pool-gpu-mind-duty.pya"
];

test("queued GPU mind examples use future duties", async () => {
  for (const file of examples) {
    const source = await fs.readFile(file, "utf8");
    assert.match(source, /vyah start future be gpu mind do/u, file);
    assert.match(source, /vyah await be gpu do/u, file);
    assert.doesNotMatch(source, /be teaching video (wide )?do/u, file);
  }
});

test("queued GPU mind examples parse sentence by sentence", async () => {
  for (const file of examples) {
    const source = await fs.readFile(file, "utf8");
    const lines = source.split(/\n/u).map((line) => line.trim()).filter(Boolean);
    for (const line of lines) {
      const parsed = parse(line);
      assert.equal(parsed?.mood, line.endsWith(" do") ? "do" : "ya", `${file}: ${line}`);
    }
  }
});

test("Qwen4 pool example selects the Strata logical alias without a host pin", async () => {
  const source = await fs.readFile("examples/pyash/qwen4-pool-gpu-mind-duty.pya", "utf8");
  const startLine = source.split(/\n/u).map((line) => line.trim()).find(Boolean);
  const parsed = parse(startLine);
  const jobSpec = JSON.parse(parsed?.ob?.text ?? "{}");

  assert.equal(parsed?.be, "gpu mind");
  assert.equal(parsed?.su?.name, "teaching video message duty");
  assert.equal(jobSpec.runtimeName, "strata");
  assert.equal(jobSpec.profileName, "qwen4");
  assert.equal(jobSpec.kind, "strata-chat");
  assert.equal(jobSpec.payload?.model, "qwen4");
  assert.equal(jobSpec.payload?.stream, false);
  assert.equal(jobSpec.housekeeperTargetHostId, undefined);
});
