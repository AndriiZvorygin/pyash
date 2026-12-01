# 01. Sentence And Grammar

Purpose: define canonical sentence shape, case meaning, and parse/emit invariants.

## 1. Canonical sentence skeleton

```pyash
su name <subject> <cases...> be <verb> <mood>
```

## 1.1 Surface-layer case rules

Pyash and Pyac expose the same sentence roles through different surfaces:

- readable Pyash uses prepositions and role words before their noun phrases;
  `ob` introduces the primary object, while `for someone` introduces a
  benefactive phrase;
- Pyac uses the VLIW-compatible lexical words and puts case markers at the end
  of their phrases as suffixes, such as `ka` for the accusative phrase and
  `pwah` for the benefactive phrase;
- the readable projection must keep `ob` attached to object content. Forms such
  as `ob for ...` are invalid because `for` is another preposition rather than
  the contents of the object phrase.

For example, the same structure is rendered as:

```text
Pyash: ya su love be exhibit ob a deep admiration for someone or something.
Pyac:  ... ka ... pwah ...
```

## 2. Core keyword meanings

| Keyword | Meaning | How to apply |
| --- | --- | --- |
| `su` | sentence subject | identity of the sentence/fact/action |
| `ob` | primary object/payload | main value or command body |
| `from*` | source axis | where data/input/context comes from |
| `to*` | destination axis | where output/result is stored/sent |
| `for` | target actor/consumer | who should receive/perform work |
| `with` | companion/tool binding | attached helper/tool set |
| `accordingto` | evidence/provenance qualifier | source quality and claim basis |
| `as` | mode/typing qualifier | execution/read/write mode marker |
| `become` | conversion target | output state/format transformation |
| `during` | temporal bound | duration/validity window |
| `since` | start timestamp | provenance/start of validity |
| `vyah` | aspect/tense/attitudinal modifiers | lifecycle/time/stance overlay |
| `be` | predicate verb | action or fact predicate |

## 3. Compositional case table (axis x context)

Compositional cases are built from `axis × context` and emitted as single
keywords. Every assigned cell has its own case lexeme, Pyash word, and HNUC;
case identities are unique across the 36 cells. The 60 pre-existing case
suffixes are all accounted for below; eleven additional case lexemes were
generated to complete the quantity, limit, sequence, and context-specific
source cells, so the current case-suffix inventory contains 71 entries.
`candidate` entries are review suggestions, not canonical grid assignments.
The canonical assignments live in `program/library/compositionalCases.mjs`
and are validated against `program/library/pyashWords.json`.

| Context (context word) | Source axis | Way axis | Destination axis | Other original case suffixes |
| --- | --- | --- | --- | --- |
| `space` (`to`) | `from` → `source_case_` (`so`) | `at` → `way_case_` (`ga`); candidates: `location_case_` (`te`), `locative_case_` (`lwoh`), `vialis_case_` (`we`), `prosecutive_case_` (`ryoh`), `prolative_case_` (`pxoh`) | `to` → `destination_case_` (`ma`); candidates: `allative_case_` (`lweh`), `locative_directional_case_` (`ta7`) | `perlative_case_` (`lwah`) remains for path relations such as `along` and `through` |
| `interior` (`nu`) | `outof` → `elative_case_` (`twah`) | `in` → `inessive_case_` (`nweh`) | `into` → `illative_case_` (`twih`) | — |
| `surface` (`pi`) | `offof` → `delative_case_` (`lwih`) | `on` → `superessive_case_` (`psuh`); candidate: `adessive_case_` (`dvah`) | `onto` → `sublative_case_` (`sweh`) | — |
| `under` (`ce`) | `fromunder` → `ablative_case_` (`pwih`) | `under` → `subessive_case_` (`bveh`) | `beneath` → `lative_case_` (`gvah`) | — |
| `time` (`se`) | `since` → `antessive_case_` (`tsi7h`); candidate: `initiative_case_` (`nyeh`) | `during` → `temporal_case_` (`myah`) | `until` → `terminative_case_` (`tweh`) | — |
| `state` (`ro`) | `fromstate` → `exessive_case_` (`txih`) | `as` → `essive_case_` (`swih`) | `become` → `to_case_` (`kxeh`) | — |
| `person` (`pa`) | `fromperson` → `person_source_case_` (`froh`, generated from Qwen phonetic evidence) | `with` → `comitative_case_` (`mwah`) | `for` → `dative_case_` (`yi`) | — |
| `social` (`co`) | `fromgroup` → `social_source_case_` (`floh`, generated from Qwen phonetic evidence) | `among` → `associative_case_` (`sa7`) | `intogroup` → `benefactive_case_` (`pwah`) | — |
| `discourse` (`xa`) | `fromtext` → `discourse_source_case_` (`fyeh`, generated from Qwen phonetic evidence) | `accordingto` → `evidential_case_` (`nwah`) | `totext` → `quotative_case_` (`twoh`) | — |
| `quantity` (`pweh`) | `times` → `multiplicative_case_` (`fromindex`) | `by` → `quantity_way_case_` (`dwoh`, generated; step/stride) | `per` → `quantity_destination_case_` (`bweh`, generated; per-unit target) | candidates: `distributive_case_` (`de`), `partitive_case_` (`pxeh`) |
| `limit` (`dzeh`) | `atleast` → `limit_source_case_` (`kwuh`, generated; lower bound) | `exactly` → `limit_way_case_` (`pwuh`, generated; exact limit) | `atmost` → `limit_destination_case_` (`fyuh`, generated; upper bound) | — |
| `sequence` (`kfuh`) | `fromindex` → `sequence_source_case_` (`jlah`, generated; start index) | `atindex` → `sequence_way_case_` (`pwoh`, generated; indexed position) | `toindex` → `sequence_destination_case_` (`fwuh`, generated; end/bound) | — |
| `possession` (candidate context) | candidate: `genitive_case_` (`ti`) | related marker `possessive_marker_` (`ye`, not a case suffix) | candidate: `possessed_case_` (`dzih`) | — |
| `discourse-topic` (candidate context) | — | candidate: `topic_case_` (`ta`) | — | — |
| `address` (candidate context) | — | — | candidate: `vocative_case_` (`wu`) | — |
| `instrument` (candidate context) | — | candidate: `instrumental_case_` (`yu`) | — | — |
| `cause` (candidate context) | candidate: `causal_case_` (`ksih`) | — | — | — |
| `manner` (candidate context) | — | candidates: `modal_case_` (`dxoh`), `adverbial_case_` (`vyah`, also a sentence modifier) | — | — |
| `absence/avoidance` (candidate context) | — | candidates: `abessive_case_` (`bvah`), `evitative_case_` (`vwih`) | — | — |
| `clause roles`, construction labels, unresolved | — | — | — | `nominative_case_` (`na`), `accusative_case_` (`ka`), `patient_case_` (`xwih`), `oblique_case_` (`rweh`), `agentive_case_` (`je`), `ergative_case_` (`gveh`), `absolutive_case_` (`bu`): clause roles/alignment; `adpositional_case_` (`da`), `postpositional_case_` (`tsi2h`): construction labels; `pegative_case_` (`gvih`), `centric_case_` (`greh`), `exocentric_case_` (`zreh`), `superlative_case_` (`si7`): unresolved definitions |

Alias notes:
- `inside` aliases to `in`
- `along` uses the perlative path case; it is not an alias for static `on`

The table lists all 60 original case suffixes plus eleven generated case
lexemes. In the original 60, 25 are assigned to cells, 22 remain candidates,
and 13 are structural, constructional, or unresolved. All 36 canonical cells
have distinct assigned case identities.

Common non-compositional/high-frequency cases:
- `su`, `ob`, `be`, `vyah`, `accordingto`

## 4. Common case meaning table

| Case | Meaning | Example |
| --- | --- | --- |
| `su` | sentence subject | `su name plan` |
| `ob` | primary object/payload | `ob text "hello"` |
| `from` | generic source relation | `from filename "in.txt"` |
| `to` | generic destination relation | `to filename "out.txt"` |
| `fromtext` | discourse/text source | `fromtext text "prompt body"` |
| `totext` | discourse/text destination | `totext text "summary"` |
| `fromstate` | source-state qualifier | `fromstate wo web` |
| `for` | target actor/recipient | `for name helper` |
| `with` | companion/tool binding | `with name saddle tools` |
| `accordingto` | evidential/provenance qualifier | `accordingto name direct-evidential` |
| `under` | policy/conduct context | `under name verify loop configure` |
| `as` | way/state qualifier | `as wo web` |
| `become` | destination-state transform | `become wo markdown` |
| `at` | location/cwd context | `at filename "/workplace"` |
| `during` | active interval/window | `during date today` |
| `since` | start/provenance timestamp | `since date 2026-02-13` |
| `accordingto` | correlation/provenance id | `accordingto text "run-01"` |
| `by` | quantity/rate/step slot | `by num 5` |
| `atmost` | upper limit constraint | `atmost num 262144` |
| `until` | deadline/end bound | `until date "2026-02-14T00:00:00.000Z"` |
| `vyah` | aspect/tense/attitudinal modifiers | `vyah iterative` |
| `be` | predicate verb | `be interpret do` |

## 5. Mood table

| Mood | Meaning | Example |
| --- | --- | --- |
| `do` | execute | `ob num 1 by num 2 be plus do` |
| `ya` | surfaced fact/value | `su name total ob num 3 be plus ya` |
| `pi7` | propositive candidate | `su name candidate ob text "draft" be text pi7` |
| `def ... prah` | definition block | `su name flow be refinery def ... prah` |
| `ko` | embedded clause boundary | `ob la ... ko` |

## 6. Evidentials and provenance carriage

Evidential data is carried by the canonical discourse way case, `accordingto`.
The vocabulary lexeme `nwah` is the `accordingto` cell in the compositional
grid; it is not a second parser field.

Canonical case keyword:
- `accordingto`

Canonical evidential categories in active specs:

| Evidential | Meaning | Default usage |
| --- | --- | --- |
| `direct` | primary/authoritative or directly observed source | `see`/`hear` direct capture; primary documents |
| `reported` | secondary reporting/retelling source | news, quoted retellings |
| `inferential` | derived or model-supported source | inference from observed/reporting material |

Carriage rules:
- evidential data should be carried with the `accordingto` case,
- evidentials must be preserved when sentences are emitted, logged, or replayed,
- evidentials must not be encoded as `vyah` modifiers.

Examples:

```pyash
su name finding ob text "result summary" accordingto name direct-evidential fromtext text "source-1 paragraph-1" be text ya
```

```pyash
su name finding ob la su name source ob text "wire report" ya ko accordingto name reported-evidential fromtext text "wire-1 paragraph-1" be text ya
```

The bounded claim core uses either a timeless identity or an exact date window:
`since date YYYY-MM-DD until date YYYY-MM-DD`. Partial windows, `during` as a
window start, and timestamp-shaped values are defective. Evidence claims also
require `by num <0..1>` confidence and an embedded source anchor, for example:

```pyash
exists su name weather ob text "clear" since date 2026-01-01 until date 2026-01-31 fromtext la su name weather-report-1 ob text paragraph-2 be text ya ko accordingto name direct-evidential by num 0.75 be text ya
```

Normative linkage:
- speech/hear evidential defaults: `documentation/specifications/09-speech-and-hear.md`
- memory provenance/evidential policy: `documentation/recipes/spec-archive/22-memory-and-remember.full.md`

Compatibility note:
- current runtime paths carry evidential/provenance data through `accordingto`.
- do not add a top-level `evidential` parser case; `fromtext` identifies source
  material and `accordingto` identifies its evidential basis.

## 7. Canonical ordering and normalization

Rules:
- parser accepts valid flexible case order,
- emitter normalizes to canonical case ordering,
- quoted text stays opaque payload,
- compositional cases (`fromtext`, `fromstate`, `totext`, ...) are first-class grammar tokens.

## 8. Defaults and matching

Defaults may target clause patterns and fill missing cases only.

A default must not overwrite explicitly supplied call values.

## 9. Canonical usage examples

Basic fact:
```pyash
su name project ob text "pyash" be text ya
```

Execution with source and destination:
```pyash
ob text "hello" from filename "in.txt" to filename "out.txt" be write do
```

Clause payload:
```pyash
exists su name policy ob la be command fromstate text "safe" ko be default ya
```

## 10. Error surface

Grammar defects surface sentence-shaped errors (`be error ya`), not raw parser strings.

Minimum defect classes:
- unknown keyword/case
- invalid mood placement
- malformed quote/clause
- invalid block boundaries

## 11. Conformance

Implementation conforms when it:
- parses and emits canonical sentence forms deterministically,
- preserves quoted payloads,
- normalizes case ordering,
- surfaces sentence-shaped errors.
- preserves evidential/provenance carriage when present.
- keeps the common-case table in this chapter updated when new high-frequency signatures/cases are introduced.

Compositional conformance additionally requires the canonical 12-context × 3-axis grid and its parser/signature projections to remain in parity. The host-side validator in `program/library/compositional_case_validation.mjs` is the deterministic check: it validates coverage, canonical keyword tokens, assigned 16-bit HNUCs, and exact `case`/`hnuc`/`pya` agreement with `program/library/pyashWords.json`. Known unassigned identities are explicit warnings and must not be fabricated as valid codes. The operator-facing Pyash entry point is `be verify hnuc grammar do`; see `documentation/compositional-cases.md` for the grid and allocation boundary.

## 12. Full draft reference

`documentation/recipes/spec-archive/01-sentence-and-grammar.full.md`
