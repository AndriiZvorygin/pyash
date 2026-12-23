# Glimmer handoff: show session continuity and prefill cost

**First deliverable: status only.** Let the operator tell whether a queued turn follows the same conversation and how much prompt work the running turn actually needs. Do not change placement, affinity, admission, cache eviction or model lifecycle. Keep the pending routing patch `09640bc` on hold. It is already in the checkout: deploying this checkout would also activate that patch. No live deployment in this task.

## What happened

At 19:04 UTC on 2026-12-23, `job-3f33c70c2e7c` was an OpenAI diagnostic request running on mriczo. `job-bd4361662747` was a DSH turn queued behind it by `session-affinity`, while SWAC was idle. The same pattern occurred at 19:01. The diagnostic itself created contention. A loaded Glimmer model does not imply a cached conversation, and a previously assigned host does not prove cache residency.

## 1. Trace identity before changing output

- In `container/gpu-housekeeper/service/server.py`, follow `session_affinity_id`, `submit_job`, `forward_job_to_peer`, `minimal_jobs`, `queue_view` and job status. Check the DSH producer supplies a stable key across turns, not a per-request handle. Check both direct Glimmer and logical `llm` paths: pool forwarding can omit affinity. Do not add routing affinity to fix a display problem.
- Use a stable short display tag such as `#a31f92bc` from the first eight hex characters of a validated 64-hex affinity digest. Compare full IDs internally, never short tags. Document that the digest is scoped to runtime/profile. If forwarding loses identity, carry a separate validated display-only tag, never consumed by placement. If no ID exists, show `session —`, not a fabricated session or a shared anonymous identity. Never expose raw keys, prompts, full digests or user data.

## 2. Show the queue before inferring cache state

- Add optional `sessionTag` to running and queued job summaries. Preserve existing fields and origin arrows. Update `normalizeQueue` and `renderQueue` in `command/housekeeper_status.mjs`. Keep older peers and non-Glimmer output working.
- Compare each queued job with its known immediate predecessor on the same execution host, runtime and slot, using actual dispatch order, not submission time. If order or slot is ambiguous, show tags only. For one running and one queued job on an exclusive slot, the running job is the predecessor. Do not count forwarded mirrors twice.
- Example, illustrative only:

```text
mriczo · glimmer · gpu0
  job-1 · running · session #a31f92bc · PREFILL 34% · cached 120,000/130,000 · 6,600 left
  job-2 · queued  · session #a31f92bc · same session · reuse likely
  job-3 · queued  · session #c8920e41 · session change · prefill risk
```

Same session is a prediction, not `CACHE HIT`. A different session can share a prefix. Never present queued work as measured warm/cold or promise a wait time.

## 3. Measure active prompt work separately

- Extend the existing `runtime_inference_stage` slot read, not a second request. Preserve `inferenceStage` for compatibility. Verify the meaning of `n_prompt_tokens`, `n_prompt_tokens_cache` and `n_prompt_tokens_processed` separately for the two Glimmer builds using existing captures or passive observations of normal use. The earlier cache-sum heuristic was not verified through decode. Check for a reliable generation counter or phase signal before declaring `DECODE`.
- Only where processed excludes cached tokens: `uncached = prompt - cached`, `left = max(0, uncached - processed)`, `progress = 100 * processed / uncached` for positive uncached counts. For 130,000 total, 120,000 cached and 3,400 processed, show 34% and 6,600 left. Handle zero, missing, inconsistent, stale and unsupported counters without division errors or false certainty. If only stage is known, show only stage. Never attribute a slot sample to a job unless the mapping is unambiguous.
- Idle: show `last session` only if the execution host tracked that slot reliably. Invalidate on replacement, restart, unload or lost tracking. Do not call it `resident` without direct evidence. Defer idle history if unavailable; tags and measured active progress are the priority.

## 4. Prove it offline and stop for review

1. Write failing tests in `container/gpu-housekeeper/service/server_test.py` and `quiz/housekeeper_status.test.mjs` first. Cover repeated turns, different sessions, missing IDs, identical short prefixes, forwarded jobs, ambiguous order, legacy peers, partial/full/no cache, decode, idle and missing telemetry. Assert no private keys leak and routing decisions remain unchanged.
2. Run `python3 -m unittest discover -s container/gpu-housekeeper/service -p 'housekeeper_policy_test.py'`, `npm run test:gpu-housekeeper`, and `node --test quiz/housekeeper_status.test.mjs`. Exercise the real CLI against an isolated local service. Read-only `./housekeeper status` during ordinary use is sufficient for checking legacy compatibility. Do not submit prompts, spawn load, restart services or evict caches to obtain examples.
3. Return sample output for same-session, changed-session and unknown cases, tests, and which counters were actually verified on each build. Flag missing evidence explicitly. Stop for operator review. Any later rollout must isolate the status-only diff from the held routing patch, validate in a sandbox, then use SWAC first with authorization and an idle queue.

## Separate decision after observation

Use ordinary turns to compare queue wait, actual uncached tokens and time to first token where available. Distinguish time waiting behind an unrelated job from time rebuilding the prompt. Only then decide whether to keep affinity, move work, or protect a warm slot from independent jobs. Do not optimize for an empty queue at the expense of repeated long prefills.
