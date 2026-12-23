# seppia and n-gram-table streaming

Working note captured 2026-12-12. Two things: (1) what `seppia` is and whether we
should care, and (2) how we could do our own n-gram-table streaming, possibly by
touching the Strata path.

## 1. What seppia is

`seppia` is a bare-metal C++20 / CUDA single-binary inference engine for
Qwen4-35B-A3B and Inkling-2-Mini. It is **not a new model** — it is an engine for
the same Qwen4-35B-A3B family we already route through the Housekeeper.

- Repos: the linked fork is `zengjiajun0623/seppia` (branch `ple-aio`); the README
  points installs/releases at the upstream `sfumaato-ai/seppia`.
- Created 2026-12-11 (one day before this note), 5 stars, 0 forks, self-labelled
  "super early beta." Nothing here is battle-tested.
- License is **BUSL-1.1**, not OSI open source: free for personal / academic /
  evaluation and commercial use under **$1M** revenue/funding. A *hosted inference
  API*, production at >= $1M, or custom MoE/quantization kernels require a paid
  enterprise license. Relevant if we ever want to serve it rather than run it.
- The README carries an "Anthropic has banned us for developing this" banner with a
  screenshot. That is unverifiable and reads as a marketing stunt; treat it as a
  credibility signal, not a technical claim.
- Install is `curl | sh` (Linux) / `irm | iex` (Windows) from a one-day-old repo.
  Do not pipe that to a shell on a box holding our models without inspecting it.

### Headline claims

From the tweet (Qwen4-35B-A3B on one RTX 3090 Ti, seppia vs Strata):

- 395 tok/s generation (+33% over Strata)
- 6.4K tok/s prompt reading (2x)
- same UD-Q4_K_XL weights, 256K context
- "our patch lets the 38 GB BF16 n-gram table run from SSD at RAM speed"

From the README (RTX 4090, 24 GiB):

- 718 tok/s live chat; up to 906 tok/s code (DFlash2 drafter), 787 tok/s Native MTP
- 1,048,576 native context + Vision on one 24 GiB GPU via SealKV 2-bit KV +
  elastic VMM `--kv-grow`
- "zero Python," native OpenAI (`/v1/chat/completions`, `/v1/responses`),
  Anthropic (`/v1/messages`), and built-in chat UI endpoints

## 2. The part worth stealing: n-gram-table streaming

Qwen4-35B-A3B carries a large n-gram table (~20B params / ~38 GB BF16 per the
tweet) that does **not** fit in VRAM alongside the weights. seppia's trick is to
**stream that table from host RAM / SSD instead of loading it into the GPU**
(`--embed-host`, advertised as "0.00 GiB VRAM"). That is what lets a 35B-A3B MoE
plus a huge context fit on a 24 GB card.

Supporting techniques, all legitimate and well-known, put together aggressively:

- **SealKV** 2-bit KV-cache trellis-coded compression + elastic VMM KV growth
  (`--kv-grow`) for 1M context on 24 GiB.
- **Speculative decoding** via DFlash2 and Native MTP drafters — this is what
  produces the big tok/s numbers. Speculative decoding inflates measured tok/s, so
  the 700–900 tok/s figures are not apples-to-apples chat throughput; the "+33%
  over Strata" number is a specific 256K-context config.
- Prebuilt fatbins for RTX 3090 `sm_86`, 4090 `sm_89`, Blackwell `sm_120`.

## 3. Relevance to our stack

We run the same model family through the GPU Housekeeper:

- mriczo: `qwen4-35b-a3b-ud-iq4-xs` (IQ4, vision) on a 24 GB RTX 3090 — `sm_86`,
  which seppia targets.
- swac: `qwen4-35b-a3b-compact` on a 12 GB RTX 3060.

We own the Strata runtime ourselves. It runs on our machines as a versioned
`.strata` build (e.g. `strata-q4-lite 0.1.77`) served over HTTP at `:8081`. The
Housekeeper reaches it through `request_strata_json`
(`GPU_HOUSEKEEPER_STRATA_RUNTIME_URL`), and the `qwen4` alias is just our load
balancer across hosts. We also own the Pyash-side glue
(`program/runtime/criterion/strata.mjs`, `module/mind_strata.pya`) and the context
agent (`strata_context_agent.py` / `_helper` / `_client`). So the Strata engine is
ours to modify.

We also already have a `qwen4_fast` runtime (OpenAI-compatible, context length
1048576, `GPU_HOUSEKEEPER_QWEN4_FAST_VRAM_REQUIRED_MB=22500`) — a ready template
for wiring in another OpenAI-speaking engine.

## 4. How we could do our own n-gram-table streaming

Three options, roughly in order of effort:

**Option A — modify Strata (we own it).** Add a host-RAM/SSD streaming path for the
n-gram table (mmap the table, warm the page cache, prefetch into the kernel lookup
path) so the table lives in host memory instead of VRAM. Since we own the Strata
runtime and the machines, this is fully in our control with no upstream dependency.
This is the "own it" path and is now unblocked.

**Option B — integrate seppia as a Housekeeper runtime.** seppia already
implements n-gram streaming and exposes OpenAI/Anthropic endpoints. Add a `seppia`
runtime entry the way `qwen4_fast` and `llama.cpp` are wired: point the Housekeeper
at seppia's endpoint, register the model/alias, and let routing, queueing, and
capacity admission work as they do today. Fastest and lowest-risk path to actually
getting n-gram streaming running on our hardware. Trade-offs: BUSL-1.1 license (fine
for personal/academic use under $1M; a hosted API would need a license) and very
young, unaudited software.

**Option C — streaming sidecar.** Keep Strata for the weights and add a sidecar that
serves the n-gram table from host RAM. Most complex, least clear payoff. Not
recommended.

**Recommendation:** now that we own Strata, Option A (modify Strata, using seppia's
streaming design as the blueprint) is the cleaner long-term path — one engine, one
integration, our own code path, no dependence on a young BUSL-1.1 codebase. Option B
(bolt seppia in beside Strata as a runtime) is faster to prototype but adds a second,
unaudited runtime we'd have to trust. Lean Option A; prototype seppia sandboxed only
to validate the n-gram-streaming claim on our hardware first.

## 5. Open questions / next steps

- Prototype seppia sandboxed on mriczo to validate the "n-gram table from SSD at
  RAM speed" claim on our own disk/RAM before committing to a Strata change.
- Decide whether n-gram streaming is worth it at all for our current context
  lengths (Strata default is 32768; seppia's headline is 256K–1M). If we never run
  long contexts, the benefit may not justify the work.
- If we go Option A, locate the Strata engine source on the machines and scope the
  mmap/prefetch change for the n-gram table.