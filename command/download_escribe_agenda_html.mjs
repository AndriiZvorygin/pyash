#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  closePdfBrowser,
  downloadAgendaHtmlThroughBrowser,
} from "../program/library/reporter_shared/escribe-pdf-download.mjs";

export async function downloadEscribeAgendaHtml({ pageUrl, htmlPath } = {}) {
  const browserState = {};
  try {
    return await downloadAgendaHtmlThroughBrowser({ pageUrl, htmlPath, browserState });
  } finally {
    await closePdfBrowser(browserState);
  }
}

async function main() {
  const [, , pageUrl, htmlPath] = process.argv;
  await downloadEscribeAgendaHtml({ pageUrl, htmlPath });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`eScribe agenda HTML download failed (${String(error?.name || "Error")})\n`);
    process.exitCode = 1;
  });
}
