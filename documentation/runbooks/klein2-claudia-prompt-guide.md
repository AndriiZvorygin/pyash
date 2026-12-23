# Klein2 (FLUX.2 Klein) prompt style guide — the Claudia template

## Core idea

Split the image prompt into a **fixed character prefix** and a **variable initial-scene block**. A separate **motion cue** may be generated for video, but it is not sent to Klein2. Klein2 does not have prompt upsampling: whatever you write is exactly what the model receives, so keep the image prompt concise narrative prose.

## Template structure

**Fixed prefix (unchanged each time):** Claudia's identity traits (32 words).
**RATIONALE (optional, metadata):** one viewer-facing sentence, maximum 25 words, explaining how the selected scene helps communicate the lyric.
**INITIAL SCENE (changed each time):** one frozen frame with scene, action, framing, lighting and style/mood.
**MOTION (optional, separate):** a short video cue describing what changes after the initial frame; never append it to the Klein2 image prompt.

```
RATIONALE: [one sentence, maximum 25 words; output before INITIAL SCENE; not part of either prompt].
[32-word fixed prefix] [INITIAL SCENE: one still-frame prompt; target 42–45 words, hard maximum 48 including Style/Mood].
MOTION: [separate video cue, maximum 20 words; not sent to Klein2].
```

## Fixed prefix (verbatim — do not rephrase; 32 whitespace-separated words)

> Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape.

Klein2 takes what you write literally. Keep the prefix verbatim, every cut; the reference image supplies the remaining likeness. Do not add expression or action to this fixed block.

## Variable block rules

- Count words as whitespace-separated units (hyphenated terms count as one). Keep the complete Klein2 prompt at or below 80 words. The fixed prefix is 32 words, leaving 48 for INITIAL SCENE; target 42–45, including its Style/Mood ending. This makes the final prompt 74–77 words. MOTION has a separate 20-word limit and is excluded from the image prompt.
- Resolve who performs the lyric's central action from the whole verse/song discourse, not grammar in isolation. Pronouns identify candidate agents (first-person speaker, second-person addressee, third-person named/implied entity); adjacent lines and verse context decide whether a subject shift introduces a new participant or metaphorically renames the same agent. Preserve who acts on whom; do not transfer the verb to the reference character, prop, setting, or effect.
- Before writing INITIAL SCENE, provide a one-sentence RATIONALE first (maximum 25 words) naming the resolved agent and briefly explaining how verse context supports that choice and how the scene helps viewers understand the lyric. Keep it audience-facing, not hidden reasoning, and do not send it to either generator.
- Focus on three things: **action, environment, lighting**.
- Depict one frozen frame with a simple, readable pose for the lyric's agent. Put any later change in the separate MOTION cue.
- Lighting has the greatest impact on image quality: write out light source, direction, and quality ("cool blue moonlight from the upper left") rather than vague "good lighting".
- Front-load important information: the FLUX series prioritizes elements that appear earlier in the prompt, so core subject and action go at the very beginning.
- Style/mood tags stay at the end of INITIAL SCENE: `Style: anime. Mood: [mood].` They count toward its 48-word maximum. For a music video, `Style: anime` can remain fixed while `Mood` changes with the song's emotional shifts.

## Novelty guard

Repeated lyric lines ("I am, that I am" in the verse cluster and the finale) must NOT reuse the same scene concept across occurrences. Each repetition gets its own scene explaining a different aspect of what the lyric says. Before writing a new prompt, check the aspects already used in the series and pick an unused facet:

- Rep 1 (cut 019): creation — newborn stars orbiting her cupped hands.
- Rep 2 (cut 020): giving — a river of starlight pouring into her open hands.
- Rep 3 (cut 021): self-recognition — her reflection doubled, both drinking the same falling star.
- Rep 4 (cut 060): sustenance — kneeling, cradling the last newborn star.
- Rep 5 (cut 061): sovereignty — the whole starfield gathered into one open palm.

For each repeated-line cut, populate `same_line_history` with the cut's assigned target aspect and every earlier occurrence of that lyric plus its saved scene prompt or documented visual concept, in chronological order—even when it is older than the two adjacent prompts. Treat the listed facets above as positive target directions for their cuts, not merely as history. Use cumulative history to prevent reusing a previous concept, setting, symbol, composition, or main action; changing only background or lighting is not enough. If an earlier cut has no reliable visual record, mark it unknown rather than inventing a scene; the `previous_prompt_1/2` fields remain for immediate neighboring-scene context.

## Bilingual lyric input

The cut's lyric line (English + Chinese) is fed to the image prompt generator as context, NOT into either final visual prompt. Literal lyrics inside prompts confuse the diffusion model. The generator (itinerary_promptify, strata mind) receives the cut text plus previous prompts and returns RATIONALE, INITIAL SCENE, and MOTION in that order; only the fixed prefix plus INITIAL SCENE goes to Klein2.

## Reference image

Mandatory. Klein2 supports up to 4 reference images. Feed Claudia's character reference image as `input_image`; the "from the reference character image" clause in the prompt will take effect. Relying on text alone to maintain identity will drift.

## No negative prompts

FLUX models do not support negative prompts. Describe what you want in positive terms, not what you do not want. Guards, if needed, ride as positive suffixes.

## Image editing

Use action verbs + specify what to change ("Change", "Give him", "Transfer"), and issue multiple instructions in one prompt: "Change the king's chalice from silver to gold. Give him a crown, and grow him a salt-and-pepper beard."

## Multi-image references

When involving multiple reference images, refer to them as "image 1", "image 2" and explicitly state which element to extract from which image.

## Music video scene replacements

Scene A: city rooftop at night. These examples are legacy concept sketches; re-prompt them to the current scene-word budget before rendering.

```
[Fixed block]. Full body view, standing on a rain-wet rooftop at night, city lights reflecting in puddles below her, wind lifting the nanomesh cape slightly. Cool blue moonlight from the upper left, neon glow from distant signage. Style: anime. Mood: solitary, urban, melancholic.
```

Scene B: forest clearing at dawn.

```
[Fixed block]. Full body view, standing in a forest clearing at dawn, morning mist between tree trunks, soft golden light filtering through leaves from behind her. Warm backlight, dappled shadows on the ground. Style: anime. Mood: hopeful, quiet.
```

Scene C: empty concert stage.

```
[Fixed block]. Full body view, standing center stage in an empty concert hall, a single spotlight from above creating a pool of light around her, darkness surrounding the stage edges. Hard top light, deep shadows. Style: anime. Mood: dramatic, anticipatory.
```

### Worked examples for the repetition cuts (I am that I am)

Cut 019 (77.92–81.00s):

Aspect: creation — the begetting word, stars born from her hands.

```
Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape. Full body view. Three newborn stars orbit her cupped hands in widening golden rings in the dark void under a visible galaxy. The orbiting stars are the light source, warm gold falling from her hands across her face and shoulders. Style: anime. Mood: cosmic, serene.
```

Cut 020 (81.00–86.54s):

Aspect: giving — the word poured outward, starlight flowing into her hands.

```
Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape. Full body view. A river of starlight pours out of the dark void into her open cupped hands beneath the same visible galaxy. The starlight river is the light source, warm gold streaming down into her palms. Style: anime. Mood: reverent, warm.
```

Cut 021 (86.54–89.48s):

Aspect: self-recognition — the beholder and the beheld, one light between them.

```
Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape. Full body wide view. Her reflection stands doubled in the starfield behind her and both drink light from the same falling star. The falling star is the light source, warm gold falling across both figures. Style: anime. Mood: eerie, mirrored.
```

Cut 060 (212.46–217.54s):

Aspect: sustenance — the word kept alive, the last star cradled.

```
Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape. Full body view. She kneels at the center of the dark void cradling the last newborn star against her chest while thin violet nebula wisps curl around her. The cradled star is the light source, warm gold rising from her chest across her face. Style: anime. Mood: tender, mythic.
```

Cut 061 (218.62–227.92s):

Aspect: sovereignty — the word holding all things, the starfield in one palm.

```
Claudia, 25, matches her reference: a black jaw-length bob, heavy bangs, one clay-orange streak and a small flat eight-point clay-orange star hair clip; she wears a white cape dress with nanomesh cape. Full body view. The whole starfield gathers into her open palm like a handful of small suns and glows up into her face. The gathered starfield is the light source, warm gold rising into her upturned face. Style: anime. Mood: awed, gentle.
```
