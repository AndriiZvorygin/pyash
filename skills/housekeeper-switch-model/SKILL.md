---
name: housekeeper-switch-model
description: "Verify a local model read-only, or switch from Strata to the configured llama.cpp model."
---

# Verify or switch a local model

## Verification only — read-only, even while busy

For a verification request, run **only** `./housekeeper model verify MODEL` from the repository root. Replace `MODEL` with the exact literal ID supplied by the user. No idle requirement, status check, other preflight or configuration change. Example:

```sh
./housekeeper model verify example-org/Example-7B-GGUF
```

Report the result or error and stop. Do not proceed to switching.

## Switch only when explicitly requested

1. From the repository root run `hostname -s` and `./housekeeper status`. Require an authorized idle Linux target (mriczo or swac). Confirm the exact `GPU_HOUSEKEEPER_LLAMACPP_MODEL_ID`, installed artifacts and VRAM requirement before changing anything. Arbitrary weight swaps, pulls and remote switches are unsupported.
2. If replacing competing Strata residency, [disable and verify the approved source](../housekeeper-disable-model/SKILL.md) first. Stop if not authorized or not verified. Recheck idle status. Set `TARGET` to the exact configured llama.cpp ID.

```sh
./housekeeper model load "${TARGET:?configured llama.cpp ID required}" &&
  ./housekeeper model verify "$TARGET"
```

3. Confirm `./housekeeper status` shows the intended local runtime loaded with the target ID. This does not change client defaults or peer routing.

On failure report the last successful step, including whether Strata remains disabled. Do not retry blindly or force eviction. Use the disable skill's rollback only after confirming safe capacity and authorization.
