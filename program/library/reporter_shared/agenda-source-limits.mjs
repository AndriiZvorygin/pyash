import { resolveTextBackend } from "../../runtime/gpu/text-model.mjs";

const DEFAULT_AGENDA_CHAPTER_SOURCE_CHARS = 8_000;
const MAX_AGENDA_CHAPTER_SOURCE_CHARS = 96_000;

function positiveInteger(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function agendaChapterSourceLimit(env = process.env, contextLength = 0) {
  const configured = positiveInteger(env?.AGENDA_CHAPTER_MAX_SOURCE_CHARS);
  if (configured) return Math.max(2_000, configured);

  const context = positiveInteger(contextLength);
  if (!context) return DEFAULT_AGENDA_CHAPTER_SOURCE_CHARS;
  return Math.max(
    2_000,
    Math.min(MAX_AGENDA_CHAPTER_SOURCE_CHARS, Math.floor(context * 0.35)),
  );
}

export async function resolveAgendaChapterSourceLimit({
  env = process.env,
  cwd = process.cwd(),
} = {}) {
  if (positiveInteger(env?.AGENDA_CHAPTER_MAX_SOURCE_CHARS)) {
    return agendaChapterSourceLimit(env);
  }

  const backend = resolveTextBackend("", { env, cwd }).toLowerCase();
  if (!backend.includes("strata")) return agendaChapterSourceLimit(env);

  try {
    const [{ resolveGpuHousekeeperUrl }, { createGpuHousekeeperAdapter }] = await Promise.all([
      import("../../runtime/gpu/managed-ollama.mjs"),
      import("../../runtime/gpu/housekeeper_adapter.mjs"),
    ]);
    const baseUrl = resolveGpuHousekeeperUrl({ env, cwd });
    if (!baseUrl) return agendaChapterSourceLimit(env);
    const housekeeper = createGpuHousekeeperAdapter({ baseUrl });
    const context = await housekeeper.getStrataContext({ timeoutMs: 5_000 });
    return agendaChapterSourceLimit(env, context?.contextLength || context?.defaultContextLength);
  } catch {
    return agendaChapterSourceLimit(env);
  }
}
