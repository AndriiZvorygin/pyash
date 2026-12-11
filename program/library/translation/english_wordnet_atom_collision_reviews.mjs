import { readFile } from "node:fs/promises";

import { buildProgram } from "../../program.mjs";

export const ENGLISH_WORDNET_ATOM_COLLISION_REVIEW_FORMAT = "english-wordnet-atom-collision-review-v1";
export const ENGLISH_WORDNET_ATOM_COLLISION_REVIEWS_URL = new URL("./english_wordnet_atom_collision_reviews.pya", import.meta.url);

function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-english-wordnet-atom-collision-review";
  error.details = details;
  return error;
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function uniqueSources(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(text).filter(Boolean))].sort();
}

export function parseEnglishWordNetAtomCollisionReviews(source) {
  if (typeof source !== "string") throw invalid("atom collision review source must be Pyash text");
  const sentences = buildProgram(source).sentences;
  const header = sentences.find((sentence) => sentence?.mood === "def"
    && sentence?.be === "map"
    && sentence?.su?.name === "atom collision review");
  if (!header) throw invalid("atom collision review source has no map header");
  const records = new Map();
  let format = "";
  for (const sentence of sentences) {
    if (sentence?.mood !== "ya" || typeof sentence.su?.text !== "string") continue;
    if (sentence.su.text === "format") {
      format = text(sentence.ob?.text);
      continue;
    }
    if (sentence.su.text === "run-id" || sentence.su.text === "pyac-source-hash") continue;
    const id = text(sentence.su.text);
    if (!id.startsWith("atom:")) continue;
    if (records.has(id)) throw invalid("atom collision review repeats a Pyash atom", { id });
    let record;
    try {
      record = JSON.parse(text(sentence.ob?.text));
    } catch (error) {
      throw invalid("atom collision review row is not valid JSON", { id, cause: error.message });
    }
    const atom = text(record?.atom);
    const status = text(record?.status);
    const candidateSources = uniqueSources(record?.candidateSources);
    const excludedSources = uniqueSources(record?.excludedSources);
    const winnerSource = text(record?.winnerSource);
    if (id !== `atom:${atom}` || !atom || !["select", "uncertain", "no-fit"].includes(status)
      || !candidateSources.length || new Set(record?.candidateSources ?? []).size !== candidateSources.length
      || new Set(record?.excludedSources ?? []).size !== excludedSources.length
      || (status === "select" && (!winnerSource || !candidateSources.includes(winnerSource)))
      || (status !== "select" && (winnerSource || excludedSources.length))) {
      throw invalid("atom collision review row has an invalid identity or decision", { id });
    }
    if (excludedSources.includes(winnerSource)) throw invalid("atom collision review excludes its selected sense", { id });
    records.set(id, {
      ...record,
      id,
      atom,
      status,
      winnerSource,
      candidateSources,
      excludedSources
    });
  }
  if (format !== ENGLISH_WORDNET_ATOM_COLLISION_REVIEW_FORMAT) {
    throw invalid("atom collision review format is unsupported", { format });
  }
  return { format, records };
}

export function renderEnglishWordNetAtomCollisionReviews({
  runId,
  pyacSourceHash,
  records = []
} = {}) {
  if (!text(runId) || !text(pyacSourceHash) || !Array.isArray(records)) {
    throw invalid("atom collision reviews require a run id, Pyac source hash, and records");
  }
  const sorted = [...records].sort((left, right) => text(left.atom).localeCompare(text(right.atom)));
  const seen = new Set();
  const lines = [
    "su name atom collision review be map def",
    `su text "format" ob text ${JSON.stringify(ENGLISH_WORDNET_ATOM_COLLISION_REVIEW_FORMAT)} ya`,
    `su text "run-id" ob text ${JSON.stringify(runId)} ya`,
    `su text "pyac-source-hash" ob text ${JSON.stringify(pyacSourceHash)} ya`
  ];
  for (const record of sorted) {
    const atom = text(record.atom);
    const id = `atom:${atom}`;
    if (!atom || seen.has(id)) throw invalid("atom collision reviews repeat or omit a Pyash atom", { id });
    seen.add(id);
    const normalized = {
      atom,
      status: text(record.status),
      winnerSource: text(record.winnerSource),
      candidateSources: uniqueSources(record.candidateSources),
      excludedSources: uniqueSources(record.excludedSources),
      rationale: text(record.rationale).slice(0, 220),
      model: text(record.model),
      promptRevision: text(record.promptRevision),
      inputHash: text(record.inputHash),
      pyacWordNetSources: uniqueSources(record.pyacWordNetSources),
      pyacDefinitions: Array.isArray(record.pyacDefinitions) ? record.pyacDefinitions.map(text).filter(Boolean) : [],
      ...(record.decisionSource ? { decisionSource: text(record.decisionSource) } : {})
    };
    const sourceSet = new Set(normalized.candidateSources);
    if (!normalized.rationale || !normalized.model || !normalized.promptRevision || !normalized.inputHash
      || normalized.candidateSources.length === 0
      || (normalized.status === "select" && (!normalized.winnerSource || !sourceSet.has(normalized.winnerSource)))
      || (normalized.status !== "select" && (normalized.winnerSource || normalized.excludedSources.length))) {
      throw invalid("atom collision review row cannot be rendered", { id });
    }
    lines.push(`su text ${JSON.stringify(id)} ob text ${JSON.stringify(JSON.stringify(normalized))} ya`);
  }
  lines.push("prah", "");
  return lines.join("\n");
}

export async function loadEnglishWordNetAtomCollisionReviews({ url = ENGLISH_WORDNET_ATOM_COLLISION_REVIEWS_URL } = {}) {
  return parseEnglishWordNetAtomCollisionReviews(await readFile(url, "utf8"));
}

export function activeEnglishWordNetAtomCollisionReviews({
  reviews = new Map(),
  bridgeEntries = [],
  resolveTarget
} = {}) {
  if (!(reviews instanceof Map) || !Array.isArray(bridgeEntries) || typeof resolveTarget !== "function") {
    throw invalid("active atom collision reviews require parsed reviews, bridge rows, and a target resolver");
  }
  const activeSourcesByAtom = new Map();
  for (const entry of bridgeEntries) {
    const pos = text(entry?.targetPartOfSpeech || entry?.source?.slice(0, 1));
    const coverage = resolveTarget(entry?.target, { partOfSpeech: pos, senseId: entry?.source });
    const pyashSequence = Array.isArray(coverage?.pyashSequence) ? coverage.pyashSequence : [];
    if (coverage?.coverageType !== "atomic" || pyashSequence.length !== 1) continue;
    const atom = text(pyashSequence[0]);
    const sources = activeSourcesByAtom.get(atom) ?? new Set();
    sources.add(text(entry.source));
    activeSourcesByAtom.set(atom, sources);
  }
  const active = new Map();
  const excludedSources = new Map();
  for (const [id, review] of reviews) {
    if (review.status !== "select") continue;
    const sources = activeSourcesByAtom.get(review.atom) ?? new Set();
    if (!sources.has(review.winnerSource) || review.excludedSources.some((source) => sources.has(source))) continue;
    active.set(id, review);
    for (const source of review.excludedSources) {
      const prior = excludedSources.get(source);
      if (prior && prior.atom !== review.atom) {
        throw invalid("one WordNet sense is excluded by multiple Pyash atoms", { source, firstAtom: prior.atom, secondAtom: review.atom });
      }
      excludedSources.set(source, { atom: review.atom, winnerSource: review.winnerSource });
    }
  }
  return { reviews: active, excludedSources };
}
