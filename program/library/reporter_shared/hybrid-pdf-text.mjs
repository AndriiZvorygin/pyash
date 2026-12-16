import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { requestManagedOllamaChat } from "../../runtime/gpu/managed-ollama.mjs";
import { resolveTextModel } from "../../runtime/gpu/text-model.mjs";


function normalize(value = "") {
  return String(value).replace(/[\u00a0\u2007\u202f]/gu, " ").replace(/\s+/gu, " ").trim();
}

function wordCount(value = "") {
  return normalize(value).split(/\s+/u).filter(Boolean).length;
}

function isImageOnlyPageText(value = "") {
  return normalize(value).toUpperCase() === "[[IMAGE ONLY PAGE]]";
}

const IMAGE_ONLY_PAGE_CLASSIFICATION_PROMPT = [
  "Classify the visual role of this entire municipal report page, not its words.",
  "Return exactly one marker: [[IMAGE ONLY PAGE]], [[SUBSTANTIVE DOCUMENT PAGE]], or [[UNCERTAIN PAGE]].",
  "Use [[IMAGE ONLY PAGE]] only for a decorative photograph, image collage, section divider, illustration, logo/banner, or other visual page with no substantive report information.",
  "A short section heading, logo, room label, or incidental sign does not make a photograph-only page substantive.",
  "Use [[SUBSTANTIVE DOCUMENT PAGE]] if the page contains substantive report text, a table, chart data, findings, recommendations, budget information, or other document content.",
  "Use [[UNCERTAIN PAGE]] if the page cannot be classified confidently. Do not transcribe, summarize, or explain the page.",
].join(" ");

export function isPaginationOnlyPageText(value = "", page = 0, totalPages = 0) {
  const text = normalize(value);
  if (!text || !Number.isInteger(page) || page < 1) return false;
  const total = Number.isInteger(totalPages) && totalPages >= page ? totalPages : 0;
  const printedPage = text.match(/^0*(\d{1,4})$/u);
  if (printedPage && Number(printedPage[1]) === page) return true;
  return text === String(page)
    || text.toLowerCase() === `page ${page}`
    || (total > 0 && (
      text.toLowerCase() === `${page} of ${total}`
      || text.toLowerCase() === `page ${page} of ${total}`
    ));
}

function decodeXmlText(value = "") {
  return String(value || "")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/&#(\d+);/gu, (_match, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&#x([\da-f]+);/giu, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function xmlAttribute(attributes = "", name = "") {
  const escapedName = String(name || "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = String(attributes || "").match(new RegExp(`\\b${escapedName}\\s*=\\s*([\"'])(.*?)\\1`, "iu"));
  if (!match) return NaN;
  const value = Number(match[2]);
  return Number.isFinite(value) ? value : NaN;
}

export function formatPdfTableLayoutEvidence(bboxXml = "", { pageNumber = 0 } = {}) {
  const rows = [];
  for (const match of String(bboxXml || "").matchAll(/<word\b([^>]*)>([\s\S]*?)<\/word>/giu)) {
    const [, attributes, rawText] = match;
    const text = decodeXmlText(rawText).replace(/\s+/gu, " ").trim();
    const xMin = xmlAttribute(attributes, "xMin");
    const xMax = xmlAttribute(attributes, "xMax");
    const yMin = xmlAttribute(attributes, "yMin");
    const yMax = xmlAttribute(attributes, "yMax");
    if (!text || !Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) continue;
    const x = (xMin + xMax) / 2;
    const y = (yMin + yMax) / 2;
    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= 1.5);
    if (!row) {
      row = { y, words: [] };
      rows.push(row);
    }
    row.words.push({ x, text });
  }
  if (!rows.length) return "";
  const formattedRows = rows
    .sort((a, b) => a.y - b.y)
    .map((row) => row.words
      .sort((a, b) => a.x - b.x)
      .map((word) => `x=${word.x.toFixed(1)} ${JSON.stringify(word.text)}`)
      .join(" | "))
    .filter(Boolean);
  return [`PDF table layout evidence (page ${Number(pageNumber) || "unknown"}):`, ...formattedRows].join("\n");
}

export function isPdfTableLikeText(value = "") {
  const lines = String(value || "").split(/\r?\n/u).map((line) => line.trimEnd()).filter((line) => line.trim());
  const spacedColumnLines = lines.filter((line) => (line.match(/\S(?: {2,}|\t+)\S/gu) || []).length >= 2);
  return spacedColumnLines.length >= 2 && lines.length >= 2;
}

export function hybridPdfRetryDelayMs({ attempt = 1, previousError = "" } = {}) {
  const index = Math.max(1, Number.parseInt(String(attempt), 10) || 1);
  if (index <= 1) return 0;
  const base = Math.max(250, Number.parseInt(String(process.env.PDF_OCR_QWEN_RETRY_DELAY_MS || "1500"), 10) || 1500);
  const transient = /fetch failed|network|socket|timeout|timed out|econnreset|enotfound|eai_again|status\s+(?:408|429|5\d\d)/iu.test(String(previousError || ""));
  if (!transient) return base;
  return Math.min(30_000, base * (2 ** (index - 2)));
}

function readPdfTableLayoutEvidence(pdfPath, pageNumber) {
  const result = spawnSync("pdftotext", [
    "-f", String(pageNumber), "-l", String(pageNumber), "-bbox-layout", pdfPath, "-",
  ], { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) return "";
  return formatPdfTableLayoutEvidence(result.stdout, { pageNumber });
}

function addPdfTableLayoutEvidenceToPage(pdfPath, pageNumber, pageText) {
  const text = String(pageText || "").trim();
  if (!text || text.toLowerCase().includes("pdf table layout evidence") || !isPdfTableLikeText(text)) return text;
  const evidence = readPdfTableLayoutEvidence(pdfPath, pageNumber);
  return evidence ? `${text}\n\n${evidence}` : text;
}

export function enrichCachedPdfTextWithTableLayoutEvidence(pdfPath, cachedText = "") {
  const pages = String(cachedText || "").split("\f");
  const enriched = pages.map((page, index) => addPdfTableLayoutEvidenceToPage(pdfPath, index + 1, page));
  return enriched.join("\f").trim();
}

function pageCount(pdfPath) {
  const result = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8", timeout: 30_000 });
  if (result.status !== 0) return 0;
  return Number.parseInt(String(result.stdout || "").match(/^Pages:\s+(\d+)/mu)?.[1] || "0", 10) || 0;
}

export function extractNativePageText(pdfPath, page, { run = spawnSync, attempts = 2 } = {}) {
  const args = ["-f", String(page), "-l", String(page), "-layout", pdfPath, "-"];
  const maxAttempts = Math.max(1, Number.parseInt(String(attempts), 10) || 1);
  let result;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    result = run("pdftotext", args, { encoding: "utf8", timeout: 60_000 });
    if (result.status === 0) return String(result.stdout || "").replace(/\f/gu, "").trim();
    const timedOut = /timeout|timed out/iu.test(String(result.error?.message || ""));
    if (attempt >= maxAttempts || result.signal !== "SIGTERM" || !timedOut) break;
  }
  throw new Error(`pdftotext page ${page} failed with exit ${result.status ?? "null"}${result.signal ? ` signal=${result.signal}` : ""}`);
}

function nativePageText(pdfPath, page) {
  return extractNativePageText(pdfPath, page);
}

function renderedPageIsBlank(pdfPath, page) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "reporter-pdf-blank-"));
  const imageStem = path.join(tempDir, `page-${page}`);
  try {
    const rendered = spawnSync("pdftoppm", [
      "-f", String(page), "-l", String(page), "-singlefile", "-r", "72", "-gray", pdfPath, imageStem,
    ], { encoding: "utf8", timeout: 60_000 });
    const imagePath = `${imageStem}.pgm`;
    if (rendered.status !== 0 || !fs.existsSync(imagePath)) return false;
    const bytes = fs.readFileSync(imagePath);
    let offset = 0;
    const nextToken = () => {
      while (offset < bytes.length && /\s/u.test(String.fromCharCode(bytes[offset]))) offset += 1;
      if (bytes[offset] === 35) {
        while (offset < bytes.length && bytes[offset] !== 10) offset += 1;
        return nextToken();
      }
      const start = offset;
      while (offset < bytes.length && !/\s/u.test(String.fromCharCode(bytes[offset]))) offset += 1;
      return bytes.subarray(start, offset).toString("ascii");
    };
    if (nextToken() !== "P5") return false;
    const width = Number(nextToken());
    const height = Number(nextToken());
    const maxValue = Number(nextToken());
    while (offset < bytes.length && /\s/u.test(String.fromCharCode(bytes[offset]))) offset += 1;
    if (!width || !height || !maxValue || offset >= bytes.length) return false;
    const samples = bytes.subarray(offset, offset + width * height);
    if (!samples.length) return false;
    let ink = 0;
    for (const sample of samples) if (sample < Math.min(245, maxValue - 5)) ink += 1;
    return ink / samples.length < 0.0005;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function renderPdfPageImageBase64(pdfPath, page) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "reporter-pdf-vision-"));
  const imageStem = path.join(tempDir, `page-${page}`);
  const imagePath = `${imageStem}.png`;
  try {
    const rendered = spawnSync("pdftoppm", [
      "-f", String(page), "-l", String(page), "-singlefile", "-scale-to-x", "2200", "-scale-to-y", "-1", "-png", pdfPath, imageStem,
    ], { encoding: "utf8", timeout: 120_000 });
    if (rendered.status !== 0 || !fs.existsSync(imagePath)) {
      throw new Error(`pdftoppm page ${page} failed with exit ${rendered.status}`);
    }
    return fs.readFileSync(imagePath).toString("base64");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function classifyPhotoOnlyPdfPage({ pdfPath, page, ollamaHost, timeoutMs }) {
  const image = renderPdfPageImageBase64(pdfPath, page);
  const host = String(ollamaHost || process.env.OLLAMA_HOST || "http://mriczo:11434").replace(/\/+$/u, "");
  const response = await requestManagedOllamaChat({
    ollamaUrl: host,
    managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || "",
    think: false,
    keepAlive: 300,
    options: { num_predict: 100, temperature: 0 },
    messages: [{
      role: "user",
      content: IMAGE_ONLY_PAGE_CLASSIFICATION_PROMPT,
      images: [image],
    }],
    timeoutMs,
  });
  return String(response?.message?.content || response?.response || "").trim();
}

async function qwenTranscribePage({ pdfPath, page, ollamaHost, timeoutMs, attempt = 1 }) {
  const fixture = String(process.env.PDF_OCR_QWEN_FIXTURE || "");
  if (fixture) {
    const parsed = JSON.parse(fixture);
    const pageFixture = parsed?.[page] ?? parsed?.[String(page)] ?? "";
    const responses = pageFixture && typeof pageFixture === "object" && Array.isArray(pageFixture.responses)
      ? pageFixture.responses
      : null;
    return String(responses ? responses[attempt - 1] ?? responses.at(-1) ?? "" : pageFixture).trim();
  }

  const image = renderPdfPageImageBase64(pdfPath, page);
  const host = String(ollamaHost || process.env.OLLAMA_HOST || "http://mriczo:11434").replace(/\/+$/u, "");
  const response = await requestManagedOllamaChat({
      ollamaUrl: host,
      managerUrl: process.env.PYA_GPU_HOUSEKEEPER_URL || "",
      think: false,
      keepAlive: 300,
      options: { num_predict: 1200, temperature: 0 },
      messages: [{
          role: "user",
          content: [
            "Transcribe every visible word on this document page exactly.",
            "Preserve headings, numbered clauses, bullets, names, dates, and resolution wording.",
            "Do not summarize, explain, correct, or invent text.",
            "If the page is a photograph or other image-only visual with no substantive document text, return exactly [[IMAGE ONLY PAGE]]; incidental signs, logos, and room labels do not count as substantive document text and should not be transcribed.",
            "If the page is an image of a document, form, plan, report, or slide, transcribe it and do not use the image-only marker.",
            "Return plain text only. If the page contains no readable words, return exactly [[BLANK PAGE]].",
            attempt > 1
              ? attempt % 2 === 0
                ? "A previous transcription attempt was empty or unusable. Reinspect the complete page at this higher resolution, including faint text, headers, footers, stamps, rotated text, and text embedded inside images."
                : "The prior visual result was rejected as incomplete. Start a fresh page transcription, checking the entire image for labels, captions, questions, and small text before returning."
              : "",
          ].filter(Boolean).join(" "),
          images: [image],
        }],
      timeoutMs,
  });
  return String(response?.message?.content || response?.response || "").trim();
}

/**
 * Extract a PDF page-by-page, retaining native text and using the configured
 * text model only for pages whose text layer is absent. The model may classify
 * photograph-only pages explicitly; substantive scanned-document pages remain
 * strict so an attachment can never be silently published with trailing pages
 * cut off.
 */
export async function extractHybridPdfText({
  pdfPath,
  textPath = "",
  ollamaHost = "",
  timeoutMs = 300_000,
  minimumNativeWords = 8,
  allowImageOnly = false,
  pageCountFn = pageCount,
  nativePageTextFn = nativePageText,
  renderedPageIsBlankFn = renderedPageIsBlank,
  transcribePageFn = qwenTranscribePage,
  classifyImageOnlyPageFn = classifyPhotoOnlyPdfPage,
  transcriptionAttempts = Number.parseInt(String(process.env.PDF_OCR_QWEN_ATTEMPTS || "6"), 10) || 6,
  retryDelayFn = hybridPdfRetryDelayMs,
} = {}) {
  const totalPages = pageCountFn(pdfPath);
  if (!totalPages) throw new Error(`could not determine PDF page count for ${pdfPath}`);

  const pages = [];
  const ocrPages = [];
  const blankPages = [];
  const paginationOnlyPages = [];
  const imageOnlyPages = [];
  const verifiedShortNativePages = [];
  const unusableScannedPages = [];
  const pageNumbers = [];
  for (let page = 1; page <= totalPages; page += 1) {
    const nativeText = nativePageTextFn(pdfPath, page);
    if (wordCount(nativeText) >= minimumNativeWords) {
      pages.push(nativeText);
      pageNumbers.push(page);
      continue;
    }
    if (isPaginationOnlyPageText(nativeText, page, totalPages)) {
      paginationOnlyPages.push(page);
      continue;
    }
    // Test fixtures intentionally emulate OCR text on otherwise synthetic
    // blank pages (for example, a scan-only page whose pixels are supplied by
    // the fixture). Let those fixtures exercise the retry/validation path;
    // production blank pages still avoid an unnecessary model call.
    if (renderedPageIsBlankFn(pdfPath, page) && !process.env.PDF_OCR_QWEN_FIXTURE) {
      blankPages.push(page);
      continue;
    }
    let transcribed = "";
    let lastError = "";
    let shortNativeAgreements = 0;
    let shortNativeCandidate = "";
    let shortNativeVerifiedText = "";
    const maxAttempts = Math.max(3, Number.parseInt(String(transcriptionAttempts), 10) || 6);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const retryDelayMs = retryDelayFn({ attempt, previousError: lastError });
      if (retryDelayMs > 0 && !process.env.PDF_OCR_QWEN_FIXTURE) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
      try {
        transcribed = await transcribePageFn({ pdfPath, page, ollamaHost, timeoutMs, attempt });
        if (normalize(transcribed) === "[[BLANK PAGE]]") break;
        if (isImageOnlyPageText(transcribed)) {
          imageOnlyPages.push(page);
          transcribed = "";
          break;
        }
        if (wordCount(transcribed) >= 4) break;
        const normalizedNative = normalize(nativeText).toLowerCase();
        const normalizedTranscribed = normalize(transcribed).toLowerCase();
        const agreesWithNative = nativeText && (
          normalizedTranscribed === normalizedNative
          || normalizedTranscribed.startsWith(`${normalizedNative} `)
        );
        if (agreesWithNative && normalizedTranscribed === shortNativeCandidate) {
          shortNativeAgreements += 1;
          if (shortNativeAgreements >= 2) {
            shortNativeVerifiedText = transcribed;
            break;
          }
        }
        if (agreesWithNative) shortNativeCandidate = normalizedTranscribed;
        lastError = "empty or shorter than four words";
      } catch (error) {
        lastError = String(error?.message || error);
        transcribed = "";
      }
    }
    if (normalize(transcribed) === "[[BLANK PAGE]]") {
      blankPages.push(page);
      continue;
    }
    if (imageOnlyPages.includes(page)) continue;
    if (shortNativeAgreements >= 2) {
      pages.push(shortNativeVerifiedText || nativeText);
      pageNumbers.push(page);
      verifiedShortNativePages.push(page);
      continue;
    }
    if (wordCount(transcribed) < 4) {
      try {
        const classification = await classifyImageOnlyPageFn({ pdfPath, page, ollamaHost, timeoutMs });
        if (isImageOnlyPageText(classification)) {
          imageOnlyPages.push(page);
          continue;
        }
      } catch (error) {
        const detail = String(error?.message || error).trim();
        if (detail) lastError = `${lastError}; photo-only classification failed: ${detail}`;
      }
      const reason = `configured text model returned no usable transcription for scanned PDF page ${page} of ${totalPages}`
        + (lastError ? ` after ${maxAttempts} attempts (${lastError})` : ` after ${maxAttempts} attempts`);
      if (!allowImageOnly) throw new Error(reason);
      unusableScannedPages.push({ page, reason });
      continue;
    }
    pages.push(transcribed);
    pageNumbers.push(page);
    ocrPages.push(page);
  }

  if (unusableScannedPages.length && pages.length) {
    throw new Error(unusableScannedPages[0].reason);
  }
  const enrichedPages = pages.map((pageText, index) => (
    addPdfTableLayoutEvidenceToPage(pdfPath, pageNumbers[index], pageText)
  ));
  const text = enrichedPages.join("\n\n\f\n\n").trim();
  if (textPath) fs.writeFileSync(textPath, text ? `${text}\n` : "", "utf8");
  return {
    text,
    totalPages,
    ocrPages,
    blankPages,
    paginationOnlyPages,
    imageOnlyPages,
    verifiedShortNativePages,
    unusableScannedPages,
    model: ocrPages.length ? resolveTextModel() : "native_text",
  };
}
