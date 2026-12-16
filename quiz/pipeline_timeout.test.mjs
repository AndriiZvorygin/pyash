import test from "node:test";
import assert from "node:assert/strict";

import { scaleTimeout } from "../program/library/reporter_shared/pipeline-timeout.mjs";

test("pipeline stage timeout scales with recording duration", () => {
  assert.equal(scaleTimeout(60_000, 0, 2), 60_000);
  assert.equal(scaleTimeout(60_000, 30, 2), 120_000);
  assert.equal(scaleTimeout(60_000, -30, 2), 60_000);
});
