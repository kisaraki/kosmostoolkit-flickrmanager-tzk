import test from "node:test";
import assert from "node:assert/strict";
import { within, batchCost } from "./common.ts";
test("date boundaries, seconds, empty time", () => {
  const t = "2026-02-02T10:30";
  assert.ok(within("2026-02-02 10:30:59", t, t));
  assert.equal(within("", t, ""), false);
  assert.equal(within("2026-02-02 10:29:59", t, ""), false);
  assert.ok(within("", "", ""));
});
test("transfer requests include removal groups", () => {
  assert.equal(batchCost("move", 51), 53);
  assert.equal(batchCost("remove", 50), 1);
  assert.equal(batchCost("add", 25), 25);
});
