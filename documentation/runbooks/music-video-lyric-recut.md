# Music-video lyric recut from ASR-aligned lyrics

Companion to `music-video-clip-timing-audit.md` (the diagnostic audit). This runbook covers the **recut**: re-timing the known-lyric cut series onto the audio that was actually sung.

## Purpose

The source cut series (`lyric-cuts.series.pya`) has approximate boundaries and the exact lyric words. We do **not** trust the source timings. We run ASR to get word-level timing, align the *known* lyric words onto the ASR word stream, and re-time each cut to the ASR span its words actually occupy.

## Core algorithm — `recutFromAlignedLyrics`

Lives in `command/music_video_lyric_timing_audit.mjs` (exported). Steps:

1. Tokenize each cut's known lyric (`obText`) into expected tokens.
2. Tokenize the ASR word stream from a word-level SRT (one segment per word).
3. Align expected lyric tokens to ASR tokens (`alignTimedTokens`, monotonic Needleman-Wunsch with cut-time priors; repeats prefer the matching source-time occurrence, ties marked ambiguous).
4. Re-time each cut `[since, until]` to the ASR span its matched words occupy — **but only when the match covers ≥ half the cut's words** (`matchRatio ≥ 0.5`). A weaker match means the ASR dropped the sung phrase into a gap and only caught a stray word; re-timing would collapse the cut onto a ~0.04s sliver, so keep the proven source window instead (`status: "unmatched"`).
5. **Merge lead-in fragments** (see below).
6. Sort by start, clamp any overlap so cuts stay contiguous.

Quiz: `quiz/music_video_lyric_timing_audit.test.mjs` (43 tests, all pass).

## Lead-in merge rule

Merge cut *A* into cut *B* when **B's lyric already begins with A's tokens** (e.g. a bare `"I am"` immediately before `"I am what I see, I see what I am"`). The merged cut takes B's text and starts at `min(A.since, B.since)`. Applied in **original cut order**, so re-timed ordering never drives the merge.

- This merged source cuts 41+42 into one `"I am what I see, I see what I am"` span.
- It deliberately does **not** merge the 52/53/54 region: `"I am unity, I am infinity"` and `"I am that I am."` are distinct lyrics, so they stay separate cuts even though the ASR garbles that region ("Kennedy").

## What worked

- `recutFromAlignedLyrics` (align known lyrics → ASR, re-time to matched span).
- The targeted lead-in merge above.
- Qwen ASR at 15s chunks, word-level SRT output.

## What failed / was rejected

- `recutFromAsrPhrases` — fed the ASR's *own transcription* back as the lyric. Wrong; replaced by `recutFromAlignedLyrics`.
- Boundary-retime of the 65 packed cuts — rejected by the user; superseded by contamination-based recut.
- **WhisperX is useless for music** (user directive). Do not propose it.
- A blanket "next text starts with prev text" merge — would wrongly touch the 52/53/54 region. The merge must be the targeted prefix rule above.

## ASR passes

- **Pass 1 (baseline):** full-track `hear`, 15s chunks → `full-track-15s.srt` (word-level, ~400 segments).
- **Pass 2 (offset):** prepend 10s of silence so the 15s chunk boundaries shift from 0/15/30… to **5/20/35…**. A word sitting on a pass-1 boundary lands mid-chunk in pass 2, firming up its transcription and timing. Subtract 10s from every timestamp to recover source time. Setup: `audio-offset10.wav` (ffmpeg `concat` of `anullsrc` + source) + `hear-batch-15s-offset.pya`.

## GPU routing

- Qwen ASR routes by Housekeeper autodiscovery (no host pin; the Housekeeper picks a host whose ComfyUI is available).
- Never manually unload models or compete with unmanaged inference.
- Submit: `node command/run_pya_program.mjs <program.pya>` (set `PYA_HEAR_GPU_TARGET_HOST=<host>` only to force a specific host).

## Key files

- **Source — never modify:** `artifacts/az-i-am-refinery-claudia-refined-20261217-v1/` (`lyric-cuts.series.pya`, `audio.wav` 280s stereo 48kHz).
- Recut output: `artifacts/music-video-claudia-clip-timing-audit/recut-lyric-cuts.series.pya`.
- Side-by-side review table: `artifacts/music-video-claudia-clip-timing-audit/lyric-vs-asr-sidebyside.md`.
- Generators (scratch): `generate-recut.mjs`, `lyric-vs-asr-sidebyside.mjs` in the same folder.
- Render (after the user confirms the line-up): `node command/recut_footnote_video.mjs artifacts/music-video-claudia-clip-timing-audit/recut-lyric-cuts.series.pya artifacts/az-i-am-refinery-claudia-refined-20261217-v1/draw artifacts/az-i-am-refinery-claudia-refined-20261217-v1/audio.wav <out.mp4> --prefix lyric-draw-stage --mode karaoke`. Draw images are keyed by cut index; use the 66-image set in `artifacts/az-i-am-refinery-claudia-refined-20261217-v1/draw/`, NOT the stale 36-image `artifacts/music-lyrics/draw/`.

## Calibration facts (from the original 65 cuts)

- Median 7 words/cut, max 12 words, median 3.1 words/s, p90 5.6 words/s; only 5 cuts reach 10 words and none reach 12.
- Density cap must be **word-count** based (split phrases ~12–14 words), **not** duration-based — duration splitting wrongly chopped legitimate sustained-note cuts (few words, long duration).
- Pause threshold 0.4s yields ~44 base phrases.

## Resolved: draw coverage

The recut's 64 cut indices (001–040, 042–065) are all covered by `artifacts/az-i-am-refinery-claudia-refined-20261217-v1/draw/` (66 images, keyed by cut index). The 36-image `artifacts/music-lyrics/draw/` folder is a stale subset — do not use it. `recut-lyric-video.mp4` (280s, karaoke footnotes) rendered cleanly against the 66-image set.
## The ASR-gap guard (matchRatio ≥ 0.5)

Whisper on sung music silently drops whole phrases into dead gaps. The baseline pass had four: **162→173s, 182.7→188.4s, 230.9→238.9s, and the tail (~244–253s)**. Where a phrase fell into a gap, the aligner matched only the one stray word that leaked out and squeezed the entire cut onto that word's span — e.g. "I am unity, I am infinity" rendered as a **0.04s** sliver, and the post-verse "I am" run blurred into one "I am that I am".

Fix: a match re-times a cut only when it covers ≥ 50% of the cut's tokens; below that the cut keeps its source-refinery window. This restored the chorus and post-verse lines to full length. Genuinely short source lines ("Everywhere.", "In you.", "Infinite does.") stay short — those were never bugs.

If a line still reads wrong after this guard, the next lever is re-aligning against the **offset ASR pass** (`full-track-15s-offset.srt`, subtract 10s), which actually heard the gap regions the baseline missed.

## Boundary-prefer ASR merge (offset pass at chunk seams)

The offset pass firms up words that sit on a pass-1 chunk boundary, but using it wholesale would disturb regions the baseline already got right. `mergeAsrPreferOffsetAtBoundaries` (`command/music_video_lyric_timing_audit.mjs`) splices the two: around each baseline seam (multiples of 15s) a ±3s window trusts the offset pass; everywhere else the baseline stands. Wire it in the generator with `offsetShiftSeconds: -10`.

Rules that keep the merge safe:
- An offset segment is spliced in only when it **starts** inside a window. Accepting one whose end merely grazes the window overlaps a baseline token the merge kept and corrupts the recut alignment downstream.
- A baseline segment is surrendered only when it lies **entirely** inside a window. A straddler — e.g. a sustained note whose tail grazes the window — stays on the baseline side, or the merge deletes a long token the offset never re-heard.
- Baseline **slivers** (≤ 0.15s) that duplicate an offset word placed at a seam (same token, within 8s) are dropped, so a mis-timed stray token cannot survive beside its corrected copy.

This is what fixed "Everywhere.": the baseline dropped it 4.3s late as a 0.04s sliver at 244.30; the offset placed it at 240.04, continuous with "remains". It is **not** a "genuinely short line" case — the baseline simply mis-timed it. "In you." and "Infinite does." are different: neither ASR pass hears "Infinite does." near 271s at all, so no merge can place it and it keeps its source window.
