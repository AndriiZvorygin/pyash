import fs from "node:fs";
import path from "node:path";

export function isEscribeUrl(url = "") {
  try {
    return /(?:^|\.)escribemeetings\.com$/iu.test(new URL(String(url || "")).hostname);
  } catch {
    return false;
  }
}

export function isEscribeFileStreamUrl(url = "") {
  try {
    const parsed = new URL(String(url || ""));
    return isEscribeUrl(parsed.href) && /\/filestream\.ashx$/iu.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function canonicalEscribeMeetingPageUrl(pageUrl = "") {
  const value = String(pageUrl || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    if (!isEscribeUrl(url.href) || !/\/MeetingsCalendarView\.aspx\/Meeting$/iu.test(url.pathname)) {
      return url.href;
    }
    const meetingId = String(url.searchParams.get("Id") || "").trim();
    if (!meetingId) return url.href;
    const agenda = String(url.searchParams.get("Agenda") || "Agenda").trim() || "Agenda";
    const lang = String(url.searchParams.get("lang") || "English").trim() || "English";
    return `${url.origin}/Meeting.aspx?Id=${encodeURIComponent(meetingId)}&Agenda=${encodeURIComponent(agenda)}&lang=${encodeURIComponent(lang)}`;
  } catch {
    return value;
  }
}

export function canonicalEscribeAgendaHtmlUrl(pageUrl = "") {
  const value = String(pageUrl || "").trim();
  if (!value || !isEscribeUrl(value)) return "";
  return canonicalEscribeMeetingPageUrl(value);
}

function shellQuote(value = "") {
  return `'${String(value).replace(/'/gu, `'"'"'`)}'`;
}

export function buildEscribePdfDownloadCommand({ commandPath, url, pdfPath, pageUrl = "" } = {}) {
  const command = String(commandPath || "").trim();
  const sourceUrl = String(url || "").trim();
  const targetPath = String(pdfPath || "").trim();
  if (!command || !targetPath || !isEscribeFileStreamUrl(sourceUrl)) {
    throw new Error("invalid eScribe PDF download command arguments");
  }
  return ["node", command, sourceUrl, targetPath, String(pageUrl || "").trim()].map(shellQuote).join(" ");
}

export function buildEscribeAgendaHtmlDownloadCommand({ commandPath, pageUrl, htmlPath } = {}) {
  const command = String(commandPath || "").trim();
  const sourceUrl = canonicalEscribeAgendaHtmlUrl(pageUrl);
  const targetPath = String(htmlPath || "").trim();
  if (!command || !sourceUrl || !targetPath) throw new Error("invalid eScribe agenda HTML download command arguments");
  return ["node", command, sourceUrl, targetPath].map(shellQuote).join(" ");
}

/**
 * A meeting workspace is keyed by the stable eScribe meeting ID, so a
 * previously downloaded structured agenda is safe to reuse when the remote
 * page is temporarily unavailable.  Keep this check deliberately narrow:
 * player/error pages do not contain a rendered AgendaItemCounter element.
 */
export function hasUsableAgendaHtmlFile(htmlPath = "") {
  const outputPath = String(htmlPath || "").trim();
  if (!outputPath) return false;
  try {
    const stat = fs.statSync(outputPath);
    if (!stat.isFile() || stat.size < 64) return false;
    const html = fs.readFileSync(outputPath, "utf8");
    return /<(?:div|section|li)\b[^>]*\bclass\s*=\s*(["'])[^"']*\bAgendaItemCounter\b[^"']*\1/iu.test(html);
  } catch {
    return false;
  }
}

function isUsablePdfFile(filePath = "") {
  let descriptor;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 8) return false;
    descriptor = fs.openSync(filePath, "r");
    const signature = Buffer.alloc(5);
    fs.readSync(descriptor, signature, 0, signature.length, 0);
    return signature.toString("ascii") === "%PDF-";
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function hasUsableAgendaPdfSources(agendaPdfPaths = [], agendaCoverPdfPaths = []) {
  const agenda = Array.isArray(agendaPdfPaths) ? agendaPdfPaths.map((value) => String(value || "").trim()).filter(Boolean) : [];
  const covers = Array.isArray(agendaCoverPdfPaths) ? agendaCoverPdfPaths.map((value) => String(value || "").trim()).filter(Boolean) : [];
  if (!agenda.length && !covers.length) return true;
  const selected = agenda.length ? agenda : covers;
  return selected.length > 0 && selected.every(isUsablePdfFile);
}

function findChromiumExecutable() {
  const configured = String(process.env.PYA_CHROMIUM_EXECUTABLE || "").trim();
  const candidates = [configured, "/snap/bin/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || "";
}

async function ensureBrowserPage(browserState) {
  if (!browserState.browser) {
    const { chromium } = await import("playwright");
    const executablePath = findChromiumExecutable();
    browserState.browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox"],
    });
    browserState.page = await browserState.browser.newPage({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    });
  }
  return browserState.page;
}

async function navigateMeetingPage(page, pageUrl, browserState) {
  const targetPageUrl = canonicalEscribeMeetingPageUrl(pageUrl);
  if (!isEscribeUrl(targetPageUrl)) throw new Error("eScribe meeting page URL is not an official meeting URL");
  if (browserState.pageUrl === targetPageUrl) return targetPageUrl;
  await page.goto(targetPageUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  browserState.pageUrl = targetPageUrl;
  return targetPageUrl;
}

export async function downloadPdfThroughBrowser({ url, pdfPath, pageUrl, browserState }) {
  const page = await ensureBrowserPage(browserState);
  const targetPageUrl = canonicalEscribeMeetingPageUrl(pageUrl || url);
  if (targetPageUrl && browserState.pageUrl !== targetPageUrl) {
    // The eScribe calendar route may return a lightweight 404 while still
    // setting the challenge cookie needed by FileStream. DOM readiness is
    // sufficient; waiting for network idle can stall on its long polling.
    await page.goto(targetPageUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(1_500);
    browserState.pageUrl = targetPageUrl;
  }
  const fetchTimeoutMs = Math.max(5_000, Number(process.env.PYA_ESCRIBE_BROWSER_FETCH_TIMEOUT_MS) || 45_000);
  const payload = await page.evaluate(async ({ target, timeoutMs }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(target, { credentials: "include", signal: controller.signal });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, contentType: response.headers.get("content-type") || "", bytes };
    } finally {
      clearTimeout(timer);
    }
  }, { target: String(url || ""), timeoutMs: fetchTimeoutMs });
  const bytes = Buffer.from(payload.bytes || []);
  if (Number(payload.status) < 200 || Number(payload.status) >= 300) {
    throw new Error(`browser_http_${payload.status}`);
  }
  if (bytes.length < 8 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error(`browser_response_not_pdf:${String(payload.contentType || "")}`);
  }
  fs.writeFileSync(pdfPath, bytes);
}

export async function downloadAgendaHtmlThroughBrowser({ pageUrl, htmlPath, browserState = {} }) {
  const targetPageUrl = canonicalEscribeAgendaHtmlUrl(pageUrl);
  if (!targetPageUrl) throw new Error("eScribe agenda page URL is not an official meeting URL");
  if (hasUsableAgendaHtmlFile(htmlPath)) {
    return { htmlPath: String(htmlPath), agendaItemCount: null, cached: true };
  }
  const page = await ensureBrowserPage(browserState);
  await navigateMeetingPage(page, targetPageUrl, browserState);
  await page.waitForLoadState("domcontentloaded", { timeout: 30_000 }).catch(() => {});
  await page.waitForSelector("div.AgendaItemCounter", { timeout: 30_000 }).catch(() => {});
  const agendaItemCount = await page.locator("div.AgendaItemCounter").count();
  if (!agendaItemCount) throw new Error("eScribe agenda page rendered no structured agenda items");
  const html = await page.content();
  const outputPath = String(htmlPath || "").trim();
  if (!outputPath) throw new Error("agenda HTML output path is required");
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, html, "utf8");
  return { htmlPath: outputPath, agendaItemCount };
}

export async function closePdfBrowser(browserState) {
  if (browserState?.browser) await browserState.browser.close();
}
