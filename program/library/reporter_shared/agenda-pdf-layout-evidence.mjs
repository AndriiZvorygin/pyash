import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

function readPdfLayoutPages(pdfPath) {
  try {
    const output = execFileSync("pdftotext", ["-layout", pdfPath, "-"], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return String(output || "").split("\f").map((page) => page.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function words(value = "") {
  return new Set(String(value || "").toLocaleLowerCase("en-CA").match(/[\p{L}\p{N}]{3,}/gu) || []);
}

export function selectRelevantPdfLayoutPages(sourceText = "", pages = [], { maxPages = 3 } = {}) {
  const sourceWords = words(sourceText);
  if (!sourceWords.size) return [];
  return (Array.isArray(pages) ? pages : [])
    .map((text, index) => {
      const pageText = String(text || "").trim();
      const pageWords = words(pageText);
      let sharedWords = 0;
      for (const word of pageWords) if (sourceWords.has(word)) sharedWords += 1;
      const overlapRatio = sharedWords / Math.max(1, Math.min(sourceWords.size, pageWords.size));
      return { page: index + 1, text: pageText, sharedWords, overlapRatio };
    })
    .filter((row) => row.text && row.text.length <= 20_000 && row.sharedWords >= 6 && row.overlapRatio >= 0.18)
    .sort((a, b) => b.overlapRatio - a.overlapRatio || b.sharedWords - a.sharedWords || a.page - b.page)
    .slice(0, Math.max(1, Math.min(8, Number(maxPages) || 3)))
    .sort((a, b) => a.page - b.page);
}

function attachmentEvidenceText(sourceText, title) {
  const source = String(sourceText || "").trim();
  const marker = `Attachment: ${String(title || "").trim()}`;
  const index = source.toLocaleLowerCase("en-CA").indexOf(marker.toLocaleLowerCase("en-CA"));
  if (index < 0) return source;
  const afterMarker = source.slice(index + marker.length);
  const bodyStart = afterMarker.indexOf("\n\n");
  const rest = bodyStart >= 0 ? afterMarker.slice(bodyStart + 2) : afterMarker;
  const nextAttachment = rest.search(/\n\s*---\s*\n\s*Attachment:\s*/iu);
  return (nextAttachment >= 0 ? rest.slice(0, nextAttachment) : rest).trim() || source;
}

function attachmentForTitle(title, attachments, diagnostics, sourceText) {
  const rows = (Array.isArray(attachments) ? attachments : [])
    .map((attachment, index) => ({ attachment: attachment || {}, diagnostic: diagnostics[index] || {} }))
    .filter(({ attachment }) => String(attachment?.label || "").trim() === String(title || "").trim());
  if (rows.length === 1) return rows[0];
  const urlMatches = rows.filter(({ attachment }) => {
    const url = String(attachment?.url || "").trim();
    return url && String(sourceText || "").includes(url);
  });
  return urlMatches.length === 1 ? urlMatches[0] : null;
}

export function addPdfTableLayoutEvidenceToAgendaChunk({
  sourceText = "",
  structuredAttachmentTitle = "",
  attachments = [],
  attachmentDiagnostics = [],
  tableLayoutPagesByPdf = new Map(),
  readLayoutPages = readPdfLayoutPages,
} = {}) {
  const source = String(sourceText || "").trim();
  const title = String(structuredAttachmentTitle || "").trim();
  if (!source || !title || !(tableLayoutPagesByPdf instanceof Map)) return { sourceExcerpt: source };

  const row = attachmentForTitle(title, attachments, attachmentDiagnostics, source);
  const pdfPath = String(row?.diagnostic?.local_file || row?.diagnostic?.local_path || "").trim();
  if (!pdfPath || !fs.existsSync(pdfPath)) return { sourceExcerpt: source };
  try {
    const descriptor = fs.openSync(pdfPath, "r");
    const signature = Buffer.alloc(5);
    fs.readSync(descriptor, signature, 0, signature.length, 0);
    fs.closeSync(descriptor);
    if (signature.toString("ascii") !== "%PDF-") return { sourceExcerpt: source };
  } catch {
    return { sourceExcerpt: source };
  }

  const resolvedPdfPath = path.resolve(pdfPath);
  let pages = tableLayoutPagesByPdf.get(resolvedPdfPath);
  if (!Array.isArray(pages)) {
    pages = readLayoutPages(resolvedPdfPath);
    if (!Array.isArray(pages) || !pages.length) return { sourceExcerpt: source };
    tableLayoutPagesByPdf.set(resolvedPdfPath, pages);
  }
  const evidenceSource = attachmentEvidenceText(source, title);
  const selectedPages = selectRelevantPdfLayoutPages(evidenceSource, pages);
  if (!selectedPages.length) return { sourceExcerpt: source };

  const pageEvidence = selectedPages.map((page) => (
    `PDF TABLE-LAYOUT SOURCE EVIDENCE — ${title}, page ${page.page}:\n${page.text}`
  )).join("\n\n");
  return { sourceExcerpt: `${source}\n\n${pageEvidence}` };
}
