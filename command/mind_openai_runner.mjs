import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import {
  resolveHost,
  resolveApiKey,
  buildChatCompletionsRequest,
  requestJson,
  requestStream
} from "../program/motor/openai_mind.mjs";
import { submitManagedGpuJob } from "../program/runtime/gpu/managed-ollama.mjs";
import {
  resolveZaiApiKey,
  resolveZaiCodingApiKey,
  resolveZaiCodingHost
} from "../program/runtime/zai_coding_plan.mjs";
import { resolveMiniMaxApiKey } from "../program/runtime/minimax.mjs";

function parseArgs(argv) {
  const args = argv.slice(2);
  const stream = args.includes("--stream");
  const strata = args.includes("--strata");
  const llamaCpp = args.includes("--llama-cpp");
  const llm = args.includes("--llm");
  const zaiCoding = args.includes("--zai-coding");
  const minimax = args.includes("--minimax");
  const managed = args.includes("--managed");
  const payloadIndex = args.indexOf("--payload");
  const payloadFileIndex = args.indexOf("--payload-file");
  const payload = payloadIndex !== -1 ? args[payloadIndex + 1] ?? "" : null;
  const payloadFile = payloadFileIndex !== -1 ? args[payloadFileIndex + 1] ?? "" : null;
  return { stream, strata, llamaCpp, llm, managed, zaiCoding, minimax, payload, payloadFile };
}

function strataVramRequirementMb(payload = {}) {
  const requestedModel = String(payload.modelRoutingName || payload.model || "").trim().toLowerCase();
  if (requestedModel === "qwen4") {
    return Number(process.env.PYA_QWEN4_VRAM_REQUIRED_MB || 10000);
  }
  return Number(
    process.env.PYA_STRATA_VRAM_REQUIRED_MB
      || process.env.PYASH_STRATA_VRAM_REQUIRED_MIB
      || 20000
  );
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

async function parsePayload() {
  const { stream, strata, llamaCpp, llm, managed, zaiCoding, minimax, payload: payloadArg, payloadFile } = parseArgs(process.argv);
  let raw = "";
  if (payloadArg != null) raw = payloadArg;
  else if (payloadFile) raw = await fs.promises.readFile(payloadFile, "utf8");
  else raw = readStdin();
  if (!raw.trim()) throw new Error("mind_openai_runner: missing request payload");
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    throw new Error(`mind_openai_runner: invalid JSON payload (${err?.message ?? err})`);
  }
  payload.stream = stream || payload.stream === true;
  return { payload, strata, llamaCpp, llm, managed, zaiCoding, minimax };
}

function textPart(part) {
  if (!part || typeof part !== "object") return "";
  if (typeof part.text === "string") return part.text;
  if (typeof part.content === "string") return part.content;
  return "";
}

function messageContentText(message = {}) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(textPart).filter(Boolean).join("\n");
  }
  return "";
}

function buildCodexPrompt(payload = {}) {
  if (String(payload?.mode || "").toLowerCase() === "generate") {
    return String(payload?.prompt || "");
  }
  const lines = [];
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  for (const message of messages) {
    const role = String(message?.role || "user").toUpperCase();
    const text = messageContentText(message);
    if (!text) continue;
    lines.push(`${role}: ${text}`);
  }
  if (lines.length === 0 && payload?.prompt) {
    lines.push(`USER: ${String(payload.prompt)}`);
  }
  return lines.join("\n\n");
}

function parseJsonLines(text = "") {
  const out = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !(trimmed.startsWith("{") || trimmed.startsWith("["))) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // ignore non-JSONL diagnostics
    }
  }
  return out;
}

function clipText(value, limit = 4000) {
  let base = value;
  if (base && typeof base === "object") {
    try {
      base = JSON.stringify(base);
    } catch {
      base = String(base);
    }
  }
  const text = String(base ?? "").replace(/\r/g, "").trim();
  if (!text) return "";
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}...`;
}

function writeMindStreamRecord(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function writeMindStreamText(text) {
  if (text) writeMindStreamRecord({ type: "chunk", text: String(text) });
}

function writeMindStreamTerminal(envelope) {
  writeMindStreamRecord({ type: "terminal", ok: true, envelope: envelope ?? {} });
}

function normalizeCodexToolName(item = {}) {
  return String(item?.tool ?? item?.tool_name ?? item?.name ?? item?.type ?? "tool").trim() || "tool";
}

function normalizeToolCallPayload(item = {}) {
  const rawArgs = item?.arguments ?? item?.input ?? item?.params ?? {};
  const args = (rawArgs && typeof rawArgs === "object") ? rawArgs : { value: String(rawArgs ?? "") };
  return {
    id: String(item?.id ?? ""),
    type: "function",
    function: {
      name: normalizeCodexToolName(item),
      arguments: JSON.stringify(args)
    }
  };
}

function mapCodexEvents(events = []) {
  const observedToolEvents = [];
  const agentMessages = [];
  const seenCallIds = new Set();
  for (const event of events) {
    const type = String(event?.type ?? "").trim();
    const item = event?.item ?? {};
    const itemType = String(item?.type ?? "").trim();

    if (type === "item.completed" && itemType === "agent_message") {
      const text = clipText(item?.text ?? item?.content ?? "");
      if (text) agentMessages.push(text);
      continue;
    }

    if (itemType === "command_execution") {
      if (type === "item.started") {
        const callId = String(item?.id ?? "").trim();
        if (callId) seenCallIds.add(callId);
        observedToolEvents.push({
          stage: "call",
          toolName: "command",
          toolCall: {
            id: String(item?.id ?? ""),
            type: "function",
            function: {
              name: "command",
              arguments: JSON.stringify({ command: String(item?.command ?? "") })
            }
          },
          toolText: clipText(item?.command ?? "")
        });
      } else if (type === "item.completed") {
        const exitCode = Number(item?.exit_code);
        const output = clipText(item?.aggregated_output ?? item?.output ?? "");
        observedToolEvents.push({
          stage: "result",
          toolName: "command",
          commandOutcome: {
            exitCode: Number.isFinite(exitCode) ? exitCode : null,
            signal: item?.signal ?? null,
            timedOut: item?.timed_out === true
          },
          toolText: clipText(`exit=${Number.isFinite(exitCode) ? exitCode : "unknown"}${output ? ` output=${output}` : ""}`)
        });
      }
      continue;
    }

    const looksLikeToolItem = /tool|mcp|function/i.test(itemType)
      && itemType !== "agent_message"
      && itemType !== "reasoning";
    if (!looksLikeToolItem) continue;
    const toolName = normalizeCodexToolName(item);
    if (type === "item.started") {
      const callId = String(item?.id ?? "").trim();
      if (callId) seenCallIds.add(callId);
      observedToolEvents.push({
        stage: "call",
        toolName,
        toolCall: normalizeToolCallPayload(item),
        toolText: clipText(item?.text ?? "")
      });
    } else if (type === "item.completed") {
      const callId = String(item?.id ?? "").trim();
      const shouldEmitCall = !callId || !seenCallIds.has(callId);
      if (shouldEmitCall && (item?.arguments || item?.input || item?.params)) {
        observedToolEvents.push({
          stage: "call",
          toolName,
          toolCall: normalizeToolCallPayload(item),
          toolText: clipText(item?.text ?? "")
        });
      }
      observedToolEvents.push({
        stage: "result",
        toolName,
        toolText: clipText(item?.output ?? item?.result ?? item?.text ?? "")
      });
    }
  }
  const responseText = clipText(agentMessages.at(-1) ?? "");
  return { responseText, observedToolEvents };
}

function tomlString(value = "") {
  return JSON.stringify(String(value ?? ""));
}

function tomlArray(values = []) {
  const out = Array.isArray(values) ? values : [];
  return `[${out.map((value) => tomlString(value)).join(", ")}]`;
}

async function runCodexFallback(payload = {}, { stream = false, codexHome = "" } = {}) {
  const model = String(payload?.model || "gpt-5-codex").trim() || "gpt-5-codex";
  const prompt = buildCodexPrompt(payload);
  const runnerDir = path.dirname(fileURLToPath(import.meta.url));
  const installRoot = path.resolve(runnerDir, "..");
  const mcpServerPath = path.resolve(runnerDir, "pyash_mcp_server.mjs");
  const toolsMapName = String(payload?.toolMapName ?? payload?.toolMap ?? "agent tools").trim() || "agent tools";
  const mcpServerArgs = [
    mcpServerPath,
    "--root", process.cwd(),
    "--config-root", installRoot,
    "--tools-map", toolsMapName
  ];
  const args = [
    "exec",
    "--json",
    "--disable", "shell_tool",
    "--cd", process.cwd(),
    "-c", `mcp_servers.pyash.command=${tomlString("node")}`,
    "-c", `mcp_servers.pyash.args=${tomlArray(mcpServerArgs)}`,
    "-c", `mcp_servers.pyash.default_tools_approval_mode=${tomlString("approve")}`,
    "-c", "mcp_servers.pyash.required=true",
    "--model", model,
    "--color", "never",
    "--ephemeral",
    prompt
  ];
  const proc = spawn("codex", args, {
    env: codexHome ? { ...process.env, CODEX_HOME: codexHome } : process.env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const decoder = new StringDecoder("utf8");
  let stdoutBuffer = "";
  let stdout = "";
  let stderr = "";
  const events = [];
  const consumeLine = (rawLine) => {
    const line = String(rawLine ?? "").trim();
    if (!line) return;
    stdout += `${line}\n`;
    const parsed = parseJsonLines(line);
    for (const event of parsed) {
      events.push(event);
      if (!stream) continue;
      const mapped = mapCodexEvents([event]);
      for (const toolEvent of mapped.observedToolEvents) {
        writeMindStreamRecord({ type: "event", event: toolEvent });
      }
      if (String(event?.type) === "item.completed" && String(event?.item?.type) === "agent_message") {
        writeMindStreamText(mapped.responseText);
      }
    }
  };
  proc.stdout.on("data", (chunk) => {
    stdoutBuffer += decoder.write(chunk);
    const lines = stdoutBuffer.split(/\r?\n/u);
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) consumeLine(line);
  });
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exit = await new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", (code, signal) => resolve({ code, signal }));
  });
  stdoutBuffer += decoder.end();
  if (stdoutBuffer.trim()) consumeLine(stdoutBuffer);
  if (exit.code !== 0) {
    const diagnostic = stderr.trim();
    throw new Error(`codex exec failed: status=${exit.code ?? "unknown"} signal=${exit.signal ?? ""}${diagnostic ? ` stderr=${JSON.stringify(diagnostic)}` : ""}`);
  }
  const { responseText, observedToolEvents } = mapCodexEvents(events);
  if (stream) {
    if (!responseText && stdout) {
      const completed = events.filter((event) => event?.type === "item.completed" && event?.item?.type === "agent_message").at(-1);
      if (completed) writeMindStreamText(mapCodexEvents([completed]).responseText);
    }
    writeMindStreamTerminal({
      response: responseText,
      message: { role: "assistant", content: responseText }
    });
    return null;
  }
  return {
    response: responseText,
    message: {
      content: responseText,
      observed_tool_events: observedToolEvents
    }
  };
}

async function main() {
  const { payload, strata, llamaCpp, llm, managed, zaiCoding, minimax } = await parsePayload();

  if (process.env.PYA_COMMAND_RESPONSE) {
    process.stdout.write(`${process.env.PYA_COMMAND_RESPONSE}\n`);
    return;
  }
  if (llamaCpp && !managed) {
    throw new Error("llama.cpp inference must go through GPU Housekeeper; include --managed");
  }
  if (llm && !managed) {
    throw new Error("llm pool inference must go through GPU Housekeeper; include --managed");
  }

  const host = zaiCoding ? resolveZaiCodingHost(payload.host) : resolveHost(payload);
  let hostName = "";
  try {
    hostName = new URL(host).hostname.toLowerCase();
  } catch {
    // resolveHost validation reports malformed endpoints in the request path.
  }
  const explicitApiKey = String(payload.apiKey ?? "").trim();
  const minimaxApiKey = explicitApiKey || (minimax ? resolveMiniMaxApiKey() : "");
  if (minimax && !minimaxApiKey) {
    throw new Error('MiniMax API key missing: add `exists su name minimax api key ob text "..." be default ya` (or `minimax key`) to configure/secret.pya, or set MINIMAX_API_KEY');
  }
  const usesZaiApi = !strata && !zaiCoding && hostName === "api.z.ai";
  const zaiApiKey = usesZaiApi ? resolveZaiApiKey() : "";
  if (usesZaiApi && !explicitApiKey && !zaiApiKey) {
    throw new Error("Z.AI API key missing: add `exists su name zai api key ob text \"...\" be default ya` to configure/secret.pya");
  }
  const zaiCodingApiKey = zaiCoding ? resolveZaiCodingApiKey() : "";
  if (zaiCoding && !zaiCodingApiKey) {
    throw new Error("Z.AI Coding Plan key missing: add `exists su name zai coding api key ob text \"...\" be default ya` to configure/secret.pya");
  }
  const providerPayload = !explicitApiKey && usesZaiApi
    ? { ...payload, apiKey: zaiApiKey }
    : payload;
  const strataKey = [payload.apiKey, process.env.STRATA_API_KEY]
    .map((value) => String(value ?? "").trim())
    .find(Boolean);
  const apiKey = llamaCpp || llm
    ? (explicitApiKey || process.env.LLAMACPP_API_KEY || "pyash-local")
    : minimax
    ? minimaxApiKey
    : zaiCoding
      ? zaiCodingApiKey
      : strata
        ? (strataKey || "pyash-local")
        : resolveApiKey({ host, payload: providerPayload });
  if (!apiKey && !strata && !llamaCpp && !llm) {
    const fallback = await runCodexFallback(payload, { stream: payload.stream === true });
    if (fallback) process.stdout.write(`${JSON.stringify(fallback)}\n`);
    return;
  }
  const body = await buildChatCompletionsRequest(payload);
  if (zaiCoding && payload.stream === true && Array.isArray(body.tools) && body.tools.length > 0) {
    body.tool_stream = true;
  }

  if (strata && managed) {
    const managedBody = { ...body, stream: false };
    const result = await submitManagedGpuJob({
      runtimeName: "strata",
      profileName: payload.model,
      managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || process.env.GPU_HOUSEKEEPER_URL || "",
      providerUrl: host,
      sessionAffinityKey: payload.sessionAffinityKey,
      vramRequiredMb: strataVramRequirementMb(payload),
      timeoutMs: Number(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || 1800000),
      jobSpec: {
        kind: "strata-chat",
        payload: managedBody
      }
    });
    if (payload.stream === true) {
      const text = String(result?.choices?.[0]?.message?.content ?? result?.response ?? "");
      writeMindStreamText(text);
      writeMindStreamTerminal(result);
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    return;
  }

  if (llamaCpp && managed) {
    const requiredVramMb = Number(
      process.env.PYA_LLAMACPP_VRAM_REQUIRED_MB || process.env.PYA_GPU_VRAM_REQUIRED_MB || 0
    );
    if (!Number.isFinite(requiredVramMb) || requiredVramMb <= 0) {
      throw new Error("Set PYA_LLAMACPP_VRAM_REQUIRED_MB to the model's GPU memory requirement before using llama.cpp through Housekeeper");
    }
    const managedBody = { ...body, stream: false };
    const result = await submitManagedGpuJob({
      runtimeName: "llama.cpp",
      profileName: payload.model,
      managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || process.env.GPU_HOUSEKEEPER_URL || "",
      providerUrl: host,
      vramRequiredMb: Math.trunc(requiredVramMb),
      timeoutMs: Number(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || 1800000),
      jobSpec: {
        kind: "llama.cpp-chat",
        payload: managedBody
      }
    });
    if (payload.stream === true) {
      const text = String(result?.choices?.[0]?.message?.content ?? result?.response ?? "");
      writeMindStreamText(text);
      writeMindStreamTerminal(result);
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    return;
  }

  if (llm && managed) {
    // The llm pool rewrites the job to a destination runtime and exact
    // model server-side, so the VRAM floor is only a capacity-admission
    // hint: default to the smallest destination floor (Betelgeuse
    // Glimmer's idle-device guard) and let destination entries raise it.
    const requiredVramMb = Number(process.env.PYA_LLM_VRAM_REQUIRED_MB || 11600);
    if (!Number.isFinite(requiredVramMb) || requiredVramMb <= 0) {
      throw new Error("PYA_LLM_VRAM_REQUIRED_MB must be a positive number before using the llm pool through Housekeeper");
    }
    const managedBody = { ...body, stream: false, model: "llm" };
    const result = await submitManagedGpuJob({
      runtimeName: "llm",
      profileName: "llm",
      managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || process.env.GPU_HOUSEKEEPER_URL || "",
      providerUrl: host,
      vramRequiredMb: Math.trunc(requiredVramMb),
      timeoutMs: Number(process.env.PYA_GPU_MANAGER_TIMEOUT_MS || 1800000),
      jobSpec: {
        kind: "llm-chat",
        payload: managedBody
      }
    });
    if (payload.stream === true) {
      const text = String(result?.choices?.[0]?.message?.content ?? result?.response ?? "");
      writeMindStreamText(text);
      writeMindStreamTerminal(result);
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    return;
  }

  if (payload.stream === true) {
    const result = await requestStream({
      host,
      apiKey,
      body,
      providerLabel: minimax ? "MiniMax" : zaiCoding ? "Z.AI Coding Plan" : undefined,
      onChunk: (chunk) => {
        writeMindStreamText(chunk);
      }
    });
    writeMindStreamTerminal(result);
    return;
  }

  const result = await requestJson({
    host,
    apiKey,
    body,
    providerLabel: minimax ? "MiniMax" : zaiCoding ? "Z.AI Coding Plan" : undefined
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch((err) => {
  const message = err?.message ?? String(err);
  if (parseArgs(process.argv).stream) {
    writeMindStreamRecord({
      type: "terminal",
      ok: false,
      error: { name: err?.name ?? "Error", message }
    });
  }
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
