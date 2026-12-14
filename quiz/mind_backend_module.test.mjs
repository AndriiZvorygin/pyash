import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../program/understand/index.mjs";
import { interpret } from "../program/bridge/index.mjs";
import { forget } from "../program/remember/index.mjs";

async function run(line) {
  const sentence = parse(line);
  return interpret(sentence);
}

test("mind uses backend module response when configured", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"module ok\"}";

  try {
    await run('from filename "./module/mind_ollama.pya" ob name mind to name ollama command mind be import do');
    await run("exists su name mind backend be default ob name ollama command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});

test("openai-style mind backend module exposes configured signature", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"openai module ok\"}";

  try {
    await run('from filename "./module/mind_openai.pya" ob name openai command mind be import do');
    await run("exists su name mind backend be default ob name openai command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "openai module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});

test("Strata mind backend module exposes configured signature", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"strata module ok\"}";

  try {
    await run('from filename "./module/mind_strata.pya" ob name strata command mind be import do');
    await run("exists su name mind backend be default ob name strata command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "strata module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});

test("llama.cpp mind backend module exposes its Housekeeper-managed signature", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = JSON.stringify({ response: "llama.cpp module ok" });

  try {
    await run('from filename "./module/mind_llama_cpp.pya" ob name local model command mind be import do');
    await run("exists su name mind backend be default ob name local model command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "llama.cpp module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});

test("Z.AI mind backend routes through its isolated Codex runner", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"zai module ok\"}";

  try {
    await run('from filename "./module/mind_zai.pya" ob name zai command mind be import do');
    await run("exists su name mind backend be default ob name zai command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "zai module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});

test("MiniMax mind backend module exposes its selectable signature", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"MiniMax module ok\"}";

  try {
    await run('from filename "./module/mind_minimax.pya" ob name minimax command mind be import do');
    await run("exists su name mind backend be default ob name minimax command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "Hello" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "MiniMax module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});


test("katago mind backend module exposes configured signature", async () => {
  forget();
  process.env.PYA_COMMAND_RESPONSE = "{\"response\":\"katago module ok\",\"katago\":{\"bestMove\":\"Q16\"}}";

  try {
    await run('from filename "./module/mind_katago.pya" ob name katago command mind be import do');
    await run("exists su name mind backend be default ob name katago command mind ya");
    await run("exists su name mind be mind ya");

    const res = await run('su name prompt ob text "(;GM[1]SZ[19];B[pd])" for name mind to name text out be write do');
    assert.equal(res?.ob?.text, "katago module ok");
  } finally {
    delete process.env.PYA_COMMAND_RESPONSE;
    forget();
  }
});


test("standard discharge verb supports katago lifecycle", async () => {
  forget();
  process.env.PYA_KATAGO_FIXTURE = "truth";
  process.env.PYA_KATAGO_RESPONSE = "{\"message\":\"katago discharged\"}";

  try {
    const res = await run('as wo katago be discharge do');
    assert.equal(res?.value?.boolean ?? res?.ob?.boolean, true);
  } finally {
    delete process.env.PYA_KATAGO_FIXTURE;
    delete process.env.PYA_KATAGO_RESPONSE;
    forget();
  }
});
