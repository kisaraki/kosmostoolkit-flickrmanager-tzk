import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  resize,
  orient,
  milliseconds,
  step,
  shortcuts,
  preload,
  ratios,
} from "./slides";
test("custom sizes, fixed ratios, portrait and landscape round to whole pixels", () => {
  assert.deepEqual([defaults.width, defaults.height], ["1024", "768"]);
  const lock = { ...defaults, locked: true };
  for (const ratio of ratios) {
    const [a, b] = ratio.split(":").map(Number);
    const d = resize({ ...lock, ratio }, "width", String(100 * a));
    assert.equal(d.height, String(100 * b));
    const vertical = orient(d, true);
    assert.equal(vertical.width, d.height);
    assert.equal(
      resize(vertical, "height", String(60 * a)).width,
      String(60 * b),
    );
    assert.deepEqual(orient(vertical, false), d);
  }
  assert.equal(
    resize({ ...lock, ratio: "16:9" }, "height", "720").width,
    "1280",
  );
  assert.equal(
    resize({ ...lock, locked: false }, "height", "421").width,
    "1024",
  );
  assert.equal(resize(lock, "width", "999").height, "749");
});
test("interval in 100 ms steps, including input validation", () => {
  assert.equal(milliseconds("0.1"), 100);
  assert.equal(milliseconds("4.3"), 4300);
  for (const s of ["0", "0.01", "1.23", "-1", "Infinity", ""])
    assert.equal(milliseconds(s), 0);
});
test("all slide shortcuts, pause state and playlist ends", () => {
  assert.deepEqual(
    [
      "ArrowLeft",
      "PageUp",
      "ArrowRight",
      "PageDown",
      " ",
      "Home",
      "End",
      "Escape",
    ].map((k) => shortcuts(k)),
    ["prev", "prev", "next", "next", "pause", "first", "last", "close"],
  );
  assert.equal(shortcuts("Delete"), undefined);
  const initial = { index: 0, paused: false };
  assert.deepEqual(step(initial, "prev", 4, false), initial);
  const paused = step(initial, "pause", 4, false)!;
  assert.equal(paused.paused, true);
  const last = step(paused, "last", 4, false)!;
  assert.deepEqual(last, { index: 3, paused: true });
  assert.equal(step(last, "next", 4, false), null);
  assert.deepEqual(step(last, "next", 4, true), paused);
  assert.deepEqual(step(last, "first", 4, false), paused);
  assert.equal(step(paused, "close", 4, true), null);
});
test("bounded background originals skip videos and deduplicate foreground, failures and seeks", async () => {
  const calls: string[] = [],
    release: (() => void)[] = [];
  const q = preload(
    [
      { id: "a" },
      { id: "b", video: true },
      { id: "c" },
      { id: "d" },
      { id: "e" },
    ],
    (id) => {
      calls.push(id);
      return new Promise<void>((resolve) => release.push(resolve));
    },
  );
  const early = q.load("a");
  assert.deepEqual(calls, ["a", "c"]);
  const skipped = q.load("e");
  release[0]();
  await early;
  await Promise.resolve();
  assert.deepEqual(calls, ["a", "c", "e"]);
  q.stop();
  release[1]();
  release[2]();
  await skipped;
  assert.deepEqual(calls, ["a", "c", "e"]);
  let count = 0;
  const fail = preload([{ id: "1" }, { id: "2" }], async (id) => {
    count++;
    if (id === "1") throw Error("no original");
  });
  assert.equal(await fail.load("1"), false);
  assert.equal(await fail.load("2"), true);
  assert.equal(await fail.load("1"), false);
  assert.equal(count, 2);
  fail.stop();
});
