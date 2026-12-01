# Compositional Case Coverage Workbook

Status: coverage audit with generated quantity, limit, sequence, and distinct
context-specific source assignments. Candidate rows elsewhere in this workbook
remain proposals; this workbook does not by itself authorize parser behavior.

## Scope and current counts

The source inventory contained 60 `*_case_` grammar entries in
[`pyashWords.json`](../../program/library/pyashWords.json). Eleven generated
case entries now fill the `quantity`, `limit`, and `sequence` axes and give the
person, social, and discourse source cells distinct identities, bringing the
inventory to 71.
The audit also records
`possessive_marker_` (`ye`, HNUC `0x2C7E`) separately because the current
translation grammar uses it alongside genitive `ti`; it is a possessive
marker, separate from the 71 case suffixes. Root-class words such as
`nominative_case` and `genitive_case` are names for case concepts, not these
grammar suffix entries, so they are not counted.

The canonical case matrix is
[`compositionalCases.mjs`](../../program/library/compositionalCases.mjs): 12
context rows by 3 columns (`source`, `way`, `destination`). All 36 cells are
assigned and refer to 36 distinct case suffixes. The 35 original inventory
entries not used by the matrix remain outside it; no context or axis identity
is unassigned.

The exact inventory source provides identity but not a usable definition for
every entry. The Leipzig Glossing Rules give a conventional set of grammar
labels, while labels outside that set need their original Pyash/Lwonprom gloss
or another source before the workbook treats a proposed relation as settled.
See the [Leipzig Glossing Rules](https://www.eva.mpg.de/lingua/resources/glossing-rules.php),
[SIL's instrumental-case definition](https://glossary.sil.org/term/instrumental-case),
and [SIL's abessive-case definition](https://glossary.sil.org/term/abessive-case)
for examples of why a case label should be grounded in its meaning rather than
its English surface alone.

## Full context × axis proposal

This is the full matrix view. It accounts for the 60 original case suffixes and
all eleven generated case entries. Existing assignments
are marked **current**, generated entries are marked **assigned**, possible
placements are marked **candidate**, and suffixes that are structural,
constructional, or still undefined are listed in the final column rather than
forced into an axis. Other proposed placements remain review material, not
canonical parser mappings.

| Context row | Source axis | Way axis | Destination axis | Case suffixes outside these relation axes |
| --- | --- | --- | --- | --- |
| `space` (current + candidates) | `from` — `source_case_` (`so`, current) | `at` — `way_case_` (`ga`, current); static/path candidates: `location_case_` (`te`), `locative_case_` (`lwoh`), `vialis_case_` (`we`), `prosecutive_case_` (`ryoh`), `prolative_case_` (`pxoh`) | `to` — `destination_case_` (`ma`, current); motion/direction candidates: `allative_case_` (`lweh`), `locative_directional_case_` (`ta7`) | `perlative_case_` (`lwah`) remains available for path relations such as along/through |
| `interior` (current) | `outof` — `elative_case_` (`twah`, current) | `in` — `inessive_case_` (`nweh`, static location inside) | `into` — `illative_case_` (`twih`, current) | — |
| `surface` (current + candidate) | `offof` — `delative_case_` (`lwih`, current) | `on` — `superessive_case_` (`psuh`, static location on); candidate: `adessive_case_` (`dvah`) | `onto` — `sublative_case_` (`sweh`, current) | — |
| `under` (current) | `fromunder` — `ablative_case_` (`pwih`) | `under` — `subessive_case_` (`bveh`, static location below) | `beneath` — `lative_case_` (`gvah`, destination toward the under-context location) | — |
| `time` (current + candidate) | `since` — `antessive_case_` (`tsi7h`, current); onset candidate: `initiative_case_` (`nyeh`, gloss needs checking) | `during` — `temporal_case_` (`myah`, current) | `until` — `terminative_case_` (`tweh`, current) | — |
| `state` (current) | `fromstate` — `exessive_case_` (`txih`) | `as` — `essive_case_` (`swih`) | `become` — `to_case_` (`kxeh`) | — |
| `person` (current) | `fromperson` — `person_source_case_` (`froh` / `0x6667`, generated from Qwen phonetic evidence) | `with` — `comitative_case_` (`mwah`) | `for` — `dative_case_` (`yi`) | — |
| `social` (current) | `fromgroup` — `social_source_case_` (`floh` / `0x6367`, generated from Qwen phonetic evidence) | `among` — `associative_case_` (`sa7`) | `intogroup` — `benefactive_case_` (`pwah`) | — |
| `discourse` (current) | `fromtext` — `discourse_source_case_` (`fyeh` / `0x5867`, generated from Qwen phonetic evidence) | `accordingto` — `evidential_case_` (`nwah`) | `totext` — `quotative_case_` (`twoh`) | — |
| `quantity` (`quantity_context_`, `pweh` / `0x5927`) | `times` — `multiplicative_case_` (`fromindex`, current) | `by` — `quantity_way_case_` (`dwoh` / `0x619F`, generated from `step`) — assigned step/stride | `per` — `quantity_destination_case_` (`bweh` / `0x598F`, generated from `unit`) — assigned per-unit target | — |
| `limit` (`limit_context_`, `dzeh` / `0x5A9F`) | `atleast` — `limit_source_case_` (`kwuh` / `0x5117`, generated from `minimum`) — assigned lower bound | `exactly` — `limit_way_case_` (`pwuh` / `0x5127`, generated from `exact`) — assigned exact limit | `atmost` — `limit_destination_case_` (`fyuh` / `0x5067`, generated from `maximum`) — assigned upper bound | — |
| `sequence` (`sequence_context_`, `kfuh` / `0x5417`) | `fromindex` — `sequence_source_case_` (`jlah` / `0x4BAF`, generated from `start`) — assigned start index | `atindex` — `sequence_way_case_` (`pwoh` / `0x6127`, generated from `position`) — assigned indexed position | `toindex` — `sequence_destination_case_` (`fwuh` / `0x5167`, generated from `end`) — assigned end/bound | — |
| `possession` (proposed) | `genitive_case_` (`ti`, candidate possessor/source) | `possessive_marker_` (`ye`, related marker, not one of the 71 suffixes) | `possessed_case_` (`dzih`, candidate possessed referent; gloss needs checking) | — |
| `discourse-topic` (proposed) | — | `topic_case_` (`ta`, candidate topic relation) | — | — |
| `address` (proposed) | — | — | `vocative_case_` (`wu`, candidate addressee) | — |
| `instrument` (proposed) | — | `instrumental_case_` (`yu`, candidate means/tool) | — | — |
| `cause` (proposed) | `causal_case_` (`ksih`, candidate cause/source) | — | — | — |
| `manner` (proposed) | — | `modal_case_` (`dxoh`), `adverbial_case_` (`vyah`, token collision with sentence modifier) | — | — |
| `absence/avoidance` (proposed) | — | `abessive_case_` (`bvah`, absence/without), `evitative_case_` (`vwih`, meaning needs local confirmation) | — | — |
| `clause roles`, construction labels, and unresolved cases | — | — | — | `nominative_case_` (`na`), `accusative_case_` (`ka`), `patient_case_` (`xwih`), `oblique_case_` (`rweh`), `agentive_case_` (`je`), `ergative_case_` (`gveh`), `absolutive_case_` (`bu`): structural roles/alignment; `adpositional_case_` (`da`) and `postpositional_case_` (`tsi2h`): marker construction labels; `pegative_case_` (`gvih`), `centric_case_` (`greh`), `exocentric_case_` (`zreh`), `superlative_case_` (`si7`): definition unresolved |

The original inventory and the eleven generated case entries are all
represented above. The 35 original suffixes not currently assigned to a matrix cell remain
accounted for; structural roles and marker-construction labels stay outside the
source/way/destination relation grid until a semantic contract justifies
placing them there.

### Generated grammar-word records

These eleven entries use the existing `vocab_grammar_suggest` allocator via
`buildGrammarWordProposal`. Source concepts name the phonetic evidence used by
the generator; generated Pyash forms and HNUCs were checked against the current
vocabulary and the earlier proposals in the same batch.

| Grammar lexeme | Source concept | Generated Pyash / HNUC | Assigned role |
| --- | --- | --- | --- |
| `quantity_context_` | `quantity` | `pweh` / `0x5927` | Context identity |
| `quantity_way_case_` | `step` | `dwoh` / `0x619F` | Quantity step/stride (`by`) |
| `quantity_destination_case_` | `unit` | `bweh` / `0x598F` | Per-unit target (`per`) |
| `limit_context_` | `limit` | `dzeh` / `0x5A9F` | Context identity |
| `limit_source_case_` | `minimum` | `kwuh` / `0x5117` | Lower bound (`atleast`) |
| `limit_way_case_` | `exact` | `pwuh` / `0x5127` | Exact bound (`exactly`) |
| `limit_destination_case_` | `maximum` | `fyuh` / `0x5067` | Upper bound (`atmost`) |
| `sequence_context_` | `sequence` | `kfuh` / `0x5417` | Context identity |
| `sequence_source_case_` | `start` | `jlah` / `0x4BAF` | Start index (`fromindex`) |
| `sequence_way_case_` | `position` | `pwoh` / `0x6127` | Indexed position (`atindex`) |
| `sequence_destination_case_` | `end` | `fwuh` / `0x5167` | End/bound (`toindex`) |

## Suffixes already present in the matrix

| Case lexeme | Pyash / HNUC | Current cell(s) |
| --- | --- | --- |
| `destination_case_` | `ma` / `0x243E` | `space.destination` (`to`) |
| `dative_case_` | `yi` / `0x207E` | `person.destination` (`for`) |
| `comitative_case_` | `mwah` / `0x490F` | `person.way` (`with`) |
| `benefactive_case_` | `pwah` / `0x4927` | `social.destination` (`intogroup`) |
| `essive_case_` | `swih` / `0x414F` | `state.way` (`as`) |
| `way_case_` | `ga` / `0x265E` | `space.way` (`at`) |
| `source_case_` | `so` / `0x313E` | `space.source` (`from`) |
| `person_source_case_` | `froh` / `0x6667` | `person.source` (`fromperson`), generated from Qwen3.5:9b translation phonetics |
| `social_source_case_` | `floh` / `0x6367` | `social.source` (`fromgroup`), generated from Qwen3.5:9b translation phonetics |
| `discourse_source_case_` | `fyeh` / `0x5867` | `discourse.source` (`fromtext`), generated from Qwen3.5:9b translation phonetics |
| `ablative_case_` | `pwih` / `0x4127` | `under.source` (`fromunder`) |
| `elative_case_` | `twah` / `0x4957` | `interior.source` (`outof`) |
| `illative_case_` | `twih` / `0x4157` | `interior.destination` (`into`) |
| `temporal_case_` | `myah` / `0x480F` | `time.way` (`during`) |
| `inessive_case_` | `nweh` / `0x5937` | `interior.way` (`in`) |
| `superessive_case_` | `psuh` / `0x5227` | `surface.way` (`on`) |
| `delative_case_` | `lwih` / `0x415F` | `surface.source` (`offof`) |
| `terminative_case_` | `tweh` / `0x5957` | `time.destination` (`until`) |
| `quotative_case_` | `twoh` / `0x6157` | `discourse.destination` (`totext`) |
| `evidential_case_` | `nwah` / `0x4937` | `discourse.way` (`accordingto`) |
| `multiplicative_case_` | `fromindex` / `0x6357` | `quantity.source` (`times`) |
| `quantity_way_case_` | `dwoh` / `0x619F` | `quantity.way` (`by`, step/stride) |
| `quantity_destination_case_` | `bweh` / `0x598F` | `quantity.destination` (`per`, per-unit target) |
| `sublative_case_` | `sweh` / `0x594F` | `surface.destination` (`onto`) |
| `exessive_case_` | `txih` / `0x4757` | `state.source` (`fromstate`) |
| `to_case_` | `kxeh` / `0x5F17` | `state.destination` (`become`) |
| `subessive_case_` | `bveh` / `0x5C8F` | `under.way` (`under`) |
| `lative_case_` | `gvah` / `0x4C97` | `under.destination` (`beneath`) |
| `antessive_case_` | `tsi7h` / `0x8257` | `time.source` (`since`) |
| `associative_case_` | `sa7` / `0x453E` | `social.way` (`among`) |
| `limit_source_case_` | `kwuh` / `0x5117` | `limit.source` (`atleast`) |
| `limit_way_case_` | `pwuh` / `0x5127` | `limit.way` (`exactly`) |
| `limit_destination_case_` | `fyuh` / `0x5067` | `limit.destination` (`atmost`) |
| `sequence_source_case_` | `jlah` / `0x4BAF` | `sequence.source` (`fromindex`) |
| `sequence_way_case_` | `pwoh` / `0x6127` | `sequence.way` (`atindex`) |
| `sequence_destination_case_` | `fwuh` / `0x5167` | `sequence.destination` (`toindex`) |

Every assigned cell now has a distinct case lexeme and HNUC. `perlative_case_`
is retained outside the matrix for movement through or along a referent;
static `in`, `on`, and `under` use `inessive_case_`, `superessive_case_`, and
`subessive_case_` respectively. English `along` maps to perlative as a path
relation and is not a synonym for static `on`.

## All remaining suffix entries and audit dispositions

Each of the 35 unassigned entries from the original inventory below is absent
from the current matrix. The family is a
working classification, not a final semantic definition. “Candidate” means
review whether a new context row can express the relation with the existing
three columns; it does not mean the current token is already valid Pyash
syntax.

| Working family | Case lexemes (Pyash / HNUC) | Disposition |
| --- | --- | --- |
| Clause and discourse roles | `nominative_case_` (`na` / `0x24DE`); `accusative_case_` (`ka` / `0x245E`); `topic_case_` (`ta` / `0x255E`); `vocative_case_` (`wu` / `0x28BE`); `patient_case_` (`xwih` / `0x41D7`); `oblique_case_` (`rweh` / `0x5977`); `agentive_case_` (`je` / `0x2EBE`); `ergative_case_` (`gveh` / `0x5C97`); `absolutive_case_` (`bu` / `0x2A3E`) | Account for these as clause-argument, topic, or address functions. `su` and `ob` already represent subject and object in readable Pyash; do not invent source/way/destination meanings for them. Decide separately whether topic and vocative deserve a discourse/person context row. |
| Possession and attribution | `genitive_case_` (`ti` / `0x215E`); `possessed_case_` (`dzih` / `0x429F`) | Genitive `ti` already appears as the `of`/genitive link in the translation grammar. Keep it distinct from `possessive_marker_` (`ye`). Check the source meaning of `possessed_case_` before assigning it to a proposed possession row. |
| Location, direction, and path | `location_case_` (`te` / `0x2D5E`); `allative_case_` (`lweh` / `0x595F`); `vialis_case_` (`we` / `0x2CBE`); `prosecutive_case_` (`ryoh` / `0x6077`); `perlative_case_` (`lwah` / `0x495F`); `prolative_case_` (`pxoh` / `0x6727`); `locative_case_` (`lwoh` / `0x615F`); `adessive_case_` (`dvah` / `0x4C9F`); `locative_directional_case_` (`ta7` / `0x455E`) | Compare with existing space/interior/surface/under rows. Candidate refinements are static location vs. motion-to, motion-through, and vertical/surface location. Group only where definitions agree; do not collapse them by English preposition alone. |
| Absence and avoidance | `abessive_case_` (`bvah` / `0x4C8F`); `evitative_case_` (`vwih` / `0x41B7`) | `abessive` has a standard “without/absence” definition. Verify the local meaning of `evitative`; consider an absence/avoidance context only if their relations are compatible. |
| Instrument, cause, quantity, and manner | `instrumental_case_` (`yu` / `0x287E`); `causal_case_` (`ksih` / `0x4217`); `distributive_case_` (`de` / `0x2E7E`); `initiative_case_` (`nyeh` / `0x5837`); `partitive_case_` (`pxeh` / `0x5F27`); `modal_case_` (`dxoh` / `0x679F`); `adverbial_case_` (`vyah` / `0x48B7`) | Evaluate instrument/means, cause, distribution/portion, event initiation, and manner as distinct relation families. The instrumental is a candidate `way` cell; the other axes need explicit meanings before a row is proposed. |
| Marker construction, not relation | `adpositional_case_` (`da` / `0x267E`); `postpositional_case_` (`tsi2h` / `0xC257`) | These labels describe adposition/marker construction type rather than a clear source/way/destination relation. Keep them in the inventory, but do not create a context row without source evidence that gives them relational meanings. |
| Definition unresolved in this checkout | `pegative_case_` (`gvih` / `0x4497`); `centric_case_` (`greh` / `0x5E97`); `exocentric_case_` (`zreh` / `0x5EA7`); `superlative_case_` (`si7` / `0x413E`) | Keep accounted as unresolved. Recover a primary project gloss or authoritative source definition before assigning a context or grouping with another case. |

## Candidate context rows for review

The new row names below are working labels for candidate semantics. The
source/way/destination cells must each receive a definition and evidence before
they can become canonical. A row may have an explicitly unassigned cell during
review; do not fill it with a fabricated synonym just to make the row
rectangular.

| Candidate row | Case families to evaluate | Preliminary axis idea | Open evidence question |
| --- | --- | --- | --- |
| `possession` | genitive, possessed, plus the separate possessive marker | source = possessor; way = possession/attribution relation; destination = possessed referent | What does `possessed_case_` mean in its original grammar, and which direction does its phrase mark? |
| `instrument` | instrumental | way = means/tool used for the event | Are there supported source and destination relations, or should those cells remain unassigned? |
| `cause` | causal; possibly initiative after its gloss is recovered | source = cause/reason | Is `initiative_case_` temporal onset, purpose, or a separate relation? |
| `manner` | modal, adverbial | way = manner or capacity/state of the event | Are modal/adverbial distinct relations, or is one a derivational/syntactic label rather than case meaning? |
| `quantity` (assigned row) | multiplicative plus generated step/stride and per-unit cases; distributive and partitive remain candidates | `times` is source, `by` is step/stride, and `per` is per-unit destination | Should `distributive_case_` or `partitive_case_` describe another quantity relation, or remain outside this grid? Keep quantity `by` distinct from passive-agent `by`. |
| `spatial-location` / `path` (candidate split) | location, inessive, adessive, superessive, allative, lative, vialis, prosecutive, prolative, locative-directional | distinguish static location, destination, and traversal instead of relying on surface prepositions | Which of these refine existing space/interior/surface/under rows, and which need independent contexts? |
| `absence` / `avoidance` | abessive and evitative, if source definitions support grouping | way = without/avoiding relation | Are these equivalent enough to share a row, and what would the other two axes mean? |

Do not propose a new row for `nominative`, `accusative`, `ergative`, or
`absolutive` solely to make every catalog entry fit the matrix. Their current category is
clause-role/alignment marking, while the matrix describes contextual
source/way/destination relations. The audit records them all and may recommend
a distinct role representation if the existing `su`/`ob` grammar does not
express a required distinction.

## Existing translation collisions to review

[`english_grammar.pya`](../../program/library/translation/english_grammar.pya)
already gives useful sense-level evidence:

- Passive-agent `by` maps to `agentive_case_` (`je`), while `quantity.way`
  uses `quantity_way_case_` (`dwoh`) for step/stride. Keep those English senses
  distinct.
- `for` maps to `benefactive_case_` (`pwah`) in the translation table, while
  the matrix uses `dative_case_` (`yi`) for `person.destination` and
  `benefactive_case_` for `social.destination`. Review recipient vs. beneficiary
  before changing either mapping.
- The translation specification distinguishes genitive `ti` from possessive
  `ye`; preserve that distinction in any possession row.
- `adverbial_case_` uses the Pyash form `vyah`, which is also the sentence
  modifier introducer. `multiplicative_case_` uses `fromindex`, which is also a
  canonical compositional keyword. Preserve these identity collisions in the
  audit and require parser-position evidence before proposing either as a new
  surface form.

## Sources and review checklist

- Canonical matrix and unassigned cells:
  [`compositionalCases.mjs`](../../program/library/compositionalCases.mjs) and
  [`compositional-cases.md`](../compositional-cases.md).
- Identity inventory:
  [`pyashWords.json`](../../program/library/pyashWords.json).
- Current translation use:
  [`english_grammar.pya`](../../program/library/translation/english_grammar.pya)
  and [translation specification](../specifications/11-translation.md).
- Historical identity source referenced by the translation table:
  `lwonprom/documentation/grammaticalCase.tex`. The file enumerates forms and
  HNUCs; recover local semantic definitions where the current checkout does
  not supply one.

Before promoting any proposed row:

- Confirm a local or authoritative definition for every grouped lexeme.
- Record distinct English senses separately when one surface is polysemous
  (`by`, `for`, and `with` are current examples).
- Give each new cell one canonical case lexeme and one precise Pyash keyword;
  assign a distinct lexeme to each cell, even when English prepositions overlap.
- Keep structural cases, possessive marking, and adposition strategy distinct
  from contextual relation rows unless a reviewed contract explicitly unifies
  them.
- Re-run the compositional HNUC validator and affected parser/signature tests
  only after a later implementation phase changes the canonical grid.
