import fs from "node:fs";

import { parse } from "../understand/index.mjs";
import { splitSentences } from "./sentenceSplitter.mjs";

function safeParse(line) {
  try {
    return parse(line);
  } catch {
    return null;
  }
}

function readPyaValues(filePath, wantedNames = [], pickValue = () => "", emptyValue = "") {
  const names = Array.isArray(wantedNames) ? wantedNames.map((value) => String(value || "").trim()) : [];
  const wanted = new Set(names.filter(Boolean).map((name) => name.toLowerCase()));
  const out = Object.create(null);
  for (const name of names) out[name] = emptyValue;

  if (!filePath || !fs.existsSync(filePath)) return out;
  const source = fs.readFileSync(filePath, "utf8");
  const noComments = source.split(/\r?\n/u).filter((line) => !/^\s*#/u.test(line)).join("\n");
  for (const raw of splitSentences(noComments, { includeThen: true })) {
    const sentence = safeParse(String(raw || "").trim());
    const suName = String(sentence?.su?.name || "").trim();
    if (!suName || !wanted.has(suName.toLowerCase())) continue;
    const value = pickValue(sentence);
    if (value !== undefined && value !== null && (typeof value !== "string" || value.trim())) out[suName] = value;
  }
  return out;
}

export function readPyaTextValues(filePath, wantedNames = []) {
  return readPyaValues(
    filePath,
    wantedNames,
    (sentence) => String(sentence?.ob?.text || sentence?.as?.text || "").trim(),
  );
}

export function readPyaNumberValues(filePath, wantedNames = []) {
  return readPyaValues(
    filePath,
    wantedNames,
    (sentence) => {
      const value = sentence?.ob?.num ?? sentence?.as?.num;
      return Number.isFinite(Number(value)) ? Number(value) : undefined;
    },
    undefined,
  );
}
