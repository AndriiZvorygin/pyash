# Muse Glimmer migration — bounded implementation record

This record covers the bounded Mriczo canary and warm-residency changes explicitly authorized on 2026-12-21. It does not authorize Qwen4 retirement or a full production cutover. Changes to other hosts still require their own approval; follow [Strata retirement](strata-retirement.md) for fleet sequencing and the [SWAC](swac-qwen4.md) / [Mac Studio](macstudio-qwen4.md) plans for per-host governance.

## 0. What is being migrated, and the runtime blocker

Muse Glimmer 1.5 30B (`meta-models`, Dec 2026, Apache-2.0) is a DENSE ~29.6B causal transformer plus a ~1.8B ViT-G/14 perception encoder; multimodal text+image+video→text; DFlash-2 speculative drafter; QAD 4-bit (INT4 for pre-Blackwell, NVFP4 Blackwell-only). It is a candidate companion/replacement for the Qwen4 pool on the 24 GB CUDA host. It is dense, so decode is bandwidth-bound and slower than the MoE Qwen4 at equal quant, but it adds vision/video and long context.

Upstream support, verified 2026-12-19 against `ggml-org/llama.cpp` `master`:

- `LLM_ARCH_MUSE_GLIMMER` (`"muse-glimmer"`) and `LLM_ARCH_DFLASH` are registered in `src/llama-arch.cpp`; `llama_model_muse_glimmer` and DFlash-2 (`VARIANT_DFLASH2`) exist in `src/llama-model.cpp`; `--spec-type draft-dflash` / `draft-dflash2` are parsed in `common/arg.cpp`.
- Vision/video (PR #35153, `muse-glimmer-1.5` projector) is **merged** (2026-12-18, merge commit `b4db4ebf`).
- Hybrid SWA KV cache (PR #35154, `--cache-type-k-swa` / `--cache-type-v-swa`, INT4 global / FP16 SWA) is still **open**. It is an optional long-context VRAM optimization, not a prerequisite to run.
- Mriczo's incumbent runtime is **llamAmpere v0.9.0.5** (build 15600, commit `0529f0c80`, CUDA 12.4, `sm_86`). The fork's latest release v0.9.1.2 (2026-12-19) is Qwen4-focused with **no Muse Glimmer support**.

Conclusion: a stock upstream `master` build at or after `b4db4ebf` runs Muse Glimmer (FP16 KV, DFlash-2, vision). No PR-branch build is required. The fork must sync upstream before it can serve this model from a prebuilt tar. House rule still applies: production startup loads prebuilt disk artifacts only — no compilation at startup.

## 1. Host fit (verify before staging)

| Host | Device | Incumbent | Muse Glimmer INT4 (≈21 GB + KV) | Verdict |
| --- | --- | --- | --- | --- |
| Mriczo | RTX 3090 24 GB, `sm_86`, CUDA 12.4 | `jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF` (llamAmpere v0.9.0.5) | Fits, moderate context with FP16 KV; hybrid 4-bit KV (once #35154 lands) stretches it | **Primary candidate** |
| SWAC | RTX 3060 12 GB | `jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF` | **Does not fit** (≈21 GB > 12 GB) | Stays Qwen4 |
| Mac Studio | Apple M1 Ultra, 64 GiB unified | Muse Glimmer on Metal; Qwen4 weights/config retained for switch-back | **Canary deployed; 256K context and DFlash2 tested (2026-12-23)** | Verified |

Glimmer and Qwen4 cannot co-reside on one 24 GB card; Glimmer is a **switchable** runtime, not a concurrent one. Confirm Mriczo's queue is idle and record the incumbent before any change.

## 2. Runtime decision (resolve before staging)

- **R1 — canary build:** compile upstream `master` pinned at or after `b4db4ebf` once, CUDA 12.4, with `-DGGML_CUDA_FA_QUANTS="f16-f16;bf16-bf16;q4_0-q4_0;q8_0-q8_0;q4_1-q4_1"`; package as a versioned tar + SHA-256 and treat it as a pinned prebuilt disk artifact (house pattern). Canary use only.
- **R2 — production-aligned:** track llamAmpere (the house prebuilt provider for CUDA 12.4 `sm_86`) for a release that includes Muse Glimmer; prefer it once published. Optionally survey other prebuilt CUDA 12 `sm_86` llama.cpp distributions in the meantime.
- Do not run compilation at production startup. R1 ships a one-time built, hashed tar; R2 is inherently prebuilt.

## 3. Stage immutable artifacts (Mriczo)

Use pinned revisions, not floating heads. Primary: `meta-models/Muse-Glimmer-1.5-30B-GGUF` (INT4 `Q4_K` + bundled `mmproj` + DFlash-2 drafter), ≈17.4 GB model + 1.9 GB drafter. Record exact byte counts and SHA-256 at download and verify locally. Alternative for a smaller footprint: `unsloth/Muse-Glimmer-1.5-30B-GGUF` `UD-Q4_K_XL` (15,686,273,120 bytes) — but re-quantizing from dequantized weights costs ≈3% perplexity, so prefer the official INT4 QAD. NVFP4 is Blackwell-only; do not stage it for Mriczo's Ampere card. Budget disk for model + drafter + mmproj + runtime tar + rollback, and keep the Qwen4 weights for fallback. Video inputs additionally need `ffmpeg`/`ffprobe` on PATH.

## 4. Wire the Housekeeper profile (switchable, additive)

Mriczo serves llama.cpp from the `llamampere-qwen4` container (`GPU_HOUSEKEEPER_LLAMACPP_CONTAINER`, `RUNTIME_URL=http://llamampere-qwen4:8082`). Register Glimmer as a **second** model/profile with its own `MODEL_ID`/alias, port, and `VRAM_REQUIRED_MB`; do **not** remove the Qwen4 registration. Encode `ARGS` literally: `--host 127.0.0.1 --port <port> --alias <GLIMMER_ID> -m <model> --mmproj <projector> --model-draft <dflash> --spec-type draft-dflash2 --spec-draft-n-max 15 -ngl 999 -fa on`. Add `-ctk q4_1 -ctv q4_1 --cache-type-k-swa f16 --cache-type-v-swa f16` only after #35154 lands and the build's CUDA FA quants include `q4_1-q4_1`. Set `CONTEXT_LENGTH` conservatively, `VRAM_REQUIRED_MB` = weights + drafter + mmproj + KV + headroom validated against measured peak, `READY_TIMEOUT_SEC=60`, one slot. The original canary started with `KEEP_WARM=false`; the subsequently approved Glimmer warm policy is recorded in §12. Follow the Mriczo container/compose pattern as in [SWAC](swac-qwen4.md) §3.

## 5. Gate the canary and prove recovery

1. Add failing installer/registry tests first (missing/wrong ID, absent shards, stale assets, readiness over 60 s). Run `python3 -m unittest discover -s container/gpu-housekeeper/service -p 'housekeeper_policy_test.py'` then `npm run test:gpu-housekeeper`. No startup downloads, builds, or JIT.
2. Require an authorized, confirmed-idle window. Drain through Housekeeper; never force eviction. Load Glimmer and verify exact-ID routing, GPU placement, and cold readiness ≤ 60 s.
3. Through Housekeeper run bounded real chat — text first, then image/video if required: useful final answer, DFlash-2 decode rate against the Qwen4 baseline (≈220 tok/s; expect ≈150–220 tok/s for dense Glimmer), usage, warm repeat, queue release, and restart. Compare latency, VRAM, and answer quality with the baseline before enabling normal routing.
4. **Stop** on checksum/ID mismatch, OOM, swapping, readiness overrun, wrong routing, capability loss, or missed acceptance limits.

## 6. Rollback boundary

Glimmer is additive, so rollback is: stop Glimmer, re-enable the Qwen4 route, restore the saved profile and warm policy under the same idle guard. Retain both artifact sets (Qwen4 and Glimmer) pending separate retirement approval. Never force eviction or overlap residency. Report the last successful step and evidence on any stop.

## 7. Open decisions (resolve before staging)

- Strategy: switchable canary (recommended) vs full replacement of Mriczo's Qwen4 vs Mac Studio (blocked on Metal validation).
- Runtime: pinned upstream `master` build for canary (R1) vs wait for a llamAmpere prebuilt (R2).
- Modalities required: text-only, image, or video (video adds the ffmpeg/ffprobe dependency).
- Context target: moderate (FP16 KV) vs long (needs #35154 hybrid KV).
- If Mriczo converts, where does Qwen4 pool capacity land (SWAC is 12 GB-bound; Mac Studio is Metal)?

## 8. Staging record — Mriczo artifacts (approved 2026-12-19)

Operator approved staging the official artifacts for Mriczo on 2026-12-19. Downloaded from `meta-models/Muse-Glimmer-1.5-30B-GGUF` pinned at revision `916bf4e6737f6e99751310a7d4c569f21da516aa` (lastModified 2026-12-18T21:19:48Z) into `~/models/muse-glimmer-staging/`. Byte counts verified against the Hugging Face API; SHA-256 recorded locally at download; all three GGUF files carry the GGUF v3 magic.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | 15,686,273,440 | `ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91` |
| `dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | 1,883,980,192 | `f60ab6dee1087d830cea161e8b9aa0190fe4e1dd857a78caa892aa2664f461d2` |
| `mmproj-Muse-Glimmer-1.5-30B-INT4.gguf` | 1,664,293,760 | `7b7ccaf0d05732d42c6c41add16616086cffdf426c7c55b9460db82429da2827` |
| `LICENSE` (Apache-2.0) | 11,358 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |

Total 19,234,558,750 bytes. `/home` free after staging: 160 GB. The Qwen4 weights (`~/models/qwen4-swift-jakeatx-atx`) remain untouched as the rollback boundary.

## 9. Canary record — 2026-12-21 (bounded canary authorized; no cutover)

The operator authorized a bounded canary only: additive wiring, one managed
text canary, no Qwen4 retirement. What was built and verified:

- Runtime: R1 pinned build of upstream llama.cpp `master` at
  `7e99755453eb8bde3054c969bc737ae8c5433268` (contains the Glimmer 1.5 vision
  merge `b4db4ebf`), CUDA 12.8, `sm_86`,
  `GGML_CUDA_FA_QUANTS=f16-f16;bf16-bf16;q4_0-q4_0;q8_0-q8_0`, curl off.
  First packaged as a host tar; the host build's libraries required
  `GLIBC_2.38` while the runtime container base provides `GLIBC_2.35`, so the
  runtime moved into a purpose-built image (`container/glimmer/`) built against
  the Ubuntu 22.04 userspace.
- Housekeeper wiring: `glimmer-chat` kind, dedicated `glimmer` runtime
  (container port 8083, alias `meta-models/Muse-Glimmer-1.5-30B-INT4-Q4_K`,
  `vramRequiredMb` 22500, readiness ceiling 60 s, `keepWarm=false`), additive
  over the Qwen4 registration. DSH plugin exposes `glimmer` alongside the
  Qwen4 pool ids.
- Status fix: `list_runtime_statuses` previously appended only the last
  alphabetically-sorted runtime (masking glimmer/qwen4 in `/runtime`); fixed
  with a regression test.
- First canary (`job-030b4822cd0d`) failed at runtime start: the bind-mounted
  host binaries crashed with `GLIBC_2.38 not found` under the Ubuntu 22.04
  runtime image. Stopped through `/runtime/stop`; no OOM, no GPU impact, Qwen4
  untouched.
- Qwen4 fallback restored through Housekeeper `/runtime/begin` and verified
  with a bounded smoke job (`job-00231063c78d`, success).

- Image-based canary rerun (2026-12-21, same day): PASSED. The container image
  `liberit/glimmer:cuda12.8-sm86-7e9975545` loads the full model stack
  (main + dflash draft + mmproj) in ~19 s and listens on :8083. Three canary
  jobs exercised the full Housekeeper swap cycle:

  | Job | Setting | Outcome |
  | --- | --- | --- |
  | `job-95d740f31faa` | `max_tokens=8` | success; empty content, 8 tokens spent on reasoning (`finish=length`) |
  | `job-223669eff2b6` | `max_tokens=1024` | success; content exactly `GLIMMER_OK`, 131 completion tokens (`finish=stop`) |
  | `job-3173e445a405` | `chat_template_kwargs.reasoning_effort="low"` | success; content exactly `GLIMMER_OK`, 31 completion tokens (`finish=stop`) |

  Each job proved the admission cycle end to end: Qwen4 discharged through the
  capacity plan's provider hook, glimmer admitted at 22500 MiB on gpu0, the
  chat ran, the idle reaper (60 s grace) discharged glimmer, and Qwen4
  auto-restored.

- Reasoning-effort control: the Glimmer chat template (read from the GGUF
  metadata) declares `reasoning_effort` ∈ `low` (8 tokens), `medium` (32),
  `high` (256), `xhigh` (512), default **`xhigh`**. It must be passed through
  `chat_template_kwargs`; the OpenAI-top-level `reasoning_effort` and
  `enable_thinking=false` are ignored by this build (no thinking-off switch
  exists). The DSH route now defaults to `xhigh` for both Glimmer and Qwen4;
  it exposes Glimmer's supported `low`/`medium`/`high`/`xhigh` choices and maps
  its selected effort into `chat_template_kwargs.reasoning_effort`. The live
  plugin manager applied a disable/enable cycle for this adapter (`application:
  applied` both times); the DSH process remained running, so xhigh is now the
  loaded default without a process restart.

At this stage of the initial canary, DFlash-2 decode-rate comparison,
image/video modalities, and any replacement decision remained pending; later
results are recorded in §12.

## 10. Long-context correction — 2026-12-21

- The first live configuration used `--ctx-size 32768`, below the plugin's
  advertised 262,144-token context. A 131,063-token prompt failed with
  `request exceeds available context size (32768)`.
- Updated the `glimmer` compose service to `--ctx-size 262144`, matching DSH's
  advertised window. GGUF metadata declares 1,048,576 context tokens; the
  24-GiB RTX 3090 measurement showed the 262,144-token runtime using
  22,909 MiB total (1,216 MiB free with baseline system usage).
- Housekeeper canary `job-991c188066b4` passed after the context change:
  `n_ctx_slot=262144`, model loaded, and response exactly `GLIMMER_OK` using
  `chat_template_kwargs.reasoning_effort="low"` (31 completion tokens).
  No 131k-token prompt was replayed; allocating the full 262k context and the
  short managed completion verified startup and the corrected runtime limit.
- The canary was submitted to mriczo through Housekeeper. After the idle reaper
  discharged Glimmer, Qwen4 was restored with Housekeeper `/runtime/begin` and
  verified running/loaded; mriczo's queue returned to idle.

## 11. Warm Glimmer admission identity — 2026-12-21

- The DSH route submits the logical model name `glimmer` as both `profileName`
  and `jobSpec.payload.model`; the running llama.cpp server advertises the
  configured full model ID `meta-models/Muse-Glimmer-1.5-30B-INT4-Q4_K`. Warm
  admission compared these strings exactly, so it could mistake a resident
  model for a cold target and wait for VRAM that it already owned.
- Added exact alias resolution from `glimmer` to the runtime's configured
  `openaiModelId`, shared by capacity admission and execution. Explicit other
  model names remain unchanged, so mismatched requests do not get warm credit.
- Validation: `npm run test:gpu-housekeeper` passed all 407 tests, and DSH
  adapter tests passed 17/17. `./housekeeper deploy` applied the change on
  mriczo after confirming its local queue idle.
- Live alias test: cold request `job-114b453ab8ca` waited 65.34 s for the safe
  Qwen4 idle grace, then loaded Glimmer and returned `GLIMMER_ALIAS_OK`. Once
  Glimmer was resident, `/capacity/preview` for the exact DSH alias returned
  `fits` with only 1,216 MiB free and `targetProfileLoaded=true`. A second
  alias request `job-430bda852889` routed as already warm (49.8 ms routing,
  85.5 ms queue wait, 507.6 ms runtime) and returned `GLIMMER_ALIAS_WARM_OK`.
- Qwen4 was displaced by Housekeeper admission, not manually unloaded. After
  Glimmer's idle discharge, Qwen4 was restored through Housekeeper
  `/runtime/begin`; mriczo verified it running/loaded with an idle queue.

## 12. Approved warm residency and KV comparison — 2026-12-21

- The operator approved switching Mriczo's keep-warm residency to Glimmer while
  retaining Qwen4 on SWAC. Mriczo's private environment now keeps Glimmer warm
  and does not keep its local Qwen llama.cpp runtime warm. The queue was idle
  before each Housekeeper deployment; no model was manually unloaded. After
  managed jobs, Glimmer remained loaded on Mriczo while the local Qwen runtime
  remained stopped. SWAC's Qwen4 stayed loaded and unchanged.
- At the end of this comparison, DSH's generic-pool default remains 262,144
  tokens, while the Glimmer runtime's tested slot capacity is recorded in §13.
  The Glimmer command uses `--cache-type-k q8_0 --cache-type-v q8_0` and keeps the
  multimodal projector on GPU. A 1,048,576-token trial failed during startup
  with repeated CUDA OOMs allocating a 2.1-GiB compute buffer; it was reverted
  and not left deployed.
- A separate Q8-plus-CPU-projector trial at 262K reduced VRAM further but was
  rejected for image latency. The final Q8-only measurements were:

  | Mode | VRAM | Text generation | Image prefill | Image-conditioned text decode |
  | --- | ---: | ---: | ---: | ---: |
  | FP16 KV, GPU projector baseline | 22,937 MB | 83.75 tok/s | 308.43 tok/s | 92.29 tok/s |
  | Q8 K/V, GPU projector | 21,467–21,495 MB | 67.5 / 82.2 / 109.2 tok/s (median 82.2) | 282.22 tok/s | 92.42 tok/s |
  | Q8 K/V, CPU projector offload | 19,589 MB | 82.26 tok/s (one sample) | 17.20 tok/s | 90.59 tok/s |

  Q8-only saves about 1.4 GiB against the FP16 baseline; the text samples vary
  with DFlash acceptance. Image-conditioned text decode matched baseline, with
  about 9% slower prefill. These image measurements are image-input prefill
  followed by text output; Glimmer does not synthesize images. CPU projector
  offload made image prefill about 18 times
  slower, so `--no-mmproj-offload` is not retained.
- Live capability checks: the generic `llm` text and image pool selected Glimmer
  under `llm-expected-latency`; the image answer was `Red`. The explicit
  `qwen4-swac` tool route selected SWAC's exact Qwen4 llama.cpp model and
  returned the requested `QWEN4_ROUTE_OK` tool call. A host-pin routing defect
  was fixed so a Qwen4 host pin can resolve to the target's llama.cpp runtime
  when that host does not advertise Strata.
- Deployment hardening: during a drained Housekeeper deployment, `begin.sh`
  recreates only the configured Glimmer profile container without starting it,
  then force-recreates the Housekeeper service. The force-recreate ensures
  config-only deployments actually restart the drained service and resume
  dispatch. The updated Housekeeper deploy completed successfully on idle
  Mriczo.
- Validation: `npm run test:gpu-housekeeper` passed 429 tests; the DSH adapter
  suite passed 20/20. The live DSH plugin was recomposed (`application: applied`)
  and its Config schema reports `llmContextWindow=262144`. No Qwen4 retirement,
  video test, or full cutover was performed.

## 13. 512K Q8 context canary — 2026-12-21

- The [Glimmer text config](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B/raw/main/config.json)
  specifies 52 layers, 2 KV heads, 128-wide heads, 13 full-attention layers,
  and a 2,048-token sliding window on the other 39. With Q8_0 storage
  (34 bytes per 32 values), the cache-only estimate is about 1.77 GiB at
  262,144 tokens and 3.49 GiB at 524,288, an increase of about 1.73 GiB.
- After a stable idle window, Housekeeper deployed `--ctx-size 524288` with
  Q8 K/V unchanged. Runtime `/props` reported `n_ctx=524288`; the server log
  showed `n_ctx_slot=524288` and reached listening about 18 seconds after the
  first model-load marker.
- Mriczo measured 23,755/24,576 MB used (370 MB free) after load and
  23,777/24,576 MB used (348 MB free) after the short canaries, versus
  21,493 MB used (2,632 MB free) at 262K. The cache estimate is not the whole
  allocation; the observed additional runtime/buffer footprint is larger.
- Managed text canary `job-1b4824b62b4f` completed successfully at 512K with
  `finish_reason=stop` and content `2`. Earlier 16- and 64-token probes spent
  their output budgets on reasoning and were not counted as visible-answer
  passes. No full-length 512K prompt or image/video prefill was attempted.
- Result: 512K startup and a short text completion fit, but leave only about
  348 MB free. The runtime remains at 512K for this canary; DSH's generic pool
  default remains 262K. Treat long-prefill and multimodal headroom as unverified
  and tight rather than assuming the full nominal window is production-safe.

## 14. Text decode throughput at 512K — 2026-12-21

- Three sequential Housekeeper-managed text requests ran on the warm 512K
  Glimmer runtime with the default reasoning setting. The llama.cpp server's
  `predicted_per_second` rates were 94.75, 87.30, and 94.58 tokens/s: median
  **94.58**, mean **92.21**, range **87.30–94.75 tokens/s**.

  | Job | Prompt / cached tokens | Completion tokens | Prompt tokens/s | Decode tokens/s | Finish |
  | --- | ---: | ---: | ---: | ---: | --- |
  | `job-507884f0add1` | 177 / 145 | 512 | 273.63 | 94.75 | length |
  | `job-d8e024ede3c1` | 174 / 145 | 512 | 280.69 | 87.30 | length |
  | `job-1cb8ecfc029a` | 173 / 145 | 512 | 230.43 | 94.58 | length |

- All three samples used their full 512-token budget on reasoning and returned
  no visible answer. They are decode-throughput measurements, not completed
  answer tests. The prompt rates are cache-assisted: only 28–32 tokens per
  request were uncached. The separate completed canary `job-1b4824b62b4f`
  returned `2` at 82.03 decode tokens/s over 154 completion tokens.

## 15. Matched 256K versus 512K decode comparison — 2026-12-21

- The same three prompts and 512-token cap were run at 262,144 tokens with Q8
  K/V. Decode rates were 93.51, 94.32, and 94.78 tokens/s: median **94.32**,
  mean **94.20**, range **93.51–94.78 tokens/s**.

  | Job | Prompt / cached tokens | Completion tokens | Prompt tokens/s | Decode tokens/s | Finish |
  | --- | ---: | ---: | ---: | ---: | --- |
  | `job-a2ebecc97093` | 177 / 145 | 512 | 263.74 | 93.51 | length |
  | `job-c1c7dee52531` | 174 / 145 | 512 | 255.98 | 94.32 | length |
  | `job-51f2844d373b` | 173 / 145 | 512 | 256.88 | 94.78 | length |

- Compared with the 512K median of 94.58 tokens/s, the 256K median differs by
  only 0.26 tokens/s. This small three-sample comparison shows no meaningful
  decode-rate change; DFlash acceptance and sample variance remain factors.
  Both sets hit the reasoning-token cap, so neither is a visible-answer test.
- At 256K, Housekeeper reported 21,467/24,576 MB used and 2,658 MB free. The
  original 512K Compose setting was restored through Housekeeper; a managed
  canary succeeded and `/runtime` again reported `contextLength=524288`. The
  final status showed 23,747/24,576 MB used and 378 MB free, with Mriczo idle.

## 16. DFlash proposal maximum 15 A/B at 256K — 2026-12-21

- At 262,144 tokens with Q8 K/V, the same three prompts and 512-token cap were
  rerun with `--spec-draft-n-max 15`. The live container command confirmed the
  flag was active. Decode rates were 104.93, 97.52, and 115.97 tokens/s: median
  **104.93**, mean **106.14**, range **97.52–115.97 tokens/s**.

  | Job | Prompt / cached tokens | Completion tokens | Prompt tokens/s | Decode tokens/s | Draft / accepted | Finish |
  | --- | ---: | ---: | ---: | ---: | ---: | --- |
  | `job-cf17f5bb89ee` | 177 / 145 | 512 | 273.08 | 104.93 | 1,774 / 391 | length |
  | `job-9659ae45bb15` | 174 / 0 | 512 | 657.47 | 97.52 | 1,928 / 382 | length |
  | `job-f6dff40d064c` | 173 / 0 | 512 | 680.76 | 115.97 | 1,592 / 404 | length |

- Against the matched default-3 256K median of 94.32 tokens/s, max-15 improved
  the median by 10.61 tokens/s (**11.2%**). Draft acceptance fell from
  1,009 / 1,566 (**64.4%**) at default 3 to 1,177 / 5,294 (**22.2%**) at max
  15; the longer proposals still improved measured decode throughput in this
  sample.
- Housekeeper reported 21,497/24,576 MB used (2,628 MB free), about 30 MB more
  than the matched default-3 256K observation. All three runs used the full
  512-token reasoning budget and returned no visible answer. This is a small
  decode-only A/B; the max-15 setting was temporary and was not tested at 512K.
- Restored the original 512K/default-3 command through Housekeeper. The
  container command had no explicit proposal-limit flag, a managed canary
  succeeded, `/runtime` reported `contextLength=524288`, and final Mriczo
  status was idle with 23,747/24,576 MB used (378 MB free).

## 17. DFlash proposal maximum 15 A/B at 512K — 2026-12-21

- At 524,288 tokens with Q8 K/V, the same three prompts and 512-token cap ran
  with `--spec-draft-n-max 15`. Decode rates were 113.75, 129.92, and 107.44
  tokens/s: median **113.75**, mean **117.04**, range **107.44–129.92 tokens/s**.

  | Job | Prompt / cached tokens | Completion tokens | Prompt tokens/s | Decode tokens/s | Draft / accepted | Finish |
  | --- | ---: | ---: | ---: | ---: | ---: | --- |
  | `job-dcad5eb4cc96` | 177 / 145 | 512 | 256.31 | 113.75 | 1,701 / 397 | length |
  | `job-c3bb3efcd82b` | 174 / 145 | 512 | 255.65 | 129.92 | 1,457 / 412 | length |
  | `job-7b3395be9eb3` | 173 / 145 | 512 | 245.03 | 107.44 | 1,753 / 390 | length |

- Against the matched default-3 512K median of 94.58 tokens/s, max-15 improved
  the median by 19.18 tokens/s (**20.3%**). Draft acceptance was 1,003 / 1,582
  (**63.4%**) at default 3 versus 1,199 / 4,911 (**24.4%**) at max 15.
- The 512K/max-15 warmup and all three benchmark requests completed without
  OOM. Housekeeper showed 23,747/24,576 MB used and 378 MB free while loaded;
  no material VRAM increase was observed. All three benchmark outputs hit the
  512-token reasoning cap without a visible answer.
- The max-15 flag was temporary. Restored the original 512K/default-3 runtime
  through Housekeeper; a managed canary returned `2`, `/runtime` reported
  `contextLength=524288`, and Mriczo ended idle at 23,747/24,576 MB used.

## 18. Persistent max-15 enablement — 2026-12-21

- At the user's request, added `--spec-draft-n-max 15` to the Mriczo Glimmer
  Compose command while retaining the 524,288 context and Q8 K/V cache. Compose
  validation succeeded and Housekeeper deployed the setting.
- The live container command reports context 524,288 and max draft 15. Managed
  canary `job-55abc087e29b` returned `2` at 107.79 tokens/s; `/runtime`
  reported Glimmer running at `contextLength=524288`.
- Final Housekeeper status was healthy and idle with 23,747/24,576 MB used
  (378 MB free). Unlike the A/B phase in §17, max 15 is now the persistent
  configured setting.

## 19. Mac Studio Metal deployment — 2026-12-23

- Mac Studio is no longer deferred: a pinned upstream arm64/Metal llama.cpp
  build loaded the official Glimmer INT4 model, DFlash2 drafter, and projector
  through the native Mac Housekeeper. The host-specific command, registry
  settings, artifact hashes, rollback boundary, and managed smoke-test evidence
  are recorded in the [Mac Studio Glimmer runtime guide](macstudio-glimmer.md).
- This uses Mac Studio's shared `llama.cpp` runtime entry; Qwen4 remains staged
  for switch-back and is not co-resident. The earlier Mac Studio deferred
  assessment in §1 is historical and is superseded by this canary record.
