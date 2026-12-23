---
name: housekeeper-add-host
description: "Register an existing trusted peer with a Linux GPU Housekeeper entry host and verify container reachability."
---

# Add an existing peer

1. At the repository root run `hostname -s` and `./housekeeper status` on the approved Linux entry host. This does not provision a host. Require an independently installed, ready peer with a unique ID and trusted private Housekeeper URL. Set `PEER_URL` to that base URL without credentials.
2. Check from inside the entry container, not just its host. Require a healthy, ready response:

```sh
docker exec gpu-housekeeper python3 -c 'import sys,urllib.request; print(urllib.request.urlopen(sys.argv[1]+"/health",timeout=5).read().decode())' "${PEER_URL:?peer URL required}"
```

3. Save the old `GPU_HOUSEKEEPER_PEERS` value privately. In `container/gpu-housekeeper/service/.env` append `;id=http://peer:18886` using the real unique ID and URL; omit the leading semicolon for the first entry. Preserve existing peers. Never expose provider ports or add the entry host itself.
4. [Deploy](../housekeeper-deploy/SKILL.md) when idle. Check `curl -fsS http://127.0.0.1:18886/snapshot` for the new ID in `federation.peerHealth` without failures. Fleet status has a fixed host list; it cannot prove enrollment.

If unhealthy, check container DNS, trusted routing and the peer's bind address. Restore the prior peer list and redeploy when idle if enrollment fails. Keep workers pointed at the entry host.
