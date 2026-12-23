import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DEFAULT_SAMPLE_RATE = 16_000;
const DEFAULT_FRAME_MS = 30;
const DEFAULT_HOP_MS = 10;

export async function decodeAudioPcm(audioFile, { sampleRate = DEFAULT_SAMPLE_RATE } = {}) {
  const { stdout } = await execFileAsync("ffmpeg", [
    "-hide_banner",
    "-loglevel", "error",
    "-i", audioFile,
    "-f", "s16le",
    "-ac", "1",
    "-ar", String(sampleRate),
    "pipe:1"
  ], { encoding: "buffer", maxBuffer: 512 * 1024 * 1024 });
  return Buffer.from(stdout);
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function framePitchAndPeriodicity(values, sampleRate) {
  const decimation = Math.max(1, Math.round(sampleRate / 4_000));
  const downsampled = [];
  for (let index = 0; index + decimation <= values.length; index += decimation) {
    let sum = 0;
    for (let offset = 0; offset < decimation; offset += 1) sum += values[index + offset];
    downsampled.push(sum / decimation);
  }
  if (downsampled.length < 12) return { pitchHz: 0, periodicity: 0, downsampled };
  const mean = downsampled.reduce((sum, value) => sum + value, 0) / downsampled.length;
  for (let index = 0; index < downsampled.length; index += 1) downsampled[index] -= mean;
  const reducedRate = sampleRate / decimation;
  const minimumLag = Math.max(2, Math.floor(reducedRate / 1_000));
  const maximumLag = Math.min(Math.floor(reducedRate / 80), Math.floor(downsampled.length / 2));
  let bestScore = 0;
  let bestLag = 0;
  for (let lag = minimumLag; lag <= maximumLag; lag += 1) {
    let product = 0;
    let energyLeft = 0;
    let energyRight = 0;
    for (let index = 0; index + lag < downsampled.length; index += 1) {
      const left = downsampled[index];
      const right = downsampled[index + lag];
      product += left * right;
      energyLeft += left * left;
      energyRight += right * right;
    }
    const denominator = Math.sqrt(energyLeft * energyRight);
    const score = denominator > 0 ? product / denominator : 0;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  return {
    pitchHz: bestLag > 0 ? reducedRate / bestLag : 0,
    periodicity: clamp(bestScore, 0, 1),
    downsampled
  };
}

function spectralPeakCount(samples, sampleRate) {
  let fftSize = 1;
  while (fftSize < samples.length) fftSize *= 2;
  const real = new Float64Array(fftSize);
  const imaginary = new Float64Array(fftSize);
  const mean = samples.reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const window = samples.length > 1 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (samples.length - 1)) : 1;
    real[index] = (samples[index] - mean) * window;
  }
  for (let index = 1, reversed = 0; index < fftSize; index += 1) {
    let bit = fftSize >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed], real[index]];
      [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
    }
  }
  for (let size = 2; size <= fftSize; size *= 2) {
    const angle = (-2 * Math.PI) / size;
    const half = size >> 1;
    for (let start = 0; start < fftSize; start += size) {
      for (let offset = 0; offset < half; offset += 1) {
        const cosine = Math.cos(angle * offset);
        const sine = Math.sin(angle * offset);
        const even = start + offset;
        const odd = even + half;
        const oddReal = real[odd] * cosine - imaginary[odd] * sine;
        const oddImaginary = real[odd] * sine + imaginary[odd] * cosine;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
      }
    }
  }
  const binRate = sampleRate / fftSize;
  const magnitudes = [];
  for (let index = 1; index < fftSize / 2; index += 1) {
    magnitudes.push({ frequency: index * binRate, magnitude: Math.hypot(real[index], imaginary[index]) });
  }
  const maximum = Math.max(0, ...magnitudes.map((bin) => bin.magnitude));
  if (maximum <= 0) return 0;
  let count = 0;
  for (let index = 1; index < magnitudes.length - 1; index += 1) {
    const bin = magnitudes[index];
    if (bin.frequency < 150 || bin.frequency > 1_900) continue;
    if (bin.magnitude >= maximum * 0.06
      && bin.magnitude > magnitudes[index - 1].magnitude
      && bin.magnitude >= magnitudes[index + 1].magnitude) count += 1;
  }
  return count;
}

function frameLabel({ rmsDbfs, periodicity, pitchHz, differenceEnergyRatio, voiceScore }, energyFloorDbfs) {
  if (rmsDbfs <= energyFloorDbfs) return "near-silence";
  if (pitchHz >= 80 && pitchHz <= 1_000 && periodicity >= 0.65 && voiceScore >= 0.5) {
    return "vocal-likely";
  }
  if (periodicity < 0.25 && differenceEnergyRatio >= 0.5) return "music/no-vocal-likely";
  return "uncertain";
}

function mergeFrames(frames) {
  const spans = [];
  for (const frame of frames) {
    const previous = spans.at(-1);
    if (previous && previous.label === frame.label && frame.start <= previous.end + 1e-6) {
      const count = previous.frameCount;
      previous.end = frame.end;
      previous.rmsDbfs = (previous.rmsDbfs * count + frame.rmsDbfs) / (count + 1);
      previous.pitchHz = (previous.pitchHz * count + frame.pitchHz) / (count + 1);
      previous.periodicity = (previous.periodicity * count + frame.periodicity) / (count + 1);
      previous.voiceScore = (previous.voiceScore * count + frame.voiceScore) / (count + 1);
      previous.spectralPeakCount = (previous.spectralPeakCount * count + frame.spectralPeakCount) / (count + 1);
      previous.frameCount += 1;
    } else {
      spans.push({
        start: frame.start,
        end: frame.end,
        label: frame.label,
        rmsDbfs: frame.rmsDbfs,
        pitchHz: frame.pitchHz,
        periodicity: frame.periodicity,
        voiceScore: frame.voiceScore,
        spectralPeakCount: frame.spectralPeakCount,
        frameCount: 1
      });
    }
  }
  return spans.map(({ frameCount, ...span }) => span);
}

export function analyzeAudioActivity(pcmBytes, {
  sampleRate = DEFAULT_SAMPLE_RATE,
  frameMs = DEFAULT_FRAME_MS,
  hopMs = DEFAULT_HOP_MS,
  energyFloorDbfs = -52
} = {}) {
  const pcm = Buffer.isBuffer(pcmBytes) ? pcmBytes : Buffer.from(pcmBytes ?? []);
  if (pcm.length % 2 !== 0) throw new Error("lyric audio activity defective: PCM byte length must be even");
  if (!Number.isFinite(sampleRate) || sampleRate < 4_000) throw new Error("lyric audio activity defective: sample rate must be at least 4000 Hz");
  if (!Number.isFinite(frameMs) || frameMs <= 0 || !Number.isFinite(hopMs) || hopMs <= 0) {
    throw new Error("lyric audio activity defective: frame and hop sizes must be positive");
  }
  if (!Number.isFinite(energyFloorDbfs) || energyFloorDbfs < -120 || energyFloorDbfs > 0) {
    throw new Error("lyric audio activity defective: energy floor must be between -120 and 0 dBFS");
  }
  const sampleCount = pcm.length / 2;
  const frameSamples = Math.max(1, Math.round(sampleRate * frameMs / 1_000));
  const hopSamples = Math.max(1, Math.round(sampleRate * hopMs / 1_000));
  const duration = sampleCount / sampleRate;
  const frames = [];
  let previousPitchHz = 0;

  for (let startSample = 0; startSample < sampleCount; startSample += hopSamples) {
    const endSample = Math.min(sampleCount, startSample + frameSamples);
    if (endSample - startSample < Math.max(8, frameSamples / 2)) break;
    const values = new Array(endSample - startSample);
    let energy = 0;
    let differenceEnergy = 0;
    let previousValue = 0;
    for (let offset = 0; offset < values.length; offset += 1) {
      const value = pcm.readInt16LE((startSample + offset) * 2) / 32_768;
      values[offset] = value;
      energy += value * value;
      if (offset > 0) {
        const difference = value - previousValue;
        differenceEnergy += difference * difference;
      }
      previousValue = value;
    }
    const rms = Math.sqrt(energy / values.length);
    const rmsDbfs = 20 * Math.log10(Math.max(rms, 1e-8));
    const differenceEnergyRatio = energy > 0 ? clamp(differenceEnergy / (4 * energy), 0, 1) : 0;
    const { pitchHz, periodicity, downsampled } = framePitchAndPeriodicity(values, sampleRate);
    const spectralPeaks = spectralPeakCount(downsampled, sampleRate / Math.max(1, Math.round(sampleRate / 4_000)));
    const pitchContinuous = previousPitchHz > 0 && pitchHz > 0
      ? Number(Math.abs(Math.log2(pitchHz / previousPitchHz)) <= 0.2)
      : 0;
    const peakSupport = clamp((spectralPeaks - 1) / 4, 0, 1);
    const voiceScore = periodicity * peakSupport * (0.55 + 0.45 * pitchContinuous);
    const frame = {
      start: startSample / sampleRate,
      end: Math.min(duration, (startSample + hopSamples) / sampleRate),
      rmsDbfs,
      differenceEnergyRatio,
      pitchHz,
      periodicity,
      pitchContinuous,
      spectralPeakCount: spectralPeaks,
      voiceScore
    };
    frame.label = frameLabel(frame, energyFloorDbfs);
    frames.push(frame);
    previousPitchHz = frame.label === "near-silence" ? 0 : pitchHz;
  }
  if (frames.length) frames.at(-1).end = duration;

  return {
    sampleRate,
    frameMs,
    hopMs,
    energyFloorDbfs,
    duration,
    frameCount: frames.length,
    spans: mergeFrames(frames)
  };
}
