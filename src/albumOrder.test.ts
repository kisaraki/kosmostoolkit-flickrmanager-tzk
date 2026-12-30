import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arrange,
  moveAlbum,
  orderKey,
  readOrder,
  cloudOrder,
  sameCatalog,
} from "./albumOrder";
import { readDrafts } from "./basket";
import type { Album } from "./albumAdmin";

const row = (id: string, title: string, created?: number): Album => ({
  id,
  title,
  count: 0,
  videos: 0,
  created,
  updated: 5,
});
const cloud = [
  row("9", "Trip 10", 100),
  row("8", "Trip 2", 300),
  row("7", "Trip 1"),
  row("6", "Trip 3", 200),
];
const draft = row("@local-1", "Trip 4", 250);
const all = [...cloud, draft];
const ids = (a: Album[]) => a.map((x) => x.id);

test("natural forward and reverse order, Flickr snapshot and creation dates are independent", () => {
  assert.deepEqual(ids(arrange(all, { mode: "name" })), [
    "7",
    "8",
    "6",
    "@local-1",
    "9",
  ]);
  assert.deepEqual(ids(arrange(all, { mode: "reverse" })), [
    "9",
    "@local-1",
    "6",
    "8",
    "7",
  ]);
  assert.deepEqual(ids(arrange(all, { mode: "oldest" })), [
    "9",
    "6",
    "@local-1",
    "8",
    "7",
  ]);
  assert.deepEqual(ids(arrange(all, { mode: "newest" })), [
    "8",
    "@local-1",
    "6",
    "9",
    "7",
  ]);
  assert.deepEqual(ids(arrange(all, { mode: "flickr" })), [
    "9",
    "8",
    "7",
    "6",
    "@local-1",
  ]);
  assert.deepEqual(ids(all), ["9", "8", "7", "6", "@local-1"]);
  assert.deepEqual(
    ids(arrange([row("3", "B", 1), row("4", "A", 1)], { mode: "newest" })),
    ["4", "3"],
  );
});
test("manual placement preserves identities, skips removed ids and appends new albums", () => {
  const up = moveAlbum(all, 4, 0);
  assert.deepEqual(ids(up), ["@local-1", "9", "8", "7", "6"]);
  assert.deepEqual(moveAlbum(up, 0, 4), all);
  assert.deepEqual(moveAlbum(all, 0, -1), all);
  const restored = readOrder(
    JSON.stringify({ mode: "manual", ids: ["@local-1", "8", "8", "42", "7"] }),
  );
  assert.deepEqual(ids(arrange(all, restored)), [
    "@local-1",
    "8",
    "7",
    "9",
    "6",
  ]);
  assert.deepEqual(cloudOrder(arrange(all, restored)), ["8", "7", "9", "6"]);
  assert.notEqual(orderKey("a"), orderKey("b"));
  for (const bad of [
    "{",
    "null",
    '{"mode":"manual","ids":[4]}',
    '{"mode":"bogus"}',
  ])
    assert.deepEqual(readOrder(bad), { mode: "name" });
});
test("draft timestamps persist, old drafts are undated, stale or incomplete snapshots cannot be sent", () => {
  const rows = readDrafts(
    JSON.stringify([draft, { id: "@local-2", title: "Trip 4" }]),
  );
  assert.equal(rows[0].created, 250);
  assert.equal(rows[1].created, undefined);
  assert.ok(
    sameCatalog(
      cloud,
      cloud.map((a) => ({ ...a, count: 8 })),
    ),
  );
  assert.ok(!sameCatalog(cloud, cloud.slice(1)));
  assert.ok(!sameCatalog(cloud, [...cloud].reverse()));
  assert.ok(
    !sameCatalog(cloud, [{ ...cloud[0], title: "other" }, ...cloud.slice(1)]),
  );
  assert.equal(
    cloudOrder(
      Array.from({ length: 742 }, (_, i) => row(String(i + 1), "same")),
    ).length,
    742,
  );
});
