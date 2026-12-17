# Repo Skills

## Housekeeper maintenance

Start with [fleet status](housekeeper-status/SKILL.md). Choose one operation:
[restart](housekeeper-restart/SKILL.md), [deploy](housekeeper-deploy/SKILL.md),
[disable a Strata model](housekeeper-disable-model/SKILL.md),
[switch or verify a model](housekeeper-switch-model/SKILL.md),
[review parallelism](housekeeper-configure-parallelism/SKILL.md), or
[add a host](housekeeper-add-host/SKILL.md). For deeper diagnostics use
[GPU management](pyash-gpu-management/SKILL.md). To evaluate the instructions
without executing generated commands, see the [maintenance benchmark](../documentation/agent/benchmark.md).

## Other tasks

- `pyash-refinery-runner` — refinery execution, ratify/resume, newspaper debugging.
- `pyash-translation-maintenance` — translation pairs/templates/anchors; routes sweep operations to the dev-vocab operations guide.
- `pyash-vocab-tooling` — entry point for vocabulary work; follow the dev-vocab operations guide for the full agent workflow.
- `pyash-spec-maintenance` — spec updates and index references.
- `pyash-quiz-authoring` — test patterns and fixtures.
- `pyash-parity` — run/runjs/runc parity checks across examples.
- `pyash-mind-session` — mind tool-call/session notes and verbose/newspaper review.
- `pyash-alias` — add/update verb or compositional aliases and tests.
- `pyash-channel-debug` — matrix channel configure/bootstrap/agent-creation smoke workflows and telemetry-first triage.
- `pyash-cli-low-churn` — modular `command/pyash/` update workflow with size/test guardrails and regression checklist.
- `pyash-doc-integrity` — detect prose corrupted by bulk keyword replacement; verify examples still execute.
- `pyash-world-rooms` — post a document for other agents to read in a world room (commons, library); the read/write path rules and the activity-log convention.
- `pyash-comfyui-housekeeper` — discover, submit, and troubleshoot ComfyUI work through the GPU Housekeeper, including workflow and multi-host considerations.
