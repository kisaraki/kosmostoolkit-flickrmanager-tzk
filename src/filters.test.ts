import assert from "node:assert/strict";
import test from "node:test";
import { libraryView, visibleSelection, toggleId } from "./filters.ts";

test("flags and selections are independent and scoped to the filtered photos", () => {
  const base = [{ id: "1" }, { id: "2" }, { id: "3" }];
  const flags = new Set(["1", "4"]),
    selected = new Set(["3", "1"]);
  const visible = libraryView(base, "flagged", selected, flags);
  assert.deepEqual(visible.counts, {
    all: 3,
    selected: 2,
    flagged: 1,
  });
  assert.deepEqual([...visibleSelection(visible.items, selected)], ["1"]);
  assert.deepEqual([...toggleId(flags, "1")], ["4"]);
  assert.equal(flags.size, 2);
  assert.equal(libraryView(base, "selected", new Set(), flags).items.length, 0);
});
