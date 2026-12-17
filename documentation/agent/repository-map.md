# Repository map

Paths start at the checkout root. Pick the closest row, then run `node --test quiz/<file>.test.mjs` using the full quiz path below. These are starting checks, not exhaustive coverage.

| Task | Start reading | First check |
| --- | --- | --- |
| REPL / execution | `program/main.mjs`, `program/program.mjs` | `quiz/core.test.mjs` |
| Sentence parsing | `program/understand/tokenize.mjs`, `program/understand/parse_tokens.mjs` | `quiz/parser.test.mjs` |
| Dispatch | `program/bridge/signature.mjs`, `program/verbs/index.mjs` | `quiz/signature_dispatch.test.mjs` |
| Ceremony returns | `program/bridge/`, `program/program.mjs` | `quiz/ceremony_target_map_type.test.mjs` |
| Persistent memory | `program/remember/index.mjs` | `quiz/remember_persistent.test.mjs` |
| Formatting | `program/beautiful.mjs` | `quiz/beautiful.test.mjs` |
| Vocabulary | `command/vocab_suggest.mjs` | `quiz/vocab_suggest_names.test.mjs` |
| JS compilation | `command/compile_pya_to_js.mjs` | `quiz/compile_inline_js.test.mjs` |
| Native Pyac | `rust/pyac/src/lib.rs` | `cargo test --manifest-path rust/pyac/Cargo.toml --lib` |
| Web UI / server | `web/app.js`, `command/pyash_web_server.mjs` | `quiz/web_duty_ui.test.mjs`, `quiz/web_server.test.mjs` |
| Model I/O | `program/motor/ollama.mjs` | `quiz/ollama_usage.test.mjs` |
| GPU scheduling | `container/gpu-housekeeper/service/server.py` | `npm run test:gpu-housekeeper` |
| Worker supervision | `command/work_supervisor.mjs` | `npm run work:smoke` |
| Documentation | `documentation/specifications/00-index.md`, `command/check_doc_prose.mjs` | `npm run doc:prose` |

## Project Structure & Module Organization
- `program/main.mjs` runs the REPL and wires the parser (`program/understand/`), bridge (`program/bridge/`), and memory helpers (`program/remember/`).
- Interpreter behaviors live in `program/bridge/`, `program/program.mjs`, and `program/verbs/` (one verb family per file, small and composable; `quiz/verb_family_ownership.test.mjs` holds that rule).
- Dispatch is signature-first: built-in verb signatures register via `program/verbs/index.mjs`, ceremonies register their signatures on `def`, and `program/bridge/signature.mjs` hosts the registry/lookups.
- Output formatting sits in `program/beautiful.mjs`; Ollama network I/O is in `program/motor/ollama.mjs`.
- Quizzes are under `quiz/*.test.mjs`; keep helpers near the code they cover.
- Docs: `documentation/specifications/00-index.md` is the normative spec index (start there); `documentation/specifications/01-sentence-and-grammar.md` and `02-core-execution.md` define the sentence model and dispatch contract. `documentation/pyac.txt` is the broader spec, `documentation/pyash.md` the design goals, `documentation/compositional-cases.md` the case grid. `program/configure/workplace.json` is example data/config; keep secrets out of the repo.
- Vocabulary work (atoms, compounds, WordNet links, Chinese links, and their sweeps) may be done on the current working branch. The bulk import is finished, so current vocabulary work is fine-tuning rather than authoring the accepted catalog wholesale; branch isolation is no longer required. See [the dev-vocab operations guide](../runbooks/dev-vocab-operations.md) for the end-to-end procedure. Repairing a defect in the deprecated `program/library/pyashWords.json` identity rows is allowed, and the repair belongs in `documentation/reference/pyashwords-deprecated.md`.
- Ceremonies (`def...prah`) have speakable, multi-word names; bodies run in sandpits during invocation, and `this`/`ret` flow updates the caller’s evoke/targets and records sandpit traces.
