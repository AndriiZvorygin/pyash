import assert from "node:assert/strict";
import test from "node:test";

import { analyzeAudioActivity } from "../command/lyric_audio_activity.mjs";

const sampleRate = 16_000;

function synthesize(durationSeconds, sample) {
  const sampleCount = Math.round(sampleRate * durationSeconds);
  const bytes = Buffer.alloc(sampleCount * 2);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = Math.max(-1, Math.min(1, sample(index / sampleRate)));
    bytes.writeInt16LE(Math.round(value * 32_767), index * 2);
  }
  return bytes;
}

test("audio activity classifies digital silence and keeps spans monotonic", () => {
  const result = analyzeAudioActivity(Buffer.alloc(sampleRate * 2 / 4), { sampleRate });
  assert.equal(result.duration, 0.25);
  assert.ok(result.spans.length > 0);
  assert.ok(result.spans.every((span) => span.label === "near-silence"));
  for (let index = 1; index < result.spans.length; index += 1) {
    assert.ok(result.spans[index - 1].end <= result.spans[index].start + 1e-9);
  }
});

test("a single stable tone is not promoted to vocal evidence from pitch alone", () => {
  const pcm = synthesize(0.4, (time) => 0.3 * Math.sin(2 * Math.PI * 440 * time));
  const result = analyzeAudioActivity(pcm, { sampleRate });
  assert.ok(result.spans.every((span) => span.label !== "vocal-likely"));
});

test("harmonic voiced fixtures produce deterministic vocal-likely spans", () => {
  const pcm = synthesize(0.5, (time) => {
    let value = 0;
    for (let harmonic = 1; harmonic <= 8; harmonic += 1) {
      value += Math.sin(2 * Math.PI * 180 * harmonic * time) / harmonic;
    }
    return value * 0.12;
  });
  const first = analyzeAudioActivity(pcm, { sampleRate });
  const second = analyzeAudioActivity(pcm, { sampleRate });
  assert.deepEqual(first, second);
  assert.ok(first.spans.some((span) => span.label === "vocal-likely"));
});
