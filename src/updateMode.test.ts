import test from "node:test";
import assert from "node:assert/strict";
import { modeFrom, autoInstall } from "./updateMode";
test("installation requires explicit opt in and an available startup update", () => {
  for (const value of [null, "broken", "notify", "manual"])
    assert.equal(autoInstall(modeFrom(value), true, "1.0.0"), false);
  assert.equal(autoInstall("auto", false, "1.0.0"), false);
  assert.equal(autoInstall("auto", true, null), false);
  assert.equal(autoInstall("auto", true, "1.0.1"), true);
});
