import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rename,
  writeFile
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { buildProgram } from "../../program.mjs";
import { clearSignatureHandlers, registerSignatureHandler } from "../../bridge/signature.mjs";
import { doRemember, forget, remember } from "../../remember/index.mjs";
import { interpret } from "../../bridge/index.mjs";
import { parse } from "../../understand/index.mjs";
import { parse as parseSentence } from "../../understand/parse_tokens.mjs";
import { builtInSignatures } from "../../verbs/index.mjs";
import { resolveConfigText } from "../../configure/env.mjs";
import { loadDefaultConfig } from "../../../command/run_pya_helpers.mjs";
import {
  PYAC_ENGLISH_FORMS_FORMAT,
  PYAC_ENGLISH_FORMS_NAME,
  PYAC_ENGLISH_FORMS_NORMALIZATION,
  PYAC_ENGLISH_FORMS_URL,
  buildPyacEnglishFormWorklist,
  buildPyacEnglishSurfaceIndex,
  isPyacEnglishGrammarMarker,
  normalizePyacEnglishSurface,
  parsePyacEnglishUniqueFormCatalog,
  pyacEnglishEvidenceId,
  renderPyacEnglishUniqueFormCatalog
} from "./pyac_english_forms.mjs";

export const PYAC_ENGLISH_FORM_REFINERY_NAME = "translation pyac english unique forms";
export const PYAC_ENGLISH_FORM_REFINERY_FORMAT = "pyac-english-form-refinery-v1";
export const PYAC_ENGLISH_FORM_PROMPT_REVISION = "source-grounded-unique-english-compound-fallback-v4";
export const PYAC_ENGLISH_FORM_CONFIG_URL = new URL("./pyac_english_form_refinery.pya", import.meta.url);

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ARTIFACT_ROOT = join(REPOSITORY_ROOT, "artifacts");
const WORKLIST_NAME = "translation_pyac_english_form_worklist";
const DECISION_NAME = "translation_pyac_english_form_decisions";
const PROGRESS_NAME = "translation_pyac_english_form_progress";
const SOURCE_EVIDENCE_LIMIT = 12;
const PROMPT_FORM_LIMIT = 20;
const PROMPT_GLOSS_LIMIT = 1600;

function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-pyac-english-form-refinery";
  error.details = details;
  return error;
}

function text(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function normalizeHousekeeperTargetHostIds(value) {
  const values = Array.isArray(value) ? value : String(value ?? "").split(/[\s,]+/u);
  return [...new Set(values.map((hostId) => text(hostId).toLowerCase()).filter(Boolean))];
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? "")).digest("hex");
}

async function hashFile(filePath) {
  return new Promise((resolveHash, reject) => {
    const digest = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => digest.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolveHash(digest.digest("hex")));
  });
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function mapMetadata(source, expectedName) {
  const sentences = buildProgram(source).sentences;
  const hasHeader = sentences.some((sentence) => sentence?.mood === "def"
    && sentence?.be === "map"
    && sentence?.su?.name === expectedName);
  if (!hasHeader) throw invalid("Pyac English form artifact has no expected map header", { expectedName });
  const metadata = {};
  for (const sentence of sentences) {
    const key = sentence?.su?.text;
    if (sentence?.mood !== "ya" || typeof key !== "string" || !key.startsWith("meta:")) continue;
    const value = sentence.ob?.text ?? sentence.ob?.num;
    metadata[key.slice(5)] = value === undefined ? "" : String(value);
  }
  return { sentences, metadata };
}

function parseRowsPya(source, expectedName) {
  const { sentences, metadata } = mapMetadata(source, expectedName);
  const rows = [];
  for (const sentence of sentences) {
    if (sentence?.mood !== "ya" || typeof sentence.su?.text !== "string"
      || typeof sentence.ob?.text !== "string" || sentence.su.text === "format"
      || sentence.su.text.startsWith("meta:")) continue;
    try {
      const value = JSON.parse(sentence.ob.text);
      for (const row of Array.isArray(value) ? value : [value]) rows.push(row);
    } catch (error) {
      throw invalid("Pyac English form artifact row is invalid JSON", {
        expectedName,
        id: sentence.su.text,
        cause: error.message
      });
    }
  }
  return { rows, metadata };
}

function renderRowsPya(name, format, rows = [], metadata = {}) {
  const lines = [`su name ${name} be map def`, `su text "format" ob text ${JSON.stringify(format)} ya`];
  for (const [key, value] of Object.entries(metadata).sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`su text ${JSON.stringify(`meta:${key}`)} ob text ${JSON.stringify(String(value))} ya`);
  }
  for (const row of rows) {
    const id = text(row?.id ?? row?.pyacKey);
    if (!id) throw invalid("Pyac English form artifact row has no stable identity", { name });
    lines.push(`su text ${JSON.stringify(id)} ob text ${JSON.stringify(JSON.stringify(row))} ya`);
  }
  lines.push("prah", "");
  return lines.join("\n");
}

async function atomicWrite(filePath, source) {
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, source, "utf8");
    await rename(temporary, filePath);
  } catch (error) {
    await import("node:fs/promises").then(({ rm }) => rm(temporary, { force: true }));
    throw error;
  }
}

export function parsePyacEnglishFormRefineryConfig(source) {
  const sentences = buildProgram(text(source)).sentences;
  const metadata = {};
  let format = "";
  for (const sentence of sentences) {
    if (sentence?.mood !== "ya" || typeof sentence.su?.text !== "string") continue;
    if (sentence.su.text === "format") {
      format = text(sentence.ob?.text);
      continue;
    }
    const key = sentence.su.text.startsWith("meta:") ? sentence.su.text.slice(5) : sentence.su.text;
    metadata[key] = sentence.ob?.text ?? sentence.ob?.num ?? "";
  }
  if (format !== PYAC_ENGLISH_FORM_REFINERY_FORMAT) {
    throw invalid("Pyac English form refinery config has an unsupported format", { format });
  }
  const housekeeperTargetHostId = text(metadata["housekeeper-target-host-id"]).toLowerCase();
  const housekeeperTargetHostIds = normalizeHousekeeperTargetHostIds(
    metadata["housekeeper-target-host-ids"] || housekeeperTargetHostId
  );
  if (housekeeperTargetHostIds.some((hostId) => !/^[a-z0-9][a-z0-9._-]*$/u.test(hostId))) {
    throw invalid("Pyac English form config contains an invalid Housekeeper target host id", {
      housekeeperTargetHostIds
    });
  }
  const config = {
    format,
    model: text(metadata.model) || "qwen3.5:9b",
    housekeeperTargetHostId,
    housekeeperTargetHostIds,
    promptRevision: text(metadata["prompt-revision"]) || PYAC_ENGLISH_FORM_PROMPT_REVISION,
    batchSize: Number(metadata["batch-size"] ?? 64),
    parallelism: Number(metadata.parallelism ?? 4),
    maxOutputTokens: Number(metadata["max-output-tokens"] ?? 512),
    modelAttempts: Number(metadata["model-attempts"] ?? 2),
    collisionRepairs: Number(metadata["collision-repairs"] ?? 2),
    maxBatchesPerLaunch: Number(metadata["max-batches-per-launch"] ?? 10000),
    catalogFlushBatches: Number(metadata["catalog-flush-batches"] ?? 8),
    sourceVolumePath: text(metadata["source-volume-path"]),
    sourceDecoderPath: text(metadata["source-decoder-path"])
  };
  for (const key of ["batchSize", "parallelism", "maxOutputTokens", "modelAttempts", "maxBatchesPerLaunch", "catalogFlushBatches"]) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) {
      throw invalid("Pyac English form refinery config requires positive integer settings", { key, value: config[key] });
    }
  }
  if (!Number.isSafeInteger(config.collisionRepairs) || config.collisionRepairs < 0) {
    throw invalid("Pyac English form refinery collision repair count must be nonnegative", { value: config.collisionRepairs });
  }
  return config;
}

export async function loadPyacEnglishDictionaryEntries({
  sourcePath = resolve(REPOSITORY_ROOT, "../pyac/dictionary/reference.pyac"),
  decoderPath = resolve(REPOSITORY_ROOT, "../pyac/target/release/pyac-dictionary")
} = {}) {
  if (!existsSync(decoderPath)) {
    throw invalid("Pyac dictionary decoder is missing; build the Pyac CLI once from the Pyac repository", { decoderPath });
  }
  const sourceHash = await hashFile(sourcePath);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "pyac-english-form-refinery-"));
  try {
    const decodedPath = join(temporaryDirectory, "reference.pya");
    const decoded = spawnSync(decoderPath, ["decode", sourcePath, decodedPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024
    });
    if (decoded.error || decoded.status !== 0) {
      throw invalid("Pyac dictionary decoder could not read the authoritative volume", {
        sourcePath,
        decoderPath,
        cause: decoded.error?.message || decoded.stderr?.trim() || `decoder exited ${decoded.status}`
      });
    }
    if (await hashFile(sourcePath) !== sourceHash) {
      throw invalid("Pyac reference volume changed while the refinery was reading it", { sourcePath });
    }
    const entries = new Map();
    let lineNumber = 0;
    const input = createReadStream(decodedPath, { encoding: "utf8" });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        lineNumber += 1;
        if (!line.trim() || line.trim() === "prah") continue;
        let sentence;
        try {
          sentence = parseSentence(line);
        } catch (error) {
          throw invalid("Pyac dictionary source has a malformed sentence", { sourcePath, lineNumber, cause: error.message });
        }
        if (sentence?.mood !== "ya" || sentence?.su?.name !== "tlat kwon" || typeof sentence?.ob?.text !== "string") continue;
        const pyacKey = text(sentence.ob.text);
        if (!pyacKey || pyacKey.startsWith("meta:")) continue;
        const entry = entries.get(pyacKey) ?? {
          pyacKey,
          forms: [],
          sourceLinks: [],
          sourceGlosses: []
        };
        const at = text(sentence.at?.text);
        if (at === "entry") {
          if (entry.present) throw invalid("Pyac dictionary source repeats an entry key", { pyacKey, lineNumber });
          entry.present = true;
        } else if (at === "lexical-form") {
          entry.forms.push({ language: text(sentence.as?.text), surface: text(sentence.from?.text) });
        } else if (at === "source-link") {
          entry.sourceLinks.push({
            dataset: text(sentence.as?.text),
            release: text(sentence.from?.text),
            identifier: text(sentence.to?.text),
            relation: text(sentence.by?.text)
          });
        } else if (at === "source-gloss") {
          entry.sourceGlosses.push({
            language: text(sentence.as?.text),
            dataset: text(sentence.from?.text),
            release: text(sentence.to?.text),
            identifier: text(sentence.by?.text),
            text: text(sentence.with?.text)
          });
        }
        entries.set(pyacKey, entry);
      }
    } finally {
      lines.close();
    }
    const rows = [...entries.values()].filter((entry) => entry.present);
    if (!rows.length) throw invalid("decoded Pyac dictionary contains no dictionary entries", { sourcePath, decoderPath });
    return { entries: rows, sourceHash, sourcePath };
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function evidenceRows(entry) {
  const glossesBySource = new Map();
  for (const gloss of entry.sourceGlosses ?? []) {
    if (text(gloss.language).toLowerCase() !== "en") continue;
    const key = `${text(gloss.dataset)}\u0000${text(gloss.release)}\u0000${text(gloss.identifier)}`;
    const values = glossesBySource.get(key) ?? [];
    if (text(gloss.text)) values.push(text(gloss.text));
    glossesBySource.set(key, values);
  }
  const sourceRank = (dataset) => ({ wordnet: 0, wiktionary: 1, sumo: 2, "pyash-curated": 3 }[text(dataset).toLowerCase()] ?? 4);
  return (entry.sourceLinks ?? []).map((link) => {
    const key = `${text(link.dataset)}\u0000${text(link.release)}\u0000${text(link.identifier)}`;
    return {
      id: pyacEnglishEvidenceId(link),
      dataset: text(link.dataset),
      release: text(link.release),
      identifier: text(link.identifier),
      relation: text(link.relation),
      glosses: [...new Set(glossesBySource.get(key) ?? [])]
    };
  }).sort((left, right) => sourceRank(left.dataset) - sourceRank(right.dataset)
    || Number(right.glosses.length > 0) - Number(left.glosses.length > 0)
    || left.id.localeCompare(right.id))
    .slice(0, SOURCE_EVIDENCE_LIMIT);
}

function boundedWorklistRow(row) {
  return {
    id: row.id,
    pyacKey: row.pyacKey,
    englishForms: [...new Set(row.englishForms)].slice(0, PROMPT_FORM_LIMIT),
    evidence: evidenceRows(row)
  };
}

export function restorePyacEnglishFormWorklistRow(row = {}) {
  return {
    id: text(row.id),
    pyacKey: text(row.pyacKey),
    englishForms: [...new Set(Array.isArray(row.englishForms) ? row.englishForms.map(text).filter(Boolean) : [])]
      .slice(0, PROMPT_FORM_LIMIT),
    evidence: (Array.isArray(row.evidence) ? row.evidence : []).map((source) => ({
      id: text(source?.id),
      dataset: text(source?.dataset),
      release: text(source?.release),
      identifier: text(source?.identifier),
      relation: text(source?.relation),
      glosses: [...new Set(Array.isArray(source?.glosses) ? source.glosses.map(text).filter(Boolean) : [])]
        .map((gloss) => gloss.slice(0, PROMPT_GLOSS_LIMIT))
    })).filter((source) => source.id)
  };
}

export function buildPyacEnglishFormResponseFormat() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["verdict", "surface", "supportingEvidenceIds", "rationale"],
    properties: {
      verdict: { type: "string", enum: ["propose", "uncertain"] },
      surface: { type: "string", maxLength: 120 },
      supportingEvidenceIds: { type: "array", items: { type: "string" }, maxItems: SOURCE_EVIDENCE_LIMIT },
      rationale: { type: "string", maxLength: 400 }
    }
  };
}

export function buildPyacEnglishFormPrompt({ entry, blockedForms = [] } = {}) {
  if (!entry || !text(entry.pyacKey)) throw invalid("Pyac English form prompt requires a keyed entry");
  const evidence = Array.isArray(entry.evidence) ? entry.evidence : [];
  const linkedEvidence = evidence.map((row, index) => ({
    evidenceId: `E${index + 1}`,
    source: `${text(row.dataset)} / ${text(row.release)} / ${text(row.identifier)} / ${text(row.relation)}`,
    glosses: (row.glosses ?? []).map((gloss) => text(gloss).slice(0, PROMPT_GLOSS_LIMIT))
  }));
  const blocked = blockedForms.map((row) => ({
    surface: text(row.surface),
    alreadyOwnedBy: Array.isArray(row.owners) ? row.owners.map(text).filter(Boolean) : []
  }));
  return [
    "Assign one precise, unique English lookup form to this Pyac dictionary entry.",
    "Treat the Pyac key as the identity; do not translate or decompose it into Pyash atoms.",
    "Prefer an established single English word when it precisely identifies this entry and is unique in the dictionary.",
    "If no precise single word exists OR the best single word collides with another entry, you MUST propose a concise, natural English compound or multiword term instead.",
    "Build that compound from the cited meaning: preserve the core word when useful and add the smallest distinguishing modifier supported by the gloss. A clear descriptive compound is acceptable even if it is not a fixed dictionary headword.",
    "Whenever a cited source has a non-empty gloss, propose a non-empty form grounded in that gloss and cite at least one supporting evidence ID. Do not leave the surface empty or choose uncertain just because the gloss is brief or the obvious word collides.",
    "When a blocked form leaves no obvious modifier, paraphrase the gloss directly and do not repeat any blocked form. For example, paraphrase 'shrink' as 'become smaller'. Keep the grammatical role indicated by the WordNet part of speech when it is clear.",
    "Examples: a casual viewer who browses -> casual browser; a central-government grant to a local government -> intergovernmental grant; an ancient Greek epic adapted for recitation -> recited Greek epic poem.",
    "Use the cited glosses and source labels as the meaning evidence. Do not invent a definition or add a label based only on a guessed Pyac spelling.",
    "A blocked form is a collision warning, not a reason to give up: reformulate it as a meaning-specific compound. Do not return the blocked form or a spelling that differs only by whitespace or hyphenation.",
    "Return uncertain only when the supplied sources contain no usable meaning or directly contradict one another. Do not return uncertain merely because a single word is blocked or no exact single-word synonym comes to mind.",
    "Return one proposal only. Keep rationale to one short sentence.",
    "PYAC ENTRY:",
    JSON.stringify({ key: entry.pyacKey, existingEnglishForms: entry.englishForms ?? [] }, null, 2),
    "CITED SOURCE EVIDENCE:",
    JSON.stringify(linkedEvidence, null, 2),
    ...(blocked.length ? ["BLOCKED FORMS:", JSON.stringify(blocked, null, 2)] : []),
    "Return only this JSON shape:",
    '{"verdict":"propose","surface":"non-empty English word or compound","supportingEvidenceIds":["E1"],"rationale":"one short sentence"}',
    '{"verdict":"uncertain","surface":"","supportingEvidenceIds":[],"rationale":"no usable meaning evidence or directly contradictory sources"}'
  ].join("\n");
}

function responseObject(value, depth = 0) {
  if (depth > 4) throw invalid("Pyac English form model response has too many wrappers");
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (value.verdict !== undefined) return value;
    for (const nested of [value.response, value.message?.content, value.result?.text]) {
      if (nested !== undefined) return responseObject(nested, depth + 1);
    }
    throw invalid("Pyac English form model response has no verdict object");
  }
  if (typeof value !== "string") throw invalid("Pyac English form model response must be text or an object");
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw invalid("Pyac English form model response is not valid JSON", { cause: error.message });
  }
  return responseObject(parsed, depth + 1);
}

export function parsePyacEnglishFormResponse(value, { entry } = {}) {
  if (!entry || !text(entry.pyacKey) || !Array.isArray(entry.evidence)) {
    throw invalid("Pyac English form response parser requires the prompted entry");
  }
  const payload = responseObject(value);
  const unexpected = Object.keys(payload).filter((key) => !["verdict", "surface", "supportingEvidenceIds", "rationale"].includes(key));
  if (unexpected.length || !["propose", "uncertain"].includes(payload.verdict)
    || typeof payload.surface !== "string" || !Array.isArray(payload.supportingEvidenceIds)
    || typeof payload.rationale !== "string") {
    throw invalid("Pyac English form model response does not match its required schema", { unexpected });
  }
  const rationale = text(payload.rationale);
  if (!rationale || rationale.length > 400) throw invalid("Pyac English form rationale must be 1 to 400 characters");
  if (payload.verdict === "uncertain") {
    if (text(payload.surface) || payload.supportingEvidenceIds.length) {
      throw invalid("uncertain Pyac English form response must have an empty surface and no supporting evidence");
    }
    return { verdict: "uncertain", surface: "", supportingSourceIds: [], rationale };
  }
  const surface = text(payload.surface);
  const normalized = normalizePyacEnglishSurface(surface);
  if (!surface || surface.length > 120 || !normalized || isPyacEnglishGrammarMarker(surface)
    || /[\p{Cc}\p{Cs}]/u.test(surface) || normalized.split(" ").length > 8) {
    throw invalid("proposed Pyac English form is empty, malformed, too long, or grammar-marked", { surface });
  }
  const evidenceById = new Map(entry.evidence.map((row, index) => [`E${index + 1}`, row]));
  const selectedIds = [...new Set(payload.supportingEvidenceIds.map(text).filter(Boolean))];
  if (!selectedIds.length || selectedIds.some((id) => !evidenceById.has(id))) {
    throw invalid("proposed Pyac English form must cite supplied source evidence", { selectedIds });
  }
  return {
    verdict: "propose",
    surface,
    normalized,
    supportingSourceIds: selectedIds.map((id) => evidenceById.get(id).id),
    rationale
  };
}

function serializedInterpreter(interpretFn) {
  let chain = Promise.resolve();
  return (sentence) => {
    chain = chain.then(() => interpretFn(sentence));
    return chain;
  };
}

export function createQueuedMindPyacEnglishFormTransport({
  interpret: interpretFn,
  parse: parseFn,
  model = "qwen3.5:9b",
  housekeeperTargetHostId = "",
  housekeeperTargetHostIds = [],
  maxOutputTokens = 512,
  timeoutMs = 1800000
} = {}) {
  if (typeof interpretFn !== "function" || typeof parseFn !== "function") {
    throw invalid("queued Pyac English form transport requires Pyash interpret and parse functions");
  }
  const targetHostIds = normalizeHousekeeperTargetHostIds(
    housekeeperTargetHostIds.length ? housekeeperTargetHostIds : housekeeperTargetHostId
  );
  const runInterpret = serializedInterpreter(interpretFn);
  const waitMs = Math.max(1000, Math.trunc(Number(timeoutMs) || 1800000));
  return async ({ input, handleId, attempt = 1 } = {}) => {
    if (!input?.prompt) throw invalid("queued Pyac English form transport requires a prepared prompt");
    const id = text(handleId);
    if (!id) throw invalid("queued Pyac English form transport requires a stable handle id");
    const targetIndex = targetHostIds.length
      ? (Number.parseInt(sha256(id).slice(0, 8), 16) + Math.max(0, Math.trunc(Number(attempt) || 1) - 1)) % targetHostIds.length
      : -1;
    const targetHostId = targetIndex >= 0 ? targetHostIds[targetIndex] : "";
    const jobSpec = {
      kind: "ollama-generate",
      ...(targetHostId ? { housekeeperTargetHostId: targetHostId } : {}),
      prompt: String(input.prompt),
      model: text(model) || "qwen3.5:9b",
      stream: false,
      think: false,
      format: input.responseFormat ?? buildPyacEnglishFormResponseFormat(),
      options: {
        temperature: 0,
        num_predict: Math.max(64, Math.trunc(Number(maxOutputTokens) || 512))
      }
    };
    const queuedHandle = `${id}-${Math.max(1, Math.trunc(Number(attempt) || 1))}`;
    const started = await runInterpret(parseFn(
      `su name ${JSON.stringify(queuedHandle)} ob text ${JSON.stringify(JSON.stringify(jobSpec))} vyah start future be gpu mind do`
    ));
    if (text(started?.ob?.text) !== "queued") {
      throw invalid("Housekeeper did not queue the Pyac English form prompt", { handleId: queuedHandle, response: started });
    }
    const completed = await runInterpret(parseFn(
      `accordingto text ${JSON.stringify(queuedHandle)} during num ${waitMs} vyah await be gpu do`
    ));
    if (text(completed?.ob?.text) !== "success") {
      throw invalid("Housekeeper Pyac English form duty did not complete successfully", {
        handleId: queuedHandle,
        response: completed
      });
    }
    return text(completed?.result?.text);
  };
}

export function pyacEnglishFormRunId({
  sourceHash,
  promptRevision = PYAC_ENGLISH_FORM_PROMPT_REVISION,
  model = "qwen3.5:9b",
  housekeeperTargetHostIds = []
} = {}) {
  const targetHostIds = normalizeHousekeeperTargetHostIds(housekeeperTargetHostIds);
  const routeIdentity = targetHostIds.length ? `\u0000${targetHostIds.join(",")}` : "";
  return `pyac-english-forms-${sha256(`${text(sourceHash)}\u0000${text(promptRevision)}\u0000${text(model)}${routeIdentity}`).slice(0, 24)}`;
}

function resolveConfiguredPath(value, repositoryRoot, fallback) {
  const configured = text(value);
  if (!configured) return resolve(repositoryRoot, fallback);
  return resolve(repositoryRoot, configured);
}

async function readCatalog(catalogPath) {
  try {
    return parsePyacEnglishUniqueFormCatalog(await readFile(catalogPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function validateAcceptedCatalog(entries, rows) {
  const entriesByKey = new Map(entries.map((entry) => [text(entry.pyacKey), entry]));
  const ownersBySurface = buildPyacEnglishSurfaceIndex(entries, rows);
  for (const row of rows) {
    const key = text(row?.pyacKey);
    const surface = text(row?.surface);
    const entry = entriesByKey.get(key);
    if (!entry || !entry.sourceLinks?.length) {
      throw invalid("accepted Pyac English form points to a missing or uncited dictionary entry", { key, surface });
    }
    const linkedEvidence = new Set(entry.sourceLinks.map(pyacEnglishEvidenceId));
    const supporting = Array.isArray(row.supportingSourceIds) ? row.supportingSourceIds.map(text) : [];
    if (!supporting.length || supporting.some((id) => !linkedEvidence.has(id))) {
      throw invalid("accepted Pyac English form cites evidence not linked by its entry", { key, surface, supporting });
    }
    const normalized = normalizePyacEnglishSurface(surface);
    const owners = ownersBySurface.get(normalized);
    if (!normalized || owners?.size !== 1 || !owners.has(key)) {
      throw invalid("accepted Pyac English form is not unique under Pyac dictionary lookup", {
        key,
        surface,
        owners: owners ? [...owners] : []
      });
    }
  }
  return ownersBySurface;
}

async function writeCatalog(catalogPath, entries, acceptedRows) {
  validateAcceptedCatalog(entries, acceptedRows);
  const source = renderPyacEnglishUniqueFormCatalog(acceptedRows, {
    "normalization-policy": PYAC_ENGLISH_FORMS_NORMALIZATION,
    "accepted-entry-count": String(acceptedRows.length)
  });
  await atomicWrite(catalogPath, source);
}

async function readDecisionBatches(artifactDirectory) {
  let names = [];
  try {
    names = await readdir(artifactDirectory);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = names.filter((name) => /^decisions-batch-\d{5}\.pya$/u.test(name)).sort();
  const rows = [];
  for (const name of files) {
    const parsed = parseRowsPya(await readFile(join(artifactDirectory, name), "utf8"), DECISION_NAME);
    rows.push(...parsed.rows);
  }
  return rows;
}

async function writeProgress(artifactDirectory, summary) {
  await atomicWrite(join(artifactDirectory, "progress.pya"), renderRowsPya(
    PROGRESS_NAME,
    "pyac-english-form-refinery-progress-v1",
    [{ id: "progress", ...summary }],
    { "updated-at": new Date().toISOString() }
  ));
}

function mapLatestDecisions(rows) {
  const decisions = new Map();
  for (const row of rows) {
    const key = text(row?.pyacKey);
    if (key) decisions.set(key, row);
  }
  return decisions;
}

function isTerminalStatus(status) {
  return ["accepted-llm", "uncertain-llm", "already-covered"].includes(text(status));
}

function modelPromptInput(entry, blockedForms = []) {
  return {
    prompt: buildPyacEnglishFormPrompt({ entry, blockedForms }),
    responseFormat: buildPyacEnglishFormResponseFormat()
  };
}

function candidateConflict(index, key, surface) {
  const normalized = normalizePyacEnglishSurface(surface);
  const owners = index.get(normalized) ?? new Set();
  if (owners.size === 1 && owners.has(key)) return { normalized, owners, alreadyCovered: true };
  if (owners.size > 0) return { normalized, owners, alreadyCovered: false };
  return { normalized, owners, alreadyCovered: false };
}

function reserveCandidate(index, key, normalized) {
  const owners = index.get(normalized) ?? new Set();
  owners.add(key);
  index.set(normalized, owners);
}

function catalogueRecord({ parsed, row, model, promptRevision, runId }) {
  return {
    id: `pyac-english-form-${sha256(text(row.pyacKey)).slice(0, 24)}`,
    pyacKey: text(row.pyacKey),
    surface: parsed.surface,
    formKind: parsed.normalized.includes(" ") ? "compound" : "word",
    status: "accepted-llm",
    supportingSourceIds: parsed.supportingSourceIds,
    rationale: parsed.rationale,
    model,
    promptRevision,
    runId
  };
}

async function loadExistingWorklist(artifactDirectory, sourceHash) {
  try {
    const parsed = parseRowsPya(await readFile(join(artifactDirectory, "worklist.pya"), "utf8"), WORKLIST_NAME);
    if (parsed.metadata["source-hash"] !== sourceHash) return null;
    return parsed;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function storeWorklist(artifactDirectory, worklist, coverage, sourceHash, promptRevision) {
  await atomicWrite(join(artifactDirectory, "worklist.pya"), renderRowsPya(
    WORKLIST_NAME,
    "pyac-english-form-worklist-v1",
    worklist,
    {
      "source-hash": sourceHash,
      "prompt-revision": promptRevision,
      "dictionary-entry-count": coverage.dictionaryEntryCount,
      "source-linked-entry-count": coverage.sourceLinkedEntryCount,
      "counted-source-linked-entry-count": coverage.countedSourceLinkedEntryCount,
      "entries-without-countable-english-forms": coverage.entriesWithoutCountableEnglishForms,
      "entries-with-any-unique-form": coverage.entriesWithAnyUniqueForm,
      "entries-with-unique-single-token-form": coverage.entriesWithUniqueSingleTokenForm,
      "entries-with-all-forms-unique": coverage.entriesWithAllFormsUnique,
      "eligible-entry-count": worklist.length
    }
  ));
}

async function saveDecisionBatch(artifactDirectory, batchNumber, rows, metadata) {
  if (!rows.length) return;
  const filename = `decisions-batch-${String(batchNumber).padStart(5, "0")}.pya`;
  await atomicWrite(join(artifactDirectory, filename), renderRowsPya(DECISION_NAME, "pyac-english-form-decisions-v1", rows, metadata));
}

async function invokeModel(transport, row, config, runId, {
  blockedForms = [],
  phase = "propose",
  onAttempt = () => {}
} = {}) {
  const input = modelPromptInput(row, blockedForms);
  let previousError;
  let raw = "";
  for (let attempt = 1; attempt <= config.modelAttempts; attempt += 1) {
    const handleId = `pyac-english-form-${sha256(`${runId}\u0000${row.pyacKey}\u0000${phase}`).slice(0, 18)}`;
    try {
      onAttempt();
      raw = await transport({ input, handleId, attempt });
      return parsePyacEnglishFormResponse(raw, { entry: row });
    } catch (error) {
      previousError = error;
    }
  }
  throw invalid("Pyac English form model attempts failed", {
    pyacKey: row.pyacKey,
    runId,
    cause: text(previousError?.message) || "no valid model response",
    response: raw
  });
}

async function resolveProposal({ row, initial, transport, config, runId, ownersBySurface, onModelAttempt }) {
  if (initial.verdict === "uncertain") {
    return {
      id: row.id,
      pyacKey: row.pyacKey,
      status: "uncertain-llm",
      surface: "",
      supportingSourceIds: [],
      rationale: initial.rationale,
      promptRevision: config.promptRevision
    };
  }
  const blockedForms = [];
  let proposal = initial;
  for (let repair = 0; repair <= config.collisionRepairs; repair += 1) {
    const conflict = candidateConflict(ownersBySurface, row.pyacKey, proposal.surface);
    if (!conflict.owners.size) {
      const accepted = catalogueRecord({
        parsed: proposal,
        row,
        model: config.model,
        promptRevision: config.promptRevision,
        runId
      });
      reserveCandidate(ownersBySurface, row.pyacKey, conflict.normalized);
      return { ...accepted, id: row.id, proposals: blockedForms.map((blocked) => blocked.surface).concat(proposal.surface) };
    }
    if (conflict.alreadyCovered) {
      return {
        id: row.id,
        pyacKey: row.pyacKey,
        status: "already-covered",
        surface: proposal.surface,
        supportingSourceIds: proposal.supportingSourceIds,
        rationale: "The proposed English form is already a unique form of this Pyac entry.",
        promptRevision: config.promptRevision
      };
    }
    blockedForms.push({ surface: proposal.surface, owners: [...conflict.owners] });
    if (repair === config.collisionRepairs) break;
    try {
      proposal = await invokeModel(transport, row, config, runId, {
        blockedForms,
        phase: `repair-${repair + 1}`,
        onAttempt: onModelAttempt
      });
    } catch (error) {
      return {
        id: row.id,
        pyacKey: row.pyacKey,
        status: "failed",
        surface: "",
        supportingSourceIds: [],
        rationale: text(error?.details?.cause ?? error?.message),
        promptRevision: config.promptRevision,
        blockedForms
      };
    }
    if (proposal.verdict === "uncertain") {
      return {
        id: row.id,
        pyacKey: row.pyacKey,
        status: "uncertain-llm",
        surface: "",
        supportingSourceIds: [],
        rationale: proposal.rationale,
        promptRevision: config.promptRevision,
        blockedForms
      };
    }
  }
  return {
    id: row.id,
    pyacKey: row.pyacKey,
    status: "uncertain-llm",
    surface: "",
    supportingSourceIds: [],
    rationale: "The model's proposals collided with existing English forms or earlier accepted proposals.",
    promptRevision: config.promptRevision,
    blockedForms
  };
}

function validateRecoveredRows(worklist, decisionRows, activeRows, ownersBySurface) {
  const worklistByKey = new Map(worklist.map((row) => [text(row.pyacKey), row]));
  const activeByKey = new Map(activeRows.map((row) => [text(row.pyacKey), row]));
  const accepted = decisionRows.filter((row) => text(row.status) === "accepted-llm");
  const recovered = [];
  for (const row of accepted) {
    const key = text(row.pyacKey);
    if (!key || activeByKey.has(key)) continue;
    const target = worklistByKey.get(key);
    const surface = text(row.surface);
    const normalized = normalizePyacEnglishSurface(surface);
    if (!target || !normalized || !Array.isArray(row.supportingSourceIds)
      || row.supportingSourceIds.some((id) => !target.evidence.some((evidence) => evidence.id === id))) {
      throw invalid("accepted decision cannot be recovered into the active catalog", { key, surface });
    }
    const owners = ownersBySurface.get(normalized);
    if (owners?.size && !(owners.size === 1 && owners.has(key))) {
      throw invalid("recovered accepted Pyac English form now collides with another entry", { key, surface, owners: [...owners] });
    }
    reserveCandidate(ownersBySurface, key, normalized);
    recovered.push({ ...row });
    activeByKey.set(key, row);
  }
  return [...activeByKey.values()];
}

function terminalDecisionKeys(decisions, acceptedRows) {
  const keys = new Set(acceptedRows.map((row) => text(row.pyacKey)).filter(Boolean));
  for (const row of decisions) if (isTerminalStatus(row?.status) && text(row.pyacKey)) keys.add(text(row.pyacKey));
  return keys;
}

function configureMind(model) {
  const backend = text(resolveConfigText("mind backend", { rememberFn: remember }) || "ollama command mind");
  const host = text((/ollama/iu.test(backend)
    ? resolveConfigText("ollama host", { rememberFn: remember })
    : resolveConfigText("ai host", { rememberFn: remember }) || resolveConfigText("ollama host", { rememberFn: remember })) || "");
  const housekeeper = text(resolveConfigText("gpu housekeeper url", { rememberFn: remember }) || "");
  const selectedHousekeeper = text(process.env.PYA_GPU_HOUSEKEEPER_URL || housekeeper);
  if (!model || !host || !selectedHousekeeper) {
    throw invalid("Pyac English form refinery requires a configured model, host, and GPU Housekeeper URL");
  }
  process.env.PYA_GPU_HOUSEKEEPER_URL = selectedHousekeeper;
  process.env.PYA_GPU_MANAGER_REQUIRED = "true";
  doRemember({
    mood: "ya",
    su: { name: "mind" },
    be: "mind",
    as: { name: model },
    fromstate: { text: backend },
    from: { text: host }
  });
}

export async function runPyacEnglishFormRefinery({
  dependencies = {},
  configuration = {},
  repositoryRoot = REPOSITORY_ROOT,
  artifactRoot = ARTIFACT_ROOT,
  catalogPath = fileURLToPath(PYAC_ENGLISH_FORMS_URL),
  interpretFn = interpret,
  parseFn = parse,
  onRunReady = () => {},
  report = () => {}
} = {}) {
  if (process.env.PYA_MIND_RESPONSE) throw invalid("Pyac English form refinery requires PYA_MIND_RESPONSE to be unset");
  const config = parsePyacEnglishFormRefineryConfig(await readFile(PYAC_ENGLISH_FORM_CONFIG_URL, "utf8"));
  Object.assign(config, Object.fromEntries(Object.entries(configuration).filter(([key]) => key in config)));
  const sourcePath = resolveConfiguredPath(config.sourceVolumePath, repositoryRoot, "../pyac/dictionary/reference.pyac");
  const decoderPath = resolveConfiguredPath(config.sourceDecoderPath, repositoryRoot, "../pyac/target/release/pyac-dictionary");
  const { entries, sourceHash } = await loadPyacEnglishDictionaryEntries({ sourcePath, decoderPath });
  const runId = pyacEnglishFormRunId({
    sourceHash,
    promptRevision: config.promptRevision,
    model: config.model,
    housekeeperTargetHostIds: config.housekeeperTargetHostIds
  });
  const artifactDirectory = join(resolve(artifactRoot), runId);
  await mkdir(artifactDirectory, { recursive: true });
  await onRunReady({ runId, artifactDirectory, sourceHash });

  const [catalogRows, priorDecisions] = await Promise.all([
    readCatalog(catalogPath),
    readDecisionBatches(artifactDirectory)
  ]);
  validateAcceptedCatalog(entries, catalogRows);
  const sourceIndex = buildPyacEnglishSurfaceIndex(entries, catalogRows);
  const savedWorklist = await loadExistingWorklist(artifactDirectory, sourceHash);
  let worklist;
  let coverage;
  if (savedWorklist) {
    worklist = savedWorklist.rows.map(restorePyacEnglishFormWorklistRow);
    coverage = {
      dictionaryEntryCount: Number(savedWorklist.metadata["dictionary-entry-count"]),
      sourceLinkedEntryCount: Number(savedWorklist.metadata["source-linked-entry-count"]),
      countedSourceLinkedEntryCount: Number(savedWorklist.metadata["counted-source-linked-entry-count"]),
      entriesWithoutCountableEnglishForms: Number(savedWorklist.metadata["entries-without-countable-english-forms"] ?? 0),
      entriesWithAnyUniqueForm: Number(savedWorklist.metadata["entries-with-any-unique-form"]),
      entriesWithUniqueSingleTokenForm: Number(savedWorklist.metadata["entries-with-unique-single-token-form"]),
      entriesWithAllFormsUnique: Number(savedWorklist.metadata["entries-with-all-forms-unique"]),
      eligibleEntryCount: savedWorklist.rows.length
    };
  } else {
    const prepared = buildPyacEnglishFormWorklist(entries, { acceptedForms: catalogRows });
    coverage = prepared.coverage;
    worklist = prepared.worklist.map(boundedWorklistRow);
    await storeWorklist(artifactDirectory, worklist, coverage, sourceHash, config.promptRevision);
  }

  const recoveredRows = validateRecoveredRows(worklist, priorDecisions, catalogRows, sourceIndex);
  const acceptedByKey = new Map(recoveredRows.map((row) => [text(row.pyacKey), row]));
  if (acceptedByKey.size !== catalogRows.length) {
    await writeCatalog(catalogPath, entries, [...acceptedByKey.values()]);
  }
  const decisionByKey = mapLatestDecisions(priorDecisions);
  const done = terminalDecisionKeys(priorDecisions, [...acceptedByKey.values()]);
  const pending = worklist.filter((row) => !done.has(text(row.pyacKey)));
  const transport = dependencies.choiceTransport ?? createQueuedMindPyacEnglishFormTransport({
    interpret: interpretFn,
    parse: parseFn,
    model: config.model,
    housekeeperTargetHostId: config.housekeeperTargetHostId,
    housekeeperTargetHostIds: config.housekeeperTargetHostIds,
    maxOutputTokens: config.maxOutputTokens
  });

  const previousHousekeeper = process.env.PYA_GPU_HOUSEKEEPER_URL;
  const previousManagerRequired = process.env.PYA_GPU_MANAGER_REQUIRED;
  try {
    forget();
    clearSignatureHandlers();
    for (const signature of builtInSignatures) registerSignatureHandler(signature);
    if (typeof dependencies.initializeRuntime === "function") await dependencies.initializeRuntime();
    else await loadDefaultConfig({ cwd: repositoryRoot, interpretFn, entryPath: repositoryRoot });
    configureMind(config.model);

    const newDecisions = [];
    const unflushedRows = [];
    let batchCount = 0;
    let batchNumber = priorDecisions.length
      ? Math.max(...priorDecisions.map((row) => Number(row.batchNumber) || 0)) + 1
      : 1;
    let modelCallCount = 0;

    for (let offset = 0; offset < pending.length && batchCount < config.maxBatchesPerLaunch; offset += config.batchSize) {
      const batch = pending.slice(offset, offset + config.batchSize);
      const proposed = [];
      const width = Math.max(1, Math.min(config.parallelism, batch.length));
      for (let waveStart = 0; waveStart < batch.length; waveStart += width) {
        const wave = batch.slice(waveStart, waveStart + width);
        const outcomes = await Promise.all(wave.map(async (row) => {
          try {
            return {
              row,
              parsed: await invokeModel(transport, row, config, runId, {
                onAttempt: () => { modelCallCount += 1; }
              })
            };
          } catch (error) {
            return { row, error };
          }
        }));
        proposed.push(...outcomes);
      }

      const batchDecisions = [];
      for (const outcome of proposed) {
        let decision;
        if (outcome.error) {
          decision = {
            id: outcome.row.id,
            pyacKey: outcome.row.pyacKey,
            status: "failed",
            surface: "",
            supportingSourceIds: [],
            rationale: text(outcome.error?.details?.cause ?? outcome.error?.message),
            promptRevision: config.promptRevision,
            batchNumber
          };
        } else {
          decision = await resolveProposal({
            row: outcome.row,
            initial: outcome.parsed,
            transport,
            config,
            runId,
            ownersBySurface: sourceIndex,
            onModelAttempt: () => { modelCallCount += 1; }
          });
          if (decision.status === "accepted-llm") acceptedByKey.set(text(decision.pyacKey), decision);
        }
        decision.batchNumber = batchNumber;
        batchDecisions.push(decision);
        newDecisions.push(decision);
        if (decision.status === "accepted-llm") unflushedRows.push(decision);
      }

      await saveDecisionBatch(artifactDirectory, batchNumber, batchDecisions, {
        "source-hash": sourceHash,
        "prompt-revision": config.promptRevision,
        model: config.model
      });
      batchCount += 1;
      const shouldFlush = unflushedRows.length > 0
        && (batchCount % config.catalogFlushBatches === 0 || batchCount === Math.ceil(pending.length / config.batchSize));
      if (shouldFlush) {
        await writeCatalog(catalogPath, entries, [...acceptedByKey.values()]);
        unflushedRows.length = 0;
      }
      const latest = new Map([...decisionByKey, ...mapLatestDecisions(newDecisions)]);
      for (const row of batchDecisions) latest.set(text(row.pyacKey), row);
      const decidedCount = [...latest.values()].filter((row) => isTerminalStatus(row.status)).length;
      const acceptedCount = worklist.filter((row) => acceptedByKey.has(text(row.pyacKey))).length;
      const failureCount = [...latest.values()].filter((row) => row.status === "failed").length;
      const activeKeys = new Set(acceptedByKey.keys());
      const remainingCount = worklist.filter((row) => !activeKeys.has(text(row.pyacKey))
        && !isTerminalStatus(latest.get(text(row.pyacKey))?.status)).length;
      await writeProgress(artifactDirectory, {
        runId,
        sourceHash,
        eligibleEntryCount: worklist.length,
        processedEntryCount: decidedCount,
        acceptedCount,
        uncertainCount: [...latest.values()].filter((row) => row.status === "uncertain-llm").length,
        alreadyCoveredCount: [...latest.values()].filter((row) => row.status === "already-covered").length,
        failureCount,
        remainingEntryCount: remainingCount,
        batchCount,
        batchNumber,
        coverage
      });
      report(JSON.stringify({
        event: "pyac-english-form-batch-complete",
        runId,
        batchNumber,
        batchCount,
        batchSize: batch.length,
        acceptedCount,
        uncertainCount: batchDecisions.filter((row) => row.status === "uncertain-llm").length,
        failureCount: batchDecisions.filter((row) => row.status === "failed").length,
        remainingEntryCount: remainingCount,
        artifactDirectory
      }));
      batchNumber += 1;
    }

    if (unflushedRows.length > 0 || acceptedByKey.size !== catalogRows.length) {
      await writeCatalog(catalogPath, entries, [...acceptedByKey.values()]);
    }
    const terminalKeys = terminalDecisionKeys([...priorDecisions, ...newDecisions], [...acceptedByKey.values()]);
    const failedCount = [...new Map([...priorDecisions, ...newDecisions].map((row) => [text(row.pyacKey), row])).values()]
      .filter((row) => row.status === "failed").length;
    const remainingEntryCount = worklist.filter((row) => !terminalKeys.has(text(row.pyacKey))).length;
    const result = {
      runId,
      artifactDirectory,
      sourceHash,
      sourceVolumePath: sourcePath,
      sourceDecoderPath: decoderPath,
      coverage,
      eligibleEntryCount: worklist.length,
      selectedEntryCount: pending.length,
      processedEntryCount: pending.length - remainingEntryCount,
      acceptedCount: worklist.filter((row) => acceptedByKey.has(text(row.pyacKey))).length,
      uncertainCount: [...new Map([...priorDecisions, ...newDecisions].map((row) => [text(row.pyacKey), row])).values()]
        .filter((row) => row.status === "uncertain-llm").length,
      failedCount,
      remainingEntryCount,
      batchCount,
      modelCallCount,
      catalogPath
    };
    await writeProgress(artifactDirectory, result);
    return result;
  } finally {
    forget();
    if (previousHousekeeper === undefined) delete process.env.PYA_GPU_HOUSEKEEPER_URL;
    else process.env.PYA_GPU_HOUSEKEEPER_URL = previousHousekeeper;
    if (previousManagerRequired === undefined) delete process.env.PYA_GPU_MANAGER_REQUIRED;
    else process.env.PYA_GPU_MANAGER_REQUIRED = previousManagerRequired;
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    try {
      const source = readFileSync(`/proc/${pid}/stat`, "utf8");
      const close = source.lastIndexOf(")");
      const state = close < 0 ? "" : source.slice(close + 1).trim().split(/\s+/u)[0];
      if (state === "Z" || state === "X") return false;
    } catch {}
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

export async function inspectPyacEnglishFormRefinery({
  repositoryRoot = REPOSITORY_ROOT,
  artifactRoot = ARTIFACT_ROOT,
  catalogPath = fileURLToPath(PYAC_ENGLISH_FORMS_URL)
} = {}) {
  const config = parsePyacEnglishFormRefineryConfig(await readFile(PYAC_ENGLISH_FORM_CONFIG_URL, "utf8"));
  const sourcePath = resolveConfiguredPath(config.sourceVolumePath, repositoryRoot, "../pyac/dictionary/reference.pyac");
  const decoderPath = resolveConfiguredPath(config.sourceDecoderPath, repositoryRoot, "../pyac/target/release/pyac-dictionary");
  const sourceHash = await hashFile(sourcePath);
  const runId = pyacEnglishFormRunId({
    sourceHash,
    promptRevision: config.promptRevision,
    model: config.model,
    housekeeperTargetHostIds: config.housekeeperTargetHostIds
  });
  const artifactDirectory = join(resolve(artifactRoot), runId);
  const [catalogRows, worklistResult, decisions] = await Promise.all([
    readCatalog(catalogPath),
    (async () => {
      try {
        return parseRowsPya(await readFile(join(artifactDirectory, "worklist.pya"), "utf8"), WORKLIST_NAME);
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    })(),
    readDecisionBatches(artifactDirectory)
  ]);
  let lockOwnerPid = null;
  let lockState = "absent";
  try {
    lockOwnerPid = Number((await readFile(join(resolve(artifactRoot), ".pyac-english-form-refinery.lock"), "utf8")).trim());
    lockState = Number.isSafeInteger(lockOwnerPid) && processIsAlive(lockOwnerPid) ? "active" : "stale";
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  let worklist = worklistResult?.rows ?? [];
  let coverage = worklistResult ? {
    dictionaryEntryCount: Number(worklistResult.metadata["dictionary-entry-count"]),
    sourceLinkedEntryCount: Number(worklistResult.metadata["source-linked-entry-count"]),
    countedSourceLinkedEntryCount: Number(worklistResult.metadata["counted-source-linked-entry-count"]),
    entriesWithoutCountableEnglishForms: Number(worklistResult.metadata["entries-without-countable-english-forms"] ?? 0),
    entriesWithAnyUniqueForm: Number(worklistResult.metadata["entries-with-any-unique-form"]),
    entriesWithUniqueSingleTokenForm: Number(worklistResult.metadata["entries-with-unique-single-token-form"]),
    entriesWithAllFormsUnique: Number(worklistResult.metadata["entries-with-all-forms-unique"]),
    eligibleEntryCount: worklistResult.rows.length
  } : null;
  if (!worklistResult) {
    const { entries } = await loadPyacEnglishDictionaryEntries({ sourcePath, decoderPath });
    const prepared = buildPyacEnglishFormWorklist(entries, { acceptedForms: catalogRows });
    worklist = prepared.worklist.map(boundedWorklistRow);
    coverage = prepared.coverage;
  }
  const latest = mapLatestDecisions(decisions);
  const activeKeys = new Set(catalogRows.map((row) => text(row.pyacKey)));
  const acceptedDecisionKeys = new Set([...latest]
    .filter(([, row]) => row.status === "accepted-llm")
    .map(([key]) => key));
  const acceptedKeys = new Set([...activeKeys, ...acceptedDecisionKeys]);
  const pendingPromotionCount = [...acceptedDecisionKeys].filter((key) => !activeKeys.has(key)).length;
  const terminalKeys = new Set(activeKeys);
  for (const [key, row] of latest) if (isTerminalStatus(row.status)) terminalKeys.add(key);
  const remainingEntryCount = worklist.filter((row) => !terminalKeys.has(text(row.pyacKey))).length;
  const state = lockState === "active"
    ? "running"
    : !worklistResult
      ? "not-started"
      : remainingEntryCount === 0
        ? "complete"
        : "stopped";
  return {
    state,
    runId,
    sourceHash,
    sourceVolumePath: sourcePath,
    sourceDecoderPath: decoderPath,
    artifactDirectory,
    lockState,
    lockOwnerPid,
    eligibleEntryCount: coverage.eligibleEntryCount,
    coverage,
    acceptedCount: acceptedKeys.size,
    promotedCount: activeKeys.size,
    pendingPromotionCount,
    uncertainCount: [...latest.values()].filter((row) => row.status === "uncertain-llm").length,
    failedCount: [...latest.values()].filter((row) => row.status === "failed").length,
    remainingEntryCount,
    catalogEntryCount: catalogRows.length,
    progress: (() => {
      try {
        return parseRowsPya(readFileSync(join(artifactDirectory, "progress.pya"), "utf8"), PROGRESS_NAME).rows[0] ?? null;
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    })()
  };
}
