# Klein2 (FLUX.2 Klein) prompt style guide — the Claudia template

## Core idea

Split every prompt into a **fixed character block** and a **variable scene block**. Klein2 does not have prompt upsampling: whatever you write is exactly what the model receives, so the template must be written as narrative prose, not a keyword list.

## Template structure

**Fixed block (unchanged each time):** lock in Claudia's identity traits + style tags.
**Variable block (changed each time):** only replace the scene, action, and lighting.

```
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. [VARIABLE SCENE AND ACTION]. [VARIABLE LIGHTING]. Style: anime. Mood: [VARIABLE MOOD].
```

## Fixed block (verbatim — do not rephrase)

> The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted.

Klein2 takes what you write literally. Rewording "orange streak and star in her black hair" into "orange highlights and star accessory" equals changing the character. Keep the fixed block verbatim, every cut.

## Variable block rules

- Length: 30–50 words. The fixed block is already ~40 words, so the whole prompt lands near the 30–80 word optimum.
- Focus on three things: **action, environment, lighting**.
- Lighting has the greatest impact on image quality: write out light source, direction, and quality ("cool blue moonlight from the upper left") rather than vague "good lighting".
- Front-load important information: the FLUX series prioritizes elements that appear earlier in the prompt, so core subject and action go at the very beginning.
- Style/mood tags stay at the end: `Style: anime. Mood: [mood].` is a documented Klein2 technique for consistent aesthetics. For a music video, `Style: anime` can remain fixed while `Mood` changes with the song's emotional shifts.

## Novelty guard

Repeated lyric lines ("I am, that I am" in the verse cluster and the finale) must NOT reuse the same scene concept across occurrences. Each repetition gets its own scene explaining a different aspect of what the lyric says. Before writing a new prompt, check the aspects already used in the series and pick an unused facet:

- Rep 1 (cut 019): creation — newborn stars orbiting her cupped hands.
- Rep 2 (cut 020): giving — a river of starlight pouring into her open hands.
- Rep 3 (cut 021): self-recognition — her reflection doubled, both drinking the same falling star.
- Rep 4 (cut 060): sustenance — kneeling, cradling the last newborn star.
- Rep 5 (cut 061): sovereignty — the whole starfield gathered into one open palm.

## Bilingual lyric line

Carry the cut's literal lyric line in both languages just before the style/mood tail: `Lyric: I am, that I am. / 我是自有永有的。` The encoder (qwen) is bilingual, and the Chinese line carries nuance the English prose cannot — the Exodus "I AM THAT I AM" register. The finale repetitions use the same pairing.

## Reference image

Mandatory. Klein2 supports up to 4 reference images. Feed Claudia's character reference image as `input_image`; the "from the reference character image" clause in the prompt will take effect. Relying on text alone to maintain identity will drift.

## No negative prompts

FLUX models do not support negative prompts. Describe what you want in positive terms, not what you do not want. Guards, if needed, ride as positive suffixes.

## Image editing

Use action verbs + specify what to change ("Change", "Give him", "Transfer"), and issue multiple instructions in one prompt: "Change the king's chalice from silver to gold. Give him a crown, and grow him a salt-and-pepper beard."

## Multi-image references

When involving multiple reference images, refer to them as "image 1", "image 2" and explicitly state which element to extract from which image.

## Music video scene replacements

Scene A: city rooftop at night.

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
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. Full body view. Three newborn stars orbit her cupped hands in widening golden rings in the dark void under a visible galaxy. The orbiting stars are the light source, warm gold falling from her hands across her face and shoulders. Lyric: I am, that I am. / 我是自有永有的。 Style: anime. Mood: cosmic, serene.
```

Cut 020 (81.00–86.54s):

Aspect: giving — the word poured outward, starlight flowing into her hands.

```
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. Full body view. A river of starlight pours out of the dark void into her open cupped hands beneath the same visible galaxy. The starlight river is the light source, warm gold streaming down into her palms. Lyric: I am, that I am. / 我是自有永有的。 Style: anime. Mood: reverent, warm.
```

Cut 021 (86.54–89.48s):

Aspect: self-recognition — the beholder and the beheld, one light between them.

```
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. Full body wide view. Her reflection stands doubled in the starfield behind her and both drink light from the same falling star. The falling star is the light source, warm gold falling across both figures. Lyric: I am, that I am. / 我是自有永有的。 Style: anime. Mood: eerie, mirrored.
```

Cut 060 (212.46–217.54s):

Aspect: sustenance — the word kept alive, the last star cradled.

```
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. Full body view. She kneels at the center of the dark void cradling the last newborn star against her chest while thin violet nebula wisps curl around her. The cradled star is the light source, warm gold rising from her chest across her face. Lyric: I am, that I am. / 我是自有永有的。 Style: anime. Mood: tender, mythic.
```

Cut 061 (218.62–227.92s):

Aspect: sovereignty — the word holding all things, the starfield in one palm.

```
The 25 year old woman is Claudia from the reference character image, with the same orange streak and star in her black hair, wearing a white cape dress with a nanomesh cape, pleasant expression, lips slightly parted. Full body view. The whole starfield gathers into her open palm like a handful of small suns and glows up into her face. The gathered starfield is the light source, warm gold rising into her upturned face. Lyric: I am, that I am. / 我是自有永有的。 Style: anime. Mood: awed, gentle.
```
