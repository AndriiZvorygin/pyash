# Troubleshooting

- Wrong result: inspect memory and sandpits with the [trace command](common-operations.md). Compare the producer's shape and registered signature against the [execution contract](../specifications/02-core-execution.md). Reproduce in a [focused quiz](repository-map.md) before changing code.
- Failing refinery: isolate the component, fix it, then rerun the entire refinery end to end.
- Stalled inference: run [`./housekeeper status`](../../housekeeper) and use the [status skill](../../skills/housekeeper-status/SKILL.md). A queue alone is not a failure.
- Publishing conflict: follow [synchronization and retry rules](publishing.md).

## Security & Configuration Tips
- `program/motor/ollama.mjs` calls an Ollama HTTP server (configured via `OLLAMA_HOST`, default `http://localhost:11434`); ensure the server is reachable.
- Do not parse `.pya` configs/state with fragile `grep`/regex when correctness matters. Use parser-backed tools (`command/pya_to_json.mjs`, `command/read_pya_trace.mjs`) or shared interpreter helpers.
- If a backend, network, or local model call (`ollama`, OpenAI-style runner, MCP server, etc.) is failing in a way that might be caused by the execution environment rather than the code, pause early and ask the user whether full permissions/network access are available before spending too long debugging the wrong layer.
- Never commit secrets or personal data; prefer env vars or local, git-ignored config.
- Do not introduce ad hoc `.json` state/config files. Prefer Pyash sentence files (`.pya`) unless a task explicitly requires JSON output.

## GPU/LLM Concurrency Rule
- Route GPU/LLM inference through Pyash GPU Housekeeper whenever it is available; do not bypass it with direct Ollama/model calls.
- A non-empty Housekeeper queue is normal and is not a reason to stall, refuse, or wait before submitting independent work. Submit the bounded job and let Housekeeper perform admission, placement, concurrency control, and queueing across available hosts/devices.
- Check active work when diagnosing a stalled job, when a task explicitly requires isolated performance measurements, or when no managed queue is available. Do not manually unload models or create competing unmanaged inference processes to make room.
- Preserve declared dependencies between pipeline stages. Independent duties may run concurrently when Housekeeper admits them; same-device overlap remains governed by Housekeeper capacity/VRAM admission and the runtime's concurrency-safety declaration.

## Production Service Artifact Rule
- A production service must load compiled artifacts from disk; service startup must never compile source, shaders, or GPU pipelines, download model weights, or train models.
- Build/deployment steps must produce and persist the exact target artifacts before service activation. Missing, stale, or incompatible artifacts fail clearly; startup must not JIT, silently fall back to another execution backend, or switch to CPU.
- Production readiness has a hard 60-second ceiling. Do not add a longer startup wait or configurable override to conceal compilation during startup.
- Add a regression test for artifact generation/loading and the startup ceiling whenever changing a production service's executable artifact path.
