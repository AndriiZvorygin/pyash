import assert from "node:assert/strict";
import test from "node:test";

import { parseEnglishWordNetAtomCollisionDecisionResponse } from "../command/wordnet_atom_collision_refinery.mjs";

test("accepted curated atom sense overrides a conflicting model selection", () => {
  const curatedCandidate = {
    source: "n:00874089-n",
    pos: "n",
    target: "exponential",
    definition: "the process of raising a quantity to some assigned power",
    lemmas: ["exponentiation"],
    pyacExactCitation: true,
    pyacCitedDefinitions: ["the process of raising a quantity to some assigned power"],
    hypernyms: [],
    english30kRank: 28635,
    tagCount: 0
  };
  const otherCandidate = {
    ...curatedCandidate,
    source: "a:02976819-a",
    pos: "a",
    definition: "of or involving exponents",
    pyacExactCitation: true,
    english30kRank: 2320,
    tagCount: 1
  };
  const item = {
    id: "atom:swos",
    targetId: "atom:swos",
    partOfSpeech: "mixed",
    pyac: "swos",
    labels: ["exponential"],
    responseId: "slot-swos",
    curatedLock: {
      source: curatedCandidate.source,
      reviewId: "vocabulary-review-64c2b390455c1151514a1920",
      evidence: "swos names the exponentiation operation."
    }
  };
  const batch = [{ item, candidates: [otherCandidate, curatedCandidate] }];
  const response = JSON.stringify({ decisions: [{
    id: item.responseId,
    status: "select",
    source: otherCandidate.source,
    rationale: "The adjective seems more common."
  }] });

  const parsed = parseEnglishWordNetAtomCollisionDecisionResponse(response, batch);

  assert.equal(parsed.valid, true);
  assert.equal(parsed.decisions[0].source, curatedCandidate.source);
  assert.equal(parsed.decisions[0].decisionSource, "accepted-curated");
  assert.match(parsed.decisions[0].rationale, /Accepted curated Pyash atom mapping/u);
});
