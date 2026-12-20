# Luna6: plan Strata retirement — no execution authorized

Do not deploy, stop services, restore files or delete data under this plan. Obtain separate operator approval for each host and a final file manifest before cleanup.

## 1. Establish the rollback boundary

On Mriczo two original conversion inputs were removed during planning. No increase in free space was confirmed. Before any further cleanup, ask whether to restore them. The [pinned Unsloth revision](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/tree/85a51187d937d87d799be9a10fa30732ee31432c) matches the verified SHA-256s below. Original base: `~/Strata-data/models/qwen4-35b-a3b/`. Restoration would require 22,523,088,448 bytes plus staging overhead. Do not overwrite existing files.

```text
513d029c8c267ee07c9d6742dd9958629bb73d4046604524ce3a6734b813120c  UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf
397b01d27efe1fc0f3f53bafb33f9d4f065cb1c22d7e4b5d042823e03b571f89  MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf
```

The disabled Mriczo service still references the processed trunk, second shard as PLE, projector, converted MTP runtime and pack. Preserve them. The active Swift mount and the SWAC tunnel are separate dependencies.

## 2. Replace one host at a time

Keep Mriczo serving. Complete the [Mac Studio plan](macstudio-qwen4.md), then the [SWAC plan](swac-qwen4.md), each under its own approval. Do not free staging space by removing rollback weights. For each require local managed inference with the exact replacement ID, correct execution host, real client `qwen4` routing, required tools, vision, streaming and context, then a controlled cold-start retest. A peer answer is not a local pass. On failure retain the old route and follow that host’s rollback.

## 3. Prepare a retirement manifest

For each host record free space, exact IDs, service definitions, startup hooks, mounts, private configuration backups, active clients, queues, peer routes and durable jobs. Map each proposed file to its resolved path, allocated bytes, owner, open handles, hardlinks, shared caches, checksum and recovery source. Report unknowns as blockers. Exclude conversations, credentials, edited source trees, other model packs and shared artifacts.

## 4. Separately approved cutover and cleanup

After acceptance, prevent new local Strata admissions without removing the logical alias. Let all jobs drain; never cancel or reorder. Require Housekeeper-confirmed discharge before retiring local registration, warm policy and autostart. Recheck health and routing. Keep shared tunnels, agents and adapters until all hosts and clients migrate. Stop on ambiguous ownership or incomplete rollback.

Submit the exact per-host manifest for deletion approval. Only then recheck paths and consumers and remove individually approved files, never a wildcard. Compare filesystem free space before and after, accounting for snapshots and open deleted files. Report measured change, remaining dependencies and real post-cleanup probe results. Treat repository adapter removal as a separate reviewed change.
