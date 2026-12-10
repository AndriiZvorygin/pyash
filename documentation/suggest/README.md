# Suggested Work

This folder holds **proposals awaiting review**. Nothing here is accepted work,
and nothing here changes what the system does.

## What belongs here

A document in this folder states an intent, the evidence behind it, the shape
of the proposed change, and the questions a reviewer has to answer. It is not a
specification and it is not a record of a decision.

- A proposal is written here first.
- Review happens against the **review questions** the proposal ends with.
- When a proposal is accepted, its substance moves into the place that governs
  it — a specification under `documentation/specifications/`, a decision in
  `documentation/decisions.md`, a package in `program/runtime/work/roadmap.mjs`,
  or a runbook under `documentation/recipes/` or `documentation/runbooks/`.
- When a proposal is rejected, it stays here with the outcome recorded, so the
  reasoning is not lost and the question is not re-asked from scratch.
- A proposal that survives review but has no deliverable is **parked**. It
  stays here, with its outcome recorded and its status shown in the table
  below, until something changes that gives it one. A parked proposal is not
  queued work.

## What does not belong here

- **Specifications.** `documentation/specifications/` is normative. A document
  there says what the system *is*.
- **Records of decisions.** `documentation/decisions.md` says what was *chosen*
  and why.
- **Current state.** `documentation/state.md` says what *is*.
- **Work that is queued and executable.** `documentation/todo.md` carries the
  items the autonomous work system may promote, and the roadmap packages in
  `program/runtime/work/roadmap.mjs` are the executable form.

The distinction that matters: a document in `documentation/` outside this
folder describes something that is true now. A document in this folder
describes something that is proposed.

## Review

Reviewers should answer the proposal's own review questions, and should also
answer three general ones:

1. **Is the evidence reproducible?** Every claim should carry the command that
   reproduces it.
2. **Is the scope honest?** What the proposal explicitly excludes should be
   the real boundary, not a smaller one than the change needs.
3. **Is the acceptance criterion checkable?** A proposal that cannot say what
   "done" means is not ready to be accepted, whatever its merits.

A proposal that has been reviewed and accepted does not simply disappear. Its
substance is carried into the governing document, and the entry in
`documentation/todo.md` is updated to point at where it landed.

## Current proposals

| Document | Subject | Status |
|---|---|---|
| [`vocabulary-runtime-parameter.md`](vocabulary-runtime-parameter.md) | Make the atom table an injected runtime value instead of a module constant | parked — no deliverable; see its Review record |
| [`self-chosen-work-candidates.md`](self-chosen-work-candidates.md) | Let the work system choose what to work on next from detector output | awaiting review |
| [`pyash-as-gios-foundation.md`](pyash-as-gios-foundation.md) | Where Pyash stands as a general intelligence operating system foundation, and what needs work | analysis for review |
| [`knowledge-core.md`](knowledge-core.md) | What a knowledge core is, what we need from it, what exists today, and the road from here to there | proposal awaiting review |
| [`repository-modularization.md`](repository-modularization.md) | Whether the repository is too monolithic, how comparable projects organize modules and tests, and what reorganization would pay | proposal awaiting review |
| [`repository-modularization-appendix.md`](repository-modularization-appendix.md) | The two measurement scripts behind the modularization proposal, with their output | evidence for the proposal above |
| [`riscv-vliw-backend.md`](riscv-vliw-backend.md) | What "compile" means for the VLIW codelet format, and what the first destination should be | proposal awaiting review |
| [`swarm-telepathy-latent-communication.md`](swarm-telepathy-latent-communication.md) | Whether passing agent state as latent KV-cache instead of text is worth pursuing, what is actually held in common across model representation spaces, and what it would cost us | proposal awaiting review |
| [`cpu-arc-reasoning-as-code.md`](cpu-arc-reasoning-as-code.md) | Whether one solved task should become a reusable program that later runs execute, what the build cost would be, and how the quiz suite would gate it | proposal awaiting review |
| [`sparse-reward-subsystem-probing.md`](sparse-reward-subsystem-probing.md) | Whether our models carry a sparse reward subsystem we could read for confidence, and whether our own model changes would damage it | proposal awaiting review |
| [`sleep-framework-continual-learning.md`](sleep-framework-continual-learning.md) | Whether the sleep paradigm's consolidation and self-improvement split applies to our evolutionary loop, how our knowledge core answers the same problem differently, and the author's own Recurrent Multi-Agent Dream Architecture as the concrete LoRA/DPO form | proposal awaiting review |
| [`memo-memory-as-a-model.md`](memo-memory-as-a-model.md) | Whether a trained memory model instead of RAG changes anything for us, whether its results argue for or against external auditable memory, and what the multi-turn interrogation protocol could give the knowledge core | proposal awaiting review |
| [`iq4-in-place-recursive-training.md`](iq4-in-place-recursive-training.md) | Train the existing IQ4 checkpoint by updating packed weights directly and measure whether verified Pyac tasks improve over successive rounds | proposal awaiting review |

Proposals shared with live agents are posted in the commons room under
`world/commons/notes/`. See `skills/pyash-world-rooms/SKILL.md` for how that
posting works.
