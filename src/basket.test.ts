import { test } from "node:test";
import assert from "node:assert/strict";
import {
  movePick,
  deletionPlan,
  cleanupScope,
  updateSources,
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
test("reorder keeps cross-album origins, identity and order through reload and new picks", () => {
  const c = { ...a, id: "3", video: true };
  const three = selection(both, new Set([...ids, "3"]), [c], "33");
  const moved = movePick(three, "3", 0);
  assert.deepEqual([...moved.keys()], ["3", "1", "2"]);
  assert.equal(moved.get("3"), three.get("3"));
  assert.equal(moved.get("2")?.source, "22");
  assert.deepEqual(movePick(moved, "3", 2), three);
  assert.equal(movePick(moved, "4", 0), moved);
  assert.equal(movePick(moved, "1", -1), moved);
  assert.equal(movePick(moved, "1", 3), moved);
  assert.deepEqual(
    [
      ...selection(
        reconcileBasket(moved, [a], new Set()),
        new Set(["1", "2", "3", "4"]),
        [{ ...a, id: "4" }],
        "44",
      ).keys(),
    ],
    ["3", "1", "2", "4"],
  );
});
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
  assert.deepEqual(after.get("2"), { ...both.get("2"), source: "" });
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

const mixed = selection(
  both,
  new Set(["1", "2", "3", "4"]),
  [
    { ...a, id: "3", video: true },
    { ...a, id: "4" },
  ],
  "",
);
test("cross-album deletion freezes photos and videos, once per ID in basket order", () => {
  const snapshot = new Map(mixed);
  const plan = deletionPlan(snapshot);
  snapshot.clear();
  assert.deepEqual(
    plan.photos.map((p) => p.id),
    ["1", "2", "3", "4"],
  );
  assert.deepEqual(
    [...plan.origins],
    [
      ["1", "11"],
      ["2", "22"],
      ["3", ""],
      ["4", ""],
    ],
  );
  assert.equal(plan.limited, false);
  assert.equal(plan.videos, 1);
});
test("range deletion handles video-only and mixed ranges without widening the scope", () => {
  for (const ids of [[], ["missing"]]) {
    const plan = deletionPlan(mixed, new Set(ids));
    assert.equal(plan.limited, true);
    assert.deepEqual(plan.photos, []);
  }
  const plan = deletionPlan(mixed, new Set(["3", "2", "1"]));
  assert.deepEqual(plan.photos, [a, b, mixed.get("3")!.photo]);
  assert.deepEqual(deletionPlan(mixed, new Set(["3"])).photos, [
    mixed.get("3")!.photo,
  ]);
  assert.equal(plan.videos, 1);
});
test("only verified deletions leave the basket after an interrupted cross-album batch", () => {
  const deleted = new Set(["1"]);
  const left = reconcileBasket(mixed, [a, b], deleted);
  assert.deepEqual([...left.keys()], ["2", "3", "4"]);
  assert.deepEqual(
    [...sources(left)],
    [
      ["22", ["2"]],
      ["", ["3", "4"]],
    ],
  );
  assert.deepEqual(
    deletionPlan(left).photos.map((p) => p.id),
    ["2", "3", "4"],
  );
});

test("completed removals keep picks until a decision, forget only detached sources, and can clear just this batch", () => {
  const done = new Set(["1"]);
  const kept = updateSources(both, done, "remove", "", new Map([["1", "11"]]));
  assert.deepEqual([...kept.keys()], ["1", "2"]);
  assert.equal(kept.get("1")?.source, "");
  assert.equal(kept.get("2")?.source, "22");
  const scope = cleanupScope(kept, { label: "解除相簿", before: both, done });
  assert.deepEqual([...scope.done], ["1"]);
  assert.deepEqual([...scope.all], ["1", "2"]);
  assert.deepEqual([...withoutPicks(kept, scope.done).keys()], ["2"]);
  assert.equal(withoutPicks(kept, scope.all).size, 0);
  assert.equal(
    updateSources(both, done, "remove", "", new Map([["1", "22"]])).get("1")
      ?.source,
    "11",
  );
});
test("completion cannot clear later picks or reselected IDs after a reload", () => {
  const third = { ...a, id: "3" };
  const moved = updateSources(both, ids, "move", "77");
  assert.equal(moved.get("2")?.source, "77");
  const refreshed = reconcileBasket(moved, [{ ...a, title: "new" }], new Set());
  const replaced = selection(
    withoutPicks(refreshed, new Set(["2"])),
    new Set(["1", "2", "3"]),
    [a, b, third],
    "22",
  );
  const scope = cleanupScope(replaced, {
    label: "轉移相簿",
    before: both,
    done: ids,
  });
  assert.deepEqual([...scope.all], ["1"]);
  assert.deepEqual([...scope.done], ["1"]);
  assert.deepEqual([...withoutPicks(replaced, scope.all).keys()], ["2", "3"]);
  assert.equal(
    cleanupScope(new Map(), { label: "加入相簿", before: both, done: ids }).all
      .size,
    0,
  );
});
