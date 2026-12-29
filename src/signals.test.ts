import { test } from "node:test";
import assert from "node:assert/strict";
import { signal, syncCommand } from "./signals";
test("separate index and sync lights track automatic work and manual recovery", () => {
  const base = { text: "", rebuilding: true, syncing: false };
  assert.equal(signal(null, "index").color, "green");
  assert.equal(signal(base, "index").color, "blue");
  assert.equal(signal(base, "sync").color, "green");
  assert.equal(signal({ ...base, waiting: true }, "index").color, "blue");
  assert.equal(signal({ ...base, error: true }, "index").color, "red");
  const sync = { ...base, rebuilding: false, syncing: true };
  assert.equal(signal(sync, "sync").color, "blue");
  assert.equal(signal({ ...sync, error: true }, "index").color, "green");
  assert.equal(signal({ ...sync, error: true }, "sync").color, "red");
});
test("an incomplete display has a neutral warning without hiding real errors", () => {
  for (const kind of ["index", "sync"] as const) {
    assert.equal(signal(null, kind, true).color, "amber");
    assert.equal(
      signal(
        { rebuilding: true, syncing: true, text: "", error: true },
        kind,
        true,
      ).color,
      "red",
    );
  }
});
test("a pending album check does not ask for a redundant rebuild or sync", () => {
  const a = {
    deferred: true,
    error: true,
    syncing: true,
    text: "相簿歸屬待確認",
  };
  for (const k of ["index", "sync"] as const)
    assert.equal(signal(a, k).color, "amber");
});

test("the sync light names the current scope and preserves retry semantics", () => {
  for (const [scope, label] of [
    ["list", "重新整理"],
    ["day", "同步此群"],
    ["page", "同步本頁日期"],
  ] as const)
    assert.deepEqual(syncCommand(null, scope, false), {
      label,
      retry: false,
      full: false,
    });
  const error = { text: "", error: true };
  assert.deepEqual(syncCommand({ ...error, rebuilding: true }, "day", false), {
    label: "重試同步",
    retry: true,
    full: true,
  });
  assert.equal(syncCommand(error, "list", false).full, false);
  const deferred = { ...error, deferred: true };
  assert.equal(syncCommand(deferred, "list", false).label, "更新清單");
  assert.equal(syncCommand(deferred, "day", true).retry, false);
});

test("an incomplete catalogue calls for a list check, not a full index rebuild", () => {
  const a = { text: "相簿總數變動", catalog: true, error: true, syncing: true };
  assert.equal(signal(a, "index").color, "green");
  assert.equal(signal(a, "sync").color, "amber");
  assert.deepEqual(syncCommand(a, "page", false), {
    label: "更新清單",
    retry: true,
    full: false,
  });
});
