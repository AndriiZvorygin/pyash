import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  AGENDA_SUBREPORT_EXTRACTION_TIMEOUT_MS,
  resolveCanonicalEscribeExtractor,
  runWithStreaming,
} from "../command/prepare_agenda_subreports_from_converted.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("eScribe bundle extraction has time for large attachment sets", () => {
  assert.equal(AGENDA_SUBREPORT_EXTRACTION_TIMEOUT_MS, 30 * 60 * 1000);

  const source = fs.readFileSync(
    path.join(ROOT, "command/prepare_agenda_subreports_from_converted.mjs"),
    "utf8",
  );
  assert.equal(
    source.match(/timeoutMs: AGENDA_SUBREPORT_EXTRACTION_TIMEOUT_MS/gu)?.length,
    2,
  );
});

test("eScribe extraction uses the shared canonical parser when a reporter has no local parser", () => {
  const sharedExtractor = path.join(ROOT, "program/library/reporter_shared/escribe-agenda-items.mjs");
  const agendaHtml = path.join(ROOT, "fixtures/structured-agenda.html");
  const owenPruner = path.join(ROOT, "world/house/owen-sound-reporter/program/prune-owen-sound-agenda.mjs");
  const greyPruner = path.join(ROOT, "world/house/grey-county-reporter/program/prune-grey-county-agenda.mjs");
  const greyExtractor = path.join(path.dirname(greyPruner), "extract-escribe-agenda-items.mjs");
  const customExtractor = path.join(ROOT, "fixtures/custom-escribe-extractor.mjs");
  const available = new Set([sharedExtractor, agendaHtml, greyExtractor, customExtractor].map((filePath) => path.resolve(filePath)));
  const exists = (filePath) => available.has(path.resolve(filePath));

  assert.equal(
    resolveCanonicalEscribeExtractor({ pruneScript: owenPruner, agendaHtmlPath: agendaHtml, exists }),
    path.resolve(sharedExtractor),
  );
  assert.equal(
    resolveCanonicalEscribeExtractor({ pruneScript: greyPruner, agendaHtmlPath: agendaHtml, exists }),
    path.resolve(greyExtractor),
  );
  assert.equal(
    resolveCanonicalEscribeExtractor({ pruneScript: owenPruner, agendaHtmlPath: agendaHtml, preferredExtractor: customExtractor, exists }),
    path.resolve(customExtractor),
  );
  assert.equal(resolveCanonicalEscribeExtractor({ pruneScript: owenPruner, agendaHtmlPath: "", exists }), "");
});

test("streaming stages report their own timeout instead of an unexplained SIGKILL", async () => {
  await assert.rejects(
    runWithStreaming({
      cmd: process.execPath,
      args: ["-e", "setTimeout(() => {}, 30000)"],
      timeoutMs: 10_000,
      label: "agenda extraction fixture",
    }),
    (error) => {
      assert.match(error.message, /agenda extraction fixture timed out after 10000ms/u);
      return true;
    },
  );
});
