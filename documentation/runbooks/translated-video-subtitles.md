# Translated (Chinese) subtitles for an existing song video

End-to-end recipe used to add Simplified Chinese captions to the **KhGN "I Am The Swarm"**
music video, both the 68.7 s re-cut clip and the full 226.9 s video. Reuse it for any
existing video where you want translated subtitles timed to the sung lyric, rendered as
an HTML overlay with HyperFrames and baked into an MP4.

Reference implementations (read these first; they are the proven output):

- Full video project: `/home/htaf/hf-khgn-full-zh/` — 226.8 s, 53 zh cues, captions at `bottom: 190px`, output `out/khgn-full-zh.mp4`.
- Clip project: `/home/htaf/hf-khgn-zh/` — 68.7 s, 18 zh cues, captions at `bottom: 150px` (above burned-in EN subs), output `out/khgn-zh.mp4`.
- Source YouTube auto-caption track: `/home/htaf/pyac/pyash/.tmp/khgn_subs/KhGN4hhzGhg.en.vtt` (word-level timestamps; `.json3` alongside).
- Standalone yt-dlp binary: `/home/htaf/pyac/pyash/.tmp/ytdlp` (system yt-dlp 2024.4.9 fails with HTTP 400; the fresh standalone works).
- HyperFrames CLI launcher: `/home/htaf/.agents/skills/hyperframes/scripts/plugin-cli.mjs` (v0.10.63).

## When to use this vs the ASR recut

This runbook is for **adding translated caption overlays to an existing rendered video**.
For re-cutting source footage to lyric timing, see `music-video-lyric-recut.md`.

**Do not use whisper for sung music** (user directive; it hallucinates lines and drops whole
phrases into dead gaps — verified again on this video: 285 "words" with 13 s gaps and
invented lyrics). Prefer, in order:

1. **YouTube auto-captions** for the source video — word-timed English track, already human-quality for lyrics. This is what worked for KhGN.
2. Qwen3-ASR through the Pyash GPU Housekeeper (`command/hear_comfyui_runner.mjs`, omit `--language` and leave the host to Housekeeper autodiscovery; see project memory / `documentation/agent/troubleshooting.md`). GPU work always goes through the Housekeeper — never bypass it.

YouTube's machine-translated zh-Hans caption track is **not** usable from this machine:
it consistently returns HTTP 429 (both vtt and json3). Download the English track and
translate locally.

## Step 1 — Get the timed lyric

If the `.en.vtt` is not already downloaded:

```bash
cd /home/htaf/pyac/pyash
.tmp/ytdlp --js-runtimes node \
  --skip-download --write-auto-subs --sub-langs en \
  --sub-format vtt -o ".tmp/<id>_subs/%(id)s.%(ext)s" \
  "https://www.youtube.com/watch?v=<YOUTUBE_ID>"
```

`--js-runtimes node` is required for the standalone binary to see auto-captions. The result
is `.<id>.en.vtt`.

VTT structure (YouTube rolling captions): blank-line-separated cue blocks; each has a
`HH:MM:SS.mmm --> HH:MM:SS.mmm align:start position:0%` header followed by display text.
New words carry inline markers `<HH:MM:SS.mmm><c> word</c>`; the **first word of each block
is unmarked** (it inherits the block start time). Blocks repeat the accumulated line as it
rolls, and contain noise tokens `[music]`, `[singing]`, `[music and singing]`, `>>`,
`&gt;&gt;`.

To extract a draft word/line stream:

```python
import re
txt = open("KhGN4hhzGhg.en.vtt").read()
def t2(s):
    h, m, rest = s.split(":"); return int(h)*3600 + int(m)*60 + float(rest)

# word-level markers (block-initial words are missing; use block start for those)
markers = re.findall(r'<(\d\d:\d\d:\d\d\.\d+)><c>\s*([^<]*?)</c>', txt)
words = [(t2(t), w.strip()) for t, w in markers
         if w.strip() and not w.strip().startswith('[') and w.strip() not in ('>>',)]

# display lines: strip tags per block, drop rolling repetitions and noise
prev = ""
for block in txt.split("\n\n"):
    m = re.match(r'(\d\d:\d\d:\d\d\.\d+) --> ', block.strip())
    if not m: continue
    body = block.split("\n", 1)[1] if "\n" in block else ""
    body = re.sub(r'<[^>]+>', '', body)
    body = re.sub(r'\s+', ' ', body).replace('&gt;', '>').strip()
    if not body or body == prev: continue
    if body.startswith(prev): body = body[len(prev):].strip()  # new suffix only
    if body and not body.startswith('[') and body != '>>':
        print(f"{t2(m.group(1)):8.2f} | {body}")
    prev = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '',
        block.split("\n",1)[1] if "\n" in block else "")).strip()
```

Expect to clean some duplicate/partial lines by hand — the rolling format is lossy. The
cleaned KhGN lyric text is saved at `/home/htaf/pyac/pyash/.tmp/khgn_en.txt`, and the final
timed cue tables are the `(start, end, chinese)` tuples in the two `captions.html` files
(53 cues full, 18 cues clip). Build your cue table as short phrases: one phrase per cue,
start at/after its first word marker, end at its last word (leave a ~0.12 s tail for the
fade). Long instrumental gaps get no cue (or one held line); approximate timings there are
fine — verify by snapshot (step 5).

## Step 2 — Scan the source for burned-in subtitles and pick placement

**Burned-in English subs can be intermittent.** Sampling 3–4 frames misses them (this
happened on the full KhGN video: early checks at 30/90/150/210 s looked clean, but most
segments do carry the EN line). Always scan a 1 fps bottom strip first:

```bash
ffmpeg -v error -i assets/<src>.mp4 \
  -vf "fps=1,crop=1920:260:0:820,scale=384:52,tile=10x7" \
  -frames:v 1 /tmp/bottom-scan.jpg
```

Then `read_image` the sheet. Measure where the EN box sits and place the zh line **above**
it with a visible gap (~20–30 px). Proven values for 1920×1080:

- Source has burned-in EN subs (EN box roughly y 950–1040): `.cap { bottom: 190px; }` (full video). The clip needed `150px` because its EN line sits slightly higher — measure, don't copy blindly.
- Clean source, no burned-in subs: `bottom: 80–100px` (skill default is 80–120 px from bottom).

Never place captions over the speaker's face; bottom-center above existing subs keeps both
lines as one readable block.

## Step 3 — HyperFrames project

Scaffold (or copy `hyperframes.json` + `package.json` from `/home/htaf/hf-khgn-zh/`):

```
<proj>/
  assets/<video>.mp4          # copy the source; NEVER modify source files
  compositions/captions.html  # the overlay scene (template below)
  index.html                  # root composition + video + captions host
  out/                        # renders
```

`index.html` — root timeline, one video clip on track 0, captions composition host on
track 1. `data-duration` must match the video duration (`ffprobe`):

```html
<div id="root" data-composition-id="main" data-start="0" data-duration="226.84"
     data-width="1920" data-height="1080">
  <video id="khgn" class="clip" src="assets/khgn-full.mp4" playsinline data-has-audio="true"
         data-start="0" data-duration="226.84" data-track-index="0"
         style="position:absolute;left:0;top:0;width:1920px;height:1080px;object-fit:contain;z-index:1;"></video>
  <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html"
       data-start="0" data-duration="226.84" data-track-index="1" data-track-kind="captions"
       data-width="1920" data-height="1080" style="z-index:2;"></div>
</div>
<script>window.__timelines["main"] = gsap.timeline({ paused: true });</script>
```

`compositions/captions.html` — one `.clip` per cue, GSAP fade in/out on the inner box.
**Animate the inner `.capbox` (opacity/y), never `display`/`visibility`/`autoAlpha` on a
`.clip`** — the framework owns clip visibility via `data-start`/`data-duration` windows.

```html
<template>
  <style>
    #root { position: absolute; inset: 0; }
    .cap { position: absolute; left: 0; right: 0; bottom: 190px; text-align: center; }
    .capbox {
      display: inline-block; padding: 6px 22px; border-radius: 10px;
      background: rgba(0, 0, 0, 0.34); color: #fff;
      font-family: "Noto Sans CJK SC", "Noto Sans SC", sans-serif;
      font-size: 46px; font-weight: 500; line-height: 1.35;
      text-shadow: 0 2px 6px rgba(0,0,0,0.85);
    }
  </style>
  <div id="root" data-composition-id="captions" data-width="1920" data-height="1080">
    <div class="clip cap" id="c1" data-start="3.60" data-duration="2.64" data-track-index="1">
      <div class="capbox" id="cb1">当我们进入奇点，</div>
    </div>
    <!-- ... one clip per cue ... -->
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    // for each cue (n, start st, end en):
    // tl.fromTo("#cbN", {opacity:0, y:10}, {opacity:1, y:0, duration:0.18, ease:"power2.out"}, st);
    // tl.to("#cbN", {opacity:0, duration:0.12, ease:"power1.in"}, en - 0.12);
    window.__timelines["captions"] = tl;
  </script>
</template>
```

Generate the clips/tweens from the cue table with a small Python script (the KhGN projects
were built this way; the generator is inline in session history — the output HTML files are
the template). Cue windows must not overlap; sort by start and clamp.

### CJK font rule (important — blank-caption bug)

Do **not** use an `@font-face` pointing at an OTF extracted from a system `.ttc` with
fontTools. The extracted file (`assets/fonts/NotoSansCJKsc-Regular.otf` in hf-khgn-zh) is
broken: the `@font-face` hijacks the family name and headless Chromium paints **nothing** —
no glyphs, no scrim — while ASCII text in the same scene renders fine. Drop `@font-face`
entirely and use the system family (Noto Sans CJK is installed via
`/usr/share/fonts/opentype/noto/NotoSansCJK-*.ttc`; verify with `fc-list | grep -i cjk`):

```css
font-family: "Noto Sans CJK SC", "Noto Sans SC", sans-serif;
```

## Step 4 — Lint

```bash
cd <proj>
HYPERFAMES_CACHE_DIR=/home/htaf/.cache/hyperframes \
HOME=/home/htaf/pyac/pyash/.tmp/fakehome \
node /home/htaf/.agents/skills/hyperframes/scripts/plugin-cli.mjs check --json
```

Require `"ok": true`, runtime `errorCount: 0`. The accepted dense single-caption-track
notice is fine.

## Step 5 — Snapshot-verify before rendering

```bash
.../plugin-cli.mjs snapshot --at 115 --json
```

- **Only one `--at` per invocation** — later `--at` flags are silently dropped. Run several timestamps as separate commands.
- Frames land in `.hyperframes/artifacts/snapshots/<id>/frames/`; the JSON prints the paths. `read_image` each one.
- The snapshot captures the root composition with the underlying video, so you see zh + burned-in EN together. Confirm: CJK glyphs paint, zh line is fully above the EN box with no overlap, no face covered, fades don't leave stale boxes.
- If a cue is missing at a time you expected it, check the `[start, start+duration)` window and the tween position; do not "fix" it by tweening clip visibility.

## Step 6 — Render and verify the encoded file

```bash
.../plugin-cli.mjs render --output out/khgn-full-zh.mp4 --json
```

- The flag is `--output` (or `-o`); **`--out` is an unknown flag**.
- Long GOP source warning is harmless. Full 227 s render took ~10 min; run as a background job and collect it.
- Verify the actual MP4, not just snapshots (encode can differ):

```bash
ffprobe -v error -show_entries format=duration,size \
  -show_entries stream=codec_name,width,height,r_frame_rate -of default=nw=1 out/x.mp4
ffmpeg -v error -ss 115.5 -i out/x.mp4 -frames:v 1 /tmp/verify.png
```

`read_image` the extracted frame at a sung-lyric moment and at an instrumental gap.
Present the final file with the `present` tool.

## Gotchas summary

- Whisper on sung music: hallucinated lyrics, dead gaps — use YouTube captions (or Housekeeper Qwen3-ASR).
- YouTube zh-Hans auto-captions: HTTP 429 from this IP; translate the en track locally.
- Burned-in EN subs are intermittent — scan a 1 fps bottom strip before choosing `bottom`.
- `bottom: 190px` clears the KhGN full-video EN line (~y 950–1040); `150px` for the higher clip line; 80–100 px only for clean source. Measure the actual source.
- No extracted-OTF `@font-face`; system `"Noto Sans CJK SC"` only, or captions render blank.
- Animate inner boxes; never tween `display`/`visibility`/`autoAlpha` on `.clip`.
- `render --output`, not `--out`; one `snapshot --at` per call.
- Never modify source media in `~/Downloads` or project `assets/`; copy into a new project.
- HyperFrames skill reference: `/home/htaf/.agents/skills/hyperframes/references/captions.md` (placement, grouping, fit rules).
