import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildProgram } from "../../program.mjs";
import {
  canonicalWordNetTargetPartOfSpeech,
  parseEnglishWordNetBridgeCatalog,
  renderEnglishWordNetBridgeCatalog
} from "./english_wordnet_bridges.mjs";
import { englishWordNetDefinition } from "./english_wordnet_glosses.mjs";

export const ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_FORMAT = "english-wordnet-atom-collision-refinery-v1";
export const ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_PROMPT_REVISION = "pyac-most-general-pertinent-sense-v9";
export const ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_CONFIG_URL = new URL("./english_wordnet_atom_collision_refinery.pya", import.meta.url);

const REQUIRED_PYAC_SOURCE_FILES = Object.freeze([
  "tlut_tyas_01.pya",
  "tlut_tyas_02.pya",
  "tlut_tyas_03.pya",
  "tlut_tyas_04.pya"
]);
const DEFAULT_CONFIG = Object.freeze({
  "batch-max-items": 20,
  "batch-max-chars": 18000,
  "max-output-tokens": 4096,
  "max-attempts": 2,
  parallelism: 8
});

function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-english-wordnet-atom-collision-refinery";
  error.details = details;
  return error;
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function normalized(value) {
  return text(value).toLowerCase().replace(/[_-]+/gu, " ").replace(/\s+/gu, " ");
}

function unique(values) {
  return [...new Set(values.map(text).filter(Boolean))];
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? "")).digest("hex");
}

function jsonPyaRow(key, value) {
  return `su text ${JSON.stringify(key)} ob text ${JSON.stringify(JSON.stringify(value))} ya`;
}

export function parseEnglishWordNetAtomCollisionRefineryConfig(source) {
  if (typeof source !== "string") throw invalid("atom collision refinery configuration must be Pyash text");
  const sentences = buildProgram(source).sentences;
  const header = sentences.find((sentence) => sentence?.mood === "def"
    && sentence?.be === "map"
    && sentence?.su?.name === "translation");
  if (!header) throw invalid("atom collision refinery configuration has no map header");
  const values = {};
  for (const sentence of sentences) {
    if (sentence?.mood !== "ya" || typeof sentence.su?.text !== "string") continue;
    if (typeof sentence.ob?.text === "string") values[sentence.su.text] = sentence.ob.text;
    if (Number.isSafeInteger(sentence.ob?.num)) values[sentence.su.text] = sentence.ob.num;
  }
  if (values.format !== ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_FORMAT
    || values["prompt-revision"] !== ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_PROMPT_REVISION
    || !text(values.model)
    || !text(values["pyac-dictionary-directory"])) {
    throw invalid("atom collision refinery format, model, or Pyac source directory is unsupported", { format: values.format });
  }
  const config = { ...DEFAULT_CONFIG, ...values };
  for (const key of ["batch-max-items", "batch-max-chars", "max-output-tokens", "max-attempts", "parallelism"]) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw invalid(`atom collision refinery ${key} must be positive`);
  }
  if (config["max-attempts"] > 2 || config.parallelism > 8) {
    throw invalid("atom collision refinery permits at most one retry and eight Housekeeper jobs");
  }
  return config;
}

export async function loadEnglishWordNetAtomCollisionRefineryConfig({
  configUrl = ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_CONFIG_URL
} = {}) {
  return parseEnglishWordNetAtomCollisionRefineryConfig(await readFile(configUrl, "utf8"));
}

export function groupEnglishWordNetAtomBridgeEntries({ entries = [], resolveTarget } = {}) {
  if (!Array.isArray(entries) || typeof resolveTarget !== "function") {
    throw invalid("atom collision grouping requires bridge entries and a Pyash target resolver");
  }
  const groups = new Map();
  for (const entry of entries) {
    const pos = canonicalWordNetTargetPartOfSpeech(entry?.targetPartOfSpeech || entry?.source?.slice(0, 1));
    const coverage = resolveTarget(entry?.target, { partOfSpeech: pos, senseId: entry?.source });
    const pyashSequence = Array.isArray(coverage?.pyashSequence) ? coverage.pyashSequence : [];
    if (coverage?.coverageType !== "atomic" || pyashSequence.length !== 1) continue;
    const atom = text(pyashSequence[0]);
    const rows = groups.get(atom) ?? [];
    rows.push(entry);
    groups.set(atom, rows);
  }
  for (const [atom, rows] of groups) {
    const sources = rows.map((row) => text(row.source));
    if (new Set(sources).size !== sources.length) throw invalid("Pyash atom group repeats a WordNet source", { atom });
  }
  return groups;
}

function buildHypernymParentIndex(wordnetIndex) {
  const parentsBySource = new Map();
  for (const relation of wordnetIndex?.relations ?? []) {
    if (relation?.relation !== "hypernym") continue;
    const parentIds = parentsBySource.get(text(relation.source)) ?? [];
    parentIds.push(text(relation.target));
    parentsBySource.set(text(relation.source), parentIds);
  }
  return parentsBySource;
}

function ancestorEvidence(source, wordnetIndex, parentsBySource, maximumDepth = 2) {
  const rows = [];
  const visited = new Set([source]);
  const queue = [{ source, depth: 0 }];
  while (queue.length) {
    const current = queue.shift();
    if (current.depth >= maximumDepth) continue;
    for (const parent of parentsBySource.get(current.source) ?? []) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      const parentRows = wordnetIndex?.bySynset?.get(parent) ?? [];
      const gloss = parentRows.map((row) => row.gloss).find(Boolean) ?? "";
      rows.push({
        source: parent,
        distance: current.depth + 1,
        lemmas: unique(parentRows.map((row) => row.lemma)).slice(0, 5),
        definition: englishWordNetDefinition(gloss).slice(0, 160)
      });
      queue.push({ source: parent, depth: current.depth + 1 });
    }
  }
  return rows;
}

function candidateFrequency(candidate, rankForEnglish, senseTagCounts) {
  const ranks = unique([candidate.target, ...(candidate.lemmas ?? [])])
    .map((lemma) => Number(rankForEnglish(lemma)))
    .filter((rank) => Number.isFinite(rank) && rank > 0);
  return {
    english30kRank: ranks.length ? Math.min(...ranks) : null,
    tagCount: Number.isSafeInteger(senseTagCounts?.get(candidate.source))
      ? senseTagCounts.get(candidate.source)
      : null
  };
}

export function buildEnglishWordNetAtomCollisionWorklist({
  groups = new Map(),
  atomCoverage = [],
  pyacEvidence = new Map(),
  curatedLocks = new Map(),
  wordnetIndex,
  rankForEnglish = () => Number.POSITIVE_INFINITY,
  senseTagCounts = new Map()
} = {}) {
  if (!(groups instanceof Map) || !(pyacEvidence instanceof Map) || !(curatedLocks instanceof Map) || !Array.isArray(atomCoverage)) {
    throw invalid("atom collision worklist requires grouped links, atom coverage, and Pyac evidence");
  }
  const coverageByAtom = new Map(atomCoverage.map((row) => [text(row.pyac), row]));
  const parentsBySource = buildHypernymParentIndex(wordnetIndex);
  return [...groups.entries()]
    .filter(([, rows]) => rows.length > 1)
    .map(([atom, rows]) => {
      const pyac = pyacEvidence.get(atom) ?? {
        spelling: atom, forms: [], formsByLanguage: {}, definitions: [], sourceGlosses: [], wordNetSources: [], sumoConcepts: [], wiktionarySources: []
      };
      const coverage = coverageByAtom.get(atom);
      const labels = unique([...(coverage?.labels ?? []), ...rows.map((row) => row.target)]).sort();
      const candidates = rows.map((entry) => {
        const source = text(entry.source);
        const pos = canonicalWordNetTargetPartOfSpeech(entry.targetPartOfSpeech || source.slice(0, 1));
        const wordnetRows = wordnetIndex?.bySynset?.get(source) ?? [];
        const lemmas = unique([...(entry.lemmas ?? []), ...wordnetRows.map((row) => row.lemma)]).sort();
        const gloss = text(entry.gloss) || wordnetRows.map((row) => row.gloss).find(Boolean) || "";
        const frequency = candidateFrequency({ source, target: entry.target, lemmas }, rankForEnglish, senseTagCounts);
        const pyacCitedDefinitions = (pyac.sourceGlosses ?? [])
          .filter((row) => row.dataset === "wordnet" && row.identifier?.toLowerCase() === source)
          .map((row) => row.text);
        return {
          source,
          pos,
          target: text(entry.target),
          definition: text(gloss).slice(0, 420),
          lemmas,
          pyacExactCitation: pyac.wordNetSources.includes(source),
          pyacCitedDefinitions,
          active: true,
          english30kRank: frequency.english30kRank,
          tagCount: frequency.tagCount,
          hypernyms: ancestorEvidence(source, wordnetIndex, parentsBySource)
        };
      }).sort((left, right) => (
        Number(right.pyacExactCitation) - Number(left.pyacExactCitation)
        || (left.english30kRank ?? Number.MAX_SAFE_INTEGER) - (right.english30kRank ?? Number.MAX_SAFE_INTEGER)
        || (right.tagCount ?? -1) - (left.tagCount ?? -1)
        || left.source.localeCompare(right.source)
      ));
      const item = {
        id: `atom:${atom}`,
        targetId: `atom:${atom}`,
        responseId: `slot-${sha256(atom).slice(0, 16)}`,
        partOfSpeech: "mixed",
        pyac: atom,
        labels,
        pyacEvidence: {
          forms: pyac.forms.slice(0, 30),
          formsByLanguage: pyac.formsByLanguage ?? {},
          definitions: pyac.definitions.slice(0, 16),
          sourceGlosses: (pyac.sourceGlosses ?? []).slice(0, 16).map((row) => ({
            text: row.text,
            dataset: row.dataset,
            identifier: row.identifier,
            relation: row.relation,
            sourceIndex: row.sourceIndex
          })),
          wordNetSources: pyac.wordNetSources,
          sumoConcepts: pyac.sumoConcepts.slice(0, 12),
          wiktionarySources: pyac.wiktionarySources.slice(0, 10)
        },
        curatedLock: curatedLocks.get(atom) ?? null,
        candidates
      };
      return item;
    })
    .sort((left, right) => (
      (coverageByAtom.get(left.pyac)?.english30kRank ?? Number.MAX_SAFE_INTEGER)
        - (coverageByAtom.get(right.pyac)?.english30kRank ?? Number.MAX_SAFE_INTEGER)
      || left.pyac.localeCompare(right.pyac)
    ));
}

export function hashEnglishWordNetAtomCollisionWorklist(worklist = []) {
  return sha256(stableJson(worklist));
}

export function fallbackEnglishWordNetAtomCollisionCandidate(candidates = []) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const cited = candidates.filter((candidate) => candidate.pyacExactCitation);
  const pool = cited.length > 0 ? cited : candidates;
  const ancestorSupport = (candidate) => pool.reduce((count, other) => (
    count + (other.source !== candidate.source
      && (other.hypernyms ?? []).some((row) => text(row.source) === text(candidate.source))
      ? 1
      : 0)
  ), 0);
  return [...pool].sort((left, right) => (
    ancestorSupport(right) - ancestorSupport(left)
    || (Number(right.tagCount) || 0) - (Number(left.tagCount) || 0)
    || (left.english30kRank ?? Number.MAX_SAFE_INTEGER) - (right.english30kRank ?? Number.MAX_SAFE_INTEGER)
    || text(left.source).localeCompare(text(right.source))
  ))[0];
}

function promptCandidate(candidate) {
  const partOfSpeechName = ({
    a: "adjective",
    n: "noun",
    r: "adverb",
    s: "adjective satellite",
    v: "verb"
  })[candidate.pos] ?? candidate.pos;
  return {
    sense: candidate.source,
    partOfSpeech: `${candidate.pos} (${partOfSpeechName})`,
    definition: candidate.definition,
    lemmas: candidate.lemmas.slice(0, 12),
    pyacExactCitation: candidate.pyacExactCitation,
    pyacCitedDefinitions: candidate.pyacCitedDefinitions,
    wordNetHypernyms: candidate.hypernyms,
    frequencyEvidence: {
      english30kRank: candidate.english30kRank,
      princetonTagCount: candidate.tagCount
    }
  };
}

export function buildEnglishWordNetAtomCollisionPrompt(batch = []) {
  if (!Array.isArray(batch) || batch.length === 0) throw invalid("atom collision prompt requires at least one Pyash atom");
  return [
    "Resolve linked WordNet senses for each Pyash atom identity. The Pyash spelling is the target concept. The input omits English target labels because they are not the identity key.",
    "Use the Pyac entry's multilingual forms, authored definitions, and source links to infer its Pyash meaning, then choose the best WordNet anchor. English lemmas inside a candidate are supporting glosses only; do not choose a sense by English string matching. Choose one sense total for each atom across all parts of speech.",
    "First require semantic and grammatical fit: the candidate's concept, part of speech, and ordinary use must fit the Pyac entry. Do not treat a related noun, adjective, or action as the same sense merely because it shares an English spelling. A broad candidate is not pertinent if it changes the entry's concept or grammatical role.",
    "If a row has an accepted curated atom-level Pyash sense lock, keep that exact candidate. The lock is an established Pyash assignment, not a model suggestion.",
    "Only among candidates that fit, select the broadest pertinent sense: it should cover the Pyac entry's core meaning across ordinary uses without becoming so broad that it changes that meaning. When two candidates are both pertinent, prefer the more general WordNet sense; the supplied hypernym paths show their hierarchy.",
    "Pyac source glosses are paired to their cited sources by source-link index. Use only the definition shown under a candidate's pyacCitedDefinitions as direct definition evidence for that sense. An exact citation is strong evidence when its paired definition fits the Pyash atom; an unrelated citation is not. English30k rank and Princeton tag count may break a remaining fit tie only after semantic fit and generality are decided.",
    "When the Pyac entry contains unrelated senses, select the sense that best represents the atom's broad, ordinary Pyash meaning; do not let an obscure specialized or named-entity use win only because it has a direct citation. Every row already has multiple active candidate links: select exactly one supplied sense for every row. Do not return uncertain or no-fit. If multiple senses remain equally pertinent and general, use Princeton tag count and English30k rank as tie-breaks.",
    "Each row is [opaque response id, Pyash atom, Pyac evidence, candidate senses]. Pyac evidence includes forms grouped by language and glosses paired to their citation ids. Each candidate includes its own part of speech, definition, paired Pyac definition when present, hypernym parents, and frequency evidence.",
    "Write each rationale in English in 160 characters or fewer. Return JSON only: {\"decisions\":[{\"id\":\"slot-<supplied-id>\",\"status\":\"select|uncertain|no-fit\",\"source\":\"supplied sense id or null\",\"rationale\":\"short reason\"}]}. Include every input id exactly once.",
    JSON.stringify(batch.map(({ item, candidates }) => [
      item.responseId,
      item.pyac,
      item.pyacEvidence,
      item.curatedLock,
      candidates.map(promptCandidate)
    ]))
  ].join("\n");
}

export function renderEnglishWordNetAtomCollisionRunPya({
  name = "translation",
  format = ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_FORMAT,
  runId,
  model,
  promptRevision,
  sourceHash,
  coverageHash,
  pyacSourceHash,
  decisions = []
} = {}) {
  if (!text(runId) || !Array.isArray(decisions)) throw invalid("atom collision run artifact requires an id and decisions");
  return [
    `su name ${name} be map def`,
    `su text "format" ob text ${JSON.stringify(format)} ya`,
    `su text "run-id" ob text ${JSON.stringify(runId)} ya`,
    `su text "model" ob text ${JSON.stringify(model)} ya`,
    `su text "prompt-revision" ob text ${JSON.stringify(promptRevision)} ya`,
    `su text "source-hash" ob text ${JSON.stringify(sourceHash)} ya`,
    `su text "coverage-hash" ob text ${JSON.stringify(coverageHash)} ya`,
    `su text "pyac-source-hash" ob text ${JSON.stringify(pyacSourceHash)} ya`,
    ...decisions.map((decision) => jsonPyaRow(decision.id, decision)),
    "prah",
    ""
  ].join("\n");
}

export function reviewRecordForCollisionDecision({
  decision,
  item,
  model,
  promptRevision,
  previousReview = null
} = {}) {
  if (!decision || !item) throw invalid("atom collision review record requires a decision and its Pyash atom");
  const candidateSources = item.candidates.map((candidate) => candidate.source).sort();
  if (decision.status !== "select" && previousReview?.status === "select") return previousReview;
  const winnerSource = decision.status === "select" ? text(decision.source) : "";
  const priorExclusions = previousReview?.status === "select" ? previousReview.excludedSources : [];
  const excludedSources = decision.status === "select"
    ? unique([
      ...priorExclusions,
      ...candidateSources.filter((source) => source !== winnerSource)
    ]).filter((source) => source !== winnerSource).sort()
    : [];
  const pyacEvidence = item.pyacEvidence;
  return {
    atom: item.pyac,
    status: decision.status,
    winnerSource,
    candidateSources,
    excludedSources,
    rationale: text(decision.rationale),
    model,
    promptRevision,
    inputHash: sha256(stableJson(item)),
    pyacWordNetSources: pyacEvidence.wordNetSources,
    pyacDefinitions: pyacEvidence.definitions,
    ...(decision.decisionSource ? { decisionSource: text(decision.decisionSource) } : {})
  };
}

export function applyEnglishWordNetAtomCollisionDecisions({
  catalog,
  groups,
  decisions = [],
  model,
  promptRevision,
  runId
} = {}) {
  if (!catalog || !(groups instanceof Map) || !Array.isArray(decisions)) {
    throw invalid("atom collision activation requires a bridge catalog, atom groups, and decisions");
  }
  const groupsById = new Map([...groups].map(([atom, entries]) => [`atom:${atom}`, { atom, entries }]));
  const selected = decisions.filter((row) => row.status === "select");
  const selectedBySource = new Map();
  const removedSources = new Set();
  const winningUpdates = new Map();
  for (const decision of selected) {
    const group = groupsById.get(decision.id);
    const source = text(decision.source);
    if (!group || !group.entries.some((entry) => entry.source === source) || selectedBySource.has(source)) {
      throw invalid("selected collision sense is not uniquely active on its Pyash atom", { id: decision.id, source });
    }
    selectedBySource.set(source, decision.id);
    for (const entry of group.entries) {
      if (entry.source === source) {
        winningUpdates.set(source, {
          ...entry,
          evidence: `${entry.evidence}; single-sense atom selection by ${text(model)} (${text(promptRevision)}, run ${text(runId)}): ${text(decision.rationale)}`
        });
      } else {
        removedSources.add(entry.source);
      }
    }
  }
  const entries = catalog.entries
    .filter((entry) => !removedSources.has(entry.source))
    .map((entry) => winningUpdates.get(entry.source) ?? entry);
  return {
    catalogSource: renderEnglishWordNetBridgeCatalog({
      source: catalog.source,
      sourceHash: catalog.sourceHash,
      mode: catalog.mode,
      entries
    }),
    entries,
    selectedCount: selected.length,
    removedSources: [...removedSources].sort(),
    winningSources: [...winningUpdates.keys()].sort()
  };
}

export async function hashPyacWordNetEvidenceSource(directory) {
  const root = resolve(directory);
  const files = await Promise.all(REQUIRED_PYAC_SOURCE_FILES.map(async (name) => ({
    name,
    source: await readFile(resolve(root, name), "utf8")
  })));
  return sha256(files.map(({ name, source }) => `${name}\u0000${source}`).join("\u0000"));
}
