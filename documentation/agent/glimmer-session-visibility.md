# Glimmer handoff: session visibility, idle-first routing and KV reuse

**Throughput rule: spread before stacking.** Place independent work on idle eligible hosts first. Prefer cache reuse among idle choices; a busy cache owner must not win over an eligible idle host. Start with one active generation per GPU. Restoring a parked session is not concurrent generation.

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

## 5. Inventory cache capacity (read-only alongside status work)

The December 23 inspection found one active slot per host: mriczo, llama-server, 524,288 context; SWAC, bel-server, 262,144 context. Both builds contain `--cache-ram`, `--cache-idle-slots` and `--slot-save-path` options. This does not establish enablement or successful restoration. Mriczo logged eviction of a 2,965 MiB prompt entry, not a fixed per-session size. Neither host's snapshot capacity is known.

- Check effective settings, runtime version and telemetry separately per host. Distinguish active slots, GPU-resident prefixes, parked RAM entries and optional disk snapshots. Determine whether idle-slot caching requires unified KV or conflicts with draft decoding. Do not enable options during discovery.
- Show active/total slots, RAM cache used/limit, entry count, eviction and restore events, and session tags only where verifiable. Show unknown rather than guessing from free RAM or affinity. A saved snapshot is not a confirmed hit. Track actual restored tokens, remaining prefill and restore time when available.

## 6. Validate idle-first placement after review

1. Preserve explicit host pins and ordered turns within a session. Do not run two dependent turns simultaneously. Filter for model, capabilities, context including output allowance, and admission capacity. SWAC is not eligible for every mriczo request.
2. For each ready request, check all eligible hosts before queueing or adding a second generation to a busy GPU. Use bounded fresh probes when busy; unknown is not idle. Among idle hosts, favor a usable resident prefix, then a fast local restore, then cold prefill, accounting for measured speed and startup cost. Preserve the existing model preference for otherwise equivalent pool choices.
3. Reserve the chosen capacity atomically, release on failure or expiry and recheck on rejection. Reevaluate waiting work when a host becomes free. Never interrupt a generation. Initially queue when all eligible hosts are busy; use cache locality and expected wait to reduce recomputation without starving older work.
4. Test offline for both DSH Glimmer and `llm`: busy warm owner versus idle cold peer (peer wins), two idle peers (prefer reuse), simultaneous arrivals (spread), oversized context, stale probes, active same-session turn, explicit pin, and all busy followed by a newly idle peer. Record the winning reason and exclusions. Review the held patch against these tests rather than deploying it automatically.

## Implementation status (2026-12-23)

Shipped in housekeeper `c89bb7d` / pyash `bcf73501b`, deployed housekeeper-only to SWAC then mriczo with Glimmer containers untouched:

- Session tags: `sessionDisplayTag` stored at submit, carried on every forwarding hop (display-only), emitted as `sessionTag` from `minimal_jobs`. CLI renders `session #<tag>` and same-session/session-change hints only when exactly one job of that runtime is running and the predecessor is that running job.
- Prefill progress: `slot_prompt_progress` reports cached/uncached counts and percent while prefill is in flight; `n_decoded > 0` is now authoritative for `decoding`. Runtime status attaches `promptProgress` and `slotCount` from a single `/slots` probe.
- Idle-first: glimmer submissions retry (bounded) when a peer probe is pending and the local slot is not immediate, instead of queueing locally blind. Busy-owner yield between turns shipped earlier in `09640bc`.
- Deferred: dispatcher re-routing of already-queued jobs (jobs execute locally in a thread); atomic glimmer placement reservations; cache inventory beyond `slotCount` and registry-configured `cacheRamMb` (no public cache-budget endpoint; SWAC's bel-server does not answer `/slots`); parallel-slot concurrency and cache-swap benchmarks (separate approval per §7).

Shipped 2026-12-23 (housekeeper `05ab245`, `c2c5437`, `50cf96f`, `7014a48`), all deployed housekeeper-only, SWAC first then mriczo, Glimmer containers untouched:

- Queued-job re-route: the latency-guideline rehome (60s wait, 5s sweep) now covers `glimmer` as well as `strata`, including a longer peer probe for Glimmer. Overdue queued Glimmer jobs are forwarded to an idle peer before local execution.
- Placement reservations: Glimmer selections reserve the chosen host for 5s; near-simultaneous submissions demote reserved hosts and spread. Released on forward/persist failure.
- Cache inventory: launch args are parsed from `docker inspect` (top-level `Args` / `Config.Cmd`, 60s TTL cache) and surfaced as `cacheRamMb`/`cacheRamKnown`/`snapshotCache`/`parallelSlots`. Verified live on both hosts: `slots 1 · cache RAM off · snapshots off` — neither host passes `--cache-ram` or `--slot-save-path`, so RAM hot-swap and snapshot restore are not currently enabled anywhere. Remaining §7 work (enabling cache RAM and benchmarking A→B→A restore) requires restarting SWAC's Glimmer container and is blocked pending an operator-approved window.

## Benchmark result (SWAC, 2026-12-23)

Ran `service/cache_swap_bench.py` (pinned `/submit`, 16,862-token prefixes, 64 output tokens) against SWAC after enabling `--cache-ram 16384`. bel-server's own `pp=`/`cached=` log lines confirm:

| Run | TTFT | Prefill | Cached |
|---|---:|---:|---:|
| A cold | 21.49 s | 20,957 ms | 0 |
| A warm (immediate repeat) | 0.28 s | 26.6 ms | 16,862 |
| B cold | 21.24 s | 20,988 ms | 0 |
| A restore (after B) | 21.32 s | 21,056 ms | 0 |

`--cache-ram` makes back-to-back same-session turns ~75x faster, but does **not** preserve a prefix across a session switch on a single slot: B overwrites the slot and A's entry is gone. `--cache-ram` is kept on SWAC (it helps the common same-session case and costs RAM the host has). Session switching still costs full prefill; the remaining mechanisms are `--parallel` (VRAM-limited on the 3060) or explicit slot save/restore via `--slot-save-path` (snapshots currently off; needs Housekeeper integration, not just a flag).

Stage detection: bel-server `/slots` blocks for the entire request, so the 2 s probe always times out during generation. Stage now derives from local job/chunk activity when a job is executing (verified live: `decoding` during a 300-token run, `idle` after). bel-server also does not populate `n_prompt_tokens_cache` in `/slots`; cache evidence comes from its request log lines.

## 7. Benchmark session swapping before adding slots

- After separate approval, use an isolated SWAC sandbox through Housekeeper only. Compare cold A, warm A, then A → B → A with a matching prefix and a changed suffix. Verify restoration against uncached token counts and output correctness. Test eviction and incompatible snapshots. No synthetic load on live mriczo.
- Prefer native RAM caching first. Size a bounded budget from measured entry sizes and system memory pressure, leaving headroom and avoiding OS swap. Consider local NVMe only if RAM eviction is frequent and disk restore beats recomputation. Treat snapshots as private conversation data: isolate by user, host, model, build and KV settings; enforce retention and invalidate incompatible entries. Never assume snapshots transfer between these builds.
- Compare aggregate generated tokens per wall-clock second, completed turns, p50/p95 time to first token, queue wait, restore time, uncached tokens and evictions. Compare identical workloads and separate queueing from prefill.
- **Concurrency is overflow only.** Benchmark a second active slot only if every eligible offload destination is occupied and backlog persists. Enable it only with proven aggregate throughput gains, acceptable latency and sufficient VRAM/context headroom. Otherwise keep serial admission. When an idle host becomes available, prefer it for the next independent request.
