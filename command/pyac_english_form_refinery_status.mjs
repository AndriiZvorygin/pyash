#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";

import { inspectPyacEnglishFormRefinery } from "../program/library/translation/pyac_english_form_refinery.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

try {
  const status = await inspectPyacEnglishFormRefinery({ repositoryRoot: REPOSITORY_ROOT });
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error?.stack || error?.message || String(error)}\n`);
  process.exitCode = 1;
}
