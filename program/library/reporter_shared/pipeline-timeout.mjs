/**
 * Scale a child-process deadline with recording length while retaining a
 * meaningful minimum for short meetings.  The caller owns the outer pipeline
 * deadline; this helper only prevents long recordings from being killed by a
 * short fixed stage timeout.
 */
export function scaleTimeout(baseMs, durationSeconds = 0, multiplier = 1) {
  const base = Number.isFinite(Number(baseMs)) ? Math.max(0, Number(baseMs)) : 0;
  const duration = Number.isFinite(Number(durationSeconds)) ? Math.max(0, Number(durationSeconds)) : 0;
  const factor = Number.isFinite(Number(multiplier)) ? Math.max(0, Number(multiplier)) : 0;
  return Math.ceil(Math.max(base, base + duration * 1000 * factor));
}
