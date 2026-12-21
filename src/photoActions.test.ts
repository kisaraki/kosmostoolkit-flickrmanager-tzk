import { test } from "node:test";
import assert from "node:assert/strict";
import { changes, confirmText, permitted, shortcut } from "./photoActions.ts";
test("send only changed EXIF fields, preserve an explicit erase", () => {
  assert.deepEqual(
    changes(
      { Artist: "王", Model: "Z", ISO: "100" },
      { Artist: "", Model: "Z", Make: "Canon", ImageDescription: "", Bad: "1" },
    ),
    { Artist: "", Make: "Canon" },
  );
  assert.deepEqual(changes({ Copyright: "原作者" }, {}), {});
});
test("local EXIF available in read mode, deletion independent of write permission", () => {
  assert.equal(permitted("read", "exif"), true);
  assert.equal(permitted("read", "rename"), false);
  assert.equal(permitted("write", "rename"), true);
  assert.equal(permitted("write", "delete"), false);
  assert.equal(permitted("delete", "delete"), true);
  assert.equal(permitted("delete", "rename"), true);
  assert.notEqual(confirmText("1", "delete"), confirmText("1", "replace"));
  assert.notEqual(confirmText("1", "delete"), confirmText("2", "delete"));
});
test("shortcuts distinguish ordinary Backspace from explicit delete", () => {
  assert.equal(shortcut("backspace", false, false, false), undefined);
  assert.equal(shortcut("backspace", false, true, false), "delete");
  assert.equal(shortcut("delete", false, false, false), "delete");
  assert.equal(shortcut("delete", false, false, true), undefined);
  assert.equal(shortcut("f2", false, false, false), "rename");
});
