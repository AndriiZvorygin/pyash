#!/usr/bin/env node

import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sentenceToPyash } from "../program/beautiful.mjs";
import {
  clearExchangeRecorder,
  setExchangeRecorder,
  setExchangeRunId,
  setExchangeStrict
} from "../program/bridge/exchange.mjs";
import { runPyacEnglishFormRefinery } from "../program/library/translation/pyac_english_form_refinery.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_ROOT = path.join(REPOSITORY_ROOT, "artifacts");

function processStateFromProcStat(source) {
  const close = String(source ?? "").lastIndexOf(")");
  if (close < 0) return "";
  return String(source).slice(close + 1).trim().split(/\s+/u)[0] || "";
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    try {
      const state = processStateFromProcStat(fsSync.readFileSync(`/proc/${pid}/stat`, "utf8"));
      if (state === "Z" || state === "X") return false;
    } catch {}
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function reclaimStaleLock(lockPath, recoveryPath) {
  let recoveryHandle;
  try {
    recoveryHandle = await fs.open(recoveryPath, "wx");
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
  try {
    let originalContent;
    let originalStat;
    try {
      [originalContent, originalStat] = await Promise.all([fs.readFile(lockPath, "utf8"), fs.stat(lockPath)]);
    } catch (error) {
      return error?.code === "ENOENT";
    }
    const ownerPid = Number(originalContent.trim());
    if (!Number.isSafeInteger(ownerPid) || ownerPid < 1 || processIsAlive(ownerPid)) return false;
    let currentContent;
    let currentStat;
    try {
      [currentContent, currentStat] = await Promise.all([fs.readFile(lockPath, "utf8"), fs.stat(lockPath)]);
    } catch (error) {
      return error?.code === "ENOENT";
    }
    if (currentContent !== originalContent || currentStat.dev !== originalStat.dev || currentStat.ino !== originalStat.ino) {
      return false;
    }
    await fs.rm(lockPath, { force: true });
    return true;
  } finally {
    await recoveryHandle.close();
    await fs.rm(recoveryPath, { force: true });
  }
}

async function acquireRunLock(artifactRoot = ARTIFACT_ROOT) {
  await fs.mkdir(artifactRoot, { recursive: true });
  const lockPath = path.join(artifactRoot, ".pyac-english-form-refinery.lock");
  const recoveryPath = `${lockPath}.recovery`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const handle = await fs.open(lockPath, "wx");
      await handle.writeFile(`${process.pid}\n`, "utf8");
      await handle.close();
      return () => fs.rm(lockPath, { force: true });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (await reclaimStaleLock(lockPath, recoveryPath)) continue;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error("a Pyac English form refinery run is already active");
}

export async function runPyacEnglishFormRefineryCommand({ report = console.log, ...options } = {}) {
  const releaseLock = await acquireRunLock(options.artifactRoot ?? ARTIFACT_ROOT);
  let newspaperPath = "";
  let newspaperWrite = Promise.resolve();
  setExchangeRecorder({
    runRoot: options.repositoryRoot ?? REPOSITORY_ROOT,
    record: (sentence) => {
      if (!newspaperPath || !sentence) return;
      newspaperWrite = newspaperWrite.then(async () => {
        await fs.mkdir(path.dirname(newspaperPath), { recursive: true });
        await fs.appendFile(newspaperPath, `${sentenceToPyash(sentence)}\n`, "utf8");
      });
      return newspaperWrite;
    }
  });
  setExchangeStrict(true);
  try {
    const result = await runPyacEnglishFormRefinery({
      ...options,
      report,
      onRunReady: ({ runId }) => {
        newspaperPath = path.join(options.repositoryRoot ?? REPOSITORY_ROOT, "newspaper", `${runId}.pya`);
        setExchangeRunId(runId);
      }
    });
    await newspaperWrite;
    report(JSON.stringify(result, null, 2));
    return result;
  } finally {
    try {
      await newspaperWrite;
    } finally {
      clearExchangeRecorder();
      await releaseLock();
    }
  }
}

function isMainModule() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  try {
    const result = await runPyacEnglishFormRefineryCommand();
    if (result.remainingEntryCount > 0 || result.failedCount > 0) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error?.stack || error?.message || String(error)}\n`);
    process.exitCode = 1;
  }
}
