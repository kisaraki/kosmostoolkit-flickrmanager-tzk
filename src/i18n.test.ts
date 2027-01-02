import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { displayLanguage } from "./language.ts";
import { labelsFor, checkedAnswer, challenge, diagnostic } from "./i18n.ts";
import messages from "./messages.json";
import { parseHelp, searchHelp } from "./help.ts";
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
test("Chinese system locales use Traditional Chinese and others fall back to English", () => {
  for (const tag of ["zh", "zh-TW", "ZH_hant", "zh-Hans-CN", "zh-HK"])
    assert.equal(displayLanguage(tag), "zh-Hant");
  for (const tag of ["en", "en-US", "en-GB", "fr-FR", "ja"])
    assert.equal(displayLanguage(tag), "en");
});
test("all interface strings and native window labels exist in both languages", () => {
  for (const [key, row] of Object.entries(messages.ui)) {
    const tokens = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    assert.deepEqual(tokens(row.en), tokens(row["zh-Hant"]), key);
    assert.ok(row.en.trim() && row["zh-Hant"].trim(), key);
    assert.doesNotMatch(row.en, /\p{Script=Han}/u, key);
  }
  for (const file of [
    "../flickr-core/src/auth.rs",
    ...["tray", "download", "upload", "slideshow"].map(
      (f) => "../src-tauri/src/" + f + ".rs",
    ),
  ])
    for (const [, k] of read(file).matchAll(/\blabel\("([a-zA-Z0-9]+)"\)/g))
      assert.ok(Object.hasOwn(messages.ui, k), k);
  assert.equal(labelsFor("en").quickUpload, "Quick Upload");
  assert.equal(labelsFor("zh-Hant").quickUpload, "隨手上傳區");
  assert.equal(diagnostic("HTTP 418", "en"), "HTTP 418");
});
test("startup offers edit and delete only and keeps upload-list protection", () => {
  const main = read("main.tsx");
  assert.doesNotMatch(main, /connect\("read"|value="read"|session \|\| "read"/);
  for (const mode of ["write", "delete"])
    assert.ok(main.includes('connect("' + mode + '")'));
  for (const file of ["quickPanel.tsx", "upload.tsx"])
    assert.match(read(file), /readOnly/);
});
test("localized confirmations keep exact scope, count and protocol text", () => {
  for (const [zh, en] of [
    ["刪除 12 張照片及 1 部影片", "Delete 12 photos and 1 video"],
    ["清空 20 筆", "Empty 20 items"],
    ["永久刪除 30 筆", "Permanently delete 30 items"],
    ["替換 123", "Replace 123"],
    ["刪除影片 42", "Delete video 42"],
  ]) {
    assert.equal(challenge(zh, "en"), en);
    assert.equal(checkedAnswer(zh, en, "en"), zh);
    assert.equal(checkedAnswer(zh, zh, "zh-Hant"), zh);
    assert.equal(checkedAnswer(zh, en + "0", "en"), "");
    assert.equal(checkedAnswer(zh, zh, "en"), "");
  }
});
test("offline English HELP mirrors all README sections and can be searched", () => {
  const guide = messages.help.en;
  assert.deepEqual(messages.help["zh-Hant"], parseHelp(read("../README.md")));
  assert.equal(guide.length, 12);
  for (const [i, s] of guide.entries()) {
    assert.equal(s.title.slice(0, 2), String(i + 1).padStart(2, "0"));
    assert.equal(s.rows.length, messages.help["zh-Hant"][i].rows.length);
    assert.ok(
      s.principle &&
        s.rows.every((r) => r.length === 3 && r.every((c) => c.trim())),
    );
  }
  for (const query of [
    "Trash 50",
    "Read-only Quick Upload",
    "EXIF",
    "Slideshow",
    "Remove from album",
    "verification",
    "API",
  ])
    assert.ok(searchHelp(guide, query).length, query);
});
