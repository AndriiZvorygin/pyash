import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const PYAC_SOURCE_FILES = Object.freeze([
  "tlut_tyas_01.pya",
  "tlut_tyas_02.pya",
  "tlut_tyas_03.pya",
  "tlut_tyas_04.pya"
]);
const ATOM_HEADER = ["na", "tlat", "kwon", "ksuh"];
const ENGLISH_ROW_PREFIX = "zi.kyit.en.kyit.zi swih zi.kyit.";
const LEXICAL_ROW_PREFIX = /^zi\.kyit\.([a-z][a-z0-9-]*)\.kyit\.zi swih zi\.kyit\./u;
const SOURCE_ROW_PREFIX = /^zi\.kyit\.([a-z0-9-]+)\.kyit\.zi swih /u;
const NUMBER_DIGITS = Object.freeze({
  zron: "0",
  hyik: "1",
  tyut: "2",
  tyin: "3",
  ksas: "4",
  hfak: "5",
  hlis: "6",
  hsip: "7",
  hwap: "8",
  twun: "9"
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function unique(values) {
  return [...new Set(values.map(text).filter(Boolean))];
}

function atomHeader(line) {
  const tokens = line.trim().split(/\s+/u).filter(Boolean);
  if (tokens.length <= ATOM_HEADER.length) return "";
  const suffix = tokens.slice(-ATOM_HEADER.length);
  if (suffix.some((token, index) => token !== ATOM_HEADER[index])) return "";
  return tokens.slice(0, -ATOM_HEADER.length).join(" ");
}

function englishTextRow(line) {
  if (!line.startsWith(ENGLISH_ROW_PREFIX)) return null;
  const closing = line.lastIndexOf(".kyit.zi");
  if (closing < ENGLISH_ROW_PREFIX.length) return null;
  const value = text(line.slice(ENGLISH_ROW_PREFIX.length, closing));
  const role = line.slice(closing + ".kyit.zi".length).trimStart();
  if (!value) return null;
  if (role.startsWith("ka do ")) {
    const match = role.match(/^ka do ((?:zron|hyik|tyut|tyin|ksas|hfak|hlis|hsip|hwap|twun)+) pwoh pcat nyif(?: li)?$/u);
    if (!match) return { kind: "definition", value, sourceIndex: null };
    const digits = match[1].match(/zron|hyik|tyut|tyin|ksas|hfak|hlis|hsip|hwap|twun/gu) ?? [];
    const sourceIndex = Number(digits.map((digit) => NUMBER_DIGITS[digit]).join(""));
    return { kind: "definition", value, sourceIndex: Number.isSafeInteger(sourceIndex) ? sourceIndex : null };
  }
  return null;
}

function lexicalFormRow(line) {
  const prefix = line.match(LEXICAL_ROW_PREFIX);
  if (!prefix) return null;
  const closing = line.lastIndexOf(".kyit.zi");
  if (closing < 0 || !line.slice(closing + ".kyit.zi".length).trimStart().startsWith("ka ryan ")) return null;
  const value = text(line.slice(prefix[0].length, closing));
  return value ? { language: prefix[1], value } : null;
}

function sourceReference(line) {
  const prefix = line.match(SOURCE_ROW_PREFIX);
  if (!prefix) return null;
  const dataset = prefix[1];
  const marker = " so zi.kyit.";
  const markerIndex = line.indexOf(marker);
  if (markerIndex < 0) return null;
  const valueStart = markerIndex + marker.length;
  const valueEnd = line.indexOf(".kyit.zi", valueStart);
  if (valueEnd < 0) return null;
  const identifier = text(line.slice(valueStart, valueEnd));
  const relationMarker = " ma zi.kyit.";
  const relationStart = line.indexOf(relationMarker, valueEnd);
  const relationValueStart = relationStart < 0 ? -1 : relationStart + relationMarker.length;
  const relationValueEnd = relationValueStart < 0 ? -1 : line.indexOf(".kyit.zi", relationValueStart);
  const relation = relationValueEnd > relationValueStart
    ? text(line.slice(relationValueStart, relationValueEnd))
    : "";
  return { dataset, identifier, relation };
}

function emptyEvidence(spelling) {
  return {
    spelling,
    forms: [],
    formsByLanguage: {},
    definitions: [],
    sourceGlosses: [],
    sourceLinks: [],
    wordNetSources: [],
    sumoConcepts: [],
    wiktionarySources: []
  };
}

function parseAtomEvidenceFile(source, wanted, evidenceByAtom) {
  let current = "";
  for (const line of source.split(/\r?\n/u)) {
    const spelling = atomHeader(line);
    if (spelling) {
      current = wanted.has(spelling) ? spelling : "";
      if (current && !evidenceByAtom.has(current)) evidenceByAtom.set(current, emptyEvidence(current));
      continue;
    }
    if (!current) continue;
    const evidence = evidenceByAtom.get(current);
    const lexical = lexicalFormRow(line);
    if (lexical) {
      const forms = evidence.formsByLanguage[lexical.language] ??= [];
      forms.push(lexical.value);
      if (lexical.language === "en") evidence.forms.push(lexical.value);
    }
    const english = englishTextRow(line);
    if (english?.kind === "definition") {
      const sourceLink = Number.isSafeInteger(english.sourceIndex)
        ? evidence.sourceLinks[english.sourceIndex] ?? null
        : null;
      const gloss = {
        text: english.value,
        sourceIndex: english.sourceIndex,
        dataset: sourceLink?.dataset ?? "",
        identifier: sourceLink?.identifier ?? "",
        relation: sourceLink?.relation ?? ""
      };
      evidence.definitions.push(english.value);
      evidence.sourceGlosses.push(gloss);
      if (gloss.dataset === "wordnet"
        && gloss.relation === "exact-sense"
        && /^[anrvs]:[0-9]{8}-[anrvs]$/u.test(gloss.identifier)) {
        evidence.wordNetSources.push(gloss.identifier.toLowerCase());
      }
    }
    const source = sourceReference(line);
    if (source?.identifier) {
      evidence.sourceLinks.push(source);
      if (source.dataset === "wordnet"
        && source.relation === "exact-sense"
        && /^[anrvs]:[0-9]{8}-[anrvs]$/u.test(source.identifier)) {
        evidence.wordNetSources.push(source.identifier.toLowerCase());
      }
      if (source.dataset === "sumo") {
        evidence.sumoConcepts.push({ concept: source.identifier, relation: source.relation });
      }
      if (source.dataset === "wiktionary") evidence.wiktionarySources.push(source.identifier);
    }
  }
}

export async function loadPyacAtomWordNetEvidence(atomSpellings = [], {
  dictionaryDirectory
} = {}) {
  if (!Array.isArray(atomSpellings) || typeof dictionaryDirectory !== "string" || !dictionaryDirectory.trim()) {
    throw new TypeError("Pyac atom evidence requires atom spellings and a dictionary source directory");
  }
  const wanted = new Set(atomSpellings.map(text).filter(Boolean));
  const root = resolve(dictionaryDirectory);
  const files = await Promise.all(PYAC_SOURCE_FILES.map(async (name) => ({
    name,
    source: await readFile(join(root, name), "utf8")
  })));
  const sourceHash = sha256(files.map(({ name, source }) => `${name}\u0000${source}`).join("\u0000"));
  const evidenceByAtom = new Map();
  for (const { source } of files) parseAtomEvidenceFile(source, wanted, evidenceByAtom);
  for (const evidence of evidenceByAtom.values()) {
    evidence.forms = unique(evidence.forms);
    evidence.formsByLanguage = Object.fromEntries(Object.entries(evidence.formsByLanguage)
      .map(([language, forms]) => [language, unique(forms).slice(0, 8)])
      .sort(([left], [right]) => left.localeCompare(right)));
    evidence.definitions = unique(evidence.definitions);
    evidence.sourceGlosses = [...new Map(evidence.sourceGlosses
      .map((row) => [`${row.sourceIndex}\u0000${row.text}`, row])).values()];
    evidence.wordNetSources = unique(evidence.wordNetSources).sort();
    evidence.wiktionarySources = unique(evidence.wiktionarySources).sort();
    const sumoRelationRank = { "equivalent-to": 0, "subsumed-by": 1, "superclass-of": 2 };
    evidence.sumoConcepts = [...new Map(evidence.sumoConcepts
      .map((row) => [`${row.concept}\u0000${row.relation}`, row])).values()]
      .sort((left, right) => (
        (sumoRelationRank[left.relation] ?? 3) - (sumoRelationRank[right.relation] ?? 3)
        || left.concept.localeCompare(right.concept)
      ));
  }
  return {
    sourceHash,
    sourceFiles: files.map(({ name }) => name),
    requestedCount: wanted.size,
    foundCount: evidenceByAtom.size,
    evidenceByAtom
  };
}
