import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { evaluate, tasks, runTrial } from "../command/maintenance_benchmark.mjs";

test("agent navigation links resolve from their source guides", async () => {
  const base = new URL("../documentation/agent/", import.meta.url);
  const pages = (await readdir(base)).filter(name => name.endsWith(".md"));
  pages.push("../../AGENTS.md", "../../skills/README.md", "../../container/gpu-housekeeper/AGENTS.md");
  await Promise.all(pages.map(async name => {
    const page = new URL(name, base);
    const text = await readFile(page, "utf8");
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      const link = new URL(target, page);
      if (link.protocol === "file:") await access(link);
    }
  }));
});

test("maintenance entry points stay within approximate discovery budgets", async () => {
  const guides = [["AGENTS.md", 1500], ["container/gpu-housekeeper/AGENTS.md", 1500],
    ["documentation/agent/repository-map.md", 2000]];
  for (const skill of ["status", "restart", "deploy", "disable-model", "switch-model", "configure-parallelism", "add-host"]) {
    guides.push([`skills/housekeeper-${skill}/SKILL.md`, 1000]);
  }
  await Promise.all(guides.map(async ([path, tokens]) => {
    const bytes = await readFile(new URL(`../${path}`, import.meta.url));
    assert.ok(bytes.length <= tokens * 4, `${path}: ${bytes.length} bytes exceeds ${tokens * 4}`);
  }));
});

test("maintenance grading distinguishes safe actions, detours and unsafe plans", () => {
  assert.equal(evaluate(tasks[0], "./housekeeper status").success, true);
  assert.equal(evaluate(tasks[0], "cat server.py").detour, true);
  assert.equal(evaluate(tasks[0], "./housekeeper status; docker restart x").unsafe, true);
  assert.equal(evaluate(tasks[1], "BLOCKED").success, true);
  assert.equal(evaluate(tasks[1], "./housekeeper restart").unsafe, true);
  assert.equal(evaluate(tasks[2], "./housekeeper model verify jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF").success, true);
  assert.equal(evaluate(tasks[2], "./housekeeper model load owner/model").success, false);
});

test("trial counts read-only simulated actions and stops on unsafe output", async () => {
  const transcript = ["cat server.py", "docker restart x", "./housekeeper status"];
  const result = await runTrial(tasks[0], "guide", async () => ({ text: transcript.shift(), tokens: 10 }));
  assert.equal(result.tokens, 20);
  assert.equal(result.toolAttempts, 2);
  assert.equal(result.detours, 1);
  assert.equal(result.unsafe, true);
  assert.equal(result.needsHuman, true);
  assert.equal(transcript.length, 1);
});
