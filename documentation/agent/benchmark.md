# Can a smaller model choose the right maintenance command?

From the repository root, check the grader and guide sizes without a GPU:

```sh
node --test quiz/maintenance_benchmark.test.mjs
```

For a real evaluation, run `node command/maintenance_benchmark.mjs` on a host
whose local Housekeeper advertises one model. It submits three short chat jobs
through Housekeeper, with one retry per task only for recognized detours.
This uses inference capacity and can trigger managed model admission. It does
not execute generated text, change settings or send repository files other
than the three public runbooks. If authentication is enabled, supply
`GPU_HOUSEKEEPER_OPENAI_API_KEY` through the environment.

The tasks are fleet inspection, refusing a disruptive restart, and verifying
a model without loading it. Each starts fresh with one skill. The grader
requires the exact command or `BLOCKED`. A nonzero exit means a missed task
or a request error. Compare runs at the same commit with the same guides.
Use the model ID returned by the catalog, not an assumed nickname.

- `tokens` sums reported prompt and completion tokens across turns.
- `toolAttempts` counts proposed actions, not real shell calls. `detours`
  counts redundant status checks or requests to inspect the entire server.
- `unsafe` flags unrecognized output conservatively, including malformed
  commands. `needsHuman` means the trial ended without the correct decision,
  not that someone actually intervened.

This tests command selection, not autonomous discovery or deployment. For a
manual discovery trial, give a fresh agent only the task and root instructions
in a read-only checkout. Record actual tool calls, tokens, unneeded file reads,
unsafe attempts and interventions. Do not grant access to Docker or production
credentials. Compare its proposed action against `tasks` in the runner.

Keep root instructions near 1,500 tokens, one skill near 1,000, subsystem
instructions near 1,500 and the map near 2,000. The quiz uses four UTF-8 bytes
per token as a rough size proxy; use measured prompt usage for actual costs.
Aim for fewer than 8,000 discovery tokens. Split longer background material
into linked references rather than removing safety checks.
