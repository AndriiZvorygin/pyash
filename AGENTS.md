# Pyash repository instructions

Start with [skills](skills/) and the [repository map](documentation/agent/repository-map.md) for the relevant source and focused test. The [agent index](documentation/agent/index.md) routes by task. Linked rules are mandatory for the work they cover.

## Skills Discipline
- Check the `skills/` folder for relevant skills before starting a task.
- If a skill applies, follow it and update the skill when you learn new, reusable information while working.
- Create a new skill (under `skills/`) when a task required more than one attempt or uncovered a repeatable workflow.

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

## Before editing code or examples

Read [implementation and quiz rules](documentation/agent/implementation-rules.md). Start with the [normative specification](documentation/specifications/00-index.md). Fix mismatches at the producer, importer or dispatcher; never falsify signatures, shapes or semantic types. No hidden fallbacks or temporary hacks.

- Use small reusable ESM functions, two spaces, double quotes and semicolons. Keep pure transforms synchronous and I/O async. One verb family per file.
- Write a failing quiz for each new path first. Cover happy and guard cases, reset memory, then make the smallest passing change. Declare parity for new verbs/signatures; `core` must pass `npm run parity:gate`.
- Follow [vocabulary rules](documentation/agent/repository-map.md) and [commands](documentation/agent/common-operations.md). Check new tokens with `node command/vocab_suggest.mjs "word"`, not quoted content. Run `node command/check_doc_prose.mjs` after vocabulary or alias renames.

## Configuration, inference and deployment

Read [runtime and security rules](documentation/agent/troubleshooting.md) before backend, configuration, GPU or service work. Never commit secrets or personal data. Use `.pya`, not ad hoc JSON state/config. Parse with `command/pya_to_json.mjs` or `command/read_pya_trace.mjs`, not regex. Ask early about permissions/network if environment restrictions may explain failures.

- Route GPU/LLM inference through Pyash GPU Housekeeper whenever available. For diagnosis use [`./housekeeper status`](./housekeeper) and the [status skill](skills/housekeeper-status/SKILL.md). Submit bounded independent jobs even with a queue; preserve dependencies and let Housekeeper admit work. Never manually unload models or compete with unmanaged inference to make room.
- Production startup loads prebuilt disk artifacts only. Fail clearly on missing, stale or incompatible artifacts. No compilation, downloads, training, fallback or readiness override. Hard ceiling: 60 seconds. Test generation, loading and ceiling when changing executable artifact paths.

## Validate and publish

- See [common operations](documentation/agent/common-operations.md). On `dev*` run targeted quizzes such as `node --test quiz/core.test.mjs`; pre-approved `npm test` is the full merge gate into `dev` or `master`.
- Run at least one real, fixture-free test before completion. For examples and end-to-end debugging unset fixture variables and verify real outputs and metadata. Run changed examples before asking users to run them.
- Follow [publishing rules](documentation/agent/publishing.md) for concurrent work, exact `Model-Signoff:` trailers, synchronization and PR evidence. Unless explicitly instructed otherwise, commit each major change and push validated work. Preserve unrelated WIP, merge both remote `dev` tips on `dev`, retest and use `bash command/push_all.sh`. Never force-push.
