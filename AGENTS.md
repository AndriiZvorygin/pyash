# Repository Guidelines

This guide keeps contributions consistent for the Pyash codebase.

## Project Structure & Module Organization
- `program/main.mjs` runs the REPL and wires the parser (`program/understand/`), bridge (`program/bridge/`), and memory helpers (`program/remember/`).
- Interpreter behaviors live in `program/bridge/`, `program/program.mjs`, and `program/verbs/` (one verb family per file, small and composable; `quiz/verb_family_ownership.test.mjs` holds that rule).
- Dispatch is signature-first: built-in verb signatures register via `program/verbs/index.mjs`, ceremonies register their signatures on `def`, and `program/bridge/signature.mjs` hosts the registry/lookups.
- Output formatting sits in `program/beautiful.mjs`; Ollama network I/O is in `program/motor/ollama.mjs`.
- Quizzes are under `quiz/*.test.mjs`; keep helpers near the code they cover.
- Docs: `documentation/specifications/00-index.md` is the normative spec index (start there); `documentation/specifications/01-sentence-and-grammar.md` and `02-core-execution.md` define the sentence model and dispatch contract. `documentation/pyac.txt` is the broader spec, `documentation/pyash.md` the design goals, `documentation/compositional-cases.md` the case grid. `program/configure/workplace.json` is example data/config; keep secrets out of the repo.
- Vocabulary work (atoms, compounds, WordNet links, Chinese links, and their sweeps) may be done on the current working branch. The bulk import is finished, so current vocabulary work is fine-tuning rather than authoring the accepted catalog wholesale; branch isolation is no longer required. See [the dev-vocab operations guide](documentation/runbooks/dev-vocab-operations.md) for the end-to-end procedure. Repairing a defect in the deprecated `program/library/pyashWords.json` identity rows is allowed, and the repair belongs in `documentation/reference/pyashwords-deprecated.md`.
- Ceremonies (`def...prah`) have speakable, multi-word names; bodies run in sandpits during invocation, and `this`/`ret` flow updates the caller’s evoke/targets and records sandpit traces.

## Build, Quiz, and Development Commands
- `npm test` (or `node --test quiz`) runs the full suite. On a `dev*` working branch, run the targeted quizzes for the paths you changed instead; the full suite is the merge gate when a branch is merged into `dev` or `master`.
- `npm test` is pre-approved; no extra confirmation is needed to run it.
- `node --test quiz/core.test.mjs` runs a targeted file while iterating.
- `node program/main.mjs` starts the REPL to exercise new verbs interactively.
- `node command/read_pya_trace.mjs path/to/file.pya` interprets Pyash text and dumps `{ memory, sandpits }` for inspection.
- `node command/pya_to_json.mjs path/to/file.pya --pretty` converts `.pya` to JSON (`memory`, `sandpits`, and indexed names) for robust machine reads.
- `node command/vocab_suggest.mjs examples/pyash` checks files for non-Pyash vocabulary and suggests replacements; `node command/vocab_suggest.mjs "word"` checks a proposed token without scanning files.
- `node command/check_doc_prose.mjs` guards documentation against prose corrupted by bulk keyword replacement (a keyword between two lowercase words, or a duplicated alias such as `` `su` / `su` ``). Run it after any vocabulary or alias rename. <!-- prose-check: ignore -->
- `node command/audit_examples.mjs` executes every `examples/pyash/*.pya` through the real runner and reports `passed` / `needs input` / `needs backend` / `failed`. Use it to catch example drift.
  It runs one process per example and takes about twelve minutes, so it is **not** a per-change check: run it when a month has passed or a hundred commits have landed since the last one, whichever comes first (the CI workflow enforces the same cadence). It prints the summary and the failures only; the per-example detail lands in `examples/out/example-audit.json`.
- `node command/example_audit_due.mjs --event push --last <sha>` reports whether the audit is due (`run=true` / `run=false` on the first line). It is the rule the CI workflow uses, and an unknown last audit makes it run rather than skip.
- Use a Node version with native ESM and the built-in test runner; no extra deps.

## Coding Style & Naming Conventions
- ESM modules, 2-space indentation, trailing semicolons, and double quotes for strings.
- Functions/vars use `camelCase`; files and verb modules use short, descriptive snake/dash names (e.g., `add_obj_num_to_num.mjs`).
- Favor small, pure functions; reset shared state explicitly (e.g., `forget`) and keep side effects localized.
- Keep things DRY: prefer composing or reusing helpers over copy-paste variants.
- Async-first orchestration: use `async`/`await` and promises for I/O, lazy resource loading, queue/provider work, and pipeline stages; keep pure local transformations synchronous.
- Reuse in-flight promises for process-local lazy resources and use `Promise.all` for independent reads when ordering and resource bounds remain deterministic.
- Add brief, targeted comments only where behavior is non-obvious.
- Keywordized compositional roles: use axis/context keywords (e.g., `fromtext`, `during`, `as`, `become`, `totext`) rather than storing raw contexts.
- Run `vocab_suggest` for new Pyash sentence words (names, error names, verbs); quoted prompt text does not need Pyash vocabulary.
- `vocab_suggest` applies to Pyash tokens (verbs/names/signatures/error names) and **not** to content inside quoted text.
- Always run new or modified examples (in `examples/`) to confirm they work before asking the user to run them.

## Quiz Guidelines
- Add quizzes for every new code path; mirror real REPL usage strings where possible.
- A new verb or signature declares a parity class (`core`, `pure`, `host`, or `legacy`) in `documentation/reference/parity-gate.md`; `core` changes must pass `npm run parity:gate`.
- Follow `node:test` with `assert/strict` (see `quiz/core.test.mjs`).
- Name quizzes with readable sentences; reset memory between cases to avoid coupling.
- Cover at least one happy path and one edge/guard path for each new verb or interpreter change.
- Work red→green: write a failing quiz first, then implement the smallest change to make it pass, and keep runs fast.
- Keep imperatives recording both the command and a result fact; update quizzes when adding verbs that should emit structured outputs.
- Do not consider a change complete until it has run at least one real test without fixtures (no `PYA_MIND_RESPONSE`, no test-only backends).
- For end-to-end debugging and examples, explicitly unset fixture env vars (`PYA_MIND_RESPONSE`, `PYA_HEAR_FIXTURE`, `PYA_PIPER_FIXTURE`, etc.) and verify real backend outputs/metadata.

## Commit & Pull Request Guidelines
- Commits are short, imperative, and lower case (e.g., `added pretty printing tests`). Group related changes and avoid noise commits.
- AI-assisted commits include a `Model-Signoff:` trailer naming the exact model identifier that reviewed and approved the commit. Use the identifier exposed by the runtime; if it is not exposed, write `Model-Signoff: unavailable (runtime did not expose exact model ID)` and do not infer it from a model family. This trailer records review metadata; it is not a cryptographic signature or a DCO sign-off.
- Make a git commit after every major change so history stays reviewable.
- Unless the user explicitly says otherwise, a completed requested change must be committed and pushed to the configured remote workflow after validation. Preserve unrelated WIP and use the repository's dual-remote helper when applicable.
- Remote commits on `dev` are a synchronization step, not a reason to stop or defer a push. Fetch both configured remotes, inspect their `dev` tips and local `dev` commits, then merge remote `dev` commits into the current `dev` branch; preserve local commits and make no force-pushes. If `origin/dev` and `github/dev` differ, merge both tips before publishing.
- Do not create a side branch or worktree just to avoid synchronizing `dev`. Keep unrelated dirty files and active background work intact. Merge when the dirty paths do not conflict; if they overlap, preserve them with a recoverable patch or stash only when no active process is writing those files, then restore and resolve the work before continuing.
- Changes in other worktrees, or unrelated dirty paths in the active worktree, are never by themselves a reason to stall, stop, or delay requested work. Preserve them and continue on non-overlapping paths; pause only for a concrete same-path conflict, an active writer touching required files, or a destructive operation that needs confirmation.
- Resolve ordinary merge conflicts in favor of the combined intended changes, rerun the relevant tests, and continue to `bash command/push_all.sh`. If a push races with a new remote commit, fetch, merge that commit into `dev`, rerun the relevant checks, and retry. Do not report `ahead`/`behind` counts or a non-fast-forward rejection alone as a blocker; stop only for a concrete access, policy, or unresolvable-content problem and state the exact failed step.
- PRs should describe behavior changes, list new verbs/grammar, and link issues. Include proof (screenshots/logs/transcripts) for REPL-facing changes.
- Mention added tests and any known gaps. Call out external needs (e.g., Ollama server availability) so reviewers can reproduce.
- When adding runnable examples, keep outputs in git-ignored locations (e.g., `examples/out/`) and commit the sources plus tests/docs together.

## Scope Discipline
- Only do the work explicitly requested by the user; avoid expanding scope or tackling adjacent tasks unless asked.
- Before treating concurrent changes as a blocker, identify their worktree and branch with `git worktree list --porcelain` and path-scoped `git status`. Changes confined to another worktree or branch do not block the current task. Preserve unrelated dirty paths in the current worktree and continue when the requested paths do not overlap; pause only for an actual same-file conflict, destructive operation, or a dependency that makes safe progress unclear.
- If a needed prerequisite is discovered, pause and confirm before proceeding beyond the requested scope.
- Keep changes tightly focused to what was asked; defer opportunistic refactors/cleanup unless explicitly approved.
- When the user points to a proven example/refinery as the source of truth, port that flow directly first and only apply explicit deltas; do not re-implement from scratch unless the user asks for redesign.
- Prefer lean modular designs over compatibility layers: remove obsolete paths instead of stacking legacy flags, aliases, or fallback branches unless the user explicitly asks for backward compatibility.
- Do not treat new CLI `--flags` as an acceptable design destination in this repo. If behavior needs to be configurable, prefer Pyash-native defaults, configuration sentences, or example-level `.pya` wiring rather than solving it with more command-line switches.
- If a flag is temporarily useful for debugging an existing tool, do not present that as the intended product solution; translate the final behavior back into the Pyash configuration/spec flow before considering the task complete.
- Keep defaults scoped by stability: put universal, environment-level defaults in `configure/default.pya`; keep example/run-specific filenames, prefixes, and paths in the example `.pya` files.
- If intent, spec mapping, or expected behavior is unclear, stop and ask a targeted clarification question before coding; do not assume and proceed on uncertain interpretations.
- When a refinery fails, first isolate the failing component with a focused example or targeted test, fix that component, then reintegrate and re-run the full refinery end-to-end before considering the task complete.

## Spec Discipline
- Implement behavior from specification first; do not ship ad hoc heuristics as permanent fixes.
- If runtime behavior diverges from spec, fix the source contract (signatures/defaults/data flow) instead of adding wildcard matching or hidden fallback paths.
- Keep one canonical default per behavior (for example shared prefixes or output handles) so producer/consumer stages stay deterministic.
- When a quick mitigation is used during debugging, replace it with a spec-aligned implementation before considering the task complete.
- Never "fix" a runtime mismatch by lying in the declared contract. Do not change a ceremony signature, return type, or produced shape to an incorrect type just to silence an interpreter or registry error.
- If a value is semantically a map, its signature and call sites must stay map-shaped. Do not relabel it as `num`, `text`, or any other type as a workaround.
- When a declared signature and runtime value disagree, treat that as a real bug in the producer, importer, or dispatcher. Fix the mismatch at the source rather than mutating downstream contracts to fit the broken state.
- Do not leave temporary contract hacks in place. Any debugging workaround that changes semantic types, signatures, or data-shape truth must be removed before the work is considered complete.
- When refactoring verifier or retry flows, prefer consolidating state into one truthful produced structure per stage rather than spreading truth across multiple pass flags and compensating with signature workarounds.

## Skills Discipline
- Check the `skills/` folder for relevant skills before starting a task.
- If a skill applies, follow it and update the skill when you learn new, reusable information while working.
- Create a new skill (under `skills/`) when a task required more than one attempt or uncovered a repeatable workflow.

## Security & Configuration Tips
- `motor/ollama.mjs` calls an Ollama HTTP server (configured via `OLLAMA_HOST`, default `http://localhost:11434`); ensure the server is reachable.
- Do not parse `.pya` configs/state with fragile `grep`/regex when correctness matters. Use parser-backed tools (`command/pya_to_json.mjs`, `command/read_pya_trace.mjs`) or shared interpreter helpers.
- If a backend, network, or local model call (`ollama`, OpenAI-style runner, MCP server, etc.) is failing in a way that might be caused by the execution environment rather than the code, pause early and ask the user whether full permissions/network access are available before spending too long debugging the wrong layer.
- Never commit secrets or personal data; prefer env vars or local, git-ignored config.
- Do not introduce ad hoc `.json` state/config files. Prefer Pyash sentence files (`.pya`) unless a task explicitly requires JSON output.

## GPU/LLM Concurrency Rule
- Route GPU/LLM inference through Pyash GPU Housekeeper whenever it is available; do not bypass it with direct Ollama/model calls.
- A non-empty Housekeeper queue is normal and is not a reason to stall, refuse, or wait before submitting independent work. Submit the bounded job and let Housekeeper perform admission, placement, concurrency control, and queueing across available hosts/devices.
- Check active work when diagnosing a stalled job, when a task explicitly requires isolated performance measurements, or when no managed queue is available. Do not manually unload models or create competing unmanaged inference processes to make room.
- Preserve declared dependencies between pipeline stages. Independent duties may run concurrently when Housekeeper admits them; same-device overlap remains governed by Housekeeper capacity/VRAM admission and the runtime's concurrency-safety declaration.

## Production Service Artifact Rule
- A production service must load compiled artifacts from disk; service startup must never compile source, shaders, or GPU pipelines, download model weights, or train models.
- Build/deployment steps must produce and persist the exact target artifacts before service activation. Missing, stale, or incompatible artifacts fail clearly; startup must not JIT, silently fall back to another execution backend, or switch to CPU.
- Production readiness has a hard 60-second ceiling. Do not add a longer startup wait or configurable override to conceal compilation during startup.
- Add a regression test for artifact generation/loading and the startup ceiling whenever changing a production service's executable artifact path.
