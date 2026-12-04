import { createHash } from "node:crypto";

import { buildProgram } from "../../program.mjs";

export const PYAC_ENGLISH_FORMS_NAME = "translation_pyac_english_unique_forms";
export const PYAC_ENGLISH_FORMS_FORMAT = "pyac-english-unique-forms-v1";
export const PYAC_ENGLISH_FORMS_NORMALIZATION = "pyac-vliw-en-nfc-case-preserving-whitespace-hyphen-v1";
export const PYAC_ENGLISH_FORMS_URL = new URL("./pyac_english_unique_forms.pya", import.meta.url);

const HYPHEN_SEPARATORS = /[\p{White_Space}\-\u2010-\u2014\u2212\ufe63\uff0d]+/gu;

function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-pyac-english-forms";
  error.details = details;
  return error;
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

export function normalizePyacEnglishSurface(value) {
  return typeof value === "string"
    ? value.normalize("NFC").replace(HYPHEN_SEPARATORS, " ").trim()
    : "";
}

export function isPyacEnglishGrammarMarker(surface) {
  return text(surface).endsWith("_");
}

function englishForms(entry) {
  return (Array.isArray(entry?.forms) ? entry.forms : Array.isArray(entry?.englishForms) ? entry.englishForms : [])
    .filter((form) => {
      const language = text(form?.language).toLowerCase();
      const surface = text(form?.surface);
      return language === "en" && surface && !isPyacEnglishGrammarMarker(surface);
    })
    .map((form) => text(form.surface));
}

function entryKey(entry) {
  return text(entry?.pyacKey ?? entry?.sequence ?? entry?.key);
}

function addOwner(ownersBySurface, surface, key) {
  const normalized = normalizePyacEnglishSurface(surface);
  if (!normalized || !key) return;
  const owners = ownersBySurface.get(normalized) ?? new Set();
  owners.add(key);
  ownersBySurface.set(normalized, owners);
}

export function buildPyacEnglishSurfaceIndex(entries = [], acceptedForms = []) {
  if (!Array.isArray(entries) || !Array.isArray(acceptedForms)) {
    throw invalid("Pyac English index requires entry and accepted-form arrays");
  }
  const ownersBySurface = new Map();
  for (const entry of entries) {
    const key = entryKey(entry);
    if (!key) continue;
    for (const surface of englishForms(entry)) addOwner(ownersBySurface, surface, key);
  }
  for (const row of acceptedForms) {
    if (text(row?.status) !== "accepted-llm") continue;
    addOwner(ownersBySurface, row.surface, text(row.pyacKey));
  }
  return ownersBySurface;
}

export function buildPyacEnglishFormWorklist(entries = [], { acceptedForms = [] } = {}) {
  if (!Array.isArray(entries) || !Array.isArray(acceptedForms)) {
    throw invalid("Pyac English form worklist requires entries and accepted forms");
  }
  const ownersBySurface = buildPyacEnglishSurfaceIndex(entries, acceptedForms);
  const activeFormsByKey = new Map();
  for (const row of acceptedForms) {
    if (text(row?.status) !== "accepted-llm") continue;
    const key = text(row.pyacKey);
    activeFormsByKey.set(key, [...(activeFormsByKey.get(key) ?? []), text(row.surface)]);
  }

  const worklist = [];
  const coverage = {
    dictionaryEntryCount: entries.length,
    sourceLinkedEntryCount: 0,
    countedSourceLinkedEntryCount: 0,
    entriesWithoutCountableEnglishForms: 0,
    entriesWithAnyUniqueForm: 0,
    entriesWithUniqueSingleTokenForm: 0,
    entriesWithAllFormsUnique: 0,
    eligibleEntryCount: 0
  };

  for (const entry of entries) {
    const key = entryKey(entry);
    const sourceLinks = Array.isArray(entry?.sourceLinks) ? entry.sourceLinks : [];
    if (!key || sourceLinks.length === 0) continue;
    coverage.sourceLinkedEntryCount += 1;

    const existingForms = englishForms(entry);
    const forms = [...new Set([...existingForms, ...(activeFormsByKey.get(key) ?? [])])];
    coverage.countedSourceLinkedEntryCount += 1;
    if (forms.length === 0) coverage.entriesWithoutCountableEnglishForms += 1;

    const normalizedForms = [...new Set(forms.map(normalizePyacEnglishSurface).filter(Boolean))];
    const uniqueForms = normalizedForms.filter((surface) => ownersBySurface.get(surface)?.size === 1
      && ownersBySurface.get(surface)?.has(key));
    const allFormsUnique = normalizedForms.length > 0 && uniqueForms.length === normalizedForms.length;
    if (uniqueForms.length > 0) coverage.entriesWithAnyUniqueForm += 1;
    if (uniqueForms.some((surface) => !surface.includes(" "))) coverage.entriesWithUniqueSingleTokenForm += 1;
    if (allFormsUnique) coverage.entriesWithAllFormsUnique += 1;
    if (uniqueForms.length > 0) continue;

    const sourceGlosses = Array.isArray(entry?.sourceGlosses) ? entry.sourceGlosses : [];
    worklist.push({
      id: `pyac-entry:${key}`,
      pyacKey: key,
      englishForms: forms,
      sourceLinks: sourceLinks.map((link) => ({ ...link })),
      sourceGlosses: sourceGlosses.map((gloss) => ({ ...gloss }))
    });
  }

  worklist.sort((left, right) => left.pyacKey.localeCompare(right.pyacKey));
  coverage.eligibleEntryCount = worklist.length;
  return { worklist, coverage, ownersBySurface };
}

export function pyacEnglishEvidenceId(link) {
  return [link?.dataset, link?.release, link?.identifier, link?.relation]
    .map((value) => text(value))
    .join("|");
}

export function parsePyacEnglishUniqueFormCatalog(source) {
  if (typeof source !== "string") throw invalid("Pyac English form catalog must be text");
  const sentences = buildProgram(source).sentences;
  if (!sentences.some((sentence) => sentence?.mood === "def"
    && sentence?.be === "map"
    && sentence?.su?.name === PYAC_ENGLISH_FORMS_NAME)) {
    throw invalid("Pyac English form catalog has no expected map header");
  }
  const rows = [];
  const seenKeys = new Set();
  for (const sentence of sentences) {
    if (sentence?.mood !== "ya" || typeof sentence.su?.text !== "string"
      || typeof sentence.ob?.text !== "string" || sentence.su.text === "format"
      || sentence.su.text.startsWith("meta:")) continue;
    let row;
    try {
      row = JSON.parse(sentence.ob.text);
    } catch (error) {
      throw invalid("Pyac English form catalog row is invalid JSON", {
        id: sentence.su.text,
        cause: error.message
      });
    }
    const pyacKey = text(row?.pyacKey);
    const surface = text(row?.surface);
    const status = text(row?.status);
    const formKind = text(row?.formKind);
    const evidenceIds = Array.isArray(row?.supportingSourceIds)
      ? row.supportingSourceIds.map(text).filter(Boolean)
      : [];
    const expectedKind = normalizePyacEnglishSurface(surface).includes(" ") ? "compound" : "word";
    if (!pyacKey || !surface || status !== "accepted-llm" || !evidenceIds.length || formKind !== expectedKind) {
      throw invalid("Pyac English form catalog row is incomplete or misclassified", {
        id: sentence.su.text,
        pyacKey,
        surface,
        status,
        formKind,
        expectedKind
      });
    }
    if (isPyacEnglishGrammarMarker(surface)) {
      throw invalid("Pyac English form catalog cannot promote a grammar-marker surface", { pyacKey, surface });
    }
    if (seenKeys.has(pyacKey)) throw invalid("Pyac English form catalog repeats a Pyac key", { pyacKey });
    seenKeys.add(pyacKey);
    rows.push({ ...row, pyacKey, surface, supportingSourceIds: evidenceIds });
  }
  return rows;
}

export function renderPyacEnglishUniqueFormCatalog(rows = [], metadata = {}) {
  if (!Array.isArray(rows)) throw invalid("Pyac English form catalog rows must be an array");
  const ordered = [...rows].sort((left, right) => text(left?.pyacKey).localeCompare(text(right?.pyacKey)));
  const lines = [`su name ${PYAC_ENGLISH_FORMS_NAME} be map def`,
    `su text "format" ob text ${JSON.stringify(PYAC_ENGLISH_FORMS_FORMAT)} ya`,
    `su text "meta:normalization" ob text ${JSON.stringify(PYAC_ENGLISH_FORMS_NORMALIZATION)} ya`];
  for (const [key, value] of Object.entries(metadata).sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`su text ${JSON.stringify(`meta:${key}`)} ob text ${JSON.stringify(String(value))} ya`);
  }
  const seen = new Set();
  for (const row of ordered) {
    const pyacKey = text(row?.pyacKey);
    const surface = text(row?.surface);
    if (!pyacKey || !surface || seen.has(pyacKey)) {
      throw invalid("Pyac English form catalog cannot render an empty or repeated key", { pyacKey, surface });
    }
    seen.add(pyacKey);
    const id = `pyac-english-form-${createHash("sha256").update(pyacKey).digest("hex").slice(0, 24)}`;
    lines.push(`su text ${JSON.stringify(id)} ob text ${JSON.stringify(JSON.stringify(row))} ya`);
  }
  lines.push("prah", "");
  return lines.join("\n");
}
