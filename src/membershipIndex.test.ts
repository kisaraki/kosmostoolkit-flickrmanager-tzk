import test from "node:test";
import assert from "node:assert/strict";
import { MembershipIndex } from "./membershipIndex";
import { deadline } from "./retention";
import type { AlbumIntent } from "./albumChecks";
function setup() {
  const index = new MembershipIndex();
  index.received("1", ["A", "C", "A"], 500);
  index.received("2", ["B", "C"], 600);
  index.received("3", [], 700);
  return index;
}
const plan: AlbumIntent = {
  mode: "move",
  from: "A",
  fromById: new Map([["2", "B"]]),
  to: "D",
  ids: new Set(["1", "2"]),
  remaining: [],
  title: "",
};
test("verified moves change only the confirmed item's edges and do not renew the TTL", () => {
  const m = setup(),
    other = m.photos.get("2");
  assert.deepEqual(m.apply(plan, new Set(["1"])), new Set(["A", "D"]));
  assert.deepEqual(m.photos.get("1"), { ids: ["C", "D"], expires: 500 });
  assert.equal(m.photos.get("2"), other);
  assert.equal(m.albums.has("A"), false);
  m.apply(plan, plan.ids);
  assert.deepEqual(m.albums.get("D"), plan.ids);
  assert.equal(m.albums.has("B"), false);
  assert.deepEqual(m.photos.get("2")?.ids, ["C", "D"]);
});
test("add, create, detach, delete and duplicate deliveries preserve unrelated albums", () => {
  const m = setup();
  for (const mode of ["create", "add", "add"])
    m.apply({ ...plan, mode }, plan.ids);
  assert.deepEqual(m.photos.get("1")?.ids, ["A", "C", "D"]);
  m.apply({ ...plan, mode: "remove" }, plan.ids);
  assert.deepEqual(m.photos.get("2")?.ids, ["C", "D"]);
  m.replace("2");
  assert.deepEqual(m.albums.get("C"), new Set(["1"]));
  m.reconcile("C", new Set());
  assert.deepEqual(m.photos.get("1")?.ids, ["D"]);
});
test("one complete album never invents complete memberships for an unknown item", () => {
  const m = setup();
  const unchanged = m.photos.get("1");
  assert.deepEqual(
    m.reconcile("C", new Set(["1", "3", "4"])),
    new Set(["2", "3"]),
  );
  assert.equal(m.photos.get("1"), unchanged);
  assert.deepEqual(m.photos.get("3")?.ids, ["C"]);
  assert.equal(m.photos.has("4"), false);
});
test("one edit keeps 99 unrelated cache hits and does not supersede their reads", () => {
  const m = new MembershipIndex();
  for (let i = 1; i <= 100; i++) m.received(String(i), ["A"]);
  const rows = new Map(m.photos);
  m.pending.set("1", Promise.resolve(["A"]));
  m.pending.set("2", Promise.resolve(["A"]));
  m.apply(plan, new Set(["1"]));
  assert.equal(
    [...rows].filter(([id, row]) => row === m.photos.get(id)).length,
    99,
  );
  assert.deepEqual([...m.pending.keys()], ["2"]);
  assert.equal(m.albums.get("A")?.size, 99);
});
test("deleted IDs stay out of a delayed weekly publication", () => {
  const m = setup();
  m.deleted.add("1");
  m.replace("1");
  m.received("1", ["X"]);
  assert.equal(m.photos.has("1"), false);
  assert.equal(m.albums.has("X"), false);
  assert.equal(deadline("sets", 0).expires, 7 * 86400000);
});
test("full listings settle only their own external change hints and retain unverified writes", () => {
  const m = setup();
  const changed = new Set<string>();
  m.suspect("C", changed);
  m.suspect("A", changed);
  assert.deepEqual(changed, new Set(["1", "2"]));
  m.replace("2", { ...m.photos.get("2")!, uncertain: true });
  m.reconcile("C", new Set(["1", "2"]));
  assert.deepEqual(m.photos.get("1")?.staleAlbums, ["A"]);
  assert.ok(m.photos.get("2")?.uncertain);
  m.reconcile("A", new Set());
  assert.deepEqual(m.photos.get("1")?.ids, ["C"]);
  assert.equal(m.photos.get("1")?.staleAlbums?.length, 0);
});

test("pending refresh invalidates stale empty and auto-only cache hits, without guessing new memberships", () => {
  const m = setup();
  m.received("2", ["B"]);
  m.received("4", ["B"]);
  m.received("5", []);
  m.received("6", ["B"]);
  m.received("7", ["A"]);
  m.pending.set("3", Promise.resolve([]));
  const rows = [
    { id: "1", album: "完全無相簿" },
    { id: "4", album: "僅自動上傳" },
    { id: "5", album: "完全無相簿" },
    { id: "6", album: "完全無相簿" },
  ];
  assert.deepEqual(
    m.reconcileUnfiled(rows, new Set(["B"])),
    new Set(["1", "2", "3", "6"]),
  );
  assert.equal(m.pending.has("3"), false);
  assert.deepEqual(m.photos.get("1")?.ids, ["A", "C"]);
  assert.equal(m.photos.get("3")?.uncertain, true);
  assert.equal(m.photos.get("7")?.uncertain, undefined);
  assert.equal(m.reconcileUnfiled(rows, new Set(["B"])).size, 0);
});
