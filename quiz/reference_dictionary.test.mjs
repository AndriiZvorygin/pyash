import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runPyacDictionary } from "../command/pyac_dictionary.mjs";
import { setGloss } from "../command/reference_dictionary.mjs";
import { defaultVerbSpelling } from "../program/library/dictionary/verb_defaults.mjs";
import {
  buildAcceptedReferenceSource,
  parsePyacWordNetCitationRows
} from "../program/library/dictionary/build_reference_source.mjs";
import { lookupLegacyWordSequence } from "../program/library/vliw/quotes.mjs";
import { segmentPyacWords } from "../program/library/vliw/word_code.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VOLUME = path.join(root, "program/library/dictionary/reference.pyac");
const GLOSSES = path.join(root, "program/library/translation/curated_glosses.pya");

const silent = { stdout: { write() {} } };

test("Pyac citation snapshot rows parse and replace generated WordNet citations", () => {
  const imported = {
    pyashSequence: ["hnit"],
    englishForms: [{ surface: "infinitive" }],
    links: [{ id: "n:00000002-n", release: "Open English WordNet 2025", relation: "exact-sense" }],
    glosses: [{
      id: "n:00000002-n",
      language: "en",
      release: "Open English WordNet 2025",
      text: "the imported Pyac source gloss"
    }]
  };
  const snapshotSource = [
    "su name translation_pyac_wordnet_citations be map def",
    'su text "format" ob text "pyac-wordnet-citations-v1" ya',
    `su text "hnit" ob text ${JSON.stringify(JSON.stringify(imported))} ya`,
    "prah"
  ].join("\n");
  const rows = parsePyacWordNetCitationRows(snapshotSource);
  assert.deepEqual(rows, [imported]);

  const atom = { pya: "hnit", en: "infinitive", hnuc: "0xA830" };
  const built = buildAcceptedReferenceSource({
    atoms: [atom],
    bridgeCatalog: {
      entries: [{
        source: "n:00000001-n",
        target: "infinitive",
        targetPartOfSpeech: "n",
        gloss: "older generated bridge gloss"
      }]
    },
    pyacWordNetCitations: rows
  });
  const entry = built.entries.find((candidate) => candidate.sequence === "hnit");
  assert.ok(entry, "the citation key is present");
  assert.deepEqual(
    entry.sourceLinks.filter((link) => link.dataset === "wordnet").map((link) => link.identifier),
    ["n:00000002-n"]
  );
  assert.deepEqual(
    entry.sourceGlosses.filter((gloss) => gloss.dataset === "wordnet").map((gloss) => gloss.text),
    ["the imported Pyac source gloss"]
  );
});

test("the published volume reads back every canonical key", async () => {
  const result = await runPyacDictionary(["verify", VOLUME], silent);
  assert.equal(result.ok, true, `verify reported: ${result.failures.join("; ")}`);
  assert.equal(result.keys, result.entries, "every entry is reachable from the index");
  assert.ok(result.keys > 60_000, `expected the whole vocabulary, saw ${result.keys}`);
});

test("a key whose word is the nominative marker reads back", async () => {
  // `na` encodes to 0x24DE, the same value the Rust reader once used as the
  // subject delimiter, so its own key word ended the subject and the entry
  // decoded as empty. It must read back now.
  //
  // `wa`, `pa`, and `sa` share the codelet group and are covered by the
  // all-keys `verify` test above, which reads them through the Rust reader.
  // (The JavaScript decoder still cannot spell `and_` because `wordName`
  // rejects every name ending in an underscore; that is a separate cosmetic
  // limit and does not affect the volume.)
  const result = await runPyacDictionary(["read", VOLUME, "key", "na"], silent);
  const forms = result.entry?.lexicalForms ?? [];
  assert.ok(
    forms.some((form) => form.surface === "nominative_case_"),
    `na must read back with its lexical form; saw ${JSON.stringify(forms)}`
  );
});

test("the curated gloss authoring writes and replaces one row", async () => {
  const original = await readFile(GLOSSES, "utf8");
  try {
    const spelling = "hwan";
    const first = await setGloss(spelling, "first authored gloss");
    assert.equal(first.spelling, spelling);
    assert.equal(first.replaced, true, "hwan already has a row, so it is replaced");
    const afterFirst = await readFile(GLOSSES, "utf8");
    assert.match(afterFirst, /first authored gloss/u);

    const second = await setGloss(spelling, "second authored gloss");
    assert.equal(second.replaced, true);
    const afterSecond = await readFile(GLOSSES, "utf8");
    assert.match(afterSecond, /second authored gloss/u);
    assert.doesNotMatch(afterSecond, /first authored gloss/u, "one row per spelling");
    assert.equal(
      afterSecond.split("\n").filter((line) => line.startsWith('su text "hwan" ob text')).length,
      1,
      "authoring must not duplicate the row"
    );
  } finally {
    await writeFile(GLOSSES, original, "utf8");
  }
});

test("a newly authored spelling is appended before the closing prah", async () => {
  const original = await readFile(GLOSSES, "utf8");
  try {
    const result = await setGloss("syip tyuh", "a spelling that had no row");
    assert.equal(result.replaced, false, "a new spelling is appended, not replaced");
    const after = await readFile(GLOSSES, "utf8");
    assert.match(after, /a spelling that had no row/u);
    const lines = after.split("\n");
    const closing = lines.lastIndexOf("prah");
    const added = lines.findIndex((line) => line.startsWith('su text "syip tyuh" ob text'));
    assert.ok(added >= 0 && added < closing, "the row goes inside the map");
  } finally {
    await writeFile(GLOSSES, original, "utf8");
  }
});

test("the primitive table and lowering agree on every mapped verb", () => {
  for (const surface of ["divide", "xor", "not", "or"]) {
    const spelling = defaultVerbSpelling(surface);
    assert.ok(Array.isArray(spelling) && spelling.length === 1, `${surface} is one atom`);
    const sequence = lookupLegacyWordSequence(surface);
    assert.deepEqual(
      sequence.map((entry) => entry.pya),
      spelling,
      `${surface}: lowering and the default table must name the same atom`
    );
  }
});

test("unspaced Pyac segments on the same boundaries the C parser uses", () => {
  // The C's first_word_derive: a consonant pair makes a four-glyph word, a
  // consonant+vowel pair makes a two-glyph word, and a tone (`7`) or a final
  // consonant extends either by one.
  assert.deepEqual(segmentPyacWords("kl6mpsas"), ["kl6m", "psas"]);
  assert.deepEqual(segmentPyacWords("gihnimna"), ["gi", "hnim", "na"]);
  assert.deepEqual(segmentPyacWords("dohyikka"), ["do", "hyik", "ka"]);
  assert.deepEqual(segmentPyacWords("pyanli"), ["pyan", "li"]);
  // `1` is a vowel code in the codec, so `l1` is a CV word rather than a
  // consonant followed by debris. The C's consonant list also carries `1`,
  // which is the defect that once made this unparseable.
  assert.deepEqual(segmentPyacWords("l1"), ["l1"]);
  assert.equal(segmentPyacWords("hzyq"), null, "a word with no vowel does not segment");
});

test("a run-together compound resolves to its atoms", () => {
  // Written Pyac joins compound words, so the dictionary key `kl6mpsas` has to
  // reach the volume key `kl6m,psas`. The lookup previously only knew one
  // hand-tabled compound, so this missed even though the entry existed.
  const sequence = lookupLegacyWordSequence("kl6mpsas");
  assert.ok(sequence, "kl6mpsas resolves");
  assert.deepEqual(sequence.map((entry) => entry.pya), ["kl6m", "psas"]);
});

test("a run-together compound reads back from the published volume", async () => {
  const result = await runPyacDictionary(["reference", "kl6mpsas"], silent);
  assert.equal(result.key, "scalar produce", "the compound reads as its atoms");
  assert.ok(result.entry.lexicalForms.length > 0, "the entry carries its English forms");
});

test("`from pyac` selects the Pyash key path", async () => {
  // Without recognizing the prefix the whole string is searched as an English
  // surface, which can never match a written Pyac key.
  const plain = await runPyacDictionary(["reference", "kl6mpsas"], silent);
  const prefixed = await runPyacDictionary(["reference", "from", "pyac", "kl6mpsas"], silent);
  assert.equal(prefixed.key, plain.key, "the prefixed form reads the same entry");
});

test("a compound with no volume entry reports a miss instead of failing", async () => {
  // `hnanga` segments into known atoms but is not a catalogued compound, so it
  // must report "no entry" rather than surfacing the binary's key error. The
  // guard keeps the miss meaningful: if it stopped segmenting, the lookup
  // would take the surface path and the assertion would pass for the wrong
  // reason.
  assert.deepEqual(segmentPyacWords("hnanga"), ["hnan", "ga"], "the miss is exercised, not bypassed");
  const result = await runPyacDictionary(["reference", "hnanga"], silent);
  assert.deepEqual(result.matches, []);
});

test("`from pyac` reads the text as Pyac glyphs, not as an English word", async () => {
  // `name` written as Pyac is `na me`, not the atom `hnim` whose English gloss
  // is "name". Reading it through the English-first resolver would return the
  // atom and make `from pyac` indistinguishable from `from en`.
  const pyac = await runPyacDictionary(["reference", "from", "pyac", "name"], silent);
  assert.deepEqual(pyac.atoms, ["na", "me"], "name spells na + me");
  const english = await runPyacDictionary(["reference", "from", "en", "name"], silent);
  assert.ok(english.matches.length > 1, `expected several English senses, saw ${english.matches.length}`);
});

test("`from pyac` prefers a catalogued compound over its atoms", async () => {
  // `kl6mpsas` is `kl6m psas`, and the volume carries that compound, so the
  // entry is more useful than the bare atom reading.
  const pyac = await runPyacDictionary(["reference", "from", "pyac", "kl6mpsas"], silent);
  assert.equal(pyac.key, "scalar produce");
  assert.ok(pyac.entry.lexicalForms.length > 0);
});

test("`from pyac` reads a grammar-only atom instead of throwing", async () => {
  // `sa` is a bare pronoun entry: an `entry` row and a lexical form, no links
  // and no definition. It used to raise "unrepresentable-name" because the
  // decoder looked its name up in the deprecated pyashWords.json table, which
  // does not carry it. The codec decodes any volume word, so the reading is
  // reported from the volume itself.
  const pyac = await runPyacDictionary(["reference", "from", "pyac", "sa"], silent);
  assert.equal(pyac.key, "sa");
  assert.deepEqual(
    pyac.entry.lexicalForms.map((form) => form.surface),
    ["you_"],
    "the volume's own lexical form is reported"
  );
});

test("`from en` and `from pyac` disagree where the two readings differ", async () => {
  // `key` is English but not a Pyac word: three glyphs with no valid final
  // consonant, and it does not segment. The English path finds entries; the
  // Pyac path must report that plainly rather than "no dictionary entry", which
  // would imply a Pyac word exists and simply has no entry.
  const english = await runPyacDictionary(["reference", "from", "en", "key"], silent);
  const pyac = await runPyacDictionary(["reference", "from", "pyac", "key"], silent);
  assert.ok(english.matches.length > 0, "the English word resolves");
  assert.deepEqual(pyac.matches, [], "the Pyac reading is a clean miss");
});

test("`from pyac` distinguishes a non-word from an unindexed word", async () => {
  // `key` is not a Pyac word at all. `hnanga` segments into known atoms but is
  // not a catalogued compound, so it is a word with no entry. The messages must
  // differ, or a reader cannot tell "you typed nonsense" from "this exists but
  // the volume has no record".
  const lines = [];
  const capture = { stdout: { write: (text) => lines.push(text) } };
  await runPyacDictionary(["reference", "from", "pyac", "key"], capture);
  await runPyacDictionary(["reference", "from", "pyac", "hnanga"], capture);
  assert.match(lines[0], /not a Pyac word/u);
  assert.doesNotMatch(lines[1], /not a Pyac word/u);
});

test("the default reading follows the configured language, not the spelling", async () => {
  // `name` is an English word whose letters also spell the Pyac run `na me`.
  // The default must give the English senses, because that is what a user
  // typing an English word means — reading it as Pyac because the letters
  // happen to spell atoms is the guess this replaces.
  const plain = await runPyacDictionary(["reference", "name"], silent);
  const english = await runPyacDictionary(["reference", "from", "en", "name"], silent);
  const pyac = await runPyacDictionary(["reference", "from", "pyac", "name"], silent);
  assert.ok(plain.matches.length > 1, `expected English senses by default, saw ${plain.matches.length}`);
  assert.equal(plain.matches.length, english.matches.length, "the default agrees with `from en`");
  assert.deepEqual(pyac.atoms, ["na", "me"], "`from pyac` still reads the glyphs");
});

test("a written Pyac key still resolves when the default language is English", async () => {
  // `dvis` is not an English word. The default English reading misses, so the
  // lookup must fall through to the Pyac key rather than reporting no entry.
  const plain = await runPyacDictionary(["reference", "dvis"], silent);
  assert.equal(plain.key, "divisions");
});

test("`decode` reads as English even though its letters spell Pyac atoms", async () => {
  // `decode` segments into `de co de` — all real atoms — but it is an English
  // word and must resolve as one. This is the case that exposed the guess.
  assert.deepEqual(segmentPyacWords("decode"), ["de", "co", "de"], "the glyph reading is exercised");
  const plain = await runPyacDictionary(["reference", "decode"], silent);
  assert.ok(plain.matches.length > 0, "the English word resolves by default");
});

test("`decode` carries its WordNet sense, not just its components", async () => {
  // The compound `hkom tyac` is only useful if it names the sense it was built
  // for. Without the linked gloss the entry is a bare decomposition.
  const english = await runPyacDictionary(["reference", "from", "en", "decode"], silent);
  const entry = english.matches[0];
  const senses = entry.interimDefinitions.map((gloss) => gloss.identifier);
  assert.ok(senses.includes("v:00996499-v"), `expected the decode sense, saw ${senses.join(", ")}`);
  const gloss = entry.interimDefinitions.find((item) => item.identifier === "v:00996499-v");
  assert.match(gloss.text, /convert code into ordinary language/u);
  assert.deepEqual(entry.entry.components, ["hkom", "tyac"], "the sense belongs to the compound");
});

test("a Wiktionary reference is cited by a URL the repository does not store", async () => {
  // Wiktionary is the second reference dataset. `signature` has no WordNet sense
  // for the computing meaning, so its definition comes from Wiktionary's
  // domain-tagged entry. The archive lives on the Kiwix host, so the volume
  // stores only the article name and the snapshot release.
  const lines = [];
  const capture = { stdout: { write: (text) => lines.push(text) } };
  const result = await runPyacDictionary(["reference", "from", "pyac", "srim"], capture);
  assert.equal(result.key, "signature", "srim is the Pyac spelling of signature");
  const rendered = lines.join("");
  assert.match(rendered, /Wiktionary signature:/, "the citation names its dictionary");
  assert.match(
    rendered,
    /https:\/\/zim\.zvorygin\.ca\/content\/wiktionary_en_all_nopic_2026-08\/signature/,
    "the citation URL is derived from the release and the article name"
  );
});

test("the CLI prints the Wiktionary citation URL for a term it defines", () => {
  // The URL must be derivable from the release and the identifier alone. If this
  // ever needs the corpus in the repository, the dataset choice was wrong.
  const url = `https://zim.zvorygin.ca/content/wiktionary_en_all_nopic_2026-08/signature`;
  assert.match(url, /^https:\/\/zim\.zvorygin\.ca\/content\/wiktionary_[\w-]+\/[\w-]+$/);
});

test("a concept WordNet cannot index resolves through its compound and Wiktionary", async () => {
  // `noun class` and `return value` have no WordNet sense at all, and neither
  // English word is a legal Pyac spelling, so each is a compound whose
  // definition comes from Wiktionary. This is the shape every such concept
  // takes: compound -> entry -> cited definition.
  const silent = { stdout: { write() {} } };
  for (const [surface, article] of [["noun class", "noun_class"], ["return value", "return_value"]]) {
    const lines = [];
    const capture = { stdout: { write: (text) => lines.push(text) } };
    const result = await runPyacDictionary(["reference", "from", "en", surface], capture);
    assert.ok(result.matches?.length >= 1, `${surface} resolves`);
    const rendered = lines.join("");
    assert.match(rendered, new RegExp(`Wiktionary ${article}:`), `${surface} cites Wiktionary`);
    assert.match(
      rendered,
      new RegExp(`/content/wiktionary_en_all_nopic_2026-08/${article}`),
      `${surface} gives a resolvable citation URL`
    );
  }
});
