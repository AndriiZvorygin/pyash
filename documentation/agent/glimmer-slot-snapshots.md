# Glimmer handoff: slot snapshot save-before-switch / restore-after

Goal: make switching between sessions on a single-slot Glimmer host cheap
instead of a full prefill. Build on `documentation/agent/glimmer-session-visibility.md`;
the visibility work, idle-first routing, rehome and `--cache-ram` benchmark
are shipped. This document covers only the remaining mechanism: explicit
KV slot snapshots.

## Verified facts (SWAC, 2026-12-23)

- `POST /slots` with an `action` returns 404 until the server is started
  with `--slot-save-path <dir>`. The binary expects `slot_id` and
  `filename` fields; actions are `save`, `restore`, `erase`.
- `--cache-ram 16384` alone does **not** survive a session switch on one
  slot: benchmark showed warm repeat `cached=16862`, restore-after-switch
  `cached=0` (full 21 s prefill). The single slot's KV is overwritten.
- bel-server `/slots` blocks for the whole request (prefill and decode),
  so save/restore must only run **between jobs**, when the slot is idle.
- bel-server does not populate `n_prompt_tokens_cache` in `/slots`;
  cache evidence comes from its `glimmer: mode=agent pp=… cached=…`
  request log lines.
- SWAC's `betelgeuse-glimmer` container currently has only read-only
  mounts. A writable snapshots volume must be added.
- Snapshot format is build-specific (model file, quantisation, draft,
  cache types). A snapshot is only restorable on the same host, same
  image, same model and cache settings.

## 1. Enablement (host-local, SWAC first)

- Add a writable volume to the `betelgeuse-glimmer` compose service,
  e.g. named volume `glimmer-snapshots` mounted at `/data/snapshots`,
  and `--slot-save-path /data/snapshots` to its command. Keep
  `--cache-ram` (it still wins for back-to-back same-session turns).
- Validate with `docker compose --profile managed-runtimes config`,
  recreate the container, and start it through the Housekeeper
  (`POST /runtime/begin {"runtimeName": "glimmer"}`). Confirm
  `./housekeeper status` reports `snapshots on`.
- Gate all Housekeeper snapshot logic on the already-shipped
  `snapshotCache` status field (launch-arg derived). When it is false,
  behaviour is exactly as today.

## 2. Snapshot index (Housekeeper-side, the only source of truth)

- Persist an index beside the session-affinity state (`.pya`, same
  durability pattern), keyed by the full 64-hex affinity digest:
  `{filename, fingerprint, promptTokens, savedAt, lastUsedAt}`.
  Filenames are derived from the digest and fingerprint hash — never
  from user content or raw session keys.
- `fingerprint` = host id + model path/alias + `build_info` from
  `/props` + cache-type and parallel settings from launch config.
  Restore only when the live fingerprint matches exactly; otherwise
  delete the entry and proceed cold.
- Cap the index (default: 8 snapshots, 24 GiB total, 24 h TTL),
  configurable via `GPU_HOUSEKEEPER_GLIMMER_SNAPSHOT_*` env vars.
  Evict LRU by `lastUsedAt` using the `erase` action plus file removal.
- Snapshot files hold conversation KV: mount the volume `0700`-owned,
  treat them as private data, and clear the index on runtime discharge.

## 3. Save-before-switch / restore-after (in `execute_registered_job`)

All actions run after the execution gate is acquired and before the
job's request is sent, so the slot is guaranteed idle:

1. Track the last executed session per runtime in memory.
2. If the incoming Glimmer job has a session affinity id and the
   runtime's previous session differs, first `save` the current slot
   under the previous session's key (best-effort, 10 s timeout).
3. If the incoming job's session has a valid snapshot, `restore` it
   before dispatch. On any failure (missing file, fingerprint
   mismatch, HTTP error, timeout) fall through to a normal cold
   request — never fail the job for a snapshot problem.
4. Record the outcome on the job record: `snapshotRestore` =
   `hit` / `miss` / `failed` and `snapshotRestoreMs`. Anonymous jobs
   (no affinity id) never save or restore.

Rationale for saving the *previous* session at the next dispatch
rather than at job completion: it keeps exactly one save point, runs
under the gate (slot idle), and the save cost is charged to the
switching job's queue time, not to the completed job's client.

## 4. Routing interplay

- No change to placement in v1. Affinity already keeps a session on
  one host; snapshots make switches on that host cheap. Cross-host
  snapshot migration stays out of scope (snapshots are host-local).
- A snapshot hit is strictly better than a prompt-cache hit, so when
  both an affinity owner and a snapshot holder exist they should
  agree; if they ever diverge, prefer the snapshot holder and update
  affinity memory after a successful restore.

## 5. Telemetry

- `./housekeeper status`: per-runtime snapshot summary from the index
  (count, total bytes, most recent session tag), and per-job
  `snapshot restore hit/miss` alongside the existing session tag.
- Keep the existing `snapshotCache` on/off indicator; it now also
  gates the feature.

## 6. Testing

- Offline first: unit tests with a fake slot-action transport —
  save-before-switch ordering, restore hit, fingerprint mismatch
  discards, restore failure falls through to cold, anonymous jobs
  skip, LRU eviction, TTL expiry, save timeout never blocks dispatch.
  Full suites: `npm run test:gpu-housekeeper` and the status quiz.
- Live validation on SWAC only (approved window, queue idle):
  extend the cache-swap benchmark with a snapshot-enabled run —
  A cold, B cold, A again — and require bel-server's log to show
  `cached≈full prompt` on the restore plus TTFT in low single digits.
  No synthetic load on mriczo; mriczo only after SWAC proves out.

## 7. Rollback

- Remove `--slot-save-path` and the snapshots volume from the compose
  file, recreate and start via the Housekeeper. Snapshot actions 404
  again, the index is ignored (feature gated off), and behaviour
  returns to today's `--cache-ram`-only state. No data migration.
