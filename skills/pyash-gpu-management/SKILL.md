---
name: pyash-gpu-management
description: "Diagnose GPU/model residency and queue behavior in Pyash using Housekeeper admission, idle reaping, provider-safe discharge, and minimal probes."
---

# Pyash GPU Management

Use this skill when video/refinery runs show repeated GPU model load/unload churn, high `load_duration` spikes, or slow oscillation between providers.

For Pyash job authoring, use the [GPU Housekeeper workbook](../../documentation/workbook/pyash-gpu-housekeeper.md): text jobs use durable `vyah start future be gpu mind do` handles, while ordinary image generation uses the workflow-aware `be draw do` path. The low-level `gpu draw` future API requires a complete ComfyUI API graph, not just an image description.

## Goals

- Keep model/provider transitions intentional and stage-bounded.
- Verify mind path behavior with a minimal probe before full refinery runs.
- Ensure automatic discharges happen only for explicitly registered runtimes with a safe provider hook and verified idle state.

## Diagnose a forwarding loop

When a queue is idle locally, compare `/queue` on both hosts by handle, forwarded flag, execution host and start time. Use `read_durable_job` on the mounted active records to compare `peerJobId` with the opposite `remoteJobId` without printing prompts. Reciprocal links prove a cycle; a shared handle alone does not. Check `/snapshot` → `federation.peerHealth` separately. Do not cancel or resubmit to test a suspected cycle.

## Verify streaming

Submit a bounded managed chat request with `payload.stream: true`. Start `/job/<id>/wait?timeoutMs=20000&after=0` immediately and advance `after` by each returned `chunks` array length. Verify that a running response contains output before terminal success, including on a forwarded route. Compare the assembled answer with the terminal result. A session's first-delta-to-completion speed measures delivery, not Ollama's `eval_count` divided by `eval_duration` in seconds. A single terminal batch cannot establish decode speed.

## Canonical policy

- Criterion and Pyash callers may declare a VRAM demand when a job needs
  capacity for a large model. The housekeeper owns admission and must compare
  that demand with live GPU telemetry before reclaiming residency.
- The Housekeeper runs a periodic idle reaper (30-second checks by default).
  Registered runtimes are discharged after their provider-specific activity
  probe has remained idle beyond `GPU_HOUSEKEEPER_IDLE_GRACE_SEC`.
- Queued work is not provider activity. A running inference, ComfyUI queue
  entry, Ollama access-log request inside the grace period, or Strata in-flight
  request prevents discharge. The reaper also takes the device's exclusive
  execution gate and rechecks activity before invoking a provider hook.
- A provider is reclaimable only when its runtime is explicitly registered, its
  provider-specific activity probe says idle beyond the configured grace, and
  its safe discharge hook succeeds.
- ComfyUI discharge uses the existing API hooks and does not stop the container.
- Unknown host processes and registered runtimes without safe hooks are
  diagnostics only and are never touched.
- Manual discharge remains available for explicit lifecycle operations.
- Use one canonical mind model for run-level consistency and validate with
  minimal probes before full refinery runs.

### Explicit model provisioning

- Model availability is a queued `ollama-ensure-model` duty, not an implicit
  pull hidden inside generation. Preserve the exact provider tag, including
  `:` `/` and quantization suffixes.
- Require a realistic full-load `vramRequiredMb`. Model pulls require
  `GPU_HOUSEKEEPER_ALLOW_MODEL_PULL=true` plus an exact-tag allowlist or `*`.
  Prefer `modelSizeEstimateMb`; the host requires that estimate plus 25%
  storage headroom (at least 1 GiB), checks live free space on its model store,
  and requires 2 GiB available RAM unless the request sets a higher
  `ramRequiredMb`. Legacy `diskRequiredMb` remains an absolute free-space
  requirement. Set `targetHostId` to pin placement through any entry
  Housekeeper; omit it to let federation choose normally.
- The host-local housekeeper starts the registered Ollama runtime and uses
  Ollama's catalog/pull API. Do not copy model files between GPU hosts or add
  a model registry to Criterion. A failed fit should be reported as
  insufficient capacity; unavailable telemetry should remain unknown.
- For ordinary `ollama-chat` and `ollama-generate` inference, omit
  `resourceRequest.vramRequiredMb` unless measured demand is known. Each
  Housekeeper estimates cold-load demand from its own installed model size
  and effective context; avoid a fleet-wide fixed VRAM declaration. On
  NVIDIA hosts the calibrated fallback is
  `ceil(model MiB * 1.10 + 256 + 160 MiB per 4K context)`; unmeasured memory
  backends retain their conservative fallback. Treat it as an admission estimate
  and compare it with live evidence in
  `/snapshot`: `ollamaRunningModels.models[].processVramMb` is the per-model
  NVIDIA process allocation only when one Ollama model is resident,
  `gpuProcesses.runtimes.ollama.usedMemoryMb` is the runtime aggregate, and
  `devices[].vramUsedMb` includes all device users. Ollama `sizeVram` reports
  model residency rather than the complete runner process allocation. See
  `documentation/reference/gpu-housekeeper-vram-calibration.md` for the
  empirical Qwen 3.5 9B 4K/32K calibration.
- `keep_alive: 0` is a real discharge request for the target model. Verify
  `/api/ps`, `/runtime/ollama/models` and housekeeper snapshot state after
  provisioning or a smoke request.

## Quick probes

Mind-only probe (three sequential mind writes):

```bash
./run examples/pyash/mind-three-calls-probe.pya --verbose --run-id 20260225-mind-three-probe --again
```

Extract model/load facts:

```bash
rg -n "mind request [0-9]+ be json map def|model ob text|load_duration ob num|keep_alive ob num" /tmp/mind_three_probe.log -S
```

Ollama residency check between calls:

```bash
curl -sS http://host.docker.internal:11434/api/ps
```

## Triage order

1. Run mind-only probe first.
2. Confirm one model name is used.
3. Inspect housekeeper `/snapshot` and, for large jobs, `/capacity/preview`.
4. Confirm a discharge candidate has a verified provider-idle result.
5. Confirm no unmanaged host process is treated as reclaimable.
6. Only then run wide/3-paragraph refinery.

## High-signal log patterns

Good signals:
- stable `model ob text` across requests
- `keep_alive ob num 300` present
- no `provider auto discharge` lines when manual-only mode is intended

Risk signals:
- repeated discharges without explicit discharge stages
- retries/timeout errors around mind requests
- alternating provider calls within a section mapper loop

## Known repo commands

Wide 3-paragraph run:

```bash
./run examples/pyash/wide-teaching-video-from-filename.pya know/input/wide-smoke-3para.txt --verbose --run-id 20260225-wide-debug --again
```

Single-sentence quick run:

```bash
./run examples/pyash/teaching-video-from-filename.pya know/input/wide-one-sentence.txt --verbose --run-id 20260225-quick-debug --again
```

## Remediation checklist

- Declare a realistic `resourceRequest.vramRequiredMb` for jobs that need
  additional model capacity.
- Inspect `/capacity/preview` before a large run when residency is uncertain.
- Keep automatic discharge limited to registered providers with a safe hook and
  verified idle state; do not add generic process-kill logic. The idle reaper
  is unconditional idle-residency cleanup, separate from demand-driven
  capacity reclamation.
- Keep explicit Pyash discharge stages available at intended refinery
  boundaries.
- Keep stage discharges outside inner per-item loops unless intentional.
- Increase mind runner request timeout if premature abort fallback is occurring.
