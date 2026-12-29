import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UNKNOWN,
  ALL,
  affectedDays,
  cameraDay,
  groupDays,
  mergeDays,
  needsGroups,
  groupView,
  project,
  readDays,
  selectDay,
  virtualCounts,
  type Photo,
} from "./reload";
const a = "2026-12-21",
  b = "2026-12-20",
  c = "2026-12-19";
const make = (id: string, date: string): Photo => ({
  id,
  date: date + " 22:17:00",
  title: "old",
  thumb: "small",
  uploaded: a,
});
const items = [make("1", a), make("2", a), make("3", b), make("4", c)];
test("500 photos stay flat, 501 group by local capture date before display pagination", () => {
  assert.equal(needsGroups(500, 500), false);
  assert.equal(needsGroups(501, 1), true);
  assert.equal(needsGroups(0, 501), true);
  assert.deepEqual(groupDays([...items, make("5", "")]), [
    [a, 2],
    [b, 1],
    [c, 1],
    [UNKNOWN, 1],
  ]);
  assert.equal(cameraDay("2024-02-29 23:59:59"), "2024-02-29");
  for (const value of ["2026-02-29", "0000-00-00", ""])
    assert.equal(cameraDay(value), UNKNOWN);
});
test("stay on active day or choose nearest older day after removing the last member", () => {
  assert.equal(selectDay(groupDays(items), b), b);
  assert.equal(
    selectDay(
      [
        [a, 2],
        [c, 1],
      ],
      b,
    ),
    c,
  );
  assert.equal(selectDay(groupDays(items), ALL), ALL);
  assert.equal(selectDay([], b), "");
});
test("old and new days only when changing capture time, no rollback to a stale result", () => {
  const change = { kind: "exif", id: "1", info: make("1", b) } as const;
  assert.deepEqual([...affectedDays(items, change)], [a, b]);
  const fresh = new Map(items.map((p) => [p.id, p]));
  const next = mergeDays(
    project(items, change),
    new Set([a, b]),
    fresh,
    change,
  ).items;
  assert.equal(cameraDay(next[0].date), b);
  assert.equal(next[3], items[3]);
});
test("virtual categories, removal, creation, move and unrelated albums", () => {
  const selected = {
    kind: "album",
    ids: new Set(["1", "3"]),
    leave: false,
    automatic: true,
  } as const;
  const virtual = items.map((p) => ({ ...p, album: "完全無相簿" }));
  const next = project(virtual, selected);
  assert.deepEqual(virtualCounts(next), { automatic: 2, plain: 2 });
  assert.deepEqual([...affectedDays(items, selected)], [a, b]);
  assert.deepEqual(virtualCounts(project(next, { ...selected, leave: true })), {
    automatic: 0,
    plain: 2,
  });
  assert.equal(project(items, { ...selected, automatic: false }), items);
});
test("reload all pages of just one day without leaking other albums, losing missing IDs or reviving deletions", async () => {
  const calls: string[] = [];
  const fresh = await readDays(new Set([a]), async (day, page) => {
    calls.push(day + "/" + page);
    return [
      [page === 1 ? { ...items[0], title: "new" } : make("foreign", day)],
      501,
      2,
      page === 1 ? 500 : 1,
    ];
  });
  assert.deepEqual(calls, [a + "/1", a + "/2"]);
  const next = mergeDays(items, new Set([a]), fresh);
  assert.equal(next.missing, 1);
  assert.equal(next.items[0].title, "new");
  assert.equal(next.items[2], items[2]);
  assert.equal(next.items.length, 4);
  assert.equal(
    mergeDays(items, new Set([a]), fresh, { kind: "delete", id: "1" }).items
      .length,
    3,
  );
  assert.equal(
    mergeDays(items, new Set([a]), fresh, {
      kind: "rename",
      id: "1",
      title: "verified",
    }).items[0].title,
    "verified",
  );
});
test("reject stale pagination, duplicate IDs and incomplete responses", async () => {
  await assert.rejects(
    readDays(new Set([a]), async (_, page) => [[items[0]], page, 2, 1]),
  );
  await assert.rejects(
    readDays(new Set([a]), async () => [[items[0]], 2, 2, 1]),
  );
  await assert.rejects(readDays(new Set([a]), async () => [[], 2, 1, 1]));
});
test("a second action cannot roll back an earlier rename while search is stale", async () => {
  const { reconcile } = await import("./reload");
  const waiting = new Map([["1", { title: "verified" }]]);
  let calls = 0;
  const lookup = async () => {
    calls++;
    return { title: "verified" };
  };
  const first = await reconcile(items, waiting, lookup, "1");
  assert.equal(first[0].title, "verified");
  assert.equal(calls, 0);
  const second = await reconcile(items, waiting, lookup);
  assert.equal(second[0].title, "verified");
  assert.equal(calls, 1);
  await reconcile(second, waiting, lookup);
  assert.equal(waiting.size, 0);
  assert.equal(calls, 1);
});

test("small and exactly 500 item albums opt into grouping, larger albums still group automatically", () => {
  for (const count of [1, 499, 500]) {
    const auto = needsGroups(count, count);
    assert.equal(groupView(auto, undefined), false);
    assert.equal(groupView(auto, ""), true);
    assert.equal(groupView(auto, a), true);
    assert.equal(groupView(auto, ALL), false);
  }
  assert.equal(groupView(needsGroups(501, 4), undefined), true);
  assert.equal(groupView(true, ALL), true);
  assert.equal(selectDay(groupDays(items), ""), a);
  assert.equal(selectDay(groupDays(items), ALL), ALL);
});
