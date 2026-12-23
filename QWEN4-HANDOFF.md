# Qwen4 handoff: omit prior-turn reasoning at prompt rendering

Resume here. Work directly, not via another subagent. Two worker attempts ended with TRANSPORT; there is no implementation patch. Baseline dev c615cff84. Preserve unrelated changes, including untracked container/gpu-housekeeper/service/compose.swac.yaml. Follow AGENTS.md. No installation, deployment, service restart, DSH reload or model lifecycle changes. All inference must go through GPU Housekeeper.

## Objective

For verified compatible Qwen4 llama.cpp routes, default the outgoing chat request to `chat_template_kwargs.preserve_thinking = false`. Keep generating reasoning, preserve reasoning since the latest user message (including active tool loops), and retain earlier final answers, tool exchanges and instructions. Do not rewrite saved history, strip message fields, change reasoning effort or install Weave. This saves rendered prompt tokens, not network bytes or necessarily DSH's own token estimate.

## Evidence so far

Mriczo's loaded Swift-Qwen4 template defaults to true. On that host a non-generating `/apply-template` A/B test with synthetic markers confirmed false removed past reasoning only. The other hosts are not verified. In 501 historical Qwen4 tool requests reasoning represented 55% of text bytes, **not** measured token savings. Some reasoning is current-turn and must remain.

## Implementation checkpoints

1. Run `./housekeeper status`. Inspect `container/gpu-housekeeper/service/server.py`, especially `execute_llama_cpp_job`, route resolution, outbound body creation, streaming and retry paths. Locate existing llama.cpp tests. Check actual selected runtime identity, not just the requested pool alias. Last observed models:
   - mriczo: `jakeatx/Swift-Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF`
   - swac: `jakeatx/Qwen4-35B-A3B-ATX-12GB-3.5bpw-GGUF`
   - macstudio: `ukisai/Swift-Qwen4-35B-A3B-GGUF`
2. Verify `/props` and non-generating `/apply-template` on each reachable host using authorized local access. Mriczo's Housekeeper container previously reached `http://llamampere-qwen4:8082`. Use synthetic messages: user A, assistant with `reasoning_content: OLD_MARKER` and a decision, user B, assistant with `reasoning_content: ACTIVE_MARKER` and a tool call, matching tool result. Compare omitted setting, true, false. Only false should drop OLD_MARKER; verify decision, ACTIVE_MARKER, tool ID/name, arguments and result survive where rendered by baseline. Do not enable unverified routes. No broad model-name substring match.
3. Write failing focused regression tests first. Cover absent kwargs, unrelated nested options, explicit true and false, unsupported routes, original input immutability, normal submission and retries. Apply the smallest server change to the outgoing copy only. Copy nested kwargs before setting a missing default. Preserve existing validation for malformed values. Do not add a per-request network probe. Run focused tests and report the patch and test results before benchmarking.
4. Measure prompt tokens with `/tokenize` on the paired rendered prompts using identical special-token settings. Record host, model, baseline, false, absolute and percentage reduction. Include a single-turn control and a longer multi-turn case. Label synthetic results. Never print private payloads. If practical, compare matched managed Housekeeper jobs with explicit true/false for latency, cache use, tool validity and answer quality; skip if unsupported and report gaps. Do not infer speedups from token counts.
5. Review diff and run relevant server tests. Follow repo publication rules for scoped, validated changes. Report verified routes, exclusions, test results, benchmark limitations and commit. Stop before deployment; live activation requires separate authorization. Rollback for compatible requests: explicitly set `preserve_thinking: true`.

Defer Weave, broader pruning, summarization and memory redesign. If the route cannot be identified reliably, report that blocker rather than changing all llama.cpp jobs.
