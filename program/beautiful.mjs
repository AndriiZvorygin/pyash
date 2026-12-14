// beautiful.mjs

import {
  COMPOSITIONAL_AXIS_ORDER,
  COMPOSITIONAL_CONTEXT_ORDER,
  compositionalGrid
} from "./library/compositionalCases.mjs";
import { orderVyahModifiers } from "./library/grammar/vyah.mjs";

const COMPOSITIONAL_PREPS = [];
for (const ctxKey of COMPOSITIONAL_CONTEXT_ORDER) {
  const ctx = compositionalGrid[ctxKey];
  if (!ctx) continue;
  for (const axis of COMPOSITIONAL_AXIS_ORDER) {
    const prep = ctx[axis]?.keyword;
    if (prep && !COMPOSITIONAL_PREPS.includes(prep)) COMPOSITIONAL_PREPS.push(prep);
  }
}

// "by" (instrumental/agentive) is a base role token, not a compositional grid
// keyword (quantity.way uses "howmuch"), so the grid-derived prep list no
// longer carries it. Restore its historical serialization slot — between
// quantity.source (times) and quantity.destination (per) — so serialized
// sentences keep their established byte order.
const bySlot = COMPOSITIONAL_PREPS.indexOf("times") + 1;
if (bySlot > 0 && !COMPOSITIONAL_PREPS.includes("by")) {
  COMPOSITIONAL_PREPS.splice(bySlot, 0, "by");
}

const CASE_ORDER = ["su", "ob", "vyah", "fromindex", "atindex", "toindex", ...COMPOSITIONAL_PREPS];
const NAME_BOUNDARIES = new Set([...CASE_ORDER, "be", "then", "else", "ta", "ret"]);

function renderName(value) {
  const name = String(value ?? "");
  const needsQuotes = name.split(/\s+/u).some((part) => NAME_BOUNDARIES.has(part));
  return needsQuotes ? JSON.stringify(name) : name;
}

// Render a NP like { name: "collector" } or { num: 7 }
export function npToPyash(np = {}) {
  if (np.la) {
    const embedded = sentenceToPyash(np.la);
    return `la ${embedded} ko`;
  }
  if (typeof np.wo === "string" && np.wo) return `wo ${np.wo}`;
  if (np.name !== undefined) {
    if (Array.isArray(np.nameTypeWords) && np.nameTypeWords.length > 0) {
      return `name ${np.nameTypeWords.join(" ")} ${renderName(np.name)}`;
    }
    return `name ${renderName(np.name)}`;
  }
  if (np.hollow) return "hollow";
  if (np.boolean !== undefined) return `bool ${np.boolean ? "truth" : "lie"}`;
  if (np.month !== undefined) return `month ${np.month}`;
  if (np.second !== undefined) return `second ${np.second}`;
  if (np.minute !== undefined) return `minute ${np.minute}`;
  if (np.hour !== undefined) return `hour ${np.hour}`;
  if (np.day !== undefined) return `day ${np.day}`;
  if (np.week !== undefined) return `week ${np.week}`;
  if (np.line !== undefined) return `line ${np.line}`;
  if (np.lines !== undefined) return `lines ${np.lines}`;
  if (np.byte !== undefined) return `byte ${np.byte}`;
  if (np.bytes !== undefined) return `bytes ${np.bytes}`;
  if (np.num !== undefined) return `num ${np.num}`;
  if (np.date !== undefined) return `date ${np.date}`;
  if (np.text !== undefined) {
    const quotedBlockMatch = typeof np.text === "string" && np.text.match(/^quoted\.([^.]+)\.[\s\S]*\.\1\.quoted$/);
    if (quotedBlockMatch) {
      return `text ${np.text}`;
    }
    const renderText = (() => {
      if (typeof np.text !== "string") return np.text;
      if (/[\n\r]/u.test(np.text)) return np.text;
      if (!/\\[nr]/u.test(np.text)) return np.text;
      return np.text
        .replace(/\\r\\n/gu, "\n")
        .replace(/\\n/gu, "\n")
        .replace(/\\r/gu, "\n");
    })();
    if (typeof renderText === "string" && /[\n\r]/.test(renderText)) {
      if (renderText.includes(".text.quoted")) {
        return `text ${JSON.stringify(renderText)}`;
      }
      return `text quoted.text.${renderText}.text.quoted`;
    }
    return `text ${JSON.stringify(np.text)}`;
  }
  if (np.filename !== undefined) {
    const filename = String(np.filename);
    const alreadyQuoted = filename.startsWith("\"") && filename.endsWith("\"");
    return `filename ${alreadyQuoted || !/\s/u.test(filename) ? filename : JSON.stringify(filename)}`;
  }
  if (np.ve) {
    const type = np.ve.type || "num";
    const values = Array.isArray(np.ve.values) ? np.ve.values : [];
    const rendered = values.map((value) => {
      if (typeof value === "number") return String(value);
      if (typeof value === "boolean") return value ? "truth" : "lie";
      if (typeof value === "string") {
        if (/^[A-Za-z0-9_.-]+$/.test(value)) return value;
        return JSON.stringify(value);
      }
      return String(value);
    });
    return ["ve", type, ...rendered].join(" ");
  }
  return ""; // can refine later
}

function mapSentenceToPyash(s) {
  const name = s?.su?.name ?? "map";
  const header = [`su name ${name}`];
  if (s?.ob?.filename) header.push(`ob ${npToPyash({ filename: s.ob.filename })}`);
  if (s?.ob?.text) header.push(`ob ${npToPyash({ text: s.ob.text })}`);
  header.push("be map def");
  const lines = [header.join(" ")];
  for (const key of Object.keys(s?.ob?.map ?? {}).sort()) {
    const value = s.ob.map[key];
    if (value?.mood) {
      lines.push(sentenceToPyash(value));
    } else {
      lines.push(`su name ${key} ob ${npToPyash(value)} ya`);
    }
  }
  lines.push("prah");
  return lines.join("\n");
}

// Render a full sentence object into surface Pyash
export function sentenceToPyash(s = {}) {
  if (s.be === "map" && s.ob?.map && typeof s.ob.map === "object") {
    return mapSentenceToPyash(s);
  }
  const parts = [];

  if (s.exists) {
    parts.push("exists");
  }

  for (const key of CASE_ORDER) {
    if (s[key] === undefined) continue;
    if (key === "vyah") {
      const values = Array.isArray(s.vyah?.ve?.values) ? s.vyah.ve.values : [];
      const ordered = orderVyahModifiers(values);
      parts.push("vyah");
      if (ordered.length) parts.push(ordered);
    } else {
      parts.push(key);
      const np = npToPyash(s[key]);
      if (np) parts.push(np.split(" "));
    }
  }

  if (s.be) {
    parts.push("be", s.be);
  }

  if (s.consequence) {
    parts.push("then");
    const rendered = sentenceToPyash(s.consequence);
    if (rendered) parts.push(rendered);
  }

  if (s.mood && !s.consequence) {
    parts.push(s.mood);
  }

  // flatten, because we sometimes push arrays
  return parts.flat().join(" ");
}
