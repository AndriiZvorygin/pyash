function sectionHeading(line = "") {
  const match = String(line || "").trim().match(/^##\s+(.+?)\s*#*\s*$/u);
  return match ? match[1].trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-CA") : "";
}

function sectionBody(lines, start) {
  let end = lines.length;
  for (let index = start; index < lines.length; index += 1) {
    if (sectionHeading(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

function emptySections() {
  return { lead: "", topNews: "", whyMatters: "", watchNext: "" };
}

const GENERIC_AGENDA_TITLE_TOKENS = new Set([
  "about", "adoption", "agenda", "amendment", "application", "applications", "appointed", "appointment", "appointments",
  "board", "bylaw", "bylaws", "closed", "committee", "council", "correspondence", "county", "discussion", "draft",
  "for", "from", "grey", "information", "item", "items", "letter", "meeting", "memo", "memorandum", "minor",
  "member", "members", "municipal", "municipality", "new", "of", "on", "ontario", "other", "plan", "planning",
  "provincial", "proposal", "proposed",
  "recommendation", "recommendations", "report", "reports", "representation", "resolution", "staff", "term", "terms",
  "specification", "standard", "the", "their", "to", "township", "update", "updates", "whole", "with",
]);

function normalizeAgendaCoverageToken(token = "") {
  const value = String(token || "").toLocaleLowerCase("en-CA");
  if (value.length > 4 && value.endsWith("ies")) return `${value.slice(0, -3)}y`;
  if (value.length > 4 && value.endsWith("s") && !value.endsWith("ss")) return value.slice(0, -1);
  return value;
}

function agendaTitleTokens(value = "") {
  return [...new Set((String(value || "")
    .toLocaleLowerCase("en-CA")
    .match(/[\p{L}\p{N}]+/gu) || []).map(normalizeAgendaCoverageToken))]
    .filter((token) => token.length >= 4 && !/^\d+$/u.test(token) && !GENERIC_AGENDA_TITLE_TOKENS.has(token));
}

export function readGeneratedAgendaPreviewSummarySections(markdown = "") {
  const lines = String(markdown || "").replace(/\r\n?/gu, "\n").split("\n");
  const titleIndex = lines.findIndex((line) => /^#\s+Whole Meeting Summary\s*#*\s*$/iu.test(String(line || "").trim()));
  if (titleIndex < 0) return emptySections();

  let leadEnd = lines.length;
  for (let index = titleIndex + 1; index < lines.length; index += 1) {
    if (sectionHeading(lines[index])) {
      leadEnd = index;
      break;
    }
  }

  const sections = emptySections();
  sections.lead = lines.slice(titleIndex + 1, leadEnd).join("\n").trim();
  for (let index = titleIndex + 1; index < lines.length; index += 1) {
    const heading = sectionHeading(lines[index]);
    if (!heading) continue;
    const start = index + 1;
    if (heading === "top newsworthy developments") {
      sections.topNews = sectionBody(lines, start);
    } else if (heading === "why it matters") {
      sections.whyMatters = sectionBody(lines, start);
    } else if (heading === "watch next") {
      sections.watchNext = sectionBody(lines, start);
    }
  }
  return sections;
}

export function composeAgendaPreviewSummaryWithGeneratedLead(candidateMarkdown = "", generatedLead = "") {
  const sections = readGeneratedAgendaPreviewSummarySections(candidateMarkdown);
  const lead = String(generatedLead || "").trim();
  if (!lead) throw new Error("generated whole-agenda summary lead is empty");
  const requiredSections = [
    ["Top Newsworthy Developments", sections.topNews],
    ["Why It Matters", sections.whyMatters],
    ["Watch Next", sections.watchNext],
  ];
  if (requiredSections.some(([, body]) => !String(body || "").trim())) {
    throw new Error("whole-agenda summary candidate is missing a generated section");
  }
  return [
    "# Whole Meeting Summary",
    lead,
    ...requiredSections.flatMap(([heading, body]) => [`## ${heading}`, String(body).trim()]),
  ].join("\n\n");
}

export function validateGeneratedAgendaPreviewSummary(markdown = "", { minimumLeadLength = 90 } = {}) {
  const source = String(markdown || "").replace(/\r\n?/gu, "\n");
  if (!source.split("\n").some((line) => /^#\s+Whole Meeting Summary\s*#*\s*$/iu.test(line.trim()))) {
    return "Return the complete Markdown summary with the exact heading `# Whole Meeting Summary`, followed by the three required section headings. Do not return plain prose or change the heading levels.";
  }

  const sections = readGeneratedAgendaPreviewSummarySections(source);
  const missing = [
    !sections.lead || sections.lead.length < minimumLeadLength ? "a complete opening summary" : "",
    !sections.topNews ? "the Top Newsworthy Developments section" : "",
    !sections.whyMatters ? "the Why It Matters section" : "",
    !sections.watchNext ? "the Watch Next section" : "",
  ].filter(Boolean);

  return missing.length
    ? `The prior response omitted required content: ${missing.join(", ")}. Return the entire summary with these exact Markdown headings: # Whole Meeting Summary; ## Top Newsworthy Developments; ## Why It Matters; ## Watch Next. Keep every section non-empty.`
    : "";
}

export function validateAgendaPreviewSummaryCoverage(markdown = "", agendaItems = []) {
  const summaryTokens = new Set(agendaTitleTokens(markdown));
  const substantive = (Array.isArray(agendaItems) ? agendaItems : [])
    .filter((item) => String(item?.sourceEvidenceStatus || "").trim().toLowerCase() === "substantive")
    .map((item) => ({ item, title: String(item?.title || "").replace(/\s+/gu, " ").trim() }))
    .map((row) => ({ ...row, tokens: agendaTitleTokens(row.title) }))
    .filter((row) => row.title && row.tokens.length);
  const titleFrequency = new Map();
  for (const row of substantive) {
    for (const token of row.tokens) titleFrequency.set(token, (titleFrequency.get(token) || 0) + 1);
  }

  const missing = [];
  for (const row of substantive) {
    const distinctiveTokens = row.tokens.filter((token) => titleFrequency.get(token) <= 2);
    const anchors = distinctiveTokens.length ? distinctiveTokens : row.tokens;
    const required = Math.min(3, Math.max(1, Math.ceil(anchors.length / 2)));
    const matched = anchors.reduce((count, token) => count + Number(summaryTokens.has(token)), 0);
    if (matched < required) {
      const identity = [String(row.item?.item || "").trim(), row.title].filter(Boolean).join(" ");
      missing.push(identity.slice(0, 200));
    }
  }

  return missing.length
    ? `The prior response omitted substantive structured agenda items: ${missing.join("; ")}. Cover each item using the supplied source and its structured agenda identity; do not invent details.`
    : "";
}

export function validateGeneratedAgendaPreviewSummaryCoverage(markdown = "", agendaItems = []) {
  const sections = readGeneratedAgendaPreviewSummarySections(markdown);
  return validateAgendaPreviewSummaryCoverage(sections.lead, agendaItems);
}
