import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCatalog,
  albumList,
  albumLabels,
  filterAlbums,
  isDraft,
  catalogChange,
  confirmationFor,
  validName,
  type AlbumAction,
  type AlbumOutcome,
} from "./albumAdmin";
import { affectedDays, project } from "./reload";
const a = { id: "11", title: "旅行", count: 2, videos: 1 };
const duplicate = { ...a, id: "22" };
const list = [a, duplicate];
const initial: AlbumOutcome = {
  error: null,
  deleted: [],
  removed: false,
  renamed: null,
};
const purge: AlbumAction = {
  kind: "purge",
  token: "token",
  confirmation: "刪除 2 張照片",
};
const photos = ["1", "2"].map((id, i) => ({
  id,
  title: "",
  thumb: "",
  uploaded: "",
  date: "2026-01-0" + (i + 1),
}));
test("rename addresses the album ID and retains same-named albums", () => {
  const action = { kind: "rename", title: "新名稱" } as const;
  const change = catalogChange(a, action, {
    ...initial,
    renamed: action.title,
  });
  assert.deepEqual(applyCatalog(list, change), [
    { ...a, title: action.title },
    duplicate,
  ]);
  assert.deepEqual(project(photos, change), photos);
  assert.equal(change.rescan, false);
  assert.equal(
    catalogChange(
      a,
      { ...action, title: "自動上傳" },
      { ...initial, renamed: "自動上傳" },
    ).rescan,
    true,
  );
});
test("name validation matches Flickr manager rules", () => {
  for (const name of ["", "  ", " 旅行 ", "旅\n行", "字".repeat(256)])
    assert.equal(validName(name, a.title), false);
  assert.ok(validName(" 📸 ".trim().repeat(255), a.title));
});
test("removing only the set preserves library rows and updates unfiled membership", () => {
  const change = catalogChange(
    a,
    { kind: "remove" },
    { ...initial, removed: true },
  );
  assert.deepEqual(applyCatalog(list, change), [duplicate]);
  assert.deepEqual(project(photos, change), photos);
  assert.ok(change.rescan && !change.warning);
});
test("partial delete prunes only verified IDs and affected days", () => {
  const change = catalogChange(a, purge, {
    ...initial,
    error: "已停止",
    deleted: ["1"],
  });
  assert.deepEqual(project(photos, change), [photos[1]]);
  assert.deepEqual([...affectedDays(photos, change)], ["2026-01-01"]);
  assert.deepEqual(applyCatalog(list, change), list);
  assert.ok(change.warning);
  assert.match(change.message, /1 筆。已停止/);
});
test("a quota-limited batch requires its own count and retains the album", () => {
  assert.equal(
    confirmationFor({
      token: "token",
      total: 1000,
      videos: 9,
      includeVideos: false,
      photos: [{ id: "1", title: "A", video: false, others: ["22"] }],
    }),
    "刪除 1 張照片",
  );
  const change = catalogChange(a, purge, { ...initial, deleted: ["1"] });
  assert.ok(change.warning && !change.removed);
  assert.match(change.message, /本批完成/);
});

test("local and cloud albums share one natural order without reordering the index", () => {
  const cloud = [
    { ...a, title: "Trip 10" },
    { ...duplicate, title: "trip 1" },
  ];
  const local = [{ ...a, title: "Trip 2", id: "@local-4", count: 0 }];
  const sorted = albumList(cloud, local);
  assert.deepEqual(
    sorted.map((a) => a.title),
    ["trip 1", "Trip 2", "Trip 10"],
  );
  assert.equal(cloud[0].id, "11");
  assert.deepEqual(
    sorted.filter((a) => !isDraft(a)),
    [cloud[1], cloud[0]],
  );
  assert.deepEqual(
    filterAlbums(sorted, " TRIP ", [
      ["11", ["1"]],
      ["22", ["2"]],
    ]),
    local,
  );
  assert.deepEqual(filterAlbums(sorted, "2"), local);
});

test("same-name draft remains selectable when its namesake is a move source", () => {
  const local = { ...a, id: "@local-1", count: 0 };
  const sorted = albumList(list, [local]);
  const targets = filterAlbums(sorted, "旅行", [[a.id, ["1"]]]);
  assert.ok(targets.includes(local));
  assert.ok(targets.includes(duplicate));
  assert.ok(!targets.includes(a));
  const renamed = { ...local, title: "旅行 20" };
  const next = albumList([{ ...a, title: "旅行 100" }, duplicate], [renamed]);
  assert.deepEqual(
    next.map((a) => a.id),
    ["22", local.id, "11"],
  );
  assert.deepEqual(
    albumLabels(["11", "22"], new Map(next.map((a) => [a.id, a.title]))).map(
      (a) => a.id,
    ),
    ["22", "11"],
  );
});

test("purge confirmation counts only the exact media in this batch", () => {
  const photo = { id: "1", title: "one", video: false, others: [] };
  const video = { id: "2", title: "two", video: true, others: ["12"] };
  const preview = {
    token: "q",
    total: 14,
    videos: 4,
    includeVideos: true,
    photos: [photo, video],
  };
  assert.equal(confirmationFor(preview), "刪除 1 張照片及 1 部影片");
  assert.equal(
    confirmationFor({ ...preview, photos: [video] }),
    "刪除 1 部影片",
  );
  assert.equal(
    confirmationFor({ ...preview, photos: [photo] }),
    "刪除 1 張照片",
  );
});
test("album search normalizes both sides without changing titles or bypassing exclusions", () => {
  const left = { ...a, title: "ＡbＣ　２０２６－夏 ｶﾞｰﾃﾞﾝ" };
  const right = { ...duplicate, title: "abc 2026-夏 ガーデン" };
  for (const q of [
    "aBc 2026-夏",
    "　ＡＢＣ　２０２６－夏　",
    "ｶﾞｰﾃﾞﾝ",
    "ガーデン",
  ]) {
    assert.deepEqual(filterAlbums([left, right], q), [left, right]);
  }
  assert.deepEqual(filterAlbums([left, right], "ＡＢＣ", [[right.id, []]]), [
    left,
  ]);
  assert.equal(left.title, "ＡbＣ　２０２６－夏 ｶﾞｰﾃﾞﾝ");
});
