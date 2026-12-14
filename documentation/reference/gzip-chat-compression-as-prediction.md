# gzip-chat and compression-as-prediction: Pyash style analysis

Status: working reference. Written 2026-11-26 from the DEV Community article
*"LLMs are compressors. So I chatted with gzip"* by Edoardo Dusi (AWS), with
the source paper it cites: *Language Modeling Is Compression* (arXiv:2309.10668,
DeepMind, 2023) and Shannon, *Prediction and Entropy of Printed English* (1951).

This is **not** a research contribution we are adopting. It is a hands-on demo
and an essay, recorded here so the analysis is not retread later. The value is
twofold and both parts are conceptual: it is the cleanest concrete illustration
of the meaning-blind similarity the knowledge core rejects, and it independently
states two positions Pyash already holds.

**Scope note (2026-11-26).** The framing below treats compression-as-prediction
as background for a system that only serves external models. Pyash is moving to
implement its own transformers (iWSP,
[`../suggest/iwsp-pyash-implementation-plan.md`](../suggest/iwsp-pyash-implementation-plan.md)),
which makes the coding view of an IR — "a program is a lossless code; send only
what the receiver can't guess" — more directly relevant to the VLIW work than
this note originally implied. The conclusions stand: NCD is the wrong unit for
claims, and there is no mechanism here to adopt. The note is a foil, and now also
a conceptual link to the IR-as-encoding direction.

## 1. What the article actually does

It builds **gzip-chat**: a chatbot whose every next character is chosen by
DEFLATE. There is no neural network, no GPU, no weights.

1. **Decoding by compression.** To pick the next character, append each candidate
   to the text so far, `deflateRawSync` each with `level: 9`, and keep the
   character that produced the smallest output. This is greedy decoding, at
   temperature 0, with "how many bytes is this?" as the only question asked of
   gzip. Ties are broken by looking 4 characters ahead and by compressing with
   16 fillers of different lengths to surface sub-byte differences.
2. **"Training" is a preset dictionary.** zlib's preset dictionary is text gzip
   reads before compressing; DEFLATE caps it at 32 KB. A chat template
   (`q: ... a: ...` lines) turns completion into Q&A, the same trick as few-shot
   prompting.
3. **Retrieval is normalized compression distance (NCD).** Two texts that share
   bytes compress cheaply together, so
   `NCD(x,y) = (C(xy) - min(C(x),C(y))) / max(C(x),C(y))` is a 0..1 similarity
   score. gzip matches the question against stored ones, keeps the 3 closest
   pairs, writes with those as the dictionary, and refuses when the closest is
   farther than a hardcoded **0.45** ("i don't know. that question surprises me
   too much").
4. **Deployment.** One dependency-free Node HTTP server as an AWS Lambda Web
   Function behind CloudFront, deterministic answers cached for a day.

Headline numbers, which the article itself is careful to qualify:

- DeepMind compression of 1 GB of Wikipedia: gzip 32.3% whole-file / 48.1% on
  2 KB pieces; Chinchilla 8.3% on the same pieces — *but* counting the model as
  part of the compressed file makes Chinchilla's rate 14,008%. LLMs are
  impractical compressors precisely because the decoder is enormous.
- One line of Shakespeare: 41 bytes → 328 bits as text, 320 via DEFLATE, 30
  bits via a 0.5B model on both sides.
- Retrieval result: fewer pairs are better. 3 closest pairs answer 11/15; all
  477 with no retrieval answer 3/15. Every extra pair is another place to copy
  from by mistake.
- Scored 10/15 answered cases right, refused all 5 it had no answer for — a demo
  number, not a benchmark.

The author's own conclusion, which is the thesis worth recording: **the harness
does most of the work.** gzip "is a search engine with a copy machine attached";
the template, retrieval, cutoff and stop rules (all human-written) carry the
result, because the model can only copy.

## 2. The central relationship

| Pyash idea | gzip-chat artifact | What actually transfers |
| --- | --- | --- |
| knowledge core "not a vector store": similarity search cannot answer "is this the same claim" (`documentation/suggest/knowledge-core.md` §1) | NCD retrieval over stored Q&A pairs | a *concrete, reproducible counter-example*: NCD ties "does edo have offspring?" with "does edo have a podcast?" because it matches bytes, not meaning |
| canonical claim identity via `deriveClaimKey` (`program/library/knowledge_core.mjs`) | nearest-compression match with a 0.45 cutoff | nothing mechanical; the contrast is the point — identity by meaning vs proximity by bytes |
| required `by num` confidence with an undefined meaning (knowledge-core review Q7) | the 0.45 NCD threshold, swept on held-out questions and still refusing paraphrases | an independent argument that *no* threshold separates "same meaning" from "nothing in common"; confidence is hidden wording |
| "few precise anchored evidence beats dumping a corpus" (the MeMo note, §2.4/§2.5) | 3 closest pairs beat all 477 by 6 answers | corroboration of the precision-over-recall stance for evidence selection |
| determinism and byte-stability across backends | gzip is deterministic; answers are cacheable by URL; no weights | aesthetic alignment only; no mechanism to borrow |
| the VLIW IR as a "high-precision encoding" that round-trips (`documentation/reference/pyac-vliw-*.md`) | lossless DEFLATE coding, sender transmits only the surprise | conceptual rhyme (an IR is a code), not a technique we need |

## 3. Why it does not bind on Pyash

**No mechanism to adopt.** gzip-chat is retrieval plus copying plus a
hand-written harness. Pyash does not need a compressor-as-decoder, and the demo
does not propose a new capability. It is an educational microcosm of RAG.

**It is the wrong similarity measure for the job the knowledge core does.** NCD
is similarity-by-shared-bytes. The knowledge core's unit is a claim with a
canonical identity, precisely because "close in bytes" is not "the same claim"
and cannot express conflict. This is the same boundary the knowledge core
already draws against vector stores; NCD is the purest form of that failure and
therefore the best illustration of it, not a candidate replacement.

**Its scale model is inverted.** The demo wins by keeping the dictionary tiny
(few hundred bytes per answer). The knowledge core has to hold a corpus and
scale (R12/T7). The two are solving different problems.

## 4. What is worth taking

**a. One cross-reference for the "not a vector store" boundary.** In the
knowledge core, cite gzip-chat/NCD as the concrete, reproducible form of the
failure: surface similarity ties a paraphrase with an unrelated question. It is
more convincing than the abstract statement because you can run it.

**b. An independent argument for the `by num` question.** Dusi's remark that an
LLM's confidence "has the same problem, it's just hidden behind better wording"
is ad-side support for knowledge-core review question 7: a confidence number
cannot mean truth, because no threshold cleanly separates "same meaning" from
"nothing in common." Record it; do not build on it.

**c. Corroboration for precision over recall.** The retrieval table (3 pairs >
10 > 30 > all) is a small, concrete data point for preferring few, precise,
anchored evidence over broad context — the same stance the MeMo note takes.

## 5. Decision

A reference note only. Cross-referenced from `knowledge-core.md` §1 ("Not a
vector store") and review question 7. **No work item, no standalone proposal, no
experiment** — the article's own failures already make the point, so a
NCD-vs-claim-identity benchmark would be redundant. If a reviewer wants the demo
run against `quiz/fixtures/pyac_roundtrip_corpus.pya`, that is a curiosity, not
a task.

## 6. Reproducing

```bash
# the article
curl -sSL "https://dev.to/aws/llms-are-compressors-so-i-chatted-with-gzip-12ji" -o gzip-chat.html

# the code and its eval
# https://github.com/edodusi/gzip-chat

# the source paper
curl -sSL "https://arxiv.org/abs/2309.10668" -o lmic.html
```
