#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  closePdfBrowser,
  downloadPdfThroughBrowser,
  isEscribeFileStreamUrl,
} from "../program/library/reporter_shared/escribe-pdf-download.mjs";

export async function downloadEscribePdf({ url, pdfPath, pageUrl = "" } = {}) {
  const sourceUrl = String(url || "").trim();
  const targetPath = String(pdfPath || "").trim();
  if (!isEscribeFileStreamUrl(sourceUrl)) throw new Error("unsupported eScribe file stream URL");
  if (!targetPath) throw new Error("PDF output path is required");

  fs.mkdirSync(path.dirname(path.resolve(targetPath)), { recursive: true });
  const browserState = {};
  try {
    await downloadPdfThroughBrowser({ url: sourceUrl, pdfPath: targetPath, pageUrl, browserState });
    return targetPath;
  } finally {
    await closePdfBrowser(browserState);
  }
}

async function main() {
  const [, , url, pdfPath, pageUrl = ""] = process.argv;
  await downloadEscribePdf({ url, pdfPath, pageUrl });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`eScribe PDF download failed (${String(error?.name || "Error")})\n`);
    process.exitCode = 1;
  });
}
