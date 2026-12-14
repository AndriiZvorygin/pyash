import test from "node:test";
import assert from "node:assert/strict";

import {
  runEspeakPhoneticTasks,
  transcribeAtomPhoneticEvidence
} from "../program/library/translation/espeak_phonetic_evidence.mjs";

test("eSpeak-NG transcribes each provided language with its matching voice", async () => {
  const calls = [];
  const result = await transcribeAtomPhoneticEvidence([
    { language: "en", surface: "sentence" },
    { language: "zh", surface: "句", pronunciation: "ju4" },
    { language: "zhy", surface: "句", pronunciation: "geoi3" }
  ], {
    binary: "espeak-test",
    execute: async (binary, args) => {
      calls.push({ binary, args });
      return { stdout: "  t\u200dɕˈy5\n" };
    }
  });

  assert.deepEqual(calls.map(({ binary, args }) => [binary, args.slice(0, 5)]), [
    ["espeak-test", ["-q", "--ipa=3", "-v", "en-us", "sentence"]],
    ["espeak-test", ["-q", "--ipa=3", "-v", "cmn-latn-pinyin", "ju4"]],
    ["espeak-test", ["-q", "--ipa=3", "-v", "yue-latn-jyutping", "geoi3"]]
  ]);
  assert.equal(result.provider, "espeak-ng");
  assert.equal(result.entries[0].transcription, "tɕˈy5");
  assert.match(result.entries[1].source, /cmn-latn-pinyin/u);
  assert.equal(Number.isFinite(result.durationMs), true);
});

test("eSpeak-NG rejects unromanized Chinese surfaces and empty output", async () => {
  await assert.rejects(
    transcribeAtomPhoneticEvidence([{ language: "zh", surface: "句" }], { execute: async () => ({ stdout: "" }) }),
    /requires Pinyin or Jyutping/u
  );
  await assert.rejects(
    transcribeAtomPhoneticEvidence([{ language: "en", surface: "sentence" }], { execute: async () => ({ stdout: " " }) }),
    /empty IPA transcription/u
  );
});

test("eSpeak-NG task runner checkpoints bounded batches with result timing", async () => {
  const checkpointTasks = new Map();
  const progress = [];
  let persisted = 0;
  const tasks = ["a", "b", "c"].map((key) => ({ key, translations: [{ language: "en", surface: key }] }));
  checkpointTasks.set("a", { key: "a", status: "completed", result: { entries: [] } });

  const result = await runEspeakPhoneticTasks(tasks, {
    checkpointTasks,
    parallelism: 1,
    transcribe: async (translations) => ({
      provider: "espeak-ng",
      durationMs: 3,
      entries: [{ language: "en", transcription: translations[0].surface, source: "fixture" }]
    }),
    persist: async () => { persisted++; },
    onProgress: (update) => progress.push(update)
  });

  assert.deepEqual(result, { completed: 2, total: 2 });
  assert.equal(persisted, 2);
  assert.deepEqual(progress, [{ completed: 1, total: 2 }, { completed: 2, total: 2 }]);
  for (const key of ["b", "c"]) {
    const saved = checkpointTasks.get(key);
    assert.equal(saved.status, "completed");
    assert.equal(saved.durationMs, 3);
    assert.ok(saved.startedAt);
    assert.ok(saved.completedAt);
    assert.equal("translations" in saved, true);
    assert.equal(saved.translations, undefined);
    assert.equal(saved.result.entries[0].transcription, key);
  }
});
