import unittest

from housekeeper_policy import metrics, models, routing


class HousekeeperPolicyTests(unittest.TestCase):
  def test_glimmer_runtime_alias_resolves_to_its_configured_model_id(self):
    entry = {"openaiModelId": "meta-models/Muse-Glimmer-1.5-30B-INT4-Q4_K"}
    self.assertEqual(models.resolve_glimmer_model("glimmer", entry), entry["openaiModelId"])
    self.assertEqual(models.resolve_glimmer_model(entry["openaiModelId"], entry), entry["openaiModelId"])
    self.assertEqual(models.resolve_glimmer_model("other-model", entry), "other-model")
    self.assertEqual(models.resolve_glimmer_model("glimmer", {}), "glimmer")

  def test_pool_resolution_preserves_provider_id_case_and_rejects_mismatch(self):
    entry = {"modelAliases": {"Pool": "Local-ID"}}
    self.assertEqual(models.resolve_strata_model("pool", "", entry), ("Local-ID", ""))
    model, error = models.resolve_strata_model("pool", "", entry, {"model": "Other"})
    self.assertEqual(model, "")
    self.assertIn("Other", error)

  def test_qwen4_pool_alias_is_runtime_independent(self):
    # The pool alias names a logical model, so any runtime that advertises it is
    # an eligible pool member: Strata through modelAliases, llama.cpp through its
    # configured OpenAI model ID.
    for runtime_name, kind in (("strata", "strata-chat"), ("llama.cpp", "llama.cpp-chat")):
      job = {
        "runtimeName": runtime_name,
        "profileName": "qwen4",
        "jobSpec": {"kind": kind, "payload": {"model": "qwen4"}}
      }
      self.assertTrue(models.is_logical_qwen4_pool_job(job), runtime_name)

  def test_qwen4_pool_alias_is_exact_and_not_a_variant_or_quantization(self):
    # A host variant or quantization names an exact model, not the logical pool.
    for name in ("qwen4-iq4-xs", "qwen4-35b-a3b-compact", "qwen"):
      job = {
        "runtimeName": "llama.cpp",
        "profileName": name,
        "jobSpec": {"kind": "llama.cpp-chat", "payload": {"model": name}}
      }
      self.assertFalse(models.is_logical_qwen4_pool_job(job), name)
    self.assertFalse(models.is_logical_qwen4_pool_job({"runtimeName": "llama.cpp"}))
    self.assertTrue(models.is_logical_qwen4_pool_job({
      "runtimeName": "llama.cpp",
      "jobSpec": {"kind": "llama.cpp-chat", "payload": {"model": "QWEN4"}}
    }))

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
