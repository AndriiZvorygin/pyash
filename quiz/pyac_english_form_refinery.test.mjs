import test from "node:test";
import assert from "node:assert/strict";

import {
  createQueuedMindPyacEnglishFormTransport,
  parsePyacEnglishFormRefineryConfig
} from "../program/library/translation/pyac_english_form_refinery.mjs";

test("Pyac English form config reads its Housekeeper target host", () => {
  const config = parsePyacEnglishFormRefineryConfig([
    "su name translation_pyac_english_form_refinery be map def",
    'su text "format" ob text "pyac-english-form-refinery-v1" ya',
    'su text "housekeeper-target-host-id" ob text "SWAC" ya',
    "prah"
  ].join("\n"));

  assert.equal(config.housekeeperTargetHostId, "swac");
});

test("Pyac English form transport carries the explicit Housekeeper target in its durable GPU duty", async () => {
  const interpreted = [];
  const transport = createQueuedMindPyacEnglishFormTransport({
    interpret: async (sentence) => {
      interpreted.push(sentence);
      return interpreted.length === 1
        ? { ob: { text: "queued" } }
        : { ob: { text: "success" }, result: { text: "browser" } };
    },
    parse: (source) => source,
    housekeeperTargetHostId: "SWAC"
  });

  const result = await transport({
    input: { prompt: "Choose a precise dictionary form." },
    handleId: "pyac-english-form-entry",
    attempt: 1
  });

  assert.equal(result, "browser");
  const jobSource = String(interpreted[0]);
  const match = jobSource.match(/ ob text (".*") vyah start future be gpu mind do/u);
  assert.ok(match, "the first GPU duty sentence carries its JSON job spec");
  const jobSpec = JSON.parse(JSON.parse(match[1]));
  assert.equal(jobSpec.housekeeperTargetHostId, "swac");
});
