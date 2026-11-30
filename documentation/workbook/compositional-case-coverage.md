# Compositional Case Coverage Workbook

Status: proposal for review. This workbook audits the grammar case inventory
and suggests context rows; it does not change the canonical grid, allocate
HNUCs, or authorize parser behavior.

## Scope and current counts

The audit covers all 60 `*_case_` grammar entries in
[`pyashWords.json`](../../program/library/pyashWords.json). It also records
`possessive_marker_` (`ye`, HNUC `0x2C7E`) separately because the current
translation grammar uses it alongside genitive `ti`; it is a possessive
marker, not one of the 60 case suffixes. Root-class words such as
`nominative_case` and `genitive_case` are names for case concepts, not these
grammar suffix entries, so they are not counted.

The canonical case matrix is
[`compositionalCases.mjs`](../../program/library/compositionalCases.mjs): 12
context rows by 3 columns (`source`, `way`, `destination`). It has 28 assigned
cells and 8 intentionally unassigned cells. Those 28 cells refer to 23
distinct case suffixes; the other 37 catalogued suffixes are not yet referenced
by the matrix. The `quantity`, `limit`, and `sequence` context identities also
remain unassigned.

The exact inventory source provides identity but not a usable definition for
every entry. The Leipzig Glossing Rules give a conventional set of grammar
labels, while labels outside that set need their original Pyash/Lwonprom gloss
or another source before the workbook treats a proposed relation as settled.
See the [Leipzig Glossing Rules](https://www.eva.mpg.de/lingua/resources/glossing-rules.php),
[SIL's instrumental-case definition](https://glossary.sil.org/term/instrumental-case),
and [SIL's abessive-case definition](https://glossary.sil.org/term/abessive-case)
for examples of why a case label should be grounded in its meaning rather than
its English surface alone.

## Suffixes already present in the matrix

| Case lexeme | Pyash / HNUC | Current cell(s) |
| --- | --- | --- |
| `destination_case_` | `ma` / `0x243E` | `space.destination` (`to`) |
| `dative_case_` | `yi` / `0x207E` | `person.destination` (`for`) |
| `comitative_case_` | `mwah` / `0x490F` | `person.way` (`with`) |
| `benefactive_case_` | `pwah` / `0x4927` | `social.destination` (`intogroup`) |
| `essive_case_` | `swih` / `0x414F` | `state.way` (`as`) |
| `way_case_` | `ga` / `0x265E` | `space.way` (`at`) |
| `source_case_` | `so` / `0x313E` | `space.source` (`from`); `person.source` (`fromperson`); `social.source` (`fromgroup`); `discourse.source` (`fromtext`) |
| `ablative_case_` | `pwih` / `0x4127` | `under.source` (`fromunder`) |
| `elative_case_` | `twah` / `0x4957` | `interior.source` (`outof`) |
| `illative_case_` | `twih` / `0x4157` | `interior.destination` (`into`) |
| `temporal_case_` | `myah` / `0x480F` | `time.way` (`during`) |
| `perlative_case_` | `lwah` / `0x495F` | `interior.way` (`in`); `surface.way` (`on`); `under.way` (`under`) |
| `delative_case_` | `lwih` / `0x415F` | `surface.source` (`offof`) |
| `terminative_case_` | `tweh` / `0x5957` | `time.destination` (`until`) |
| `quotative_case_` | `twoh` / `0x6157` | `discourse.destination` (`totext`) |
| `evidential_case_` | `nwah` / `0x4937` | `discourse.way` (`accordingto`) |
| `multiplicative_case_` | `fromindex` / `0x6357` | `quantity.source` (`times`) |
| `sublative_case_` | `sweh` / `0x594F` | `surface.destination` (`onto`) |
| `exessive_case_` | `txih` / `0x4757` | `state.source` (`fromstate`) |
| `to_case_` | `kxeh` / `0x5F17` | `state.destination` (`become`) |
| `subessive_case_` | `bveh` / `0x5C8F` | `under.destination` (`beneath`) |
| `antessive_case_` | `tsi7h` / `0x8257` | `time.source` (`since`) |
| `associative_case_` | `sa7` / `0x453E` | `social.way` (`among`) |

Repeated use is intentional in the current contract only when the cells share
the same case lexeme. The audit should still review whether the English
surfaces imply distinct meanings: in particular `perlative_case_` currently
covers `in`, `on`, and `under`, while the catalog separately contains
`inessive_case_`, `adessive_case_`, and `superessive_case_`.

## All remaining suffix entries and audit dispositions

Each of the 37 entries below is absent from the current matrix. The family is a
working classification, not a final semantic definition. “Candidate” means
review whether a new context row can express the relation with the existing
three columns; it does not mean the current token is already valid Pyash
syntax.

| Working family | Case lexemes (Pyash / HNUC) | Disposition |
| --- | --- | --- |
| Clause and discourse roles | `nominative_case_` (`na` / `0x24DE`); `accusative_case_` (`ka` / `0x245E`); `topic_case_` (`ta` / `0x255E`); `vocative_case_` (`wu` / `0x28BE`); `patient_case_` (`xwih` / `0x41D7`); `oblique_case_` (`rweh` / `0x5977`); `agentive_case_` (`je` / `0x2EBE`); `ergative_case_` (`gveh` / `0x5C97`); `absolutive_case_` (`bu` / `0x2A3E`) | Account for these as clause-argument, topic, or address functions. `su` and `ob` already represent subject and object in readable Pyash; do not invent source/way/destination meanings for them. Decide separately whether topic and vocative deserve a discourse/person context row. |
| Possession and attribution | `genitive_case_` (`ti` / `0x215E`); `possessed_case_` (`dzih` / `0x429F`) | Genitive `ti` already appears as the `of`/genitive link in the translation grammar. Keep it distinct from `possessive_marker_` (`ye`). Check the source meaning of `possessed_case_` before assigning it to a proposed possession row. |
| Location, direction, and path | `location_case_` (`te` / `0x2D5E`); `inessive_case_` (`nweh` / `0x5937`); `allative_case_` (`lweh` / `0x595F`); `vialis_case_` (`we` / `0x2CBE`); `prosecutive_case_` (`ryoh` / `0x6077`); `superessive_case_` (`psuh` / `0x5227`); `prolative_case_` (`pxoh` / `0x6727`); `locative_case_` (`lwoh` / `0x615F`); `adessive_case_` (`dvah` / `0x4C9F`); `lative_case_` (`gvah` / `0x4C97`); `locative_directional_case_` (`ta7` / `0x455E`) | Compare with existing space/interior/surface/under rows. Candidate refinements are static location vs. motion-to, motion-through, and vertical/surface location. Group only where definitions agree; do not collapse them by English preposition alone. |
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
| `quantity` (existing row) | multiplicative plus distributive and partitive; also fill the canonical `by` and `per` cells if approved | retain `times` as source; define `by` as way and `per` as destination; evaluate distribution/portion against these cells | The same English `by` is already mapped to agentive `je` for passive agents. Which sense belongs in each context? |
| `spatial-location` / `path` (candidate split) | location, inessive, adessive, superessive, allative, lative, vialis, prosecutive, prolative, locative-directional | distinguish static location, destination, and traversal instead of relying on surface prepositions | Which of these refine existing space/interior/surface/under rows, and which need independent contexts? |
| `absence` / `avoidance` | abessive and evitative, if source definitions support grouping | way = without/avoiding relation | Are these equivalent enough to share a row, and what would the other two axes mean? |

Do not propose a new row for `nominative`, `accusative`, `ergative`, or
`absolutive` solely to make the count equal 60. Their current category is
clause-role/alignment marking, while the matrix describes contextual
source/way/destination relations. The audit records them all and may recommend
a distinct role representation if the existing `su`/`ob` grammar does not
express a required distinction.

## Existing translation collisions to review

[`english_grammar.pya`](../../program/library/translation/english_grammar.pya)
already gives useful sense-level evidence:

- Passive-agent `by` maps to `agentive_case_` (`je`), while `quantity.way`
  also uses the English keyword `by` but its case identity is unassigned. Keep
  those English senses distinct.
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
  reuse a lexeme across cells only when its relation is genuinely the same.
- Keep structural cases, possessive marking, and adposition strategy distinct
  from contextual relation rows unless a reviewed contract explicitly unifies
  them.
- Re-run the compositional HNUC validator and affected parser/signature tests
  only after a later implementation phase changes the canonical grid.
