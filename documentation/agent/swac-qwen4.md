# Luna6: move SWAC’s RTX 3060 to JakeATX Qwen4 3.5 bpw

## Measured session swapping (2026-12-23)

The llamampere build already provides native prompt caching: an 11,443 MiB
RAM tier (default sized from host RAM) and a default disk tier at
`/root/.cache/llamampere/prompt-cache` (16 GiB limit). A managed 16K-token
A/A/B/A test through the Housekeeper measured queue-adjusted first token:
cold 8.95 s, warm 0.18 s, other conversation 8.12 s, return to A 0.63 s
(16,247 cached / 4 processed tokens). Qwen4 is the multi-session-capable
runtime on SWAC. By contrast, Betelgeuse Glimmer reprocessed the full prompt
on return in both `agent` mode (20.6 s) and `base` mode (24.4 s); keep
`agent` mode for its faster decode.

Hazard: the default disk tier writes into the container's overlay on
`/var/lib/docker` (99% full on SWAC). Before relying on disk-tier hits,
point `--cache-disk-path` at a home-SSD bind mount, or disable the tier.

Plan only. Change **SWAC alone** under separate operator approval. Keep the previous runtime recoverable until [Strata retirement](strata-retirement.md) is approved. Do not copy Mriczo’s Swift 24 GB defaults.

## 1. Establish the baseline

On SWAC, confirm `hostname -s`, `./housekeeper status`, actual 12 GiB device, CUDA 12 driver compatibility, available RAM and local NVMe space. Save the private configuration, image digest, runtime registry, exact incumbent ID, routing and warm policy. Record a bounded real Housekeeper chat’s output, time to first token, decode rate and peak memory; agree on acceptance limits before switching. Check which clients require vision or generic pool routing. Stop if ownership, capacity or rollback is uncertain.

## 2. Stage immutable artifacts before activation

Use the linked revisions, not floating heads. Verify byte counts and SHA-256 locally; the model’s embedded MTP head changed without changing file size. Allow 37,266,910,400 bytes for the first two files alone, plus runtime, staging and rollback space.

| Upstream artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| [Qwen4-35B-A3B-ATX-12GB-3.5bpw.gguf](https://huggingface.co/jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF/tree/8960b5f36aa6a343f532f024b5d5b75c76b3332e) | 15,506,420,096 | `df3c65092b1643ca9c9b2641a9a484153b7fa974ade9b9d2ea0486b86c1d20d2` |
| [qwen4_ple_q8_0.gguf](https://huggingface.co/jakeatx/Qwen4-35B-A3B-ATX-Companions-GGUF/tree/e6c8d609705259e6bf08d5279403207172a1158f) (required external table, default precision) | 21,760,490,304 | `02ee2551dd0e7f93f01be55c39e1dbec06799ab22430d68838fcdad0d439567c` |
| [mmproj-Qwen4-35B-A3B-BF16.gguf](https://huggingface.co/jakeatx/Qwen4-35B-A3B-ATX-Companions-GGUF/tree/e6c8d609705259e6bf08d5279403207172a1158f) (only for vision) | 902,822,368 | `1beaf1fe78ba5a6adfbcf3dd58e40997562f015bb1c126253d55fd11f4d186ab` |

Pin [llamampere-v0.9.0.5-linux-x86_64-cuda12-server.tar](https://github.com/JakeATX/llamAmpere/releases/tag/v0.9.0.5), [release SHA-256](https://api.github.com/repos/JakeATX/llamAmpere/releases/tags/v0.9.0.5) `8ea34279ccc049d49483bbca2f8734753067f35227416285352e3f1524c6575f`. Check the extracted server, CUDA libraries and argument support in the target image before use. Stock llama.cpp cannot read this quantization. No separate drafter is needed.

## 3. Wire the SWAC profile

Use the existing [managed process](../../container/gpu-housekeeper/README.md#openai-compatible-housekeeper-endpoint) in [Compose](../../container/gpu-housekeeper/service/compose.gpu.yaml). In SWAC’s private environment, use these `GPU_HOUSEKEEPER_LLAMACPP_` suffixes:

- `RUNTIME_DIR`: versioned host directory containing the binary, libraries and `models/`, mounted read-only at `/opt/llamampere`. Set `COMMAND` to the actual in-container `llama-server` path, `CONTAINER` empty, `RUNTIME_URL=http://127.0.0.1:8082`.
- `MODEL_ID` and server alias: `jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF` (`TARGET`). Encode `ARGS` as the existing JSON argument array, one token per element. Expand paths and ID literally: `--host 127.0.0.1 --port 8082 --alias <TARGET> -m <model> --ple <table> -c 262144 -np 1 -fa on -ctk sjkvarn4 -ctv sjkvarn4 --cpu-moe --moe-cache auto`. Add `--mmproj <projector>` only after budgeting vision separately.
- `DEVICE_ID=gpu0` after verification, `KEEP_WARM=false`, `READY_TIMEOUT_SEC=60`. The [12 GB recipe](https://huggingface.co/jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF/blob/8960b5f36aa6a343f532f024b5d5b75c76b3332e/README.md) targets 11,264 MiB, not a measured SWAC guarantee. Reserve conservatively via `VRAM_REQUIRED_MB` and matching client `PYA_LLAMACPP_VRAM_REQUIRED_MB`; validate peak plus margin before promotion. RAM-backed routed experts and NVMe table streaming are intentional; unintended CPU fallback is not.

## 4. Gate the cutover and prove recovery

1. Test exact-ID registration, one-slot admission, insufficient VRAM rejection, missing or incompatible artifacts and cold readiness within 60 seconds. Run `python3 -m unittest discover -s container/gpu-housekeeper/service -p 'housekeeper_policy_test.py'` then `npm run test:gpu-housekeeper`. No startup downloads, builds or JIT.
2. Require an authorized, confirmed idle window. [Disable and verify](../../skills/housekeeper-disable-model/SKILL.md) only the competing local Strata ID. Apply the reviewed profile using the [deployment procedure](../../skills/housekeeper-deploy/SKILL.md). Recheck idle, then [load and verify](../../skills/housekeeper-switch-model/SKILL.md) with `./housekeeper model load "$TARGET" && ./housekeeper model verify "$TARGET"` on SWAC. Never force eviction.
3. Through `http://swac:18886` check `/runtime/llama.cpp/models`, `/v1/models` and real `/v1/chat/completions` requests (normal, SSE, multi-turn, bounded long prompt and vision if required). Confirm exact ID, SWAC GPU placement, queue serialization, usage, latency, RAM/VRAM and cold restart. Verify peer visibility and unchanged Mriczo service. Local load does **not** migrate pool routes or client defaults; move one opt-in client first and prove each required route before wider adoption.
4. **Stop** on checksum or ID mismatch, unknown/busy state during changes, OOM, swapping, readiness overrun, incorrect routing, capability loss or missed acceptance limits. Before activation leave the incumbent unchanged. After activation, stop new canary traffic, drain through Housekeeper, restore saved SWAC profile and image under the same idle guard, then restore incumbent eligibility and warm policy only with verified capacity. Recheck status, incumbent ID and baseline chat before restoring traffic. Report the last successful step, disabled IDs and evidence; retain both artifact sets.
