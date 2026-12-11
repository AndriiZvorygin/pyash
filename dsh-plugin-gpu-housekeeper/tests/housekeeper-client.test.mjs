import assert from "node:assert/strict";
import test from "node:test";
import { buildOpenAiPayload, chunksFromResponse, submitAndWait } from "../housekeeper-client.js";

test("maps DSH messages and tools to Strata chat format", async () => {
  const payload = await buildOpenAiPayload({
    model: "qwen4",
    system: "A system prompt",
    messages: [
      { role: "user", content: [{ type: "text", text: "Hello" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", id: "call-1", name: "read", arguments: "{\"path\":\"a\"}" }]
      },
      { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "contents" }] }
    ],
    tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
    temperature: 0.2,
    stop: ["END"],
    reasoningEffort: "high"
  }, { defaultMaxTokens: 4096 });

  assert.deepEqual(payload.messages, [
    { role: "system", content: "A system prompt" },
    { role: "user", content: "Hello" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call-1",
        type: "function",
        function: { name: "read", arguments: "{\"path\":\"a\"}" }
      }]
    },
    { role: "tool", tool_call_id: "call-1", content: "contents" }
  ]);
  assert.equal(payload.max_tokens, 4096);
  assert.equal(payload.reasoning_effort, "high");
  assert.equal(payload.stream, false);
  assert.equal(payload.tools[0].function.name, "read");
});

test("reconstructs text, reasoning, tool calls, usage, and finish", () => {
  const chunks = chunksFromResponse({
    choices: [{
      finish_reason: "tool_calls",
      message: {
        reasoning_content: "Need a tool",
        content: "Reading now",
        tool_calls: [{ id: "call-2", function: { name: "read", arguments: "{}" } }]
      }
    }],
    usage: {
      prompt_tokens: 17,
      completion_tokens: 6,
      total_tokens: 23,
      prompt_tokens_details: { cached_tokens: 4 },
      completion_tokens_details: { reasoning_tokens: 2 }
    }
  });

  assert.deepEqual(chunks.filter((chunk) => chunk.type === "finish"), [
    { type: "finish", reason: { kind: "tool-calls" } }
  ]);
  assert.deepEqual(chunks.find((chunk) => chunk.type === "usage"), {
    type: "usage",
    usage: { inputTokens: 13, outputTokens: 6, totalTokens: 23, cacheReadTokens: 4, reasoningTokens: 2 }
  });
  assert.ok(chunks.some((chunk) => chunk.type === "tool-call-delta" && chunk.id === "call-2"));
  assert.ok(chunks.some((chunk) => chunk.type === "reasoning-delta" && chunk.text === "Need a tool"));
});

test("submits through Housekeeper and polls its durable job result", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/submit")) {
      const submitted = JSON.parse(init.body);
      assert.equal(submitted.runtimeName, "strata");
      assert.equal(submitted.profileName, "qwen4");
      assert.equal(submitted.sessionAffinityKey, "session-1");
      assert.deepEqual(submitted.jobSpec.resourceRequest, { vramRequiredMb: 20000 });
      return Response.json({ accepted: true, remoteJobId: "job 1" });
    }
    assert.match(String(url), /\/job\/job%201\/wait\?timeoutMs=/u);
    return Response.json({
      status: "success",
      result: { choices: [{ message: { content: "done" }, finish_reason: "stop" }] }
    });
  };

  const result = await submitAndWait({
    baseUrl: "http://housekeeper.test/",
    model: "qwen4",
    payload: { model: "qwen4", messages: [], stream: false },
    sessionId: "session-1",
    vramRequiredMb: 20000,
    timeoutMs: 60000,
    headers: { "user-agent": "dsh-test" },
    fetchImpl,
    handleId: "test-handle"
  });

  assert.equal(result.choices[0].message.content, "done");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers["user-agent"], "dsh-test");
});

test("projects DSH image blocks to OpenAI image_url data URLs with an offloaded placeholder", async () => {
  const attachments = {
    readImageRequest: async (ref, target, signal) => {
      assert.equal(ref.attachmentId, "sha256:9f0d");
      assert.ok(target.width <= 1024 * 1024 && target.maxBytes === 2 * 1024 * 1024);
      return { data: Buffer.from("fake-bytes"), mediaType: "image/jpeg", bytes: 10, width: 100, height: 100 };
    }
  };
  const payload = await buildOpenAiPayload({
    model: "qwen4",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this picture?" },
          { type: "image", attachment: { attachmentId: "sha256:9f0d", mediaType: "image/jpeg", bytes: 10, width: 3000, height: 3000 }, offloaded: false },
          { type: "image", attachment: { attachmentId: "sha256:old", mediaType: "image/png", bytes: 8, width: 400, height: 400 }, offloaded: true }
        ]
      }
    ]
  }, { defaultMaxTokens: 4096, attachments });

  assert.deepEqual(payload.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "What is in this picture?" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,ZmFrZS1ieXRlcw==", detail: "auto" } },
        { type: "text", text: "[image omitted: image/png 400x400]" }
      ]
    }
  ]);
});

test("cancels an accepted Housekeeper job when DSH aborts", async () => {
  const controller = new AbortController();
  const paths = [];
  const fetchImpl = async (url) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    if (path === "/submit") return Response.json({ accepted: true, remoteJobId: "job-cancel" });
    if (path.endsWith("/wait")) {
      controller.abort();
      throw new DOMException("The operation was aborted", "AbortError");
    }
    if (path === "/cancel") return Response.json({ accepted: true });
    throw new Error(`unexpected request: ${path}`);
  };

  await assert.rejects(submitAndWait({
    baseUrl: "http://housekeeper.test",
    model: "qwen4",
    payload: { model: "qwen4", messages: [], stream: false },
    vramRequiredMb: 20000,
    signal: controller.signal,
    fetchImpl,
    handleId: "cancel-test"
  }), (error) => error.code === "ABORTED");
  assert.deepEqual(paths, ["/submit", "/job/job-cancel/wait", "/cancel"]);
});
