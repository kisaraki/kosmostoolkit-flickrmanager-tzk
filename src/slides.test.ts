import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  resize,
  orient,
  milliseconds,
  parseRounds,
  type Cursor,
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
  const initial = { index: 0, round: 1, paused: false };
  assert.deepEqual(step(initial, "prev", 4, 1), initial);
  const paused = step(initial, "pause", 4, 1)!;
  assert.equal(paused.paused, true);
  const last = step(paused, "last", 4, 1)!;
  assert.deepEqual(last, { index: 3, round: 1, paused: true });
  assert.equal(step(last, "next", 4, 1), null);
  assert.deepEqual(step(last, "first", 4, 1), paused);
  assert.equal(step(paused, "close", 4, 0), null);
});
test("the initial pass counts and only a valid zero means endless playback", () => {
  assert.equal(parseRounds(defaults.rounds), 1);
  assert.equal(parseRounds("0"), 0);
  assert.equal(parseRounds("003"), 3);
  assert.equal(parseRounds("4294967295"), 4294967295);
  for (const input of [
    "",
    " ",
    "-1",
    "1.5",
    "0.1",
    "1e2",
    "4294967296",
    "Infinity",
  ])
    assert.equal(parseRounds(input), undefined, input);
});
test("play the full strip once or exactly N times, with zero continuing until exit", () => {
  for (const rounds of [1, 2, 3, 0]) {
    let cursor: Cursor | null = { index: 0, paused: false, round: 1 };
    for (let r = 1; r <= (rounds || 100); r++) {
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(cursor, { index: i, round: r, paused: false });
        cursor = step(cursor!, "next", 3, rounds);
      }
    }
    if (rounds) assert.equal(cursor, null);
    else {
      assert.deepEqual(cursor, { index: 0, round: 101, paused: false });
      assert.equal(step(cursor!, "close", 3, 0), null);
    }
  }
});
test("pause, Home, End and backward navigation respect round boundaries", () => {
  const last = { index: 2, round: 1, paused: true };
  const second = step(last, "next", 3, 2)!;
  assert.deepEqual(second, { index: 0, round: 2, paused: true });
  assert.deepEqual(step(second, "prev", 3, 2), last);
  const end = step(second, "last", 3, 2)!;
  assert.deepEqual(step(end, "first", 3, 2), second);
  const resumed = step(end, "pause", 3, 2)!;
  assert.equal(resumed.round, 2);
  assert.equal(step(resumed, "next", 3, 2), null);
  assert.deepEqual(step({ ...last, index: 0 }, "prev", 3, 0), last);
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
