import test from "node:test";
import assert from "node:assert/strict";
import { providerHealth, providerLines } from "../command/housekeeper_providers.mjs";
import { renderStatus } from "../command/housekeeper_status.mjs";

test("provider checks distinguish authorization, quota and connectivity without leaking bodies", async () => {
  const auth = { apiKey: "secret", tokens: { access_token: "secret" } };
  const probe = (provider, reply) => providerHealth(provider, auth, async (_, options) => {
    assert.equal(options.headers.Authorization, "Bearer secret");
    assert.equal(options.redirect, "error");
    return reply;
  });
  assert.equal(await probe("CommandCode", Response.json({ data: [{}] })), "connected");
  assert.equal(await probe("OpenAI", Response.json({ rate_limit: { allowed: false } })), "connected · limit reached");
  assert.equal(await probe("OpenAI", new Response("secret", { status: 401 })), "authentication failed");
  assert.equal(await probe("CommandCode", new Response("login")), "unverified");
  assert.equal(await providerHealth("CommandCode", {}), "not configured locally");
});

test("fleet and DSH jobs stay distinct and missing telemetry isn't reported as idle", () => {
  const hosts = [{ id: "mriczo", queue: { jobs: [{ id: "job-1", offload: true, status: "queued" }] } }];
  const health = { OpenAI: "connected", CommandCode: "connected" };
  const lines = providerLines(hosts, { health, streams: [{ provider: "openai-codex", model: "gpt-6-luna", effort: "xhigh", id: "abc", status: "running" }] }).join("\n");
  assert.match(lines, /CommandCode · connected[\s\S]*job-1.*queued.*mriczo/);
  assert.match(lines, /OpenAI · connected[\s\S]*abc.*running.*gpt-6-luna.*xhigh/);
  assert.match(providerLines([], { health, streams: null }).join("\n"), /DSH.*unavailable/);
});

test("external provider section follows every fleet host", () => {
  const host = { id: "mriczo", label: "mriczo", errors: {}, queue: { jobs: [] }, snapshot: null };
  const report = renderStatus({ hosts: [host], providers: { health: { CommandCode: "connected", OpenAI: "connected" }, streams: [] } });
  assert.ok(report.indexOf("mriczo (mriczo)") < report.indexOf("External providers"));
});
