---
name: housekeeper-restart
description: "Soft-restart an idle local Linux GPU Housekeeper and verify recovery."
---

# Restart the local service

1. From the repository root run `hostname -s`, `./housekeeper status` and `git status --short`. Confirm the authorized local target (mriczo or swac), healthy service and no queued/running jobs. Stop on uncertainty. This restart **rebuilds**; do not activate unreviewed changes.
2. Run `./housekeeper restart` once. It uses the draining rebuild, not a provider restart.
3. Run `./housekeeper status` again. Verify local readiness within 60 seconds of activation, dispatch resumed and the expected runtimes registered. A cold model need not be loaded.

On refusal, leave jobs alone. If the drain or rebuild fails, check whether the old service resumed dispatch. Report any pause or readiness failure with the host and error; do not force a restart or delete state.
