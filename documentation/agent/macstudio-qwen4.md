# Luna6: replace Mac Studio Strata Qwen4

Plan only. Keep the native Mac peer and Housekeeper admission. Do not change Linux defaults, deploy, or delete anything as part of planning. Follow [Strata retirement](strata-retirement.md) for fleet sequencing.

This plan covers the separate Strata-to-Qwen4 project and remains plan-only.
The deployed Muse Glimmer runtime is documented in the
[Mac Studio Glimmer runtime record](macstudio-glimmer.md).

## 1. Select and stage the standard GGUF

Use [UkisAI Swift-Qwen4-35B-A3B-GGUF](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B-GGUF), not the ATX repack or plain Qwen4. The [pinned inventory](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B-GGUF/tree/660ec6cb76afef682697c24d03c331ee2d9c0d05/Q4_K_M) contains two Q4_K_M shards (35,184,586,912 bytes total). A range read of shard one returned `general.architecture=qwen4exp`, registered in [upstream llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/src/llama-arch.cpp). This verifies format recognition, not Metal execution. The [MLX 4-bit card](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B-MLX-4bit) warns against assuming stock MLX-LM support. Do not substitute it automatically.

After staging approval, check free disk including rollback space. In a new private staging directory, outside service startup:

```sh
set -eu
id=ukisai/Swift-Qwen4-35B-A3B-GGUF
hf download "$id" --revision 660ec6cb76afef682697c24d03c331ee2d9c0d05 --include 'Q4_K_M/*.gguf' --local-dir .
shasum -a 256 -c <<'EOF'
0ff258f1acaa79f95d713c1e2b9fdb20bbe8d149ec5928cb4d30a5882916961a  Q4_K_M/Swift-Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf
419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4  Q4_K_M/Swift-Qwen4-35B-A3B-Q4_K_M-00002-of-00002.gguf
EOF
```

Pin and record the tested arm64 llama.cpp revision, executable, libraries and prebuilt Metal artifacts with hashes. Stop if the build requires runtime compilation or unsupported operators.

## 2. Wire and test before activation

- First add failing installer/registry tests for missing or wrong ID, absent shards, stale Metal assets and readiness over 60 seconds. In [install-macos.sh](../../container/gpu-housekeeper/command/install-macos.sh) propagate `GPU_HOUSEKEEPER_LLAMACPP_MODEL_ID` into `openaiModelId` and launchd. Set it to `$id`; otherwise [server.py](../../container/gpu-housekeeper/service/server.py) defaults to JakeATX. Check scheduler, peer advertisement and request validation against the exact model, not a shared llama.cpp runtime label.
- Use the existing `GPU_HOUSEKEEPER_LLAMACPP_` settings: `COMMAND` absolute llama-server path, `RUNTIME_URL` unused loopback endpoint, `ARGS` string array specifying matching host/port, `-m` absolute first shard, `--alias` exact ID, `--jinja`, `-c 8192`, `-ngl 999`, one slot. Start text-only. Match `CONTEXT_LENGTH`; enforce `READY_TIMEOUT_SEC` ≤60 instead of 1800. Set `VRAM_REQUIRED_MB` conservatively for weights, KV, scratch and headroom on the 64 GiB host; validate against measured peak. Keep native-process, exclusiveHostGpu and concurrencySafe=false.
- Run `python3 -m unittest discover -s container/gpu-housekeeper/service -p 'housekeeper_policy_test.py'` then `npm run test:gpu-housekeeper`. Require exact-ID routing with mixed peers, rejection of wrong-host jobs, and clear cold-load failures without fallback.

## 3. Authorized Mac canary and rollback

1. Record `./housekeeper status`, Mac `/health`, `/snapshot`, current routes, private launchd settings, artifact versions and a bounded managed baseline. Require explicit Mac operator approval and verified idle state for changes. Linux switch helpers do not apply. Drain Mac traffic, disable its Strata route and keep-warm via reviewed configuration, retaining the previous profile and weights. Never force eviction or overlap residency.
2. Activate only the reviewed Mac profile. Check Housekeeper `/runtime/llama.cpp/models`. Adapt the [pool duty](../../examples/pyash/qwen4-pool-gpu-mind-duty.pya) in a separate canary: `runtimeName=llama.cpp`, `kind=llama.cpp-chat`, exact `payload.model`, no Strata profile. Submit through Housekeeper with Mac-only placement and a bounded output. Verify actual host, model, Metal logs, cold readiness ≤60 s, useful final answer distinct from reasoning, usage, warm repeat, queue release and restart. Compare latency, memory pressure and answer quality with baseline before enabling normal routing.
3. Stop on unknown placement, unhealthy peers, wrong identity, timeout, CPU fallback, swapping or failed answers. Keep Mac out of routing; once idle and authorized restore saved settings and prior artifacts, verify the original managed probe and peer health, then reopen traffic. If verification fails leave it isolated and report evidence. Retain rollback assets pending separate retirement approval.
