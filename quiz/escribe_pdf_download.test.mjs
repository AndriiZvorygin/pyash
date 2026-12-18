import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildEscribePdfDownloadCommand,
  buildEscribeAgendaHtmlDownloadCommand,
  canonicalEscribeAgendaHtmlUrl,
  hasUsableAgendaHtmlFile,
  hasUsableAgendaPdfSources,
  isEscribeFileStreamUrl,
} from "../program/library/reporter_shared/escribe-pdf-download.mjs";

test("eScribe FileStream detection is limited to official meeting domains and routes", () => {
  assert.equal(isEscribeFileStreamUrl("https://pub-owensound.escribemeetings.com/FileStream.ashx?DocumentId=123"), true);
  assert.equal(isEscribeFileStreamUrl("https://example.test/FileStream.ashx?DocumentId=123"), false);
  assert.equal(isEscribeFileStreamUrl("https://pub-owensound.escribemeetings.com/Meeting.aspx?Id=123"), false);
});

test("eScribe agenda HTML uses the canonical meeting route", () => {
  assert.equal(
    canonicalEscribeAgendaHtmlUrl("https://pub-owensound.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=meeting"),
    "https://pub-owensound.escribemeetings.com/Meeting.aspx?Id=meeting&Agenda=Agenda&lang=English",
  );
  const command = buildEscribeAgendaHtmlDownloadCommand({
    commandPath: "/repo/command/download_escribe_agenda_html.mjs",
    pageUrl: "https://pub-owensound.escribemeetings.com/MeetingsCalendarView.aspx/Meeting?Id=meeting",
    htmlPath: "/tmp/agenda structured.html",
  });
  assert.match(command, /download_escribe_agenda_html\.mjs/u);
  assert.match(command, /agenda structured\.html/u);
});

test("eScribe download command shell-quotes its arguments and rejects other hosts", () => {
  const command = buildEscribePdfDownloadCommand({
    commandPath: "/repo/command/download_escribe_pdf.mjs",
    url: "https://pub-owensound.escribemeetings.com/FileStream.ashx?DocumentId=123",
    pdfPath: "/tmp/source file.pdf",
    pageUrl: "https://pub-owensound.escribemeetings.com/Meeting.aspx?Id=meeting",
  });
  assert.match(command, /^'node' '\/repo\/command\/download_escribe_pdf\.mjs' /u);
  assert.match(command, /'\/tmp\/source file\.pdf'/u);
  assert.throws(() => buildEscribePdfDownloadCommand({
    commandPath: "/repo/command/download_escribe_pdf.mjs",
    url: "https://example.test/FileStream.ashx",
    pdfPath: "/tmp/unsafe.pdf",
  }), /invalid eScribe/u);
});

test("agenda PDF checkpoint requires a usable agenda PDF and allows a cover PDF when no agenda PDF exists", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-pdf-source-checkpoint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const agenda = path.join(dir, "agenda.pdf");
  const cover = path.join(dir, "cover.pdf");
  fs.writeFileSync(agenda, "%PDF-agenda");
  fs.writeFileSync(cover, "%PDF-cover");

  assert.equal(hasUsableAgendaPdfSources([agenda], [cover]), true);
  assert.equal(hasUsableAgendaPdfSources([path.join(dir, "missing.pdf")], [cover]), false);
  assert.equal(hasUsableAgendaPdfSources([], [cover]), true);
  assert.equal(hasUsableAgendaPdfSources([], []), true);
});

test("structured agenda HTML cache is reusable but player pages are not", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-html-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const agenda = path.join(dir, "agenda-structured.html");
  fs.writeFileSync(agenda, '<html><body><div class="AgendaItem AgendaItem1"><div class="AgendaItemCounter">1</div><div class="AgendaItemTitle">Call to Order</div></div></body></html>', "utf8");
  assert.equal(hasUsableAgendaHtmlFile(agenda), true);
  fs.writeFileSync(agenda, '<html><body><div id="isi_player"></div></body></html>', "utf8");
  assert.equal(hasUsableAgendaHtmlFile(agenda), false);
});
