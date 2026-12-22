import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { admin } from "../command/housekeeper_admin.mjs";

async function fixture(t) {
  const dir = await mkdtemp(`${tmpdir()}/hk-admin-`);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = `${dir}/.env`;
  await writeFile(file, "OTHER=value\nGPU_HOUSEKEEPER_STRATA_DISABLED_MODELS=older\nGPU_HOUSEKEEPER_STRATA_KEEP_WARM=true\n");
  const strata = { runtimeName: "strata", model: "alpha", loaded: true, status: "running" };
  const llama = { runtimeName: "llama.cpp", model: "org/beta", loaded: false, status: "running" };
  const snapshot = {
    hostId: "mriczo", executionSlotBusy: false,
    runtimes: [strata, llama],
    profiles: [{ profileName: "alpha", runtimeName: "strata" }],
    strataDisabledModels: ["older"], llamaCppDisabledModels: []
  };
  const queue = { localRunningCount: 0, localQueuedCount: 0, dispatchPaused: false, acceptingJobs: true, jobs: [] };
  const effects = [];
  const io = {
    file, host: "mriczo", blocked: async () => true,
    restart: async () => {
      effects.push("restart");
      const text = await readFile(file, "utf8");
      for (const [key, snapshotKey] of [
        ["GPU_HOUSEKEEPER_STRATA_DISABLED_MODELS", "strataDisabledModels"],
        ["GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS", "llamaCppDisabledModels"]
      ]) {
        const value = text.split("\n").find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) ?? "";
        snapshot[snapshotKey] = value.split(",").map((id) => id.trim()).filter(Boolean);
      }
    },
    request: async (path, body) => {
      if (path === "/snapshot") return snapshot;
      if (path === "/health") return { status: "ok", ready: true };
      if (path === "/queue") return queue;
      if (path === "/v1/models") return { data: [{ id: "org/beta" }] };
      effects.push([path, body]);
      if (path === "/discharge") {
        const runtime = body?.profileName === "alpha" ? strata : llama;
        runtime.loaded = false;
        return { runtimeName: runtime.runtimeName, success: true, discharged: true };
      }
      if (path === "/v1/chat/completions") {
        llama.loaded = true;
        return { choices: [{ message: { content: "OK" } }] };
      }
      assert.fail(path);
    },
  };
  return { io, queue, snapshot, effects, run: (...args) => admin(args, io) };
}

test("disable discharges only the matching profile, persists the list and verifies live policy", async (t) => {
  const { run, io, effects } = await fixture(t);
  await run("model", "disable", "alpha");
  assert.deepEqual(effects, [["/discharge", { profileName: "alpha" }], "restart"]);
  assert.equal(await readFile(io.file, "utf8"), "OTHER=value\nGPU_HOUSEKEEPER_STRATA_DISABLED_MODELS=older,alpha\nGPU_HOUSEKEEPER_STRATA_KEEP_WARM=false\n");
  io.blocked = async () => false;
  await assert.rejects(run("model", "verify", "alpha"), /disabled/);
});

test("disable persists an exact llama.cpp exclusion, discharges it, and turns keep-warm off", async (t) => {
  const { run, io, effects, snapshot } = await fixture(t);
  const llama = snapshot.runtimes.find((runtime) => runtime.runtimeName === "llama.cpp");
  llama.loaded = true;
  await run("model", "disable", "org/beta");

  assert.deepEqual(effects, [["/discharge", { profileName: "org/beta" }], "restart"]);
  assert.equal(await readFile(io.file, "utf8"),
    "OTHER=value\nGPU_HOUSEKEEPER_STRATA_DISABLED_MODELS=older\nGPU_HOUSEKEEPER_STRATA_KEEP_WARM=true\n"
    + "GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS=org/beta\nGPU_HOUSEKEEPER_LLAMACPP_KEEP_WARM=false\n");
  assert.deepEqual(snapshot.llamaCppDisabledModels, ["org/beta"]);
  assert.equal(llama.loaded, false);
});

test("verify accepts an exact disabled and unloaded llama.cpp model", async (t) => {
  const { run, io, snapshot } = await fixture(t);
  await writeFile(io.file, "GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS=org/beta\nGPU_HOUSEKEEPER_LLAMACPP_KEEP_WARM=false\n");
  snapshot.llamaCppDisabledModels = ["org/beta"];
  const llama = snapshot.runtimes.find((runtime) => runtime.runtimeName === "llama.cpp");
  llama.loaded = false;
  await run("model", "verify", "org/beta");
});

test("disable writes the exact ID when a stopped llama.cpp snapshot has no model field", async (t) => {
  const { run, io, effects, snapshot } = await fixture(t);
  const llama = snapshot.runtimes.find((runtime) => runtime.runtimeName === "llama.cpp");
  delete llama.model;
  llama.openaiModelId = "org/beta";
  llama.status = "stopped";
  llama.loaded = false;
  await run("model", "disable", "org/beta");

  assert.deepEqual(effects, ["restart"]);
  assert.match(await readFile(io.file, "utf8"), /^GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS=org\/beta$/m);
  assert.equal(snapshot.llamaCppDisabledModels[0], "org/beta");
});

test("load submits one bounded managed request and verifies residency", async (t) => {
  const { run, effects } = await fixture(t);
  await assert.rejects(run("model", "verify", "org/beta"), /loaded/);
  await run("model", "load", "org/beta");
  assert.equal(effects.length, 1);
  const [[path, body]] = effects;
  assert.equal(path, "/v1/chat/completions");
  assert.equal(body.model, "org/beta");
  assert.equal(body.max_tokens, 1);
});

test("a stopped llama.cpp without a snapshot ID must match its configured catalog", async (t) => {
  const { run, snapshot, effects, io } = await fixture(t);
  const llama = snapshot.runtimes[1];
  delete llama.model;
  llama.status = "stopped";
  await assert.rejects(run("model", "load", "nickname"));
  assert.deepEqual(effects, []);
  const request = io.request;
  io.request = async (path, body) => {
    if (body) Object.assign(llama, { model: body.model, status: "running" });
    return request(path, body);
  };
  await run("model", "load", "org/beta");
});

test("refused discharge or unready host must not rewrite config or restart", async (t) => {
  const { run, io, effects } = await fixture(t);
  const original = await readFile(io.file, "utf8");
  const request = io.request;
  io.request = async (path) => path === "/discharge" ? { success: false } : request(path);
  await assert.rejects(run("model", "disable", "alpha"), /discharge/);
  assert.equal(await readFile(io.file, "utf8"), original);
  io.request = async (path) => path === "/health" ? { ready: false } : request(path);
  await assert.rejects(run("deploy"), /ready/);
  assert.deepEqual(effects, []);
});

test("restart and deploy both delegate to the drain/rebuild script", async (t) => {
  const { run, effects } = await fixture(t);
  await run("restart");
  await run("deploy");
  assert.deepEqual(effects, ["restart", "restart"]);
});

test("unknown targets, unsupported operations, missing profiles and active or uncertain work fail closed", async (t) => {
  const { run, snapshot, queue, effects, io } = await fixture(t);
  for (const args of [["model", "load", "alpha"], ["model", "disable", "other"], ["restart", "swac"]]) await assert.rejects(run(...args));
  snapshot.profiles = [];
  await assert.rejects(run("model", "disable", "alpha"));
  queue.localRunningCount = 1;
  await assert.rejects(run("model", "load", "org/beta"));
  delete queue.localRunningCount;
  await assert.rejects(run("restart"));
  queue.localRunningCount = 0;
  snapshot.hostId = "swac";
  await assert.rejects(run("deploy"));
  io.host = snapshot.hostId = "unexpected";
  await assert.rejects(run("restart"));
  assert.deepEqual(effects, []);
});
