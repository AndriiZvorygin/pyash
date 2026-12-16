const DEFAULT_MODEL_TIMEOUT_MS = 300_000;
const DEFAULT_MODEL_ATTEMPTS = 9;
const DEFAULT_RETRY_DELAY_MS = 1_500;
export const AGENDA_STAGE3_MIN_TIMEOUT_MS = 10 * 60 * 1000;
export const AGENDA_STAGE3_MAX_TIMEOUT_MS = 8 * 60 * 60 * 1000;

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function chapterCount(units) {
  return (Array.isArray(units) ? units : []).reduce((total, unit) => {
    const chapters = Array.isArray(unit?.["child chapters"])
      ? unit["child chapters"].length
      : Array.isArray(unit?.chapters)
        ? unit.chapters.length
        : 0;
    return total + Math.max(1, chapters);
  }, 0);
}

export function estimateAgendaStage3TimeoutMs(groundedUnits = []) {
  const modelTimeoutMs = positiveInteger(process.env.AGENDA_STAGE3_OLLAMA_TIMEOUT_MS, DEFAULT_MODEL_TIMEOUT_MS);
  const modelAttempts = positiveInteger(process.env.AGENDA_STAGE3_OLLAMA_ATTEMPTS, DEFAULT_MODEL_ATTEMPTS);
  const retryDelayMs = positiveInteger(process.env.AGENDA_STAGE3_OLLAMA_RETRY_DELAY_MS, DEFAULT_RETRY_DELAY_MS);
  const chapters = chapterCount(groundedUnits);
  if (!chapters) return AGENDA_STAGE3_MIN_TIMEOUT_MS;
  const delayBudget = retryDelayMs * ((modelAttempts * (modelAttempts - 1)) / 2);
  const perChapterBudget = modelTimeoutMs * modelAttempts + delayBudget;
  const estimated = Math.ceil(chapters * perChapterBudget);
  return Math.max(AGENDA_STAGE3_MIN_TIMEOUT_MS, Math.min(AGENDA_STAGE3_MAX_TIMEOUT_MS, estimated));
}
