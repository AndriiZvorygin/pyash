// Stage 3 may use its full eight-hour budget, so enclosing stages need room
// for preparation, validation, and publication within the watchdog's limit.
export const REPORTER_FULL_PIPELINE_TIMEOUT_MS = 9 * 60 * 60 * 1000;
export const REPORTER_MEETING_TIMEOUT_MS = 9 * 60 * 60 * 1000 + 30 * 60 * 1000;
export const REPORTER_ENTRY_TIMEOUT_MS = 9 * 60 * 60 * 1000 + 45 * 60 * 1000;
