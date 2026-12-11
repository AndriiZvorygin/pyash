# GPU Housekeeper Architecture (Reference)

Purpose: describe the current Pyash GPU duty queue and `gpu-housekeeper` runtime architecture, plus the intended direction for residency-aware multi-host routing. This document is reference guidance, not a frozen protocol spec.

## 1. Current Shape

Pyash separates GPU work into two layers:

1. local durable queue and handle tracking in the Pyash world,
2. remote GPU runtime management in `gpu-housekeeper`.

The local Pyash process does not run GPU-heavy jobs directly. It enqueues a GPU duty envelope, waits on a durable handle, and lets `command/gpu_worker.mjs` submit the work to a configured housekeeper.

The housekeeper owns host-local GPU runtime control:

- inspect runtime containers,
- start/restart/discharge managed runtimes,
- admit execution per physical device,
- serialize default runtimes while allowing explicitly safe shared runtimes,
- execute real Ollama, ComfyUI, KataGo, and managed VLIW jobs,
- expose job status and results over HTTP.

The Rust VLIW interpreter is an independent GPU runtime service. Housekeeper
continues to own GPU admission, queue durability, federation, and runtime
lifecycle; it forwards only validated canonical PyAC packs to the service.
Changing VLIW interpreter or shader code rebuilds/recreates that service, not
the Housekeeper process or other GPU runtimes.

It should not duplicate the durable queue. The Pyash holding spool is the
system of record for queued duties and final handles; housekeeper job state is
only a transient execution projection used by the worker while a submitted job
is running or has just completed.

## 2. Main Components

### 2.1 Pyash GPU Duty Queue

GPU duties live under the normal world holding layout, using `world/holding/gpu/`.

The public Pyash surface includes:

- `vyah start` to enqueue work and return a handle,
- `vyah status` to read handle state,
- `vyah await` to wait for terminal success/fail.

GPU envelopes carry routing and residency fields, including:

- `gpuId`,
- `hostId`,
- `deviceId`,
- `serviceName`,
- `residencyName`,
- `residencyRequired`,
- `beginRequired`,
- `dischargeAllowed`,
- optional `dependsOnHandles`,
- `jobSpec`.

In the current implementation, `serviceName` maps to the housekeeper runtime, such as `ollama`, `comfyui`, or `katago`. `residencyName` is the profile/model/workflow that should stay warm when possible.

### 2.2 Local GPU Worker

`command/gpu_worker.mjs` is the bridge from durable local queue state to a remote housekeeper.

It:

1. loads Pyash config,
2. resolves `PYA_GPU_HOUSEKEEPER_URL` or `gpu housekeeper url`,
3. claims ready GPU envelopes through bounded worker slots,
4. acquires a dispatch lease for each claimed duty,
5. submits the jobs to the housekeeper,
6. polls `/job/<remoteJobId>`,
7. writes terminal handle status back to Pyash holding,
8. acks success/fail in the durable queue.

The worker reads the entry Housekeeper's snapshot and uses its local device
slots plus its configured federation peers to set bounded coordinator fan-out.
Each configured peer contributes one dispatch slot; the worker does not probe
peers itself. It refreshes the topology every minute and retries failed
discovery after five seconds. A single worker therefore dispatches up to the
entry Housekeeper's declared host/device capacity (with a 64-slot safety
ceiling), rather than using a fixed default of two. `PYA_GPU_WORKER_CONCURRENCY`
remains an explicit override. This controls dispatch fan-out, not permission to
overlap unsafe work on one GPU: Housekeeper remains authoritative for
host/device admission and routes independent duties to available devices.

The worker talks to one configured entry housekeeper URL at a time; the entry
housekeeper performs the peer selection rather than making the worker a second
multi-host scheduler.

#### Runtime claim recovery

The worker also performs a lightweight GPU queue garbage-collection pass once
per minute. A claim in `world/holding/gpu/runtime/` older than one hour is
protected when its dispatch or physical lease is still heartbeating. Otherwise
the claim is treated as abandoned: its handle is marked `fail`, the runtime
file moves to `produce/fail`, and any stale matching lease is released. A claim
whose handle is already terminal success is moved to `produce/success` instead.
This keeps an interrupted worker from blocking the queue while avoiding an
automatic replay while a known remote job is still available. If polling
returns `404` because a Housekeeper restarted before durable job records were
deployed, the worker resubmits the same durable envelope a bounded number of
times. The stale age can be tuned with `PYA_GPU_RUNTIME_STALE_MS` when an
unusually long-running job needs a larger recovery window.

### 2.3 GPU Housekeeper

`container/gpu-housekeeper/service/server.py` exposes the remote HTTP surface:

- `GET /health`
- `GET /snapshot`
- `GET /queue`
- `GET /runtime`
- `GET /runtime/<runtimeName>`
- `GET /runtime/ollama/models`
- `GET /runtime/strata/models`
- `GET /runtime/strata/context`
- `POST /runtime/strata/context` (allowlisted launch-context update under the exclusive GPU gate)
- `POST /capacity/preview`
- `POST /capacity/prepare` (Strata pre-load admission and idle-runtime handoff)
- `POST /submit`
- `POST /submit-pyac` (authenticated raw VLIW pack upload)
- `GET /job/<remoteJobId>`
- `POST /discharge`
- `POST /runtime/begin`
- `POST /runtime/stop`
- `POST /runtime/restart`

`world/holding/gpu/` remains the durable duty queue and source of truth for
unclaimed work. Once `/submit` accepts a duty, the Housekeeper atomically
records its execution envelope and state as a `.pya` file beneath
`GPU_HOUSEKEEPER_PYA_DIR/jobs/` before acknowledging it. On restart, queued
jobs are restored and interrupted local running jobs return to `queued`, then
resume with the same `remoteJobId`; forwarded job references and terminal
results are restored for polling as well. Replayed submissions are deduplicated
by `handleId` and matching job content, returning the original remote ID;
reusing a handle for different content is rejected. This durable execution journal lets
the Housekeeper restart without requiring its accepted queue to drain, while
the caller-side holding spool remains authoritative for the duty itself.
`/submit` admits work through a gate for its physical device, and
`/job/<remoteJobId>` exposes status so `gpu_worker` can copy the final result
back into the Pyash handle. Default
runtimes are exclusive per device. A runtime may set `concurrencySafe` in the
host-local runtime registry to opt into shared same-device execution; that
choice is still subject to its declared VRAM request and live capacity checks.
Housekeeper snapshots advertise protocol capabilities; model provisioning is
forwarded only to peers that advertise `ollamaModelProvisioning`, so an older
peer cannot receive an unsupported `ollama-ensure-model` job.
Different physical devices can execute concurrently without sharing a gate.

The VLIW client uses `/submit-pyac`: the request body is two consecutive
PyAC-framed packs (a Pyash authentication sentence and the executable pack),
not JSON or Base64. Configure the same machine-local shared key on every
federated Housekeeper in `configure/secret.pya`:

```text
exists su name gpu authentication key ob text "<shared-secret>" be text ya
```

The GPU Housekeeper container receives that directory read-only at
`/run/pyash/configure`; the image does not contain the key. A receiver
validates identity, pack digest, and HMAC before persisting the job pack and
admitting it to the durable queue. Peer forwarding preserves the signed bytes
so the destination verifies them independently. The Housekeeper then sends
the raw pack to the resident Rust VLIW runtime at `/v1/execute-pack`. Existing
JSON `/submit` and `/v1/execute` interfaces remain for other runtimes and
previously accepted jobs.

`/queue` lists queued and running jobs with `source` metadata and the selected
`executionHostId` and `deviceId`; `/job/<id>` includes the same source record,
assigned device, Pyash handle, and runtime/profile. Device assignments are
preserved when a job is forwarded to a peer, so the receiving host queues it on
the GPU whose capacity was previewed by the origin. `source.hostId` and
`source.workerId` are reported
by the submitting worker; `source.username` is the submitting OS account, and
`source.peerAddress` is the TCP peer address observed by the first housekeeper.
The username defaults to the current OS account and can be explicitly set with
`PYA_GPU_USERNAME`. The source record is preserved when a job is federated.
`route.originHostId` describes the housekeeper federation route, not the
submitting Pyash host. Source identity is diagnostic metadata, not an
authentication claim. For compatibility, `queueDepth` retains its existing
running-job count; `queuedCount` and `runningCount` provide explicit counts.
In `/queue`, those counts include visible forwarded proxy jobs; the additive
`localQueuedCount` and `localRunningCount` fields isolate work consuming this
host's capacity. `/snapshot` reports local counts in `queuedCount` and
`runningCount`. The soft cap compares against the local queued count.

`GPU_HOUSEKEEPER_SOFT_QUEUE_CAP` defaults to 500 waiting local jobs per host.
This is an observational threshold only: it never rejects a submission or
changes route eligibility. `/queue` and `/snapshot` expose the current local
queued/running counts, cap, and `queueOverSoftCap`; crossing the threshold logs
one warning until the queue returns below it. `queueMetrics` aggregates the
latest 500 submitted/started/finished transition samples and reports average,
p95, peak, and over-cap sample counts. These are event samples, not a
time-weighted queue average.

Completed calls are stored as `.pya` observations beneath the configured
`GPU_HOUSEKEEPER_PYA_DIR`, capped at 500 call and 500 queue observations per
host. `/snapshot` exposes rolling per-runtime/model/job-kind `modelCallEstimates`
with successful-call average duration, generation tokens/second, and
sample/failure counts. Ollama generation throughput is calculated from
`eval_count / eval_duration`, so prompt processing, model loading, and
Housekeeper queue time do not distort the generation rate. Execution duration
covers runtime job execution after the device gate is acquired; time waiting
for that gate is represented separately by queue transitions.

Routing considers only immediately executable candidates when any exist.
For the same runtime/model/job kind, it first compares live generation
throughput when every candidate has at least three successful throughput
samples. Otherwise, an exact-model configured throughput prior is used; for
other models, configured host priority is used. These performance rankings
precede warmth/capacity score, while capacity eligibility, GPU residency
guards, and device admission remain authoritative. A busy host is not selected
over an idle host, allowing successive jobs to spread concurrently to the next
fastest available machines. If no peer has an immediate slot, the existing
local durable-queue behavior remains unchanged. The selected policy and
candidate diagnostics are included in job route metadata.

Strata automatically publishes `qwen4` as a host-local logical alias when its
configured model ID begins with `qwen4`. Additional aliases can be set through
`GPU_HOUSEKEEPER_STRATA_MODEL_ALIASES`, a JSON object mapping stable request
names to exact model IDs. The same alias can resolve to different exact IDs on
different hosts. Route discovery advertises those mappings, excludes hosts
whose alias does not match their configured Strata model, and forwards the
concrete ID to the selected host. The logical request name remains the
throughput identity, so measurements can be compared across quant variants
without confusing the runtime's exact model ID. Exact model requests keep
their existing behavior.

Each host reads its calibration from `routing.pya` in the configured
`GPU_HOUSEKEEPER_PYA_DIR`, alongside the other Pyash state artifacts:

```text
su name gpu housekeeper routing configuration be json map def
su name schema version ob num 1 ya
su name route priority ob num 300 ya
su name throughput prior model ob text "qwen3.5:9b" ya
su name throughput prior tokens per second ob num 104.5806 ya
prah
```

The current fleet is calibrated with the warm `qwen3.5:9b` Housekeeper
benchmark: Mriczo RTX 3090 `104.5806` tokens/s (priority `300`), Mac Studio
`61.1725` tokens/s (priority `200`), and SWAC RTX 3060 `43.2859` tokens/s
(priority `100`). These are fallback priors, not claims that every model scales
identically; three or more live same-model observations supersede them. Re-run
the same warm benchmark after material driver, model, or power-limit changes
and update each host's `routing.pya`.

The default managed runtimes are:

- `ollama`
- `comfyui`
- `katago`
- `huggingface` (the Criterion sequence-to-sequence service)
- `strata` when `GPU_HOUSEKEEPER_STRATA_RUNTIME_URL` is configured
- `vliw` through the standalone Rust VLIW HTTP service

Runtime configuration can be overridden with `GPU_HOUSEKEEPER_RUNTIME_REGISTRY`.

The runtime registry is also the safety boundary for automatic memory
reclamation. A runtime being present in the registry means that the
housekeeper is allowed to inspect and manage its configured container; it does
not mean that the housekeeper may terminate arbitrary host processes. A
background idle reaper checks every 30 seconds by default and discharges
registered resident runtimes once their provider-specific idle probe has
exceeded `GPU_HOUSEKEEPER_IDLE_GRACE_SEC` (300 seconds by default). It takes the
device's exclusive execution gate and rechecks activity and residency before
using an existing provider hook. Queued jobs do not count as provider activity;
jobs actually executing do. ComfyUI uses its empty-queue probe and `/interrupt`,
queue-clear, and `/free` hooks. Ollama uses recent container inference access
logs and Housekeeper execution state; discharge sends `keep_alive: 0` and
verifies `/api/ps` is empty. Unknown activity, failed telemetry, and managed
runtimes without a safe hook remain untouched. The Strata pre-load hook requests admission through
`/capacity/prepare`, which takes the device gate and performs capacity checks
before Strata allocates model VRAM. For reverse handoff, the optional Strata
runtime entry queries its status through a short-lived host-network helper
container; Strata remains loopback-bound. It is eligible for discharge only
after its configured idle grace and with zero in-flight requests. Discharge
uses Strata's `/v1/unload`, verifies `loaded:false`, and then rechecks actual
free VRAM before the requesting runtime proceeds. Missing status, activity,
authentication, or unload confirmation fails closed.

### Rust VLIW runtime service

The `vliw` Housekeeper runtime forwards only protocol-v1
`pyac-pack-execute` requests to `pyac-vliw-runtime` over the private Docker
network. The Rust HTTP service validates the envelope and PyAC pack, then
invokes the existing Rust/WGPU worker and returns its typed result. Housekeeper
performs GPU capacity admission before starting the service or sending a pack.
The service is started on demand and stopped after the normal 300-second idle
grace; an executing VLIW job prevents idle discharge.

Runtime maintenance pauses only local VLIW dispatch. Active VLIW duties drain;
new and capacity-waiting VLIW duties stay in the durable Housekeeper queue.
Other runtimes continue to be admitted. `/runtime/begin` resumes the held VLIW
queue after health is confirmed, while `/runtime/stop` leaves it held until a
begin request. The standalone update helper uses this contract to rebuild and
recreate only the VLIW container. The one-time Housekeeper deployment installs
the route, but subsequent VLIW interpreter updates do not rebuild or restart
Housekeeper. See
[`container/pyac-vliw-runtime/README.md`](../../container/pyac-vliw-runtime/README.md)
for the service API and rollout sequence.

## 3. Runtime Behavior

### 3.1 Ollama

Ollama jobs use:

- `ollama-generate`
- `ollama-chat`

Before execution, the housekeeper:

1. checks the `ollama` container status,
2. starts it if stopped,
3. restarts it if GPU is expected but not observed,
4. checks model placement through `/api/ps` and counts a model as warm only when at least 99% of its reported size is resident in GPU VRAM,
5. discharges non-target warm models with `keep_alive: 0`,
6. runs the requested model with default `keep_alive: 300` while polling GPU residency,
7. restarts Ollama and fails the job if the target model is CPU-only, materially partial-offloaded, or never becomes observable in GPU VRAM.

An idle-time watchdog also checks `/api/ps` every five minutes by default while
the Ollama runtime is running. If it finds a loaded model below the GPU
residency threshold, it restarts the Ollama container and records the reason in
the profile state. Tune this interval with
`GPU_HOUSEKEEPER_OLLAMA_GPU_WATCHDOG_INTERVAL_SEC`.

During an active inference, the separate GPU residency guard continues polling
at one-second intervals by default. It restarts Ollama and fails that request
immediately if the model is CPU-only or materially partial-offloaded.

This is an active placement guard, not just a container/device-request check:
the container can see an NVIDIA device while Ollama still selects its CPU
backend. Snapshots advertise `ollamaGpuResidencyGuard` and report
`ollamaRunningModels`; peer routing refuses older peers without that guard and
peers whose requested model is resident on CPU. A running peer no longer gets
a route-score bonus over an available local GPU. The defaults can be tuned
with `GPU_HOUSEKEEPER_OLLAMA_GPU_STARTUP_GRACE_SEC` (60 seconds),
`GPU_HOUSEKEEPER_OLLAMA_GPU_GUARD_POLL_SEC` (1 second), and
`GPU_HOUSEKEEPER_OLLAMA_MIN_GPU_MODEL_FRACTION` (0.99).

Ollama's CUDA runtime must also match the actual host driver. Keep a supported
host driver fixed and deploy a compatible runtime profile when an upstream
image raises its minimum; for example, swac's RTX 3060 uses the documented
[CUDA 12.2 / sm_86 profile](../../ops/ollama/swac-rtx3060-cuda122/README.md).

Ollama model availability is exposed separately from model execution. An
explicit `ollama-ensure-model` job can check an exact provider tag and return
its digest, size and model metadata through the same queue, device gate and
runtime lifecycle. It does not pull by default. Pulling is an explicit
host-opted-in operation requiring `GPU_HOUSEKEEPER_ALLOW_MODEL_PULL=true` and
either an exact-tag allowlist or `GPU_HOUSEKEEPER_MODEL_ALLOWLIST=*`. A pull
request declares VRAM admission and either `modelSizeEstimateMb` or the legacy
absolute `diskRequiredMb`. For a size estimate, Housekeeper requires the
estimate plus 25% headroom (at least 1 GiB); it also requires 2 GiB available
RAM by default, unless the request raises that floor with `ramRequiredMb`.
The host checks free space on the Ollama model-store filesystem before
pulling. The Housekeeper starts the registered Ollama runtime when needed and
uses Ollama's own `/api/pull`; Criterion or a Pyash caller never copies model
files between hosts or manages model residency itself. Set `targetHostId` to a
configured local or peer host to pin installation there; the entry Housekeeper
validates the target and routes only to that host. Without it, the entry
Housekeeper applies its normal federation routing. A missing model therefore produces a
structured `not-installed` or `not-authorized` result instead of an implicit
download.

The model catalog is queried from Ollama `/api/tags` and is available at
`GET /runtime/ollama/models` and in `/snapshot`. Matching is exact, including
provider tags containing colons, slashes and quantization suffixes. A normal
generation request with `keep_alive: 0` also clears the housekeeper's warm
residency flag, so its snapshot does not claim that a discharged model remains
loaded.

This is the first real GPU-managed mind path for non-streaming Pyash Ollama calls.

### 3.2 Hugging Face Criterion

Criterion's fine-tuned sequence-to-sequence lane uses the same durable GPU duty
queue and housekeeper lock. `huggingface-generate` jobs are sent to the
`criterion-huggingface` container, which keeps one requested Transformers model
warm and exposes a small `/generate` endpoint. Criterion remains responsible
for sample checkpoints, scoring and reports; the container only performs model
inference. Lead-3 is deterministic CPU work and does not use this runtime.

### 3.3 ComfyUI

ComfyUI jobs use:

- `comfyui-draw`
- `comfyui-say`
- `comfyui-hear`
- `comfyui-prompt`

The housekeeper submits a prompt to ComfyUI, polls history, and returns the prompt history result.
For `comfyui-hear`, Pyash carries the bounded audio input as part of the queued
job. The housekeeper performs the provider upload from its own network before
submitting the prompt, so reporter hosts do not upload directly to the remote
ComfyUI port.

### 3.4 KataGo

KataGo jobs use:

- `katago-analyze`
- `katago-begin`
- `katago-discharge`
- `katago-restart`
- `katago-status`

KataGo analysis accepts an already-normalized query. Pyash helper code converts SGF points into KataGo board coordinates before enqueueing.

KataGo is currently deployed as a managed container on `mriczo`. The housekeeper runs it with `APPIMAGE_EXTRACT_AND_RUN=1` so the KataGo AppImage works without FUSE inside the container.

### 3.5 Demand-driven residency reclamation

Jobs may declare an optional memory request in their `jobSpec`:

```json
{
  "kind": "ollama-generate",
  "resourceRequest": {
    "vramRequiredMb": 22000,
    "deviceId": "gpu0"
  },
  "payload": {
    "model": "qwen3.5:9b",
    "prompt": "..."
  }
}
```

`gpu-housekeeper` compares that request with live `nvidia-smi` memory data. A
request that already fits is admitted without a provider probe. If it does not
fit, the housekeeper considers only managed runtimes with an explicit safe
discharge hook and a provider-specific idle result. The default idle grace is
300 seconds and can be set with `GPU_HOUSEKEEPER_IDLE_GRACE_SEC`. A background
reaper checks registered runtimes every 30 seconds, releasing idle residency
even without a new request; tune this with
`GPU_HOUSEKEEPER_IDLE_REAPER_INTERVAL_SEC`. ComfyUI is
discharged without stopping its container, using its existing API hooks. The
housekeeper rechecks memory after each successful discharge and fails closed if
the request still does not fit. If capacity is blocked only because a managed
runtime is active or within its idle grace, a queued job remains waiting and
retries capacity admission until the configured job/manager wait deadline;
once the runtime is safely idle, normal discharge and verification proceed.
Unknown activity and unmanaged GPU use remain fail-closed. Its dry-run response also includes candidate
diagnostics when a managed runtime is active, still inside idle grace,
unavailable, or lacks a safe hook, so an operator can distinguish "not yet
reclaimable" from "not managed" without starting a job.

The caller's `dischargeAllowed` envelope field is honored. Setting it to false
prevents reclamation even when a safe idle runtime is available. Jobs without a
VRAM request preserve the existing behavior and do not cause implicit
reclamation. `/capacity/preview` accepts the same runtime/profile/jobSpec shape
and reports the decision, available memory, eligible idle candidates, and skipped
candidate diagnostics without performing a discharge or starting a job.

All reporter text-generation callers resolve the model through
`program/runtime/gpu/text-model.mjs`. The resolver reads the house's
`conduct/runtime.pya` first and falls back to `configure/default.pya`; callers
do not carry separate model literals. Image/vision requests use the separate
`see default mind` setting from the same declarative configuration.

The snapshot also includes GPU compute-process telemetry split into managed
runtime processes and unmanaged processes. This is diagnostic evidence only;
unmanaged processes are never discharged by the housekeeper.

## 4. Configuration

Local Pyash can point at a remote housekeeper using either:

```sh
PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886
```

or a local, git-ignored Pyash config sentence in `configure/secret.pya`:

```pya
exists su name gpu housekeeper url ob text "http://mriczo:18886" be default ya
```

Do not commit host-local URLs or secrets unless they are portable defaults.

New deployments publish the Housekeeper on port `18886`. An already-running
container keeps its existing published port until it is recreated with the
updated Compose configuration. After deployment, verify that:

- `/health` returns `ok`,
- `/runtime` reports `ollama`, `comfyui`, and `katago`,
- `/queue` is empty when idle.

## 5. Current Limitations

The current architecture is intentionally conservative.

Limitations:

- one configured entry housekeeper URL per local worker,
- one active default-runtime job per physical device,
- no per-device runtime containers,
- no per-GPU `CUDA_VISIBLE_DEVICES` assignment per runtime,
- warm residency is tracked lightly as profile state, not as a full scheduling model,
- safe same-device sharing requires explicit runtime registration and is not a
  general guarantee for arbitrary processes.

The entry housekeeper now performs bounded, residency-aware peer routing when
`GPU_HOUSEKEEPER_PEERS` is configured. Pyash still has one durable queue and
one entry URL; the housekeeper may execute locally or forward one hop to a
configured peer. The queue envelope remains the source of truth and does not
become a second distributed queue.

## 6. Residency-Aware Federation

Each GPU machine runs its own housekeeper. A housekeeper may know peers such as:

- `mriczo`
- `swac`
- future GPU hosts

When a local worker claims a Pyash holding duty and submits it, the entry
housekeeper decides whether to:

1. accept and run locally,
2. forward once to a better peer,
3. retain local queue behavior if no peer can execute immediately,
4. reject if neither local nor peer capacity is suitable.

The key scheduling goal is not even load distribution. The key scheduling goal is minimizing residency thrash.

Prefer the host/GPU where the requested runtime and profile are already warm. Avoid unloading useful warm services just to chase short-term utilization.

Cold model loads produce immutable Pyash `gpu runtime loading observation`
`.pya` records in the Housekeeper's persistent data directory. Ollama's
reported `load_duration`, Strata's managed `/v1/load` elapsed time, and the
existing Hugging Face `loadTimeMs` are recorded with host, runtime, model,
optional digest, timestamp, and measurement source. `/snapshot` exposes a
rolling median per host/runtime/model. When otherwise-equivalent immediate
routes have comparable timing observations, the entry Housekeeper prefers the
shorter measured load; missing timing remains unknown and never blocks a route.
For Strata, a live loaded status is paired with the latest durable load
observation to restore the resident model profile after a Housekeeper restart;
timing evidence alone never claims that a model is currently loaded.
Compose persists these records under `container/gpu-housekeeper/service/state`
by default; deployments may set `GPU_HOUSEKEEPER_DATA_DIR` to another durable
host directory.

The record is a small schema-versioned Pyash map, for example:

```pya
su name gpu runtime loading observation be json map def
su name schema version ob num 1 ya
su name observation id ob text "..." ya
su name host id ob text "mriczo" ya
su name runtime name ob text "strata" ya
su name model name ob text "swift-qwen3.8:27b" ya
su name model digest ob text "..." ya
su name loading state ob text "cold" ya
su name loading seconds ob num 42.7 ya
su name load source ob text "strata /v1/load elapsed" ya
su name observed timestamp ob text "2026-10-22T12:00:00Z" ya
prah
```

### 6.1 Forwarding Rule

Forwarding should be at most one hop in v1.

A forwarded request should include a guard such as:

- `forwardDepth`,
- `visitedHosts`,
- or an equivalent no-loop marker.

A peer that receives a forwarded job should either accept it locally or reject it. It should not forward again in v1.

The original housekeeper remains responsible to the caller. If it forwards a job, it should store:

- local job id,
- peer URL/host id,
- peer job id,
- forwarded/running state,
- final reflected result/error.

`GET /job/<id>` on the original housekeeper should transparently reflect the peer job status.

This forwarding state should remain a transient projection. The durable duty
and terminal outcome still belong in Pyash holding, written by `gpu_worker`.
If a future housekeeper directly claims remote Pyash duties, it should use the
same holding spool layout instead of introducing a new persistent queue format.

### 6.2 Suggested Snapshot Fields

Federation needs richer `/snapshot` data.

Useful fields:

- `hostId`,
- `queueDepth`,
- running job count,
- GPU memory totals/free/used,
- runtime statuses,
- warm profiles by runtime,
- known profile residency sizes when available,
- whether the housekeeper accepts forwarded jobs,
- optional soft capacity hints.

### 6.3 Suggested Routing Score

A simple first routing score could be:

```text
+100 exact runtime/profile already warm
+40 runtime container already running
+20 enough free VRAM without eviction
-60 would evict another warm profile
-30 per queued/running job
-20 health degraded
```

The housekeeper chooses the highest-scoring immediately executable target. A
busy local execution slot is skipped when a capable peer is available, so two
hosts can run independent jobs at the same time. If no peer can execute
immediately, the local housekeeper retains the existing queued-job behavior.
Equal scores prefer the local host.

## 7. Dependency-ready dispatch

The GPU duty envelope may carry `dependsOnHandles`. The worker reads each
dependency's durable handle status before claiming the envelope. Only a
successful producer handle makes the consumer ready; queued, running, failed,
missing or malformed producer state leaves it in the input spool. This is a
cheap pre-claim check, so dependency filtering consumes no model turn and does
not increment retry state. A second check after claiming closes the race where
a producer changes while the consumer is being claimed.

This is the execution adapter's projection of the existing Pyash dependency
model. Refinery programs continue to express stage relationships with the
normal `from name ...` and `from ve name ...` sentences; the GPU envelope only
transports the resulting handle prerequisites. A dependent duty cannot jump
ahead of its producer merely because another worker slot is free.

The durable WorkTask roadmap uses its existing machine-readable package
dependencies for the same reason. Its ready set and the GPU queue's ready set
are separate projections over durable Pyash state, not competing schedulers.

## 8. Configuration and operational notes

### IPv6 network allocation and endpoint order

Each Linux host receives its own IPv6 `/64`. The Docker daemon's built-in
`bridge` IPAM range carries that host prefix; `container/gpu-housekeeper/command/begin.sh`
derives the Housekeeper's `/80` using the Kwon-assigned Pyash word
`housekeeper_WORD = 0x49C6` (`nrap`). Thus mriczo's `...:e8c1::/64` yields
`...:e8c1:49c6::/80`, while SWAC's `...:e929::/64` yields
`...:e929:49c6::/80`. The Compose network is dual-stack, retaining automatic
IPv4 allocation while adding the host-specific IPv6 slice.

Federation endpoint alternatives use `|` ordering within a host entry. Put
IPv6 first and a verified IPv4 endpoint second. Housekeeper falls through
only when its read-only peer probe fails; an endpoint that responds with a
capacity or runtime decision remains authoritative. It never retries a job
submission over another endpoint, avoiding duplicate execution after an
ambiguous POST failure. Endpoint order selects the peer transport path and
does not override the throughput-aware host scheduler. Validate each route
from inside the Housekeeper container, since host-level IPv6 reachability
does not guarantee container-network reachability.

Peer configuration is host-local deployment configuration, not durable Pyash
state. The value is a semicolon-separated allowlist of normalized host IDs and
URLs. A peer may have ordered fallback URLs separated by `|`:

```sh
GPU_HOUSEKEEPER_HOST_ID=mriczo
GPU_HOUSEKEEPER_PEERS='swac=http://swac:18886'
GPU_HOUSEKEEPER_ACCEPT_FORWARDED=true
```

The first live pair is configured symmetrically:

```sh
# mriczo
GPU_HOUSEKEEPER_PEERS='swac=http://swac:18886'

# swac
GPU_HOUSEKEEPER_PEERS='mriczo=http://mriczo:18886'
```

Forwarded requests carry `forwardDepth` and `visitedHosts`. A peer executes a
forwarded request locally or rejects it; it never forwards again. Forwarded
job status is reflected through the original `/job/<id>` endpoint, and a peer
failure never triggers an unsafe duplicate submission.

Useful live checks:

```sh
curl -sS http://mriczo:18886/health
curl -sS http://mriczo:18886/runtime
curl -sS http://mriczo:18886/queue
curl -sS http://mriczo:18886/snapshot
```

Start a local worker against configured housekeeper:

```sh
node command/gpu_worker.mjs --world world
```

For independent queued duties, the worker automatically sizes its bounded
coordinator to the reachable GPU devices. Set an override only when needed:

```sh
PYA_GPU_WORKER_CONCURRENCY=4 \
PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886 \
node command/gpu_worker.mjs --world world --once
```

The worker does not need a second queue or a host-specific model scheduler.
Peer housekeepers make the local routing decision from live residency,
capacity, device and execution-slot evidence.

Start with explicit environment:

```sh
PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886 node command/gpu_worker.mjs --world world
```

KataGo lifecycle examples:

```pya
as wo katago be begin do
as wo katago be discharge do
as wo katago be restart do
```

Direct queued KataGo analysis can use `command/katago_runner.mjs`; Pyash mind-style usage can use `katago command mind`.

## 9. Design Preference

The housekeeper should be the federation boundary.

Pyash and `gpu_worker` should not need to know whether a job ran locally on the selected housekeeper or was forwarded to another host. That keeps the durable queue and handle contract stable while allowing housekeepers to grow smarter about residency, capacity, and peer routing.
