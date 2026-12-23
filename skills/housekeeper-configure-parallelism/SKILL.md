---
name: housekeeper-configure-parallelism
description: "Determine which GPU Housekeeper or provider setting governs requested parallelism and validate safe admission."
---

# Check parallelism before changing it

From the repository root, identify the target runtime and device:

```sh
./housekeeper status
curl -fsS http://127.0.0.1:18886/runtime
```

- **Independent jobs:** submit bounded work through Housekeeper; keep dependent stages ordered. No global parallel-count command exists.
- **Same-device overlap:** inspect `concurrencySafe` for both runtimes. Missing or false means no overlap. True still requires capacity and VRAM admission. Never flip this declaration to increase throughput.
- **Provider slots:** for a Housekeeper-launched native llama.cpp process, review `GPU_HOUSEKEEPER_LLAMACPP_ARGS` in the private `container/gpu-housekeeper/service/.env`. Only apply an approved, tested argument array with a known memory budget. Preserve unrelated arguments. External servers require their owner's procedure.

Record the previous value privately. [Deploy](../housekeeper-deploy/SKILL.md) only on an idle authorized host. Compare status during bounded managed work; provider slots do not guarantee scheduler overlap. On errors or memory pressure restore the prior setting and redeploy when idle. Never start competing servers.
