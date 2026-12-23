# Business plan: Housekeeper-managed open-model inference

**Draft for decision-making · 2026-12-12 · USD**

This plan describes a proposed paid inference service built on Pyash GPU
Housekeeper. Customers buy model tokens through one authenticated OpenAI-compatible
API. Housekeeper deploys, health-checks, and load-balances model workers across the
servers we own and third-party GPU markets. Akash is the initial open-source P2P
backend candidate; Vast.ai is a proprietary marketplace comparator, not an open-source
network. The company sells turnkey inference—not GPU hours.

This is a validation plan, not an investor forecast. GPU throughput, customer demand,
provider automation, support cost, and willingness to pay have not yet been measured.

## 1. Executive summary

**Thesis.** Developers want usable open-weight models without purchasing GPUs,
operating inference stacks, or integrating a different endpoint for every host.
Housekeeper can turn our owned fleet plus marketplace GPUs into one managed,
OpenAI-compatible service and use demand-aware deployment/routing to control the
largest variable cost: GPU time.

**Product.** A customer account, API key, model catalog, usage meter, and
`/v1/chat/completions` endpoint. Behind it, an authenticated gateway sends requests
to Housekeeper-managed workers, scales marketplace capacity, and fails over only to
compatible healthy workers.

**Initial customer.** Small AI software teams and independent developers already
using open models who need an API-compatible endpoint and do not want to run GPU
infrastructure themselves. Start with a few design partners, not a broad consumer
launch.

**Current recommendation.** Build a private pilot around one model already in our
Housekeeper/Strata environment, initially Qwen4 35B A3B if its exact deployment,
license, and hardware fit are verified. Keep our own servers as the known-good
baseline; add one marketplace adapter and one rented-worker class. Do not promise
lowest price or an SLA until measured.

**Go/no-go issue.** Current marketplace GPU rates and public token API prices make
margin highly sensitive to sustained throughput and utilization. Using Akash's
published RTX 3090 average GPU bid ($0.16/GPU-hour), a Qwen4-only sensitivity at the
unverified 300 output tok/s loses about **47% on GPU rent alone at 70% utilization**
and about **3% at 100% utilization**, at a $0.144/M output price. Akash's rate is a
GPU line item, not the full deployment invoice; this excludes CPU/RAM/storage, input
work, and every other service cost. The pilot must prove an all-in contribution
margin customers will support—or the product should target a different
model/workload, a higher service tier, or stay internal.

## 2. Company and product

### The customer problem

- Running an open-model API requires hardware procurement, model deployment,
  upgrades, scaling, monitoring, and failure handling.
- GPU marketplace hosts vary in price, reliability, network conditions, and
  availability; customers generally must manage those tradeoffs themselves.
- A team that wants to change models or providers faces endpoint and operations
  churn.

### Proposed solution and value

Provide one contract and endpoint while the service manages model workers and routes
requests across owned and rented GPU capacity. Customer value is reduced GPU-ops
work, a consistent API, transparent per-model pricing, and managed availability.

The defensible asset is not a claim to own a decentralized network. It is the
Housekeeper control plane, provider provisioning adapters, model/runtime recipes,
measured placement data, customer integration, and the ability to operate an
heterogeneous fleet safely.

### Product boundary

- **Customer edge:** authenticated API gateway, keys, quotas, rate limits, model
  catalog, usage/billing records, OpenAI-compatible responses and streaming.
- **Control plane:** Housekeeper capacity admission, queue-aware routing, worker
  health, scaling decisions, deployment registry, and failover.
- **Worker plane:** our existing GPU hosts plus explicitly acquired marketplace
  instances running pinned model/runtime images.
- **Provider boundary:** provisioning API and billing adapter for each marketplace.
  Do not add arbitrary marketplace hosts to the trusted Housekeeper peer mesh.

The current Housekeeper API is documented for trusted private networks and is
unauthenticated; it must not be exposed directly to customers. A separate
authenticated public gateway is a launch prerequisite. The current Pyash
OpenAI-compatible adapter is a client path, not a public streaming proxy. See the
[architecture note](<federated-openai-gateway.md>) for the detailed service path.

## 3. Market and competitive position

### Supply and retail snapshots

The [market-rate research](<p2p-inference-market-rates.md>) found, on 2026-12-12:

- **Akash is the verified open-source P2P GPU marketplace** in this comparison:
  its node repo is Apache-2.0 licensed and identifies the network as peer-to-peer.
  The official page showed average GPU bid prices around **$0.16/hour for RTX
  3090**, **$0.34 for RTX 4090**, **$1.67 for A100 80 GB**, and **$2.55 for H100**.
  These are GPU line items; actual accepted deployments also bill CPU, RAM, and
  storage, and cluster pricing must be quoted/measured.
- Nosana is a decentralized GPU marketplace with its own OpenAI-compatible inference
  API. Its public market API showed RTX 3090 Community/Premium provider rewards of
  **$0.1309/$0.1745 per GPU-hour**; with its 10% fee, the approximate buyer rates are
  **$0.144/$0.192 per GPU-hour**, paid in volatile NOS. Its A100 80 GB Community /
  Premium rates imply about **$0.675/$0.900** buyer cost, and H100 about
  **$1.125/$1.500**. These are API-listed market settings, not reserved-host quotes;
  the snapshot did not establish live capacity. Nosana describes its stack as open
  source, but its current node repo has no recognized license in GitHub metadata, so
  confirm legal licensing before counting it as verified FOSS.
- Vast.ai returned verified one-GPU offers around **$0.170–$0.183/hour for RTX
  3090** and **$0.356–$0.416/hour for RTX 4090**. These were actual API offers, but
  Vast is a proprietary host marketplace—not an open-source P2P network. Offers and
  reliability vary, with bandwidth potentially extra.
- OpenRouter displayed Qwen4 35B A3B at **$0.024/M input / $0.144/M output**,
  DeepSeek V4.1 Flash at **$0.026/$0.260**, Llama 3.3 70B at **$0.10/$0.32**, and
  GLM 5.4 at **$1.20/$4.00**. Provider routes differ; PrimeIntellect, AkashML, and
  io.net already appear as named inference endpoints for some models.

These are dated snapshots, not guaranteed business prices or capacity reservations.
Akash GPU figures exclude other resources; Nosana's job price is token-denominated;
Vast is included only as a proprietary marketplace comparison. OpenRouter is a
visible retail comparison; routes, quantization, quality, context, latency, and
service terms are not necessarily equivalent.

### Positioning

Do not compete only on “we have open models.” Compete on a chosen combination of:

1. **Turnkey operations:** one API and support path rather than customer-managed
   machines and runtimes.
2. **Transparent model/provider identity:** explain which model and route served a
   request; do not silently substitute a model.
3. **Managed capacity:** use queue, latency, model compatibility, and provider health
   to scale or route traffic.
4. **Customer choice:** later offer pinned routes or policy tiers when there is a
   measured reason to choose local/owned vs. marketplace capacity.

Do not claim privacy-preserving inference merely because weights are open or a
provider is decentralized. Marketplace hosts may see prompts. Avoid sensitive-data
customers until contractual, security, and data-handling controls are established.

### Market sizing approach

No reliable serviceable-market estimate has been established. Do not publish a TAM
number yet. Validate reachable demand bottom-up: interview 15–20 qualified teams,
recruit 5 design partners, measure actual monthly token volume and current spend,
and obtain at least 3 written pilot commitments at a stated price.

## 4. Business model and pricing

### Revenue

Start with usage-based billing by model and token class: input tokens, output tokens,
and separately priced cached input where the serving stack can meter it accurately.
Offer API credits/prepaid balance during the closed beta. Avoid unlimited plans,
complex subscriptions, and provider revenue-sharing until cost attribution works.

### Pricing rule

Set a price only after benchmarking. For an output-only sensitivity case, a first-order
lower bound is:

`minimum output price per 1M = all-in deployment $/hour × 1,000,000 / (measured output tok/s × 3,600 × utilization × (1 − target gross margin))`

Here `T` must be aggregate output throughput while actively serving, and utilization
is the fraction of paid hours spent serving. For mixed input/output traffic, base the
decision on a representative replay: measure input and output tokens delivered per
paid hour, compute revenue from both token classes, subtract the complete variable
cost, then calculate the contribution margin. This avoids pretending prompt
prefill is free or allocating its compute arbitrarily. Include storage, bandwidth,
idle/loading time, failed requests, redundancy, gateway costs, billing fees, and
provider price changes. Recompute by model, quantization, GPU class, and service tier.

**Working target:** at least 30% variable gross margin after compute, bandwidth,
model-serving overhead, and payment fees at realistic pilot utilization. This is an
internal go/no-go target, not a claim or customer guarantee. If the market's price
floor is below the sustainable price, do not subsidize traffic indefinitely; find a
higher-value tier/workload or stop that model route.

### Illustrative unit economics (not a forecast)

Use Akash's published RTX 3090 average GPU bid of $0.16/GPU-hour, an output-only
workload generating 300 tokens per second while active, 730 rented hours/month, and
the displayed Qwen4 output price of $0.144/M. The 300 tok/s figure remains
unverified—not a benchmark. This deliberately simplified output-only case excludes
prompt/prefill work, input-token revenue, CPU/RAM/storage in the Akash invoice, and
all other service costs; it is not a mixed-request forecast or an all-in deployment
price.

| Active utilization | Output volume/month | Output revenue/month | GPU line item/month | GPU-only contribution | GPU-only margin |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100% | 788.4M tokens | $113.53 | $116.80 | -$3.27 | -2.9% |
| 70% | 551.88M tokens | $79.47 | $116.80 | -$37.33 | -47.0% |
| 50% | 394.2M tokens | $56.76 | $116.80 | -$60.04 | -105.8% |

At 300 tok/s, Akash GPU rental alone costs about $0.148/M output tokens, already
above the $0.144/M displayed price at 100% utilization. At 70% utilization the GPU-
only loss is ~$37.33/month, before CPU/RAM/storage, bandwidth, serving overhead,
failed work, replicas, gateway, payment fees, and support. A real business case must
replace the average GPU rate with an accepted deployment quote and pilot measurements.

### Other language models: price is not enough

Using the Akash RTX 3090 average GPU line item of **$0.16/hour**, the following
output-only throughput is required just to cover that GPU price at the public retail
output rate:

| Model | Displayed output price / 1M | Break-even output rate at 100% busy | At 70% utilization |
| --- | ---: | ---: | ---: |
| Qwen4 35B A3B | $0.144 | 309 tok/s | 441 tok/s |
| DeepSeek V4.1 Flash | $0.260 | 171 tok/s | 245 tok/s |
| Llama 3.3 70B Instruct | $0.320 | 139 tok/s | 199 tok/s |
| GLM 5.4 | $4.00 | 12 tok/s | 16 tok/s |

Throughput thresholds are rounded upward to the next whole token/second.

These are only revenue-side thresholds, not claims that these models run on one RTX
3090. They differ greatly in weight size, quantization, context, quality, and
hardware needs; a multi-GPU deployment raises total `C` and must use its aggregate
measured throughput. They cover only Akash's GPU bid, not CPU/RAM/storage or service
costs. Higher-priced outputs may sustain better unit economics only if buyers accept
them and actual deployment costs fit. Rates/provider differences are documented in
the [market-rate note](<p2p-inference-market-rates.md>).

### ComfyUI workflows: sell completed jobs, not tokens

ComfyUI is a plausible second product line: customers submit a **curated workflow**
and pay per successful image, batch, or video. This can package value (e.g. a
repeatable edit/upscale/control pipeline) beyond raw model tokens, but the unit of
cost is the whole workflow run, including retries and idle worker time.

For one GPU deployment with hourly price `C`, active workflow time `s` seconds, `n`
accepted outputs, and paid-hour utilization `u`, a simple compute cost per accepted
output is `C × s / (3,600 × n × u)`. Add storage/model loads, CPU, bandwidth,
failed jobs, output delivery, gateway, and support. Measure actual runtime and
successful-output rate for each pinned workflow; node count alone is not a cost
proxy. Start with a small allowlisted set of workflows rather than executing
arbitrary user graphs/custom nodes.

**Illustrative raw cost** using Akash's $0.16/hour average RTX 3090 GPU bid, one
accepted output per run, before non-GPU resources and other overhead:

| Active workflow time | GPU cost at 100% busy | GPU cost at 70% paid-hour utilization |
| ---: | ---: | ---: |
| 1 minute | $0.0027 | $0.0038 |
| 5 minutes | $0.0133 | $0.0190 |
| 10 minutes | $0.0267 | $0.0381 |

These are arithmetic sensitivities, not measured ComfyUI generation times. As a
retail reference, [Black Forest Labs lists FLUX.2 Flex](https://openrouter.ai/black-forest-labs/flux.2-flex)
at **$0.06 per output megapixel** (and $0.06 per input megapixel); this is an API
benchmark, not a claim of same weights, quality, or workflow. Against a $0.06
one-megapixel output price, a 10-minute workflow at 70% utilization leaves about
**37% GPU-only margin** before every other cost. For a 30% GPU-only margin at that
price and utilization, the workflow must finish in about 11.0 minutes or less.

[Comfy Cloud pricing](https://comfy.org/pricing/) also lists managed custom-build
rates of **$3.49/hour for an RTX PRO 6000 (96 GB)** and **$1.75/hour for its 48 GB
MIG**, billed by the second, plus $0.20/GB-month for model storage. Its Standard
annual plan is advertised at $192/year and about 4,560 five-second Wan 2.2 videos
using a specified 640×640, 81-frame, 4-step template—an implied ~$0.042/video if the
annual subscription were allocated only to those outputs. That is a bundled-plan
anchor, not a pure per-video price or an apples-to-apples benchmark. Against that
rough $0.042 clip anchor, a hypothetical five-minute run at the Akash GPU rate and
70% utilization costs ~$0.019 in GPU time (~55% compute-only margin); a ten-minute
run costs ~$0.038 (~10%). The clip settings and hardware differ, so treat this only
as a sensitivity check. Workflow inference is worth testing, but we need our own
wall-clock and completion-rate benchmarks.

## 5. Go-to-market

### Beachhead

Recruit developers and small AI SaaS teams already integrating open-weight models,
particularly teams currently self-hosting or patching together low-cost providers.
They are easier to reach and can give actionable API, latency, and price feedback.
Avoid enterprise claims around privacy, uptime, or compliance until substantiated.
Validate creative-workflow demand as a separate segment: interview a few design or
content teams about repeatable image/video jobs, spend per accepted output, and
acceptable turnaround. Do not count those conversations as LLM API demand.

### Acquisition and pilot offer

1. Publish a concise benchmark and price calculator with methodology and dated
   provider prices.
2. Invite 5 design partners from the Pyash/developer community and direct outreach
   to teams with open-model workloads.
3. Give each partner API credits with a fixed ceiling, one supported model, clear
   beta limits, and a short feedback review.
4. Convert only partners who use the service repeatedly and accept sustainable
   prices; publish anonymized case studies only with permission.

### Early funnel measures

Track qualified conversations, pilot activation, first successful request, weekly
active API keys, 30-day retained teams, token volume by model, support hours per
account, and conversion to paid use. These are test metrics; set numeric targets
after initial interviews rather than inventing demand.

## 6. Operations and technical plan

### Marketplace supply

- Begin with Akash if the open-source P2P requirement stands; verify the accepted
  bid and full invoice through a short provisioning spike. Vast may be a separate
  proprietary-marketplace comparator; test Nosana only after confirming license,
  market availability, token-denominated price, and deployment semantics.
- Start with verified/reliable hosts, known regions, and explicit caps. Treat a
  marketplace reliability score as one signal, not an SLA.
- Bootstrap only a pinned container/runtime/model configuration; health-check before
  registration; drain before release; record provider, GPU, model, quantization,
  image version, and deployment cost per request batch.
- Keep a hard spend ceiling and automatic teardown/alerts. Do not leave warm workers
  running without an approved utilization budget.
- Use our owned fleet as the control comparison and fallback where available; record
  its true marginal cost rather than treating owned compute as free.

### Service and safety requirements

Before public beta: gateway authentication, per-key quotas, usage accounting,
request/response limits, streaming cancellation/backpressure, timeouts, abuse
controls, provider allowlists, SSRF protection, secret management, TLS, audit logs,
and a data-retention policy. Public clients must never reach the unauthenticated
Housekeeper API. External provider data exposure must be disclosed; start with
non-sensitive prompts.

### Operating metrics

Measure per model/provider/GPU: successful tokens/sec under representative concurrency,
input prefill speed, time-to-first-token, inter-token latency, p50/p95 request
latency, error/retry rate, worker load/cold-start time, GPU utilization, delivered
tokens/hour, all-in cost per 1M input/output tokens, gross margin, and cost of
redundancy. Separate model failures from provider outages and customer errors.

## 7. Milestones and decision gates

| Phase | Work | Exit gate |
| --- | --- | --- |
| 0. Feasibility (weeks 1–2) | Confirm target model license/runtime/hardware fit; use an owned GPU baseline; choose one marketplace API; implement a bounded provisioning experiment. | Exact model starts reliably; actual provider invoice and teardown verified; no uncontrolled spend. |
| 1. Private alpha (weeks 3–6) | Build separate authenticated gateway; static provider registry; one model; streaming, usage records, health checks, and operator dashboard. | Correct usage billing, safe isolation, repeatable deploy/drain, measured cost and latency across realistic requests. |
| 2. Design-partner beta (weeks 7–10) | Onboard up to 5 teams with limits; run load/failover tests; tune min-warm vs. cold capacity. | At least 3 partners return weekly and accept tested pricing; no unresolved critical security issue; margin meets target at observed load or pricing is revised. |
| 3. Commercial decision (weeks 11–12) | Review provider concentration, support burden, model license, unit economics, retention, and customer commitments. | Launch only if contribution margin is positive with the 30% internal target under a defensible utilization scenario and service performance is acceptable. Otherwise extend research or stop. |
| 4. Expansion (after gate) | Add second marketplace, models, regions, and service tiers one at a time; then pilot a small set of curated ComfyUI job APIs if discovery supports it. | Each addition passes fit, reliability, security, and cost gates; each workflow has an allowlisted graph and positive per-success economics at measured utilization. |

Timing is a planning estimate and depends on available engineering capacity; it is
not a delivery commitment.

## 8. Financial plan and resources

### Known cost floor

At Akash's published GPU averages, one RTX 3090 GPU line costs about
**$116.80/month** ($0.16 × 730 hours) and one RTX 4090 about **$248.20/month**
($0.34 × 730), before CPU/RAM/storage or service costs. Multi-GPU deployments
multiply GPU cost, and the accepted provider bid determines the actual deployment
bill. This is not the total company operating budget. Vast offer prices remain a
separate proprietary-marketplace comparison.

### Costs to quote or measure before asking for capital

- Gateway/control-plane hosting, monitoring, logs, storage, bandwidth, and egress.
- Marketplace worker time, model loading, failed starts, warm capacity, and redundant
  workers.
- Engineering, on-call/support, payment processing, taxes, legal review, insurance,
  model-license compliance, and security testing.
- Customer acquisition and any credits/promotions.

No funding amount or revenue forecast is proposed because engineering availability,
market demand, staffing, infrastructure overhead, and target launch geography are
not yet specified. Build a bottom-up cash plan after the private-alpha workload and
customer interviews; cap pilot spend before provisioning external GPUs.

## 9. Main risks and responses

| Risk | Response |
| --- | --- |
| Low utilization erases compute margin | Scale down aggressively, use owned capacity where cost-effective, gate warm pools, set prices from measured total cost. |
| Cheapest provider routes undercut our token price | Compete on managed reliability/latency/choice or decline unsustainable workloads; don't assume lowest-price wins. |
| Host outage, churn, or inconsistent GPUs | Vetted pool, health checks, bounded retries, drain/failover, capacity headroom, provider diversity after pilot. |
| Model does not fit or performs poorly on selected GPU | Benchmark exact weights, quantization, context, and concurrency before opening the route. |
| Prompt exposure or malicious provider | Disclose third-party processing, allowlist providers, use non-sensitive beta traffic, contract and security review. |
| Billing mismatch or abuse | Meter at gateway, per-key quotas, request caps, reconciliation, usage alerts, abuse/takedown process. |
| Model license or provider terms prohibit use | Review the exact weights' license and marketplace terms before commercial serving. |
| Public endpoint exposes privileged control plane | Separate gateway auth/network boundary; never expose current unauthenticated Housekeeper API. |

## 10. Decisions required from the owner

Before commercial implementation, confirm: (1) how much pilot spend is acceptable;
(2) which owned GPU/model is the baseline; (3) preferred first marketplace and
regions; (4) whether the launch is public API or invite-only; (5) target customers
and jurisdiction; (6) whether third-party hosts may receive customer prompts; and
(7) who owns billing, support, legal, and on-call duties.

**Bottom line:** proceed with a capped, measurement-first private pilot. The opportunity
is the managed Housekeeper service, not cheap GPUs by themselves. Do not launch a
public paid endpoint or claim margin until model-level throughput, utilization,
complete variable cost, and customer willingness to pay are demonstrated.
