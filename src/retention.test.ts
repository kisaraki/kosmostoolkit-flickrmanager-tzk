import { test } from "node:test";
import assert from "node:assert/strict";
import { deadline, expiresAt } from "./retention";

const day = 86400000;
const start = Date.UTC(2026, 0, 1);
const key = (kind: string, id = "1") =>
  JSON.stringify(["account", kind, "", id]);

test("new cache entries have fixed deadlines independent of access or upgrade", () => {
  for (const kind of ["thumb", "basic", "info", "sets"] as const) {
    const until =
      start +
      day *
        (kind === "thumb" || kind === "basic" ? 90 : kind === "sets" ? 7 : 1);
    const record = { key: key(kind), ...deadline(kind, start) };
    assert.equal(record.expires, until);
    for (const now of [start, until - 1, until, until + 1])
      assert.equal(expiresAt(record, start) > now, now < until);
  }
});

test("upgrade extends only unexpired records from the original fetch", () => {
  for (const kind of ["thumb", "basic", "info", "sets"]) {
    const image = kind === "thumb" || kind === "basic";
    const expires = start + (image ? 7 * day : 600000);
    const legacy = { key: key(kind), expires };
    assert.equal(
      expiresAt(legacy, expires - 1),
      start + (image ? 90 : 1) * day,
    );
    assert.equal(expiresAt(legacy, expires), expires);
    assert.equal(expiresAt(legacy, expires + 1), expires);
    const migrated = {
      ...legacy,
      policy: 2,
      expires: expiresAt(legacy, expires - 1),
    };
    assert.equal(expiresAt(migrated, start), migrated.expires);
  }
});

test("legacy album checkpoints respect their original 24-hour limit while the weekly run marker remains valid", () => {
  const expires = start + 7 * day;
  assert.equal(deadline("complete", start).expires, expires);
  assert.equal(
    expiresAt({ key: key("weekly", "complete"), expires }, start),
    expires,
  );
  assert.equal(
    expiresAt({ key: key("weekly"), expires }, start + 2 * day),
    start + day,
  );
});

test("invalid or unknown keys do not gain time", () => {
  const expires = start + 1;
  for (const id of ["invalid", key("other")])
    assert.equal(expiresAt({ key: id, expires }, start), expires);
});
