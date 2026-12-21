import { test } from "node:test";
import assert from "node:assert/strict";
import { AlbumVerifier, type Verification } from "./albumVerifier";
import type { AlbumIntent, Membership } from "./albumChecks";
function plan(count: number, mode = "add"): AlbumIntent {
  const remaining = Array.from({ length: count }, (_, i) => String(i + 1));
  return {
    to: "22",
    from: "11",
    mode,
    ids: new Set(remaining),
    remaining,
    title: "旅行",
  };
}
const photo = (...albums: string[]): Membership => ({
  info: { title: "t", date: "", thumb: "" },
  albums,
});
function create(
  read: (id: string) => Promise<Membership>,
  usage = async () => 0,
) {
  const waits: number[] = [],
    reads: string[] = [],
    results: { ok: string[]; missing: string[] }[] = [];
  const history: (Verification | null)[] = [];
  const v = new AlbumVerifier({
    read: (id) => {
      reads.push(id);
      return read(id);
    },
    usage,
    blocked: () => false,
    status: (status) => history.push(status),
    finish: (_, ok, missing) =>
      results.push({ ok: [...ok], missing: [...missing] }),
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return { v, waits, reads, results, history };
}
test("automatically drains the last page, only rechecking mismatches", async () => {
  let lag = true;
  const { v, waits, reads, results, history } = create(async (id) => {
    if (id === "2" && lag) {
      lag = false;
      return photo("11", "22");
    }
    return photo("22");
  });
  const p = plan(45, "move");
  await v.add(p, "delayed");
  assert.deepEqual(reads, [...p.remaining, "2"]);
  assert.deepEqual(waits, [2500]);
  assert.equal(results[0].ok.length, 45);
  assert.equal(history.at(-1)?.success, true);
  assert.ok(history.some((s) => s?.text.includes("40 / 45")));
});
test("dismissing the notification never cancels an outstanding check", async () => {
  const { v, results, history } = create(async () => photo("22"));
  const done = v.add(plan(24), "");
  v.dismiss();
  await done;
  assert.equal(results[0].ok.length, 24);
  assert.equal(history.at(-1), null);
});
test("confirmed successes survive persistent conflicting membership without false success", async () => {
  const { v, results, reads, waits, history } = create(async (id) =>
    id === "2" ? photo("11", "22") : photo("22"),
  );
  await v.add(plan(3, "move"), "");
  assert.deepEqual(results, [{ ok: ["1", "3"], missing: ["2"] }]);
  assert.deepEqual(reads, ["1", "2", "3", "2", "2", "2"]);
  assert.deepEqual(waits, [2500, 8000, 20000]);
  assert.match(history.at(-1)!.text, /已在目標，仍在來源/);
  assert.doesNotMatch(history.at(-1)!.text, /請再次|按下|點選/);
});
test("limited requests wait for quota and resume where interrupted", async () => {
  let limited = true,
    n = 0;
  const { v, waits, reads, results } = create(
    async (id) => {
      if (id === "2" && limited) {
        limited = false;
        throw Error("Flickr HTTP 429");
      }
      return photo("22");
    },
    async () => (n++ === 0 ? 2899 : 0),
  );
  await v.add(plan(3), "");
  assert.deepEqual(waits, [60000, 60000]);
  assert.deepEqual(reads, ["1", "2", "2", "3"]);
  assert.equal(results[0].ok.length, 3);
});
test("a persistent network error stops without discarding the remaining IDs", async () => {
  const { v, reads, results, history } = create(async () => {
    throw Error("offline");
  });
  await v.add(plan(3), "");
  assert.equal(reads.length, 4);
  assert.deepEqual(results[0].missing, ["1", "2", "3"]);
  assert.match(history.at(-1)!.text, /offline/);
});
test("logout ignores a late reply and clears the pending queue", async () => {
  let release!: (row: Membership) => void;
  const { v, results, history } = create(
    () => new Promise((resolve) => (release = resolve)),
  );
  const done = v.add(plan(1), "");
  await new Promise((resolve) => setTimeout(resolve, 0));
  v.clear();
  release(photo("22"));
  await done;
  assert.equal(results.length, 0);
  assert.equal(history.at(-1), null);
});
test("newer writes supersede only overlapping IDs", async () => {
  const { v, results, reads } = create(async () => photo("22"));
  const old = v.add(plan(3), "");
  const newer = v.add(plan(1), "");
  await Promise.all([old, newer]);
  assert.deepEqual(reads, ["2", "3", "1"]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [["2", "3"], ["1"]],
  );
});
test("a lost authorization cannot prove that a source was detached", async () => {
  const { v, results, reads } = create(async () => {
    throw Error("請重新連線並確認授權範圍。");
  });
  await v.add(plan(2, "remove"), "");
  assert.equal(reads.length, 1);
  assert.deepEqual(results[0].missing, ["1", "2"]);
});
