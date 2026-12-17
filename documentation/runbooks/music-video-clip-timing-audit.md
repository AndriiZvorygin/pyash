# Song-agnostic music-video lyric-cut audit

## Goal

For any song, audit whether existing lyric cuts fit the words actually sung, identify omitted lyric runs that need their own cuts, and show likely vocal-free or silent intervals. The audit is diagnostic: it must not silently rewrite or replace the source cut series, source audio, captions, or rendered video. Missing-cut text and timing are review-only drafts, not trusted lyric edits.

## Ownership boundary

- **Pyash owns workflow and ASR.** A request supplies any song's source audio, expected lyric-cut series, scope (`all` or `selected`), tolerances, and output paths. The generated Pyash batch runs one continuous full-track `hear` pass plus one padded `hear` pass per selected source cut. Qwen inference routes through Housekeeper; expected lyric text is never supplied as ASR context.
- **JavaScript owns media, deterministic DSP, and reporting.** It extracts padded per-cut WAVs, fingerprints source/cut/audio/transcript inputs, rebases local SRT timestamps to source time, aligns global words to expected lyrics, and writes separate report/candidate artifacts. A montage is optional for listening only; montage ASR is never authoritative.
- **DSP makes conservative suggestions, not model predictions.** A deterministic 30 ms frame / 10 ms hop analysis measures RMS, autocorrelation, and spectral peaks without loading a new model. It labels `near-silence`, `music/no-vocal-likely`, `vocal-likely`, or `uncertain`; pitch alone never proves that a sound is singing. ASR words corroborate vocal spans, while ambiguous non-silent spans stay uncertain.
- Configuration remains in Pyash rather than new CLI flags. The Claudia request and runner are example data/wiring only; reusable behavior has no Claudia paths or IDs. The runner remains opt-in and does not change any video-generation stage graph.

## Algorithm

1. **Resolve source cuts.** Read the generator's Pyash cut series or an SRT. Validate unique positive IDs and non-negative increasing intervals. `scope "all"` processes every source cut; `scope "selected"` requires explicit IDs.
2. **Prepare source-time inputs.** For each selected cut `[start, end]`, extract `[max(0, start - pad), min(audioDuration, end + pad)]`. Store the clip path/hash, transcript path, source offset, original lyric, and source audio/cut hashes. The full-track SRT filename includes the source-audio hash so a transcript from a different audio version cannot be mistaken for current output.
3. **Transcribe without priming.** Run the generated Pyash batch: one `hear` on the uninterrupted source audio and separate `hear` jobs for each padded clip. Never use the silence-separated montage for alignment. Let Housekeeper manage model placement/admission.
4. **Align in source time.** Full-track SRT timestamps are already source-relative. Rebase each per-cut SRT timestamp by its clip's recorded source offset. Normalize case/punctuation while retaining order, repetitions, contractions, and surface text. Align the continuous transcript monotonically against expected cut tokens with cut-time priors, so repeated lyric lines prefer the matching source-time occurrence and ties are marked ambiguous.
5. **Audit boundaries and gaps.** Per-cut SRTs confirm local timing and context bleed; report speech span, leading/trailing silence, word rate, mismatches, and word timestamps outside the current cue. Merge DSP spans with global ASR evidence: ASR-overlapping spans are vocal-likely; low-energy spans are near-silence; likely instrumental spans remain unassigned; tonal or otherwise ambiguous spans stay uncertain.
6. **Discover omitted lyrics.** Cluster unmatched global ASR words in source time. A proposed new cut needs word-level timestamps, at least two tokens (or a longer run plus vocal-likely DSP support), active audio, no repeated-line tie, and no overlap with existing cuts. Raw ASR text/timing stays review-only. Isolated words, coarse phrase timestamps, silence-only hallucinations, and conflicts remain report-only.
7. **Reconcile candidate intervals.** Existing timing candidates require clean expected-word alignment and word-level local timestamps. Reject any existing/new candidate overlap or neighboring-cut conflict; do not stretch a cut across instrumental/silent gaps. Never auto-apply or render candidate cuts.
8. **Seal and write artifacts.** The report records source/clip/transcript hashes, ASR backend/config, source-time cut diagnostics, unmatched-word drafts, and vocal/silence/instrumental/uncertain spans. A transcript manifest is sealed on the first successful report; changed SRTs are rejected until preparation is rerun. Candidate series/captions and the structured missing-cut proposal report are separate from source files and safe to inspect or edit manually.

## Intended Claudia integration

The tracked Claudia runner is an opt-in example over an already-produced audio file and lyric-cut series. Its request uses `scope "all"`, so every source cut is checked, and it writes source-hash-specific full-track ASR, per-cut transcripts, activity spans, transcript manifest, missing-cut drafts, report, and candidate series under `artifacts/music-video-claudia-clip-timing-audit/`. For another song, copy the request and edit only source paths/output paths and optional tolerances; no code path depends on Claudia or fixed cut IDs. The runner remains separate from video generation.

The preparation manifest fingerprints source audio and cuts, and each clip has a content hash/source offset. Reporting rejects changed sources, changed prepared clips, changed sealed SRTs, and output paths that alias source/transcript artifacts. Candidate timing changes and missing-cut drafts never overwrite source artifacts.

## Validation snapshot

The fixture-free Claudia Housekeeper run `20261217-015` audited 65 cuts and sealed 66 transcripts (one full track and 65 padded windows). The source audio and cut hashes matched preparation. The report listed 74 review items and four proposed timing changes in a separate candidate series.

Global alignment was ambiguous. Of 410 recognized tokens compared with 435 expected tokens, 17 were unmatched in nine runs. All nine stayed out of the candidate series. These are review leads, not confirmed omissions.

- Cuts 035 and 047 matched the expected lines, but proposed boundaries conflicted with neighboring cuts. Review the surrounding words before moving either boundary.
- Cut 064 returned zero cues. This means no local words were recognized, not that the audio was silent.
- Raw DSP marked one span as likely instrumental. The final report marked none: overlapping ASR changes a span to `vocal-likely`, while a `vocal-likely` DSP span without ASR becomes `uncertain`. Neither method proves whether someone sang.

## Review checklist

- The example uses 0.6s padding, 0.12s lead-in, and 0.18s tail-out; its 0.9s gap is used only if an optional listening montage is enabled. Montage gaps never enter source-time alignment.
- `scope "all"` is the generic default for a complete song audit; use `scope "selected"` only when a partial run is intentional.
- Review all ASR text/timing manually. In particular, `music/no-vocal-likely` and missing-cut proposals are conservative evidence, not ground truth.
