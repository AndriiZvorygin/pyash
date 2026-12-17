"""Normalize provider token usage and validate decode rates."""
import math
from typing import Any, Dict


# Routing accepts single-sequence decode samples, not aggregate or prefill rates.
MAX_DECODE_TOKENS_PER_SECOND = 10_000


def valid_decode_sample(tokens: int, seconds: float) -> bool:
  return (tokens > 0 and math.isfinite(seconds) and seconds > 0
          and tokens <= seconds * MAX_DECODE_TOKENS_PER_SECOND)


def ollama_generation_metrics(result: Any) -> Dict[str, Any]:
  if not isinstance(result, dict):
    return {}
  try:
    output_tokens = int(result.get("eval_count"))
    eval_duration_ns = float(result.get("eval_duration"))
  except (TypeError, ValueError, OverflowError):
    return {}
  generation_seconds = eval_duration_ns / 1_000_000_000
  if not valid_decode_sample(output_tokens, generation_seconds):
    return {}
  metrics = {
    "output_tokens": output_tokens,
    "generation_seconds": generation_seconds,
    "tokens_per_second": output_tokens / generation_seconds
  }
  try:
    prompt_tokens = max(0, int(result.get("prompt_eval_count") or 0))
    if prompt_tokens:
      metrics["prompt_tokens"] = prompt_tokens
  except (TypeError, ValueError):
    pass
  return metrics


def chat_generation_metrics(result: Any) -> Dict[str, Any]:
  if not isinstance(result, dict):
    return {}
  usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
  details = usage.get("prompt_tokens_details")
  if not isinstance(details, dict):
    details = usage.get("input_tokens_details")
  if not isinstance(details, dict):
    details = {}
  try:
    prompt_tokens = max(0, int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0))
    output_tokens = max(0, int(usage.get("completion_tokens") or usage.get("output_tokens") or 0))
    cached_tokens = max(0, int(
      details.get("cached_tokens")
      or details.get("cache_read_tokens")
      or usage.get("cache_read_input_tokens")
      or usage.get("cached_input_tokens")
      or 0
    ))
  except (TypeError, ValueError):
    return {}
  if not prompt_tokens and not output_tokens and not cached_tokens:
    return {}
  return {
    "prompt_tokens": prompt_tokens,
    "cached_prompt_tokens": min(prompt_tokens, cached_tokens),
    "output_tokens": output_tokens
  }
