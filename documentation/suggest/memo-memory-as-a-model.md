# Memory as a Model: What the MeMo Paper Changes for Pyash

**Status:** proposal awaiting review. Nothing in Pyash changes today. This
document records a paper, checks a viral summary of it against the paper itself,
and states what it would mean for this repository if it were worth pursuing.

## Purpose

A post from [@CrazyShyyt](https://x.com/CrazyShyyt) claims that "RAG is
officially dead" because MIT built an AI called MeMo that does not need RAG: it
trains a small, dedicated memory model on your documents, keeps the frontier LLM
frozen, and interrogates the memory model "in 3 quick turns, like a detective
questioning a witness," with NarrativeQA accuracy more than double RAG's, no
flinch when the corpus is doubled with distractors, and a +26.7% jump when the
reader model is swapped.

The claim points at a real paper — *MeMo: Memory as a Model* (arXiv:2605.15156,
Quek et al., NUS / A*STAR / MIT CSAIL / Liquid AI, 14 May 2026, v2 20 May 2026).
The interesting question for this repository is not whether the paper is good.
It is **whether the problem MeMo attacks is the problem the knowledge core
attacks, and whether its answer is one we would ever want.**

The short answer stated up front so a reviewer can stop early if it is wrong:

- **The paper is real and its results are strong**, but the post takes the
  best-case benchmark for each headline number and calls it the result. The
  "more than 2x" is MeMo on NarrativeQA *with the strongest reader model,
  against graph-based RAG*; against dense RAG under the same reader the gap is
  far smaller.
- **MeMo is a training-time mechanism.** It fine-tunes a 1.5B–14B model on a
  synthesized reflection-QA dataset. Pyash does not train models today, so the
  mechanism is out of scope — and the iWSP direction
  ([`iwsp-pyash-implementation-plan.md`](iwsp-pyash-implementation-plan.md)) does
  not change that: iWSP authors weights in closed form, it does not train a
  separate memory model. §2.1 records the distinction.
- **But MeMo is a closer fit than that note was**, because it targets RAG — and
  Pyash's knowledge core already says "not a vector store." MeMo and the
  knowledge core reach the same diagnosis (retrieval over chunks is the wrong
  unit) and cure it in opposite ways: MeMo bakes facts into a memory model's
  weights; Pyash puts them in an inspectable claim store. That opposition is the
  useful part.
- **MeMo's results are evidence for placing memory outside the model, not for
  moving it in.** Its headline "plug-and-play" win — train memory once, swap
  the reader LLM, gain up to +26.7% — is exactly the property Pyash gets by
  construction, because Pyash's memory already lives outside the reader model.
  MeMo has to keep a model frozen and add a *second* model to get there.
- **One idea transfers: the structured multi-turn interrogation.** Pyash's
  resolver views are single-shot projections. MeMo's three-stage query protocol
  (grounding → entity identification → answer seeking) is a concrete shape for
  the knowledge core's "answer flow with citations" (R10) and for case
  adjudication. It requires no training and no model of its own.
- **The honest outcome is a note, not a project.** Same verdict as the sleep and
  telepathy notes: a reference entry, a cross-reference from the knowledge core,
  and the interrogation idea flagged. No training, no memory model, no adoption
  of MeMo.

---

## Part 1 — The evidence

### 1.1 The post

- Post: <https://x.com/CrazyShyyt/status/2125859848965534161>
- Author: CrazyShyyt (@CrazyShyyt), "the crazy sh\*t happening in AI. Explained"
- Posted: 2026-11-26 07:50 UTC
- Engagement at capture: 35.9K views, 552 likes, 82 reposts, 40 replies
- Media: one image, a figure from the paper

Reproduce the capture:

```bash
curl -sSL "https://api.fxtwitter.com/CrazyShyyt/status/2125859848965534161"
```

`x.com` itself serves an anti-bot page to plain HTTP clients; the FxTwitter API
returns the same post as JSON with no key.

Three replies under the post already make the two criticisms this note makes:
@ryan_ntk asks "so every doc update means retraining a memory model?", and
@priestessofdada warns that "even overfitted memory models get messy when it
comes to generalization … the best way to handle this is still with indexed
vectors." Those are the right questions, and Part 2 answers them from the paper
rather than from the replies.

### 1.2 The paper

- *MeMo: Memory as a Model*
- Ryan Wei Heng Quek, Sanghyuk Lee, Alfred Wei Lun Leong, Arun Verma, Alok
  Prakash, Nancy F. Chen, Bryan Kian Hsiang Low, Daniela Rus, Armando
  Solar-Lezama — NUS, A\*STAR, University of Tokyo, Liquid AI, and MIT CSAIL
  (Rus and Solar-Lezama; the Singapore-MIT Alliance for Research and Technology
  is the bridge)
- arXiv:2605.15156v2 [cs.CL], 20 May 2026
- Code and data: supplementary materials attached to the submission

```bash
curl -sSL "https://arxiv.org/abs/2605.15156" -o memo-abs.html
curl -sSL "https://arxiv.org/html/2605.15156v2" -o memo.html
```

"MIT built" is imprecise: MIT CSAIL is two of nine authors; the lead
institutions are NUS and A\*STAR, and Liquid AI is a commercial co-author. The
work is not wrong, but the attribution in the post flatters the provenance the
same way the headline flatters the numbers.

### 1.3 What the paper does

MeMo separates two models:

- **A frozen Executive model** — any LLM, open or proprietary, used as a black
  box. The paper uses Qwen2.5-32B-Instruct and Gemini-3-Flash.
- **A trained Memory model** — a small model (1.5B or 14B, initialized from the
  Qwen2.5 / Gemma3 / LFM2.5 families) fine-tuned on a synthesized dataset.

**Training.** A Generator model (Qwen2.5-32B-Instruct) turns the target corpus
into a *reflection QA dataset* through five steps: (1) direct and indirect fact
extraction, (2) consolidation of related QA pairs, (3) verification and
rewriting for self-containment, (4) entity surfacing to combat the reversal
curse, and (5) cross-document synthesis. The Memory model is then supervised
fine-tuned (answer tokens only, never conditioned on source documents) so it
absorbs the corpus into its weights. This is the crucial point the post
understates: **the knowledge ends up in parameters, not in any store you can
read.**

**Inference.** The Executive model queries the Memory model through a
**structured multi-turn protocol** with three stages:

1. **Grounding** — decompose the query into atomic sub-questions, answered
   independently.
2. **Entity identification** — iteratively narrow candidate entities with
   follow-up sub-queries until one is chosen or the budget is spent.
3. **Answer seeking and synthesis** — query for supporting facts about the chosen
   entity, then synthesize the final answer.

The post's "3 quick turns" is a simplification: it is three *stages*, each
itself potentially multi-turn with its own budget, temperature and prompts. The
"detective questioning a witness" metaphor is the authors' own, and fair.

**Continual integration.** New disjoint corpora are folded in by *model
merging* (task vectors combined with TIES / DARE), not by retraining on the
union — a 33% compute cut at two corpora, Θ(K) instead of Θ(K²), at a real
accuracy cost.

### 1.4 The post against the paper

| Post says | Paper says | Verdict |
| --- | --- | --- |
| RAG is officially dead | argues MeMo beats retrieval baselines on three benchmarks | overstated framing; a research result, not an obituary |
| MIT built it | NUS, A\*STAR, Univ Tokyo, Liquid AI, MIT CSAIL | imprecise: two MIT authors of nine |
| MeMo: instead of a database, train a small memory model on your documents | a dedicated Memory model SFT-trained on a synthesized reflection-QA dataset | accurate |
| Main frontier LLM stays 100% frozen | Executive model is frozen, black-box, no weight or logit access | accurate |
| no vector DB, no chunking | no retrieval index; chunking is a corpus-preparation detail, present for long docs | accurate in spirit; "no chunking" is about inference, not preprocessing |
| interrogates the memory model in 3 quick turns | a structured multi-turn protocol in three stages | accurate, simplified |
| NarrativeQA 53.6% vs RAG's 23.2%, more than 2x | 53.58% for MeMo vs 23.21% for HippoRAG2, both with Gemini-3-Flash | accurate for *graph RAG under the strongest reader*; against dense RAG (NV-Embed 26.62%) the gap is smaller, and MeMo falls to 26.85% under Qwen2.5-32B |
| Doubled corpus with distractors: RAG -6.2%, MeMo +0.55% | on BrowseComp-Plus: NV-Embed/HippoRAG2 ↓6.22, MeMo ↑0.55 | accurate for BrowseComp-Plus; on MuSiQue MeMo actually ↓1.77 (within one std) |
| Trained once, swapped Qwen2.5-32B → Gemini-3 Flash, +26.7% overnight | +26.73% on NarrativeQA (12.45% BrowseComp, 11.90% MuSiQue) | accurate, best-case benchmark; the gain is real on all three |
| plug-and-play, no retraining | no access to Executive weights/logits; yes | accurate |
| We spent 3 years fixing memory with better search engines; the answer was a second brain | the paper's own framing, and its own critique of RAG | accurate as a thesis |

### 1.5 The paper's own numbers

**Table 2 — head-to-head accuracy (%).** MeMo's Memory model is
Qwen2.5-14B-Instruct; "Perfect Retrieval" is the in-context upper bound.

| Dataset | Reader | MeMo | Best RAG baseline | Perfect Retrieval |
| --- | --- | --- | --- | --- |
| BrowseComp-Plus | Qwen2.5-32B | 54.22 | HippoRAG2 56.11 | 79.67 |
| BrowseComp-Plus | Gemini-3-F | **66.67** | HippoRAG2 66.33 | 88.33 |
| NarrativeQA | Qwen2.5-32B | **26.85** | NV-Embed 20.59 | 51.42 |
| NarrativeQA | Gemini-3-F | **53.58** | NV-Embed 26.62 / HippoRAG2 23.21 | 60.41 |
| MuSiQue | Qwen2.5-32B | **48.30** | HippoRAG2 42.17 | 62.83 |
| MuSiQue | Gemini-3-F | **60.20** | HippoRAG2 57.00 | 73.00 |

Read honestly: MeMo wins outright on NarrativeQA and MuSiQue under both readers;
it *loses* to HippoRAG2 on BrowseComp-Plus with the Qwen reader (54.22 vs 56.11),
which is why the post quotes NarrativeQA. The post's "more than 2x" is real but
is MeMo-with-Gemini against graph-RAG-with-Gemini on one benchmark.

**Table 3 — noise robustness (%).** Adding one corpus of distractor documents.

| Method | BrowseComp-Plus Δ | MuSiQue Δ |
| --- | --- | --- |
| NV-Embed-V2 | −6.22 | −4.83 |
| HippoRAG2 | −6.22 | −5.16 |
| MeMo | +0.55 | −1.77 |

The "didn't flinch" claim holds on BrowseComp-Plus; on MuSiQue MeMo also
degrades, just less than retrieval. The paper labels the −1.77 "within one
standard deviation" of zero.

**Table 6 — model merging vs full retraining (NarrativeQA).** Merging costs
≈48 GPU-hours vs ≈72 for full retrain (33% less), but trails full retrain by
11.0% (Qwen reader) to 19.1% (Gemini reader) in accuracy. Merging still beats
every retrieval baseline. So "every doc update means retraining" (the reply's
worry) is *half* answered: you do not retrain the union, but you do train a new
Memory model per corpus and accept a measurable accuracy loss to merge it.

### 1.6 What the numbers do not say

1. **It is a training framework with a real training bill.** The paper reports
   ≈150–240 GPU-hours of *data generation* and ≈90–180 GPU-hours of *training*
   per benchmark, on H200s. Ingestion is not free; it is a fine-tuning job per
   corpus.
2. **Knowledge lives in weights, so it cannot be audited or retracted.** The
   paper's own impact statement flags this: reducing reliance on explicit
   retrieval "may obscure the provenance of retrieved information, making it
   harder to attribute the sources." A fact baked into a Memory model cannot be
   cited to an anchor, contested, or retracted the way a claim can.
3. **Capacity is bounded and acknowledged.** Appendix B: performance "is
   inherently bounded by the representational capacity of Memory model," and
   "sufficiently large or information-dense corpora will exceed what a
   fixed-size Memory model can correctly compress." Constant-time retrieval is
   bought by capping what can be remembered.
4. **The generation pipeline is expensive and partly quadratic.** Step 5
   (cross-document synthesis) is O(k·C²·Q²) and is simultaneously the most
   important step (removing it collapses NarrativeQA to 6.37%) and the cost
   bottleneck.
5. **The gains are benchmark- and reader-dependent.** AIME-style "the number"
   does not exist here; every headline is one cell of a table, and the post
   quotes the best cell each time.

---

## Part 2 — Why this could matter to Pyash

### 2.1 MeMo trains a model; Pyash's direction authors weights

**Scope note (2026-11-26).** The original framing of this section ("this
repository serves models; it does not fine-tune them") predates the iWSP
direction. Pyash is moving to author and execute its own transformers
([`iwsp-pyash-implementation-plan.md`](iwsp-pyash-implementation-plan.md)), and
that plan explicitly allows gradient updates as one update method. The
distinction that still holds is narrower and sharper: iWSP's default is
**authored, inspectable weights in closed form**, whereas MeMo **trains a
separate memory model**. So MeMo's mechanism is not the iWSP method — but the
earlier blanket "we do not train, so this is out of scope" should be read as
"we do not train a dedicated memory model."

Every load-bearing component of MeMo is a training-time component: a synthesized
reflection-QA dataset, supervised fine-tuning of a 1.5B–14B model, model merging
across corpora. iWSP's counterpart is authoring the latent and projections by
hand so a reviewer can read them — which is also why an iWSP-style memory
compression (the MLA latent in the iwsp plan's A.12) is *more* inspectable than
MeMo's trained memory model. The mechanism cannot be adopted as-is, and the
proposal in Part 3 is not "build a memory model." It is a note plus one
transferable design idea.

### 2.2 The problem the paper attacks, we solved differently

MeMo's complaint is precise and it is *our* complaint too: naive retrieval over
chunks is the wrong unit, it does not synthesize across documents, and it is
brittle to noise. The knowledge core's proposal makes the same argument — it is
explicitly "not a vector store," because similarity search cannot answer "is
this the same claim." Two independent lines of work concluding the same thing
about chunk-retrieval is worth recording.

The difference is where the memory goes.

| MeMo | Pyash knowledge core |
| --- | --- |
| Memory in a trained model's weights | Memory in canonical claim identities and evidence records |
| Facts are unauditable, un-retractable | A claim carries provenance and can be retracted, with the retraction recorded |
| Retrieval cost independent of corpus size, by capping capacity | Query views over a persisted snapshot; scale is an open, measured target (R12/T7) |
| Conflict handling emerges from the Reader model's reasoning | `contested` is a deterministic resolver view; conflicts are surfaced, not reasoned around |
| Relies on a black-box reader being reasonable | Deterministic views, byte-identical across interpreter, JS and C |
| "Obscures provenance" (the paper's own words) | Provenance is the first-class point of the store |

The shapes rhyme; the substrate does not, and the substrate is the whole
argument.

### 2.3 MeMo's results are evidence for external memory, not against it

This is the part worth sitting with. MeMo's most marketable result is that it
**trains memory once and swaps the reader model** — Qwen2.5-32B to Gemini-3-Flash
for +26.7% on NarrativeQA with no retraining. The post sells this as
plug-and-play magic. Read structurally, it is a proof of a narrower claim:
**memory decoupled from the reasoning model survives a reader upgrade.**

Pyash already has that property by construction. The claim store is not tied to
any model; a claim written by one agent is readable by the next, by a different
local model, or by a frontier model, with no retraining and no representation
coupling — which is exactly the "representation coupling" MeMo's related work
section names as the flaw of latent-memory methods. MeMo needed a *second*
trained model and a frozen first one to approximate what a claim store gets by
not putting memory in a model at all.

So the honest use of this paper is as supporting citation for the knowledge
core's central bet, with one honest caveat: MeMo's numbers show that an
*internal* memory can be made to work and to beat retrieval. The paper does not
compare against an external claim store of the kind Pyash proposes; it compares
against vector and graph retrieval. That comparison is the one still open, and
it is Pyash's to run, not MeMo's.

### 2.4 The one transferable idea: structured multi-turn interrogation

MeMo's durable contribution for us is not the memory model. It is the
**protocol**: do not answer a question with a single retrieval or a single
resolver projection; decompose it, ground it, narrow it, then synthesize with
citations. The paper's ablation is blunt about why it matters — removing the
cross-document synthesis stage that feeds this protocol collapses accuracy.

Pyash's knowledge core today resolves in one shot: `claim choose` returns a
view (`current`, `contested`, `provenance`) over the store. That is the right
primitive, but requirement R10 ("answer flow with citations, contested state
surfaced") and the adjudication tranches (T4/T5) describe something closer to
MeMo's shape: a query that decomposes into sub-queries, gathers evidence per
sub-query, surfaces conflicts, and assembles a cited answer. The three stages
map onto the claim store cleanly:

- **Grounding** → resolve identity: which claim keys does this question touch?
  (`deriveClaimKey`, entity pages from T1.)
- **Entity identification** → disambiguate the subject against the ontology and
  alias rules the layout spec must define (the gap `18-pyash-agent.md` §4.1
  names: "does not define hashing or entity aliases").
- **Answer seeking** → gather evidence and provenance for each resolved key,
  surface `contested`, and cite `source#anchor`.

This is a query-engine shape over *claims*, not over *weights*. It needs no
training, no memory model, and no black-box reader. It is also cheap to specify
in the KB layout spec (T1) and to test with the golden corpus, because every
step is deterministic and replayable — the opposite of MeMo's stochastic
multi-turn sampling.

### 2.5 What we should not take

- **The capacity trade.** "Constant-cost retrieval" is bought by compressing
  the corpus into a fixed-size model. Appendix B admits the ceiling. A knowledge
  core that must hold a corpus cannot accept a fixed representational budget; it
  must scale or refuse, visibly. That is R12/T7, and MeMo is a reminder of why a
  fixed cap is not acceptable, not a model for it.
- **The provenance loss.** The paper's own impact statement concedes that
  memory-in-weights obscures attribution. Pyash's entire reason to exist is the
  opposite. Do not let a "just use a memory model" shortcut erode the claim
  contract's provenance guarantees.
- **The training bill as "free."** Ingestion in MeMo is hundreds of GPU-hours
  per corpus. Our ingestion (digestion, source registration, evidence
  normalisation) is cheap and inspectable by comparison. Pricing knowledge
  integration as a training job would be a regression.

### 2.6 Where the two notes meet

This note and `sleep-framework-continual-learning.md` are the same argument
twice. That paper puts consolidated memory in weights via a sleep phase; this
paper puts corpus memory in weights via a second model. Both are training-time
answers to "the model's knowledge is frozen"; both concede that weight-resident
knowledge is hard to inspect; both are best used by Pyash as evidence for the
external, auditable memory the knowledge core already is. The difference is
that MeMo competes directly with RAG (which Pyash also rejects), so its
diagnosis is the closer match, while its cure is the one Pyash deliberately did
not choose.

---

## Part 3 — Shape of a proposed change

If a reviewer accepts this as a direction, the work lands as documentation, and
only after the review questions are answered:

- **A facts note** under `documentation/reference/` recording the paper, the
  verified numbers in §1.5, and the corrections in §1.4, so nobody re-reads the
  post and believes each headline is the overall result.
- **A cross-reference** from `documentation/suggest/knowledge-core.md` to this
  note, because MeMo is the strongest published case that retrieval over chunks
  is the wrong unit — which is the knowledge core's premise — and because the
  external-vs-internal contrast in §2.2 is the useful content.
- **An idea to carry into the knowledge-core sequence, not to build now:** the
  structured multi-turn interrogation (§2.4) as a candidate shape for R10's
  answer flow. It should be considered when T1 (KB layout) and T4 (cases) are
  specified, and it should be written as a *deterministic* query decomposition
  over claim keys, not a stochastic reader loop. Whether it earns a tranche is a
  reviewer's call, not this note's.
- **Nothing else.** No memory model, no training, no fine-tuning, no model
  merging, no adoption of MeMo's code.

### Exclusions

This proposal does not propose, and a reviewer should not read it as proposing:

- any training, fine-tuning, distillation, synthesised-QA generation, or model
  merging;
- building or depending on a "memory model" of any size;
- putting durable knowledge into model weights, which would make it
  unauditable and un-retractable;
- replacing the claim store with a vector store, a graph store, or a trained
  memory — MeMo argues against chunk retrieval, not for the claim unit;
- a claim that Pyash should adopt MeMo's numbers as targets (they are retrieval
  baselines, not claim-store baselines);
- a benchmark suite.

---

## Review questions

1. **Is the knowledge core's answer better or just different?** MeMo puts memory
   in a trained model and beats retrieval; Pyash puts it in a claim store that
   retrieval never gets compared against in this paper. What measurement would
   show the claim store earns its place against MeMo's own benchmarks — and is
   that measurement ours to run?
2. **Does the multi-turn interrogation shape actually help R10, or does it
   import a stochastic protocol into a deterministic core?** The value depends
   on keeping every stage a pure function of the snapshot. Is that achievable,
   or does decomposition need a model in the loop, which would put us back in
   MeMo's territory?
3. **Does MeMo change anything about R12/T7 (scale)?** It offers a cautionary
   ceiling (Appendix B) rather than a solution. Does that strengthen the case
   for an indexed, persisted KB over any fixed-capacity representation, or is it
   orthogonal?
4. **Should this and the sleep note be merged into one reference entry** on
   "memory in weights vs memory in a store," since both reach the same
   conclusion from different papers?
5. **Is the cross-reference to `knowledge-core.md` earned?** The knowledge core
   says "not a vector store"; MeMo shows a trained memory beating a vector store
   on some benchmarks. Does citing MeMo strengthen that boundary, or invite the
   misreading that we endorse replacing retrieval with something?
6. **Where should this land if it lands?** A reference note plus a
   cross-reference, as the sleep note proposed — or does the interrogation idea
   deserve a line in the T1/T4 findings before any reference note is written?
