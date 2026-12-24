import { test } from "node:test";
import assert from "node:assert/strict";
import {
  automaticSources,
  groupPicks,
  matchingSources,
  memberships,
  withoutPicks,
} from "./removal";
import { selection } from "./basket";
const photos = Array.from({ length: 255 }, (_, i) => ({
  id: String(i + 1),
  date: i < 53 ? "2026-08-16" : "2026-08-17",
  title: "",
  uploaded: "",
  thumb: "",
}));
const basket = selection(
  new Map(),
  new Set(photos.map((p) => p.id)),
  photos,
  "11",
);
const rows = new Map(
  photos.map((p, i) => [p.id, i < 53 ? ["11", "22", "22"] : ["33"]]),
);
test("255 picks, 53 members, 202 retained without changing photos", () => {
  const union = memberships(rows);
  assert.deepEqual(
    [...union].map(([a, ids]) => [a, ids.length]),
    [
      ["11", 53],
      ["22", 53],
      ["33", 202],
    ],
  );
  const groups = matchingSources(rows, "11", basket);
  assert.equal(groups.length, 1);
  assert.equal(groups[0][1].length, 53);
  const keep = withoutPicks(basket, new Set(groups[0][1]));
  assert.deepEqual([...keep.keys()], union.get("33"));
  assert.equal(basket.size, 255);
});
test("only current album day picks survive regardless of pagination", () => {
  const keep = groupPicks(basket, photos.slice(1), "2026-08-16");
  assert.equal(keep.size, 52);
  assert.ok(keep.has("53") && !keep.has("1") && !keep.has("54"));
});
test("unknown and unfiled picks never become eligible via cached source", () => {
  const partial = new Map([
    ["1", ["11", "22"]],
    ["2", []],
    ["3", ["22"]],
  ]);
  assert.deepEqual(matchingSources(partial, "@origins", basket), [
    ["11", ["1"]],
  ]);
  assert.deepEqual(matchingSources(partial, "22", basket), [
    ["22", ["1", "3"]],
  ]);
  assert.deepEqual(matchingSources(partial, "33", basket), []);
});

test("live Auto Upload checks pin exact IDs and cannot fall through to another album", () => {
  const albums = [
    { id: "11", title: " 自動上傳" },
    { id: "22", title: "旅行" },
    { id: "33", title: "自動上傳" },
  ];
  for (const ids of [[], ["11", "22"], ["11"], ["11", "11"], ["11", "44"]])
    assert.throws(() => automaticSources(albums, ids));
  const auto = automaticSources(albums, ["33", "11"]);
  const live = new Map(
    [...rows].map(([id, sets]) => [id, sets.filter((a) => auto.has(a))]),
  );
  assert.deepEqual([...memberships(live).keys()], ["11", "33"]);
  assert.equal(matchingSources(live, "11", basket)[0][1].length, 53);
  assert.deepEqual(matchingSources(live, "22", basket), []);
});
