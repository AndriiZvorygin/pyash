import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ESPEAK_NG_VOICES = Object.freeze({
  zh: "cmn-latn-pinyin",
  es: "es",
  en: "en-us",
  hi: "hi",
  ar: "ar",
  pt: "pt",
  bn: "bn",
  ru: "ru",
  pa: "pa",
  de: "de",
  id: "id",
  te: "te",
  ta: "ta",
  vi: "vi",
  ko: "ko",
  fr: "fr-fr",
  mr: "mr",
  ur: "ur",
  tr: "tr",
  it: "it",
  zhy: "yue-latn-jyutping",
  gu: "gu",
  fa: "fa",
  pl: "pl",
  kn: "kn",
  ml: "ml",
  my: "my",
  sw: "sw",
  am: "am",
  ro: "ro",
  az: "az",
  nl: "nl",
  ku: "ku",
  ne: "ne",
  si: "si",
  hu: "hu",
  el: "el",
  cs: "cs",
  sv: "sv",
  ka: "ka"
});

function invalid(message, details = {}) {
  const error = new Error(message);
  error.code = "invalid-espeak-phonetic-evidence";
  error.details = details;
  return error;
}

function cleanText(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

function normalizeIpa(value) {
  return cleanText(value).replace(/[\u200b-\u200f\ufeff]/gu, "").replace(/\s+/gu, " ");
}

export async function transcribeAtomPhoneticEvidence(translations, {
  binary = process.env.PYA_ESPEAK_BIN || "espeak-ng",
  execute = execFileAsync
} = {}) {
  if (!Array.isArray(translations) || translations.length === 0) {
    throw invalid("eSpeak-NG requires at least one translated surface");
  }
  const start = Date.now();
  const seen = new Set();
  const entries = [];
  for (const row of translations) {
    const language = cleanText(row?.language).toLowerCase();
    const voice = ESPEAK_NG_VOICES[language];
    const surface = cleanText(row?.surface);
    const pronunciation = cleanText(row?.pronunciation) || surface;
    if (!voice || !surface || !pronunciation) {
      throw invalid("eSpeak-NG input requires a supported language, surface, and pronunciation", { language });
    }
    if (seen.has(language)) continue;
    if ((language === "zh" || language === "zhy") && /\p{Script=Han}/u.test(pronunciation)) {
      throw invalid("Chinese eSpeak-NG input requires Pinyin or Jyutping rather than Han characters", { language, surface });
    }
    const { stdout } = await execute(binary, ["-q", "--ipa=3", "-v", voice, pronunciation], {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 1024 * 1024
    });
    const transcription = normalizeIpa(stdout);
    if (!transcription) throw invalid("eSpeak-NG returned an empty IPA transcription", { language, surface, voice });
    entries.push({
      language,
      transcription,
      source: `eSpeak-NG IPA output from voice ${voice} for ${JSON.stringify(surface)}`
    });
    seen.add(language);
  }
  return { provider: "espeak-ng", durationMs: Date.now() - start, entries };
}

export async function runEspeakPhoneticTasks(tasks, {
  checkpointTasks = new Map(),
  parallelism = 1,
  transcribe = transcribeAtomPhoneticEvidence,
  persist = async () => {},
  onProgress = () => {}
} = {}) {
  if (!Array.isArray(tasks) || !(checkpointTasks instanceof Map)) {
    throw invalid("eSpeak-NG tasks require an array and a checkpoint task map");
  }
  const pending = tasks.filter((task) => !checkpointTasks.get(task.key)?.result);
  const concurrency = Math.max(1, Math.trunc(Number(parallelism) || 1));
  const errors = [];
  for (let cursor = 0; cursor < pending.length; cursor += concurrency) {
    const wave = pending.slice(cursor, cursor + concurrency);
    const completions = await Promise.allSettled(wave.map(async (task) => {
      const startedAt = new Date().toISOString();
      const result = await transcribe(task.translations);
      return { task, result, startedAt, completedAt: new Date().toISOString() };
    }));
    for (const completion of completions) {
      if (completion.status === "rejected") {
        errors.push(completion.reason);
        continue;
      }
      const { task, result, startedAt, completedAt } = completion.value;
      checkpointTasks.set(task.key, {
        ...task,
        translations: undefined,
        status: "completed",
        startedAt,
        completedAt,
        durationMs: result.durationMs,
        result
      });
    }
    await persist();
    onProgress({ completed: Math.min(cursor + wave.length, pending.length), total: pending.length });
  }
  if (errors.length) throw errors[0];
  return { completed: pending.length, total: pending.length };
}
