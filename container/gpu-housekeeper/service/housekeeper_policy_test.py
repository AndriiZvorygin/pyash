import unittest

from housekeeper_policy import metrics, models, routing


class HousekeeperPolicyTests(unittest.TestCase):
  def test_pool_resolution_preserves_provider_id_case_and_rejects_mismatch(self):
    entry = {"modelAliases": {"Pool": "Local-ID"}}
    self.assertEqual(models.resolve_strata_model("pool", "", entry), ("Local-ID", ""))
    model, error = models.resolve_strata_model("pool", "", entry, {"model": "Other"})
    self.assertEqual(model, "")
    self.assertIn("Other", error)

  def test_decode_metrics_exclude_prefill_rates(self):
    result = {"eval_count": 20, "eval_duration": 1_000_000_000}
    self.assertEqual(metrics.ollama_generation_metrics(result)["tokens_per_second"], 20)
    self.assertEqual(metrics.ollama_generation_metrics(dict(result, eval_duration=1)), {})

  def test_throughput_requires_enough_samples_on_both_hosts(self):
    local = {"hostId": "a", "throughputSampleCount": 3, "measuredTokensPerSecond": 10}
    peer = {"hostId": "b", "throughputSampleCount": 2, "measuredTokensPerSecond": 20}
    choose = routing.select_fastest_route_candidate
    self.assertEqual(choose([local, peer], "a"), (local, "capacity-score"))
    peer["throughputSampleCount"] = 3
    self.assertEqual(choose([local, peer], "a"), (peer, "measured-throughput"))
