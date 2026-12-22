import { execFile } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { main as status } from "./housekeeper_status.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../container/gpu-housekeeper/", import.meta.url));
const disabled = "GPU_HOUSEKEEPER_STRATA_DISABLED_MODELS";
const warm = "GPU_HOUSEKEEPER_STRATA_KEEP_WARM";
const llamaDisabled = "GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS";
const llamaWarm = "GPU_HOUSEKEEPER_LLAMACPP_KEEP_WARM";
const usage = "usage: ./housekeeper status | restart | deploy | model disable|load|verify MODEL";

const local = {
  host: hostname().toLowerCase(),
  file: `${root}service/.env`,
  async request(path, body) {
    const headers = { "Content-Type": "application/json" };
    const key = process.env.GPU_HOUSEKEEPER_OPENAI_API_KEY;
    if (key && path.startsWith("/v1/")) headers.Authorization = `Bearer ${key}`;
    const response = await fetch(`http://127.0.0.1:18886${path}`, {
      method: body ? "POST" : "GET", body: JSON.stringify(body), headers,
      redirect: "error", signal: AbortSignal.timeout(body ? 60_000 : 5000),
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  },
  async restart() {
    // soft-restart drains before calling begin.sh (compose up --build).
    const { stdout } = await exec(`${root}command/soft-restart.sh`, [], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONTEXT: "default",
        GPU_HOUSEKEEPER_DRAIN_TIMEOUT_SEC: "60" },
    });
    console.log(stdout.trim());
  },
  async blocked(model, runtimeName = "strata") {
    const [disabledKey, warmKey] = runtimeName === "llama.cpp"
      ? [llamaDisabled, llamaWarm]
      : [disabled, warm];
    const { stdout } = await exec("docker", ["--context", "default", "exec", "gpu-housekeeper",
      "printenv", disabledKey, warmKey], { timeout: 5000 });
    const [ids, keepWarm] = stdout.split("\n");
    return ids.split(",").map((id) => id.trim()).includes(model) && keepWarm === "false";
  },
};

function runtimeForModel(state, runtimeName, model) {
  return state.runtimes.find((row) => row.runtimeName === runtimeName
    && (row.model === model || row.openaiModelId === model));
}

// The server advertises disabled IDs lowercased; compare case-insensitively.
function hasDisabledId(list, model) {
  return (list || []).some((id) => String(id).toLowerCase() === model.toLowerCase());
}

function blockConfig(text, model, runtimeName) {
  const lines = text.trimEnd().split("\n");
  const [disabledKey, warmKey] = runtimeName === "llama.cpp"
    ? [llamaDisabled, llamaWarm]
    : [disabled, warm];
  for (const key of [disabledKey, warmKey]) {
    const hits = lines.filter((line) => new RegExp(`^\\s*(?:export\\s+)?${key}\\b`).test(line));
    if (hits.length > 1 || (hits.length && !hits[0].startsWith(`${key}=`))) throw new Error(`ambiguous ${key}`);
    const value = hits[0]?.slice(key.length + 1) ?? "";
    if (!/^[\w./:, -]*$/.test(value)) throw new Error(`unsupported ${key} syntax`);
    const ids = value.split(",").map((id) => id.trim()).filter(Boolean);
    const index = hits.length ? lines.indexOf(hits[0]) : lines.length;
    lines[index] = `${key}=${key === warmKey ? "false" : [...new Set([...ids, model])].join(",")}`;
  }
  return `${lines.join("\n")}\n`;
}

async function inspect(io, mutate) {
  if (!["mriczo", "swac"].includes(io.host)) throw new Error("unsupported local host");
  const [health, state] = await Promise.all([io.request("/health"), io.request("/snapshot")]);
  if (health.status !== "ok" || health.ready !== true) throw new Error("local Housekeeper is not ready");
  if (state.hostId !== io.host) throw new Error("local Housekeeper host mismatch");
  if (mutate) {
    const queue = await io.request("/queue");
    if (state.executionSlotBusy !== false || queue.localRunningCount !== 0 || queue.localQueuedCount !== 0
      || queue.dispatchPaused !== false || queue.acceptingJobs !== true || !Array.isArray(queue.jobs)
      || queue.jobs.some((job) => job.forwarded !== true || !job.executionHostId || job.executionHostId === io.host)) {
      throw new Error("local queue active, paused or unknown");
    }
  }
  return state;
}

async function disable(io, state, runtime, model) {
  if (!model) throw new Error("disable requires an exact model ID");
  const runtimeName = runtime.runtimeName;
  if (runtimeName === "strata") {
    if (runtime.status !== "running" || typeof runtime.loaded !== "boolean") throw new Error("unknown Strata state");
  } else if (runtimeName === "llama.cpp") {
    if (!["running", "stopped"].includes(runtime.status) || typeof runtime.loaded !== "boolean") {
      throw new Error("unknown llama.cpp state");
    }
  } else {
    throw new Error(`unsupported runtime for disable: ${runtimeName}`);
  }
  const original = await readFile(io.file, "utf8");
  const updated = blockConfig(original, model, runtimeName);
  // The in-memory profile may disappear on redeploy. Never send a blanket discharge.
  if (runtime.loaded) {
    const profiles = state.profiles.filter((row) => row.profileName === model);
    // Strata unloads are model-specific, so require a unique profile. A
    // llama.cpp runtime serves one model, so discharging by model ID is
    // unambiguous; discharge() still fails closed if no profile is resident.
    if (runtimeName === "strata" && (profiles.length !== 1 || profiles[0].runtimeName !== runtimeName)) {
      throw new Error(`no unique ${runtimeName} profile`);
    }
    const result = await io.request("/discharge", { profileName: model });
    if (result.success !== true || result.discharged !== true || result.runtimeName !== runtimeName) {
      throw new Error(`Housekeeper did not confirm ${runtimeName} discharge`);
    }
    const after = await inspect(io, true);
    if (!after.runtimes.some((row) => row.runtimeName === runtimeName && row.loaded === false
      && (!row.model || row.model === model) && (!row.openaiModelId || row.openaiModelId === model))) {
      throw new Error(`${runtimeName} discharge not visible in snapshot`);
    }
  }
  if (original !== updated) {
    if (await readFile(io.file, "utf8") !== original) throw new Error("host settings changed during disable");
    const temp = `${io.file}.${process.pid}.tmp`;
    await writeFile(temp, updated, { flag: "wx", mode: 0o600 });
    await rename(temp, io.file);
  }
  await io.restart();
}

export async function admin(args, io = local) {
  const [command, action, model] = args;
  if (args.length === 1 && command === "status") return status();
  if (args.length === 1 && ["restart", "deploy"].includes(command)) {
    await inspect(io, true);
    await io.restart();
    await inspect(io, false);
    console.log(`${io.host}: ${command} complete`);
    return 0;
  }
  if (command !== "model" || args.length !== 3 || !["disable", "load", "verify"].includes(action)
    || !/^[\w][\w./:-]*$/.test(model)) throw new Error(usage);
  const state = await inspect(io, action !== "verify");
  const strata = runtimeForModel(state, "strata", model);
  let llama = runtimeForModel(state, "llama.cpp", model);
  if (!llama && state.runtimes.some((row) => row.runtimeName === "llama.cpp" && !row.model && !row.openaiModelId)) {
    if ((await io.request("/v1/models")).data.some((row) => row.id === model)) {
      llama = state.runtimes.find((row) => row.runtimeName === "llama.cpp");
    }
  }
  if (action === "disable") {
    const runtime = strata || llama;
    if (!runtime) throw new Error("expected exact local model ID");
    await disable(io, state, runtime, model);
  } else if (action === "load") {
    if (strata || !llama || (llama.model && llama.model !== model)
      || !(await io.request("/v1/models")).data.some((row) => row.id === model)) {
      throw new Error("expected exact configured llama.cpp model ID");
    }
    const result = await io.request("/v1/chat/completions", {
      model, messages: [{ role: "user", content: "Reply OK" }], max_tokens: 1, stream: false,
    });
    if (!result.choices?.[0]?.message) throw new Error("managed load did not complete");
  }
  const live = action === "verify" ? state : await inspect(io, false);
  if (action === "load") {
    const runtime = runtimeForModel(live, "llama.cpp", model);
    if (runtime?.status !== "running" || runtime.loaded !== true) throw new Error("llama.cpp not loaded");
    console.log(`${io.host}: llama.cpp ${model} loaded`);
    return 0;
  }
  const liveStrata = runtimeForModel(live, "strata", model);
  if (liveStrata) {
    if (liveStrata.status !== "running" || liveStrata.loaded !== false
      || !hasDisabledId(live.strataDisabledModels, model) || !await io.blocked(model, "strata")) {
      throw new Error("Strata not verified disabled and unloaded");
    }
    console.log(`${io.host}: strata ${model} disabled and unloaded`);
    return 0;
  }
  const liveLlama = runtimeForModel(live, "llama.cpp", model);
  if (liveLlama) {
    if (!["running", "stopped"].includes(liveLlama.status) || liveLlama.loaded !== false
      || !hasDisabledId(live.llamaCppDisabledModels, model) || !await io.blocked(model, "llama.cpp")) {
      throw new Error("llama.cpp not verified disabled and unloaded");
    }
    console.log(`${io.host}: llama.cpp ${model} disabled and unloaded`);
    return 0;
  }
  throw new Error("unknown or unavailable local model");
}
