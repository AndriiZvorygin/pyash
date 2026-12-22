# GPU Housekeeper

The GPU Housekeeper is Pyash's host-side service for managed GPU runtimes. A
Pyash process records GPU duties in its local durable queue; a long-running
`command/gpu_worker.mjs` submits ready duties to one Housekeeper URL. The
Housekeeper checks device capacity, manages registered runtimes, runs the job,
and returns its result to the worker. In a multi-host deployment, the entry
Housekeeper can route eligible work to configured peer Housekeepers.

This page is the operator guide. For implementation details, see the
[architecture reference](../../documentation/reference/gpu-housekeeper-architecture.md);
for measured NVIDIA admission estimates see the
[VRAM calibration](../../documentation/reference/gpu-housekeeper-vram-calibration.md).

## Choose a deployment

| Host | Setup path | Notes |
| --- | --- | --- |
| Linux with NVIDIA GPU | `service/compose.gpu.yaml` through `command/begin.sh` | Requires Docker's NVIDIA GPU support, the existing Ollama and ComfyUI Docker networks, and an IPv6 prefix on Docker's built-in `bridge` network. |
| Rust PyAC VLIW runtime | [Standalone runtime guide](../pyac-vliw-runtime/README.md) | Separate Rust/WGPU service; Housekeeper remains the scheduler and controls its lifecycle. |
| Apple Silicon macOS | `command/install-macos.sh` | Installs a user-scoped native Ollama and Housekeeper service; Docker and `sudo` are not used. See [Apple Silicon peer](#apple-silicon-peer). |
| Kubernetes-managed runtime | [Kubernetes pilot guide](kubernetes/README.md) | Opt-in runtime integration for the documented K3s pilot. |

The Housekeeper API uses port `18886` by default and is unauthenticated unless
otherwise noted. The OpenAI-compatible `/v1` endpoints require a bearer token
when `GPU_HOUSEKEEPER_OPENAI_API_KEY` is set; other Housekeeper routes remain
unauthenticated. Keep the service on loopback or a trusted private/overlay
network and restrict inbound access with the host firewall. Do not publish it
to the public internet.

## Set up one Linux NVIDIA host

Before starting, verify the host can see its NVIDIA GPU, Docker can pass that
GPU to containers, and the Ollama and ComfyUI Docker networks used by this
Compose profile already exist. The default runtime containers must be present
for Housekeeper to manage them, but they do not need to stay running. The
default networks are `hmas_default` and `comfyui_default`; set the corresponding
network variables if your Compose projects use different names. Docker's built-in
`bridge` network must have an IPv6 IPAM prefix. `command/begin.sh` derives the
Housekeeper subnet from that prefix and stops with an actionable error if
IPv6 is not configured.

Set host-local options in the ignored file
`container/gpu-housekeeper/service/.env`. For example:

```dotenv
GPU_HOUSEKEEPER_HOST_ID=mriczo
GPU_HOUSEKEEPER_OLLAMA_DOCKER_NETWORK=hmas_default
GPU_HOUSEKEEPER_COMFYUI_DOCKER_NETWORK=comfyui_default
```

Use a unique, stable host ID. Keep this file for deployment settings, not
credentials or Pyash secrets. Model pulls are disabled by default; enabling
them requires the explicit allowlist settings described below.

From the repository root, start or refresh the service:

```sh
container/gpu-housekeeper/command/begin.sh
```

Image build steps use the host network so package registries remain reachable
when Docker bridge DNS is unavailable; the running service still uses its
configured Compose networks. The script builds and starts the service, publishes port `18886`, and
persists Housekeeper job and observation records under
`container/gpu-housekeeper/service/state` by default. Set
`GPU_HOUSEKEEPER_DATA_DIR` in `service/.env` to move that host-side state. Check
the service from the host:

```sh
curl -fsS http://127.0.0.1:18886/health
curl -fsS http://127.0.0.1:18886/runtime
curl -fsS http://127.0.0.1:18886/snapshot
curl -fsS http://127.0.0.1:18886/queue
```

`/health` should return an `ok` status. `/runtime` lists registered runtime
health, `/snapshot` reports host and device capacity, and `/queue` shows work
already accepted by this Housekeeper. Stop it with
`container/gpu-housekeeper/command/stop.sh`; its bind-mounted state remains on
the host.

To rebuild or restart without interrupting active work, use the soft restart:

```sh
container/gpu-housekeeper/command/soft-restart.sh
```

It pauses dispatch while continuing to accept and durably queue jobs, waits for
currently running local jobs to finish, then rebuilds/restarts Housekeeper.
Queued jobs resume after startup. If draining times out or the restart fails,
the script resumes dispatch on the still-running service when possible. Set
`GPU_HOUSEKEEPER_DRAIN_TIMEOUT_SEC` to adjust the default one-hour timeout;
`GPU_HOUSEKEEPER_DRAIN_POLL_SEC` controls status polling.

Housekeeper opens its HTTP listener before restoring durable jobs. While the
queue is restoring, `/health` returns `503` with `ready: false`, and `/submit`
returns a retryable `503` with `Retry-After: 2`. Clients retry the same
`handleId`, so startup does not create duplicate jobs. Docker's healthcheck
tracks readiness separately from the container process state. Forwarded JSON
and PyAC submissions retry a peer for three seconds by default, then return a
retryable response to the entry client. The managed Pyash client retries the
same `handleId`, avoiding a long blocked request while the peer starts. Tune
the peer retry with `GPU_HOUSEKEEPER_FORWARD_SUBMIT_RETRY_SECONDS` and its
per-attempt timeout with `GPU_HOUSEKEEPER_FORWARD_SUBMIT_TIMEOUT_MS` in
`service/.env`.

Only queued and running jobs are restored into Housekeeper's active state.
Active records live under `state/jobs/active/`; completed and failed records
remain under `state/jobs/` for debugging and are not loaded during normal
startup. On the first startup after upgrading from the flat layout, Housekeeper
scans existing job records once to migrate active work; it leaves terminal
records in place. Later restarts scan only the active directory. A client that
already has a terminal job ID can still fetch its archived result through
`/job/<id>`, which reads that one record on demand.

## Send Pyash work to the Housekeeper

From the Pyash repository, point the GPU worker at the entry Housekeeper and
keep the worker running while duties are queued:

```sh
export PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886
node command/gpu_worker.mjs --world world
```

The URL may instead be stored in local Pyash configuration as `gpu housekeeper
url`; `PYA_GPU_HOUSEKEEPER_URL` overrides that setting. The worker watches the
selected Pyash world's durable GPU queue. Its `--world` path must match the
world root used by the Pyash program (the repository's default is `world`).

A `.pya` program can enqueue a mind duty under a named handle, then wait for
the result:

```pya
su name sample mind duty ob text "Reply with the word ready." vyah start future be gpu mind do
accordingto text "sample mind duty" during num 120000 vyah await be gpu do
```

Run it with `node command/run_pya_program.mjs path/to/file.pya` in a second
terminal with the same `PYA_GPU_HOUSEKEEPER_URL` setting, or configure the URL
in Pyash. Ensure the selected mind model is already installed; Linux model
pulls are disabled by default. Use
`accordingto text "sample mind duty" vyah status be gpu do` to read its current
handle state. The Pyash handle is the end-to-end result; `/queue` is the
Housekeeper's accepted/executing job view. A duty can stay in Pyash's local
queue until a worker claims it.

The worker can process one batch and exit with `--once`. For normal use, omit
that option so it continues polling. It discovers dispatch slots from the
Housekeeper topology; `PYA_GPU_WORKER_CONCURRENCY` is an optional override for
worker dispatch fan-out. Housekeeper still controls admission on each device.

Jobs may set an integer `priority` in the `/submit` payload; higher values run
first among jobs competing for the same device, equal values follow queue order,
and the default is `0`. Values are clamped to `-100000` through `100000`.
Priority is non-preemptive: a running job finishes normally. A positive-priority
job waiting for capacity keeps its place ahead of lower-priority jobs while
Housekeeper reclaims idle, registered runtimes. To raise an already queued job:

```sh
curl -fsS -X POST http://mriczo:18886/prioritize \
  -H 'Content-Type: application/json' \
  -d '{"remoteJobId":"job-...","priority":1000}'
```

`/queue` and `/job/<id>` report the current priority. This is per-device job
scheduling; `route priority` remains a separate setting for choosing a host.
Forwarded submissions carry this value, and live reprioritization requires the
execution host to run a Housekeeper version with `/prioritize` support.

## Configure multiple GPU hosts

Run one Housekeeper per GPU host and give each a unique `GPU_HOUSEKEEPER_HOST_ID`.
The Pyash worker still uses one entry URL; the entry Housekeeper routes work
to itself or its configured peers. A common layout is a Linux NVIDIA host as
the entry Housekeeper, with additional Linux hosts and an Apple Silicon Mac as
peers.

Federation routes whole jobs across hosts and lets separate devices run jobs
concurrently. Each host keeps its own GPU memory, models, and runtime; the
fleet does not combine VRAM or split one model across machines. A job runs on a
host only when that host has the requested runtime/model and can admit the
work.

### Bring up a remote Linux peer over SSH

Use a named, key-authenticated account on each GPU host; root SSH is not
needed. Before connecting, have an administrator prepare the host's NVIDIA
driver, Docker NVIDIA support, Docker IPv6 bridge prefix, and the Ollama and
ComfyUI networks. The deployment account needs a checkout of the intended
Pyash revision, write access to its host-local `service/.env` and state path,
and permission to run Docker Compose and inspect Docker networks. `begin.sh`
does not install host packages or configure the GPU driver/daemon.

On a remote Linux host, log in and check those permissions before starting the
service:

```sh
ssh gpuadmin@swac
cd /path/to/pyash
id
docker info >/dev/null
docker compose version
nvidia-smi
docker network inspect bridge
docker network inspect hmas_default
docker network inspect comfyui_default
container/gpu-housekeeper/command/begin.sh
```

Replace `gpuadmin` and the checkout path with the account and path for that
host. If Docker commands require `sudo`, either run the deployment through an
authorized administrator account or have the administrator grant the intended
deployment account Docker access. Membership in the `docker` group grants
root-equivalent control of a rootful Docker host. The Housekeeper container
also mounts `/var/run/docker.sock` so it can manage registered runtime
containers; run it only on hosts and networks trusted with that level of
control. Restrict API access at the host firewall as described above.

For Apple Silicon, SSH as the account that should own Ollama, model files, and
the user LaunchAgent, then run the installer from that account's checkout:

```sh
ssh ai@macstudio
cd /path/to/pyash
GPU_HOUSEKEEPER_BIND_HOST=YOUR_TRUSTED_OVERLAY_IP \
  container/gpu-housekeeper/command/install-macos.sh
```

Replace the example SSH account and checkout path for the Mac. The installer
is user-scoped and does not need `sudo`. If no user LaunchAgent domain is
available in a headless session, its detached fallback does not survive a
reboot; see [Apple Silicon peer](#apple-silicon-peer).

1. Install and verify each host independently using its platform instructions
   above. Each peer must be reachable from the entry Housekeeper on its
   Housekeeper port (normally `18886`). Ollama and other runtime ports do not
   need to be exposed to the Pyash worker.
2. On the Linux entry host, add peer IDs and URLs to
   `container/gpu-housekeeper/service/.env`. Entries are separated by
   semicolons:

   ```dotenv
   GPU_HOUSEKEEPER_HOST_ID=mriczo
   GPU_HOUSEKEEPER_PEERS=swac=http://swac:18886;macstudio=http://macstudio:18886
   ```

   For an Apple Silicon peer, bind its Housekeeper to a trusted overlay
   address with `GPU_HOUSEKEEPER_BIND_HOST` when running
   `command/install-macos.sh`. Ollama remains loopback-bound on the Mac. The
   peer URL must resolve and be reachable from the Linux Housekeeper
   container, not only from the Linux host. If IPv6 is used, put literals in
   brackets, for example `macstudio=http://[2001:db8::20]:18886`.
3. Re-run `container/gpu-housekeeper/command/begin.sh` on the Linux host so
   Compose loads the peer configuration. If the Mac's bind address or
   installer settings change, re-run its installer as described in the
   [Apple Silicon section](#apple-silicon-peer).
4. Verify each peer from the entry Housekeeper container, then inspect
   `federation.peerHealth` in `/snapshot`:

   ```sh
   docker exec gpu-housekeeper python3 -c 'import urllib.request; print(urllib.request.urlopen("http://swac:18886/health", timeout=5).read().decode())'
   curl -fsS http://127.0.0.1:18886/snapshot
   ```

   Replace the example URL with each configured peer URL. A host-level `curl`
   alone does not prove the container can resolve or route to that peer.
5. Point each Pyash worker at the entry Housekeeper URL, for example
   `PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886`; do not configure the worker
   with a separate URL per GPU host.

Routing is capacity- and runtime-aware, not round-robin. The Housekeeper skips
busy or ineligible hosts when another peer can run immediately. If no peer can
start now but the entry host is eligible, it keeps the accepted job queued
there. A peer whose capacity preview says `waitForCapacity: true` is also a
valid deferred route when `dischargeAllowed` is true; the accepted job waits in
that peer's queue for safe capacity recovery. If no host supports the request,
the Housekeeper reports that no route is available.
Live throughput
samples for the same model and job kind, plus matching routing priors, rank
eligible hosts. See
[throughput-aware routing](#throughput-aware-routing) for the host-local
`routing.pya` calibration. Peer health uses a circuit breaker; its failure
count and cooldown are configurable with `GPU_HOUSEKEEPER_PEER_FAILURE_LIMIT`
and `GPU_HOUSEKEEPER_PEER_COOLDOWN_SEC`.

### Request latency and conversation-cache affinity

The entry Housekeeper refreshes peer capacity probes in the background. It
uses a recent result immediately, serves a result up to five seconds old while
refreshing it, and bounds a new probe's wait to 75 ms. If no route is currently
known, `/submit` responds with retryable HTTP `503` and `Retry-After: 1`;
managed Pyash clients retry with the same `handleId`, so a lost response does
not create a duplicate job. The peer timeout applies to the background probe
and no longer determines the normal submission delay.

`/submit` accepts an optional `sessionAffinityKey`. Housekeeper hashes it with
the runtime and profile, keeps the host assignment in a bounded 24-hour LRU,
and forwards only the hash to the selected host. Later turns stay on the host
that owns the conversation's model-side KV prefix, including when that host
must queue the request. If the owner is temporarily unavailable, Housekeeper
can route to another eligible host. A request without an affinity key keeps
the ordinary capacity-aware route. Pyash mind calls derive the key from the
mind name and source session identity. The bounded host map is checkpointed to
`state/session-affinity.pya`, so a Housekeeper restart does not forget session
placement while the serving process keeps its conversation cache.

Logical `qwen4` pool jobs are the exception: session affinity and preferred
residence do not pin their execution host. They use the highest-ranked
immediately available host, and when all eligible hosts are busy they queue on
the host with the smallest queued-plus-running depth. The submitted transcript
is forwarded with the job, so Qwen4 turns may execute on different hosts and
variants. `qwen4` is a logical routing alias, not one specific model tag or
quantization. Housekeeper resolves it to the selected host's configured exact
Strata model and rewrites the provider-facing tag; host-specific variants are
intentional, including during the >60-second queued-job rehome.

### Preferred residence

Any session or mind can declare a preferred host. Housekeeper reads the
`gpu housekeeper residence` map from `configure/secret.pya` (in the container,
`GPU_HOUSEKEEPER_SECRET_PYA_PATH`, default `/run/pyash/configure/secret.pya`):

```
su name gpu housekeeper residence be map def
  su name <sessionAffinityKey> ob text "<hostId>" ya
prah
```

Keys are the `sessionAffinityKey` values clients send (for the DSH GPU
Housekeeper plugin, the DSH session id); values are target host ids. When a
session routes to its preferred residence and that host can serve the request
immediately, Housekeeper selects it (selection policy `preferred-residence`)
and forwards to the peer when the residence is a different host. When the
preferred residence is busy, quarantined, or cannot serve the request
immediately, the session falls back to ordinary capacity-aware routing to any
available host. The map is re-read when the file changes, and the resolved
settings appear under `routingMetrics.preferredResidences`.

### Queue-wait latency guideline

A Strata job that stays queued longer than the maximum queue-wait budget is
rehomed to another host that can serve it sooner. Warming a cold Strata model
takes about 30 seconds, so a job that has already waited more than a minute is
faster on an idle peer than continuing to wait. A background sweep (every
`GPU_HOUSEKEEPER_LATENCY_GUIDELINE_INTERVAL_SEC`, default 5 seconds) checks
queued Strata jobs whose wait exceeds `GPU_HOUSEKEEPER_MAX_QUEUE_WAIT_SEC`
(default 60 seconds), picks an immediately available peer — or a cold peer
whose estimated load still fits the budget — and hands the job over gracefully
through the normal forwarding machinery: the job keeps the same remote id and
clients keep waiting on it while the peer executes it. If the handoff fails the
job keeps waiting locally. Running jobs are never rehomed, and counters appear
under `routingMetrics.latencyGuideline`.

Managed clients wait on `GET /job/<id>/wait?timeoutMs=20000`; Housekeeper wakes
them when a job changes instead of making repeated half-second status
requests. They retry transient transport errors while waiting on the same job.
Older peers that return `404` for this endpoint continue to use status polling.
Job responses include `timings.routeMs`,
`timings.queueWaitMs`, and `timings.runtimeMs` when those measurements are
available.

For incremental `strata-chat`, `ollama-chat` or `ollama-generate` output, set
`jobSpec.payload.stream` to `true` and call
`GET /job/<id>/wait?timeoutMs=20000&after=0`. Each response can include
`chunks`, an array of OpenAI chat-completion events for Strata or native
Ollama events for Ollama. Advance `after`
by the number of events consumed (not the number of tokens or characters).
Repeat until terminal status, including when a wait times out with no events.
The entry host relays the cursor to the executing peer. Ordinary waits without
`after` still wait for completion. Only the last 4,096 events of a running job
are replayable in memory. On completion, reconcile any missing suffix against
`result`, the authoritative full response. Older hosts and runtimes that return
only JSON may supply the entire answer this way. Do not infer GPU decode speed
from the time it takes to deliver a batch or replay a completed answer.

Image-bearing `strata-chat` jobs route only to hosts whose Strata `/v1/status`
reports `vision.enabled` and `vision.available` as true. The resulting per-host
`visionAvailable` field is included in `/runtime` and `/snapshot`; a missing or
unknown capability is treated as unsupported. This keeps text-only GPU hosts
eligible for text while avoiding intermittent image errors. If no vision-ready
host has capacity, submission fails/retries instead of sending the image to a
text-only engine. The worker host reports the same capability from its local
Strata status.

`/snapshot` exposes `routingMetrics` with peer-cache hits, deferred probes,
active session assignments, and rolling p50/p95 route, queue, and runtime
latencies. `modelCallEstimates` includes `cachedPromptShare` when the serving
runtime reports cached prompt tokens in its response usage. Strata's own
`/metrics` `conversation_cache` counters are sampled in a background thread
and appear as `strataConversationCache`; snapshot requests never wait for that
Strata request. The sample interval defaults to 15 seconds and can be set with
`GPU_HOUSEKEEPER_STRATA_METRICS_INTERVAL_SEC` (5–60 seconds).

Strata readiness is sampled in the background once per second. Admission uses
a warm status sample up to two seconds old and may use a sample up to five
seconds old while a refresh runs; job execution still checks readiness before
loading or sending a request. Disk-backed load and call estimates share a
five-second snapshot, with new model-load observations invalidating it.

For an inventory check:

```sh
curl -fsS http://mriczo:18886/snapshot | jq '{routingMetrics, strataConversationCache, modelCallEstimates}'
```

Conversation slots are owned by Strata, not Housekeeper. Mriczo's Qwen4
instance has a 12 GiB cache with four slots. SWAC's Qwen4 Compact `.strata`
build runs on `strata-q4-lite` 0.1.77, whose current serving path does not
support multi-conversation RAM parking: its metrics report the cache disabled,
and its launch log says the prompt-cache and slot flags are omitted. Consecutive
turns for the same active chat can still reuse its live prefix, but alternating
between chats on SWAC can force a re-prefill when returning to an earlier chat.
Use `strataConversationCache` to check actual cache support and watch parks,
restores, evictions, and bytes on each host; a config flag alone does not prove
that the engine applied it.

Keep the peer list on each Housekeeper that will act as an entry point. In the
usual single-entry layout, remote peers do not need a reciprocal list unless
they will also receive worker submissions that should route onward. For
host-specific IPv6 allocation and ordered endpoint fallback, see
[Host-specific Docker IPv6 and peer routing](#host-specific-docker-ipv6-and-peer-routing).

## Inspect host features and installed models

Query each Housekeeper directly to build the fleet inventory. The endpoints
are local to the addressed host; the entry host's model catalog is not a
combined catalog for all peers:

```sh
curl -fsS http://swac:18886/runtime
curl -fsS http://swac:18886/runtime/ollama/models
curl -fsS http://swac:18886/snapshot
curl -fsS http://macstudio:18886/runtime/strata/models
```

`/runtime` shows which registered runtimes are available on that host and
their current status. `/runtime/ollama/models` lists the exact installed tags,
digests, sizes, and Ollama metadata such as parameter size, quantization,
family, and context length. `/runtime/strata/models` lists the Strata catalog
when Strata is configured. `/snapshot` adds accelerator type and memory,
loaded model residency, model load/call observations, execution slots, peer
health, and Housekeeper protocol capabilities. Run the catalog request on
each host to see which exact model tags are installed where.

Ollama's catalog metadata describes the package and quantization; it does not
score answer quality or certify vision, tool-call, or other task behavior.
Use the model documentation and a task-matched Criterion evaluation for
those decisions.

The available managed job features depend on each host's runtime registry:

| Runtime | Managed jobs | How to confirm availability |
| --- | --- | --- |
| `ollama` | Text generation and chat, including Pyash mind requests | `/runtime` reports the runtime; `/runtime/ollama/models` lists installed tags. |
| `comfyui` | Image drawing and configured audio/prompt workflows | Check the ComfyUI entry in `/runtime`; its workflows are deployment-specific. |
| `katago` | Go analysis and runtime lifecycle operations | Check the KataGo entry in `/runtime`. |
| `huggingface` | The configured Criterion sequence-to-sequence service | Check the Hugging Face entry in `/runtime`. |
| `strata` | Strata chat/model work on a configured Strata host | Check `/runtime` and `/runtime/strata/models`. |
| `llama.cpp` | OpenAI-compatible chat requests to a configured llama-server | Check `/runtime` and `/runtime/llama.cpp/models`. |
| `qwen4_fast` | Qwen4 Fast OpenAI-compatible chat with Housekeeper-managed GPU admission and container lifecycle | Check `/runtime/qwen4_fast` and `/runtime/qwen4_fast/models`. |
| `vliw` | Canonical `pyac-pack-execute` jobs through the Rust/WGPU service | `/runtime/vliw` must report `runtimeMode: rust-vliw-http` and protocol v1. |
| Kubernetes-managed Ollama | Ollama jobs through the opt-in Kubernetes runtime profile | `/snapshot` reports `capabilities.kubernetesRuntimeControl`; `/runtime` shows `runtimeMode`. |

Treat runtime status and an installed model tag as separate checks: the
runtime may be configured but stopped, and a model may be installed on one
host but absent from another. Housekeeper does not copy weights between hosts
or silently pull missing models. Model pulls are explicit, require host-side
authorization, and can be pinned to a host with `targetHostId`; see
[model installation and provisioning](#model-installation-and-provisioning).

### Logical model names across hosts

Housekeeper automatically publishes the logical alias `qwen4` on any Strata
host whose configured model ID starts with `qwen4`. `qwen4` names the logical
route, not a particular quantization or exact model tag: each host resolves the
same alias to its own exact model ID, so the RTX 3090's hyphenated ID and the
Mac's underscore variant can be called through one stable name.

For this deployment, `qwen4` is the only cross-host logical alias. All other
Strata requests use exact model IDs and are not remapped to another model.

Optional extra Strata nicknames can be configured through this environment
variable in the Linux Housekeeper's `.env` or when running the macOS installer:

```sh
GPU_HOUSEKEEPER_STRATA_MODEL_ALIASES='{"qwen4-coder":"qwen4-35b-a3b-ud-iq4-xs"}'
```

Unlike `qwen4`, extra nicknames do not form a cross-host variant pool: peers
must resolve them to the same exact model ID. A stale or mismatched mapping is
excluded. The current deployment has no extra nicknames; aliases appear in
`/runtime/strata`, the Housekeeper snapshot, and the Strata model catalog used
by Pyash model selection.

Submit `profileName: "qwen4"` with `runtimeName: "strata"` and use `qwen4` as
the payload's `model` (or omit the payload model). Housekeeper selects among
hosts that declare that alias, then substitutes the selected host's exact
model ID before calling Strata. The logical name is retained in routing and
throughput observations, so speed data from different exact variants can be
compared under the same requested alias. Exact model IDs remain supported for
requests that need a particular variant. No model weights are copied or
downloaded by alias routing.

Pyash sends logical `qwen4` requests with a 10,000 MiB base VRAM request so the
12 GiB SWAC GPU remains eligible. Each host applies its configured Strata
minimum on top of that base (20,000 MiB on mriczo and 45,000 MiB on MacStudio).
Set `PYA_QWEN4_VRAM_REQUIRED_MB` only when the logical model needs a different
shared baseline; keep it within the smallest GPU's total memory.

### llama.cpp server

Set `GPU_HOUSEKEEPER_LLAMACPP_RUNTIME_URL` to the llama-server base URL to
register the runtime. On Linux, Housekeeper reaches host-loopback endpoints
through its host-network helper. When `containerName` is set and the runtime
shares a Compose network with Housekeeper, use its internal DNS name and do not
publish its API port on the host. The server must implement `/health`,
`/v1/models`, and OpenAI Chat Completions. `/runtime/llama.cpp/models` reports
its model IDs. Set `GPU_HOUSEKEEPER_LLAMACPP_API_KEY` only when the server
requires bearer auth.

For lifecycle control, set `GPU_HOUSEKEEPER_LLAMACPP_CONTAINER` to a Docker
container name; Housekeeper can then start it and stop it after the safe idle
grace. A host process managed outside Docker remains queryable and GPU-admitted,
but Housekeeper will not stop it. Configure llama-server's GPU offload, such as
`--n-gpu-layers`, when starting it. Chat jobs must declare an explicit
`resourceRequest.vramRequiredMb`; Pyash uses `PYA_LLAMACPP_VRAM_REQUIRED_MB`
for that value.

Housekeeper can also own a native server process with
`GPU_HOUSEKEEPER_LLAMACPP_COMMAND` and `GPU_HOUSEKEEPER_LLAMACPP_ARGS`, where
the latter is a JSON array of `llama-server` arguments. The executable, model,
and accelerator libraries must be available inside the Housekeeper container;
in this mode its runtime URL should be `http://127.0.0.1:8082`. Leave the
command unset to connect to an independently managed server.

The Mriczo Swift replacement is the clean stock
[JakeATX Qwen4 ATX 24 GB 4.6 bpw GGUF](https://huggingface.co/jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF),
based on [UkisAI Swift Qwen4](https://huggingface.co/ukisai/Swift-Qwen4-35B-A3B).
It requires llamAmpere v0.8.2.2 or newer and uses the shared Qwen4 PLE table;
the BF16 vision projector is mounted to preserve image/video support.

### OpenAI-compatible Housekeeper endpoint

When a local `llama.cpp` runtime is registered, Housekeeper exposes the
`/v1/models` and `/v1/chat/completions` endpoints on port `18886`, serving model
ID `jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF`, the Hugging Face repo
name for the mounted GGUF. The old `jakeatx-coding` nickname remains accepted
for existing sessions but is no longer advertised. Each request is a managed
local `llama.cpp-chat` job; `stream: true` returns OpenAI SSE events. In this
Mriczo deployment, `GPU_HOUSEKEEPER_LLAMACPP_KEEP_WARM=true` keeps JakeATX
resident, and the local Strata model `qwen4-35b-a3b-ud-iq4-xs` is disabled so
the two models do not compete for the 24 GB GPU. Keep Strata registered with
Housekeeper but set `GPU_HOUSEKEEPER_STRATA_DISABLED_MODELS=qwen4-35b-a3b-ud-iq4-xs`
and `GPU_HOUSEKEEPER_STRATA_KEEP_WARM=false`; Housekeeper then blocks new local
routes and can still discharge an already-loaded Strata model safely. Generic
Qwen4 pool work remains available on its other enrolled hosts.

The same exclusion applies to a host's own llama.cpp model: list its exact ID
in `GPU_HOUSEKEEPER_LLAMACPP_DISABLED_MODELS` and set
`GPU_HOUSEKEEPER_LLAMACPP_KEEP_WARM=false`. Housekeeper then omits it from
`/v1/models`, rejects `/v1/chat/completions` for it, skips it in local routing
and in the Qwen4 pool fallback, and advertises it in each snapshot as
`llamaCppDisabledModels` so peers route around that host. Use
`./housekeeper model disable <exact llama.cpp ID>` on the host; it discharges
through Housekeeper when loaded, persists the exclusion, restarts, and verifies.

For a DSH custom model provider, use base URL `http://mriczo:18886/v1`, protocol
**OpenAI Chat Completions**, provider ID `mriczo-llamampere`, and model ID
`jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF`. In DSH 0.3.0-rc.1,
selecting a model also makes it the default for new sessions, while existing
sessions retain their logged model. If `GPU_HOUSEKEEPER_OPENAI_API_KEY` is
configured, send that bearer key; otherwise the endpoint is unauthenticated.
Restrict port `18886` to a trusted network in either case.

On Apple Silicon, `command/install-macos.sh` accepts the same settings. Pass
`GPU_HOUSEKEEPER_LLAMACPP_RUNTIME_URL` with `GPU_HOUSEKEEPER_LLAMACPP_COMMAND`
and `GPU_HOUSEKEEPER_LLAMACPP_ARGS` to have the native Housekeeper start and
supervise an MLX/llama.cpp-compatible server, such as the bundled `sushi`
binary used by the `dsv41-loop-eval` kit. The registered entry reports
`runtimeMode: llama.cpp-openai` and `exclusiveHostGpu: true`, so the Mac admits
llama.cpp work only when Ollama is idle or unloaded. Keep the server off
Ollama's `11434`; use a separate loopback port. See
[Apple Silicon peer](#apple-silicon-peer).

### qwen4_fast server

Register this runtime with `GPU_HOUSEKEEPER_QWEN4_FAST_RUNTIME_URL` and
`GPU_HOUSEKEEPER_QWEN4_FAST_CONTAINER`. The named container must expose the
Qwen4 Fast `/health`, `/v1/models`, and `/v1/chat/completions` endpoints on a
network shared with Housekeeper. Housekeeper manages its container lifecycle,
serializes inference on its GPU, and may stop it after the idle grace or when
another admitted job needs the device. Set
`GPU_HOUSEKEEPER_QWEN4_FAST_CONTEXT_LENGTH` and
`GPU_HOUSEKEEPER_QWEN4_FAST_VRAM_REQUIRED_MB` to the actual serving profile;
the ready wait is capped at 60 seconds. Set
`GPU_HOUSEKEEPER_QWEN4_FAST_KEEP_WARM=true` to retain it as the resident
default after requests; Housekeeper can still reclaim it when a managed job
needs the 3090. `/runtime/qwen4_fast/models` lists the model IDs. Submit chat
jobs as `runtimeName: qwen4_fast` with `jobSpec.kind: qwen4-fast-chat`; pin the
request to the host that has the runtime registered. For the 3090 1M-token
profile, the server must be launched with `--max-seq 1048576 --kv int4` and a
22,500 MiB Housekeeper VRAM floor.

For direct OpenAI-compatible clients on the same host, use base URL
`http://127.0.0.1:8082/v1` and model ID `qwen4-fast-1m-iq3_xxs`. This API port
is loopback-only and does not require an API key. The configured default is
8,192 output tokens with reasoning off; clients can override these request
options. A remote client can use an SSH local forward. Direct API requests do
not count as Housekeeper jobs, so Housekeeper cannot see an active direct
request when deciding whether the GPU can be reclaimed.

Model choice and host choice are separate. A Pyash request names its runtime
and model; federation chooses an eligible host for that request. It does not
replace the requested model with a different model based on prompt quality.
To compare answer quality, run the same task-specific Criterion suite, data,
and profile for each candidate model; see the
[Criterion benchmark reference](../../documentation/reference/criterion-benchmarks.md).
For example, with the FLORES-200 translation dataset prepared as described in
that reference:

```sh
PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886 \
  node command/criterion.mjs run \
    --benchmark flores-200 \
    --dataset "$PYA_BENCHMARK_CACHE/flores-200/devtest.jsonl" \
    --model "qwen3.5:9b,hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Q4_K_M" \
    --profile translation_direct \
    --limit 100 --resume
```

Criterion reports task metrics for the selected suite. This does not select a
different model automatically; choose the model tag in the Pyash mind/runtime
configuration after reviewing quality, context and memory needs, and measured
speed. For the Housekeeper's host decision for a requested model, use the warm
throughput procedure below.

## Troubleshooting

- **`/health` does not respond:** check `docker ps` and
  `docker logs --tail 100 gpu-housekeeper`. Confirm the host firewall permits
  trusted clients to reach the configured Housekeeper port.
- **A Pyash duty remains queued:** make sure `gpu_worker.mjs` is running,
  points at the intended URL, and uses the same `--world` as the Pyash
  program. Check the handle with `vyah status` in Pyash and the Housekeeper
  queue with `curl http://127.0.0.1:18886/queue`.
- **A peer is missing or unhealthy:** confirm its ID and URL in
  `GPU_HOUSEKEEPER_PEERS`; test name resolution and `/health` from inside the
  Housekeeper container. Check the peer circuit-breaker details in
  `/snapshot`.
- **Linux startup reports no IPv6 Docker subnet:** configure IPv6 on Docker's
  built-in `bridge` network, including its `fixed-cidr-v6`, then rerun
  `command/begin.sh`. See the detailed [IPv6 and peer routing notes](#host-specific-docker-ipv6-and-peer-routing).
- **A job cannot fit or a model is unavailable:** inspect `/snapshot` for
  available device memory and runtime state. Model downloads are opt-in and
  require both host authorization and job admission fields; see the model
  provisioning section below and the [VRAM calibration](../../documentation/reference/gpu-housekeeper-vram-calibration.md).

## Kubernetes GPU worker pilot

The initial heterogeneous-cluster pilot keeps the existing Housekeeper
federation and routing policy, while allowing a worker runtime to be managed
through Kubernetes. The first target is SWAC Ollama; Mriczo remains the
Housekeeper authority and Mac Studio stays a native peer. See the [Kubernetes
GPU Housekeeper pilot guide](kubernetes/README.md) for prerequisites,
least-privilege access, deployment, verification, and rollback. Kubernetes
support is opt-in through the existing runtime registry; non-Kubernetes
profiles keep their current behavior.

## Apple Silicon peer

command/install-macos.sh installs a user-scoped, headless Ollama runtime and
the Pyash Housekeeper on Apple Silicon macOS. It does not use Docker or sudo.
The script downloads the official Ollama macOS bundle into ~/Applications,
then configures Housekeeper to start and supervise the bundled `ollama serve`
process. It prefers a user LaunchAgent; when a headless SSH session has no
usable launchd user domain, it starts Housekeeper detached from the shell and
records its PID under `~/.local/share/pyash-gpu-housekeeper/`. That fallback
survives SSH disconnects, but not a Mac reboot; rerun the installer after
reboot unless the LaunchAgent can be bootstrapped.

Ollama stays bound to 127.0.0.1:11434. Housekeeper is the only peer-facing
service, on port 18886 by default, and identifies this peer as macstudio. Its installer
binds to loopback by default; set GPU_HOUSEKEEPER_BIND_HOST to the specific
trusted overlay address to enable federation. The same manager also listens
on Mac loopback for a trusted SSH tunnel to reach that single manager
instance. Do not bind the unauthenticated Housekeeper API to a public
interface. The native
Housekeeper uses macOS memory_pressure plus physical-memory telemetry and
reserves 8 GiB for macOS and other applications. Its capacity is unified
memory, not dedicated NVIDIA VRAM. The managed Ollama runtime starts with a
32K-token context and one parallel request; Housekeeper applies that context
to warm-load and inference requests unless a job explicitly sets `num_ctx`.
Ollama residency is checked through
/api/ps; idle models are discharged with keep_alive=0 and verified absent
from that endpoint.

For native Apple Silicon ComfyUI, install the Comfy-Org source checkout with
an Apple Silicon PyTorch build and verify `torch.backends.mps.is_available()`.
The Linux CUDA container image does not provide Metal access on macOS. Start
ComfyUI through Housekeeper so its GPU capacity admission and idle `/free`
handoff apply. Configure the Mac installer with the native API URL, executable,
argument array, and working directory:

```sh
GPU_HOUSEKEEPER_COMFYUI_RUNTIME_URL=http://127.0.0.1:8188 \
GPU_HOUSEKEEPER_COMFYUI_COMMAND="$HOME/services/ComfyUI/.venv/bin/python" \
GPU_HOUSEKEEPER_COMFYUI_ARGS='["-u","main.py","--listen","127.0.0.1","--port","8188"]' \
GPU_HOUSEKEEPER_COMFYUI_WORKING_DIRECTORY="$HOME/services/ComfyUI" \
container/gpu-housekeeper/command/install-macos.sh
```

The ComfyUI listener remains loopback-only; federated requests reach it through
the Mac Housekeeper peer. Install workflow models under the same `models/`
subdirectories used by the corresponding Linux workflows. Housekeeper confirms
the native ComfyUI API reports an MPS device before advertising it as a GPU
runtime. Its unified-memory admission can unload idle Ollama or ComfyUI models
when a larger job needs the space.

Pyash-managed ComfyUI jobs request 12 GiB by default. A workflow loading an
AceStep XL UNet requests at least 20 GiB, so a 12 GiB GPU is not selected for
that workflow. Set `PYA_COMFYUI_VRAM_REQUIRED_MB` to raise the baseline for a
deployment whose workflows need more memory.

The `qwen3-asr-timestamps-attn2` hear workflow requests 8 GiB by default and
targets the `swac` Housekeeper peer (`hear qwen housekeeper host` in
`configure/default.pya`). This keeps ASR work on the RTX 3060, where its
ComfyUI node is installed; it can wait there while managed Ollama work releases
capacity. Other ComfyUI workflows keep the 12 GiB default.

Linux hosts may set `GPU_HOUSEKEEPER_STRATA_KEEP_WARM=true` to keep an idle
Strata model resident for direct interactive use. This disables only the idle
reaper for Strata. Capacity admission can still unload Strata after its normal
idle grace when another managed runtime needs the GPU memory.

Port 18886 is the Housekeeper port. Configure workers and federated peers to
use this port; Linux Compose publishes only this port.

### Host-specific Docker IPv6 and peer routing

Linux Docker must expose the host's assigned IPv6 `/64` on its built-in
`bridge` network. `command/begin.sh` reads that bridge's IPv6 IPAM prefix and
derives the Housekeeper network from the Kwon-assigned Pyash word
`housekeeper_WORD = 0x49C6` (`nrap`), reserving `49C6::/80` under the host
prefix. For example:

| Host | Docker bridge IPv6 prefix | Housekeeper network |
| --- | --- | --- |
| mriczo | `eb22:3b21:2100:e8c1::/64` | `eb22:3b21:2100:e8c1:49c6::/80` |
| SWAC | `eb22:3b21:2100:e929::/64` | `eb22:3b21:2100:e929:49c6::/80` |

Compose enables IPv6 on the Housekeeper network and keeps Docker's automatic
IPv4 allocation for local compatibility. The startup script fails clearly if
the Docker bridge has no IPv6 IPAM prefix; enable daemon IPv6 and set
`fixed-cidr-v6` before starting Housekeeper. A configured subnet alone does
not prove that a peer route is reachable, so test the endpoint from the
Housekeeper container before switching traffic.

Peer URLs may list endpoints in priority order separated by `|`. Housekeeper
tries the IPv6 endpoint first and advances to IPv4 only when the read-only
peer probe fails. A reachable peer's capacity decision is kept. Once a job
submission starts, Housekeeper does not retry it over another endpoint, to
avoid duplicate execution after an ambiguous POST failure. Endpoint order
does not change which GPU host the throughput-aware scheduler selects. IPv6
literals use URL brackets. For example, Mac Studio's verified overlay route
can precede the existing IPv4 tunnel:

```text
macstudio=http://[eb22:3b21:3111:aca8::1]:18886|http://DOCKER_BRIDGE_GATEWAY:18887
```

Peer reachability uses a host-level circuit breaker. After
`GPU_HOUSEKEEPER_PEER_FAILURE_LIMIT` consecutive failed peer requests (default
3), the peer is quarantined for `GPU_HOUSEKEEPER_PEER_COOLDOWN_SEC` seconds
(default 60). New jobs do not probe or route to it during that window. When
the breaker opens, active forwarded jobs assigned to that peer are persisted
as failed instead of remaining indefinitely in `running`; the snapshot's
`federation.peerHealth` reports the last failure and retry delay. A successful
peer request clears the failure count. A background health probe runs every
`GPU_HOUSEKEEPER_PEER_HEALTH_INTERVAL_SEC` seconds (default 15), so unreachable
hosts are detected even when no client polls an active forwarded job. This is
especially useful when a worker host is intentionally offline or unreachable.

The Linux Compose service also joins the Ollama container's existing Docker
network (`GPU_HOUSEKEEPER_OLLAMA_DOCKER_NETWORK`, default `hmas_default`) and
uses `http://ollama:11434` by default. This avoids routing telemetry through a
host-published port. Set the network variable in `service/.env` when the
Ollama Compose project uses a different network. The service joins the
ComfyUI network as well (`GPU_HOUSEKEEPER_COMFYUI_DOCKER_NETWORK`, default
`comfyui_default`) and uses `http://comfyui:8188` through
`COMFYUI_RUNTIME_URL`. This is required for housekeeper-side ComfyUI audio
uploads; it avoids relying on a host-published `mriczo:8188` route from the
Housekeeper container. On hosts with different Compose names, set both values
in `service/.env` and ensure the named external network already exists.
Peer snapshot probes default to a 5-second timeout, which accommodates
measured snapshot work while still bounding failed-host detection.

Keep a peer on its known working IPv4 endpoint until its IPv6 route has passed
the same container-originated health check. SWAC's assigned `e929` prefix does
not by itself establish a working inbound route from mriczo; leave SWAC out of
the peer list until its Housekeeper is online and that route is verified.

`command/begin.sh` reads non-secret host peer settings from
`service/.env` when present; set `GPU_HOUSEKEEPER_ENV_FILE` to a host-local
deployment file when starting from a separate checkout. Credentials should
remain in Pyash secret configuration, not in this peer-routing file.

### Model installation and provisioning

To install or refresh from a checkout on the Mac:

```sh
GPU_HOUSEKEEPER_BIND_HOST=YOUR_TRUSTED_OVERLAY_IP container/gpu-housekeeper/command/install-macos.sh
```

The installer enables explicit Housekeeper model pulls for exact tags using
the `*` allowlist. Pulls still require a queued `ollama-ensure-model` request,
VRAM admission, a model-size estimate or absolute disk requirement, and enough
live host storage. Linux hosts keep pulling disabled by default; enable it in
the host-local `service/.env` with `GPU_HOUSEKEEPER_ALLOW_MODEL_PULL=true` and
`GPU_HOUSEKEEPER_MODEL_ALLOWLIST=*` (or a comma-separated exact-tag list).
Keep the Housekeeper bound to trusted interfaces only.
Logs are written to ~/Library/Logs/pyash-gpu-housekeeper/. The installed
Housekeeper source and observation state live under
~/.local/share/pyash-gpu-housekeeper/; model weights remain in Ollama's
~/.ollama/models.

For a targeted remote install, call `ensureManagedOllamaModel` from
`program/runtime/gpu/managed-ollama.mjs` with `targetHostId` set to the
configured Housekeeper host ID, `pullIfMissing: true`, an explicit
`vramRequiredMb`, and `modelSizeEstimateMb` in MiB. The request may enter
through any Housekeeper; the explicit target prevents normal throughput
routing from moving the installation to another host. Without `targetHostId`,
the normal scheduler still selects a host. For example, Prometheus 7B is about 4,167
MiB; Housekeeper requires at least 5,209 MiB free for it (25% headroom, with a
1 GiB minimum), plus 2 GiB available RAM by default. An explicit
`ramRequiredMb` can raise that RAM floor. `diskRequiredMb` remains supported
as an absolute free-space requirement for existing callers.

Example: pull Prometheus 7B onto SWAC. Its installed catalog entry on Mriczo
reports 4,368,440,200 bytes, rounded up to 4,167 MiB; SWAC's Housekeeper
requires 5,209 MiB free before it starts the pull.

```js
import { ensureManagedOllamaModel } from "./program/runtime/gpu/managed-ollama.mjs";

const result = await ensureManagedOllamaModel({
  model: "hf.co/prometheus-eval/prometheus-7b-v2.0-GGUF:Q4_K_M",
  managerUrl: "http://mriczo:18886",
  targetHostId: "swac",
  vramRequiredMb: 6120,
  modelSizeEstimateMb: 4167,
  pullIfMissing: true,
});
console.log(result);
```

The exact tag is passed to Ollama's pull API on the target host. The worker
does not copy weight files from Mriczo; that host only supplies the size
estimate for preflight.

### Optional Strata runtime on Mac Studio

Strata runs as a separate loopback service on port 8080. The Housekeeper can
start and stop it through the Strata CLI, calls its API directly from macOS,
and admits Strata work only when the configured unified-memory floor is free.
This lets a model hand off safely from idle Ollama instead of loading both
models beside one another. The default Mac profile uses Apple device `apple0`,
family `deepseek41`, an 8K context, and a 50,000 MiB admission floor. The
installer can also register other Strata families, context sizes, KV formats,
vision, MTP and reasoning effort.

Install Strata's official Terminal CLI, then check the DeepSeek plan before
downloading its weights:

```sh
curl -fsSL https://github.com/Niko1221/Strata/releases/latest/download/install.sh -o /tmp/strata-install.sh
sh /tmp/strata-install.sh
strata launch --family deepseek41 --model ist-das-2.00bpw --context 8192 --vision off --plan --access local --port 8080
```

The Mac Studio has 64 GiB unified memory and needs ample SSD space for the
DeepSeek set. The 2.00 bpw set is the smaller official Mac option. After the
plan confirms available space, register Strata and refresh the Housekeeper:

```sh
GPU_HOUSEKEEPER_BIND_HOST=YOUR_TRUSTED_OVERLAY_IP \
GPU_HOUSEKEEPER_STRATA_RUNTIME_URL=http://127.0.0.1:8080 \
GPU_HOUSEKEEPER_STRATA_MODEL=ist-das-2.00bpw \
GPU_HOUSEKEEPER_STRATA_VRAM_REQUIRED_MB=50000 \
GPU_HOUSEKEEPER_STRATA_ACTION_TIMEOUT_SEC=28800 \
container/gpu-housekeeper/command/install-macos.sh
```

The 2.00 bpw DeepSeek set needs 257 GB of SSD space. A 64 GB Mac meets Strata's
documented minimum, but the published performance measurements are from a
128 GB M5 Max, so expect the Mac Studio's actual speed to differ. Strata's
weights stay in its own user data directory, outside the Pyash checkout. The
startup timeout is configurable through
`GPU_HOUSEKEEPER_STRATA_ACTION_TIMEOUT_SEC`; the example allows up to eight
hours for the initial model and engine download. A `strata` mind request is queued through Housekeeper; Housekeeper
first checks unified-memory capacity, discharges idle Ollama if needed, starts
Strata if its API is down, and loads the model for the request. The API remains
bound to loopback; only the Housekeeper peer is exposed to trusted workers.

For Qwen4-35B-A3B on a 64 GB Apple Silicon Mac, first check the exact disk
download with Strata's plan command, then configure the Housekeeper profile.
The UD-IQ4_XS profile at 256K with vision and MTP enabled planned a 36.6 GB
download on a 64 GB M1 Ultra; Qwen4 has been tested on an M5 Max, while other
Mac chips remain unverified. The model uses the Mac Metal engine and Housekeeper
admission, not the NVIDIA-specific expert-cache settings used on the RTX 3090.

```sh
strata launch --family qwen4-35b-a3b --model ud-iq4_xs --context 256k \
  --kv int8 --vision on --mtp on --effort off --access local --port 8080 --plan

GPU_HOUSEKEEPER_STRATA_RUNTIME_URL=http://127.0.0.1:8080 \
GPU_HOUSEKEEPER_STRATA_FAMILY=qwen4-35b-a3b \
GPU_HOUSEKEEPER_STRATA_MODEL=ud-iq4_xs \
GPU_HOUSEKEEPER_STRATA_DEFAULT_CONTEXT_LENGTH=262144 \
GPU_HOUSEKEEPER_STRATA_KV_FORMAT=int8 \
GPU_HOUSEKEEPER_STRATA_VISION=on \
GPU_HOUSEKEEPER_STRATA_MTP=on \
GPU_HOUSEKEEPER_STRATA_EFFORT=off \
GPU_HOUSEKEEPER_STRATA_VRAM_REQUIRED_MB=45000 \
container/gpu-housekeeper/command/install-macos.sh
```

The macOS installer rebuilds the Housekeeper launchd runtime registry from its
environment. When adding Strata to a Mac that already runs ComfyUI or llama.cpp,
also pass their existing `GPU_HOUSEKEEPER_COMFYUI_*` and
`GPU_HOUSEKEEPER_LLAMACPP_*` settings so those runtimes remain registered. If
the active service is installed as `/Library/LaunchDaemons/com.pyash.gpu-housekeeper.plist`,
run the installer as root with `HOME` preserved as the service user's home;
the installer updates that system service and moves any duplicate user LaunchAgent
aside. Running it unprivileged refuses instead of leaving a stale system process
and starting a duplicate listener.

Add the Mac as a peer in the GPU Housekeeper host's GPU_HOUSEKEEPER_PEERS
setting, for example:

```text
swac=http://swac:18886;macstudio=http://macstudio:18886
```

The peer hostname must resolve from the Housekeeper host (for this setup, the
existing /etc/hosts mapping provides macstudio). Verify the peer from the
Housekeeper host with `curl http://macstudio:18886/health` and
`curl http://macstudio:18886/snapshot`, then confirm
accelerator.memoryModel is unified, the Ollama runtime is running, and the
available device is apple0.

When the Housekeeper host runs in an IPv4-only Docker bridge and cannot route
to the Mac's overlay IPv6 address, use `command/macstudio-peer-tunnel.sh` as a
user systemd service. The SSH account (default `ai@macstudio`) must accept
key-based login and be allowed to forward to `127.0.0.1:18886`; set
`GPU_HOUSEKEEPER_TUNNEL_SSH_TARGET` if the account or host differs. The local
Linux account running the tunnel needs Docker access so the script can inspect
the bridge gateway. The script binds SSH forwarding to that Docker gateway
only and forwards to Mac loopback; do not bind this relay to all host
interfaces. Set the local peer URL to
`macstudio=http://DOCKER_BRIDGE_GATEWAY:18887`. The tunnel requires working
key-based SSH and can be started by a user service without `sudo`. A user
unit can use:

```ini
[Unit]
Description=Pyash Housekeeper SSH tunnel to Mac Studio
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=%h/pyac/pyash/container/gpu-housekeeper/command/macstudio-peer-tunnel.sh
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
```

Enable it with `systemctl --user enable --now pyash-macstudio-housekeeper-tunnel.service`.

## NVIDIA hosts

NVIDIA deployments continue to use service/compose.gpu.yaml and CUDA memory
telemetry from nvidia-smi. Apple Silicon support is an opt-in native runtime
profile and does not change the Linux defaults.

## Throughput-aware routing

Federated Housekeepers route to the fastest immediately available host. Live
Ollama generation throughput from at least three successful samples for the
same runtime, exact model tag, and job kind on every candidate takes
precedence. For routing, a single-sequence decode sample must be positive,
finite and at most 10,000 tokens/s. This conservative data-quality limit also
applies to historical records. Outliers are excluded, not clamped; the call
still counts toward runtime latency. This is not the session UI's delivery rate.
Until comparable samples exist, configure each host with a
benchmark-derived fallback. The current warm `qwen3.5:9b` Housekeeper results
are:

| Host | Route priority | Prior model | Prior tokens/s |
| --- | ---: | --- | ---: |
| Mriczo RTX 3090 | 300 | `qwen3.5:9b` | 104.5806 |
| Mac Studio M1 Ultra | 200 | `qwen3.5:9b` | 61.1725 |
| SWAC RTX 3060 | 100 | `qwen3.5:9b` | 43.2859 |

### Measure comparable model throughput

Use Criterion's fixed warm-throughput run to compare the same exact Ollama
tag across hosts. The target host's Housekeeper URL and `--host-id` must match,
and the tagged model must already be installed there. Run during a quiet
window so other inference or queue work does not distort the results:

```sh
node command/criterion.mjs throughput \
  --model qwen3.5:9b \
  --host-id swac \
  --gpu-housekeeper-url http://swac:18886
```

Run the same command for each host, changing only the host ID and its direct
Housekeeper URL. Criterion uses a fixed 32K context, performs two excluded
warmups, then measures five sequential prompts. It reports arithmetic-mean
and weighted generation tokens per second; these measure token generation,
not cold-load time, queue delay, or model quality. It records the model digest,
queue state, machine metadata, and results under `criterion/results/`.

The command verifies that the URL's `/snapshot` host ID matches `--host-id`,
but a federated Housekeeper can still forward submitted work. Confirm the
completed jobs ran on the host being measured before using the result as that
host's prior. Check the job's route/execution host and confirm that host's
`modelCallEstimates` sample count increased in `/snapshot`. Do not compare runs
with different model digests, contexts, runtime settings, active workloads,
or benchmark versions. For task quality, use the same Criterion evaluation
suite/profile and compare its quality metrics separately from throughput.

Store the corresponding `route priority`, `throughput prior model`, and
`throughput prior tokens per second` fields in each host's `routing.pya` under
its configured `GPU_HOUSEKEEPER_PYA_DIR`. A busy or capacity-blocked host is
skipped so work can run concurrently on the next eligible host; when all hosts
are busy, existing queue behavior is retained. Update priors after re-running
the same benchmark following material model, driver, or power-limit changes.
Different `route priority` values define placement preference among eligible
hosts, so an explicitly preferred peer can receive small-model work even when
a different host has higher measured throughput. The Housekeeper uses measured
throughput after at least three successful calls when priorities tie; matching
benchmark priors follow when available, then warmth and capacity observations.
If the preferred peer is occupied but can accept queued work, Housekeeper
queues there instead of consuming a lower-priority local GPU. It ranks only
hosts that support the requested runtime/model and can admit or queue that
request; if no host is eligible, it reports a no-route or capacity failure.

Strata requests through the logical `qwen4` alias keep an existing session on
its cache owner while that host is immediately available. If the owner is
occupied and another eligible Qwen4 host is immediately available, Housekeeper
replays the request's submitted message history there and reassigns the
session affinity after the peer accepts the job. The new host performs a cold
prefill once; later turns return to that host and can reuse its local prefix.
Housekeeper keeps turns on the current owner while an earlier turn for that
same session is still active, and queues on the owner when no alternate host
is immediately available. New sessions use an immediately executable host;
when every eligible host is occupied, Housekeeper queues on the least-loaded
eligible host. This balances existing and new sessions without copying
device KV state between Strata variants. The client must submit the complete
message history for each turn, as managed Pyash Strata calls do. A rehomed
session stays warm on its destination for consecutive turns; if several chats
alternate on a host without RAM conversation parking, those chats may each
need to prefill again when they resume.

The route priority and throughput prior live in a Pyash record, not JSON. The
default Linux file is `container/gpu-housekeeper/service/state/routing.pya`;
the default Mac file is
`~/.local/share/pyash-gpu-housekeeper/state/routing.pya`. Set the prior to the
benchmark's `arithmeticMeanTokensPerSecond` for that exact model tag:

```pya
su name gpu housekeeper routing configuration be json map def
su name schema version ob num 1 ya
su name route priority ob num 200 ya
su name throughput prior model ob text "qwen3.5:9b" ya
su name throughput prior tokens per second ob num 61.1725 ya
prah
```

The example uses the recorded Mac Studio value. Use each host's own measured
value and desired fallback priority. A prior is considered only when its model
tag matches the requested model. A route priority is a final configured rank;
it does not make an ineligible or busy host executable.
