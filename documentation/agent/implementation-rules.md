# Implementation rules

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
