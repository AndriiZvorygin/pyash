function agendaIdentityLines(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const identity = [String(item?.item || "").trim(), String(item?.title || "").trim()].filter(Boolean).join(" ");
      if (!identity) return "";
      const attachments = (Array.isArray(item?.attachments) ? item.attachments : [])
        .map((attachment) => String(attachment?.label || "").trim())
        .filter(Boolean);
      return `- ${identity}${attachments.length ? `; source attachments: ${attachments.join("; ")}` : ""}`;
    })
    .filter(Boolean)
    .join("\n");
}

export function estimateAgendaPreviewFinalizerTokens({ substantiveTopicCount = 0, sourceSectionCount = 0 } = {}) {
  const topics = Math.max(0, Number.parseInt(String(substantiveTopicCount), 10) || 0);
  const sections = Math.max(0, Number.parseInt(String(sourceSectionCount), 10) || 0);
  const targetWords = Math.max(700, 250 + (topics * 44) + (sections * 18));
  return Math.min(8000, Math.max(3200, Math.ceil(targetWords * 2)));
}

export async function finalizeUpcomingAgendaPreviewText({
  candidateText = "",
  sourceText = "",
  scheduleContext = "",
  formatGuidance = "",
  agendaItems = [],
  maxRepairAttempts = 5,
  validateGenerated = () => "",
  ask,
} = {}) {
  const source = String(sourceText || "").trim();
  if (!source) throw new Error("agenda preview finalization source is empty; job remains retryable");
  if (typeof ask !== "function") throw new TypeError("agenda preview finalization requires an LLM request function");

  const attempts = Math.max(1, Math.min(10, Number.parseInt(String(maxRepairAttempts), 10) || 5));
  let priorCandidate = String(candidateText || "").trim();
  let lastFailure = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const retryInstruction = attempt === 1
      ? "Produce the final text now, using only the supplied source."
      : attempt % 2 === 0
        ? "Re-read the complete source and rewrite the candidate from scratch. Preserve the requested shape and do not add unsupported details."
        : "Repair the prior response while preserving only source-supported claims. Return the complete requested text, with no explanation or preamble.";
    const messages = [
      {
        role: "system",
        content: [
          "You edit upcoming municipal agenda preview text.",
          "Treat the supplied agenda source as the factual authority. Preserve its timing, status, scope, and attachment ownership.",
          "Do not turn planned or proposed actions into completed events, and do not add facts from outside the source.",
          "Return only the requested text. Do not replace missing facts with guesses or a generic summary.",
        ].join(" "),
      },
      {
        role: "user",
        content: [
          `FORMAT GUIDANCE:\n${String(formatGuidance || "Preserve the candidate's requested form.").trim()}`,
          scheduleContext ? `SCHEDULE CONTEXT:\n${String(scheduleContext).trim()}` : "",
          agendaIdentityLines(agendaItems) ? `STRUCTURED AGENDA IDENTITIES AND ATTACHMENT OWNERSHIP:\n${agendaIdentityLines(agendaItems)}` : "",
          `COMPLETE AUTHORITATIVE SOURCE:\n${source}`,
          priorCandidate ? `CANDIDATE TO FINALIZE:\n${priorCandidate}` : "No candidate text was supplied; generate the requested text from the source.",
          lastFailure ? `PRIOR ATTEMPT ISSUE:\n${lastFailure}` : "",
          retryInstruction,
        ].filter(Boolean).join("\n\n"),
      },
    ];

    try {
      const generated = String(await ask(messages) || "").trim();
      if (!generated) {
        lastFailure = "The previous response was empty. Return non-empty text that follows the format guidance.";
        priorCandidate = "";
        continue;
      }

      const validationIssue = String(validateGenerated(generated) || "").trim();
      if (validationIssue) {
        lastFailure = validationIssue.slice(0, 500);
        priorCandidate = generated;
        continue;
      }

      return generated;
    } catch (error) {
      lastFailure = String(error?.message || error || "LLM request failed").slice(0, 500);
    }
  }

  throw new Error(`agenda preview finalization returned no generated text after ${attempts} attempts; job remains retryable${lastFailure ? ` (${lastFailure})` : ""}`);
}
