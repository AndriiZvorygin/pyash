# Pyash GPU Housekeeper for DSH

This Host plugin registers the `pyash-gpu-housekeeper` LLM provider. It sends DSH messages and tool declarations to the Pyash GPU Housekeeper `/submit` endpoint as `strata-chat` jobs, then reads incremental OpenAI-compatible chunks from `/job/<id>/wait` and converts them to DSH stream chunks.

## Defaults

- Housekeeper URL: `PYA_GPU_HOUSEKEEPER_URL`, otherwise `http://mriczo:18886`
- Runtime: Strata
- Model alias: `qwen4` (lets Housekeeper choose from the Qwen4 pool)
- VRAM admission request: 10,000 MB, keeping the 12 GiB SWAC RTX 3060 eligible; each host applies its own Strata minimum
- Context window: 262,144 tokens
- Default output cap: 8,192 tokens

The plugin registers this model as a selectable DSH provider. Choose it from the model selector for agents that should use Housekeeper; installation leaves the profile's existing default unchanged. Existing sessions keep their recorded model route.

## Important behavior

Strata requests set `payload.stream=true`. The plugin long-polls `/job/<id>/wait?timeoutMs=...&after=<count>`; `after` counts OpenAI chunk objects consumed, and each optional `status.chunks` array is forwarded as soon as the wait returns. Text, reasoning, and tool-call deltas appear before job completion. The chunk buffer may be absent on the terminal response, so the plugin keeps only the consumed partial block state and reconciles it against the canonical `status.result`: matching prefixes are not replayed, only a missing suffix is emitted, and the final canonical blocks, finish reason, and usage are retained. Usage is emitted once before the DSH finish chunk. If Housekeeper returns no chunks, the final response remains compatible and is emitted at completion. The installed DSH Stats view calculates output tok/s from output usage divided by generation time; live deltas give its first-token timing a real interval instead of a one-shot completion burst.

The route advertises text and image input: image blocks are read through DSH's durable attachment service (scaled to at most 1024x1024 / 2 MiB encoded, at most 8 images per request) and sent to Strata as OpenAI `image_url` data URLs. When a prompt contains more than 8 retained images, the 8 most recent are sent, earlier image slots are marked as omitted, and the model is instructed not to infer their contents and to request smaller batches if needed; the turn is not rejected for image count alone. Already-offloaded image blocks stay as text placeholders. File blocks are still rejected. If a Housekeeper job is cancelled after acceptance or the DSH consumer stops the stream early, the plugin best-effort cancels the remote job.

The route's reasoning effort is optional per request and defaults to `high` when omitted. That is a DSH adapter default, independent of the Strata Web Chat shared defaults.

All requests use DSH's provider attribution headers. The plugin does not call Strata directly and does not bypass Housekeeper's routing, queueing, or VRAM admission.

## Configuration

Edit the `gpu-housekeeper-llm` plugin config if the Housekeeper URL, model, VRAM request, context capacity, output limit, or request timeout differs. The provider model id must match a model name accepted by the Strata runtime on the Housekeeper fleet. The profile's default remains unchanged until you select this provider as the default in DSH model settings.

## Local setup and tests

When installing this workspace directory as a linked bundle, run `npm install --ignore-scripts --no-save --package-lock=false --no-audit --no-fund` once from this directory; DSH links local bundles but does not install their nested dependencies. The install command disables package scripts.

Run `node --test tests/*.test.mjs` from this package directory. These tests use fake DSH contexts and an in-memory fetch stub; they do not submit GPU work.
