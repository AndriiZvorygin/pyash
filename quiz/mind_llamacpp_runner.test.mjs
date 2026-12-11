import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "command/mind_openai_runner.mjs");

async function startServer(respond) {
  const calls = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      calls.push({ method: request.method, path: request.url, body: Buffer.concat(chunks).toString("utf8") });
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

function runnerEnv(extra = {}) {
  const env = { ...process.env, PYA_COMMAND_RESPONSE: "", ...extra };
  for (const key of ["OPENAI_API_KEY", "AI_API_KEY", "LLAMACPP_API_KEY"]) delete env[key];
  return env;
}

test("managed llama.cpp chat submits through Housekeeper with an explicit VRAM request", async () => {
  const api = await startServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    if (_request.url === "/submit") {
      response.end(JSON.stringify({ remoteJobId: "job-llamacpp-test" }));
      return;
    }
    response.end(JSON.stringify({
      status: "success",
      result: { choices: [{ message: { content: "queued llama.cpp" } }] }
    }));
  });
  try {
    const result = await runRunner(["--llama-cpp", "--managed"], {
      host: "http://unused-llama-server:8082",
      model: "qwen3.8:9b",
      messages: [{ role: "user", content: "Say hello" }]
    }, runnerEnv({
      PYA_GPU_HOUSEKEEPER_URL: api.host,
      PYA_LLAMACPP_VRAM_REQUIRED_MB: "8000",
      PYA_GPU_MANAGER_POLL_MS: "1"
    }));

    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout.trim()).choices[0].message.content, "queued llama.cpp");
    assert.deepEqual(api.calls.map((call) => `${call.method} ${call.path.split("?")[0]}`), [
      "POST /submit",
      "GET /job/job-llamacpp-test/wait"
    ]);
    const submission = JSON.parse(api.calls[0].body);
    assert.equal(submission.runtimeName, "llama.cpp");
    assert.equal(submission.profileName, "qwen3.8:9b");
    assert.equal(submission.jobSpec.kind, "llama.cpp-chat");
    assert.equal(submission.jobSpec.resourceRequest.vramRequiredMb, 8000);
    assert.equal(submission.jobSpec.payload.stream, false);
  } finally {
    await api.close();
  }
});

test("llama.cpp inference refuses the direct unmanaged path", async () => {
  const result = await runRunner(["--llama-cpp"], {
    host: "http://127.0.0.1:8082",
    model: "local-model",
    messages: [{ role: "user", content: "Say hello" }]
  }, runnerEnv());
  assert.equal(result.code, 1);
  assert.match(result.stderr, /must go through GPU Housekeeper/u);
});
