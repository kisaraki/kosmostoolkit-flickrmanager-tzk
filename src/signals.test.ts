import { test } from "node:test";
import assert from "node:assert/strict";
import { signal } from "./signals";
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
