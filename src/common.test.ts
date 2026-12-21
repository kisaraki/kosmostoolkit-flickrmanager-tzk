import test from "node:test";
import assert from "node:assert/strict";
import { within, compare, batchCost, split, take } from "./common.ts";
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
test("ranks, tie breaks and limits", () => {
  const a = {
    name: "a",
    scores: [19, 13, 9, 8, 15, 10, 9, 9],
    reason: "",
    advice: "",
  };
  const b = { ...a, scores: [18, 15, 9, 8, 14, 9, 10, 9] };
  assert.ok(compare(a, b) < 0);
  assert.deepEqual(
    [19, 20, 29, 30].map((x) => split(x, 20, 10)),
    ["精選", "潛力", "潛力", "未入選"],
  );
  assert.equal(split(0, 0, 1), "潛力");
  assert.equal(take(Array.from({ length: 83 }), 3).length, 3);
});
