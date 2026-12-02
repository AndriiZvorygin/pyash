import { readFileSync } from "node:fs";
import pyashWords from "../pyashWords.json" with { type: "json" };
import { sentenceToPyash } from "../../beautiful.mjs";
import { parseEnglishGrammarCatalog } from "./english_grammar.mjs";
import { buildEnglishLemmaIndex, parseEnglishLemmaCatalog } from "./english_lemmas.mjs";
import { PYASH_SURFACE_FUSED_MOODS } from "./pyash_surface.mjs";
import {
  decodePhraseVliw,
  lowerPhraseVliw,
  PHRASE_CASE_WORDS,
  phraseParts
} from "../vliw/phrase.mjs";
import {
  collapseVliwCompounds,
  matchVliwCompoundSurface,
  VLIW_COMPOUND_ENTRIES
} from "../vliw/compound_dictionary.mjs";
import { compositionalGrid } from "../compositionalCases.mjs";

export const PYAC_TO_ENGLISH_PYASH_FORMAT = "pyac-to-english-pyash-v2";

const CASE_NAMES = new Map([
  ["na", "nominative"],
  ["ka", "accusative"],
  ["ti", "genitive"],
  ["te", "location"],
  ["ma", "destination"],
  ["so", "source"],
  ["yi", "dative"],
  ["wu", "vocative"],
  ["ta", "topic"],
  ["myah", "temporal"],
  ["twih", "illative"]
]);
for (const entry of pyashWords) {
  if (typeof entry?.en === "string" && entry.en.endsWith("_case_")) {
    CASE_NAMES.set(entry.pya, entry.en.replace(/_case_$/u, "").replaceAll("_", " "));
  }
}

const MOOD_WORDS = new Set(PYASH_SURFACE_FUSED_MOODS);
const ENGLISH_GRAMMAR_SURFACE_OVERRIDES = new Map([
  ["la", "that"]
]);
const PYASH_LEMMA_INDEX = buildEnglishLemmaIndex({
  atomicEntries: pyashWords,
  catalogEntries: parseEnglishLemmaCatalog(
    readFileSync(new URL("./english_lemmas.pya", import.meta.url), "utf8")
  ).entries
});
const NOMINAL_ENGLISH_SURFACES = new Map();
const nominalEnglishCandidates = new Map();
const ENGLISH_ASPECT_MARKERS = new Set();
for (const entry of PYASH_LEMMA_INDEX.entries) {
  if (entry.kind === "identity" || entry.lemma !== entry.surface || !entry.canonicalEnglish) continue;
  const candidates = nominalEnglishCandidates.get(entry.canonicalEnglish) ?? new Set();
  candidates.add(entry.surface);
  nominalEnglishCandidates.set(entry.canonicalEnglish, candidates);
}
for (const [canonicalEnglish, candidates] of nominalEnglishCandidates) {
  if (candidates.size === 1) NOMINAL_ENGLISH_SURFACES.set(canonicalEnglish, [...candidates][0]);
}
const VERB_MORPHOLOGY_MARKERS = new Set(["ki", "ra", "pfih", "ra2"]);
const ENGLISH_GRAMMAR_SURFACES = new Map();
const ENGLISH_GRAMMAR_SEQUENCE_SURFACES = [];
const ENGLISH_EXISTENTIAL_MOOD_SEQUENCES = [];
try {
  const grammarSource = readFileSync(new URL("./english_grammar.pya", import.meta.url), "utf8");
  const grammarCatalog = parseEnglishGrammarCatalog(grammarSource);
  for (const entry of grammarCatalog.entries) {
    if (entry.kind === "aspect-marker") {
      for (const pya of entry.pyashSequence) ENGLISH_ASPECT_MARKERS.add(pya);
    }
    for (const pya of entry.pyashSequence) {
      if (!ENGLISH_GRAMMAR_SURFACES.has(pya)) ENGLISH_GRAMMAR_SURFACES.set(pya, entry.surface);
    }
    if (entry.pyashSequence.length > 1 && entry.kind !== "case-marker") {
      ENGLISH_GRAMMAR_SEQUENCE_SURFACES.push({
        pya: [...entry.pyashSequence],
        surface: entry.surface,
        kind: entry.kind
      });
    }
    if (entry.kind === "existential-clause" && entry.pyashSequence.length > 1) {
      ENGLISH_EXISTENTIAL_MOOD_SEQUENCES.push({
        pya: [...entry.pyashSequence],
        surface: entry.surface
      });
    }
  }
  ENGLISH_GRAMMAR_SEQUENCE_SURFACES.sort((left, right) => right.pya.length - left.pya.length);
  ENGLISH_EXISTENTIAL_MOOD_SEQUENCES.sort((left, right) => right.pya.length - left.pya.length);
} catch {
  // The vocabulary fallback below keeps Pyac decoding available in packaged runs.
}
const ENGLISH_MOOD_GLOSSES = new Map([
  ["pcih", "do"],
  ["jwih", "may"],
  ["mwih", "may"],
  ["li", "ya"],
  ["tseh", "can"],
  ["syi7h", "there are"]
]);
const ENGLISH_NUMBER_MARKERS = new Set(["the", "a", "an", "some", "many", "several", "any", "all", "every"]);
const ENGLISH_NUMBER_SURFACES = new Set(["the", "a", "an", "some", "many", "several", "any", "all", "every"]);
const CASE_PREPOSITIONS = new Map([
  ["ti", "of"],
  ["te", "in"],
  ["ma", "to"],
  ["so", "from"],
  ["yi", "to"],
  ["ta", "on"],
  ["twih", "into"],
  ["yu", "with"],
  ["mwah", "with"],
  ["pwah", "for"],
  ["swih", "as"],
  ["ga", "via"],
  ["pwih", "from"],
  ["twah", "out of"],
  ["lwah", "through"],
  ["lwih", "off"],
  ["tweh", "until"],
  ["nweh", "within"],
  ["lweh", "to"],
  ["we", "via"],
  ["ksih", "because of"],
  ["nwah", "according to"],
  ["nyeh", "from"],
  ["sweh", "onto"],
  ["txih", "beyond"],
  ["ryoh", "through"],
  ["pxeh", "of"],
  ["pxoh", "through"],
  ["dxoh", "by"],
  ["greh", "around"],
  ["rweh", "about"],
  ["lwoh", "at"],
  ["bvah", "without"],
  ["dvah", "at"],
  ["je", "by"],
  ["gveh", "by"],
  ["vwih", "away from"],
  ["bveh", "under"],
  ["dzih", "with"],
  ["tsi7h", "before"],
  ["vyah", "as"],
  ["gvah", "beneath"],
  ["zreh", "outside"],
  ["psuh", "on"],
  ["sa7", "with"],
  ["ta7", "to"]
]);
for (const context of Object.values(compositionalGrid)) {
  for (const entry of Object.values(context)) {
    if (!entry?.axis || !entry.pya || !entry.keyword || CASE_PREPOSITIONS.has(entry.pya)) continue;
    CASE_PREPOSITIONS.set(entry.pya, entry.keyword
      .replaceAll("outof", "out of")
      .replaceAll("fromunder", "from under")
      .replaceAll("fromstate", "from state")
      .replaceAll("fromperson", "from person")
      .replaceAll("fromgroup", "from group")
      .replaceAll("fromtext", "from text")
      .replaceAll("intogroup", "into group")
      .replaceAll("accordingto", "according to")
      .replaceAll("totext", "to text"));
  }
}
const PRONOUN_FORMS = new Map([
  ["mi", { subject: "I", object: "me", possessive: "my", standalone: "mine" }],
  ["sa", { subject: "you", object: "you", possessive: "your", standalone: "yours" }],
  ["nyah", { subject: "we", object: "us", possessive: "our", standalone: "ours" }],
  ["ya", { subject: "it", object: "it", possessive: "its", standalone: "its" }],
  ["mo", { subject: "we", object: "us", possessive: "our", standalone: "ours" }]
]);
function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-pyac-translation";
  error.details = details;
  return error;
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function cleanToken(value) {
  return text(value).replace(/[.,;:!?]+$/u, "");
}

function isGrammarWord(entry) {
  return text(entry?.en).endsWith("_");
}

function englishWord(entry) {
  return text(entry?.en).replace(/_$/u, "").replaceAll("_", " ");
}

function englishGrammarWord(value) {
  const word = text(value).replace(/_$/u, "").replaceAll("_", " ");
  if (word === "adjective") return "adj";
  if (word === "hodiernal tense") return "today";
  return word;
}

function englishGrammarSurface(pya, value) {
  return ENGLISH_GRAMMAR_SURFACE_OVERRIDES.get(pya)
    ?? ENGLISH_GRAMMAR_SURFACES.get(pya)
    ?? englishGrammarWord(value);
}

function buildInventory(entries = pyashWords) {
  const roots = new Map();
  const grammar = new Map();
  for (const entry of entries) {
    const pya = text(entry?.pya);
    if (!pya) continue;
    const target = isGrammarWord(entry) ? grammar : roots;
    if (!target.has(pya)) target.set(pya, []);
    target.get(pya).push(entry);
  }
  return { roots, grammar };
}

function grammarPart(pya, entries) {
  const entry = entries?.[0];
  const english = englishGrammarWord(entry?.en);
  const caseName = CASE_NAMES.get(pya);
  return {
    pya,
    kind: caseName ? "case" : MOOD_WORDS.has(pya) ? "mood" : "grammar",
    english: caseName ?? english,
    pyash: pya
  };
}

function rootPart(pya, entries, glosses) {
  const override = glosses.get(pya);
  const entry = entries?.[0];
  return {
    pya,
    kind: "root",
    english: override ?? (englishWord(entry) || pya),
    pyash: pya
  };
}

function segmentGrammar(value, grammar, memo = new Map()) {
  if (!value) return [];
  if (memo.has(value)) return memo.get(value);
  const options = [...grammar.keys()]
    .filter((pya) => value.startsWith(pya))
    .sort((left, right) => right.length - left.length);
  for (const pya of options) {
    const remainder = value.slice(pya.length);
    if (!remainder) {
      const result = [pya];
      memo.set(value, result);
      return result;
    }
    const rest = segmentGrammar(remainder, grammar, memo);
    if (rest.length > 0) {
      const result = [pya, ...rest];
      memo.set(value, result);
      return result;
    }
  }
  memo.set(value, []);
  return [];
}

function segmentToken(token, inventory) {
  const value = cleanToken(token);
  if (!value) throw invalid("Pyac input contains an empty token");
  const compound = matchVliwCompoundSurface(value, VLIW_COMPOUND_ENTRIES);
  if (compound) {
    const suffixes = segmentGrammar(compound.remainder, inventory.grammar);
    if (!compound.remainder || suffixes.length > 0) {
      return [...compound.pyashSequence, ...suffixes];
    }
  }
  const rootOptions = [...new Set([...inventory.roots.keys(), ...inventory.grammar.keys()])]
    .filter((pya) => value.startsWith(pya))
    .sort((left, right) => right.length - left.length);
  for (const root of rootOptions) {
    const remainder = value.slice(root.length);
    if (!remainder) return [root];
    const suffixes = segmentGrammar(remainder, inventory.grammar);
    if (suffixes.length > 0) return [root, ...suffixes];
  }
  if (inventory.grammar.has(value)) return [value];
  throw invalid("Pyac token cannot be segmented from the vocabulary", { token: value });
}

function decodeToken(token, inventory, glosses) {
  const pyaParts = segmentToken(token, inventory);
  return {
    surface: cleanToken(token),
    parts: pyaParts.map((pya) => inventory.grammar.has(pya)
      ? grammarPart(pya, inventory.grammar.get(pya))
      : rootPart(pya, inventory.roots.get(pya), glosses))
  };
}

function splitSentence(source) {
  if (typeof source !== "string") throw invalid("Pyac source must be text");
  return source
    .normalize("NFC")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function moodPart(parts) {
  const last = parts.at(-1);
  return last?.kind === "mood" ? last : null;
}

function structuralSentence(tokens, decoded) {
  const parts = phraseParts(decoded);
  if (parts.phrases.length === 0 && parts.trailing.length === 0) {
    throw invalid("Pyac sentence requires a subject and verb");
  }
  const subjectPhrase = selectSubjectPhrase(parts);
  const verbParts = parts.trailing;
  const object = parts.phrases
    .filter((phrase) => phrase !== subjectPhrase)
    .flatMap((phrase) => phrase.tokens.map((part) => part.pya))
    .join(" ");
  const subject = subjectPhrase
    ? subjectPhrase.tokens.map((part) => part.pya).join(" ")
    : "sa";
  const sentence = {
    mood: parts.mood ?? "ya",
    su: { name: subject },
    be: verbParts.map((part) => part.pya).join(" ")
  };
  if (object) sentence.ob = { name: object };
  return sentence;
}

function selectSubjectPhrase(parts) {
  return parts.phrases.find((phrase) => phrase.case === "na")
    ?? (isImperative(parts.mood) ? null : parts.phrases[0] ?? null);
}

function isImperative(mood) {
  return mood === "pcih" || mood === "di" || mood === "ru";
}

function isPronoun(part) {
  return PRONOUN_FORMS.has(part.pya);
}

function pronounForm(part, role) {
  return PRONOUN_FORMS.get(part.pya)?.[role] ?? part.english;
}

function grammarSequenceSurface(parts, index) {
  for (const entry of ENGLISH_GRAMMAR_SEQUENCE_SURFACES) {
    const candidate = parts.slice(index, index + entry.pya.length);
    if (candidate.length !== entry.pya.length) continue;
    if (!candidate.every((part, offset) => (
      (part.kind === "grammar" || part.kind === "case" || isPronoun(part))
      && part.pya === entry.pya[offset]
    ))) continue;
    return entry;
  }
  return null;
}

function composedExistentialMood(decoded) {
  const tokens = decoded.tokens.map((token) => token.pya);
  return ENGLISH_EXISTENTIAL_MOOD_SEQUENCES.find(({ pya }) => (
    pya.length <= tokens.length
      && pya.every((token, index) => tokens[tokens.length - pya.length + index] === token)
  )) ?? null;
}

function composedExistentialSubject(parts, glosses) {
  const subjectPhrase = selectSubjectPhrase(parts);
  if (!subjectPhrase) return "";
  const sharedHeadList = renderSharedHeadPhraseList(parts, glosses, subjectPhrase);
  if (sharedHeadList) return sharedHeadList;
  return renderPhrase(
    subjectPhrase.tokens.map((token) => decodedPart(token, glosses)),
    { subject: true }
  );
}

function renderSharedHeadPhraseList(parts, glosses, headPhrase) {
  const headIndex = parts.phrases.indexOf(headPhrase);
  if (headIndex < 2 || !["na", "ka"].includes(headPhrase.case)) return "";
  const groups = [];
  for (const phrase of parts.phrases.slice(0, headIndex)) {
    let firstContentToken = 0;
    while (["ba", "wa"].includes(phrase.tokens[firstContentToken]?.pya)) {
      firstContentToken += 1;
    }
    const connector = firstContentToken > 0
      ? phrase.tokens[firstContentToken - 1].pya
      : null;
    if (groups.length === 0 || connector) {
      groups.push({
        connector: groups.length === 0 ? null : connector,
        tokens: phrase.tokens.slice(firstContentToken)
      });
      continue;
    }
    groups.at(-1).tokens.push(...phrase.tokens);
  }
  if (groups.length < 2) return "";
  if (!parts.phrases.slice(0, headIndex).some((phrase) => (
    phrase.case && !["na", "ka"].includes(phrase.case)
  ))) return "";
  const targetTexts = groups.map((group) => {
    const memberParts = group.tokens.map((token) => {
      const part = decodedPart(token, glosses);
      return part.pya === "fyif" ? { ...part, english: "self" } : part;
    });
    return renderPhrase(memberParts);
  }).filter(Boolean);
  const head = renderPhrase(headPhrase.tokens.map((token) => decodedPart(token, glosses)), {
    subject: headPhrase.case === "na"
  });
  if (!head || targetTexts.length !== groups.length) return "";
  const connectors = groups.slice(1).map((group) => group.connector === "wa" ? "and" : "or");
  const coordinatedTargets = connectors.length > 1
      && connectors.every((connector) => connector === connectors[0])
    ? `${targetTexts.slice(0, -1).join(", ")}, ${connectors[0]} ${targetTexts.at(-1)}`
    : targetTexts.slice(1).reduce(
      (result, target, index) => `${result} ${connectors[index]} ${target}`,
      targetTexts[0]
    );
  return `${head} ${coordinatedTargets}`;
}

function renderCasePrepositions(parts, words, { vocativeMarker = false } = {}) {
  if (!words) return [];
  const caseNames = parts.filter((part) => part.kind === "case").map((part) => part.pya);
  const prepositions = [];
  for (const caseName of [...caseNames].reverse()) {
    if (caseName === "myah" && (words === "today" || words === "forever")) continue;
    if (caseName === "wu") {
      if (vocativeMarker) prepositions.push("O");
      continue;
    }
    if (caseName === "na" || caseName === "ka") continue;
    const preposition = CASE_PREPOSITIONS.get(caseName)
      ?? CASE_NAMES.get(caseName) ?? "";
    if (preposition) prepositions.push(preposition);
  }
  return prepositions;
}

function rootEnglish(part) {
  const word = part.english.replace(/_$/u, "");
  return word === "hodiernal_tense" ? "today" : word;
}

function nominalEnglishForRoot(part) {
  return NOMINAL_ENGLISH_SURFACES.get(rootEnglish(part)) ?? "";
}

function lemmaSurfaceForPhrase(parts, index) {
  const root = parts[index];
  if (root?.kind !== "root") return null;
  let end = index + 1;
  let best = PYASH_LEMMA_INDEX.preferredSurfaceForSequence([root.pya]);
  let bestEnd = index + 1;
  while (end < parts.length && parts[end]?.kind === "grammar") {
    const candidate = PYASH_LEMMA_INDEX.preferredSurfaceForSequence(
      parts.slice(index, end + 1).map((part) => part.pya)
    );
    if (candidate) {
      best = candidate;
      bestEnd = end + 1;
    }
    end += 1;
  }
  return best ? { surface: best, end: bestEnd } : null;
}

function lemmaEntry(surface) {
  return PYASH_LEMMA_INDEX.resolve(surface);
}

function regularPast(lemma) {
  if (lemma.endsWith("e")) return `${lemma}d`;
  if (/[^aeiou]y$/u.test(lemma)) return `${lemma.slice(0, -1)}ied`;
  return `${lemma}ed`;
}

function pastParticiple(lemma) {
  const irregular = new Map([
    ["be", "been"],
    ["bring", "brought"],
    ["choose", "chosen"],
    ["come", "come"],
    ["do", "done"],
    ["drive", "driven"],
    ["drink", "drunk"],
    ["eat", "eaten"],
    ["find", "found"],
    ["forgive", "forgiven"],
    ["get", "gotten"],
    ["give", "given"],
    ["go", "gone"],
    ["know", "known"],
    ["make", "made"],
    ["see", "seen"],
    ["speak", "spoken"],
    ["take", "taken"],
    ["think", "thought"],
    ["write", "written"]
  ]);
  return irregular.get(lemma) ?? regularPast(lemma);
}

function regularProgressive(lemma) {
  if (lemma.endsWith("ie")) return `${lemma.slice(0, -2)}ying`;
  if (lemma.endsWith("e") && !["be", "see"].includes(lemma)) return `${lemma.slice(0, -1)}ing`;
  return `${lemma}ing`;
}

function regularThirdPerson(lemma) {
  if (/[sxz]$/u.test(lemma) || /(?:ch|sh|o)$/u.test(lemma)) return `${lemma}es`;
  if (/[^aeiou]y$/u.test(lemma)) return `${lemma.slice(0, -1)}ies`;
  return `${lemma}s`;
}

function inflectVerb(parts, { thirdPerson = false, includeAspectSurface = true } = {}) {
  parts = collapseVliwCompounds(parts);
  const root = parts.find((part) => part.kind === "root");
  if (!root) return "something";
  const surface = rootEnglish(root);
  const entry = lemmaEntry(surface);
  const lemma = entry?.lemma ?? surface;
  const markers = new Set(parts.filter((part) => part.kind === "grammar").map((part) => part.pya));
  let verb;
  if (markers.has("ki")) {
    verb = new Map([
      ["walk", "walked"],
      ["give", "gave"],
      ["bring", "brought"],
      ["come", "came"],
      ["forgive", "forgave"]
    ]).get(lemma) ?? regularPast(lemma);
  } else if (markers.has("pyoh")) {
    const hasVerbLemma = entry
      && ["inflectional", "irregular"].includes(entry.kind)
      && entry.lemma !== surface;
    verb = hasVerbLemma ? pastParticiple(lemma) : surface;
  } else if (markers.has("pfih")) {
    verb = regularProgressive(lemma);
  } else if (markers.has("ra") && thirdPerson) {
    verb = regularThirdPerson(lemma);
  } else if (markers.has("ra")) {
    verb = lemma;
  } else {
    verb = entry?.kind === "irregular" || entry?.morphology?.kind === "finite-past"
      ? surface
      : lemma;
  }
  if (!includeAspectSurface) return verb;
  const aspects = [...markers]
    .filter((marker) => ENGLISH_ASPECT_MARKERS.has(marker))
    .map((marker) => englishGrammarSurface(marker))
    .filter(Boolean);
  return [...new Set([...aspects, verb])].join(" ");
}

function isLexicalPart(part) {
  return part.kind === "root" || isPronoun(part);
}

function isRelativeClauseParts(parts) {
  return parts.some((part) => part.pya === "la")
    || (parts[0]?.pya === "pcah" && parts.some((part) => part.pya === "ba"));
}

function isEnglishNumberPart(part) {
  return part.kind === "grammar"
    && ENGLISH_NUMBER_SURFACES.has(englishGrammarSurface(part.pya, part.english));
}

function precedingGenitivePhrase(parts, subjectPhrase) {
  const subjectIndex = parts.phrases.indexOf(subjectPhrase);
  if (subjectIndex <= 0) return [];
  const preceding = parts.phrases[subjectIndex - 1];
  return preceding?.case === "ti" ? [preceding] : [];
}

function renderHeadFinalGenitivePhrase(subjectParts, modifierPhrases, glosses) {
  if (!subjectParts?.length || modifierPhrases.length === 0) return "";
  const numberParts = subjectParts.filter(isEnglishNumberPart);
  const headParts = subjectParts.filter((part) => !isEnglishNumberPart(part) && part.kind !== "case");
  const pluralQuantifier = numberParts.some((part) => ["po", "tl6h", "wi"].includes(part.pya));
  if (pluralQuantifier && !headParts.some((part) => part.pya === "pu")) {
    headParts.push({ pya: "pu", kind: "grammar", english: "plural_number_" });
  }
  const head = renderPhrase(headParts, { subject: true });
  if (!head) return "";
  const modifiers = modifierPhrases.map((phrase) => {
    const modifierParts = phrase.tokens
      .map((token) => decodedPart(token, glosses))
      .filter((part) => part.kind !== "case");
    return renderPhrase(modifierParts);
  }).filter(Boolean);
  if (modifiers.length === 0) return "";
  const numbers = numberParts
    .map((part) => englishGrammarSurface(part.pya, part.english))
    .filter(Boolean);
  return [...numbers, head, "of", ...modifiers].join(" ");
}

function renderHeadFinalGenitiveArgument(parts, glosses) {
  const caseIndex = parts.findLastIndex((part) => part.pya === "ka");
  const genitiveIndex = parts.findLastIndex((part, index) => (
    part.pya === "ti" && index < caseIndex
  ));
  if (caseIndex < 0 || genitiveIndex <= 0 || genitiveIndex >= caseIndex - 1) return "";
  const dependent = renderPhrase(parts.slice(0, genitiveIndex));
  const head = renderPhrase(parts.slice(genitiveIndex + 1, caseIndex + 1));
  if (!dependent || !head) return "";
  return `${head} of ${dependent}`;
}

function precedingGenitiveArgumentPhrase(phrases, phrase) {
  const index = phrases.indexOf(phrase);
  if (index <= 0) return null;
  const preceding = phrases[index - 1];
  return preceding?.case === "ti" ? preceding : null;
}

function renderRelativeGenitive(parts) {
  const genitiveIndex = parts.findLastIndex((part) => part.pya === "ti");
  if (genitiveIndex < 0) return renderPhrase(parts);
  const nominal = parts.slice(0, genitiveIndex);
  const numberIndex = nominal.findLastIndex(isEnglishNumberPart);
  const splitIndex = numberIndex >= 0
    ? nominal.findIndex((part, index) => index > numberIndex && isLexicalPart(part))
    : nominal.findLastIndex(isLexicalPart);
  if (splitIndex <= 0 || splitIndex >= nominal.length) return renderPhrase(nominal);
  const head = renderPhrase(nominal.slice(0, splitIndex));
  const dependent = renderPhrase(nominal.slice(splitIndex));
  return [head, "of", dependent].filter(Boolean).join(" ");
}

function renderRelativeAgent(parts) {
  const agentiveIndex = parts.findLastIndex((part) => part.pya === "je");
  const nominal = agentiveIndex >= 0 ? parts.slice(0, agentiveIndex) : parts;
  const rendered = renderRelativeGenitive(nominal);
  if (!rendered) return "";
  return agentiveIndex >= 0 ? `by ${rendered}` : rendered;
}

function renderPhrase(parts, { subject = false, standalone = false, vocativeMarker = false } = {}) {
  const explicitRelativeIndex = parts.findIndex((part) => part.pya === "la");
  const connectorRelative = explicitRelativeIndex < 0
    && parts[0]?.pya === "pcah"
    && parts.some((part) => part.pya === "ba");
  const relativeIndex = explicitRelativeIndex >= 0 ? explicitRelativeIndex : connectorRelative ? 0 : -1;
  if (relativeIndex >= 0) {
    const relativePrefix = connectorRelative ? [] : parts.slice(0, relativeIndex);
    const prefix = relativePrefix.length === 1 && relativePrefix[0].pya === "pcah"
      ? ""
      : renderPhrase(relativePrefix, { subject, standalone, vocativeMarker });
    const relativeBody = connectorRelative
      ? parts.slice(1, parts.findIndex((part) => part.pya === "ba"))
      : parts.slice(relativeIndex + 1);
    const passiveIndex = relativeBody.findIndex((part) => part.pya === "pyoh");
    const actionIndex = passiveIndex >= 0
      ? relativeBody.slice(0, passiveIndex).findLastIndex(isLexicalPart)
      : -1;
    if (passiveIndex >= 0 && actionIndex >= 0) {
      const action = relativeBody.slice(actionIndex, passiveIndex);
      const agent = renderRelativeAgent(relativeBody.slice(0, actionIndex));
      const moodPart = relativeBody.slice(passiveIndex + 1).find((part) => MOOD_WORDS.has(part.pya));
      const mood = moodPart
        ? ENGLISH_MOOD_GLOSSES.get(moodPart.pya) ?? moodPart.english
        : "";
      const frequentative = relativeBody.slice(passiveIndex + 1).some((part) => part.pya === "ra2");
      return [prefix, ["that", mood, frequentative ? "often" : "", "be", inflectVerb(action), agent]
        .filter(Boolean)
        .join(" ")]
        .filter(Boolean)
        .join(" ");
    }
    const verbStart = relativeBody.findIndex((part) => part.kind === "root");
    if (verbStart >= 0) {
      const absoluteVerbStart = relativeIndex + 1 + verbStart;
      let verbEnd = absoluteVerbStart + 1;
      while (verbEnd < parts.length && VERB_MORPHOLOGY_MARKERS.has(parts[verbEnd].pya)) verbEnd += 1;
      const verb = inflectVerb(parts.slice(absoluteVerbStart, verbEnd), { thirdPerson: true });
      const remainderParts = parts.slice(verbEnd);
      const objectCaseIndex = remainderParts.findIndex((part) => part.pya === "ka");
      const remainder = objectCaseIndex >= 0
        ? [
          renderPhrase(remainderParts.slice(0, objectCaseIndex + 1), { standalone, vocativeMarker }),
          renderPhrase(remainderParts.slice(objectCaseIndex + 1), { standalone, vocativeMarker })
        ].filter(Boolean).join(" ")
        : renderPhrase(remainderParts, { standalone, vocativeMarker });
      return [prefix, "that", verb, remainder].filter(Boolean).join(" ");
    }
  }
  parts = collapseVliwCompounds(parts);
  const words = [];
  const consumedCaseIndexes = new Set();
  const hasNominalCase = parts.some((part) => part.kind === "case");
  let possessive = false;
  let possessivePya = null;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const grammarSequence = grammarSequenceSurface(parts, index);
    if (grammarSequence) {
      if (ENGLISH_NUMBER_MARKERS.has(grammarSequence.surface)) words.unshift(grammarSequence.surface);
      else words.push(grammarSequence.surface);
      grammarSequence.pya.forEach((_, offset) => {
        if (parts[index + offset]?.kind === "case") consumedCaseIndexes.add(index + offset);
      });
      index += grammarSequence.pya.length - 1;
      continue;
    }
    if (part.kind === "root" || isPronoun(part)) {
      const adjective = parts[index + 1]?.pya === "ci";
      const selfReferent = part.pya === "fyif" && part.english === "self";
      const lemmaSurface = isPronoun(part) || selfReferent ? null : lemmaSurfaceForPhrase(parts, index);
      const nominalSurface = hasNominalCase && !adjective
        ? nominalEnglishForRoot(part)
        : "";
      let word = part.glossOverride
        ? part.english
        : part.pya === "dlat" && adjective
          ? "daily"
          : selfReferent
            ? "self"
            : nominalSurface || lemmaSurface?.surface || rootEnglish(part);
      if (!part.glossOverride && isPronoun(part)) {
        word = pronounForm(part, subject ? "subject" : "object");
      }
      if (possessive) {
        const owner = PRONOUN_FORMS.get(possessivePya);
        const ownerWord = owner?.possessive ?? `${words.at(-1)}'s`;
        words.splice(-1, 1, ownerWord);
        possessive = false;
        possessivePya = null;
      }
      words.push(word);
      if (adjective) index += 1;
      else if (lemmaSurface) index = lemmaSurface.end - 1;
      continue;
    }
    if (part.pya === "ye") {
      possessive = true;
      possessivePya = words.length > 0 ? parts[index - 1]?.pya : null;
      continue;
    }
    if (part.pya === "fyoh" && words.length > 0) {
      words[words.length - 1] = `self-${words.at(-1)}`;
      continue;
    }
    if (part.pya === "gi") continue;
    if (part.pya === "pu" && words.length > 0) {
      words[words.length - 1] = words.at(-1).endsWith("s") ? words.at(-1) : `${words.at(-1)}s`;
      continue;
    }
    if (part.kind === "case") {
      continue;
    }
    if (part.pya === "no" || part.pya === "pyuh") {
      continue;
    }
    if (part.kind === "grammar" && part.english) {
      if (ENGLISH_NUMBER_MARKERS.has(part.english)) words.unshift(part.english);
      else words.push(part.english);
    }
  }
  if (possessive && words.length > 0) {
    const owner = PRONOUN_FORMS.get(possessivePya);
    words[words.length - 1] = owner
      ? standalone ? owner.standalone : owner.possessive
      : `${words.at(-1)}'s`;
  }
  const rendered = words.join(" ");
  const caseParts = parts.filter((part, index) => (
    part.kind === "case" && !consumedCaseIndexes.has(index)
  ));
  const trailingComparison = caseParts.length > 1 && caseParts.at(-1)?.pya === "swih";
  const prepositionParts = trailingComparison
    ? parts.filter((part, index) => part.pya !== "swih" && !consumedCaseIndexes.has(index))
    : parts.filter((part, index) => !consumedCaseIndexes.has(index));
  const prepositions = renderCasePrepositions(prepositionParts, rendered, { vocativeMarker });
  const conjunction = words[0] === "and" || words[0] === "also" ? words.shift() : "";
  const content = words.join(" ");
  return [conjunction, ...prepositions, content, trailingComparison ? "as" : ""]
    .filter(Boolean)
    .join(" ");
}

function finishEnglishPyash(mood, body) {
  return `${[mood, body].filter(Boolean).join(" ")}.`;
}

function decodedPart(token, glosses) {
  const grammar = token.en.endsWith("_");
  const glossOverride = glosses.has(token.pya);
  return {
    pya: token.pya,
    kind: PHRASE_CASE_WORDS.has(token.pya)
      ? "case"
      : grammar ? "grammar" : "root",
    english: glossOverride ? glosses.get(token.pya) : (grammar
      ? englishGrammarSurface(token.pya, token.en)
      : token.en.replace(/_$/u, "")),
    glossOverride
  };
}

export function renderEnglishPyash(sentence, tokens, decoded, glosses = new Map()) {
  const parts = phraseParts(decoded);
  const existential = composedExistentialMood(decoded);
  if (existential) {
    const subject = composedExistentialSubject(parts, glosses);
    return finishEnglishPyash(existential.surface, subject ? `su ${subject}` : "");
  }
  const sourceMood = sentence.mood;
  const mood = ENGLISH_MOOD_GLOSSES.get(sourceMood) ?? sourceMood;
  if (parts.phrases.length === 0) {
    const standalone = renderPhrase(parts.trailing.map((token) => decodedPart(token, glosses)), { standalone: true });
    return finishEnglishPyash(mood, standalone);
  }
  const subjectPhrase = selectSubjectPhrase(parts);
  const sharedHeadList = subjectPhrase
    ? renderSharedHeadPhraseList(parts, glosses, subjectPhrase)
    : "";
  const zeroVerb = parts.trailing.length === 0 && Boolean(subjectPhrase);
  const nominalPredicate = parts.trailing.some((part) => ["ye", "sa", "mi", "nyah", "ya"].includes(part.pya))
    && !parts.trailing.some((part) => part.kind === "root");
  const genitiveSubjectPhrases = !nominalPredicate
    ? precedingGenitivePhrase(parts, subjectPhrase)
    : [];
  const headFinalSubject = genitiveSubjectPhrases.length > 0
    ? renderHeadFinalGenitivePhrase(
      subjectPhrase.tokens.map((token) => decodedPart(token, glosses)),
      genitiveSubjectPhrases,
      glosses
    )
    : "";
  const subject = nominalPredicate
    ? renderPhrase(parts.trailing.map((token) => decodedPart(token, glosses)), { standalone: true })
    : isImperative(sourceMood) && !subjectPhrase
      ? "you"
      : sharedHeadList || headFinalSubject || renderPhrase(
        subjectPhrase.tokens.map((token) => decodedPart(token, glosses)),
        { subject: true }
      );
  const vocativePhrases = parts.phrases.filter((phrase) => phrase.case === "wu");
  const addressPhrases = vocativePhrases.length > 0
    ? parts.phrases.filter((phrase) => {
      const phraseIndex = parts.phrases.indexOf(phrase);
      const subjectIndex = parts.phrases.indexOf(subjectPhrase);
      return phraseIndex < subjectIndex && ["wu", "te"].includes(phrase.case);
    })
    : [];
  const argumentPhrases = nominalPredicate
    ? parts.phrases
    : parts.phrases.filter((phrase) => (
      phrase !== subjectPhrase
        && !addressPhrases.includes(phrase)
        && !genitiveSubjectPhrases.includes(phrase)
    ));
  // The encoded phrase is postpositional: its dependent clause precedes the
  // parent phrase. English-Pyash is prepositional/SVO, so render the complete
  // parent arguments first and keep the dependent clause attached afterward.
  const relativeArguments = argumentPhrases.filter((phrase) => (
    isRelativeClauseParts(phrase.tokens)
  ));
  const relativeArgument = relativeArguments.length === 1 ? relativeArguments[0] : null;
  const relativeArgumentIndex = relativeArgument
    ? argumentPhrases.indexOf(relativeArgument)
    : -1;
  const genitiveObjectArguments = new Set(
    argumentPhrases
      .map((phrase) => precedingGenitiveArgumentPhrase(argumentPhrases, phrase))
      .filter(Boolean)
  );
  const ordinaryArguments = argumentPhrases.filter((phrase) => (
    !isRelativeClauseParts(phrase.tokens)
      && !genitiveObjectArguments.has(phrase)
  ));
  const orderedArguments = relativeArgumentIndex > 0
    ? [
      ...argumentPhrases
        .slice(0, relativeArgumentIndex)
        .filter((phrase) => !genitiveObjectArguments.has(phrase)),
      relativeArgument,
      ...argumentPhrases
        .slice(relativeArgumentIndex + 1)
        .filter((phrase) => !genitiveObjectArguments.has(phrase))
    ]
    : [...ordinaryArguments, ...relativeArguments];
  const objectParts = orderedArguments.flatMap((phrase) => {
    const phraseParts = phrase.tokens.map((token) => decodedPart(token, glosses));
    const genitiveModifier = precedingGenitiveArgumentPhrase(argumentPhrases, phrase);
    const content = genitiveModifier
      ? renderHeadFinalGenitivePhrase(phraseParts, [genitiveModifier], glosses)
      : renderHeadFinalGenitiveArgument(phraseParts, glosses)
      || renderPhrase(phraseParts, { vocativeMarker: true });
    if (!content) return [];
    return phrase.case === "ka" ? ["ob", content] : [content];
  });
  const verbParts = parts.trailing.map((token) => decodedPart(token, glosses))
    .filter((part) => part.kind !== "mood");
  const aspectSurface = [...new Set(verbParts
    .filter((part) => part.kind === "grammar" && ENGLISH_ASPECT_MARKERS.has(part.pya))
    .map((part) => englishGrammarSurface(part.pya, part.english))
    .filter(Boolean))].join(" ");
  const verb = nominalPredicate
    ? "is"
    : inflectVerb(verbParts, { includeAspectSurface: false });
  const negative = decoded.tokens.some((token) => token.pya === "no");
  const renderedVerb = negative ? `not ${verb}` : verb;
  const rendered = zeroVerb
    ? ["su", subject]
    : ["su", subject, "be", renderedVerb];
  if (objectParts.length > 0) rendered.push(...objectParts.flatMap((part) => part.split(/\s+/u)));
  const body = addressPhrases.length === 0
    ? rendered.join(" ")
    : `${addressPhrases
      .map((phrase) => renderPhrase(
        phrase.tokens.map((token) => decodedPart(token, glosses)),
        { vocativeMarker: true }
      ))
      .filter(Boolean)
      .join(" ")}, ${rendered.join(" ")}`;
  return finishEnglishPyash([mood, aspectSurface].filter(Boolean).join(" "), body);
}

function renderEnglish(sentence, tokens, decoded, glosses) {
  const decodedParts = phraseParts(decoded);
  const existential = composedExistentialMood(decoded);
  if (existential) {
    const subject = composedExistentialSubject(decodedParts, glosses);
    const rendered = [existential.surface, subject].filter(Boolean).join(" ");
    return `${rendered[0].toUpperCase()}${rendered.slice(1)}.`;
  }
  if (decodedParts.phrases.length === 0) {
    const standalone = renderPhrase(decodedParts.trailing.map((token) => decodedPart(token, glosses)), { standalone: true });
    return `${standalone[0].toUpperCase()}${standalone.slice(1)}.`;
  }
  const subjectPhrase = selectSubjectPhrase(decodedParts);
  const sharedHeadList = subjectPhrase
    ? renderSharedHeadPhraseList(decodedParts, glosses, subjectPhrase)
    : "";
  const nominalPredicate = decodedParts.trailing.some((part) => ["ye", "sa", "mi", "nyah", "ya"].includes(part.pya))
    && !decodedParts.trailing.some((part) => part.kind === "root");
  const implicitImperative = isImperative(decodedParts.mood) && !subjectPhrase;
  const genitiveSubjectPhrases = !nominalPredicate
    ? precedingGenitivePhrase(decodedParts, subjectPhrase)
    : [];
  const headFinalSubject = genitiveSubjectPhrases.length > 0
    ? renderHeadFinalGenitivePhrase(
      subjectPhrase.tokens.map((token) => decodedPart(token, glosses)),
      genitiveSubjectPhrases,
      glosses
    )
    : "";
  const subject = nominalPredicate
    ? renderPhrase(decodedParts.trailing.map((token) => decodedPart(token, glosses)), { standalone: true })
    : implicitImperative
      ? ""
      : sharedHeadList || headFinalSubject || renderPhrase(
        subjectPhrase.tokens.map((token) => decodedPart(token, glosses)),
        { subject: true }
      );
  const vocativePhrases = decodedParts.phrases.filter((phrase) => phrase.case === "wu");
  const addressPhrases = vocativePhrases.length > 0
    ? decodedParts.phrases.filter((phrase) => {
      const phraseIndex = decodedParts.phrases.indexOf(phrase);
      const subjectIndex = decodedParts.phrases.indexOf(subjectPhrase);
      return phraseIndex < subjectIndex && ["wu", "te"].includes(phrase.case);
    })
    : [];
  const objectArguments = nominalPredicate
    ? decodedParts.phrases
    : decodedParts.phrases.filter((phrase) => (
      phrase !== subjectPhrase
        && !addressPhrases.includes(phrase)
        && !genitiveSubjectPhrases.includes(phrase)
    ));
  const genitiveObjectArguments = new Set(
    objectArguments
      .map((phrase) => precedingGenitiveArgumentPhrase(objectArguments, phrase))
      .filter(Boolean)
  );
  const objectText = objectArguments
    .filter((phrase) => !genitiveObjectArguments.has(phrase))
    .map((phrase) => {
      const phraseParts = phrase.tokens
        .filter((token) => token.pya !== "pcah")
        .map((token) => decodedPart(token, glosses));
      const genitiveModifier = precedingGenitiveArgumentPhrase(objectArguments, phrase);
      return genitiveModifier
        ? renderHeadFinalGenitivePhrase(phraseParts, [genitiveModifier], glosses)
        : renderHeadFinalGenitiveArgument(phraseParts, glosses)
        || renderPhrase(phraseParts);
    })
    .filter(Boolean)
    .join(" ");
  let verb = decodedParts.mood === "syi7h"
    ? ""
    : nominalPredicate
      ? "is"
      : inflectVerb(decodedParts.trailing.map((token) => decodedPart(token, glosses))
      .filter((part) => part.kind !== "mood"));
  const passive = decodedParts.trailing.some((part) => part.pya === "pyoh");
  if (passive || verb === "done") verb = `be ${verb}`;
  if (decoded.tokens?.some((token) => token.pya === "no")) verb = `do not ${verb}`;
  if (decoded.tokens?.some((token) => token.pya === "pcah")) verb = `also ${verb}`;
  let result = [subject, verb, objectText].filter(Boolean).join(" ") + ".";
  if (["jwih", "mwih"].includes(decodedParts.mood)) result = `may ${result}`;
  if (addressPhrases.length > 0) {
    const address = addressPhrases
      .map((phrase) => renderPhrase(phrase.tokens.map((token) => decodedPart(token, glosses))))
      .filter(Boolean)
      .join(" ");
    result = `${address}, ${result}`;
  }
  if (decoded.tokens?.some((token) => token.pya === "pyuh")) result = `but ${result}`;
  return `${result[0].toUpperCase()}${result.slice(1)}`;
}

export function buildPyacDecoder({ entries = pyashWords, glosses = {} } = {}) {
  const inventory = buildInventory(entries);
  const mergedGlosses = new Map([
    ...Object.entries(glosses).map(([key, value]) => [key, text(value)])
  ]);
  return {
    decode(source) {
      const tokens = cleanToken(source).split(/\s+/u).filter(Boolean)
        .map((token) => decodeToken(token, inventory, mergedGlosses));
      const lowered = lowerPhraseVliw({ tokens: tokens.flatMap((token) => token.parts.map((part) => part.pyash)) });
      const decoded = decodePhraseVliw(lowered.vectors);
      const sentence = structuralSentence(tokens, decoded);
      const pyash = renderEnglishPyash(sentence, tokens, decoded, mergedGlosses);
      return {
        format: PYAC_TO_ENGLISH_PYASH_FORMAT,
        source: text(source),
        tokens,
        sentence,
        vliw: decoded,
        pyash,
        englishPyash: pyash,
        structural: sentenceToPyash(sentence),
        english: renderEnglish(sentence, tokens, decoded, mergedGlosses)
      };
    }
  };
}

export function renderEnglishFromVliw(input, { glosses = {} } = {}) {
  const decoded = input?.vectors ? decodePhraseVliw(input.vectors) : decodePhraseVliw(input);
  const mergedGlosses = new Map([
    ...Object.entries(glosses).map(([key, value]) => [key, text(value)])
  ]);
  const sentence = structuralSentence([], decoded);
  return {
    sentence,
    englishPyash: renderEnglishPyash(sentence, [], decoded, mergedGlosses),
    english: renderEnglish(sentence, [], decoded, mergedGlosses)
  };
}

export function decodePyacSentence(source, options = {}) {
  return buildPyacDecoder(options).decode(source);
}

export function translatePyacToEnglishPyash(source, options = {}) {
  const decoder = buildPyacDecoder(options);
  const records = splitSentence(source).map((line) => decoder.decode(line));
  return {
    format: PYAC_TO_ENGLISH_PYASH_FORMAT,
    source,
    records,
    pyash: records.map((record) => record.pyash).join("\n"),
    englishPyash: records.map((record) => record.englishPyash).join("\n"),
    structural: records.map((record) => record.structural).join("\n"),
    english: records.map((record) => record.english).join("\n")
  };
}
