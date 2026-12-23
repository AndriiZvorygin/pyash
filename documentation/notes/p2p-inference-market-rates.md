# P2P GPU market rates and turnkey inference margin

**Snapshot:** 2026-12-12. USD. This assesses the intended product: GPU Housekeeper
provisions and load-balances model servers on third-party marketplace GPUs; we sell
turnkey OpenAI-compatible inference, not raw GPU hours. These are public snapshots,
not firm quotes. No GPU rental or throughput benchmark was purchased/performed.

## What counts as open-source P2P here

**Akash is the verified open-source P2P network in this price comparison.** Its
[node repository](https://github.com/akash-network/node) is Apache-2.0 licensed and
describes Akash as a peer-to-peer cloud-computing network. Its GPU pricing page shows
average prices from independent provider bids. **Vast.ai is not open-source P2P**;
its actual host offers are retained below only as a proprietary marketplace
comparison. Nosana is another decentralized GPU marketplace and offers an
OpenAI-compatible inference API, but its official docs' open-source claim needs a
license check: GitHub currently reports no recognized license for the
[nosana-node repository](https://github.com/nosana-ci/nosana-node). I therefore list
its public rates separately without counting it as confirmed OSI-licensed supply.

## Wholesale supply: rent GPUs, then operate inference

| Source / classification | GPU / market | Snapshot hourly rate | Basis / caveat |
| --- | --- | ---: | --- |
| Akash (open-source P2P) | RTX 3090 24 GB | $0.16/GPU-h | Official network average provider bid; GPU line item only; CPU/RAM/storage add cost. |
| Akash (open-source P2P) | RTX 4090 24 GB | $0.34/GPU-h | Official network average provider bid; GPU line item only. |
| Akash (open-source P2P) | A100 80 GB | $1.67/GPU-h | Official network average provider bid; GPU line item only. |
| Akash (open-source P2P) | H100 80 GB | $2.55/GPU-h | Official network average provider bid; GPU line item only. |
| Nosana (decentralized; license unverified) | RTX 3090 Community | ~$0.144/job GPU-h | Public API: provider reward $0.1309/h; job rate 0.000143 NOS/s and 10% network fee. USD equivalent is approximate and NOS-denominated. |
| Nosana (decentralized; license unverified) | RTX 3090 Premium | ~$0.192/job GPU-h | Public API: provider reward $0.1745/h; job rate 0.0001914 NOS/s and 10% network fee. USD equivalent is approximate and NOS-denominated. |
| Nosana (decentralized; license unverified) | A100 80 GB Community / Premium | ~$0.675 / $0.900/job GPU-h | Provider rewards $0.61364 / $0.8181 per hour, plus 10% network fee; billed in NOS. |
| Nosana (decentralized; license unverified) | H100 Community / Premium | ~$1.125 / $1.500/job GPU-h | Provider rewards $1.0227 / $1.3636 per hour, plus 10% network fee; billed in NOS. |
| Vast.ai (proprietary marketplace) | RTX 3090 24 GB | $0.170–$0.183/h | Live API query: five cheapest verified, rentable, 1-GPU on-demand offers with a direct port; reliability 0.973–0.996. Uses `dph_total`; bandwidth separately billed. |
| Vast.ai (proprietary marketplace) | RTX 4090 24 GB | $0.356–$0.416/h | Same filter; five offers, reliability 0.943–0.999. |

Akash labels its rates as average bid prices, updated Dec. 12; its usage calculator
says the accepted provider bid determines the actual deployment bill and GPU rates
are separate from CPU, memory, and storage. Nosana's public API snapshot exposed
market prices but returned empty `nodes` arrays, so it is not proof of immediately
available capacity. The approximate Nosana buyer USD rates below are calculated as
`API usd_reward_per_hour × 1.10` for its stated 10% fee; actual billing is in NOS/s,
so both the live market rate and NOS/USD conversion must be checked before quoting.
Vast's rows are actual one-time offers, so availability, region, host
quality, and rates move; they are not OS P2P prices. None of these prices proves a
model fits on one GPU: larger models, quantization, KV cache, batching, and
availability may require multiple GPUs or a more expensive configuration. Akash's
A100/H100 figures are per-GPU averages, not cluster quotes; for illustration, eight
H100s at the average rate imply a $20.40/hour GPU component only if a single provider
actually offers that co-located cluster. Interconnect, host topology, CPU/RAM/storage,
and availability can change the real quote. Nosana's 8×A5000 market had no USD reward
value in the API snapshot, so I do not infer a cluster price for it.

## Retail API benchmarks and decentralized-provider routes

OpenRouter's displayed per-model rate is a buyer-facing comparison, not a guaranteed
price we can charge. Prices vary by provider, quantization, and service tier.

| Open-weight model | OpenRouter displayed input / output per 1M | Example named provider routes |
| --- | ---: | --- |
| Qwen4 35B A3B | $0.024 / $0.144 | PrimeIntellect Flex $0.030 / $0.180; AkashML FP8 and io.net FP8 $0.060 / $0.360; PrimeIntellect Fast $0.12 / $0.72. |
| DeepSeek V4.1 Flash | $0.026 / $0.260 | PrimeIntellect route listed at $0.194 / $0.70; other providers vary substantially. |
| Llama 3.3 70B Instruct | $0.10 / $0.32 | AkashML FP8 $0.20 / $0.52. |
| GLM 5.4 | $1.20 / $4.00 | PrimeIntellect route $1.20 / $4.00; several other routes list $1.40 / $4.40. |

These OpenRouter entries show that some providers already expose turnkey token APIs
(the API catalogs name PrimeIntellect, AkashML, and io.net). Their listed prices are
useful competitor benchmarks, not wholesale GPU costs and not proof that every
provider uses a decentralized supply path. A retail gateway must compete on price,
quality, latency, reliability, or privacy—not just reuse the same model name.

## What the raw GPU rate implies

For an hourly GPU deployment cost `C` and **measured sustained output throughput**
`T` tokens/second, output-only GPU cost is:

`GPU cost per 1M output tokens = C × 1,000,000 / (T × 3,600)`

This simplified comparison excludes prompt/prefill work, idle capacity, model load,
failed requests, replicas, gateway operations, payment fees, and applicable extra
storage/bandwidth. At utilization `u`, divide cost/token by `u`; a 50%-busy worker
costs twice as much per token as a continuously busy one. The whole deployment's
hourly price and aggregate throughput must be used for multi-GPU models.

Using Akash's official RTX 3090 average GPU bid ($0.16/GPU-h) and Qwen4's
$0.144/M output comparison:

| Sustained output rate (sensitivity only; not benchmarked) | GPU cost / 1M output | Gross token-only margin at 100% busy | At 50% busy |
| ---: | ---: | ---: | ---: |
| 100 tok/s | $0.444 | -209% | -517% |
| 300 tok/s | $0.148 | -3% | -106% |
| 500 tok/s | $0.089 | 38% | -23% |

At Akash's $0.16/h 3090 average, Qwen4 needs about **309 output tok/s at 100%
utilization**, **441 tok/s at 70%**, or **618 tok/s at 50%**, merely to cover the
GPU charge at the cheapest displayed token price. At Akash's $0.34/h 4090 average,
the corresponding break-even is about **656 tok/s** at 100% (1,312 tok/s at 50%).
These are not profit forecasts: the Akash price is only the GPU line item; add CPU,
RAM, storage, serving costs, and verify actual model fit, throughput, request mix,
and effective utilization.

Output-only break-even for a $0.16/h deployment at 100% utilization is roughly 309
tok/s for Qwen4, 171 for DeepSeek V4.1 Flash, 139 for Llama 3.3 70B, or 12 for GLM
5.4, using the displayed retail output prices above. At 50% utilization, thresholds
are 618, 342, 278, and 23 tok/s respectively. This is a unit-cost comparison
only—not evidence that one $0.16 GPU can fit or serve those models; larger
multi-GPU deployments' full hourly costs must be substituted.

## Takeaway

**There is possible margin, but no validated margin yet.** The raw-market path is
plausible: Housekeeper's provisioning, health checks, routing, and scaling are the
turnkey product and determine utilization-adjusted cost. But at low advertised
Qwen4 output prices, one low-cost GPU needs high sustained throughput and near-full
utilization just to approach GPU break-even. A practical pilot should benchmark the
exact model/quantization and prompt/output mix on a small rented worker, capture the
actual all-in hourly invoice and serving tokens/sec, then test Housekeeper's
scale-up/scale-down and failover behavior. Don't advertise margin until that test
includes idle time, input tokens, bandwidth, and required redundancy.

**Bottom line:** Akash is the strongest fit for the specifically requested
open-source P2P GPU-hour backend. Nosana is a real decentralized GPU marketplace
with an inference API and useful current rates, but its node repository currently
has no recognized open-source license in GitHub metadata, so verify licensing before
calling it FOSS. Vast's queried offers are real marketplace listings, but Vast is a
proprietary marketplace—not an open-source P2P network. Petals is cooperative
inference rather than a GPU-hour rental market; Golem is P2P compute, but this
research did not verify a comparable current GPU rate card and model-serving GPU
supply. Gensyn REE is a runtime/model-support layer, not priced GPU supply.

## Sources

- [Akash GPU pricing](https://akash.network/pricing/gpus/) — GPU-hour averages; pricing page states updated Dec. 12, 2026.
- [Akash usage calculator](https://akash.network/pricing/usage-calculator/) — provider bids determine actual deployment cost; CPU, memory, and storage are separate from the GPU average.
- [Akash node source](https://github.com/akash-network/node) — Apache-2.0 license and P2P network description.
- [Nosana public market API](https://api.nosana.com/api/markets) — GPU market rates and NOS/sec billing fields, queried Dec. 12, 2026.
- [Nosana GPU market docs](https://learn.nosana.com/inference/gpu-markets.html) and [OpenAI-compatible inference API docs](https://learn.nosana.com/llm/) — market pricing and token-serving service.
- [Nosana project introduction](https://learn.nosana.com/about/introduction.html) and [node repository](https://github.com/nosana-ci/nosana-node) — project describes open-source decentralized compute; GitHub currently shows no recognized license for the node repo.
- [Vast instance pricing](https://docs.vast.ai/guides/instances/pricing.md) — marketplace pricing, seconds billing, compute/storage/bandwidth, instance types.
- [Vast offer-search API example](https://docs.vast.ai/api-reference/hello-world.md) and [search fields](https://docs.vast.ai/cli/reference/search-offers.md) — API query fields and offer composition; live snapshot queried at `https://console.vast.ai/api/v0/bundles/` for verified rentable offers.
- [Vast GPU benchmarking guide](https://docs.vast.ai/guides/serverless/choosing-gpus.md) — benchmark actual template performance and rental dollars/hour before capacity planning.
- OpenRouter model pages: [Qwen4 35B A3B](https://openrouter.ai/qwen/qwen4-35b-a3b), [DeepSeek V4.1 Flash](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017), [Llama 3.3 70B](https://openrouter.ai/meta-llama/llama-3.3-70b-instruct), [GLM 5.4](https://openrouter.ai/z-ai/glm-5.4).
- OpenRouter provider endpoint catalogs: [Qwen4](https://openrouter.ai/api/v1/models/qwen/qwen4-35b-a3b/endpoints), [DeepSeek Flash](https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash-1017/endpoints), [Llama 3.3 70B](https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints), [GLM 5.4](https://openrouter.ai/api/v1/models/z-ai/glm-5.4/endpoints).
- [Petals project](https://github.com/bigscience-workshop/petals) and [Gensyn REE supported models](https://docs.gensyn.ai/tech/ree/supported-models.md) — technical capability references; no comparable commercial rate card identified.
