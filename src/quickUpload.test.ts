import test from "node:test";
import assert from "node:assert/strict";
import {
  placePanel,
  dragOutside,
  canChange,
  publicRows,
} from "./quickUpload.ts";

const primary = { x: 0, y: 50, width: 3200, height: 1700, scale: 2 };
const left = { x: -1500, y: 0, width: 1500, height: 900, scale: 1 };
test("quick panel uses the usable lower right and restores a second monitor", () => {
  const fresh = { x: 2652, y: 1202, width: 500, height: 500 };
  assert.deepEqual(placePanel([primary]), fresh);
  const saved = { x: -980, y: 47, width: 390, height: 420 };
  assert.deepEqual(placePanel([primary, left], saved), saved);
  assert.deepEqual(placePanel([primary], saved), fresh);
  assert.deepEqual(placePanel([primary], { ...saved, x: NaN }), fresh);
  const clamped = placePanel([primary], {
    x: 3160,
    y: 1710,
    width: 630,
    height: 590,
  });
  assert.deepEqual(clamped, { x: 2570, y: 1160, width: 630, height: 590 });
  assert.deepEqual(
    placePanel([left], { x: -1480, y: 40, width: 2000, height: 3000 }),
    { x: -1500, y: 0, width: 1500, height: 900 },
  );
});
test("dragging past any edge removes a row only on a deliberate release outside", () => {
  const start = { x: 70, y: 115 };
  assert.equal(dragOutside(start, 200, 245, 250, 250), false);
  assert.equal(dragOutside({ x: 2, y: 3 }, -1, 3, 250, 250), false);
  for (const [x, y] of [
    [-1, 8],
    [1, -10],
    [20, 250],
    [260, 130],
  ])
    assert.ok(dragOutside(start, x, y, 250, 250));
});
test("read-only, busy, a pending confirmation and stale actions protect the shared list", () => {
  const ready = { revision: 3, readOnly: false, busy: false, confirm: false };
  assert.ok(canChange(ready, 3));
  for (const key of ["readOnly", "busy", "confirm"])
    assert.ok(!canChange({ ...ready, [key]: true }, 3));
  assert.ok(!canChange(ready, 2));
});
test("quick window only receives display data with the original order and drop time", () => {
  const rows = [1, 2, 3, 4].map((id) => ({
    id,
    name: id + ".jpg",
    addedAt: 100 + id,
    remote: id === 1 ? "remote" : undefined,
    error: id === 3 ? "private error" : undefined,
    size: 1000,
    video: false,
  }));
  const view = publicRows(rows, new Set([2]));
  assert.deepEqual(
    view.map((r) => r.status),
    ["done", "sending", "error", "waiting"],
  );
  assert.deepEqual(view[0], {
    id: 1,
    name: "1.jpg",
    video: false,
    addedAt: 101,
    status: "done",
  });
});
