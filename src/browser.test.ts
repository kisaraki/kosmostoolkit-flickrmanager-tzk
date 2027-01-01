import {
  DEFAULT_PAGE_SIZE,
  FLICKR_GRID_PAGE_SIZE,
  pageCount,
  take,
} from "./common";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseIds,
  invert,
  arrange,
  pageOf,
  initialOptions,
  comparePair,
  comparisonStep,
  selectionAction,
  keepOne,
} from "./browser.ts";
const items = Array.from({ length: 83 }, (_, id) => ({
  id,
  title: "DSC_" + id + ".jpg",
  date: "2026-01-" + String((id % 28) + 1).padStart(2, "0"),
}));
test("single, toggle, shift, additive range across pages", () => {
  const one = chooseIds(items, new Set([33]), 1, 10);
  assert.deepEqual([...one], [1]);
  assert.deepEqual([...chooseIds(items, one, 2, 1, true)], [1, 2]);
  assert.deepEqual([...chooseIds(items, one, 1, 1, true)], []);
  assert.deepEqual(
    [...chooseIds(items, one, 41, 38, false, true)],
    [38, 39, 40, 41],
  );
  assert.deepEqual(
    [...chooseIds(items, one, 38, 41, true, true)],
    [1, 38, 39, 40, 41],
  );
  assert.equal(pageOf(39), 1);
  assert.equal(pageOf(40), 2);
  assert.equal(pageOf(82), 3);
});
test("string IDs, inversion within filter and immutable original", () => {
  const rows = [{ id: "959" }, { id: "7" }];
  const s = new Set(["959"]);
  assert.deepEqual([...invert(rows, s)], ["7"]);
  assert.deepEqual([...chooseIds(rows, s, 1, 0, false, true)], ["959", "7"]);
  assert.deepEqual([...s], ["959"]);
});
test("natural filename sort, rating and query intersect", () => {
  const stars = { 2: 5, 11: 4, 20: 3 };
  const list = arrange(items.slice().reverse(), {
    ...initialOptions,
    stars,
    min: 4,
    order: "name",
    text: "DSC_",
  });
  assert.deepEqual(
    list.map((x) => x.id),
    [2, 11],
  );
  assert.deepEqual(
    arrange(items, { ...initialOptions, stars, min: 4, text: "11." }).map(
      (x) => x.id,
    ),
    [11],
  );
  assert.equal(
    arrange(items, { ...initialOptions, stars, order: "stars" })[0].id,
    2,
  );
  assert.equal(items[0].id, 0);
});

test("compare uses the focus or two selected photos, including other pages", () => {
  assert.equal(comparePair(items.slice(0, 1), new Set<number>(), 0), undefined);
  assert.deepEqual(comparePair(items, new Set<number>(), 0), [0, 1]);
  assert.deepEqual(comparePair(items, new Set<number>(), 82), [82, 81]);
  assert.deepEqual(comparePair(items, new Set([65, 3]), 15), [3, 65]);
  assert.deepEqual(comparePair(items, new Set([5, 17, 69]), 69), [5, 69]);
  assert.deepEqual(comparePair(items, new Set([9]), 22), [9, 22]);
  assert.deepEqual(
    comparePair([{ id: "42" }, { id: "71" }], new Set(["71"]), 1),
    [1, 0],
  );
});
test("left and right skip A and respect bounds", () => {
  assert.equal(comparisonStep(0, 1, 4, 1), 2);
  assert.equal(comparisonStep(2, 1, 4, -1), 0);
  assert.equal(comparisonStep(1, 0, 2, -1), 1);
  assert.equal(comparisonStep(0, 1, 2, 1), 0);
  assert.equal(comparisonStep(38, 39, 85, 1), 40);
  assert.equal(comparisonStep(3, 2, 10, 40), 9);
});
test("choosing a winner only changes the two compared memberships", () => {
  const original = new Set(["a", "c", "d"]);
  assert.deepEqual([...keepOne(original, "b", "a")], ["c", "d", "b"]);
  assert.deepEqual([...original], ["a", "c", "d"]);
});
test("Command and Control selection shortcuts work on either platform", () => {
  for (const mac of [true, false]) {
    const mod = {
      key: "a",
      code: "KeyA",
      metaKey: mac,
      ctrlKey: !mac,
      altKey: false,
      shiftKey: false,
      isComposing: false,
    };
    assert.equal(selectionAction(mod), "all");
    assert.equal(
      selectionAction({ ...mod, key: "A", shiftKey: true }),
      "clear",
    );
    assert.equal(selectionAction({ ...mod, key: "i", code: "KeyI" }), "invert");
    assert.equal(
      selectionAction({ ...mod, key: "Process", code: "KeyI" }),
      "invert",
    );
    assert.equal(selectionAction({ ...mod, isComposing: true }), undefined);
    assert.equal(selectionAction({ ...mod, altKey: true }), undefined);
    assert.equal(
      selectionAction({ ...mod, ctrlKey: false, metaKey: false }),
      undefined,
    );
  }
});

test("Flickr grid pages, list pages and cross-page ranges agree at the 500-item boundary", () => {
  const grid = FLICKR_GRID_PAGE_SIZE;
  const rows = Array.from({ length: 1001 }, (_, n) => ({
    id: n + 1,
    video: n === 499,
  }));
  assert.equal(grid, 500);
  assert.equal(DEFAULT_PAGE_SIZE, 40);
  assert.deepEqual(
    [0, 499, 500, 501, 1000, 1001].map((n) => pageCount(n, grid)),
    [1, 1, 1, 2, 2, 3],
  );
  assert.equal(take(rows, 1, grid).length, 500);
  assert.equal(take(rows, 2, grid)[0].id, 501);
  assert.equal(take(rows, 3, grid).length, 1);
  for (const index of [0, 39, 40, 499, 500, 501, 999, 1000]) {
    for (const size of [grid, DEFAULT_PAGE_SIZE]) {
      const page = pageOf(index, size);
      assert.equal(take(rows, page, size)[index % size].id, index + 1);
    }
  }
  assert.deepEqual(
    [...chooseIds(rows, new Set<number>([8]), 500, 499, true, true)],
    [8, 500, 501],
  );
});
test("Flickr ranges follow the endpoint and keep other pages and albums intact", () => {
  const rows = Array.from({ length: 505 }, (_, id) => ({ id }));
  const original = new Set([900, 1, 499, 501]);
  const added = chooseIds(rows, original, 502, 499, true, "toggle");
  assert.deepEqual(
    [...added].sort((a, b) => a - b),
    [1, 499, 500, 501, 502, 900],
  );
  assert.deepEqual(
    chooseIds(rows, added, 499, 502, true, "toggle"),
    new Set([900, 1]),
  );
  assert.deepEqual(
    chooseIds(rows, original, 501, 499, true, "toggle"),
    new Set([900, 1]),
  );
  assert.deepEqual(
    chooseIds(rows, original, 499, 499, true, "toggle"),
    new Set([900, 1, 501]),
  );
  assert.deepEqual(original, new Set([900, 1, 499, 501]));
});
