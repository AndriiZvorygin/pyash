---
name: pyash-vocab-tooling
description: "Inspect, add, link, validate, and publish Pyash atoms, compounds, English forms, and WordNet or Chinese mappings."
---

# Pyash Vocab Tooling

Use this skill for vocabulary lookup, vocabulary edits, WordNet coverage, or
compound-sweep operations.

## Start with the operator guide for sweep work

Read [the dev-vocab operations guide](../../documentation/runbooks/dev-vocab-operations.md)
before operating a sweep. It is the canonical step-by-step workflow for the
designated sweep checkout, host checks, counts, decision history, recovery,
promotion, validation, and publishing. Do not rely on chat history.

For ordinary vocabulary edits and reconciliation, follow the repository's
current `AGENTS.md`; work on the current branch and preserve all unrelated
changes. Do not switch branches to perform vocabulary work. For an active
remote sweep, use the exact checkout and branch required by the operations
guide, and never reset, stash, or switch that active checkout.

## Pick the right operation

- Look up an English form or POS-qualified WordNet sense with <code>kwon TERM</code>
  or <code>kwon n:07558676-n</code>.
- Count linked WordNet senses with
  <code>node command/wordnet_link_coverage.mjs</code>.
- Resolve multiple active WordNet links on one Pyash atom with
  <code>node command/wordnet_atom_collision_refinery.mjs</code>, when the
  requested task is to select one atom sense and release the others for
  compound coverage. Read the artifact and runbook policy first.
- Read sweep state with the guide's read-only <code>inspectWordnetSweep()</code>
  command. Do not run the refinery to get a status count.
- Propose an atom with <code>node command/vocab_atom_suggest.mjs "CONCEPT"</code>.
- Add a compound from existing atoms with
  <code>node command/compound_catalog_add.mjs "TARGET" "GLOSS" MODIFIER HEAD</code>.
- Read unique-English-form refinery status with
  <code>node command/pyac_english_form_refinery_status.mjs</code>; resume its
  Housekeeper-backed queue with <code>node command/pyac_english_form_refinery.mjs</code>.
- Review one exact WordNet entry with
  <code>node command/vocabulary_entry_review.mjs ENTRY.pya</code>.
- For Chinese character links, follow
  [the Chinese character refinery skill](../pyash-chinese-character-atom-refinery/SKILL.md).

Each WordNet link identifies one POS-qualified synset. The collision refinery
groups those links by Pyash atom spelling, across parts of speech, and chooses
one anchor per atom. It omits English target labels from the model prompt:
Pyash identity is the target, and Pyac definitions and citations ground the
choice. English forms, lemma matches, frequency, and WordNet relations are
supporting evidence rather than identity.

## Guardrails

- accepted-llm is an accepted outcome when it is already in the canonical
  active catalog. Do not insert a second manual-promotion step. Verify the
  active record before reporting it as available.
- review, uncertain, rejected, and failed are not accepted links. Distinguish
  semantic uncertainty from a provider, parser, queue, or storage failure by
  reading the saved decision and error evidence.
- Use the configured GPU Housekeeper for model work. Never call Ollama or
  another provider directly.
- The atom collision refinery leaves one active bridge sense for each
  colliding atom. If the model response is invalid or says `uncertain` or
  `no-fit`, the runner uses a deterministic ranked fallback and marks the
  review with `decisionSource: ranked-fallback`. Review those decisions
  separately because the fallback ranks evidence but cannot judge semantic fit
  as well as the model. Accepted curated atom reviews lock their sense and
  override model selection. Accepted compound reviews preserve their sense as
  a compound while removing it from the component atom's collision group. The
  canonical review map reserves removed senses from future atom allocation
  while leaving them available to compound allocation.
- This refinery resolves collisions among existing atomic links. It does not
  create WordNet links for Pyac entries that currently have none.
- Edit canonical atom, compound, bridge, lemma, or Chinese-link catalogs.
  Generated kwon_*_index.pya files are sidecars; rebuild them with
  <code>node command/vocab_lookup_index.mjs</code> instead of editing them.
- Do not commit ignored run artifacts, newspapers, prompts, responses, or
  unpromoted decision history. Publish only intended active vocabulary.

The generated reference dictionary mirrors exact WordNet citations and glosses
from the authoritative Pyac reference volume. When that volume changes, refresh
the checked-in citation snapshot with
<code>node command/sync_pyac_wordnet_citations.mjs</code> before rebuilding the
Pyash reference. The sync records the Pyac commit and volume hash. It updates
dictionary source links and glosses only; Pyash's active atom-to-sense
assignments remain in the bridge and collision-review catalogs.

## Unique English forms for Pyac entries

The refinery reads the authoritative sibling Pyac volume at
<code>../pyac/dictionary/reference.pyac</code>, decoded by the prebuilt
<code>../pyac/target/release/pyac-dictionary</code>. It does not use the
generated Pyash reference snapshot to determine eligibility. It considers
source-linked entries without a unique English form under Pyac lookup:
case-preserving NFC with whitespace/hyphen folding, excluding grammar-marker
forms ending in <code>_</code>. Qwen may propose a specific established English
word or concise compound grounded in the entry's source citations and glosses.
All inference goes through GPU Housekeeper.

Use the status command to inspect the saved worklist, decisions, active lock,
and accepted count without starting inference. Before a first run it decodes the
local Pyac volume to calculate coverage and queue size. The refinery command
resumes its bounded queue and writes accepted rows incrementally to
<code>program/library/translation/pyac_english_unique_forms.pya</code>. This
accepted-only Pyash catalog cites source links attached to the same Pyac key.
Prompts and nonaccepted history remain in ignored <code>artifacts/</code>.
Syncing these accepted forms into the Pyac source volume is a separate
Pyac-owned workflow.

## Validation

Run the narrow test group for the changed vocabulary type, query the resulting
entry with kwon or pyash dict, and rebuild lookup indexes only when the new
entry must be visible immediately. For exact test commands and the WordNet,
compound, Chinese, and dictionary procedures, follow the operator guide and its
linked subsystem references.
