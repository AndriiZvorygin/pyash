# CommandCode overflow for low-tier jobs

Free CommandCode models act as external capacity when the local fleet is
saturated, so low-tier text work does not queue behind GPU jobs.

## Provider API

OpenAI-compatible chat completions at
`https://api.commandcode.ai/provider/v1`, with a Bearer API key and a stable
`CommandCode-Session-Id` header per conversation. A browser User-Agent is
required (Cloudflare returns 1010 otherwise). The key lives only in the
Housekeeper `.env` (`GPU_HOUSEKEEPER_COMMANDCODE_API_KEY`); overflow is
disabled entirely when it is unset.

## Measured free models (2026-12-23)

`command/commandcode_bench.py`, 2 reps × 10 tasks (6 low-tier text tasks,
4 coding tasks), queue-adjusted first-token latency:

| Model | HTTP ok | Low-tier correct | Low median | High-tier correct |
| --- | ---: | ---: | ---: | ---: |
| `reflection/beam-contributor:free` | 100% | 92% | 1.0 s | 50% |
| `recursive/flint-v1.1:free` | 100% | 92% | 8.0 s | 62% |
| `stealth/crux-alpha:free` | 100% | 100% | 5.3 s | 75% |
| `stealth/glyph-cluster:free` | 58–75% | 58% | 2.4 s | 50% |

Glyph Cluster is unreliable and excluded. The fallback chain is Beam →
Flint → Crux. Free models are fit for text processing, not coding (50–75%
correctness on small Python/SQL tasks), so high-tier jobs never overflow.

## Routing

`housekeeper_policy/tiering.py` classifies jobs: an explicit `jobTier`
(`low`/`high`), an `llm-low` model alias, or a zero-cost local scan of the
latest user turn (code fences, coding hints, tools, or >4096 chars → high;
text-processing verbs → low; anything else → high). At submit time, when
the Housekeeper already has ≥ `GPU_HOUSEKEEPER_COMMANDCODE_OVERFLOW_CONCURRENT`
(default 3) in-flight (queued or running) jobs and a job is low-tier, has
no explicit target host and no session affinity, it is rewritten to
`runtimeName: commandcode` and runs on a dedicated non-GPU gate with
unlimited concurrency. The executor enforces a 256-token floor because
free reasoning models otherwise burn small budgets on hidden reasoning
and return empty content.

Live proof (2026-12-23): three pinned Glimmer jobs in flight, a fourth
low-tier summary job routed with `selectionPolicy: commandcode-overflow`,
answered by `reflection/beam-contributor:free`.
