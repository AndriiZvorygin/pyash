import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

async function credentials(directory) {
  try {
    return JSON.parse(await readFile(join(homedir(), directory, "auth.json"), "utf8"));
  } catch (error) {
    return error.code === "ENOENT" ? {} : null;
  }
}

export async function providerHealth(provider, auth, fetchImpl = globalThis.fetch) {
  if (!auth) return "credentials unreadable";
  const codex = provider === "OpenAI";
  const token = codex ? auth.tokens?.access_token : auth.apiKey;
  if (!token) return "not configured locally";
  const url = codex ? "https://chatgpt.com/backend-api/wham/usage"
    : "https://api.commandcode.ai/provider/v1/models";
  const headers = { Authorization: `Bearer ${token}` };
  if (codex) {
    if (auth.tokens.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
  } else {
    headers["CommandCode-Session-Id"] = randomUUID();
    headers["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
  }
  try {
    const response = await fetchImpl(url, { headers, redirect: "error", signal: AbortSignal.timeout(3000) });
    if (response.status === 401) return "authentication failed";
    if (response.status === 403) return "access denied";
    if (response.status === 429) return "rate limited";
    if (!response.ok) return `HTTP ${response.status}`;
    const data = await response.json().catch(() => null);
    if (codex ? !data?.rate_limit : !Array.isArray(data?.data)) return "unverified";
    if (codex && (data.rate_limit.allowed === false || data.rate_limit.limit_reached)) return "connected · limit reached";
    return "connected";
  } catch (error) {
    return error.name === "TimeoutError" ? "timeout" : "unreachable";
  }
}

export async function activeStreams(dir = join(homedir(), ".cache", "pyash-housekeeper")) {
  const files = await readdir(dir).catch(() => []);
  const sources = await Promise.all(files.map(async (file) => {
    const match = /^streams-([1-9]\d*)\.json$/u.exec(file);
    if (!match) return null;
    try {
      process.kill(Number(match[1]), 0); // Existence check only, no signal sent.
      const jobs = JSON.parse(await readFile(join(dir, file), "utf8"));
      return Array.isArray(jobs) ? jobs.filter((job) => job?.status === "running") : null;
    } catch {
      return null;
    }
  }));
  const live = sources.filter(Array.isArray);
  return live.length ? live.flat() : null;
}

export async function collectProviders() {
  const [CommandCode, OpenAI, streams] = await Promise.all([
    credentials(".commandcode").then((auth) => providerHealth("CommandCode", auth)),
    credentials(".codex").then((auth) => providerHealth("OpenAI", auth)),
    activeStreams(),
  ]);
  return { health: { CommandCode, OpenAI }, streams };
}

function label(value) {
  return String(value ?? "").replace(/[^\w.:/@+-]/gu, "_").slice(0, 120);
}

export function providerLines(hosts, { health, streams }) {
  const lines = ["\nExternal providers · local credentials · fleet + local DSH jobs"];
  if (!streams) lines.push("  DSH job tracking unavailable");
  if (hosts.some((host) => !host.queue)) lines.push("  Fleet queue data incomplete");
  for (const provider of ["CommandCode", "OpenAI"]) {
    const rows = [];
    if (provider === "CommandCode") {
      for (const host of hosts) {
        for (const job of host.queue?.jobs ?? []) {
          if (job.offload) rows.push(`${label(job.id)} · ${label(job.status)} · ${host.id}`);
        }
      }
    }
    for (const job of streams ?? []) {
      if ((job.provider === "commandcode") !== (provider === "CommandCode")) continue;
      const effort = job.effort ? ` · ${label(job.effort)}` : "";
      const age = Number.isFinite(job.started) ? ` · ${Math.max(0, Math.floor((Date.now() - job.started) / 1000))}s` : "";
      rows.push(`${label(job.id)} · running · DSH · ${label(job.model)}${effort}${age}`);
    }
    lines.push(`  ${provider} · ${health[provider]} · ${rows.length} visible job${rows.length === 1 ? "" : "s"}`);
    for (const row of rows) lines.push(`    ${row}`);
  }
  return lines;
}
