import { randomUUID } from "node:crypto";

const TERMINAL_STATES = new Set(["success", "fail", "cancelled"]);

/** Housekeeper forwards the JSON body to Strata, which decodes `image_url` data URLs itself. */
const IMAGE_MAX_PER_REQUEST = 8;
const IMAGE_MAX_PIXELS = 1024 * 1024;
const IMAGE_MAX_ENCODED_BYTES = 2 * 1024 * 1024;

export class HousekeeperError extends Error {
  constructor(message, { status, code, retryAfterMs, body } = {}) {
    super(message);
    this.name = "HousekeeperError";
    this.status = status;
    this.code = code ?? "HOUSEKEEPER_ERROR";
    this.retryAfterMs = retryAfterMs;
    this.body = body;
  }
}

export function fileToDataUrl(bytes, mediaType) {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

function imageBlocksOf(messages) {
  const blocks = [];
  for (const message of messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) if (block?.type === "image") blocks.push(block);
  }
  return blocks;
}

function imageTarget(attachment) {
  const sourcePixels = Math.max(1, (attachment.width || 1) * (attachment.height || 1));
  const scale = Math.min(1, Math.sqrt(IMAGE_MAX_PIXELS / sourcePixels));
  return {
    width: Math.max(1, Math.floor((attachment.width || 1) * scale)),
    height: Math.max(1, Math.floor((attachment.height || 1) * scale)),
    // DSH request-image-v7 splits the byte budget: imageTargetBytes is the soft
    // encoded-byte target the quality ladder aims at, maxImageBytes the hard
    // ceiling. This route accepts one 2 MiB image per request, so both match.
    maxImageBytes: IMAGE_MAX_ENCODED_BYTES,
    imageTargetBytes: IMAGE_MAX_ENCODED_BYTES
  };
}

/** Keep the newest images that fit the route and mark earlier images as omitted. */
async function prepareRequestImages(messages, attachments, signal) {
  const blocks = imageBlocksOf(messages);
  const retained = blocks.filter((block) => block.offloaded !== true);
  const omittedCount = Math.max(0, retained.length - IMAGE_MAX_PER_REQUEST);
  const omittedBlocks = new Map(
    retained.slice(0, omittedCount).map((block, index) => [block, index + 1])
  );
  const selected = retained.slice(omittedCount);
  const versions = new Map();
  await Promise.all(selected.map(async (block) => {
    const attachment = block.attachment;
    if (!attachment || typeof attachment !== "object") {
      throw new HousekeeperError("Image attachment metadata is missing from the DSH request", { code: "INVALID_REQUEST" });
    }
    versions.set(attachment.attachmentId, await attachments.readImageRequest(attachment, imageTarget(attachment), signal));
  }));
  return { versions, omittedBlocks, omittedCount, totalImages: retained.length };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" || block?.type === "reasoning")
    .map((block) => String(block.text ?? ""))
    .filter(Boolean)
    .join("\n");
}

function openAiToolCall(block) {
  return {
    id: String(block.id),
    type: "function",
    function: { name: block.name, arguments: String(block.arguments ?? "{}") }
  };
}

function openAiMessage(message, images) {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: String(message.toolCallId),
      content: textOf(message.content)
    };
  }

  const role = message.role === "developer" ? "system" : message.role;
  const content = Array.isArray(message.content) ? message.content : [];
  const reasoning = content
    .filter((block) => block?.type === "reasoning")
    .map((block) => String(block.text ?? ""))
    .filter(Boolean)
    .join("\n");
  const toolCalls = content
    .filter((block) => block?.type === "tool-call")
    .map(openAiToolCall);
  const text = content
    .filter((block) => block?.type === "text")
    .map((block) => String(block.text ?? ""))
    .filter(Boolean)
    .join("\n");

  const unsupported = content.find((block) => block?.type === "file");
  if (unsupported) {
    throw new HousekeeperError(
      "DSH did not project file content to text before the Housekeeper adapter",
      { code: "UNSUPPORTED_CONTENT" }
    );
  }
  const imageBlocks = content.filter((block) => block?.type === "image");

  if (message.role === "developer" && !text && !reasoning) return null;
  if (!imageBlocks.length) {
    const result = { role, content: text || null };
    if (reasoning && role === "assistant") result.reasoning_content = reasoning;
    if (toolCalls.length && role === "assistant") result.tool_calls = toolCalls;
    return result;
  }

  if (!images) {
    throw new HousekeeperError(
      "DSH image content requires the durable attachment service before the Housekeeper adapter",
      { code: "UNSUPPORTED_CONTENT" }
    );
  }
  const parts = [];
  if (text) parts.push({ type: "text", text });
  for (const block of imageBlocks) {
    if (block.offloaded === true) {
      const attachment = block.attachment ?? {};
      parts.push({ type: "text", text: `[image omitted: ${attachment.mediaType ?? "image"} ${attachment.width ?? "?"}x${attachment.height ?? "?"}]` });
      continue;
    }
    const omittedImageNumber = images.omittedBlocks.get(block);
    if (omittedImageNumber) {
      parts.push({
        type: "text",
        text: `[image ${omittedImageNumber} of ${images.totalImages} omitted: only the ${IMAGE_MAX_PER_REQUEST} most recent images in this request were attached]`
      });
      continue;
    }
    const version = images.versions.get(block.attachment?.attachmentId);
    if (!version) {
      throw new HousekeeperError("Image attachment was not prepared for the Housekeeper submission", { code: "INVALID_REQUEST" });
    }
    parts.push({ type: "image_url", image_url: { url: fileToDataUrl(version.data, version.mediaType), detail: "auto" } });
  }
  const result = { role, content: parts };
  if (reasoning && role === "assistant") result.reasoning_content = reasoning;
  if (toolCalls.length && role === "assistant") result.tool_calls = toolCalls;
  return result;
}

// Generation-budget reserve. DSH compaction requires a positive message
// budget (contextWindow - maxTokens) and a positive pressure budget
// (message budget - its headroomTokens, default 65536). Reserving 98304
// (= 65536 headroom + 32768 buffer) keeps the default maxTokens safely under
// the compaction limit while staying far above any reasonable tool call.
export const GENERATION_RESERVE_TOKENS = 98304;

export async function buildOpenAiPayload(options, { defaultMaxTokens, contextWindow, attachments } = {}) {
  const messages = [];
  if (typeof options.system === "string" && options.system.length > 0
      && !options.messages?.some((message) => message.role === "system")) {
    messages.push({ role: "system", content: options.system });
  }
  const images = attachments
    ? await prepareRequestImages(options.messages, attachments, options.signal)
    : undefined;
  for (const message of options.messages ?? []) {
    const projected = openAiMessage(message, images);
    if (projected) messages.push(projected);
  }
  if (images?.omittedCount) {
    const instructionIndex = messages.findIndex((message) => message.role !== "system");
    const omittedWord = images.omittedCount === 1 ? "image is" : "images are";
    messages.splice(instructionIndex < 0 ? messages.length : instructionIndex, 0, {
      role: "system",
      content: `Image-input limit: the request contained ${images.totalImages} images, but this route can include at most ${IMAGE_MAX_PER_REQUEST}. Only the ${IMAGE_MAX_PER_REQUEST} most recent images were attached; ${images.omittedCount} earlier ${omittedWord} marked in the conversation. Do not infer or guess the contents of omitted images. If they are needed, tell the user they were not received and ask them to resend them in batches of at most ${IMAGE_MAX_PER_REQUEST}; otherwise answer using the images that were included.`
    });
  }

  const payload = {
    model: options.model,
    messages,
    stream: true
  };
  if (options.tools?.length) {
    payload.tools = options.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    }));
  }
  if (options.temperature !== undefined) payload.temperature = options.temperature;
  // Generation budget precedence: per-request > configured > context window
  // minus a reserve. The default leaves room for prompt messages and
  // compaction headroom so DSH compaction keeps a positive message/pressure
  // budget, while remaining far larger than any reasonable tool call. A
  // per-request or configured maxTokens can lower it.
  const reserveBudget = Number.isFinite(contextWindow) && contextWindow > GENERATION_RESERVE_TOKENS
    ? contextWindow - GENERATION_RESERVE_TOKENS
    : undefined;
  const effectiveMax = options.maxTokens ?? defaultMaxTokens ?? reserveBudget;
  if (effectiveMax !== undefined && effectiveMax > 0) {
    payload.max_tokens = effectiveMax;
  }
  if (options.stop?.length) payload.stop = options.stop;
  if (options.reasoningEffort !== undefined) {
    payload.reasoning_effort = String(options.reasoningEffort);
  }
  return payload;
}

function abortSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function retryAfter(response, body) {
  const bodySeconds = Number(body?.retryAfterSeconds);
  if (Number.isFinite(bodySeconds) && bodySeconds > 0) return Math.ceil(bodySeconds * 1000);
  const header = response.headers?.get?.("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
  const dateMs = Date.parse(header) - Date.now();
  return dateMs > 0 ? dateMs : undefined;
}

async function requestJson(url, {
  method = "GET",
  body,
  headers,
  signal,
  timeoutMs = 30000,
  fetchImpl = globalThis.fetch
} = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: abortSignal(signal, timeoutMs)
    });
  } catch (error) {
    const timedOut = error?.name === "TimeoutError";
    const aborted = signal?.aborted;
    throw new HousekeeperError(
      aborted ? "Model request was cancelled"
        : timedOut ? "GPU Housekeeper request timed out"
          : `GPU Housekeeper request failed: ${error?.message ?? error}`,
      { code: aborted ? "ABORTED" : timedOut ? "TIMEOUT" : "TRANSPORT", body: error }
    );
  }

  const raw = await response.text();
  let value;
  try {
    value = raw ? JSON.parse(raw) : {};
  } catch {
    value = { error: raw || response.statusText || "invalid JSON response" };
  }
  if (!response.ok) {
    throw new HousekeeperError(
      String(value.error ?? value.message ?? response.statusText ?? `HTTP ${response.status}`),
      {
        status: response.status,
        code: response.status === 429 ? "RATE_LIMIT"
          : response.status === 408 ? "TIMEOUT"
            : response.status === 401 || response.status === 403 ? "AUTH"
              : response.status >= 500 ? "SERVER" : "INVALID_REQUEST",
        retryAfterMs: retryAfter(response, value),
        body: value
      }
    );
  }
  return value;
}

function finiteCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : undefined;
}

function openAiUsage(usage) {
  if (!usage || typeof usage !== "object") return undefined;
  const promptTokens = finiteCount(usage.prompt_tokens ?? usage.input_tokens) ?? 0;
  const completionTokens = finiteCount(usage.completion_tokens ?? usage.output_tokens) ?? 0;
  const promptDetails = usage.prompt_tokens_details ?? usage.input_tokens_details ?? {};
  const cachedTokens = finiteCount(promptDetails.cached_tokens ?? usage.cache_read_input_tokens) ?? 0;
  const usageValue = {
    inputTokens: Math.max(0, promptTokens - cachedTokens),
    outputTokens: completionTokens
  };
  const totalTokens = finiteCount(usage.total_tokens);
  if (totalTokens !== undefined) usageValue.totalTokens = totalTokens;
  if (cachedTokens > 0) usageValue.cacheReadTokens = cachedTokens;
  const reasoningTokens = finiteCount(usage.completion_tokens_details?.reasoning_tokens);
  if (reasoningTokens !== undefined) usageValue.reasoningTokens = reasoningTokens;
  return { type: "usage", usage: usageValue };
}

function textFromDelta(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => typeof part?.text === "string" ? part.text : "").join("");
}

function createOpenAiStreamTranslator() {
  const blocks = new Map();
  let nextBlockIndex = 0;
  let streamedUsage;

  const ensureBlock = (key, blockType, toolIndex) => {
    let block = blocks.get(key);
    const chunks = [];
    if (!block) {
      const value = blockType === "tool-call"
        ? { type: blockType, id: `dsh-call-${toolIndex}`, name: "", arguments: "" }
        : { type: blockType, text: "" };
      block = { key, index: nextBlockIndex++, blockType, value, toolIndex };
      blocks.set(key, block);
      chunks.push({ type: "block-start", index: block.index, blockType });
    }
    return { block, chunks };
  };

  const push = (chunk) => {
    if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) {
      throw new HousekeeperError("Strata returned a malformed stream chunk", { code: "INVALID_RESPONSE", body: chunk });
    }
    if (chunk.usage && typeof chunk.usage === "object") streamedUsage = chunk.usage;
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const choice = choices.find((candidate) => candidate?.index === 0) ?? choices[0];
    const delta = choice?.delta;
    if (!delta || typeof delta !== "object") return [];

    const output = [];
    const appendText = (kind, text) => {
      if (!text) return;
      const { block, chunks } = ensureBlock(kind, kind, undefined);
      output.push(...chunks);
      block.value.text += text;
      output.push({
        type: kind === "text" ? "text-delta" : "reasoning-delta",
        index: block.index,
        text
      });
    };
    const content = textFromDelta(delta.content);
    appendText("text", content);
    appendText("reasoning", textFromDelta(delta.reasoning_content ?? delta.reasoning));
    if (!content && typeof delta.refusal === "string") appendText("text", delta.refusal);

    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((call, position) => {
        if (!call || typeof call !== "object") return;
        const toolIndex = finiteCount(call.index) ?? position;
        const key = `tool:${toolIndex}`;
        const { block, chunks } = ensureBlock(key, "tool-call", toolIndex);
        output.push(...chunks);
        const fn = call.function && typeof call.function === "object" ? call.function : {};
        const id = typeof call.id === "string" && call.id ? call.id : block.value.id;
        const name = typeof fn.name === "string" ? fn.name : "";
        const args = typeof fn.arguments === "string"
          ? fn.arguments
          : fn.arguments == null ? "" : JSON.stringify(fn.arguments);
        block.value.id = id;
        if (name) block.value.name = name;
        block.value.arguments += args;
        output.push({
          type: "tool-call-delta",
          index: block.index,
          id,
          ...(name ? { name } : {}),
          argumentsDelta: args
        });
      });
    }
    return output;
  };

  const reconcile = (response) => {
    const canonical = chunksFromResponse(response);
    const finalBlocks = canonical.filter((chunk) => chunk.type === "block-end").map((chunk) => chunk.block);
    const canonicalUsage = canonical.find((chunk) => chunk.type === "usage");
    const canonicalFinish = canonical.find((chunk) => chunk.type === "finish");
    const output = [];
    const matched = new Set();
    const streamedTools = [...blocks.values()]
      .filter((block) => block.blockType === "tool-call")
      .sort((left, right) => left.toolIndex - right.toolIndex);
    let finalToolOrdinal = 0;

    for (const finalBlock of finalBlocks) {
      let partial;
      if (finalBlock.type === "tool-call") {
        partial = [...blocks.values()].find((block) =>
          block.blockType === "tool-call" && !matched.has(block.key) && block.value.id === finalBlock.id
        );
        if (!partial) partial = streamedTools.find((block) => !matched.has(block.key));
        const toolIndex = partial?.toolIndex ?? finalToolOrdinal;
        const ensured = ensureBlock(partial?.key ?? `tool:${toolIndex}`, "tool-call", toolIndex);
        partial = ensured.block;
        output.push(...ensured.chunks);
        finalToolOrdinal += 1;
      } else {
        const ensured = ensureBlock(finalBlock.type, finalBlock.type, undefined);
        partial = ensured.block;
        output.push(...ensured.chunks);
      }

      if (matched.has(partial.key) || partial.blockType !== finalBlock.type) {
        throw new HousekeeperError("Strata stream chunks did not match the final response", { code: "INVALID_RESPONSE", body: response });
      }
      matched.add(partial.key);

      if (finalBlock.type === "text" || finalBlock.type === "reasoning") {
        const current = partial.value.text;
        if (!finalBlock.text.startsWith(current)) {
          throw new HousekeeperError("Strata stream text did not match the final response", { code: "INVALID_RESPONSE", body: response });
        }
        const suffix = finalBlock.text.slice(current.length);
        if (suffix) {
          output.push({
            type: finalBlock.type === "text" ? "text-delta" : "reasoning-delta",
            index: partial.index,
            text: suffix
          });
        }
        partial.value = finalBlock;
      } else {
        const current = partial.value.arguments;
        if (!finalBlock.arguments.startsWith(current)) {
          throw new HousekeeperError("Strata tool arguments did not match the final response", { code: "INVALID_RESPONSE", body: response });
        }
        const suffix = finalBlock.arguments.slice(current.length);
        const idChanged = partial.value.id !== finalBlock.id;
        const nameChanged = partial.value.name !== finalBlock.name;
        if (suffix || idChanged || nameChanged) {
          output.push({
            type: "tool-call-delta",
            index: partial.index,
            id: finalBlock.id,
            ...(finalBlock.name ? { name: finalBlock.name } : {}),
            argumentsDelta: suffix
          });
        }
        partial.value = finalBlock;
      }
      output.push({ type: "block-end", index: partial.index, block: finalBlock });
    }

    if ([...blocks.values()].some((block) => !matched.has(block.key))) {
      throw new HousekeeperError("Strata returned streamed content missing from its final response", { code: "INVALID_RESPONSE", body: response });
    }
    const usage = canonicalUsage ?? openAiUsage(streamedUsage);
    if (usage) output.push(usage);
    output.push(canonicalFinish ?? { type: "finish", reason: { kind: "stop" } });
    return output;
  };

  return { push, reconcile };
}

async function cancelAcceptedJob(base, remoteJobId, headers, fetchImpl) {
  try {
    await requestJson(`${base}/cancel`, {
      method: "POST",
      body: { remoteJobId },
      headers,
      timeoutMs: 3000,
      fetchImpl
    });
  } catch {
    // Preserve the original failure if best-effort remote cancellation fails.
  }
}

export async function* streamAndWait({
  baseUrl,
  model,
  payload,
  sessionId,
  vramRequiredMb,
  timeoutMs = 3600000,
  headers,
  signal,
  fetchImpl = globalThis.fetch,
  handleId = `dsh-gpu-${randomUUID()}`
}) {
  const base = String(baseUrl ?? "").trim().replace(/\/+$/u, "");
  if (!/^https?:\/\//u.test(base)) {
    throw new HousekeeperError("managerUrl must be an http(s) URL", { code: "INVALID_CONFIG" });
  }

  const submitted = await requestJson(`${base}/submit`, {
    method: "POST",
    body: {
      handleId,
      runtimeName: "strata",
      profileName: model,
      ...(sessionId ? { sessionAffinityKey: String(sessionId) } : {}),
      jobSpec: {
        kind: "strata-chat",
        payload: { ...payload, stream: true },
        resourceRequest: { vramRequiredMb }
      }
    },
    headers,
    signal,
    timeoutMs: Math.min(timeoutMs, 30000),
    fetchImpl
  });
  if (submitted.accepted !== true || !submitted.remoteJobId) {
    throw new HousekeeperError(
      String(submitted.error ?? "GPU Housekeeper did not accept the model job"),
      { code: submitted.code ?? "SERVER", body: submitted }
    );
  }

  const remoteJobId = String(submitted.remoteJobId);
  const deadline = Date.now() + timeoutMs;
  const translator = createOpenAiStreamTranslator();
  let consumed = 0;
  let terminal = false;
  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new HousekeeperError("Model request was cancelled", { code: "ABORTED" });
      const remainingMs = deadline - Date.now();
      const waitMs = Math.min(20000, Math.max(0, remainingMs - 1000));
      const status = await requestJson(
        `${base}/job/${encodeURIComponent(remoteJobId)}/wait?timeoutMs=${waitMs}&after=${consumed}`,
        {
          headers,
          signal,
          timeoutMs: waitMs + 5000,
          fetchImpl
        }
      );
      const chunks = Array.isArray(status.chunks) ? status.chunks : [];
      for (const chunk of chunks) yield* translator.push(chunk);
      consumed += chunks.length;

      const state = String(status.status ?? "").toLowerCase();
      if (state === "success") {
        terminal = true;
        yield* translator.reconcile(status.result);
        return;
      }
      if (TERMINAL_STATES.has(state)) {
        terminal = true;
        throw new HousekeeperError(
          String(status.error?.message ?? status.error ?? status.message ?? `GPU Housekeeper job ${state}`),
          { code: "HOUSEKEEPER_JOB_FAILED", body: status }
        );
      }
    }
    throw new HousekeeperError("GPU Housekeeper job exceeded the configured request timeout", { code: "TIMEOUT" });
  } catch (error) {
    if (signal?.aborted) {
      throw new HousekeeperError("Model request was cancelled", { code: "ABORTED", body: error });
    }
    throw error;
  } finally {
    if (!terminal) await cancelAcceptedJob(base, remoteJobId, headers, fetchImpl);
  }
}

export function chunksFromResponse(response) {
  const choice = response?.choices?.[0];
  const message = choice?.message;
  if (!message || typeof message !== "object") {
    throw new HousekeeperError("Strata response did not contain a chat-completion message", { code: "INVALID_RESPONSE", body: response });
  }

  const chunks = [];
  let index = 0;
  const addBlock = (block) => {
    chunks.push({ type: "block-start", index, blockType: block.type });
    if (block.type === "text") chunks.push({ type: "text-delta", index, text: block.text });
    if (block.type === "reasoning") chunks.push({ type: "reasoning-delta", index, text: block.text });
    if (block.type === "tool-call") {
      chunks.push({
        type: "tool-call-delta",
        index,
        id: block.id,
        name: block.name,
        argumentsDelta: block.arguments
      });
    }
    chunks.push({ type: "block-end", index, block });
    index += 1;
  };

  const reasoning = String(message.reasoning_content ?? response.thinking ?? "");
  if (reasoning) addBlock({ type: "reasoning", text: reasoning });
  let text = "";
  if (typeof message.content === "string") text = message.content;
  else if (Array.isArray(message.content)) {
    text = message.content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
  }
  if (!text && typeof message.refusal === "string") text = message.refusal;
  if (text) addBlock({ type: "text", text });

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (let toolIndex = 0; toolIndex < toolCalls.length; toolIndex += 1) {
    const call = toolCalls[toolIndex];
    const fn = call?.function ?? {};
    addBlock({
      type: "tool-call",
      id: String(call?.id ?? `dsh-call-${toolIndex}`),
      name: String(fn.name ?? ""),
      arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {})
    });
  }
  if (index === 0) {
    throw new HousekeeperError("Strata returned an empty assistant response", { code: "EMPTY_RESPONSE", body: response });
  }

  const usageChunk = openAiUsage(response.usage);
  if (usageChunk) chunks.push(usageChunk);

  const finishReason = String(choice.finish_reason ?? "stop").toLowerCase();
  const reason = toolCalls.length || finishReason === "tool_calls" || finishReason === "function_call"
    ? { kind: "tool-calls" }
    : finishReason === "length"
      ? { kind: "max-tokens" }
      : { kind: "stop" };
  chunks.push({ type: "finish", reason });
  return chunks;
}
