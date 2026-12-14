#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pyashWords from "../program/library/pyashWords.json" with { type: "json" };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pyacRoot = path.resolve(root, "../pyac");
const pyacVolume = path.join(pyacRoot, "dictionary/reference.pyac");
const exporterManifest = path.join(root, "command/pyac_wordnet_citation_snapshot/Cargo.toml");
const outputPath = path.join(root, "program/library/translation/pyac_wordnet_citations.pya");
const mapName = "translation_pyac_wordnet_citations";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, CARGO_TARGET_DIR: path.join(tmpdir(), "pyash-pyac-citation-snapshot-target") },
    ...options
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr?.trim() || `${command} exited ${result.status}`);
  }
  return result.stdout;
}

function pyashSequenceForKey(key, canonicalByHnuc) {
  const sequence = key.map((hnuc) => {
    const spelling = canonicalByHnuc.get(Number(hnuc));
    if (!spelling) throw new Error(`Pyac key contains an HNUC without a Pyash atom: ${hnuc}`);
    return spelling;
  });
  return sequence;
}

function renderSnapshot(snapshot, metadata, canonicalByHnuc) {
  const rows = snapshot.entries.map((entry) => {
    const pyashSequence = pyashSequenceForKey(entry.key, canonicalByHnuc);
    const senseIds = new Set(entry.links.map((link) => `${link.release}\u0000${link.id}`));
    for (const link of entry.links) {
      if (link.dataset !== undefined && link.dataset !== "wordnet") {
        throw new Error(`unexpected Pyac citation dataset for ${link.id}`);
      }
      if (!/^[anrvs]:\d{8}-[anrvs]$/u.test(link.id) || link.relation !== "exact-sense") {
        throw new Error(`unsupported Pyac WordNet citation: ${JSON.stringify(link)}`);
      }
    }
    const glossIds = new Set(entry.glosses.map((gloss) => `${gloss.release}\u0000${gloss.id}\u0000${gloss.language}`));
    for (const link of entry.links) {
      if (!glossIds.has(`${link.release}\u0000${link.id}\u0000en`)) {
        throw new Error(`Pyac WordNet citation ${link.id} has no English source gloss`);
      }
    }
    if (senseIds.size !== entry.links.length) {
      throw new Error(`Pyac key ${pyashSequence.join(" ")} repeats a WordNet citation`);
    }
    return {
      pyashSequence,
      englishForms: entry.englishForms,
      links: entry.links,
      glosses: entry.glosses
    };
  }).sort((left, right) => left.pyashSequence.join(" ").localeCompare(right.pyashSequence.join(" ")));

  const lines = [
    `su name ${mapName} be map def`,
    'su text "format" ob text "pyac-wordnet-citations-v1" ya',
    `su text "metadata" ob text ${JSON.stringify(JSON.stringify(metadata))} ya`
  ];
  for (const row of rows) {
    const key = row.pyashSequence.join(" ");
    lines.push(`su text ${JSON.stringify(key)} ob text ${JSON.stringify(JSON.stringify(row))} ya`);
  }
  lines.push("prah", "");
  return { source: lines.join("\n"), rows };
}

async function syncPyacWordNetCitations() {
  const volumeBytes = await readFile(pyacVolume);
  const sourceCommit = run("git", ["-C", pyacRoot, "rev-parse", "HEAD"]).trim();
  const exportText = run("cargo", [
    "run", "--quiet", "--release", "--manifest-path", exporterManifest, "--", pyacVolume
  ]);
  const snapshot = JSON.parse(exportText);
  const canonicalByHnuc = new Map();
  for (const atom of pyashWords) {
    const hnuc = Number.parseInt(String(atom.hnuc), 16);
    if (!canonicalByHnuc.has(hnuc)) canonicalByHnuc.set(hnuc, atom.pya);
  }
  const metadata = {
    sourceRepository: "../pyac",
    sourceCommit,
    sourceVolumeSha256: createHash("sha256").update(volumeBytes).digest("hex"),
    sourceEntries: snapshot.entryCount,
    linkedEntries: snapshot.linkedEntryCount,
    wordnetLinks: snapshot.linkCount,
    wordnetGlosses: snapshot.glossCount
  };
  const { source, rows } = renderSnapshot(snapshot, metadata, canonicalByHnuc);
  const temporaryPath = `${outputPath}.tmp-${process.pid}`;
  await writeFile(temporaryPath, source, "utf8");
  await rename(temporaryPath, outputPath);
  return {
    output: outputPath,
    bytes: Buffer.byteLength(source),
    sourceCommit,
    sourceVolumeSha256: metadata.sourceVolumeSha256,
    sourceEntries: snapshot.entryCount,
    linkedEntries: rows.length,
    wordnetLinks: snapshot.linkCount,
    wordnetGlosses: snapshot.glossCount
  };
}

syncPyacWordNetCitations().then((result) => {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}).catch((error) => {
  process.stderr.write(`${error.stack || error.message || String(error)}\n`);
  process.exitCode = 1;
});
