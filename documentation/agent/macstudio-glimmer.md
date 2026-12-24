# Mac Studio Muse Glimmer runtime

Host-specific deployment record for the native macOS GPU Housekeeper on
`ai@macstudio`. This documents the active Glimmer wiring, not a fleet-wide
default. Inference still goes through Housekeeper; clients do not call the
loopback llama.cpp port directly.

## Runtime wiring

- Host: Apple M1 Ultra, 64 GiB unified memory. Housekeeper is the native
  `com.pyash.gpu-housekeeper` LaunchDaemon, listening on port `18886`.
- The existing `llama.cpp` registry entry is configured as a native process,
  `llama.cpp-openai`, at `http://127.0.0.1:18082`. It uses device `apple0`,
  `exclusiveHostGpu=true`, `concurrencySafe=false`, and `keepWarm=false`.
- The shared `llama.cpp` entry currently points to Glimmer. It is not a second
  concurrently resident runtime alongside Qwen4. Qwen4 weights remain staged
  separately for a later switch-back.
- Host-specific settings are in the root-owned
  `/Library/LaunchDaemons/com.pyash.gpu-housekeeper.plist`; they are not a
  repository `.env` or a committed machine config. Its
  `EnvironmentVariables` supply `GPU_HOUSEKEEPER_RUNTIME_REGISTRY` and the
  `GPU_HOUSEKEEPER_LLAMACPP_*` settings (`COMMAND`, `ARGS`, `MODEL_ID`,
  `RUNTIME_URL`, `CONTEXT_LENGTH`, `VRAM_REQUIRED_MB`, and `READY_TIMEOUT_SEC`)
  for that registry entry. The pre-Glimmer plist is preserved privately on the
  Mac as
  `~/.local/share/pyash-gpu-housekeeper/com.pyash.gpu-housekeeper.plist.before-glimmer-20261223T160542Z`.

## Pinned model and executable

Model files are from `meta-models/Muse-Glimmer-1.5-30B-GGUF`, revision
`916bf4e6737f6e99751310a7d4c569f21da516aa`:

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | 15,686,273,440 | `ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91` |
| `dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` | 1,883,980,192 | `f60ab6dee1087d830cea161e8b9aa0190fe4e1dd857a78caa892aa2664f461d2` |
| `mmproj-Muse-Glimmer-1.5-30B-INT4.gguf` | 1,664,293,760 | `7b7ccaf0d05732d42c6c41add16616086cffdf426c7c55b9460db82429da2827` |
| `LICENSE` | 11,358 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |

The artifacts are staged under
`/Users/ai/.local/share/muse-glimmer-staging/`. The server was built on the
Mac from upstream llama.cpp commit
`7e99755453eb8bde3054c969bc737ae8c5433268`, with Metal enabled and embedded,
using AppleClang 21.0.0. The binary is
`/Users/ai/.local/share/muse-glimmer-build/build/bin/llama-server` and reports
`1.2.0-dev (build 13535, commit 7e9975545)`.

The configured `beginAction` arguments are:

```text
--host 127.0.0.1 --port 18082
-m /Users/ai/.local/share/muse-glimmer-staging/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf
--alias meta-models/Muse-Glimmer-1.5-30B-INT4-Q4_K
--jinja -c 262144 -ngl 999
--mmproj /Users/ai/.local/share/muse-glimmer-staging/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf
--model-draft /Users/ai/.local/share/muse-glimmer-staging/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf
--spec-type draft-dflash2 --spec-draft-n-max 15
--cache-type-k q8_0 --cache-type-v q8_0
--cache-ram 16384 --cache-disk /Users/ai/.cache/pyash/glimmer
--cache-disk-max-size 32768 --cache-disk-min-tokens 8192
```

The cache flags live in both `GPU_HOUSEKEEPER_LLAMACPP_ARGS` and the
registry JSON's `beginAction` in the LaunchDaemon plist; the registry value
is what `begin` actually launches, so both must be updated. A
`launchctl kickstart -k` did not reload the new environment in testing; use
`launchctl bootout` + `launchctl bootstrap` after stopping the runtime via
the Housekeeper. Measured 16K-token A/A/B/A swap (2026-12-23): cold 88.5 s,
warm 0.31–0.35 s, return to A after B 0.40 s, with and without the cache
flags — swapping already worked; the flags are eviction insurance.

Housekeeper advertises context length `262144`, a 38,912 MiB minimum-memory
floor, and a 60-second runtime readiness timeout. The model/projector expose
vision and video capability in runtime metadata; those modalities were not
separately exercised in the deployment smoke test.

## Managed smoke test and evidence

On 2026-12-23, a request sent to the Mac Housekeeper `/v1/chat/completions`
endpoint for the exact model alias returned `GLIMMER_MAC_OK`. This was a
Housekeeper-managed local request, not a direct call to port `18082`. The
66-token test measured 32.25 decode tokens/s. The runtime log recorded DFlash2
accepting 53 of 180 proposed tokens (29.4%). These are smoke-test observations,
not a sustained benchmark. Housekeeper reported the model loaded and its queue
idle after the test; `keepWarm=false` means residency may later be discharged.

## Switch and rollback safety

Qwen4 and Glimmer share the same native `llama.cpp` runtime slot and must not
be run concurrently. Before changing the LaunchDaemon plist or its command,
confirm the Mac queue is idle and stop the current model through Housekeeper
(`POST /runtime/stop`, runtime name `llama.cpp`). Do not manually kill the
llama-server process. Native llama-server is detached from the daemon; a
Housekeeper restart reconnects to a process with matching argv and does not
necessarily relaunch it. If restoring Qwen4, restore the private pre-Glimmer
plist while the runtime is stopped, reload the LaunchDaemon, and start Qwen4
through Housekeeper. Verify `/runtime`, the exact model ID, and a managed chat
before considering rollback complete.

The repository's [Mac Studio Qwen4 plan](macstudio-qwen4.md) is still a
plan-only document for the separate Strata-to-Qwen4 project. The
[Mac Studio sync script](../../container/gpu-housekeeper/command/sync-macstudio.sh)
copies Housekeeper service code and restarts the daemon; it does not install or
select model weights. The
[Glimmer migration record](muse-glimmer-migration.md) contains the broader
model/runtime migration history.
