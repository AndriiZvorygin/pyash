# 09. Speech And Hear

Purpose: define `say`/`hear` contracts, streaming behavior, and artifact/evidential recording.

## 1. Verb and keyword table

| Surface | Meaning | Application |
| --- | --- | --- |
| `be say do` | synthesize/output speech | TTS or speech rendering |
| `be hear do` | transcribe/input speech | STT ingestion |
| `be hear ... become wo srt` | emit subtitle timeline | SRT extraction from audio |
| `vyah stream` | incremental output mode | live transcript chunks |
| `vyah cancel` | stop stream/listen process | deterministic interruption |

## 2. Canonical forms

Hear text:
```pyash
from filename "audio.wav" to name text transcript be hear do
```

Hear SRT:
```pyash
from filename "audio.wav" become wo srt to filename "audio.srt" be hear do
```

Qwen hear backend (ComfyUI):
```pyash
exists su name hear backend default ob text "qwen" be default ya
from filename "audio.wav" become wo srt to filename "audio.srt" be hear do
```

Hear stream:
```pyash
su name mic stream vyah stream be hear do
```

Cancel hear stream:
```pyash
su name mic stream vyah cancel be hear do
```

## 3. Metadata and artifacts

Speech/hear runs should record:
- source/target artifact paths,
- model/backend metadata,
- transcript result sentence,
- evidential tags when content is observational/reported.

Boundary note:
- `hear` owns transcript/timeline extraction,
- `footnote` (teaching-video pipeline) owns subtitle burn-in modes (`plain`, `karaoke`, `wordflow`) from SRT + video.

## 4. Determinism

For same input bytes + same model/profile, normalization should be reproducible within documented tolerance.

## 5. Large-audio backend behavior

For large audio inputs, backends may apply internal chunking without changing the `be hear do` sentence surface.

Qwen hear implementations should:
- prefer seam-safe splitting (silence/VAD when available),
- include small chunk overlap to avoid cutting words at boundaries,
- merge chunk outputs deterministically, offsetting timestamps to source time,
- deduplicate overlap text/timestamps so final transcript/SRT is monotonic and non-overlapping.

An SRT request with no recognized speech succeeds with a zero-cue (empty) SRT and normal artifact metadata. This does not establish silence. For Qwen, an empty SRT requires an explicit empty transcript after blank-audio filtering and no segments. A missing response, missing SRT field, or backend failure is an error, not a zero-cue result.

## 6. Conformance

Implementation conforms when speech/hear surfaces are sentence-shaped, stream-safe, and artifact-linked for replay.

## 7. Full draft reference

`documentation/recipes/spec-archive/09-speech-and-hear.full.md`
