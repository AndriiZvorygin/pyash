"""Resolve Strata pool aliases and provider-facing job envelopes."""
import json
import re
from typing import Any, Dict, List, Optional

from . import normalize_text


# Verified with llama.cpp /apply-template: false keeps the active tool loop.
TURN_SCOPED_THINKING_MODELS = {
  "jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF",
  "jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF",
  "ukisai/Swift-Qwen4-35B-A3B-GGUF",
}


def normalize_model_aliases(value: Any) -> Dict[str, str]:
  """Normalize per-runtime logical model names to exact provider model IDs."""
  if isinstance(value, str):
    try:
      value = json.loads(value or "{}")
    except (TypeError, json.JSONDecodeError) as err:
      raise RuntimeError("GPU_HOUSEKEEPER_STRATA_MODEL_ALIASES must be a JSON object") from err
  if value is None:
    return {}
  if not isinstance(value, dict):
    raise RuntimeError("Strata modelAliases must be a JSON object mapping aliases to exact model IDs")
  aliases: Dict[str, str] = {}
  for raw_alias, raw_model in value.items():
    alias = normalize_text(raw_alias).lower()
    model = normalize_text(raw_model)
    if not alias or not model:
      raise RuntimeError("Strata modelAliases requires non-empty alias and model ID strings")
    aliases[alias] = model
  return aliases


def resolve_glimmer_model(requested_model: str, runtime_entry: Dict[str, Any]) -> str:
  """Resolve the logical Glimmer route to its exact llama.cpp model ID."""
  requested = normalize_text(requested_model)
  if requested != "glimmer" or not isinstance(runtime_entry, dict):
    return requested
  return normalize_text(runtime_entry.get("openaiModelId")) or requested


def host_strata_model_aliases(pool_name: str, host_models: List[Dict[str, Any]]) -> Dict[str, str]:
  """Name each enrolled host's Qwen4 variant `<pool>-<host>` for explicit placement."""
  pool = normalize_text(pool_name).lower()
  aliases: Dict[str, str] = {}
  for item in host_models:
    if not isinstance(item, dict):
      continue
    host_id = normalize_text(item.get("hostId")).lower()
    model = normalize_text(item.get("model"))
    if not host_id or not model or not model.lower().startswith(f"{pool}-"):
      continue
    aliases[f"{pool}-{host_id}"] = model
  return aliases


def strata_model_aliases(
  runtime_entry: Dict[str, Any], runtime_status: Optional[Dict[str, Any]] = None
) -> Dict[str, str]:
  aliases = normalize_model_aliases(runtime_entry.get("modelAliases"))
  configured = normalize_text((runtime_status or {}).get("model"))
  if configured.lower() == "qwen4" or configured.lower().startswith("qwen4-"):
    aliases.setdefault("qwen4", configured)
  return aliases


def host_pinned_pool_alias(name: str) -> str:
  """`<host>` from a `qwen4-<host>` pin, or "" for the pool name and exact model IDs."""
  text = normalize_text(name).lower()
  if not text.startswith("qwen4-") or re.search(r"\d", text[6:]):
    # Provider IDs such as `qwen4-35b-a3b-compact` carry a quantization suffix.
    return ""
  return text[6:].replace("-", ".")


def host_strata_model_target(job: Dict[str, Any]) -> Optional[str]:
  """Return the host named by a `qwen4-<host>` request, or None for pool/exact requests."""
  if normalize_text(job.get("runtimeName")).lower() != "strata":
    return None
  if any(normalize_text(name).lower() == "qwen4" for name in (
    job.get("modelAlias"), job.get("modelRoutingName")
  )):
    return None
  job_spec = job.get("jobSpec") if isinstance(job.get("jobSpec"), dict) else {}
  payload = job_spec.get("payload") if isinstance(job_spec.get("payload"), dict) else {}
  hosts = [host_pinned_pool_alias(job.get("profileName")), host_pinned_pool_alias(payload.get("model"))]
  pinned = {host for host in hosts if host}
  # Ambiguous pins (a profile naming one host and a payload model naming another)
  # keep the normal pool path instead of guessing.
  return pinned.pop() if len(pinned) == 1 else None


def resolve_strata_model(
  profile_name: str,
  payload_model: str,
  runtime_entry: Dict[str, Any],
  runtime_status: Optional[Dict[str, Any]] = None
) -> tuple[str, str]:
  """Resolve a logical Strata profile on this host and reject mismatched exact IDs."""
  profile = normalize_text(profile_name)
  requested = normalize_text(payload_model) or profile
  aliases = strata_model_aliases(runtime_entry, runtime_status)
  alias = ""
  if profile.lower() in aliases and (not normalize_text(payload_model) or requested.lower() == profile.lower()):
    alias = profile.lower()
  elif requested.lower() in aliases:
    alias = requested.lower()
  elif host_pinned_pool_alias(profile) or host_pinned_pool_alias(requested):
    # `qwen4-<host>` names a host; the router forwards there. Whichever host
    # executes resolves the pin to its own variant, because `aliases["qwen4"]`
    # is this host's Qwen4 model.
    alias = "qwen4"
  if alias:
    resolved = aliases[alias]
    configured = normalize_text((runtime_status or {}).get("model"))
    if configured and configured != resolved:
      return "", f"Strata alias {alias} maps to {resolved}, but this host is configured for {configured}"
    return resolved, ""
  configured = normalize_text((runtime_status or {}).get("model"))
  if requested and configured and requested != configured:
    return "", f"Strata model is not available on this host: requested {requested}, configured {configured}"
  return requested, ""


def job_with_resolved_model(job: Dict[str, Any], model_name: str) -> Dict[str, Any]:
  """Create a provider-facing envelope using the chosen host's exact model ID."""
  resolved = normalize_text(model_name)
  if not resolved:
    return dict(job)
  result = dict(job)
  result["profileName"] = resolved
  result["resolvedModel"] = resolved
  job_spec = job.get("jobSpec")
  if isinstance(job_spec, dict):
    result_spec = dict(job_spec)
    payload = job_spec.get("payload")
    if isinstance(payload, dict):
      result_payload = dict(payload)
      result_payload["model"] = resolved
      result_spec["payload"] = result_payload
    result["jobSpec"] = result_spec
  return result


def is_logical_qwen4_pool_job(job: Dict[str, Any]) -> bool:
  # `qwen4` is the only cross-host logical alias: it is not a provider model or
  # quantization, and each host resolves it to its own exact model ID. The pool
  # is runtime-independent, so Strata publishes it through `modelAliases` and
  # llama.cpp through its configured OpenAI model ID; only the exact alias name
  # selects the pool, never a `qwen4-<variant>` model ID.
  names = [job.get("modelAlias"), job.get("modelRoutingName"), job.get("profileName")]
  job_spec = job.get("jobSpec") if isinstance(job.get("jobSpec"), dict) else {}
  payload = job_spec.get("payload") if isinstance(job_spec.get("payload"), dict) else {}
  names.append(payload.get("model"))
  return any(normalize_text(name).lower() == "qwen4" for name in names)
