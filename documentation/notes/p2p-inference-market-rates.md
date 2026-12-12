# P2P GPU market rates and turnkey inference margin

**Snapshot:** 2026-12-12. USD. This assesses the intended product: GPU Housekeeper
provisions and load-balances model servers on third-party marketplace GPUs; we sell
turnkey OpenAI-compatible inference, not raw GPU hours. These are public snapshots,
not firm quotes. No GPU rental or throughput benchmark was purchased/performed.

## Wholesale supply: rent GPUs, then operate inference

| Source | GPU | Snapshot hourly rate | Basis / caveat |
| --- | --- | ---: | --- |
| Akash | RTX 3090 24 GB | $0.16/GPU-h | Network average from independent provider bids; CPU/RAM/storage also cost extra. |
| Akash | RTX 4090 24 GB | $0.34/GPU-h | Same; GPU line item only. |
| Vast.ai | RTX 3090 24 GB | $0.170–$0.183/h | Live API query: five cheapest verified, rentable, 1-GPU on-demand offers with a direct port; reliability 0.973–0.996. Uses `dph_total`; bandwidth is separately billed. |
| Vast.ai | RTX 4090 24 GB | $0.356–$0.416/h | Same filter; five offers, reliability 0.943–0.999. |

Akash labels its page rates as average bid prices (updated Dec. 12). Vast's are
one-time offers, so availability, region, host quality, and rate move. Vast also
warns that storage and bandwidth may add cost. These prices do not imply that a
particular model fits on one GPU: larger models, quantization, KV cache, batching,
and availability may require multiple GPUs or a more expensive configuration.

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

Using the low-end Vast 3090 offer ($0.17/h) and Qwen4's $0.144/M output comparison:

| Sustained output rate (sensitivity only; not benchmarked) | GPU cost / 1M output | Gross token-only margin at 100% busy | At 50% busy |
| ---: | ---: | ---: | ---: |
| 100 tok/s | $0.472 | -228% | -556% |
| 300 tok/s | $0.157 | -9% | -118% |
| 500 tok/s | $0.094 | 34% | -31% |

At $0.17/h, Qwen4 needs about **327 output tok/s at 100% utilization**, or **654
tok/s at 50%**, merely to cover the GPU charge at the cheapest displayed token
price. At Vast's $0.356/h 4090 rate the corresponding break-even is about **687
tok/s** at 100% (1,373 tok/s at 50%). At Akash's $0.16/h 3090 average it is ~309
tok/s at 100%. These are not profit forecasts: add all service costs, and verify
actual model fit, throughput, request mix, and effective utilization.

Output-only break-even for a $0.17/h deployment at 100% utilization is roughly 327
tok/s for Qwen4, 182 for DeepSeek V4.1 Flash, 148 for Llama 3.3 70B, or 12 for GLM
5.4, using the displayed retail output prices above. At 50% utilization, double each
threshold. This is a unit-cost comparison only—not evidence that one $0.17 GPU can
fit or serve those models; larger deployments' total hourly costs must be substituted.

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

Akash and Vast are practical GPU-rental marketplaces for this design; they rent
machines rather than selling inference tokens. Petals is a cooperative distributed
inference project and Gensyn REE documents reproducible inference/model support, but
this research did not find a comparable current commercial GPU-hour rate card for
either. Treat those as separate backend possibilities, not priced supply in this
estimate.

## Sources

- [Akash GPU pricing](https://akash.network/pricing/gpus/) — GPU-hour averages; pricing page states updated Dec. 12, 2026.
- [Akash usage calculator](https://akash.network/pricing/usage-calculator/) — deployment estimates depend on chosen resources and provider bids.
- [Vast instance pricing](https://docs.vast.ai/guides/instances/pricing.md) — marketplace pricing, seconds billing, compute/storage/bandwidth, instance types.
- [Vast offer-search API example](https://docs.vast.ai/api-reference/hello-world.md) and [search fields](https://docs.vast.ai/cli/reference/search-offers.md) — API query fields and offer composition; live snapshot queried at `https://console.vast.ai/api/v0/bundles/` for verified rentable offers.
- [Vast GPU benchmarking guide](https://docs.vast.ai/guides/serverless/choosing-gpus.md) — benchmark actual template performance and rental dollars/hour before capacity planning.
- OpenRouter model pages: [Qwen4 35B A3B](https://openrouter.ai/qwen/qwen4-35b-a3b), [DeepSeek V4.1 Flash](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017), [Llama 3.3 70B](https://openrouter.ai/meta-llama/llama-3.3-70b-instruct), [GLM 5.4](https://openrouter.ai/z-ai/glm-5.4).
- OpenRouter provider endpoint catalogs: [Qwen4](https://openrouter.ai/api/v1/models/qwen/qwen4-35b-a3b/endpoints), [DeepSeek Flash](https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash-1017/endpoints), [Llama 3.3 70B](https://openrouter.ai/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints), [GLM 5.4](https://openrouter.ai/api/v1/models/z-ai/glm-5.4/endpoints).
- [Petals project](https://github.com/bigscience-workshop/petals) and [Gensyn REE supported models](https://docs.gensyn.ai/tech/ree/supported-models.md) — technical capability references; no comparable commercial rate card identified.
