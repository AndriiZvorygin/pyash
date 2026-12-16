/**
 * Shared structural identity helpers for canonical agenda headings.
 * These helpers classify only the agenda code at the beginning of a heading;
 * they never infer prose or meeting outcomes.
 */

export function agendaItemCodeFromHeading(heading = "") {
  const text = String(heading || "").trim();
  const match = text.match(/^(?:section\s+)?(\d{1,3}(?:\.[a-z])?)(?=\s|[):.-]|$)/iu);
  return String(match?.[1] || "").toLowerCase();
}

export function isStructuralAgendaParent(section = {}, sections = []) {
  const parent = agendaItemCodeFromHeading(section?.heading || section?.title || "");
  if (!parent || parent.includes(".")) return false;
  const prefix = `${parent}.`;
  return (Array.isArray(sections) ? sections : []).some((candidate) => {
    const code = agendaItemCodeFromHeading(candidate?.heading || candidate?.title || "");
    return code.startsWith(prefix);
  });
}
