import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { forget, remember } from "../program/remember/index.mjs";
import { builtInSignatures } from "../program/verbs/index.mjs";
import { registerSignatureHandler, clearSignatureHandlers } from "../program/bridge/signature.mjs";
import { interpret } from "../program/bridge/index.mjs";
import { resolveConfigText } from "../program/configure/env.mjs";
import { createGpuHousekeeperAdapter } from "../program/runtime/gpu/housekeeper_adapter.mjs";
import {
  applyEnglishWordNetAtomCollisionDecisions,
  buildEnglishWordNetAtomCollisionPrompt,
  buildEnglishWordNetAtomCollisionWorklist,
  ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_PROMPT_REVISION,
  fallbackEnglishWordNetAtomCollisionCandidate,
  groupEnglishWordNetAtomBridgeEntries,
  hashEnglishWordNetAtomCollisionWorklist,
  hashPyacWordNetEvidenceSource,
  loadEnglishWordNetAtomCollisionRefineryConfig,
  renderEnglishWordNetAtomCollisionRunPya,
  reviewRecordForCollisionDecision
} from "../program/library/translation/english_wordnet_atom_collision_refinery.mjs";
import { loadPyacAtomWordNetEvidence } from "../program/library/translation/pyac_atom_wordnet_evidence.mjs";
import {
  activeEnglishWordNetAtomCollisionReviews,
  ENGLISH_WORDNET_ATOM_COLLISION_REVIEWS_URL,
  loadEnglishWordNetAtomCollisionReviews,
  parseEnglishWordNetAtomCollisionReviews,
  renderEnglishWordNetAtomCollisionReviews
} from "../program/library/translation/english_wordnet_atom_collision_reviews.mjs";
import {
  ENGLISH_WORDNET_ATOM_SENSE_RESPONSE_FORMAT,
  parseEnglishWordNetAtomSenseResponse,
  runEnglishWordNetAtomSenseSweep
} from "../program/library/translation/english_wordnet_atom_sense_sweep.mjs";
import { createDefaultQueuedMindTranslationVocabularySubmitter } from "../program/library/translation/translation_vocabulary_queue.mjs";
import { loadEnglishWordNetLinkerConfig } from "../program/library/translation/english_wordnet_linker.mjs";
import { awaitTranslationGpuDuty } from "../program/library/translation/translation_to_vliw_job.mjs";
import {
  ENGLISH_WORDNET_BRIDGE_CONFIG_URL,
  parseEnglishWordNetBridgeCatalog
} from "../program/library/translation/english_wordnet_bridges.mjs";
import { prepareWordNetFrequencyAllocation } from "./wordnet_frequency_allocate.mjs";
import { loadDefaultConfig } from "./run_pya_helpers.mjs";
import {
  parseReviewCatalog,
  VOCABULARY_ENTRY_REVIEW_URL
} from "../program/library/translation/vocabulary_entry_review.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_ROOT = path.join(ROOT, "artifacts");

function sha256(value) {
  return createHash("sha256").update(String(value ?? "")).digest("hex");
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function queueBusyState(queue) {
  const rows = Array.isArray(queue?.jobs) ? queue.jobs : Array.isArray(queue?.items) ? queue.items : [];
  const queued = Number(queue?.queueDepth ?? queue?.depth ?? rows.length);
  const running = Number(queue?.runningCount ?? queue?.activeCount ?? queue?.runningJobs?.length ?? 0);
  return { queued: Number.isFinite(queued) ? queued : rows.length, running: Number.isFinite(running) ? running : 0 };
}

function modelName(row) {
  return String(typeof row === "string" ? row : row?.name ?? row?.model ?? "").trim();
}

export function parseEnglishWordNetAtomCollisionDecisionResponse(raw, batch) {
  const parsed = parseEnglishWordNetAtomSenseResponse(raw, batch);
  const curatedDecision = ({ item, candidates }) => {
    const lock = item.curatedLock;
    const candidate = candidates.find((row) => row.source === lock?.source);
    if (!lock || !candidate) return null;
    return {
      id: item.id,
      targetId: item.targetId,
      partOfSpeech: item.partOfSpeech,
      pyac: item.pyac,
      labels: item.labels,
      status: "select",
      source: candidate.source,
      candidate,
      rationale: `Accepted curated Pyash atom mapping ${lock.reviewId}: ${lock.evidence}`.slice(0, 220),
      decisionSource: "accepted-curated"
    };
  };
  const fallbackDecision = ({ item, candidates }, reason = "") => {
    const curated = curatedDecision({ item, candidates });
    if (curated) return curated;
    const candidate = fallbackEnglishWordNetAtomCollisionCandidate(candidates);
    if (!candidate) return null;
    const basis = candidate.pyacExactCitation
      ? "best available Pyac-cited sense by WordNet generality and frequency"
      : "broadest available sense by WordNet hierarchy and frequency";
    const rationale = `Required one-sense completion: ${basis}${reason ? `; model: ${String(reason).slice(0, 100)}` : "."}`.slice(0, 220);
    return {
      id: item.id,
      targetId: item.targetId,
      partOfSpeech: item.partOfSpeech,
      pyac: item.pyac,
      labels: item.labels,
      status: "select",
      source: candidate.source,
      candidate,
      rationale,
      decisionSource: "ranked-fallback"
    };
  };
  if (!parsed.valid) {
    const decisions = batch.map((entry) => fallbackDecision(entry, parsed.reason)).filter(Boolean);
    return decisions.length === batch.length ? { valid: true, decisions } : parsed;
  }
  const entryById = new Map(batch.map((entry) => [entry.item.id, entry]));
  return {
    ...parsed,
    decisions: parsed.decisions.map((decision) => {
      const entry = entryById.get(decision.id);
      return curatedDecision(entry) ?? (decision.status === "select"
        ? decision
        : fallbackDecision(entry, `${decision.status}: ${decision.rationale}`) ?? decision);
    })
  };
}

function curatedAtomLocks(reviews, groups) {
  const locks = new Map();
  for (const [atom, entries] of groups) {
    if (entries.length < 2) continue;
    const sources = new Set(entries.map((entry) => entry.source));
    const matches = reviews.filter((review) => review.reviewStatus === "accepted-curated"
      && Array.isArray(review.pyashSequence)
      && review.pyashSequence.length === 1
      && review.pyashSequence[0] === atom
      && sources.has(review.senseId));
    const uniqueMatches = [...new Map(matches.map((review) => [review.senseId, review])).values()];
    if (uniqueMatches.length > 1) {
      throw new Error(`conflicting accepted-curated atom senses for ${atom}: ${uniqueMatches.map((row) => row.senseId).join(", ")}`);
    }
    if (uniqueMatches.length === 1) {
      const review = uniqueMatches[0];
      locks.set(atom, {
        source: review.senseId,
        reviewId: review.reviewId,
        evidence: review.evidence
      });
    }
  }
  return locks;
}

async function initializeRuntime() {
  forget();
  clearSignatureHandlers();
  for (const signature of builtInSignatures) registerSignatureHandler(signature);
  await loadDefaultConfig({ cwd: ROOT, interpretFn: interpret, entryPath: ROOT });
}

async function atomicWrite(filename, contents) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  await rm(temporary, { force: true });
  await writeFile(temporary, contents, "utf8");
  await rename(temporary, filename);
}

function activationArtifact({ runId, model, sourceHash, selected = [], uncertain = [], noFit = [] }) {
  return [
    "su name translation be map def",
    'su text "format" ob text "english-wordnet-atom-collision-activation-v1" ya',
    `su text "run-id" ob text ${JSON.stringify(runId)} ya`,
    `su text "model" ob text ${JSON.stringify(model)} ya`,
    `su text "source-hash" ob text ${JSON.stringify(sourceHash)} ya`,
    `su text "selected" ob text ${JSON.stringify(JSON.stringify(selected, null, 2))} ya`,
    `su text "uncertain" ob text ${JSON.stringify(JSON.stringify(uncertain, null, 2))} ya`,
    `su text "no-fit" ob text ${JSON.stringify(JSON.stringify(noFit, null, 2))} ya`,
    "prah",
    ""
  ].join("\n");
}

export async function runWordNetAtomCollisionRefinery({ maxBatches = Number.POSITIVE_INFINITY } = {}) {
  if (process.env.PYA_MIND_RESPONSE) {
    throw new Error("WordNet atom collision refinery requires PYA_MIND_RESPONSE to be unset");
  }
  await initializeRuntime();
  const config = await loadEnglishWordNetAtomCollisionRefineryConfig();
  const linkerConfig = await loadEnglishWordNetLinkerConfig();
  if (config.model !== linkerConfig.model) {
    throw new Error(`atom collision model ${config.model} differs from the configured WordNet linker model ${linkerConfig.model}`);
  }
  const housekeeperUrl = String(
    process.env.PYA_GPU_HOUSEKEEPER_URL
      ?? resolveConfigText("gpu housekeeper url", { rememberFn: remember })
      ?? ""
  ).trim();
  if (!housekeeperUrl) throw new Error("WordNet atom collision refinery requires the configured GPU Housekeeper URL");

  const housekeeper = createGpuHousekeeperAdapter({ baseUrl: housekeeperUrl });
  const [queue, availableModels] = await Promise.all([
    housekeeper.getQueue(),
    housekeeper.getOllamaModels()
  ]);
  const queueBefore = queueBusyState(queue);
  const models = Array.isArray(availableModels) ? availableModels : availableModels?.models ?? [];
  if (!models.map(modelName).includes(config.model)) {
    throw new Error(`configured Housekeeper does not advertise model ${config.model}`);
  }

  const [prepared, originalCatalogSource, vocabularyReviewSource] = await Promise.all([
    prepareWordNetFrequencyAllocation(),
    readFile(ENGLISH_WORDNET_BRIDGE_CONFIG_URL, "utf8"),
    readFile(VOCABULARY_ENTRY_REVIEW_URL, "utf8")
  ]);
  const vocabularyReviews = parseReviewCatalog(vocabularyReviewSource);
  const originalCatalogHash = sha256(originalCatalogSource);
  const originalCatalog = parseEnglishWordNetBridgeCatalog(originalCatalogSource);
  const groups = groupEnglishWordNetAtomBridgeEntries({
    entries: originalCatalog.entries,
    resolveTarget: prepared.resolveWord
  });
  const curatedLocks = curatedAtomLocks(vocabularyReviews, groups);
  const collidedAtoms = [...groups.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([atom]) => atom);
  const pyacDirectory = path.resolve(ROOT, config["pyac-dictionary-directory"]);
  const pyacSnapshot = await loadPyacAtomWordNetEvidence(collidedAtoms, { dictionaryDirectory: pyacDirectory });
  const worklist = buildEnglishWordNetAtomCollisionWorklist({
    groups,
    atomCoverage: prepared.atomCoverage,
    pyacEvidence: pyacSnapshot.evidenceByAtom,
    curatedLocks,
    wordnetIndex: prepared.wordnetIndex,
    rankForEnglish: prepared.rankForEnglish,
    senseTagCounts: prepared.senseTagCounts
  });
  const originalReviews = await loadEnglishWordNetAtomCollisionReviews();
  const candidateHash = hashEnglishWordNetAtomCollisionWorklist(worklist);
  const sourceHash = sha256(stableJson({
    allocationSource: prepared.sourceHash,
    bridgeCatalog: originalCatalogHash,
    pyacSource: pyacSnapshot.sourceHash,
    vocabularyReviews: sha256(vocabularyReviewSource)
  }));
  const coverageHash = sha256(stableJson({
    allocationCoverage: prepared.coverageHash,
    candidateHash,
    pyacSource: pyacSnapshot.sourceHash,
    vocabularyReviews: sha256(vocabularyReviewSource)
  }));
  const promptRevision = ENGLISH_WORDNET_ATOM_COLLISION_REFINERY_PROMPT_REVISION;
  const runId = `wordnet-atom-collision-${pyacSnapshot.sourceHash.slice(0, 10)}-${candidateHash.slice(0, 10)}-${promptRevision}`;
  const artifactDirectory = path.join(ARTIFACT_ROOT, runId);
  const batchConfig = {
    ...config,
    "batch-max-chars": Math.min(config["batch-max-chars"], Math.floor(linkerConfig.promptMaxTokens * 2.4)),
    "max-output-tokens": Math.min(config["max-output-tokens"], linkerConfig.modelCard.safeOutputTokens)
  };
  const submit = await createDefaultQueuedMindTranslationVocabularySubmitter({
    model: config.model,
    responseFormat: ENGLISH_WORDNET_ATOM_SENSE_RESPONSE_FORMAT,
    maxOutputTokens: batchConfig["max-output-tokens"]
  });
  const result = await runEnglishWordNetAtomSenseSweep({
    worklist,
    sourceHash,
    coverageHash,
    model: config.model,
    artifactDirectory,
    config: batchConfig,
    submit,
    awaitHandle: awaitTranslationGpuDuty,
    runId,
    promptRevision,
    buildPrompt: buildEnglishWordNetAtomCollisionPrompt,
    parseResponse: parseEnglishWordNetAtomCollisionDecisionResponse,
    allowActiveCandidates: true,
    maxBatches,
    onBatch: ({ batchIndex, decisions, skipped }) => {
      const selected = decisions.filter((row) => row.status === "select").length;
      const uncertain = decisions.filter((row) => row.status === "uncertain").length;
      const noFit = decisions.filter((row) => row.status === "no-fit").length;
      process.stderr.write(`[wordnet-atom-collision] batch ${batchIndex} ${skipped ? "checkpointed locally" : "completed"}; selected=${selected}, uncertain=${uncertain}, no-fit=${noFit}\n`);
      if (batchIndex === 1) {
        for (const row of decisions.slice(0, 4)) {
          process.stderr.write(`[wordnet-atom-collision] sample ${JSON.stringify({ atom: row.pyac, selectedSense: row.candidate?.source ?? null, status: row.status, rationale: row.rationale })}\n`);
        }
      }
    },
    onDispatch: ({ firstBatchIndex, lastBatchIndex, count }) => {
      process.stderr.write(`[wordnet-atom-collision] dispatching ${count} batches (${firstBatchIndex}-${lastBatchIndex}) to Housekeeper\n`);
    }
  });
  if (result.status !== "complete") {
    return {
      ...result,
      housekeeperHost: new URL(housekeeperUrl).host,
      queueBefore,
      collisionGroups: worklist.length,
      pyacEntriesFound: pyacSnapshot.foundCount,
      activated: 0
    };
  }

  const latestCatalog = await readFile(ENGLISH_WORDNET_BRIDGE_CONFIG_URL, "utf8");
  if (sha256(latestCatalog) !== originalCatalogHash) {
    throw new Error(`WordNet bridge catalog changed during atom collision review; checkpoints remain at ${artifactDirectory}`);
  }
  const latestPyacSourceHash = await hashPyacWordNetEvidenceSource(pyacDirectory);
  if (latestPyacSourceHash !== pyacSnapshot.sourceHash) {
    throw new Error(`Pyac dictionary changed during atom collision review; checkpoints remain at ${artifactDirectory}`);
  }

  const reviewRecords = new Map(originalReviews.records);
  const itemById = new Map(worklist.map((item) => [item.id, item]));
  for (const decision of result.records) {
    const item = itemById.get(decision.id);
    const next = reviewRecordForCollisionDecision({
      decision,
      item,
      model: config.model,
      promptRevision,
      previousReview: originalReviews.records.get(decision.id)
    });
    reviewRecords.set(decision.id, next);
  }
  const activation = applyEnglishWordNetAtomCollisionDecisions({
    catalog: originalCatalog,
    groups,
    decisions: result.records,
    model: config.model,
    promptRevision,
    runId
  });
  const reviewSource = renderEnglishWordNetAtomCollisionReviews({
    runId,
    pyacSourceHash: pyacSnapshot.sourceHash,
    records: [...reviewRecords.values()]
  });
  const finalCatalog = parseEnglishWordNetBridgeCatalog(activation.catalogSource);
  const finalGroups = groupEnglishWordNetAtomBridgeEntries({
    entries: finalCatalog.entries,
    resolveTarget: prepared.resolveWord
  });
  for (const decision of result.records.filter((row) => row.status === "select")) {
    const atom = decision.id.slice("atom:".length);
    const remaining = finalGroups.get(atom) ?? [];
    if (remaining.length !== 1 || remaining[0].source !== decision.source) {
      throw new Error(`atom collision activation did not leave exactly the selected sense for ${atom}`);
    }
  }
  const activeReviews = activeEnglishWordNetAtomCollisionReviews({
    reviews: parseEnglishWordNetAtomCollisionReviews(reviewSource).records,
    bridgeEntries: finalCatalog.entries,
    resolveTarget: prepared.resolveWord
  });
  for (const decision of result.records.filter((row) => row.status === "select")) {
    if (!activeReviews.reviews.has(decision.id)) {
      throw new Error(`atom collision exclusion record did not activate for ${decision.id}`);
    }
  }

  const activationPath = path.join(artifactDirectory, "activation.pya");
  const selected = result.records.filter((row) => row.status === "select").map((row) => ({
    atom: row.pyac,
    winner: row.source,
    definition: row.candidate?.definition ?? "",
    dropped: (groups.get(row.pyac) ?? []).filter((entry) => entry.source !== row.source).map((entry) => entry.source),
    rationale: row.rationale
  }));
  const uncertain = result.records.filter((row) => row.status === "uncertain").map((row) => ({
    atom: row.pyac, candidates: row.candidateSources ?? itemById.get(row.id)?.candidates.map((candidate) => candidate.source) ?? [], rationale: row.rationale
  }));
  const noFit = result.records.filter((row) => row.status === "no-fit").map((row) => ({
    atom: row.pyac, candidates: itemById.get(row.id)?.candidates.map((candidate) => candidate.source) ?? [], rationale: row.rationale
  }));
  await atomicWrite(activationPath, activationArtifact({
    runId,
    model: config.model,
    sourceHash,
    selected,
    uncertain,
    noFit
  }));
  await atomicWrite(fileURLToPath(ENGLISH_WORDNET_ATOM_COLLISION_REVIEWS_URL), reviewSource);
  if (activation.removedSources.length > 0) {
    await atomicWrite(fileURLToPath(ENGLISH_WORDNET_BRIDGE_CONFIG_URL), activation.catalogSource);
  }
  const queueAfter = await housekeeper.getQueue();
  return {
    runId,
    artifactDirectory,
    activationPath,
    model: config.model,
    housekeeperHost: new URL(housekeeperUrl).host,
    status: result.status,
    collisionGroups: worklist.length,
    pyacEntriesFound: pyacSnapshot.foundCount,
    curatedLocksApplied: curatedLocks.size,
    pyacExactCitationGroups: worklist.filter((item) => item.candidates.some((candidate) => candidate.pyacExactCitation)).length,
    selected: result.selected,
    uncertain: result.uncertain,
    noFit: result.noFit,
    remaining: result.remainingCount,
    removedLinks: activation.removedSources.length,
    singleSenseAtoms: activation.selectedCount,
    retainedPriorDecisions: result.records.filter((row) => row.status !== "select"
      && originalReviews.records.get(row.id)?.status === "select").length,
    exclusionSourcesAvailableForCompoundPass: activeReviews.excludedSources.size,
    queueBefore,
    queueAfter: queueBusyState(queueAfter)
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runWordNetAtomCollisionRefinery().then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }).catch((error) => {
    process.stderr.write(`${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  });
}
