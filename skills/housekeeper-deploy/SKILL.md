---
name: housekeeper-deploy
description: "Deploy reviewed GPU Housekeeper changes to an existing local Linux service."
---

# Deploy locally

1. At the repository root run `git submodule update --init`, `git submodule status`, `hostname -s`, `git rev-parse HEAD`, `git status --short` and `./housekeeper status`. Confirm the submodule is at the intended revision (see [common operations](../../documentation/agent/common-operations.md#gpu-housekeeper-submodule)). Require an authorized local mriczo or swac target, ready and idle. This is not first installation or a fleet rollout.
2. Record the last working revision and changed settings privately. Check [Linux prerequisites](../../container/gpu-housekeeper/README.md#set-up-one-linux-nvidia-host), focused tests and prebuilt model artifacts. Stop on unreviewed inputs or missing artifacts.
3. Run `./housekeeper deploy` for the draining rebuild. Run `./housekeeper status` and verify local readiness within 60 seconds of activation, dispatch, devices and expected runtime changes. Confirm the changed behavior, not just container uptime.

If deployment fails, check whether the previous service resumed. Restore only the approved change from the known-good revision/settings and redeploy when ready and idle. If unreachable, escalate with the failing step; never reset the checkout, erase jobs or extend startup.
