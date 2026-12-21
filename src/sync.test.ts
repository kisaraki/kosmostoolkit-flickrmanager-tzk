import test from "node:test";
import assert from "node:assert/strict";
import { photoId, comparison } from "./sync";
test("read numeric photo IDs without following arbitrary URLs", () => {
  for (const value of [
    " 123 ",
    "https://flic.kr/p/38?share=1",
    "https://www.flickr.com/photos/me/123/in/album-99/",
    "https://flickr.com/photo.gne?id=123",
  ])
    assert.equal(photoId(value), "123");
  for (const value of [
    "1e9",
    "https://flic.kr/p/0",
    "https://flic.kr/s/38",
    "https://www.flickr.com/photos/me/albums/123",
    "https://flickr.com.example.org/photos/me/123",
    "https://flickr.com/photos/me/12a/",
    "1".repeat(32),
  ])
    assert.equal(photoId(value), "");
});
test("missing photo, unloaded photo and changed fields are distinct", () => {
  const photo = { title: "貓", date: "2026-12-19" };
  assert.match(comparison(undefined, null), /無法證明/);
  assert.match(comparison(photo, null), /仍列出/);
  assert.match(comparison(undefined, photo), /未載入/);
  assert.match(comparison(photo, photo), /一致/);
  assert.match(
    comparison(photo, { title: "新", date: "" }),
    /標題、拍攝時間不同/,
  );
});
