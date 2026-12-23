import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selection,
  reconcileBasket,
  sources,
  readDrafts,
  numbered,
  includeAdded,
} from "./basket";
import { project } from "./reload";
import { recheck } from "./albumChecks";
const a = { id: "1", title: "A", date: "2025-01-02", thumb: "", uploaded: "" };
const b = { ...a, id: "2", title: "B" };
const ids = new Set(["1", "2"]);
const first = selection(new Map(), new Set(["1"]), [a], "11");
const both = selection(first, ids, [a, b], "22");
test("a shared photo keeps its first source across albums and hidden picks survive filtering", () => {
  assert.deepEqual(
    [...sources(both)],
    [
      ["11", ["1"]],
      ["22", ["2"]],
    ],
  );
  assert.deepEqual(selection(both, new Set(["1"]), [b], "22"), first);
  assert.equal(selection(both, new Set(), [], "").size, 0);
});
test("scoped reload preserves other picks and reconciles only confirmed changes", () => {
  const after = reconcileBasket(
    both,
    [{ ...a, title: "new" }],
    new Set(),
    { ids: new Set(["1"]), source: "33" },
    "22",
  );
  assert.equal(after.get("1")?.photo.title, "new");
  assert.equal(after.get("1")?.source, "33");
  assert.deepEqual(after.get("2"), { photo: b, source: "" });
  assert.deepEqual(reconcileBasket(both, [], new Set(["2"])), first);
});
test("a move out of the active album only removes its own picks, including shared items by source", async () => {
  const leaving = new Set(["1"]);
  assert.deepEqual(
    project([a, b], {
      kind: "album",
      ids,
      automatic: false,
      leave: true,
      leaving,
    }),
    [b],
  );
  const r = await recheck(
    {
      ids,
      mode: "move",
      remaining: [...ids],
      to: "33",
      from: "@origins",
      fromById: new Map([
        ["1", "11"],
        ["2", "22"],
      ]),
      title: "",
    },
    async (id) => ({ info: id === "1" ? a : b, albums: ["33", "22"] }),
    () => {},
    () => false,
  );
  assert.deepEqual(r.pending?.remaining, ["2"]);
});
test("verified additions appear once in the destination index without virtual labels", () => {
  assert.deepEqual(includeAdded([a], [a, { ...b, album: "完全無相簿" }, b]), [
    a,
    b,
  ]);
});
test("drafts accept local IDs only and batch titles follow the basket order", () => {
  assert.throws(() =>
    readDrafts(JSON.stringify([{ id: "11", title: "cloud" }])),
  );
  assert.deepEqual(readDrafts('[{"id":"@local-3","title":"trip"}]'), [
    { id: "@local-3", title: "trip", count: 0, videos: 0 },
  ]);
  assert.equal(numbered(" Trip ", 1, 120), "Trip 002");
});

import { stripRange } from "./basket";
import { withoutPicks } from "./removal";
test("filmstrip removal is inclusive, reversible and preserves other albums across virtual pages", () => {
  const photos = Array.from({ length: 255 }, (_, n) => ({
    ...a,
    id: String(n + 1),
  }));
  const basket = selection(
    both,
    new Set(photos.map((p) => p.id)),
    photos,
    "33",
  );
  const forward = stripRange(basket, "2", "254");
  assert.equal(forward.size, 253);
  assert.deepEqual([...stripRange(basket, "254", "2")], [...forward]);
  const remaining = withoutPicks(basket, forward);
  assert.deepEqual([...remaining.keys()], ["1", "255"]);
  assert.deepEqual(
    [...sources(remaining)],
    [
      ["11", ["1"]],
      ["33", ["255"]],
    ],
  );
  assert.equal(basket.size, 255);
});
test("a stale endpoint never removes other picks and a single click covers only one", () => {
  assert.deepEqual([...stripRange(both, "2", "2")], ["2"]);
  for (const [a, b] of [
    ["1", "3"],
    ["3", "2"],
  ])
    assert.equal(stripRange(both, a, b).size, 0);
});

test("missing preview metadata never blanks an existing filmstrip selection", () => {
  const old = { ...a, thumb: "old" };
  const picked = selection(new Map(), new Set(["1"]), [old], "11");
  const changed = reconcileBasket(picked, [{ ...a, title: "new" }], new Set());
  assert.deepEqual(changed.get("1")?.photo, { ...old, title: "new" });
  assert.equal(
    reconcileBasket(changed, [{ ...a, thumb: "updated" }], new Set()).get("1")
      ?.photo.thumb,
    "updated",
  );
});
