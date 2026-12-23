# Common operations

Run from the checkout root. For example, to check dispatch without fixtures:

```sh
unset PYA_MIND_RESPONSE PYA_HEAR_FIXTURE PYA_PIPER_FIXTURE
node --test quiz/signature_dispatch.test.mjs
```

For another subsystem, substitute its [focused check](repository-map.md). For GPU state, run [`./housekeeper status`](../../housekeeper) and follow the [status skill](../../skills/housekeeper-status/SKILL.md). See [troubleshooting](troubleshooting.md) before taking action.

## GPU Housekeeper submodule

`container/gpu-housekeeper` is a git submodule of
[AndriiZvorygin/gpu-housekeeper](https://github.com/AndriiZvorygin/gpu-housekeeper);
the standalone repo is the source of truth for the service. Clone with
`git clone --recurse-submodules`, and run `git submodule update --init`
in any existing checkout or worktree before using `./housekeeper`.
Housekeeper code changes are made in the submodule, tested there, and
pushed; then bump the pointer in pyash (`git add container/gpu-housekeeper`)
and push pyash. Deploys read from the submodule checkout, so a stale
submodule means deploying stale code — check `git submodule status`
before `./housekeeper deploy`. Peer hosts that deploy from their own
pyash checkout need the same submodule update before `command/begin.sh`.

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
