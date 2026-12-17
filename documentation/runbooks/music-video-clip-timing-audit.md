# Selected music-video clip timing audit

## Goal

For selected lyric scenes, make it easy to see whether the current scene interval fits the words actually sung there, whether words are missing or extra, and where a reviewed timing correction could go. The audit is diagnostic: it must not silently rewrite or replace the source cut series, captions, or rendered video.

## Ownership boundary

- **Pyash owns the workflow and ASR.** The Claudia audit request supplies source audio, expected lyric cuts, selected cut IDs, padding/tolerances, and output locations. Pyash invokes its existing timestamped `hear` stage on the selected-audio montage; the Qwen backend routes inference through Housekeeper. No ASR/model call is made from the JavaScript adapter.
- **JavaScript owns media and report plumbing.** The adapter extracts and pads selected windows, joins them with silence, records a source-time manifest, then compares Pyash `hear` SRT output with the expected lyrics and writes a report plus separate candidate files. It must not own generator policy or acceptance.
- Configuration remains in Pyash, not new CLI flags. The data-only request is `examples/pyash/music-video-claudia-clip-timing-audit-request.pya`; the runner is `examples/pyash/music-video-claudia-clip-timing-audit.pya`. The runner is opt-in and does not change the Claudia video-generation stage graph.

## Algorithm

1. **Resolve the selected cuts.** Read either the generator's Pyash cut series or an SRT file. Validate every source cut has a unique positive ID and a non-negative, increasing interval, then resolve selected IDs from the Pyash audit request. Do not run ASR over unselected scenes by default.
2. **Prepare source audio.** Use the generator's WAV (or extract audio from the supplied video). For each selected cut `[start, end]`, extract `[max(0, start - pad), min(audioDuration, end + pad)]`, then concatenate the selected windows with a configurable silence gap. Store the source cut, padded source interval, montage interval, and extraction path in the manifest.
3. **Transcribe without priming the answer.** The PYA runner calls the existing timestamped `hear` stage on the montage. Do not pass expected lyric text as ASR context; that could bias recognition. Keep the batch bounded and let Housekeeper manage GPU placement/admission.
4. **Rebase and align.** Convert ASR-relative montage timestamps to source-audio time by adding the selected window's source offset; report segment timestamps in that source time base. Normalize case and punctuation conservatively while retaining word order, repetitions, contractions, and meaningful tokens. Align expected lyric tokens to recognized words, but classify unmatched words outside the cue as padded context rather than lyric extras. Keep the original expected text and raw ASR transcript in the report.
5. **Measure timing fit.** For each cut, report its duration, in-cue ASR speech span, leading/trailing silence, word count, words per second, and expected words whose recognized timestamps spill beyond the cut. Keep context-only words separate so the padding does not inflate speech-span or WPS metrics. Flag captions that cross montage windows, start/end in a gap, or otherwise have ambiguous window mapping.
6. **Classify evidence, not guesses.** Flag text mismatch when expected words are missing/substituted or the ASR finds extra words inside the cue. Flag a possible short cut when expected speech is truncated at the end or recognized expected words spill past its end; flag possible excess duration when the cue contains more leading/trailing silence than the configured tolerance. Report a likely-good fit when the expected words align inside the cut with the configured breathing room. If the ASR returns phrase-level rather than word-level timestamps, lower the timing precision and do not claim exact word boundaries.
7. **Make safe recommendations.** Only when the expected lyric aligns cleanly, word-level timestamps are available, and ASR-to-window mapping is unambiguous, propose a candidate interval from the first matched word minus configured lead-in to the last matched word plus configured tail-out. Reject candidates that overlap neighboring source cuts or another candidate interval; if the transcript has a mismatch or boundary conflict, mark the cut for manual review instead of inventing a boundary. Never auto-apply a recommendation.
8. **Write reviewable artifacts.** Emit one structured `.pya` report row per selected cut, including source cut/text, ASR transcript/source-time timestamps, alignment operations, metrics, evidence flags, and any candidate interval. Refresh separate candidate cut/caption files on every successful report; when no safe candidates exist, write unchanged copies of the source series so older proposals cannot remain stale. Preserve all source files unchanged. The Pyash procedure owns the accept/reject step.

## Intended Claudia integration

The tracked Claudia runner is an opt-in audit over an already-produced source audio file and cut series. Edit the source paths and selected cut IDs in `examples/pyash/music-video-claudia-clip-timing-audit-request.pya`, then run `node command/run_pya_program.mjs examples/pyash/music-video-claudia-clip-timing-audit.pya`. It prepares selected audio, invokes Pyash `hear` through Housekeeper, and writes the report under `artifacts/music-video-claudia-clip-timing-audit/`. It remains a separate PYA entrypoint rather than an automatic stage in the full generator, so an audit does not submit ASR work or draw a full video unless explicitly requested.

The preparation manifest fingerprints both source audio and source cuts. Reporting rejects either file if it changed after preparation, checks that candidate/report paths do not alias source artifacts, validates extracted WAV durations before caching, and reconciles proposals across the candidate series.

## Validation snapshot

The fixture-free run audited cuts 35 and 47 using Pyash `hear` with `qwen3-asr-timestamps-attn2` through the `qwen-comfyui` Housekeeper path. Cut 35 aligns exactly after padding-only “Powerful”/“Please” are kept as context, but its “Please” ASR segment crosses montage windows, so the result is review-only. Cut 47 returns “pillow” for “pail,” omits “out,” and places the opening “I” 0.058s before the current cue; both cuts are flagged for review and no candidate edits are proposed. The report is `artifacts/music-video-claudia-clip-timing-audit/timing-audit.pya`; sung-word ASR remains evidence for human review, not ground truth.

## Review questions for the first implementation

- The current example uses 0.6s analysis padding, 0.9s inter-clip silence, 0.12s lead-in, and 0.18s tail-out. Change these in the Pyash request when a run needs different tolerances.
- Select only the cut IDs that need review; the example selects cuts 35 and 47 rather than every scene.
- Review ASR mismatches manually before accepting any suggested timing, since sung-word ASR can hallucinate or omit words.
