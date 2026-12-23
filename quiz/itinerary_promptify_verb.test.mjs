import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import { parse } from "../program/understand/index.mjs";
import { interpret } from "../program/bridge/index.mjs";
import { forget, doRemember, remember } from "../program/remember/index.mjs";

test("promptify converts itinerary cuts into per-cut image prompts", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        { mood: "ya", su: { name: "cut 001" }, since: { num: 0 }, until: { num: 2 }, ob: { text: "pray daily" }, be: "cut" },
        { mood: "ya", su: { name: "cut 002" }, since: { num: 2 }, until: { num: 4 }, ob: { text: "serve others" }, be: "cut" }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(String(options?.body ?? "{}"));
    const user = Array.isArray(payload?.messages) ? payload.messages.at(-1)?.content ?? "" : "";
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { content: `prompt:${user}` } })
    };
  };

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts be promptify do"
    );
    await interpret(sentence);
    const resultFact = remember("result");
    assert.equal(resultFact?.be, "itinerary");
    const resultFilename = String(resultFact?.ob?.filename ?? "");
    assert.match(resultFilename, /artifacts\/(?:promptify\/[0-9]{14}-[0-9a-f]{6}|[0-9]{8}-[0-9]{3}-.+)\/.+\.series\.pya$/u);
    const manifestText = await fs.readFile(resultFilename, "utf8");
    assert.match(manifestText, /^su name teaching draw prompts be series def$/mu);
    const rows = Array.isArray(resultFact?.ob?.series) ? resultFact.ob.series : [];
    assert.equal(rows.length, 2);
    assert.match(String(rows[0]?.ob?.text ?? ""), /prompt:instruction:\s*Turn this cut into an image prompt\./u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /current_cut:\s*pray daily/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /previous_cut:\s*EMPTY/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /next_cut:\s*serve others/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /full_script:\s*pray daily serve others/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /pray daily/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /current_cut:\s*serve others/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /previous_cut:\s*pray daily/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /next_cut:\s*EMPTY/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /previous_prompt_1:\s*prompt:/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /previous_prompt_2:\s*EMPTY/u);
    assert.equal(Number(rows[0]?.since?.num ?? -1), 0);
    assert.equal(Number(rows[1]?.until?.num ?? -1), 4);
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify by num 0 disables prior prompt carryover", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        { mood: "ya", su: { name: "cut 001" }, since: { num: 0 }, until: { num: 2 }, ob: { text: "pray daily" }, be: "cut" },
        { mood: "ya", su: { name: "cut 002" }, since: { num: 2 }, until: { num: 4 }, ob: { text: "serve others" }, be: "cut" }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(String(options?.body ?? "{}"));
    const user = Array.isArray(payload?.messages) ? payload.messages.at(-1)?.content ?? "" : "";
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { content: `prompt:${user}` } })
    };
  };

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts by num 0 be promptify do"
    );
    await interpret(sentence);
    const resultFact = remember("result");
    const rows = Array.isArray(resultFact?.ob?.series) ? resultFact.ob.series : [];
    assert.equal(rows.length, 2);
    assert.match(String(rows[0]?.ob?.text ?? ""), /previous_prompt_1:\s*EMPTY/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /previous_prompt_2:\s*EMPTY/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /previous_prompt_1:\s*EMPTY/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /previous_prompt_2:\s*EMPTY/u);
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify accepts packet template placeholders from ob text", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        { mood: "ya", su: { name: "cut 001" }, since: { num: 0 }, until: { num: 2 }, ob: { text: "first cut" }, be: "cut" },
        { mood: "ya", su: { name: "cut 002" }, since: { num: 2 }, until: { num: 4 }, ob: { text: "second cut" }, be: "cut" }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(String(options?.body ?? "{}"));
    const user = Array.isArray(payload?.messages) ? payload.messages.at(-1)?.content ?? "" : "";
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { content: `prompt:${user}` } })
    };
  };

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text quoted.text.CUR=[[current_cut]]|PREV=[[previous_cut]]|NEXT=[[next_cut]]|P1=[[previous_prompt_1]].text.quoted for name mind to name itinerary teaching draw prompts be promptify do"
    );
    await interpret(sentence);
    const rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
    assert.equal(rows.length, 2);
    assert.match(String(rows[0]?.ob?.text ?? ""), /CUR=first cut/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /PREV=EMPTY/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /NEXT=second cut/u);
    assert.match(String(rows[0]?.ob?.text ?? ""), /P1=EMPTY/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /CUR=second cut/u);
    assert.match(String(rows[1]?.ob?.text ?? ""), /P1=prompt:CUR=first cut/u);
  } finally {
    globalThis.fetch = priorFetch;
  }
});


test("promptify marks Andrii source cuts with configured image-edit workflow", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "draw character routes" },
    be: "map",
    ob: {
      map: {
        "andrii zvorygin": {
          ob: {
            text: "aliases: andrii or andrii zvorygin or zvorygin\nworkflow: andrii_zvorygin_image_flux2_klein_image_edit_4b_distilled\nprefix: same guy but cartoony.\nsuffix: clear eyes."
          }
        }
      }
    }
  });
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        {
          mood: "ya",
          su: { name: "cut 001" },
          since: { num: 0 },
          until: { num: 2 },
          ob: { text: "Andrii Zvorygin sits at a computer pondering the next scene." },
          be: "cut"
        }
      ]
    }
  });
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { content: "a thoughtful bearded man at a computer desk" } })
  });

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts by num 0 be promptify do"
    );
    await interpret(sentence);
    const rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.ob?.text, "a thoughtful bearded man at a computer desk");
    assert.equal(rows[0]?.fromtext?.text, "Andrii Zvorygin sits at a computer pondering the next scene.");
    assert.equal(rows[0]?.as?.text, "andrii_zvorygin_image_flux2_klein_image_edit_4b_distilled");
    const manifestText = await fs.readFile(String(remember("result")?.ob?.filename ?? ""), "utf8");
    assert.match(manifestText, /fromtext text "Andrii Zvorygin sits at a computer pondering the next scene\." as text "andrii_zvorygin_image_flux2_klein_image_edit_4b_distilled" ya/u);
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify does not infer a character workflow without a route map", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        {
          mood: "ya",
          su: { name: "cut 001" },
          since: { num: 0 },
          until: { num: 2 },
          ob: { text: "Free will decides the turn." },
          be: "cut"
        }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { content: "Andrii Zvorygin chooses a garden path." } })
  });

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts by num 0 be promptify do"
    );
    await interpret(sentence);
    const rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.ob?.text, "Andrii Zvorygin chooses a garden path.");
    assert.equal(rows[0]?.as, undefined);
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify marks source cuts from custom character draw routes", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "draw character routes" },
    be: "map",
    ob: {
      map: {
        mira: {
          ob: {
            text: "aliases: mira or mira sol\nworkflow: mira_image_edit_flow\nprefix: same woman with silver glasses.\nsuffix: clean hands, clear eyes."
          }
        }
      }
    }
  });
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        {
          mood: "ya",
          su: { name: "cut 001" },
          since: { num: 0 },
          until: { num: 2 },
          ob: { text: "Mira Sol studies a seed catalogue by the window." },
          be: "cut"
        }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { content: "a person reading at a bright window" } })
  });

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts by num 0 be promptify do"
    );
    await interpret(sentence);
    const rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.ob?.text, "a person reading at a bright window");
    assert.equal(rows[0]?.as?.text, "mira_image_edit_flow");
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify can mark generated person prompts with custom character route", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "draw character routes" },
    be: "map",
    ob: {
      map: {
        "andrii people": {
          ob: {
            text: "aliases: person or man or woman or people\nworkflow: andrii_zvorygin_image_flux2_klein_image_edit_4b_distilled\nprefix: same guy but cartoony, one Andrii only: broad pale canvas gardener hat, mostly straight long brown hair tucked under it, with a few strands visible, long brown auburn beard with copper tones.\nsuffix: no severed body parts. no extra limbs. no bad eyes. irises visible."
          }
        }
      }
    }
  });
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        { mood: "ya", su: { name: "cut 001" }, since: { num: 0 }, until: { num: 2 }, ob: { text: "A quiet desk beside a window." }, be: "cut" }
      ]
    }
  });

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { content: "a thoughtful person sitting at a computer" } })
  });

  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts by num 0 be promptify do"
    );
    await interpret(sentence);
    const rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.ob?.text, "a thoughtful person sitting at a computer");
    assert.equal(rows[0]?.as?.text, "andrii_zvorygin_image_flux2_klein_image_edit_4b_distilled");
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test("promptify routes through the housekeeper when the mind backend is strata", async () => {
  forget();
  doRemember({
    mood: "ya",
    su: { name: "teaching cuts" },
    be: "itinerary",
    ob: {
      series: [
        { mood: "ya", su: { name: "cut 001" }, since: { num: 0 }, until: { num: 2 }, ob: { text: "pray daily" }, be: "cut" },
        { mood: "ya", su: { name: "cut 002" }, since: { num: 2 }, until: { num: 4 }, ob: { text: "serve others" }, be: "cut" }
      ]
    }
  });
  doRemember({ mood: "ya", su: { name: "mind backend" }, be: "default", ob: { name: "strata command mind" } });
  doRemember({ mood: "ya", su: { name: "mind model" }, be: "default", ob: { text: "qwen4" } });
  const priorManager = process.env.PYA_GPU_HOUSEKEEPER_URL;
  process.env.PYA_GPU_HOUSEKEEPER_URL = "http://housekeeper.test";

  const submissions = [];
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/submit")) {
      submissions.push(JSON.parse(String(options.body ?? "{}")));
      return { ok: true, status: 200, json: async () => ({ jobId: `job-${submissions.length}` }) };
    }
    if (/\/job\/[^/]+\/wait/u.test(target)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "success",
          result: { choices: [{ message: { content: `managed ${submissions.length}` } }] }
        })
      };
    }
    throw new Error(`unexpected housekeeper fetch ${target}`);
  };

  let rows = [];
  try {
    const sentence = parse(
      "su name prompt stage from name itinerary teaching cuts ob text \"Turn this cut into an image prompt.\" for name mind to name itinerary teaching draw prompts be promptify do"
    );
    await interpret(sentence);
    rows = Array.isArray(remember("result")?.ob?.series) ? remember("result").ob.series : [];
  } finally {
    globalThis.fetch = priorFetch;
    if (priorManager === undefined) delete process.env.PYA_GPU_HOUSEKEEPER_URL;
    else process.env.PYA_GPU_HOUSEKEEPER_URL = priorManager;
    forget();
  }

  assert.equal(submissions.length, 2);
  assert.equal(submissions[0].runtimeName, "strata");
  assert.equal(submissions[0].profileName, "qwen4");
  assert.equal(submissions[0].jobSpec?.kind, "strata-chat");
  assert.equal(submissions[0].jobSpec?.payload?.messages?.[0]?.role, "system");
  assert.equal(rows.length, 2);
  assert.match(String(rows[0]?.ob?.text ?? ""), /managed 1/u);
  assert.match(String(rows[1]?.ob?.text ?? ""), /managed 2/u);
});
