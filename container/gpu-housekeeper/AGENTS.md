# GPU Housekeeper maintenance

From the repository root run `./housekeeper status`. Choose one task:

- [Interpret fleet status](../../skills/housekeeper-status/SKILL.md)
- [Restart this service](../../skills/housekeeper-restart/SKILL.md) or [deploy reviewed changes](../../skills/housekeeper-deploy/SKILL.md)
- [Disable local Strata routing](../../skills/housekeeper-disable-model/SKILL.md) or [switch to configured llama.cpp](../../skills/housekeeper-switch-model/SKILL.md)
- [Check parallelism](../../skills/housekeeper-configure-parallelism/SKILL.md) or [add an existing peer](../../skills/housekeeper-add-host/SKILL.md)

Status reads three hosts. Changes are local only: confirm the requested Linux host, authorization and idle queue first. Unknown is not idle. Never force a restart, clear durable state, unload models manually or bypass admission. Queued work does not block ordinary bounded submissions.

Keep host settings private. Build artifacts before activation; no startup downloads, compilation, CPU fallback or readiness beyond 60 seconds. Report host, command, before/after state and any unresolved error. See the [operator guide](README.md) for platform prerequisites.

For code changes, start with [model selection](service/housekeeper_policy/models.py), [routing](service/housekeeper_policy/routing.py) or [metrics](service/housekeeper_policy/metrics.py). Use [the server](service/server.py) for HTTP handlers and state transitions. From the root run `python3 -m unittest discover -s container/gpu-housekeeper/service -p 'housekeeper_policy_test.py'` before the full `npm run test:gpu-housekeeper`.
