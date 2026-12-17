# Pyash GPU Housekeeper Workbook

Status: working guide for agents authoring Pyash jobs for GPU Housekeeper.
This records the current call shapes and operational handoff; the runtime
contracts remain in the [GPU Housekeeper architecture reference](../reference/gpu-housekeeper-architecture.md)
and [operator guide](../../container/gpu-housekeeper/README.md).

## Choose the right Pyash path

| Work | Pyash surface | Completion behavior |
| --- | --- | --- |
| Text generation | `vyah start future be gpu mind do` | Returns a durable Pyash handle. The caller later uses `vyah await` or checks `vyah status`. |
| Image generation from a text description | `be draw do` | Uses the configured ComfyUI workflow and, when Housekeeper is configured, submits a managed ComfyUI job and waits for the generated file. |
| Low-level queued ComfyUI job | `vyah start future be gpu draw do` | Returns a durable handle, but requires a complete ComfyUI API prompt graph as the job spec; a plain image description is insufficient. |

Use the high-level `draw` ceremony for ordinary image generation. It loads the
workflow profile, inserts the description at that workflow's positive-prompt
field, submits through Housekeeper, waits for the completed ComfyUI history,
and writes the returned image to the requested filename. The default workflow
is `Z-Image-TSV`; deployments may configure a different default or pass a
workflow name with `as text`.

## Text generation: durable future duty

Give each job a stable, unique subject name. `start future` puts the work on
Pyash's durable GPU queue and returns promptly with that handle. The configured
`command/gpu_worker.mjs` claims it and submits it to Housekeeper; Housekeeper
controls runtime admission and placement.

```pyash
su name fraction explanation duty ob text "Explain why equivalent fractions represent the same value in two concise sentences." vyah start future be gpu mind do

accordingto text "fraction explanation duty" during num 120000 vyah await be gpu do
```

Check a job without waiting for it:

```pyash
accordingto text "fraction explanation duty" vyah status be gpu do
```

The await result reports terminal state in `ob.text`; the generated payload is
in `result.text`. An await timeout does not cancel the duty. Check status or
await the same handle again. Independent work can be enqueued under separate
names before awaiting, allowing Housekeeper to schedule it within device
capacity.

The worker must be running with the Housekeeper URL configured. For example:

```sh
export PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886
node command/gpu_worker.mjs --world world
```

The repository config may already provide `gpu housekeeper url`; the
environment variable overrides it. See the operator guide for worker service
setup and host-specific URLs.

For another complete text-duty source example, see
[`teaching-video-gpu-queue-mind-duty.pya`](../../examples/pyash/teaching-video-gpu-queue-mind-duty.pya).

## Use Swift Qwen4 through Housekeeper

When enabled on Mriczo, LlamAmpere runs in its own `llamampere-qwen4` container.
Its API is private to the Compose network; agents must submit work to GPU
Housekeeper and must not call the runtime endpoint directly. The model is
JakeATX's clean stock Swift Qwen4 ATX 24 GB 4.6 bpw build, based on UkisAI's
`Swift-Qwen4-35B-A3B`. It uses the shared Qwen4 PLE table; the BF16 `mmproj`
companion is mounted for image/video requests. The generic `qwen4` pool remains
on Strata for data processing; coding requests target the local model explicitly
with ID `jakeatx-coding`:

```pyash
su name "jakeatx-coding" ob text "{\"runtimeName\":\"llama.cpp\",\"profileName\":\"jakeatx-coding\",\"kind\":\"llama.cpp-chat\",\"payload\":{\"model\":\"jakeatx-coding\",\"messages\":[{\"role\":\"user\",\"content\":\"Explain the requested topic.\"}],\"stream\":false}}" vyah start future be gpu mind do

accordingto text "jakeatx-coding" during num 1800000 vyah await be gpu do
```

Point the worker at Mriczo's Housekeeper (`PYA_GPU_HOUSEKEEPER_URL=http://mriczo:18886`)
when you need to target Swift specifically. Do not point an agent at port `8082`;
that is private to the runtime and Housekeeper network. Housekeeper owns
admission, durable queueing, and runtime health control.

## OpenAI-compatible client access

OpenAI-compatible clients can use Housekeeper's `/v1` façade instead of calling
the runtime container. Set the base URL to `http://mriczo:18886/v1`, use model
ID `jakeatx-coding`, and send chat requests to `/chat/completions`. Housekeeper
converts each request into a managed
`llama.cpp-chat` job, waits for the queue result, and supports SSE responses
when `stream` is `true`. The runtime's port `8082` remains unpublished on the
host.

If `GPU_HOUSEKEEPER_OPENAI_API_KEY` is configured, send it as a bearer token.
When it is unset, this endpoint is unauthenticated like the other Housekeeper
routes; keep port `18886` restricted to a trusted network. Housekeeper starts
and stops LlamAmpere on demand, so generic Qwen4 work continues on the Strata
pool when no coding request targets JakeATX.

To add it to DSH, open **Settings → Models → Add model provider → Custom model
API**, set provider ID `mriczo-llamampere`, base URL `http://mriczo:18886/v1`,
and API protocol **OpenAI Chat Completions**, then add model ID
`jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF`, the canonical JakeATX
Hugging Face repository name. The active DSH web profile uses this ID. In DSH
0.3.0-rc.1, selecting a model also makes it the default for new sessions, while
existing sessions retain their logged model. Mriczo's local Strata
`qwen4-35b-a3b-ud-iq4-xs` model is disabled for new routes while remaining
registered for Housekeeper-managed unloading; the generic Qwen4 pool remains
available on the other hosts. Enter the bearer key only if the Housekeeper key
is configured.

## Multi-host Qwen4 pool

The multi-host pool uses the logical alias `qwen4`. A plain-text `gpu mind`
duty defaults to the Ollama runtime; it does not select this pool. For an
explicit pool duty, submit a Strata-compatible chat job with both `profileName`
and `payload.model` set to `qwen4`:

```pyash
su name "teaching video message duty" ob text "{\"runtimeName\":\"strata\",\"profileName\":\"qwen4\",\"kind\":\"strata-chat\",\"payload\":{\"model\":\"qwen4\",\"messages\":[{\"role\":\"user\",\"content\":\"In one sentence, explain what the Qwen4 pool does.\"}],\"stream\":false}}" vyah start future be gpu mind do

accordingto text "teaching video message duty" during num 1800000 vyah await be gpu do
```

`runtimeName` and `kind` select the pool's Strata-compatible request contract.
Mriczo does not admit the local `qwen4-35b-a3b-ud-iq4-xs` model; generic Qwen4
requests are routed to other eligible peers. JakeATX is available through its
canonical model ID on the dedicated `mriczo-llamampere` provider.

This submits one real managed inference. The GPU worker must already be running
for the same `world`, with a reachable entry Housekeeper configured as shown
above. Then run from the repository root:

```sh
./run examples/pyash/qwen4-pool-gpu-mind-duty.pya
```

Alternatively, configure `gpu housekeeper url` in Pyash config. The worker
submits to that single entry Housekeeper; Housekeeper federation selects the
execution host. Do not configure a second worker against the same `world`.
Each submission needs a unique handle name; change `teaching video message duty`
before running the example again. An `await` timeout does not cancel or replay
the accepted job; check or await the same handle again.

Every participating host must have the model configured in Strata and advertise
a Strata `qwen4` alias. It is inferred when that host's configured model ID
starts with `qwen4`; otherwise set an explicit alias on that Housekeeper:

```dotenv
GPU_HOUSEKEEPER_STRATA_MODEL_ALIASES='{"qwen4":"<exact-strata-model-id>"}'
```

The alias resolves to that host's exact model ID, so variants/quantizations may
differ. Keep the request name exactly `qwen4`; do not pin `qwen4-<host>`, set a
preferred residence, or include `housekeeperTargetHostId` when you want pool
balancing. This example uses the Housekeeper-managed Qwen4 pool, not Ollama.
Only peers advertising the alias are candidates; check that `/snapshot` reports
the expected hosts before relying on the full pool.

With an immediately executable candidate, the pool selects the highest-ranked
eligible host; when all eligible hosts are busy, it queues on the least-loaded
host. Current route priorities are Mriczo 300, SWAC 100, and Mac Studio 50, but
priority is a ranking input rather than a host pin. Active work is never moved;
eligible queued Strata work may be rehomed after 60 seconds when a peer is
available. Inspect aliases/peer health and queue counts without exposing job
prompts:

```sh
: "${PYA_GPU_HOUSEKEEPER_URL:?set the entry Housekeeper URL for inspection}"
curl -fsS "$PYA_GPU_HOUSEKEEPER_URL/snapshot" | jq '{aliases: .federation.qwen4HostAliases, peerHealth: .federation.peerHealth}'
curl -fsS "$PYA_GPU_HOUSEKEEPER_URL/queue" | jq '{localQueuedCount, localRunningCount, queuedCount, runningCount}'
```

## Image generation: workflow-aware draw

The high-level `draw` ceremony uses the configured workflow and saves the
result. This runnable example uses the current default `Z-Image-TSV` workflow
and the supplied description:

```pyash
ob text "a 28-year-old Caucasian American woman with a grown-up angular face, defined cheekbones and a strong jawline, pale skin and light freckles, a glossy black blunt jaw-length bob with heavy straight bangs and one clay-orange streak through the bangs, a small flat clay-orange eight-pointed star hair clip, a thin headset microphone at her cheek" fromstate wo text become wo image to filename "examples/out/housekeeper-generated-character.png" as text "Z-Image-TSV" be draw do
```

The equivalent source is [`examples/pyash/housekeeper-image-generation.pya`](../../examples/pyash/housekeeper-image-generation.pya).
Run it with the repository runner:

```sh
./run examples/pyash/housekeeper-image-generation.pya
```

This `draw` call is a synchronous Pyash action: the managed job itself is
queued and monitored by Housekeeper, while the ceremony returns after saving
the image. Its completion handle is internal to the managed client. Prefer
`vyah start future be gpu mind do` when the caller needs an explicit durable
Pyash handle and later `await`/`status` calls.

## Low-level image duties

The explicit `gpu draw` future surface is for a ComfyUI API prompt graph that
is already prepared. Its `ob` must be a Pyash map or JSON object with
`kind: "comfyui-draw"`, a deployment-valid `profileName`, and `prompt` (or
`workflow`) containing the complete API graph. A node fragment containing
only `inputs.text` is not a complete ComfyUI graph. Use the high-level `draw`
ceremony when starting from a natural-language description so the selected
workflow can be loaded and its prompt node patched correctly.

## Service operations

- `/maintenance/drain` and `/maintenance/resume` accept loopback clients only.
  Docker port publishing rewrites the source address, so a host-side `curl` to
  the published port gets 403; run the request from inside the container with
  `docker exec <container> python3 -c ...` against `127.0.0.1:18886`. Remote
  peers always get 403; each host must drain itself.
- Deployment patterns per host: mriczo uses
  `GPU_HOUSEKEEPER_DRAIN_TIMEOUT_SEC=60 bash container/gpu-housekeeper/command/soft-restart.sh`
  (drain, rebuild image, recreate). SWAC runs the `gpu-housekeeper` container:
  drain from inside it, `docker cp` the new `server.py` to
  `/service/server.py`, then `docker restart`. Mac Studio runs a bare process
  with no supervisor: drain locally, back up `server.py`, replace it, kill the
  old pid, wait for port 18886 to free, then relaunch with the captured
  environment (capture with `ps -p <pid> -wwwE -o command=`; tokens after the
  argv are `KEY=VALUE`) and verify `/health`, one listener, and
  `/runtime/strata` `visionAvailable` afterwards.
- Submission route selection retries transient no-route states (peer probes
  still in flight, session-affinity owner capacity refreshing) for a bounded
  budget before reporting retryable, so brief probe latency does not fail a
  turn.
- The logical Qwen4 pool ignores session affinity and preferred residence.
  Immediate eligible hosts are ranked by measured throughput or configured
  priors/priority; if all eligible hosts are busy, the job queues on the
  least-loaded host without affinity pinning. Only queued eligible Strata work
  may be rehomed after 60 seconds when a peer is available; active work stays put.

## Agent checklist

- Use a unique, descriptive `su name` for every durable GPU handle.
- For text generation, pass the plain prompt as `ob text`; use a JSON job spec
  when runtime/model selection must be explicit. Use the Qwen4 Strata job spec
  shown above for the multi-host pool; a plain prompt does not select it.
- Include `vyah start future` to enqueue a durable GPU duty. Await or check
  status using exactly the same handle name.
- For normal image generation, use `be draw do` with a description, output
  filename, and optional configured workflow name.
- Ensure Housekeeper configuration is available. A queued durable handle also
  needs the local GPU worker to be running.
- Keep returned text or image output under ignored output locations such as
  `examples/out/`; do not commit generated artifacts unless requested.
- Do not call Ollama or ComfyUI directly for GPU inference when the Housekeeper
  path is available.
