import assert from "node:assert/strict";
import { test } from "node:test";
import { recheck, type AlbumIntent, type Membership } from "./albumChecks";

function plan(mode = "move", n = 1): AlbumIntent {
  const remaining = Array.from({ length: n }, (_, i) => String(i + 1));
  return {
    mode,
    from: "11",
    to: "22",
    title: "旅行",
    remaining,
    ids: new Set(remaining),
  };
}
function photo(...albums: string[]): Membership {
  return { info: { title: "A", date: "", thumb: "" }, albums };
}
const idle = () => false;
const read = (p: AlbumIntent, row: Membership) =>
  recheck(p, async () => row, idle, idle);

test("a move needs both changes and drops the old warning once confirmed", async () => {
  for (const row of [photo(), photo("11"), photo("11", "22")]) {
    const result = await read(plan(), row);
    assert.ok(result.pending);
    if (row.albums?.length === 2)
      assert.match(result.text, /已在目標，仍在來源/);
    const next = await read(result.pending, photo("22", "33"));
    assert.equal(next.pending, undefined);
    assert.equal(next.text, "");
  }
});
test("add, create and remove verify specific IDs independently", async () => {
  assert.equal((await read(plan("add"), photo("11", "22"))).pending, undefined);
  assert.equal((await read(plan("remove"), photo())).pending, undefined);
  assert.ok((await read(plan("remove"), photo("11"))).pending);
  assert.ok((await read({ ...plan("create"), to: "" }, photo("22"))).pending);
  assert.equal((await read(plan("create"), photo("22"))).pending, undefined);
});
test("missing photo or missing membership never proves removal", async () => {
  for (const row of [
    { ...photo(), info: null },
    { ...photo(), albums: null },
    { ...photo(), warning: "限流" },
  ])
    assert.ok((await read(plan("remove"), row)).pending);
});
test("only unresolved IDs are retried and an early mismatch cannot block the queue", async () => {
  const progress: number[] = [];
  const confirmed: string[] = [];
  const batch = await recheck(
    plan("move", 22),
    async (id, position) => {
      progress.push(position);
      return id === "2" ? photo("11", "22") : photo("22");
    },
    (id) => confirmed.push(id),
    idle,
  );
  assert.equal(batch.rows.size, 20);
  assert.equal(progress.at(-1), 20);
  assert.equal(confirmed.length, 19);
  assert.ok(!confirmed.includes("2"));
  assert.deepEqual(batch.pending?.remaining, ["21", "22", "2"]);
  assert.match(batch.text, /19 \/ 22/);
  const next = await read(batch.pending!, photo("22"));
  assert.equal(next.rows.size, 3);
  assert.equal(next.text, "");
});
test("stop and network failure preserve unread IDs and avoid a retry loop", async () => {
  let n = 0;
  const p = plan("add", 4);
  const stop = await recheck(
    p,
    async () => {
      n++;
      return photo("22");
    },
    idle,
    () => n === 1,
  );
  const err = await recheck(
    stop.pending!,
    async () => {
      n++;
      throw Error("offline");
    },
    idle,
    idle,
  );
  assert.match(err.text, /offline/);
  assert.equal(err.attempted, 1);
  assert.deepEqual(err.pending?.remaining, ["3", "4", "2"]);
  assert.equal(n, 2);
});
test("a manual check updates only the checked photo without reading twice", async () => {
  const result = await recheck(
    plan("move", 2),
    async () => assert.fail(),
    idle,
    idle,
    photo("22"),
  );
  assert.deepEqual(result.pending?.remaining, ["2"]);
  assert.equal(result.rows.size, 1);
});
