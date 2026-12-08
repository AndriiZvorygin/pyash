# In-place IQ4 training for Pyac

**Status** — Proposal awaiting review.

## Research question

Can the Qwen4 model we already serve in Strata learn to write and debug Pyac
programs by updating its packed IQ4 weights directly? The working hypothesis
is that verified examples can improve how the model combines Pyac vocabulary,
grammar, and execution rules on unfamiliar tasks, and that feedback from fresh
attempts can reduce repeated tool calls that make no progress.

The starting checkpoint is `qwen4-35b-a3b-ud-iq4-xs`, as served on mriczo
through the Strata trunk pack and its PLE shard. On that host,
`curl -fsS http://127.0.0.1:18886/runtime/strata/models` reports the served
model and its load state. Record the hashes of the actual checkpoint and pack
before any experiment so the baseline can be reproduced.
[Unsloth IQ4 checkpoint](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/tree/main/UD-IQ4_XS)

## What in place means

Start with a versioned copy of the existing quantized checkpoint. The
persistent weight update changes the packed codes or scales of selected blocks
in that copy. The candidate retains the same tensor shapes, quantization types,
and GGUF layout. The training path starts from the IQ4 values and needs neither
LoRA adapters nor an original BF16 checkpoint.

An IQ4_XS block stores a scale for the block, smaller scales for groups within
it, and 4-bit indexes into a fixed table of weight levels. An optimizer can
estimate which allowed code changes reduce loss, try those changes in a small
set of blocks, and accept them based on the loss of the actual quantized
candidate. Scale updates are a separate experiment because a single scale
affects several weights at once. Gradients and accumulated update signals may
use floating point. The accepted update lives in the packed checkpoint.
[IQ4_XS decoding in llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/ggml/src/ggml-vulkan/vulkan-shaders/dequant_iq4_xs.comp)

PV-Tuning demonstrates gradient guided reassignment of discrete codes alongside
optimization of continuous quantization parameters. Its published experiments
address accuracy after compression on other models and quantization formats.
They motivate the update rule here. Learning Pyac in IQ4_XS remains an open
question. [PV-Tuning paper](https://proceedings.neurips.cc/paper_files/paper/2024/file/091166620a04a289c555f411d8899049-Paper-Conference.pdf)

## How the training becomes recursive

Terminal-RSI first uses Recursive Self-Rewrite to turn successful attempts
into supervision after a fresh execution verifies them. Recursive
Policy-Refine then grades new attempts and updates the actor and a carried
critic with PPO. The retained actor generates experience for the next round.
The public recipes cover policy refinement and describe the supervised stage.
They require a CUDA training stack and do not include the rewrite data pipeline.
[Original Terminal-RSI repository](https://github.com/jyyang26/Terminal-RSI) ·
[Paper](https://arxiv.org/html/2610.22192v3) ·
[Project site](https://jyyang26.github.io/terminal-rsi/) ·
[Released checkpoint](https://huggingface.co/Teriminal-RSI/Terminal-RSI-27B)

1. Give the stock checkpoint small tasks with executable checks. Ask it to
   write Pyac from an English request, correct a bad case marker, or repair a
   program after a useful interpreter error. Save the attempted program,
   tool calls, observed results, and verifier outcome.
2. Rewrite successful attempts into useful demonstrations and re-run them in
   fresh workspaces. Update the selected IQ4 blocks on examples that pass.
   A useful demonstration can include one mistake followed by a correction
   that makes progress.
3. Have the updated checkpoint attempt new tasks. Score correct final state
   within a fixed tool-call and token budget. Record repeated calls with
   equivalent arguments and unchanged results separately from retries that
   make progress. Use fresh verified attempts for a second supervised round.
4. Consider a separate reinforcement learning stage if the supervised pilot
   works. Give strict completion priority over partial progress. A replication
   of Terminal-RSI's refinement stage would also need a critic, recalibration
   after the supervised updates, and PPO support for the quantized actor.

## First experiment and acceptance

Start with a small, named tensor subset so we can measure the update before
committing to a larger run. Establish that an unedited copy produces the same
results after a clean reload. Make a bounded update, verify that packed codes
changed in the selected blocks, and check that the changed values reach the
running model. Identify any derived Strata pack entries that duplicate edited
tensors and regenerate those entries before evaluating. Reload between
checkpoints so cached experts and conversational state correspond to the
candidate weights. Measure peak host and GPU memory through an actual update.
Inference residency on the 3090 provides no estimate for optimizer memory.

Use the existing parser, interpreter, and compiler as appropriate to check
semantic results, including expected errors. Use Criterion's records for task,
checkpoint, and runtime provenance. Hold out whole program patterns and
combinations of grammar and vocabulary. Keep those solutions outside the
agent's workspace and the training data.
[Pyash execution specification](../specifications/02-core-execution.md) ·
[Criterion specification](../specifications/26-criterion.md)

Compare three checkpoints with matched settings and seeds. Use stock IQ4,
one round of verified supervision, and a second round generated by the updated
checkpoint. If the pilot is large enough, add a control that receives the
same amount of second-round training data generated by stock IQ4. This
distinguishes the contribution of recursion from the effect of extra training.

The primary metric is the fraction of held-out tasks completed correctly
before the budget expires. Also report repeated calls, time to correct result,
and a small general coding regression set. Choose the minimum improvement and
allowed regression before seeing the comparison. A candidate is eligible for
further review only if it loads in Strata, meets those thresholds, and fits
the agreed memory budget. Keep the served checkpoint as the rollback copy and
route evaluation inference through Housekeeper.

## Review questions

1. Which IQ4_XS tensors reach Strata directly, and which have derived copies
   that need to be refreshed when their source blocks change?
2. Can a bounded code update on the current checkpoint change behavior
   reproducibly while staying within the available memory?
3. Which held-out task families and action budgets should define Pyac success?
4. Does the second round improve on one round of supervision and the control
   that uses extra attempts from stock IQ4?
