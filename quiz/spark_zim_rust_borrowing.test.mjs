import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { splitSentences } from "../program/library/sentenceSplitter.mjs";
import { parse } from "../program/understand/index.mjs";

const examplePath = path.join(process.cwd(), "examples/pyash/spark-zim-rust-borrowing.pya");

test("Spark ZIM Rust example routes local inference through Housekeeper and validates retrieved-doc code", async () => {
  const source = await fs.readFile(examplePath, "utf8");

  for (const sentence of splitSentences(source)) {
    assert.doesNotThrow(() => parse(sentence), `invalid Pyash sentence: ${sentence}`);
  }

  assert.match(source, /PYA_GPU_MANAGER_REQUIRED/u);
  assert.match(source, /PYA_GPU_HOUSEKEEPER_URL/u);
  assert.match(source, /from state "ollama" via state "SparkLLM\/Spark-X2\.6-4B:q4_k_m"/u);
  assert.match(source, /module\/saddle_tools\.pya/u);
  assert.match(source, /search the configured ZIM library/u);
  assert.match(source, /download markdown/u);
  assert.match(source, /read markdown/u);
  assert.match(source, /rustc --test examples\/out\/spark-rust-borrowing\.rs/u);
  assert.match(source, /atmost num 6/u);
  assert.match(source, /examples\/out\/spark-rust-borrowing-result\.md/u);
});
