# P2P GPU networks and turnkey inference economics

Market research note, 2026-12-12. Goal: assess using existing P2P GPU marketplaces
to provide turnkey open-model inference behind a single OpenAI-compatible endpoint,
with Pyash GPU Housekeeper deploying and load-balancing model workers. The figures
below are public snapshots, not quotes; recheck live marketplace listings before
spending money. No public endpoint or production route has been added.

## The actual product model

The product is a **turnkey inference network**: customers send OpenAI-compatible
requests to our endpoint; Pyash GPU Housekeeper provisions and load-balances model
workers across rented GPU capacity from P2P/marketplace networks; our service owns
the model serving, API keys, routing, failover, usage metering, and customer support.
We are not reselling raw GPU hours. The rented machine is our wholesale input cost;
we sell reliable model tokens/API access as the retail product.

Two supply shapes can feed that same service:

1. **GPU rental marketplaces** (e.g. Akash, Vast.ai): rent whole GPU machines by
   the hour/second, deploy and manage Strata/vLLM/etc. ourselves, and bear idle,
   storage, bandwidth, reliability, model-load, and support costs. This matches the
   Housekeeper deployment idea directly.
2. **Distributed inference networks** (e.g. Petals): remote participants provide
   pieces of a model cooperatively. This may be usable as another backend only if it
   offers dependable inference interfaces, suitable model coverage, commercial
   usage rights, and service guarantees. Its supply path differs, but our outward
   product can still be the same turnkey token API.

Thus the calculation below compares wholesale GPU rental plus our serving overhead
against retail token API prices. The simplistic GPU-hour/token comparison is only
the first cost term, not a rejection of the business model.

## Public price snapshots

Checked 2026-12-12. Rates are USD unless noted.

### GPU-hour supply (rent the machine, not tokens)

| Marketplace / GPU | Public price snapshot | Notes |
| --- | ---: | --- |
| Akash RTX 3090 24 GB | $0.16 / GPU-hour average | Akash says prices are from current independent-provider bids; CPU/RAM/storage/network add to the bill. |
| Akash RTX 4090 24 GB | $0.34 / GPU-hour average | Same qualification. |
| Akash A100 80 GB | $1.67 / GPU-hour average | Can fit larger models or higher concurrency. |
| Akash H100 80 GB | $2.55 / GPU-hour average | Same. |
| Vast.ai | Dynamic listings, not a fixed published rate | Hosts set rates; pay-by-second. Additional storage/bandwidth charges. Interruptible offers can be much cheaper; reservation up to 50% off per Vast docs. Exact quote requires current offer search. |

Akash's GPU pricing page was explicitly marked “Prices updated December 12, 2026.”
Its provider calculator estimates **before operating costs** and says actual earnings
depend on lease wins and uptime. Vast documents its marketplace model and a
benchmark command that rents GPUs and reports measured tokens/sec divided by actual
hourly cost; that is the right way to estimate our cost/token for a specific model,
rather than infer it from GPU name alone.

### Token-priced retail comparison (OpenRouter live catalog snapshot)

| Open-weight model | Input / 1M tokens | Output / 1M tokens | Source |
| --- | ---: | ---: | --- |
| Qwen4 35B A3B | $0.024 | $0.144 | OpenRouter model page; 1M context. Provider routes vary: e.g. PrimeIntellect Flex $0.030/$0.180; AkashML and io.net FP8 $0.060/$0.360. |
| DeepSeek V4.1 Flash 1017 | $0.026 | $0.260 | OpenRouter model page; 1M context. Provider endpoint rates vary; PrimeIntellect listed at $0.194/$0.70. |
| GLM 5.4 | $1.20 | $4.00 | OpenRouter model page; PrimeIntellect endpoint listed at same rate; several other provider routes at $1.40/$4.40. |
| Llama 3.3 70B Instruct | $0.10 | $0.32 | OpenRouter model page; 131K context. AkashML FP8 route listed at $0.20/$0.52. |

These are buyer-facing price snapshots, not guaranteed realizable resale prices. The
OpenRouter provider catalog exposes token-serving routes such as PrimeIntellect,
AkashML, and io.net, which are useful competing endpoints; their token rates are
not wholesale GPU rental costs. Our gateway must differentiate on price, quality,
latency, reliability, privacy, or service guarantees.

## Rough break-even model

For an hourly GPU rental, with effective all-in cost `C` USD/hour and measured
sustained generation rate `T` output tokens/second, a fully busy GPU costs:

`cost per 1M output tokens = C / (T * 3600) * 1,000,000`

This excludes input/prefill cost, model loading, failed requests, replicas,
gateway hosting, payment fees, bandwidth/storage, support, and taxes. With
utilization `u`, multiply cost/token by `1/u` (e.g. 50% utilization doubles it).
The business is viable if Housekeeper scales provisioned capacity with real demand
and keeps effective utilization high while meeting latency SLOs; min-warm capacity
and cold starts trade lower request latency for idle GPU expense. In other words,
Housekeeper's provisioning/scale loop is part of the margin engine, not just a
convenience layer. For price `P` per
1M output tokens, gross token-only margin is `1 - (cost/token / P)` before those
other costs.

Illustration using Qwen4 35B A3B's $0.144/M output retail comparison and a current
Vast verified RTX 3090 offer at $0.17/hr (`dph_total`; bandwidth can add cost):

| Assumed sustained output rate (not benchmarked) | Listed deployment cost / 1M output tokens | Gross margin at 100% utilization | At 50% utilization |
| ---: | ---: | ---: | ---: |
| 100 tok/s | $0.472/M | -228% | -556% |
| 300 tok/s | $0.157/M | -9% | -118% |
| 500 tok/s | $0.094/M | 34% | -31% |

Break-even is **~327 tok/s** on a $0.17/hr deployment at 100% utilization, or
~654 tok/s at 50%, just to cover the listed deployment charge at the $0.144/M
output price. Akash's $0.16/hr 3090 average implies ~309 tok/s; Vast's $0.356/hr
4090 offer implies ~687 tok/s, before any extra bandwidth, API operations, or
redundancy. At $0.024/M, input tokens also need request-level accounting using
measured prefill throughput and prompt/output ratios; do not assume the output-only
comparison captures total economics.

This does **not** prove unprofitability: measured serving rate depends on the exact
model/quantization, batch size, concurrency, prompt/output mix, cache hits, and model
fit. Use total deployment hourly price and aggregate throughput for multi-GPU models.

## Sources

- [Akash GPU rental pricing](https://akash.network/pricing/gpus/) — GPU-hour averages; page states prices updated Dec. 12, 2026.
- [Akash provider earnings calculator](https://akash.network/pricing/provider-calculator/) — earnings estimate is before operating costs and depends on utilization/uptime.
- [Vast.ai instance pricing](https://docs.vast.ai/guides/instances/pricing) — dynamic marketplace, billed by second, compute/storage/bandwidth, on-demand/reserved/interruptible.
- [Vast.ai serverless pricing](https://docs.vast.ai/guides/serverless/pricing) — serverless rents marketplace instances; loading and ready workers bill; storage/bandwidth also billed.
- [Vast.ai GPU benchmarking](https://docs.vast.ai/guides/serverless/choosing-gpus) — benchmark actual template throughput and rental $/hr; real rental cost applies.
- [Vast.ai offers API example](https://docs.vast.ai/api-reference/hello-world) and [offer search fields](https://docs.vast.ai/cli/reference/search-offers) — current offers query fields; snapshot queried at `https://console.vast.ai/api/v0/bundles/`.
- OpenRouter model pages: [Qwen4](https://openrouter.ai/qwen/qwen4-35b-a3b), [DeepSeek Flash](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017), [GLM 5.4](https://openrouter.ai/z-ai/glm-5.4), [Llama 3.3 70B](https://openrouter.ai/meta-llama/llama-3.3-70b-instruct).
- OpenRouter endpoint catalogs: [Qwen4 providers](https://openrouter.ai/api/v1/models/qwen/qwen4-35b-a3b/endpoints), [DeepSeek Flash providers](https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash-1017/endpoints), [GLM 5.4 providers](https://openrouter.ai/api/v1/models/z-ai/glm-5.4/endpoints), [Llama 3.3 providers](https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints).
- [Petals GitHub](https://github.com/bigscience-workshop/petals) — decentralized cooperative inference project; no comparable commercial rate card identified in this scan.
- [Gensyn REE supported models](https://docs.gensyn.ai/tech/ree/supported-models.md) — technical capability docs; no commercial GPU-hour rate card identified in this scan.

## What this says about margin

**There is not enough evidence yet to claim a margin.** At the observed low-end Vast
3090 rate, Qwen4 needs roughly 327 sustained output tok/s at 100% utilization just
to cover that deployment charge at the cheapest displayed output price; at 50%
utilization it needs ~654 tok/s. This excludes bandwidth and service overhead. The
right next step is a bounded benchmark on a rented GPU with the exact model,
quantization, serving runtime, and realistic request mix, then measure Housekeeper
utilization and all-in cost. Check provider/model licensing, privacy, reliability,
and commercial terms before a public launch.

## What we already have

- GPU Housekeeper has durable jobs, capacity admission, Strata/Ollama runtimes,
  peer-housekeeper forwarding, and a multi-host route layer. Its current peers are
  **our configured Housekeeper nodes**, not arbitrary providers.
- The Housekeeper HTTP API is currently unauthenticated and explicitly documented
  for loopback/trusted private networks only. It is not safe to expose publicly as
  an OpenRouter-like service without a separate authenticated gateway boundary.
- Pyash's OpenAI-compatible mind adapter already sends requests to a configured
  host and supports Bearer API-key auth, SSE text/tool-call deltas, OpenAI-style
  model IDs, tools, and reasoning content (`program/motor/openai_mind.mjs`). That
  is a useful *client* path, not a proxy/provider marketplace; streaming is
  consumed into a normalized Pyash response, not exposed as a public SSE relay.

## Architectural recommendation

Use Housekeeper as the orchestration plane for the turnkey service: it accepts the
customer duty, selects a model/backend, admits work, and load-balances across our
worker fleet. Add a **provisioner/worker-pool adapter** that acquires and releases
GPU capacity through provider-network APIs (Vast/Akash first), bootstraps a known
image + model-server configuration, registers each ready worker, and drains/removes
workers when demand drops. The public OpenAI-compatible gateway is the customer
boundary; Housekeeper's existing peer list remains the trusted network of our own
Housekeeper controllers, not raw arbitrary provider machines.

Do not put arbitrary internet nodes in `GPU_HOUSEKEEPER_PEERS`: that mesh assumes
operational trust and Housekeeper-to-Housekeeper semantics. Provider instances
should be enrolled as managed, health-checked workers behind the provisioner, or
accessed through an explicit provider adapter if the network exposes inference as a
service. This lets Housekeeper make model-aware capacity decisions without turning
its unauthenticated admin/runtime API into the public API.

Conceptual request path:

```text
Customer OpenAI-compatible client
  -> authenticated gateway /v1/chat/completions
  -> identity, quota, model catalog, request policy
  -> GPU Housekeeper scheduler / route planner
       -> existing owned GPU hosts
       -> managed GPU workers provisioned from Akash/Vast/etc.
       -> optional inference-network adapter (if a P2P network exposes inference)
  -> model server (Strata/vLLM/etc.)
  -> normalized response/usage/errors -> customer

Demand / scale loop:
  Housekeeper queue, latency SLO, and utilization
  -> provisioner acquires or releases P2P-marketplace GPU instances
  -> bootstrap worker image + model + runtime
  -> health check and register worker before routing traffic
```

A minimal first version can be one gateway process with a static, operator-managed
provider registry. A separate microservice is not mandatory forever, but the
public/authentication boundary should be distinct from the unauthenticated
Housekeeper admin/runtime API. Later, registry and accounting can split out if
needed.

## Provider registry and routing

Each provider instance should have explicit metadata, not a free-form URL embedded
in a client request:

- provider ID and endpoint URL;
- credentials stored as secrets, never in model listings or logs;
- model IDs and capabilities (context, vision, tool use, output modalities);
- health/heartbeat and last successful probe;
- rate/concurrency limits and queue/load estimate;
- trust tier, operator, terms, and policy constraints;
- pricing/settlement terms if monetized;
- supported request/response extensions and streaming support.

Routing should first filter by exact model/capability/policy compatibility, then
rank healthy eligible providers by queue delay, latency, price, locality, and
operator policy. Support explicit provider pinning for reproducibility, and allow
fallback only when the caller's policy permits it. Do not silently substitute a
model or downgrade context/vision/tool support. Return provider/model identity in
response metadata and record enough telemetry to audit routing decisions.

OpenRouter-style model IDs commonly encode provider qualification. A compatible
surface could offer `provider/model` IDs plus logical aliases, but the catalog and
semantics should be chosen deliberately; accepting arbitrary requested model names
and guessing a backend would make billing and capability guarantees ambiguous.

## P2P trust and security model

A P2P endpoint is an untrusted third party, even if it claims to serve an open
model. The gateway should assume the provider can observe all prompts, tools,
images, and outputs; model weights may differ from the advertised model; endpoints
may be compromised or malicious; and availability/capability claims can be false.

Before any public relay is considered:

- authenticate gateway clients; use TLS; enforce per-key model allowlists,
  concurrency, request/token limits, and abuse controls;
- use an explicit provider allowlist / opt-in trust tier; never auto-enroll peers;
- keep provider credentials in a secret store and scope them narrowly;
- block SSRF: provider URLs must be registered and validated; reject loopback,
  link-local, private, metadata-service, and disallowed redirect targets unless
  explicitly authorized for owned networks;
- set strict connect/read/total timeouts and response-size limits; handle cancellation
  and streaming backpressure;
- redact secrets and sensitive prompt content from logs; define retention and
  deletion policy;
- keep gateway admin endpoints separate from inference routes;
- treat tools/function calls as untrusted model output; never execute provider
  tool calls at the gateway without the client/application's own authorization;
- document that external providers may process sensitive inputs, and offer local-only
  routing policies for users who need it.

## Business / operating questions

"Middleman" can mean a free relay, a cost-recovery pool, or a commercial inference
marketplace. These have very different requirements. Before money or third-party
providers are involved, decide:

- who pays provider invoices and how usage is metered;
- whether providers are paid by token, request, or uptime, and how disputes/fraud
  are handled;
- whether gateway fees, credits, or revenue share exist;
- model/license restrictions and each provider's right to serve the weights;
- jurisdiction, privacy, abuse, takedown, and acceptable-use obligations;
- whether user prompts may be sent to any opted-in peer or require explicit consent.

Do not assume a model being "open" automatically grants hosting, redistribution,
or commercial-use rights; evaluate each model's actual license.

## Staged implementation path

1. **Internal router prototype:** add a gateway endpoint on a private network with
   API-key auth, static registry for our own Housekeeper URL plus one test
   OpenAI-compatible backend, a model catalog, and basic request forwarding.
   Do not change Housekeeper's current peer protocol.
2. **Compatibility and safety:** test OpenAI chat completions, streaming, tool calls,
   multimodal payload limits, cancellation, provider errors, usage propagation,
   auth failures, timeouts, and URL/redirect SSRF protections.
3. **Owned-node federation:** register our own hosts and route among them through
   existing Housekeeper capacity where possible. Measure queue-aware routing and
   prove requests/results remain correct across failover.
4. **Opt-in P2P pilot:** add a small manually vetted provider set with explicit
   provider IDs, capability checks, quotas, and no prompt retention by the gateway
   beyond operational necessity. Start with non-sensitive test prompts.
5. **Public service / marketplace:** only after capacity, security, privacy, model
   licensing, billing, abuse handling, uptime, and provider settlement are designed.

## Bottom line

Yes: this is a plausible extension of our GPU Housekeeper ecosystem, and the
existing multi-host scheduler plus OpenAI-compatible client contract are useful
building blocks. But the right product boundary is an authenticated OpenAI-compatible
gateway that orchestrates Housekeeper and registered provider adapters — not direct
public exposure of the current Housekeeper API, and not arbitrary P2P hosts in its
trusted peer list. Start as an internal static-registry prototype, then expand only
after trust, privacy, and billing decisions are explicit.
