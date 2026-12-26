![Pyash](icon.png)

# Pyash

Pyash is a sentence-based programming language, runtime, intelligence-work framework, and digital content curation and creation ecosystem. It treats grammar as the API surface: programs are made of typed sentences, the runtime dispatches them by signature, and the same program can be interpreted directly or compiled to JavaScript and C. Pyash is also the foundation layer for HelpOS.ca: it supplies the durable language, refinery, agent, artifact, content, and model-orchestration primitives that HelpOS workflows build on.

In practice, this repo is both:

- a language implementation, with parser, interpreter, compiler, memory model, and specs;
- an execution platform for large-scale intelligence work: model/tool orchestration, artifact-producing refineries, channels, durable agent workflows, and evaluation;
- a digital content ecosystem for researching, curating, transforming, creating, validating, and publishing durable media and knowledge artifacts;
- the Pyash-first foundation for HelpOS.ca and its evidence-preserving ingestion, review, and publishing workflows.

Pyash sentences use a speakable subject-object-verb style such as `exists su name counter ob num 7 be number ya`. Verbs like `plus`, `subtract`, `multiply`, `divide`, `invert`, `giant`, `tiny`, `equally`, `understand`, `read`, `mind`, and `chip` route to concrete implementations based on case and type signatures rather than positional arguments.

**New here?** Try it in 30 seconds — no model, network service, or
configuration needed:

```bash
git clone https://gitlab.com/pyac/pyash.git && cd pyash
npm ci
./run examples/pyash/hello-world.pya
```

Then follow the [getting-started guide](documentation/getting-started.md) for
the REPL, your first program, and tests.

The runtime is native ESM Node.js, uses the built-in `node:test` runner, and keeps normative specs under `documentation/specifications/`.

## What This Project Is

Pyash is not just a parser or a small DSL. The repo currently spans:

- interpretation of `.pya` sentence programs;
- compilation to JavaScript and C with parity-focused quizzes;
- deterministic JSON/CSV/YAML round-trips across interpreter and compiler paths;
- configuration and module wiring using `be map def` as a core baseline;
- mind/tool/MCP integration and run recording;
- refinery-style pipelines that produce artifacts, newspapers, and stage outputs;
- agent, channel, and operational command surfaces for longer-running workflows.

## Current Architecture

Pyash is the common layer between human meaning, intelligence work, and executable systems:

- `.pya` is the durable program, configuration, workflow, and evidence format. A refinery job keeps its canonical outputs, stage checkpoints, queue decisions, and provenance in parser-readable Pyash artifacts.
- Refineries turn source material into progressively stronger artifacts. A translation refinery, for example, moves from source text through sentence analysis, grammar and vocabulary coverage, sense selection, Pyash projection, and Pyac/VLIW lowering.
- Model-backed work follows the existing Pyash duty and GPU Housekeeper path. The durable queue records the request and result while the Housekeeper owns model admission, GPU capacity, residency, routing, and provider-appropriate discharge.
- HelpOS.ca is a primary application and integration surface for this foundation. Its domain workflows remain authoritative for publication and validation, while Pyash supplies the reusable orchestration, artifact, agent, content, and evaluation machinery.
- Every substantial workflow should remain inspectable and resumable: a run has a stable identity, a job artifact folder, stage records, and newspaper evidence rather than an opaque provider transcript.

This makes Pyash more than a general-purpose scripting language and more than a model wrapper. It is a compositional substrate for curating knowledge, creating digital content, building intelligence workflows, and replaying their evidence.

If you want the conceptual framing, read `documentation/pyash.md`. If you want the normative behavior contract, start at `documentation/specifications/00-index.md`.

## Core Model

The main unit of computation is the sentence.

- A sentence is a flat object with a `mood`, a `be` verb, and zero or more case roles like `su`, `ob`, `fromtext`, `during`, `accordingto`, `fromindex`, or `toindex`.
- Dispatch is signature-first: the runtime chooses behavior from the verb plus the sentence’s case/type shape.
- Facts, definitions, command results, and ceremony bodies all use the same sentence model.
- Memory is last-write-wins by subject name for ordinary facts, while definitions and traces are preserved.
- Ceremonies (`def ...` / `prah`) run in sandpits, where `this` refers to the evoking sentence and `ret` merges back into the caller-visible result.

Typed nouns already used heavily in this repo include numbers, text, filenames, vectors, maps, series, and backend/config objects.

## Quick Example

A minimal fact:

```text
exists su name counter ob num 7 be number ya
```

An imperative:

```text
obj num 3 to num 4 be plus do
```

That command records the command sentence and a result fact (`num 7`).

A conditional:

```text
obj num 3 be tiny from num 5 then obj num 1 to name counter be plus do
```

A file read:

```text
su file be read from filename "quiz/sandpit/compile.txt" do
```

## Why The Repo Is Broad

The codebase combines language implementation and production workflows because Pyash is being developed as an interlanguage for both humans and machines.

- `program/` contains the parser, bridge, memory model, runtime surfaces, motors, and agent internals.
- `command/` contains user-facing CLIs, operational helpers, runners, and configuration flows.
- `module/` contains reusable Pyash modules and refineries.
- `examples/` contains runnable programs that act as onboarding material and regression anchors.
- `quiz/` contains the behavior suite that keeps interpreter/compiler/runtime changes pinned down.

This is why the repo includes both small arithmetic examples and larger channels, Android, media, and model/tool workflows.

## Requirements

- Node 20+ (ESM + built-in test runner)
- For model-backed work, a configured Pyash GPU Housekeeper (`PYA_GPU_HOUSEKEEPER_URL` or the `gpu housekeeper url` Pyash configuration value). The Housekeeper manages queued inference and provider lifecycle; Pyash workflows should use that managed path rather than creating a parallel queue.
- Provider endpoints such as Ollama remain deployment details behind the managed runtime.
- Environment variables are documented in `configure/env.example`

## Install

```bash
git clone --recurse-submodules https://gitlab.com/pyac/pyash.git
cd pyash
npm ci
```

`npm ci` installs the runtime dependencies (including `yaml`, which the core
path imports) and takes a few seconds. The GPU Housekeeper submodule is
optional for language work; clone with `--recurse-submodules` only if you plan
to use `./housekeeper`.

Verify the install with the hello-world example — it needs no model, network,
or configuration:

```bash
./run examples/pyash/hello-world.pya
# Hello, world!
```

For a new here, continue with the
[getting-started guide](documentation/getting-started.md) instead of reading
this README top to bottom.

## Quizzes

Start with a fast smoke check while iterating:

```bash
node --test quiz/core.test.mjs
```

The full suite:

```bash
npm test
npm run quiz
node --test quiz
```

`npm test` runs the root quiz suite and automatically discovers reporter-house tests
when those house checkouts are present under `world/house/`. A checkout without a
house simply has no house tests to discover. Use `PYASH_INCLUDE_HOUSE_TESTS=0 npm test`
for a root-only run; `npm run test:houses` is an explicit house-inclusive alias.

## Quick Start

Run the hello-world program:

```bash
./run examples/pyash/hello-world.pya
```

Then try the REPL:

```bash
node program/main.mjs
```

REPL commands:

- `mem` dumps remembered sentences
- `reset` clears memory
- `quit` exits
- `paste` enters multi-line mode

Run another program:

```bash
./run examples/pyash/add-basic.pya
```

Once the basics work, `pyash configure intro` (after `npm link`) walks through
optional setup — channels, model relays, and agents — in recommended order.
Model-backed work is optional; the language, compiler, and most examples run
without any configured backend.

Run a source refinery toward the VLIW goal:

```bash
./run --verbose --newspaper --run-id love-paragraph-vliw \
  examples/pyash/translate-love-to-vliw.pya
```

The one job produces a result map, `translation.pya`, a VLIW catalog, a `.pyac`
pack, and checkpoint/newspaper evidence under the run artifact folder. Inspect
the durable translation without rerunning the provider work:

```bash
node command/read_translation_refinery.mjs love-paragraph-vliw .
node command/pya_to_json.mjs artifacts/love-paragraph-vliw/translation.pya --pretty
```

See `program/library/translation/README.md` for the source-to-VLIW
pipeline contract and the distinction between canonical conversation/evidence
artifacts and derived machine outputs.

## Downloading A Video For An Agent

The `download-ytdlp.pya` example accepts the source URL and destination filename as positional inputs. It uses Pyash's `be download` video path, so `yt-dlp` handles the media transfer and creates destination directories as needed.

```bash
./run examples/pyash/download-ytdlp.pya \
  'https://www.youtube.com/watch?v=VIDEO_ID' \
  'artifacts/downloads/video.mp4' --verbose
```

The run result reports the exact destination filename. Downloads run non-interactively with quiet output by default; stdin is detached and yt-dlp progress/status output is suppressed while errors remain visible. Pyash also disables yt-dlp plugin directories so third-party plugins cannot unexpectedly launch a visible browser. Firefox cookies can still be read with yt-dlp's built-in `--cookies-from-browser firefox` option, configured locally or passed as a `download extra` option. Explicit `download extra` options can override the quiet/progress defaults. `yt-dlp` must be installed and available on `PATH`; the executing agent also needs the `PYA_NETWORK` permission. Quote the URL and path so shell characters are passed intact.

Run a richer end-to-end example through multiple backends:

```bash
./run examples/pyash/mind-tool-call.pya --newspaper --run-id demo
./command/pyash.mjs examples/pyash/mind-tool-call.pya --newspaper --run-id demo-npx
./runjs examples/pyash/mind-tool-call.pya --newspaper --run-id demo-js
./runc examples/pyash/mind-tool-call.pya --newspaper --run-id demo-c
```

Outputs:

- Newspaper: `newspaper/<run-id>.pya`
- Artifacts: `artifacts/sha256/<first2>/<next2>/<hex><ext>`

## Global `pyash` CLI

Install globally from the repo root:

```bash
npm link
```

Then use from anywhere:

```bash
pyash run examples/pyash/mind-tool-call.pya --newspaper --run-id demo
pyash repl
pyash configure
pyash configure matrix
```

The CLI surface is broader than just `run` and `repl`; see `command/README.md` for the command map and `documentation/reference/pyash-cli-modules.md` for the CLI ownership layout.

## Config Boundaries

Keep host and container config separated:

- `configure/default.pya`: portable defaults that should work on host and container
- `configure/container.pya`: container-only routing overrides such as `host.docker.internal`, `searxng`, and `whisperx` service hosts
- `configure/secret.pya`: personal secrets and host-local values only; do not put container service hostnames here

Safety check command:

```bash
npm run config:safety
# or: node command/check_local_config_safety.mjs --root /path/to/repo
```

## Container Quick Start

```bash
./introductory
```

See `documentation/container.md` for full container workflows including build, compose, VNC/noVNC, and GPU paths.

## Artifact Layout

- `artifacts/<run-id>/` is the run root and should hold the final user-facing outputs for that run
- `artifacts/<run-id>/<stage-name>/...` is for intermediate or stage-local working files only
- When a refinery is checkpointed, later stages should consume canonical outputs from the run root rather than from another stage’s scratch folder
- `know/produce/` is for durable promoted outputs, not intermediates or scratch files

### Artifact Retention

Preview old run artifacts, newspaper logs, and content-addressed objects:

```bash
npm run artifacts:prune
```

The preview is read-only. The configured default keeps the most recent 30 days;
apply that policy with:

```bash
npm run artifacts:prune -- --apply
```

Pass `--root /path/to/pyash` when the cleaner code and the checkout to clean are
different; `--config-root` can select the policy checkout separately during a
staged rollout. See the [artifact retention runbook](documentation/reference/artifact-retention-runbook.md)
for the distinction between newspaper rotation and scheduled age-based cleanup.

Only dated run directories and old `.pya`/`text-*.txt` newspaper logs are
eligible. Shared `artifacts/sha256/` objects are removed only after the run/log
pass, when no retained text record references their hash and no other hard link
still points to the object. The cleaner skips persistent artifact directories,
tracked files, locked runs, and `world/holding/`; an incomplete reference scan
disables content-store deletion. Inspect the preview and warnings before using
`--apply`.

## Stability Notes

Stable enough for iteration:

- core parsing plus compositional cases (`fromstate` -> `become`, `fromtext` -> `accordingto`, `totext`, and related roles)
- signature derivation and dispatch for built-in verbs and ceremony signatures
- sandpit execution and `ret` merge for simple ceremonies
- vectors, loops, and doors across interpreter plus JS/C
- `be map def` plus JSON/CSV/YAML parity with golden round-trips across interpreter, JS, and C
- run newspaper plus exchange/artifacts and tool events across interpreter, JS, and C

Still evolving or fragile:

- text-typed flows inside ceremonies, especially when mixed with numeric operations
- genitive plus `this` resolution in compiled code
- compiler conditionals with text comparisons

## Rules Of The Road

- Ceremony bodies are stored once; avoid repeating the same subject name in a body because later lines overwrite earlier ones.
- Definition signatures must match invocation signatures by cases and types. Prefer explicit types in `def` headers.
- For empty text literals, use `quoted.text..text.quoted`; plain `""` is ignored by the parser.
- When you need loop/register values inside a ceremony, use `this` plus genitives, for example `obj num of fromindex of this` or `obj this by`.
- JSON output defaults to official form via `to state json`; use `to state beautiful json` for pretty output.
- `be write` is used for screen/file output and mind calls; `be say` is reserved for TTS flows.
- Internal sentence objects use `su` and `ob`; legacy `subj` and `obj` are parsed but normalized.

## Key Files

- `program/main.mjs` — REPL wiring for parser, bridge, and memory
- `program/understand/` — tokenization, quoting, compositional keyword mapping (`fromtext`, `during`, `become`, `totext`, `as`, and related roles)
- `program/bridge/` — signature-first dispatch, mood handling, sandpits, refinery execution
- `program/bridge/signature.mjs` — signature registry and lookup
- `program/bridge/exchange.mjs` — artifact and exchange recorder
- `program/remember/` — memory, definitions, and sandpit trace handling
- `program/verbs/exchange/compile.mjs` — JS/C compiler wiring
- `program/verbs/exchange/helpers_c.mjs` — C runtime helpers for exchange, mind, CSV, and YAML
- `program/verbs/mind/mind.mjs` — mind invocation and tool adapter
- `program/runtime/gpu/` and `command/gpu_worker.mjs` — durable GPU duties and Housekeeper integration
- `program/library/grammar/keywords.mjs` — canonical keyword lists
- `command/read_pya_trace.mjs` — interpret a `.pya` file and dump `{ memory, sandpits }`
- `command/run_pya_program.mjs` — run a `.pya` program and print `Outputs` and final `result`
- `quiz/` — node:test behavior suite for parser, bridge, verbs, compiler parity, and runtime workflows

## Documentation Map

- [Getting started](documentation/getting-started.md) — five-minute path from
  clone to first program, REPL, and tests.
- [GPU Housekeeper operator guide](container/gpu-housekeeper/README.md) — setup
  over SSH, account permissions, model/runtime inventory, benchmarking,
  multi-host routing, and operations.
- `documentation/pyash.md` — high-level design goals and interlanguage framing
- `documentation/design.md` — architecture overview and module layout
- `documentation/specifications/00-index.md` — normative spec index
- `documentation/compositional-cases.md` — case grid and keyword mapping
- `documentation/index.md` — broader documentation map
- `documentation/handoff.md` — fresh-codex contributor primer
- `documentation/roadmap.md` — living plan
- `documentation/recipes/agent-operations.md` — scheduler, channels, health, ratify policy, and log paths

## Examples

Examples live in `examples/`. Start with the curated ladder in
[`examples/README.md`](examples/README.md) — every entry there runs locally
with no model backend. Good first examples:

- `examples/pyash/hello-world.pya`
- `examples/pyash/add-basic.pya`
- `examples/pyash/ceremony-invoke.pya`
- `examples/pyash/evoke-ret.pya`
- `examples/pyash/read-file.pya`
- `examples/pyash/compile-loop.pya`

Examples that need a model backend (Ollama, Housekeeper, or a provider relay)
are marked as such in `examples/README.md`.

## Contributor Notes

- The repo prefers small, composable modules and signature-specific behavior over broad fallback logic.
- Spec-first fixes are preferred over ad hoc heuristics.
- New Pyash vocabulary should be checked with `node command/vocab_suggest.mjs`.
- New behavior should be covered by quizzes under `quiz/`.

## Wide Teaching Video Modes (Stable)

Wrapper:

```bash
./run examples/pyash/wide-teaching-video-from-filename.pya know/input/wide-one-sentence.txt
```

Modes are controlled by the optional third positional input (`thumbnail_mode`):

```bash
# default/off: video only
./run examples/pyash/wide-teaching-video-from-filename.pya know/input/wide-one-sentence.txt

# checkpoint: video + thumbnail checkpoint artifacts
./run examples/pyash/wide-teaching-video-from-filename.pya know/input/wide-one-sentence.txt baseline checkpoint

# render: video + checkpoint + thumbnail-render.png
./run examples/pyash/wide-teaching-video-from-filename.pya know/input/wide-one-sentence.txt baseline render
```

Expected outputs:

- Produce outputs:
  - `know/produce/<name>.mp4`
  - `know/produce/<name>.metadata.pya`
- Run artifacts:
  - `artifacts/<run-id>/...`
- Checkpoint mode adds:
  - `artifacts/<run-id>/thumbnail-input-source.txt`
  - `artifacts/<run-id>/thumbnail-checkpoint.pya`
- Render mode adds:
  - `artifacts/<run-id>/thumbnail-render.png`

Failure behavior:

- Video generation failure fails the wrapper in all modes.
- Checkpoint generation/validation failure fails `checkpoint` and `render`.
- Thumbnail render failure fails only `render` mode.

Render failure diagnosis:

- Confirm checkpoint exists and is valid:
  - `artifacts/<run-id>/thumbnail-checkpoint.pya`
- Re-run the render adapter directly to surface command-level errors:
  - `node command/thumbnail_render_from_checkpoint.mjs <source.txt> <thumbnail-render.png>`
- Common root causes:
  - ComfyUI host/workflow unavailable or mismatched
  - prompt compose failure from malformed checkpoint source
  - draw command transport/timeout failures

### Wide Image Cadence

For `teaching video wide`, image prompt/image cadence is phrase-based.

Phrase delimiters:
- comma `,`
- period `.`
- newline

Rules:
- trim whitespace per phrase
- drop empty phrases
- preserve phrase order
- narration/timing text flow remains sentence/audio-driven; only image cadence shifts to phrase units
