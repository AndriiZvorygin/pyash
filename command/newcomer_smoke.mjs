#!/usr/bin/env node
// Newcomer smoke check: run the curated first-run ladder exactly as a new
// user would, from a clean checkout after `npm ci`. Fails if any example
// exits non-zero or hello-world does not print its greeting. This guards
// the documented install path in the README and getting-started guide.

import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const LADDER = [
  { file: "examples/pyash/hello-world.pya", expect: "Hello, world!" },
  { file: "examples/pyash/add-basic.pya" },
  { file: "examples/pyash/ceremony-invoke.pya" },
  { file: "examples/pyash/evoke-ret.pya" },
  { file: "examples/pyash/read-file.pya" },
  { file: "examples/pyash/compile-loop.pya" }
];

function runExample({ file }) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(root, "run"), [file], { cwd: root });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${file}: timed out after 30s`));
    }, 30000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`${file}: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`${file}: exited ${code}\n${stderr.slice(-500)}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

let failed = false;
for (const entry of LADDER) {
  try {
    const stdout = await runExample(entry);
    if (entry.expect && !stdout.includes(entry.expect)) {
      throw new Error(`${entry.file}: output did not include ${JSON.stringify(entry.expect)}`);
    }
    console.log(`ok ${entry.file}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${err.message}`);
  }
}

if (failed) process.exit(1);
console.log("newcomer smoke: all ladder examples passed");
