import Schema from "@deepseek-ai/schemastery";
import { attributionHeaders, LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import { buildOpenAiPayload, chunksFromResponse, HousekeeperError, submitAndWait } from "./housekeeper-client.js";

const PROVIDER = "pyash-gpu-housekeeper";
const DEFAULT_MODEL = "qwen4";
const DEFAULT_MANAGER_URL = process.env.PYA_GPU_HOUSEKEEPER_URL || "http://mriczo:18886";

export const inject = ["llm", "attachments"];

export const Config = Schema.object({
  managerUrl: Schema.string().default(DEFAULT_MANAGER_URL),
  model: Schema.string().default(DEFAULT_MODEL),
  contextWindow: Schema.number().default(262144),
  maxTokens: Schema.number().default(8192),
  vramRequiredMb: Schema.number().default(10000),
  requestTimeoutMs: Schema.number().default(3600000)
});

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
    return [{
      provider,
      id: this.config.model,
      name: this.config.model,
      description: "Strata model executed by Pyash GPU Housekeeper",
      inputModalities: ["text", "image"]
    }];
  }

  async resolveModel(provider, model, signal) {
    if (signal?.aborted) throw new LlmError("Model lookup was cancelled", "ABORTED");
    if (provider !== PROVIDER || model !== this.config.model) {
      throw new LlmError(`Unsupported Housekeeper model route: ${provider}/${model}`, "UNKNOWN_MODEL");
    }
    return {
      provider,
      id: model,
      name: model,
      description: "Text, image, and tool-call requests run as durable Strata jobs through Pyash GPU Housekeeper.",
      inputModalities: ["text", "image"],
      context: { contextWindow: this.config.contextWindow },
      defaultMaxTokens: this.config.maxTokens,
      reasoning: {
        efforts: [
          { id: "off", name: "Off" },
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
          { id: "xhigh", name: "Extra high" }
        ],
        defaultEffort: "high"
      }
    };
  }

  async *stream(options) {
    if (options.provider !== PROVIDER || options.model !== this.config.model) {
      throw new LlmError(`Unsupported Housekeeper model route: ${options.provider}/${options.model}`, "UNKNOWN_MODEL");
    }
    const headers = {
      "content-type": "application/json",
      ...attributionHeaders()
    };
    try {
      const payload = await buildOpenAiPayload(options, {
        defaultMaxTokens: this.config.maxTokens,
        attachments: this.attachments
      });
      const response = await submitAndWait({
        baseUrl: this.config.managerUrl,
        model: options.model,
        payload,
        sessionId: options.sessionId,
        vramRequiredMb: this.config.vramRequiredMb,
        timeoutMs: this.config.requestTimeoutMs,
        headers,
        signal: options.signal
      });
      yield* chunksFromResponse(response);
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
