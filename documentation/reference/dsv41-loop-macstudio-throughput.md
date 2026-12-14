# DeepSeek-V4.1 looped pack: Mac Studio throughput

Measured decode throughput for the `dsv41-loop-eval` kit on the Mac Studio
peer, recorded so the number can be compared against a replacement model
without re-downloading 316 GB. This is a throughput datum, not a quality
result: no LiveCodeBench or Criterion evaluation was run.

## Deployment

| Item | Value |
| --- | --- |
| Host | Mac Studio M1 Ultra (`Mac13,2`), 64 GB unified memory |
| OS | macOS 27.2.1 |
| Engine | `sushi` 1.9.1 (bundled in `dsv41-loop-friend-eval-kit`), MLX |
| Pack | `beamster/DeepSeek-V4.1-Flash-1017-Sushi-STQ-1.75bpw`, 316 GB, 95 files |
| Adapter | `r5a-000300` from the kit, `--loop-depth 2` |
| Context | 36,864 (`--ctx-size 36864`) |
| Server | bare `sushi --serve` on loopback, not the eval harness |

The engine warns that 1.75 bpw sits below the pack's documented 96 GB tier for a
64 GB machine and expects to run with an SSD expert budget. Every measurement
below is therefore streaming routed experts from NVMe.

## Measurements

Three sequential 512-token completions after one warmup, `temperature: 0`,
counting the `usage.completion_tokens` the server reports.

| Expert cache | `--ssd-prefetch` | Cache hit rate | tok/s |
| --- | ---: | ---: | ---: |
| 28 GiB (39 slots/layer) | 0 | 72.5% | 3.58 |
| 40 GiB (74 slots/layer) | 0 | 84.9% | 4.84 |
| 40 GiB (74 slots/layer) | 8 | 85.5% | 5.03 / 5.32 / 4.89 (mean 5.08) |

Cache hit rate is `expert_stream.hits / expert_stream.routes` from
`GET /metrics.json`; it is the dominant factor. At 72.5% the server read 1.15 TB
from SSD during the test; both 40 GiB runs held near 85.5%, averaged 320 ms per
forward, and read roughly 475 GB.

Short completions measured below the sustained rate because prefill and the
first SSD fills dominate: 64 tokens gave 2.73 and 3.87 tok/s, 128 tokens 3.92 and
3.89, 256 tokens 4.08 and 4.11.

## Constraints

- 40 GiB is the practical ceiling on 64 GB. Preflight required 41.5 GB against
  46.5 GB free, and resident memory reached 37.8 GB. Larger budgets would swap.
- These are decode-only rates. Prefill runs separately, so long prompts add
  latency on top of the quoted per-token figure.
- Every completion reported `reasoning_tokens` equal to the full completion
  budget, so visible output advances more slowly than the token rate suggests.
- The same machine previously served the Strata `ist-das-2.00bpw` pack at about
  0.7 tok/s as reported by the operator. The sushi path is roughly 7x faster,
  but both remain far below the small-model baselines (for example 61.17 tok/s
  for warm `qwen3.5:9b` on this host) recorded in the
  [throughput-aware routing table](../../container/gpu-housekeeper/README.md#throughput-aware-routing).

## Reproducing

The pack is installed under `~/.sushi/models/beamster/`; the kit and adapter are
under `~/.dsv41-loop/dsv41-loop-friend-eval-kit`. Use a port other than Ollama's
`11434` so the Housekeeper can register the server as a `llama.cpp-openai`
runtime:

```sh
K=$HOME/.dsv41-loop/dsv41-loop-friend-eval-kit
P=$HOME/.sushi/models/beamster/DeepSeek-V4.1-Flash-1017-Sushi-STQ-1.75bpw
"$K/bin/darwin-arm64/sushi/sushi" --serve --model "$P" --port 18082 \
  --ctx-size 36864 --loop "$K/adapters/r5a-000300" --loop-depth 2 \
  --ssd-budget-gb 40 --no-vision --ssd-prefetch 8
```

Wait for `GET /v1/models` to report `state: ready` before timing; loading takes
roughly 80 seconds. Read counters from `GET /metrics.json`.
