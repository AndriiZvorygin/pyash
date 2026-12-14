import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "command/mind_openai_runner.mjs");

async function startServer(respond) {
  const calls = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      calls.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body });
      respond(request, response);
    });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve()));
  const address = server.address();
  return {
    calls,
    host: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}

function runRunner(args, payload, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [runner, ...args], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

function localStrataEnv(host) {
  const env = { ...process.env, AI_HOST: host, PYA_COMMAND_RESPONSE: "" };
  for (const key of ["OPENAI_API_KEY", "AI_API_KEY", "STRATA_API_KEY"]) delete env[key];
  return env;
}

test("Strata backend sends tools and image data to local OpenAI-compatible chat endpoint", async () => {
  const api = await startServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      choices: [{ message: {
        role: "assistant",
        content: "I can inspect this image.",
        tool_calls: [{ id: "call-1", type: "function", function: { name: "inspect", arguments: "{}" } }]
      } }]
    }));
  });
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pyash-strata-image-"));
  const imagePath = path.join(tempDir, "fixture.png");
  await fs.writeFile(imagePath, Buffer.from([137, 80, 78, 71]));
  try {
    const result = await runRunner(["--strata"], {
      host: api.host,
      model: "strata",
      reasoningEffort: "low",
      messages: [{ role: "user", content: "What is in this picture?", imageFiles: [{ filename: imagePath, mimeType: "image/png" }] }],
      tools: [{ type: "function", function: { name: "inspect", parameters: { type: "object", properties: {} } } }]
    }, localStrataEnv(api.host));

    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout.trim());
    assert.equal(output.response, "I can inspect this image.");
    assert.equal(output.message.tool_calls[0].function.name, "inspect");
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].path, "/v1/chat/completions");
    assert.equal(api.calls[0].authorization, "Bearer pyash-local");
    const body = JSON.parse(api.calls[0].body);
    assert.equal(body.model, "strata");
    assert.equal(body.reasoning_effort, "low");
    assert.equal(body.tools[0].function.name, "inspect");
    assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
  } finally {
    await api.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("Strata backend preserves OpenAI-compatible streaming", async () => {
  const api = await startServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"delta":{"content":"local "}}]}\n\ndata: {"choices":[{"delta":{"content":"stream"}}]}\n\ndata: [DONE]\n\n');
  });
  try {
    const result = await runRunner(["--strata", "--stream"], {
      host: api.host,
      model: "strata",
      messages: [{ role: "user", content: "Say hello" }]
    }, localStrataEnv(api.host));
    assert.equal(result.code, 0, result.stderr);
    const records = result.stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
    assert.deepEqual(records.filter((record) => record.type === "chunk").map((record) => record.text), ["local ", "stream"]);
    assert.equal(records.at(-1).type, "terminal");
    assert.equal(records.at(-1).envelope.message.content, "local stream");
    assert.equal(api.calls[0].path, "/v1/chat/completions");
    assert.equal(JSON.parse(api.calls[0].body).stream, true);
  } finally {
    await api.close();
  }
});

test("managed Strata backend submits chat through the GPU Housekeeper", async () => {
  const calls = [];
  const api = await startServer((request, response) => {
    calls.push({ method: request.method, path: request.url });
    response.writeHead(200, { "content-type": "application/json" });
    if (request.url === "/submit") {
      response.end(JSON.stringify({ remoteJobId: "job-strata-test" }));
      return;
    }
    response.end(JSON.stringify({
      status: "success",
      result: { choices: [{ message: { content: "queued strata" } }] }
    }));
  });
  try {
    const result = await runRunner(["--strata", "--managed"], {
      host: "http://unused-strata:8081",
      model: "qwen3.8:27b",
      messages: [{ role: "user", content: "Say hello" }]
    }, {
      ...localStrataEnv("http://unused-strata:8081"),
      PYA_GPU_HOUSEKEEPER_URL: api.host,
      PYA_GPU_MANAGER_POLL_MS: "1"
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout.trim()).choices[0].message.content, "queued strata");
    assert.deepEqual(calls.map((item) => `${item.method} ${item.path.split("?")[0]}`), ["POST /submit", "GET /job/job-strata-test/wait"]);
  } finally {
    await api.close();
  }
});

test("managed logical Qwen4 requests fit the 12 GiB host pool", async () => {
  const api = await startServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url === "/submit"
      ? { remoteJobId: "job-qwen4-pool-test" }
      : { status: "success", result: { choices: [{ message: { content: "queued qwen4" } }] } }));
  });
  try {
    const result = await runRunner(["--strata", "--managed"], {
      host: "http://unused-strata:8081",
      model: "qwen4",
      messages: [{ role: "user", content: "Say hello" }]
    }, {
      ...localStrataEnv("http://unused-strata:8081"),
      PYA_GPU_HOUSEKEEPER_URL: api.host,
      PYA_GPU_MANAGER_POLL_MS: "1",
      PYA_STRATA_VRAM_REQUIRED_MB: "20000"
    });

    assert.equal(result.code, 0, result.stderr);
    const submit = api.calls.find((call) => call.path === "/submit");
    assert.ok(submit);
    const submitted = JSON.parse(submit.body);
    assert.equal(submitted.profileName, "qwen4");
    assert.equal(submitted.jobSpec.resourceRequest.vramRequiredMb, 10000);
    assert.equal(JSON.parse(result.stdout.trim()).choices[0].message.content, "queued qwen4");
  } finally {
    await api.close();
  }
});
