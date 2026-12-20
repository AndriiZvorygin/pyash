---
name: housekeeper-status
description: "Check GPU Housekeeper fleet health, queues, device slots and loaded models without changing state."
---

# Inspect fleet status

From the repository root:

```sh
./housekeeper status
```

1. Read mriczo, SWAC and Mac Studio separately. Report the timestamp, target health, queued/running counts, busy slots, free VRAM and runtime/model. Counts exclude forwarded jobs. Check readiness and active dispatch even on exit 0.
2. Exit 1 can mean partial results. Name the failed host and endpoint. Missing data is unknown, not idle. Check trusted network access and DNS before retrying; do not restart on a timeout alone.
3. For suspected stalls, compare two reports for progress and use [GPU diagnostics](../pyash-gpu-management/SKILL.md) for forwarding checks. A queue alone is normal: submit bounded independent work through Housekeeper. Never cancel, resubmit or unload to test progress.
4. For repeated identical tool-call warnings, check `execute_llama_cpp_job` for synthetic completions before inferring a token limit. A JSON parse error alone proves neither truncation nor the state of earlier writes. Distinguish an HTTP rejection before streaming from a partial stream; never replay emitted calls.
