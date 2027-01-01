import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import { BatchActions, type BatchCommands } from "./batchActions";
import type { Basket } from "./basket";

const basket: Basket = new Map(
  ["11", "22"].map((source, i) => [
    String(i),
    {
      source,
      photo: {
        id: String(i),
        thumb: "",
        title: "",
        date: "",
        uploaded: "",
        video: i === 1,
      },
    },
  ]),
);
function buttons(
  changes: Partial<BatchCommands & { marked: Set<string> }> = {},
) {
  const skip = () => assert.fail("rendering cannot issue commands");
  const html = renderToStaticMarkup(
    createElement(BatchActions, {
      basket,
      photoCount: 1,
      busy: false,
      begin: skip,
      download: skip,
      run: skip,
      remove: skip,
      cancelRange: skip,
      albumBlock: "",
      marked: new Set<string>(),
      ...changes,
    }),
  );
  const actions = [...html.matchAll(/<button([^>]*)>([^<]+)<\/button>/g)];
  const result = new Map(
    actions.map(([, attrs, label]) => [label, !attrs.includes("disabled")]),
  );
  assert.equal(
    result.size,
    actions.length,
    "a command should only appear once",
  );
  return result;
}
test("mixed filmstrip exposes one set of album actions and only compatible media commands", () => {
  const result = buttons();
  assert.deepEqual(
    [...result].filter(([, enabled]) => enabled).map(([label]) => label),
    [
      "加入相簿",
      "新增相簿",
      "轉移相簿",
      "解除相簿",
      "刪除媒體",
      "下載",
      "清空",
    ],
  );
  assert.equal(result.get("更名"), false);
  assert.equal(result.get("EXIF"), false);
  const photos = buttons({ basket: new Map([["0", basket.get("0")!]]) });
  for (const name of ["更名", "EXIF", "刪除照片"])
    assert.equal(photos.get(name), true);
});
test("the album group honors permission, empty and busy states", () => {
  const readonly = buttons({ albumBlock: "唯讀" });
  for (const label of ["加入相簿", "新增相簿", "轉移相簿", "解除相簿"])
    assert.equal(readonly.get(label), false);
  assert.equal(readonly.get("清空"), true);
  assert.equal(readonly.get("下載"), true);
  for (const entries of [
    buttons({ basket: new Map(), photoCount: 0 }),
    buttons({ busy: true }),
  ])
    assert.ok([...entries.values()].every((enabled) => !enabled));
});
test("ranges and trash replace incompatible whole-basket actions", () => {
  const marked = new Set(["0", "1"]),
    restore = () => {};
  assert.deepEqual(
    [...buttons({ restore }).keys()],
    ["復原", "永久刪除", "下載", "取消選片"],
  );
  assert.deepEqual(
    [...buttons({ marked }).keys()],
    ["移出 2 筆", "刪除選取項目…", "下載", "取消連選"],
  );
  assert.deepEqual(
    [...buttons({ marked, restore }).keys()],
    ["移出 2 筆", "永久刪除選取項目…", "復原", "下載", "取消連選"],
  );
});

test("provisional login allows selection cleanup without any remote changes", () => {
  const safe = { browseOnly: true };
  const result = buttons(safe);
  assert.deepEqual(
    [...result].filter(([, enabled]) => enabled).map(([label]) => label),
    ["清空"],
  );
  const range = buttons({ ...safe, marked: new Set(["0", "1"]) });
  assert.equal(range.get("刪除選取項目…"), false);
  assert.equal(range.get("移出 2 筆"), true);
});
