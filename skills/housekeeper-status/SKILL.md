---
name: housekeeper-status
description: "Check GPU Housekeeper fleet health, queues, device slots and loaded models without changing state."
---

# Inspect fleet status

The external provider section checks local Codex usage and CommandCode models with authenticated GETs, not inference. It does not validate a remote worker's credentials. Jobs combine fleet CommandCode queue entries with local DSH `llm/stream` activity, not account-wide traffic. If tracking is unavailable, check whether the updated Housekeeper adapter has loaded in the local DSH process under the same user. Only stream IDs, provider, model, effort, status and start times are shared in private per-process snapshots under `~/.cache/pyash-housekeeper/`.

CommandCode active and recent offloads appear on the configured entry host. Recent rows are in memory and reset on restart. For effort errors, compare `COMMANDCODE_MAX_EFFORT` with `body.data[].reasoningEfforts` in the CommandCode CLI model catalog under `~/.commandcode/cache/model-catalog/v1/`; the provider's `/models` list lacks this field. A null list means omit the effort parameter. DSH subscription calls bypass the Housekeeper queue.

For Glimmer cache checks distinguish native RAM/disk prompt reuse from explicit slot saves. A missing RAM flag does not mean zero (mriczo's build defaults to 8192 MiB). The disk limit is configuration, not proof of a disk hit. SWAC's Betelgeuse direct checkpoint mode returned 501 on `/slots/0?action=save` even with a writable volume, and Betelgeuse Glimmer reprocesses the full prompt on return in both `agent` and `base` modes. SWAC's llamampere Qwen4 build has a native RAM + disk prompt-cache tier and swaps at ~0.6 s on a 16K return. Use the managed cache swap benchmark on the target host; compare queue-adjusted first token times for A/A/B/A against runtime prompt evaluation counts. Matching output hashes alone do not prove reuse.

For unexpected placement, query `/job/<remoteJobId>` on the entry host and display only `handleId`, `route.selectionPolicy`, `route.reason` and timings. Compare both jobs: a `dsh-gpu-` session can carry cache affinity that an `openai-` probe lacks. Response latency alone does not identify the execution host.

From the repository root:

```sh
./housekeeper status
```

1. Read mriczo, SWAC and Mac Studio separately. Report the timestamp, target health, queued/running counts, busy slots, free VRAM and runtime/model. Counts exclude forwarded jobs. Check readiness and active dispatch even on exit 0.
2. Exit 1 can mean partial results. Name the failed host and endpoint. Missing data is unknown, not idle. Check trusted network access and DNS before retrying; do not restart on a timeout alone.
   If health is ready but queue and snapshot time out together, compare their response times with container uptime and restart count. Both read queue history; snapshot also reads call history. Check for overlapping history scans before assuming a restart. The metrics cache warms after backfill and reconciles every five minutes. Check direct `/queue` running and queued counts before maintenance: the fleet display excludes forwarded work.
3. For suspected stalls, compare two reports for progress and use [GPU diagnostics](../pyash-gpu-management/SKILL.md) for forwarding checks. A queue alone is normal: submit bounded independent work through Housekeeper. Never cancel, resubmit or unload to test progress.
4. For repeated identical tool-call warnings, check `execute_llama_cpp_job` for synthetic completions before inferring a token limit. A JSON parse error alone proves neither truncation nor the state of earlier writes. Distinguish an HTTP rejection before streaming from a partial stream; never replay emitted calls.
5. If the same JSON column recurs, check historical `messages[].tool_calls[].function.arguments` in durable requests with `read_durable_job`. Compare parse validity and lengths without printing payloads. A failure one past the same malformed argument's end across requests points to replay, not a generation cap. Verify the DSH adapter projects valid objects and preserves result IDs; do not edit stored sessions.
6. For unexpected vision routing, count actual `image_url` parts, not image placeholders. The adapter scopes attachments before reads to the latest user turn; “Use the previous screenshot” also selects the last image-bearing user message. Reattach older images explicitly. Measure reasoning, arguments and tool results separately; serialized bytes are not model tokens.
