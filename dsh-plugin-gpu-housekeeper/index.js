import Schema from "@deepseek-ai/schemastery";
import { attributionHeaders, LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import { buildOpenAiPayload, defaultGenerationTokens, HousekeeperError, streamAndWait } from "./housekeeper-client.js";

const PROVIDER = "pyash-gpu-housekeeper";
const DEFAULT_MODEL = "qwen4";
const DEFAULT_MANAGER_URL = process.env.PYA_GPU_HOUSEKEEPER_URL || "http://mriczo:18886";

export const inject = ["llm", "attachments"];

export const Config = Schema.object({
  managerUrl: Schema.string().default(DEFAULT_MANAGER_URL),
  model: Schema.string().default(DEFAULT_MODEL),
  // Additional routable model names served under this provider: explicit
  // host pins such as `qwen4-swac`, which the Housekeeper places on that host.
  models: Schema.array(Schema.string()).default([]),
  contextWindow: Schema.number().default(262144),
  // Optional override for the completion allowance reserved by DSH.
  maxTokens: Schema.number(),
  vramRequiredMb: Schema.number().default(10000),
  requestTimeoutMs: Schema.number().default(3600000)
});

// Names the Housekeeper accepts as a placement request. `qwen4` is the only
// cross-host pool name; `qwen4-<host>` pins one enrolled host, so the id is
// checked for shape here and enrolment is enforced by the Housekeeper itself.
const GLIMMER_MODEL = "glimmer";
const MODEL_ID = /^qwen4(-[a-z0-9][a-z0-9._-]*)?$|^glimmer$/;

export function routableModels(config) {
  const ids = [config.model, ...(config.models || [])];
  return [...new Set(ids)].filter((id) => MODEL_ID.test(id));
}

function describeModel(id) {
  if (id === GLIMMER_MODEL) {
    return {
      name: "glimmer",
      description: "Muse Glimmer 30B on mriczo via the Housekeeper glimmer runtime; queued like any other model."
    };
  }
  if (id === DEFAULT_MODEL) {
    return {
      name: "qwen4 (pool)",
      description: "Queued on whichever Qwen4 host is idle first, else the shortest queue."
    };
  }
  return {
    name: `${id} (pinned)`,
    description: `Placed on ${id.slice(DEFAULT_MODEL.length + 1)} only; the pool queue still applies to that host.`
  };
}

class GpuHousekeeperAdapter extends LlmAdapter {
  constructor(config, attachments) {
    super();
    this.config = config;
    this.attachments = attachments;
  }

  providerInfo(provider) {
    return { id: provider, name: "Pyash GPU Housekeeper" };
  }

  providerRetryPolicy(provider) {
    return resolveRetryPolicy({
      mode: "normal",
      maxRetries: 0,
      retryableCodes: ["SERVER", "TIMEOUT", "TRANSPORT"]
    }, `llm: provider "${provider}" retryPolicy`);
  }

  async listModels(provider) {
    if (provider !== PROVIDER) return [];
    return routableModels(this.config).map((id) => ({
      provider,
      id,
      ...describeModel(id),
      inputModalities: ["text", "image"]
    }));
  }

  async resolveModel(provider, model, signal) {
    if (signal?.aborted) throw new LlmError("Model lookup was cancelled", "ABORTED");
    if (provider !== PROVIDER || !routableModels(this.config).includes(model)) {
      throw new LlmError(`Unsupported Housekeeper model route: ${provider}/${model}`, "UNKNOWN_MODEL");
    }
    const efforts = model === GLIMMER_MODEL
      ? [
          { id: "low", name: "Low" },
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
          { id: "xhigh", name: "Extra high" }
        ]
      : [
          { id: "off", name: "Off" },
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
          { id: "xhigh", name: "Extra high" }
        ];
    return {
      provider,
      id: model,
      name: describeModel(model).name,
      description: "Text, image, and tool-call requests run as durable Strata jobs through Pyash GPU Housekeeper.",
      inputModalities: ["text", "image"],
      context: { contextWindow: this.config.contextWindow },
      defaultMaxTokens: this.config.maxTokens ?? defaultGenerationTokens(this.config.contextWindow),
      reasoning: { efforts, defaultEffort: "xhigh" }
    };
  }

  async *stream(options) {
    if (options.provider !== PROVIDER || !routableModels(this.config).includes(options.model)) {
      throw new LlmError(`Unsupported Housekeeper model route: ${options.provider}/${options.model}`, "UNKNOWN_MODEL");
    }
    const headers = {
      "content-type": "application/json",
      ...attributionHeaders()
    };
    try {
      const payload = await buildOpenAiPayload(options, {
        defaultMaxTokens: this.config.maxTokens,
        contextWindow: this.config.contextWindow,
        attachments: this.attachments
      });
      yield* streamAndWait({
        baseUrl: this.config.managerUrl,
        model: options.model,
        payload,
        sessionId: options.sessionId,
        vramRequiredMb: this.config.vramRequiredMb,
        timeoutMs: this.config.requestTimeoutMs,
        headers,
        signal: options.signal
      });
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (error instanceof HousekeeperError) {
        const code = error.code === "ABORTED" ? "ABORTED"
          : error.code === "TIMEOUT" ? "TIMEOUT"
            : error.code === "TRANSPORT" ? "TRANSPORT"
              : error.code === "SERVER" ? "SERVER"
                : error.code === "EMPTY_RESPONSE" ? "EMPTY_RESPONSE"
                  : error.code === "UNSUPPORTED_CONTENT" ? "UNSUPPORTED_CONTENT"
                    : error.code === "INVALID_CONFIG" ? "INVALID_CONFIG"
                      : error.code === "INVALID_RESPONSE" ? "INVALID_RESPONSE"
                        : error.code === "INVALID_REQUEST" ? "INVALID_REQUEST"
                          : error.code === "RATE_LIMIT" ? "RATE_LIMIT"
                            : error.code === "AUTH" ? "AUTH"
                              : "UNKNOWN";
        throw new LlmError(error.message, code, {
          ...(error.status ? { status: error.status } : {}),
          ...(error.retryAfterMs ? { providerRetryAfterMs: error.retryAfterMs } : {}),
          cause: error
        });
      }
      if (options.signal?.aborted) throw new LlmError("Model request was cancelled", "ABORTED", { cause: error });
      throw new LlmError(`GPU Housekeeper model request failed: ${error?.message ?? error}`, "TRANSPORT", { cause: error });
    }
  }
}

export function apply(ctx, config) {
  const adapter = new GpuHousekeeperAdapter(config, ctx.get("attachments"));
  ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], adapter));
}
