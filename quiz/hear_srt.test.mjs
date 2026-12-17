import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { parse } from "../program/understand/index.mjs";
import { interpret } from "../program/bridge/index.mjs";
import { doRemember, forget, remember } from "../program/remember/index.mjs";
import { state } from "../program/bridge/state.mjs";
import { hear } from "../program/verbs/hear.mjs";

test("Qwen SRT distinguishes explicit zero cues from failed responses", async () => {
  forget();
  const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
  const input = path.join(dir, "input.wav");
  const output = path.join(dir, "output.srt");
  await fs.writeFile(input, "audio");
  const request = parse(`su name test transcript from filename "${input}" become wo srt to filename "${output}" be hear do`);
  const invoke = (transcribeQwenChunkedFn) => hear(request, {
    remember: name => name === "hear backend default" ? { ob: { text: "qwen" } } : undefined,
    transcribeQwenChunkedFn
  });
  for (const payload of [undefined, {}, { transcript: "words" }, { transcript: "words", srt: "" }, { srt: "" }]) {
    await assert.rejects(invoke(async () => payload), /hear defective/);
  }
  await assert.rejects(invoke(async () => { throw new Error("backend offline"); }), /backend offline/);
  await assert.rejects(fs.stat(output), { code: "ENOENT" });
  await invoke(async () => ({ srt: "", transcript: "" }));
  assert.equal(await fs.readFile(output, "utf8"), "");
  assert.equal(JSON.parse(await fs.readFile(`${output}.metadata.json`, "utf8")).backend, "qwen-comfyui");
});

async function run(line) {
  const sentence = parse(line);
  return interpret(sentence);
}

test("hear become wo srt writes explicit output file with fixture", async () => {
  forget();
  const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
  const inputPath = path.join(dir, "input.wav");
  const outputPath = path.join(dir, "output.srt");
  await fs.writeFile(inputPath, "fake-audio", "utf8");
  process.env.PYA_HEAR_FIXTURE = "first line\nsecond line";
  try {
    const result = await run(`su name srt from filename "${inputPath}" become wo srt to filename "${outputPath}" be hear do`);
    assert.equal(result?.value?.filename, outputPath);
    const srt = await fs.readFile(outputPath, "utf8");
    assert.match(srt, /1\n00:00:00,000 --> 00:00:02,000\nfirst line/u);
    assert.match(srt, /2\n00:00:02,000 --> 00:00:04,000\nsecond line/u);
  } finally {
    delete process.env.PYA_HEAR_FIXTURE;
  }
});

test("hear become wo srt writes a zero-cue file for blank audio", async () => {
  forget();
  const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
  const inputPath = path.join(dir, "silent.wav");
  const outputPath = path.join(dir, "silent.srt");
  await fs.writeFile(inputPath, "fake-silent-audio", "utf8");
  process.env.PYA_HEAR_FIXTURE = "[BLANK_AUDIO]";
  try {
    const result = await run(`su name silent transcript from filename "${inputPath}" become wo srt to filename "${outputPath}" be hear do`);
    assert.equal(result?.value?.filename, outputPath);
    assert.equal(await fs.readFile(outputPath, "utf8"), "");
    const metadata = JSON.parse(await fs.readFile(`${outputPath}.metadata.json`, "utf8"));
    assert.equal(metadata.format, "srt");
    assert.equal(metadata.backend, "fixture");
  } finally {
    delete process.env.PYA_HEAR_FIXTURE;
  }
});

test("hear become wo srt defaults to artifacts output path", async () => {
  forget();
  const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
  const inputPath = path.join(dir, "input.wav");
  await fs.writeFile(inputPath, "fake-audio", "utf8");
  process.env.PYA_HEAR_FIXTURE = "single line";
  try {
    await run(`su name srt out from filename "${inputPath}" become wo srt be hear do`);
    const fact = remember("srt out");
    assert.equal(fact?.be, "hear");
    assert.ok(fact?.ob?.filename?.endsWith(".srt"));
    const srt = await fs.readFile(fact.ob.filename, "utf8");
    assert.match(srt, /00:00:00,000 --> 00:00:02,000/u);
  } finally {
    delete process.env.PYA_HEAR_FIXTURE;
  }
});

test("hear stream supports become wo srt", async () => {
  forget();
  process.env.PYA_HEAR_FIXTURE = "line one\nline two";
  try {
    const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
    const inputPath = path.join(dir, "stream.wav");
    const outputPath = path.join(dir, "stream.srt");
    await fs.writeFile(inputPath, "fake-audio", "utf8");
    const result = await run(`su name live from filename "${inputPath}" become wo srt to filename "${outputPath}" be hear vyah stream do`);
    assert.equal(result?.value?.filename, outputPath);
    const srt = await fs.readFile(outputPath, "utf8");
    assert.match(srt, /line one/u);
    assert.match(srt, /-->/u);
  } finally {
    delete process.env.PYA_HEAR_FIXTURE;
  }
});

test("hear become wo srt resolves input from evoke artifact when from is omitted", async () => {
  forget();
  const dir = await fs.mkdtemp(path.join(process.cwd(), "artifacts", "hear-srt-"));
  const inputPath = path.join(dir, "input.wav");
  const outputPath = path.join(dir, "output.srt");
  await fs.writeFile(inputPath, "fake-audio", "utf8");
  process.env.PYA_HEAR_FIXTURE = "evoke line";
  state.currentEvokeRef = { ob: { name: "artifact-evoke" } };
  try {
    doRemember({
      su: { name: "artifact-evoke" },
      be: "artifact",
      to: { filename: inputPath },
      ob: { name: "evoke-run" },
      mood: "ya"
    });
    const result = await interpret(parse(`su name srt out become wo srt to filename "${outputPath}" be hear do`));
    assert.equal(result?.value?.filename, outputPath);
    const srt = await fs.readFile(outputPath, "utf8");
    assert.match(srt, /evoke line/u);
  } finally {
    state.currentEvokeRef = null;
    delete process.env.PYA_HEAR_FIXTURE;
  }
});
