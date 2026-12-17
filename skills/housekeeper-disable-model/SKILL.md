---
name: housekeeper-disable-model
description: "Disable one exact local Strata model through GPU Housekeeper and verify its exclusion."
---

# Disable a local Strata model

1. From the repository root run `hostname -s` and `./housekeeper status`. Require the authorized local mriczo or swac host, healthy and idle. Confirm the exact local Strata ID via `curl -fsS http://127.0.0.1:18886/runtime/strata/models`. Reject aliases, other providers and fleet-wide requests.
2. Record the prior disabled list and keep-warm setting privately in case recovery is needed. Check for unreviewed changes: disable updates host configuration and rebuilds. It also turns off **local Strata keep-warm**; confirm that side effect is authorized. Set `MODEL` to the approved ID, then run:

```sh
./housekeeper model disable "${MODEL:?exact Strata ID required}" &&
  ./housekeeper model verify "$MODEL"
```

3. Recheck `./housekeeper status`. Require local exclusion and no matching residency. Peers may still serve the model. This does not delete weights.

If verification fails, report configuration and residency separately. Never unload manually. For authorized rollback restore only changed settings in `container/gpu-housekeeper/service/.env`, then [redeploy](../housekeeper-deploy/SKILL.md) and recheck routing.
