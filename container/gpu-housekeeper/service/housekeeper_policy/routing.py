"""Rank viable routes by throughput, priors, capacity and latency."""
from typing import Any, Dict, List


MIN_ROUTE_THROUGHPUT_SAMPLES = 3


def select_fastest_route_candidate(
  candidates: List[Dict[str, Any]],
  host_id: str
) -> tuple[Dict[str, Any], str]:
  """Prefer measured speed, then matching benchmark priors, then host rank."""
  measured = len(candidates) > 1 and all(
    int(item.get("throughputSampleCount") or 0) >= MIN_ROUTE_THROUGHPUT_SAMPLES
    and isinstance(item.get("measuredTokensPerSecond"), (int, float))
    and float(item["measuredTokensPerSecond"]) > 0
    for item in candidates
  )
  if measured:
    return max(candidates, key=lambda item: (
      float(item["measuredTokensPerSecond"]), int(item.get("score") or 0),
      item.get("hostId") == host_id, item.get("deviceId") == "gpu0"
    )), "measured-throughput"

  benchmark = len(candidates) > 1 and all(
    isinstance(item.get("benchmarkTokensPerSecond"), (int, float))
    and float(item["benchmarkTokensPerSecond"]) > 0
    for item in candidates
  )
  if benchmark:
    return max(candidates, key=lambda item: (
      float(item["benchmarkTokensPerSecond"]), int(item.get("score") or 0),
      item.get("hostId") == host_id, item.get("deviceId") == "gpu0"
    )), "benchmark-throughput-prior"

  priorities = [int(item.get("routePriority") or 0) for item in candidates]
  if len(candidates) > 1 and max(priorities, default=0) != min(priorities, default=0):
    return max(candidates, key=lambda item: (
      int(item.get("routePriority") or 0), int(item.get("score") or 0),
      item.get("hostId") == host_id, item.get("deviceId") == "gpu0"
    )), "configured-host-priority"

  best_score = max(int(item.get("score") or 0) for item in candidates)
  equally_viable = [item for item in candidates if int(item.get("score") or 0) == best_score]
  call_comparable = len(equally_viable) > 1 and all(
    isinstance(item.get("estimatedCallSeconds"), (int, float))
    for item in equally_viable
  )
  load_comparable = len(equally_viable) > 1 and all(
    item.get("warm") is True or isinstance(item.get("estimatedLoadSeconds"), (int, float))
    for item in equally_viable
  )
  if call_comparable:
    return min(equally_viable, key=lambda item: (
      float(item["estimatedCallSeconds"]), item.get("hostId") != host_id
    )), "call-duration"
  if load_comparable:
    return min(equally_viable, key=lambda item: (
      float(item.get("estimatedLoadSeconds") or 0), item.get("hostId") != host_id
    )), "model-load-time"
  return next((item for item in equally_viable if item.get("hostId") == host_id), equally_viable[0]), "capacity-score"
