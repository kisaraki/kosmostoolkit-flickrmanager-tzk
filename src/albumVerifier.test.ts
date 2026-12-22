import { test } from "node:test";
import assert from "node:assert/strict";
import { AlbumVerifier, type Verification } from "./albumVerifier";
import {
  resumeCleanup,
  type AlbumIntent,
  type Membership,
} from "./albumChecks";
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
  assert.deepEqual(waits, [60000, 60000, 2500]);
  assert.deepEqual(reads, ["1", "2", "3", "2"]);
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

test("progress counts the entire round across page boundaries, even when nothing matches", async () => {
  let attempts = 0;
  const { v, history, reads } = create(async () =>
    ++attempts <= 45 ? photo() : photo("22"),
  );
  const p = plan(45);
  await v.add(p, "");
  assert.deepEqual(reads, [...p.remaining, ...p.remaining]);
  for (const round of [1, 2]) {
    const steps = history.flatMap((entry) => {
      const match = entry?.text.match(/第 (\d+) 輪 · 檢查 (\d+) \/ (\d+) 張/);
      return match && Number(match[1]) === round
        ? [match[2] + "/" + match[3]]
        : [];
    });
    assert.deepEqual(
      steps,
      p.remaining.map((id) => id + "/45"),
    );
  }
});
test("thrown reads wait for the next round, including at batch boundaries", async () => {
  const delayed = new Set(["4", "20", "21", "45"]);
  const { v, reads, results, history } = create(async (id) => {
    if (delayed.delete(id)) throw Error("offline");
    return photo("22");
  });
  const p = plan(45);
  p.remaining.push("4", "21");
  await v.add(p, "");
  assert.deepEqual(reads, [...p.ids, "4", "20", "21", "45"]);
  assert.equal(results[0].ok.length, 45);
  assert.ok(history.some((s) => s?.text.includes("第 2 輪 · 檢查 4 / 4 張")));
});
test("a persistent failure gets at most one attempt per round alongside a mismatch", async () => {
  const { v, reads, results, history } = create(async (id) => {
    if (id === "2") throw Error("offline");
    return id === "3" ? photo() : photo("22");
  });
  await v.add(plan(4), "");
  assert.deepEqual(reads, ["1", "2", "3", "4", "2", "3", "2", "3", "2", "3"]);
  assert.deepEqual(results, [{ ok: ["1", "4"], missing: ["2", "3"] }]);
  assert.match(history.at(-1)!.text, /仍無法確認/);
});
test("a change during a read drops old confirmations without restarting the round", async () => {
  const { v, history, reads, results } = create(async (id) => {
    if (id === "2") v.supersede(["1", "2", "4"]);
    return photo("22");
  });
  await v.add(plan(5), "");
  assert.deepEqual(reads, ["1", "2", "3", "5"]);
  assert.deepEqual(results, [{ ok: ["3", "5"], missing: [] }]);
  assert.ok(
    history.some((s) => s?.text.includes("檢查 5 / 5 張 · 已確認 1 / 2 張")),
  );
});
test("quota waits leave the cursor untouched and do not repeat the notification", async () => {
  let checks = 0;
  const { v, waits, reads, history } = create(
    async () => photo("22"),
    async () => (++checks < 4 ? 2900 : 0),
  );
  await v.add(plan(2), "");
  assert.deepEqual(waits, [60000, 60000, 60000]);
  assert.deepEqual(reads, ["1", "2"]);
  assert.equal(
    history.filter((s) => s?.text.includes("保留操作額度")).length,
    1,
  );
});

test("auto detach keeps prior successes and only retries stale source IDs within four rounds", async () => {
  const { v, reads, history, results } = create(async () => photo("11", "22"));
  const p = resumeCleanup(
    plan(100, "move"),
    {
      matched: Array.from({ length: 30 }, (_, i) => String(i + 1)),
      target_confirmed: true,
      attempted: 30,
      pending: ["3", "7"],
    },
    0,
    "stale",
  );
  await v.add(p, "stale");
  assert.deepEqual(reads, ["3", "7", "3", "7"]);
  assert.equal(results[0].ok.length, 98);
  assert.deepEqual(results[0].missing, ["3", "7"]);
  assert.deepEqual(
    history.flatMap((s) => s?.text.match(/第 (\d+) 輪 · 檢查/)?.slice(1) ?? []),
    ["3", "3", "4", "4"],
  );
});
test("foreground retries reduce the automatic cleanup budget even with zero background rounds left", async () => {
  for (const n of [0, 1, 2]) {
    const { v, reads, results, history } = create(async () =>
      photo("11", "22"),
    );
    await v.add(
      resumeCleanup(
        plan(3, "move"),
        {
          matched: ["1"],
          target_confirmed: true,
          attempted: 1,
          pending: ["1"],
        },
        n,
        "delayed",
      ),
      "",
    );
    assert.equal(reads.length, 2 - n);
    assert.deepEqual(results[0].missing, ["1"]);
    assert.ok(history.at(-1)?.problem);
  }
});
test("target gate failure checks additions only and reports unsent removal", async () => {
  const { v, reads, results, history } = create(async () => photo("11", "22"));
  await v.add(
    resumeCleanup(
      plan(3, "move"),
      {
        matched: ["1", "3"],
        target_confirmed: false,
        attempted: 0,
        pending: [],
      },
      2,
      "delayed",
    ),
    "",
  );
  assert.deepEqual(reads, ["1", "2", "3"]);
  assert.equal(results[0].ok.length, 3);
  assert.match(history.at(-1)!.text, /2 張未送出解除/);
  assert.ok(history.at(-1)?.problem);
});
test("interrupted source write never retries unsubmitted photos", async () => {
  const { v, reads, results, history } = create(async () => photo("22"));
  const p = plan(121, "move");
  await v.add(
    resumeCleanup(
      p,
      {
        matched: p.remaining.slice(0, 120),
        target_confirmed: true,
        attempted: 50,
        pending: p.remaining.slice(0, 50),
      },
      0,
      "offline",
    ),
    "offline",
  );
  assert.equal(reads.length, 50);
  assert.equal(results[0].ok.length, 51);
  assert.equal(results[0].missing.length, 70);
  assert.match(history.at(-1)!.text, /70 張未送出解除/);
});
test("a delayed response can resolve without rechecking already verified photos", async () => {
  const { v, reads, results, history } = create(async () => photo("22"));
  await v.add(
    resumeCleanup(
      plan(255, "move"),
      {
        matched: ["53", "54"],
        target_confirmed: true,
        attempted: 2,
        pending: ["54"],
      },
      0,
      "stale",
    ),
    "",
  );
  assert.deepEqual(reads, ["54"]);
  assert.equal(results[0].ok.length, 255);
  assert.equal(history.at(-1)?.success, true);
});
