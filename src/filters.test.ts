import assert from "node:assert/strict";
import test from "node:test";
import {
  libraryView,
  visibleSelection,
  toggleId,
  resultView,
  allResults,
} from "./filters.ts";
import { capture, restore } from "../jury/src/progress.ts";

test("flags and selections are independent and scoped to the filtered photos", () => {
  const base = [{ id: "1" }, { id: "2" }, { id: "3" }];
  const flags = new Set(["1", "4"]),
    selected = new Set(["3", "1"]);
  const visible = libraryView(base, "flagged", selected, flags);
  assert.deepEqual(visible.counts, {
    all: 3,
    selected: 2,
    flagged: 1,
    unscored: 0,
  });
  assert.deepEqual([...visibleSelection(visible.items, selected)], ["1"]);
  assert.deepEqual([...toggleId(flags, "1")], ["4"]);
  assert.equal(flags.size, 2);
  assert.equal(libraryView(base, "selected", new Set(), flags).items.length, 0);
});
test("unreviewed excludes photos from either round and selected-only spans multiple pages", () => {
  const base = Array.from({ length: 83 }, (_, id) => ({ id }));
  const selected = new Set([1, 43, 82]);
  assert.deepEqual(
    libraryView(base, "selected", selected, new Set()).items.map((x) => x.id),
    [1, 43, 82],
  );
  const result = libraryView(
    base,
    "unscored",
    selected,
    new Set(),
    new Set([1, 2, 3]),
  );
  assert.equal(result.items.length, 80);
  assert.equal(result.items[0].id, 0);
});
test("rank filters preserve original positions and categories", () => {
  const photos = ["A.jpg", "B.jpg", "C.jpg"].map((title) => ({ title }));
  const picks = [2, 0, 1].map((id, i) => ({
    id,
    review: {
      name: "雨巷",
      reason: "光影",
      advice: "裁切",
      scores: [90 - 5 * i],
    },
  }));
  const flags = new Set([0, 1]);
  for (const text of ["a.JPG", "雨巷", "光影", "裁切"]) {
    const view = resultView(picks, photos, 1, 1, flags, {
      category: "潛力",
      text,
      threshold: "85",
      flagged: true,
    });
    assert.deepEqual(view.counts, { 全部: 3, 精選: 1, 潛力: 1, 未入選: 1 });
    assert.equal(view.rows[0].index, 1);
    assert.equal(view.rows[0].pick.id, 0);
    assert.equal(view.rows[0].category, "潛力");
    assert.equal(view.rows[0].total, 85);
  }
  assert.equal(
    resultView(picks, photos, 1, 1, flags, { ...allResults, threshold: "91" })
      .rows.length,
    0,
  );
  assert.equal(
    resultView(picks, photos, 1, 1, flags, allResults).filtered,
    false,
  );
});
test("checkpoints accept older data and retain flags without selecting them", () => {
  const snapshot = capture({
    ...restore(),
    subset: "flagged",
    flags: new Set([7]),
  });
  assert.equal(restore(snapshot).flags.has(7), true);
  assert.equal(restore(snapshot).selected.size, 0);
  assert.equal(restore(snapshot).subset, "flagged");
  delete snapshot.settings.subset;
  delete snapshot.marks[0].flagged;
  assert.equal(restore(snapshot).subset, "all");
  assert.equal(restore(snapshot).flags.size, 0);
});
