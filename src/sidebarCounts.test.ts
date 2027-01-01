import assert from "node:assert/strict";
import test from "node:test";
import { SidebarCounts } from "./sidebarCounts.ts";
import type { AlbumIntent } from "./albumChecks";
const a = { id: "11", title: "自動上傳", count: 2, videos: 1 };
const b = { id: "22", title: "旅行", count: 1, videos: 0 };
const photos = ["1", "2", "3"].map((id) => ({
  id,
  title: id,
  video: id === "3",
  thumb: "",
  date: "",
  uploaded: "",
}));
function plan(): AlbumIntent {
  return {
    mode: "move",
    from: "11",
    to: "22",
    title: "",
    photos,
    counted: { added: new Set(), removed: new Set() },
    ids: new Set(["1", "2", "3"]),
    remaining: [],
    existingIds: new Set(["1"]),
  };
}
function setup() {
  const s = new SidebarCounts();
  s.catalog([a, b]);
  s.inventory(3);
  s.unfiled(photos.slice(1));
  return s;
}
test("transfer shows the verified photo/video delta immediately, including mixed overlap and a stale list", () => {
  const s = setup(),
    p = plan();
  s.apply(p, p.ids, () => undefined);
  const v = s.view([]);
  assert.equal(v.total, 3);
  assert.equal(v.pending, 0);
  assert.deepEqual(
    v.albums.map((a) => [a.count, a.videos]),
    [
      [0, 0],
      [2, 1],
    ],
  );
  s.catalog([a, b]);
  assert.deepEqual(s.view([]), v);
  s.catalog(v.albums);
  s.catalog([a, { ...b, count: 12 }]);
  assert.equal(s.view([]).albums[1].count, 12);
  assert.equal(a.count, 2);
});
test("partial receipts, multiple sources, delayed verification and retries only count once", () => {
  const s = setup(),
    p = plan();
  p.fromById = new Map([
    ["1", "22"],
    ["2", "11"],
    ["3", "11"],
  ]);
  p.to = "44";
  p.title = "新相簿";
  p.existingIds = undefined;
  s.apply({ ...p, mode: "add" }, p.ids, () => undefined);
  s.apply(p, new Set(["1"]), () => undefined);
  assert.deepEqual(
    s.view([]).albums.map((a) => a.count),
    [2, 0, 2],
  );
  s.catalog([a, b]);
  s.apply(p, new Set(["1", "3"]), () => undefined);
  assert.deepEqual(
    s.view([]).albums.map((a) => [a.count, a.videos]),
    [
      [2, 0],
      [0, 0],
      [2, 1],
    ],
  );
  s.catalog([a, b], Date.now() + 121000);
  assert.equal(s.view([]).albums.length, 2);
});
test("local trash hides shared media, restoration reveals it, purge never double-decrements", () => {
  const s = setup();
  const bin = photos.map((p) => ({
    ...p,
    originals: p.id === "1" ? [a, b] : [a],
  }));
  const before = s.view([]);
  assert.deepEqual(
    s.view(bin).albums.map((a) => [a.count, a.videos]),
    [
      [0, 0],
      [0, 0],
    ],
  );
  assert.equal(s.view(bin).total, 0);
  assert.equal(s.view(bin).pending, 0);
  assert.deepEqual(s.view([]), before);
  s.deleted(new Set(["3"]), () => ({ video: true, albums: ["11"] }));
  assert.equal(s.view(bin.slice(0, 2)).total, 0);
  assert.equal(s.view(bin.slice(0, 2)).pending, 0);
  assert.equal(s.view([]).albums[0].videos, 0);
});
test("unfiled includes only zero memberships, even on restoration and removal from Auto Upload", () => {
  const s = new SidebarCounts();
  s.catalog([{ ...a, count: 1 }, b]);
  s.inventory(3);
  s.fromCache(photos, () => undefined);
  assert.equal(s.view([]).pending, undefined);
  s.fromCache(photos, (id) =>
    id === "1" ? ["11", "22"] : id === "3" ? ["11"] : [],
  );
  assert.equal(s.view([]).pending, 1);
  const p = { ...plan(), mode: "remove", to: "", from: "22" };
  s.apply(p, new Set(["1"]), () => ["11"]);
  assert.equal(s.view([]).pending, 1);
  s.apply({ ...p, from: "11" }, new Set(["3"]), () => []);
  assert.equal(s.view([]).pending, 2);
  s.apply({ ...plan(), mode: "add", to: "11" }, new Set(["2"]), () => []);
  assert.equal(s.view([]).pending, 1);
  s.restored([
    ["3", ["11"]],
    ["1", []],
  ]);
  assert.equal(s.view([]).pending, 1);
  s.reset();
  assert.equal(s.view([]).pending, undefined);
});
test("the last removal lets an empty remote source disappear, newer additions survive lagging refreshes", () => {
  const s = setup(),
    p = plan();
  s.apply(p, p.ids, () => undefined);
  s.catalog([b]);
  assert.deepEqual(
    s.view([]).albums.map((a) => a.id),
    ["22"],
  );
  const add = { ...plan(), mode: "add", existingIds: new Set(["2", "3"]) };
  s.apply(add, add.ids, () => undefined);
  s.catalog([{ ...b, count: 2, videos: 1 }]);
  assert.deepEqual(
    s.view([]).albums.map((a) => [a.count, a.videos]),
    [[3, 1]],
  );
});
test("deleted shared items, restored memberships and changed album names are counted by ID", () => {
  const s = setup();
  s.restored([
    ["2", ["11", "22"]],
    ["1", ["11"]],
  ]);
  assert.equal(s.view([]).pending, 1);
  s.deleted(new Set(["2"]), () => ({ albums: ["22", "11", "11"] }));
  s.admin("22", true, null);
  assert.equal(s.view([]).albums[0].count, 1);
  assert.equal(s.view([]).pending, 1);
  s.admin("11", false, "改名");
  assert.equal(s.view([]).pending, 1);
  assert.equal(s.view([]).albums[0].title, "改名");
});

test("a new album on the other machine invalidates a cached pending set, even if every item had a fresh empty membership", () => {
  const s = setup();
  s.catalog([a, b, { ...b, id: "44", count: 1, updated: 7 }]);
  assert.equal(s.view([]).pending, undefined);
  s.fromCache(photos, (id) => (id === "1" ? ["11", "22"] : ["11"]));
  assert.equal(s.view([]).pending, undefined);
  s.unfiled(photos.slice(2));
  assert.equal(s.view([]).pending, 1);
});
