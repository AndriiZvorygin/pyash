import test from "node:test";
import assert from "node:assert/strict";

import {
  decodePyacSentence,
  renderEnglishFromVliw,
  translatePyacToEnglishPyash
} from "../program/library/translation/pyac_to_english_pyash.mjs";
import {
  decodePhraseVliw,
  lowerPhraseVliw,
  lowerSentencePhraseVliw,
  renderVliwPyac
} from "../program/library/vliw/phrase.mjs";

test("Pyac lowering uses suffix roles instead of structural su/ob/name tokens", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "mi na" },
    ob: { name: "hcas pu ka" },
    be: "pfin ki"
  });
  const decoded = decodePhraseVliw(lowered.vectors);
  assert.deepEqual(decoded.tokens.map((token) => token.pya), [
    "mi", "na", "hcas", "pu", "ka", "pfin", "ki", "ya"
  ]);
});

test("Pyac lowering marks an explicitly named variable while lexical phrases stay unmarked", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "mi na" },
    be: "pfin ki"
  }, { markNames: true });
  assert.deepEqual(decodePhraseVliw(lowered.vectors).tokens.map((token) => token.pya), [
    "mi", "gi", "na", "pfin", "ki", "ya"
  ]);
});

test("Pyac decoder separates English Pyash from encoded structural evidence", () => {
  const result = decodePyacSentence("mina nyahye hcaspuka pfinkiya");
  assert.equal(result.pyash, "ya su I be walked ob our houses.");
  assert.equal(result.structural, "su name mi na ob name nyah ye hcas pu ka be pfin ki ya");
  assert.equal(result.englishPyash, "ya su I be walked ob our houses.");
  assert.equal(result.english, "I walked our houses.");
  assert.deepEqual(
    result.tokens.map((token) => token.parts.map((part) => part.pya)),
    [["mi", "na"], ["nyah", "ye"], ["hcas", "pu", "ka"], ["pfin", "ki", "ya"]]
  );
});

test("Pyac decoder restores phrase-final location cases", () => {
  const result = decodePyacSentence("mina hcasputwih pfinkiya");
  assert.equal(result.pyash, "ya su I be walked into houses.");
  assert.equal(result.structural, "su name mi na ob name hcas pu twih be pfin ki ya");
  assert.equal(result.english, "I walked into houses.");

  for (const [pya, preposition] of [
    ["nweh", "within"],
    ["psuh", "on"],
    ["bveh", "under"],
    ["gvah", "beneath"],
    ["lwah", "through"]
  ]) {
    const result = decodePyacSentence(`mina hcaspu${pya} pfinkiya`);
    assert.equal(result.english, `I walked ${preposition} houses.`, pya);
  }
});

test("Pyac decoder derives English roles and prepositions from VLIW grammar", () => {
  const prayerOpening = decodePyacSentence("nyahye hpapwu cyakte saye hnimna swutpyohjwih");
  assert.equal(
    prayerOpening.englishPyash,
    "may O our dad in heaven, su your name be holy."
  );
  assert.equal(prayerOpening.english, "Our dad in heaven, may your name be holy.");

  const negativeImperative = decodePyacSentence("nyahyi no hyocma tlakpcih");
  assert.equal(
    negativeImperative.englishPyash,
    "do su you be not bring to us to temptation."
  );
  assert.equal(negativeImperative.english, "Do not bring to us to temptation.");
});

test("relative-clause marker renders its English surface instead of its structural label", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "pyan na" },
    be: "pcim ra",
    ob: { name: "la sren ra kcin ka" }
  });
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.match(result.englishPyash, /that exhibits/u);
  assert.doesNotMatch(result.englishPyash, /dependent clause/u);
});

test("frequentative passive aspect renders beside the sentence mood", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "tseh",
    su: { name: "mi na" },
    be: "pfin pyoh ra2"
  });
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.equal(result.englishPyash, "can often su I be walked.");
});

test("relative clauses retain the parent phrase before their dependent action", () => {
  const result = decodePyacSentence(
    "pyanna mrattlihka xyekpu wa twot la drenra kcin lyastlihti cyahtlih ba yatlihpwahya"
  );
  assert.match(result.englishPyash, /ob a mix(?: of)? feelings and activity that demonstrates/u);
  assert.match(result.englishPyash, /someone for something/u);
});

test("head-final genitive object phrases keep the head at the end", () => {
  const result = decodePyacSentence("pyanna xyekpu wa twotti mrattlihkaya");
  assert.equal(result.englishPyash, "ya su love ob a mix of feelings and activity.");
});

test("relative clauses precede their head-final parent phrase", () => {
  const result = decodePyacSentence(
    "pyanna la drenra kcin lyas tlih ka cyah tlih ba ya tlih pwah ba xyekpu wa twotti mrattlihkaya"
  );
  assert.match(result.englishPyash, /ob a mix of feelings and activity that demonstrates a deep interest/u);
  assert.match(result.englishPyash, /for someone or something/u);
});

test("passive relative clauses render their agent before the action", () => {
  const lowered = lowerPhraseVliw({
    tokens: "pcah la nros nyit pu dlih pyan ti je txak pyoh tseh ba ryik ryak pu na twum dlih nweh syi7h".split(/\\s+/u)
  });
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.equal(
    result.englishPyash,
    "there are su chemical reactions within the brain that can be triggered by the contrasting sorts of love."
  );
});

test("benefactive renders for across a mixed noun and pronoun phrase", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "pyan na" },
    be: "pcim ra",
    ob: { name: "tlih kcin crin ka cyah tlih ba ya tlih pwah" }
  });
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.equal(
    result.englishPyash,
    "ya su love be fulfill ob a deep admiration for someone or something."
  );
  assert.doesNotMatch(result.englishPyash, /\bob (?:for|to|from|in)\b/u);
  assert.match(result.englishPyash, /someone or something/u);
});

test("head-initial number markers render before the English noun head", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "pyan na" },
    be: "dren ra",
    ob: { name: "kcin lyas tlih ka" }
  });
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.equal(result.englishPyash, "ya su love be demonstrate ob a deep interest.");
});

test("head-final genitive phrases render several sorts of love", () => {
  const result = decodePyacSentence("pyanti nyitponasyi7h");
  assert.equal(result.pyash, "there are su several sorts of love.");
  assert.equal(result.englishPyash, "there are su several sorts of love.");
  assert.equal(result.english, "Several sorts of love.");
});

test("head-final genitive phrases render many sorts of love", () => {
  const result = decodePyacSentence("pyanti nyittl6hnasyi7h");
  assert.equal(result.pyash, "there are su many sorts of love.");
  assert.equal(result.englishPyash, "there are su many sorts of love.");
  assert.equal(result.english, "Many sorts of love.");
});

test("VLIW back-translation preserves a factorized existential list", () => {
  const result = decodePyacSentence(
    "fyifyi ba pyat fluhga pxa7n pyantlihyi ba hramnweh ba hfacma ba tlanpuma ba ba hciktlihma pyannatsehsyi7h"
  );

  assert.equal(
    result.englishPyash,
    "there can be su love to self, to a friend such as platonic love, within romance, to family, to gods, or to a thought."
  );
  assert.equal(
    result.english,
    "There can be love to self, to a friend such as platonic love, within romance, to family, to gods, or to a thought."
  );
});

test("Pyac compounds fuse on the surface and decode through the compound lexicon", () => {
  const lowered = lowerSentencePhraseVliw({
    mood: "ya",
    su: { name: "pyan na" },
    be: "lwak hzan ra",
    ob: { name: "xyen ka clah tlih pwah" }
  });
  const decoded = decodePhraseVliw(lowered.vectors);
  assert.equal(renderVliwPyac(decoded), "pyanna xyenka clahtlihpwah lwakhzanraya");
  const result = renderEnglishFromVliw(lowered.vectors);
  assert.equal(result.englishPyash, "ya su love be include ob nurture for another.");

  const roundTrip = decodePyacSentence("pyanna xyenka clahtlihpwah lwakhzanraya");
  assert.equal(roundTrip.pyash, "ya su love be include ob nurture for another.");
});

test("Pyac document translation keeps one record per input line", () => {
  const result = translatePyacToEnglishPyash("mina hcaspuka pfinkiya\nmina hpupka kwinpcih");
  assert.equal(result.records.length, 2);
  assert.match(result.englishPyash, /ya su I be walked ob houses\./u);
  assert.match(result.englishPyash, /do su I be give ob bread\./u);
});

test("Pyac decoder rejects vocabulary that cannot be segmented", () => {
  assert.throws(
    () => decodePyacSentence("unknown pfinkiya"),
    (error) => error.code === "invalid-pyac-translation"
  );
});

test("Pyac decoder takes lexical English from the dictionary", () => {
  const result = decodePyacSentence("pyuh nyahyi cwakso hxucpcih");
  const hxuc = result.tokens.at(-1).parts.find((part) => part.pya === "hxuc");
  assert.equal(hxuc.english, "rescuing");
  assert.equal(result.englishPyash, "do su you be rescue to us from evil.");
  assert.equal(result.english, "But rescue to us from evil.");
});

test("VLIW projection honors a selected lexical gloss over the root lemma", () => {
  const lowered = lowerPhraseVliw({ tokens: ["htit", "na", "tseh", "syi7h"] });
  const result = renderEnglishFromVliw(lowered.vectors, { glosses: { htit: "thing" } });
  assert.equal(result.englishPyash, "there can be su thing.");
});

test("Pyac decoder uses Pyash surface atoms as glosses and their lemma table for inflection", () => {
  assert.equal(decodePyacSentence("mina pfinya").englishPyash, "ya su I be walk.");
  assert.equal(decodePyacSentence("mina pfinkiya").englishPyash, "ya su I be walked.");
  assert.equal(decodePyacSentence("mina mratkiya").englishPyash, "ya su I be mixed.");
  assert.equal(decodePyacSentence("mina mratpfihya").englishPyash, "ya su I be mixing.");
  assert.equal(decodePyacSentence("mina txakpfihya").englishPyash, "ya su I be triggering.");
});
