import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AlbumVerifier,
  type Verification,
  type CheckTrace,
} from "./albumVerifier";
import type { ReadMembers } from "./membershipPages";
import {
  resumeRemoval,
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
  members?: ReadMembers,
  contexts?: (id: string) => Promise<string[]>,
) {
  const waits: number[] = [],
    reads: string[] = [],
    results: { ok: string[]; missing: string[] }[] = [];
  const history: (Verification | null)[] = [];
  const traces: (CheckTrace | null)[] = [];
  const v = new AlbumVerifier({
    members,
    contexts,
    read: (id) => {
      reads.push(id);
      return read(id);
    },
    usage,
    blocked: () => false,
    status: (status) => history.push(status),
    trace: (state) => traces.push(state),
    finish: (_, ok, missing) =>
      results.push({ ok: [...ok], missing: [...missing] }),
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return { v, waits, reads, results, history, traces };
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
  assert.deepEqual(waits, [2000]);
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
  assert.deepEqual(reads, ["1", "2", "3", "2", "2"]);
  assert.deepEqual(waits, [2000, 6000]);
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
  assert.deepEqual(waits, [60000, 60000, 2000]);
  assert.deepEqual(reads, ["1", "2", "3", "2"]);
  assert.equal(results[0].ok.length, 3);
});
test("a persistent network error stops without discarding the remaining IDs", async () => {
  const { v, reads, results, history } = create(async () => {
    throw Error("offline");
  });
  await v.add(plan(3), "");
  assert.equal(reads.length, 3);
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
      const match = entry?.text.match(/第 (\d+) 輪 · 檢查 (\d+) \/ (\d+) 筆/);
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
  assert.ok(history.some((s) => s?.text.includes("第 2 輪 · 檢查 4 / 4 筆")));
});
test("a persistent failure gets at most one attempt per round alongside a mismatch", async () => {
  const { v, reads, results, history } = create(async (id) => {
    if (id === "2") throw Error("offline");
    return id === "3" ? photo() : photo("22");
  });
  await v.add(plan(4), "");
  assert.deepEqual(reads, ["1", "2", "3", "4", "2", "3", "2", "3"]);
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
    history.some((s) => s?.text.includes("檢查 5 / 5 筆 · 已確認 1 / 2 筆")),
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

const pageOf = (ids: string[], total = ids.length, pages = 1) => ({
  ids,
  total,
  pages,
  videos: [] as string[],
});
function indexed(n: number, mode = "add") {
  return {
    ...plan(n, mode),
    pageCounts: new Map([
      ["11", 1],
      ["22", Math.ceil(n / 500)],
      ["33", 1],
    ]),
  };
}
test("1,000 additions need two live pages and zero per-photo lookups", async () => {
  const p = indexed(1000);
  const calls: string[] = [];
  const { v, reads, results, waits } = create(
    async () => photo(),
    undefined,
    async (a, page) => {
      calls.push(a + "/" + page);
      return pageOf(p.remaining.slice((page - 1) * 500, page * 500), 1000, 2);
    },
  );
  await v.add(p, "delayed");
  assert.deepEqual(calls, ["22/1", "22/2"]);
  assert.deepEqual(reads, []);
  assert.deepEqual(waits, []);
  assert.equal(results[0].ok.length, 1000);
});
test("255 transfers use three pages for two sources, then recheck only the one stale ID", async () => {
  const p = indexed(255, "move");
  p.fromById = new Map([["255", "33"]]);
  const calls: string[] = [];
  const { v, reads, results } = create(
    async () => photo("22"),
    undefined,
    async (a) => {
      calls.push(a);
      return a === "22"
        ? pageOf(p.remaining)
        : a === "33"
          ? pageOf(["255"])
          : { ...pageOf(["255"], 2), videos: ["999"] };
    },
  );
  await v.add(p, "delayed");
  assert.deepEqual(calls, ["22", "11", "33"]);
  assert.deepEqual(reads, ["255"]);
  assert.equal(results[0].ok.length, 255);
});
test("incomplete, duplicate or changing pages never prove source absence", async () => {
  for (const last of [
    pageOf([], 2, 2),
    pageOf(["300"], 2, 2),
    pageOf(["301"], 3, 2),
  ]) {
    const { v, reads, results } = create(
      async () => photo(),
      undefined,
      async (_, page) => (page === 1 ? pageOf(["300"], 2, 2) : last),
    );
    await v.add(indexed(100, "remove"), "delayed");
    assert.deepEqual(reads, []);
    assert.equal(results[0].missing.length, 100);
  }
});
test("smaller selection uses direct checks instead of a large album scan", async () => {
  const p = indexed(2);
  p.pageCounts.set("22", 30);
  const { v, reads, results } = create(
    async () => photo("22"),
    undefined,
    async () => {
      throw Error("no scan");
    },
  );
  await v.add(p, "");
  assert.deepEqual(reads, ["1", "2"]);
  assert.equal(results[0].ok.length, 2);
});
test("superseded jobs and quota waits apply between pages", async () => {
  const p = indexed(600);
  let calls = 0,
    checks = 0;
  const { v, waits, results } = create(
    async () => photo(),
    async () => (++checks === 2 ? 2900 : 0),
    async (_, page) => {
      calls++;
      if (page === 2) v.clear();
      return pageOf(p.remaining.slice((page - 1) * 500, page * 500), 600, 2);
    },
  );
  await v.add(p, "");
  assert.deepEqual(waits, [60000]);
  assert.equal(calls, 2);
  assert.deepEqual(results, []);
});
test("an unattempted removal never causes repeated verification or a successful transfer message", async () => {
  const { v, reads, results, history } = create(async () => photo("22", "11"));
  await v.add(
    resumeRemoval(plan(3, "move"), { confirmed: [], attempted: [] }),
    "target",
  );
  assert.deepEqual(reads, ["1", "2", "3"]);
  assert.equal(results[0].ok.length, 3);
  assert.match(history.at(-1)!.text, /3 筆未送出解除/);
  assert.ok(history.at(-1)?.problem);
});
test("completed sources and unsent chunks are excluded from follow-up queries", async () => {
  const { v, reads, results, history } = create(async () => photo("22"));
  await v.add(
    resumeRemoval(plan(3, "move"), { confirmed: ["1"], attempted: ["2"] }),
    "lost",
  );
  assert.deepEqual(reads, ["2"]);
  assert.deepEqual(results, [{ ok: ["1", "2"], missing: [] }]);
  assert.match(history.at(-1)!.text, /1 筆未送出解除/);
});

test("34 moves see 132/98 target IDs, then wait for the 1730/1764 source to settle automatically", async () => {
  const p = indexed(34, "move");
  p.pageCounts.set("11", 4);
  let scans = 0;
  const { v, waits, results, history, reads } = create(
    async () => photo(),
    undefined,
    async (album, page) => {
      if (album === "22")
        return {
          ...pageOf(
            Array.from({ length: 131 }, (_, i) => String(i + 2)),
            98,
          ),
          videos: ["1"],
        };
      if (page === 1) scans++;
      const ids = Array.from({ length: page === 4 ? 230 : 500 }, (_, i) =>
        String(35 + (page - 1) * 500 + i),
      );
      return pageOf(ids, scans === 1 ? 1764 : 1730, 4);
    },
  );
  await v.add(p, "相簿分頁筆數不符。");
  assert.deepEqual(waits, [15000, 15000]);
  assert.equal(scans, 2);
  assert.deepEqual(reads, []);
  assert.deepEqual(results, [{ ok: p.remaining, missing: [] }]);
  assert.ok(history.at(-1)?.success);
});
test("add and create cannot accept a count delta or duplicates as proof, wait for every target ID", async () => {
  for (const mode of ["add", "create"]) {
    const p = indexed(34, mode);
    let scans = 0;
    const { v, waits, results } = create(
      async () => photo(),
      undefined,
      async () => {
        scans++;
        return pageOf(
          [
            ...p.remaining.slice(1),
            scans === 1 ? "999" : scans === 2 ? "2" : "1",
          ],
          30,
        );
      },
    );
    await v.add(p, "相簿分頁筆數不符。");
    assert.deepEqual(waits, [15000, 15000, 30000]);
    assert.deepEqual(results, [{ ok: p.remaining, missing: [] }]);
  }
});
test("automatic detach waits and revisits only IDs still in the source", async () => {
  const calls: string[] = [];
  const { v, waits, results } = create(
    async () => photo(),
    undefined,
    undefined,
    async (id) => {
      calls.push(id);
      return id === "2" && calls.length <= 3 ? ["11"] : [];
    },
  );
  await v.add(indexed(3, "remove"), "相簿分頁筆數不符。");
  assert.deepEqual(calls, ["1", "2", "3", "2"]);
  assert.deepEqual(waits, [15000, 15000]);
  assert.deepEqual(results, [{ ok: ["1", "3", "2"], missing: [] }]);
});

test("a stubborn source total falls back to live membership on both sides of a move", async () => {
  const p = indexed(34, "move");
  let pages = 0;
  const items: string[] = [];
  const { v, results, waits, history } = create(
    async () => photo(),
    undefined,
    async (album) => {
      pages++;
      return album === "22" ? pageOf(p.remaining) : pageOf(["90"], 35);
    },
    async (id) => {
      items.push(id);
      return id === "1" ? ["22", "11"] : id === "2" ? [] : ["22"];
    },
  );
  await v.add(p, "相簿分頁筆數不符。");
  assert.deepEqual(waits, [15000, 15000, 30000]);
  assert.equal(pages, 4);
  assert.deepEqual(items, p.remaining);
  assert.deepEqual(results, [
    { ok: p.remaining.slice(2), missing: ["1", "2"] },
  ]);
  assert.ok(history.at(-1)?.retry);
});

test("logout or a replacement during the automatic delay cancels further reads", async () => {
  for (const clear of [true, false]) {
    const p = indexed(34, "add");
    let pages = 0,
      waits = 0,
      finishes = 0;
    const v = new AlbumVerifier({
      members: async () => {
        pages++;
        return pageOf(["1"], 2);
      },
      read: async () => photo(),
      usage: async () => 0,
      blocked: () => false,
      status: () => {},
      finish: () => {
        finishes++;
      },
      wait: async () => {
        if (++waits === 2) clear ? v.clear() : v.supersede(p.remaining);
      },
    });
    await v.add(p, "相簿分頁筆數不符。");
    assert.deepEqual([pages, waits, finishes], [1, 2, 0]);
  }
});

test("143 Auto Upload removals with 6334/6403 entries stop after three delayed passes and a manual read can recover", async () => {
  const p = indexed(143, "remove");
  p.to = "";
  p.pageCounts.set("11", 13);
  const pages: number[] = [];
  const ids = Array.from({ length: 6334 }, (_, i) => String(144 + i));
  let stale = true;
  const { v, results, reads, history, waits } = create(
    async () => photo(),
    undefined,
    async (a, page) => {
      assert.equal(a, "11");
      pages.push(page);
      const part = ids.slice(500 * (page - 1), 500 * page);
      const videos = page === 13 ? part.splice(-47) : [];
      return { ...pageOf(part, stale ? 6403 : 6334, 13), videos };
    },
  );
  await v.add(p, "相簿分頁筆數不符。");
  assert.equal(v.active, false);
  assert.deepEqual(waits, [15000, 15000, 30000]);
  assert.equal(pages.length, 39);
  assert.deepEqual(results, [{ ok: [], missing: p.remaining }]);
  assert.match(history.at(-1)!.text, /6334 筆.*6403 筆/);
  const retry = history.at(-1)!.retry!;
  stale = false;
  retry();
  retry();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.deepEqual(waits, [15000, 15000, 30000]);
  assert.equal(pages.length, 52);
  assert.deepEqual(reads, []);
  assert.equal(results[1].ok.length, 143);
  assert.ok(history.at(-1)?.success);
});

test("a drifted page never restarts on dismissal, logout or a newer change", async () => {
  for (const event of ["dismiss", "clear", "supersede"]) {
    const { v, history, results } = create(
      async () => photo(),
      undefined,
      async () => pageOf([], 1),
    );
    await v.add(indexed(143, "remove"), "相簿分頁筆數不符。");
    const retry = history.at(-1)!.retry!;
    if (event === "supersede") v.supersede(["1"]);
    else if (event === "clear") v.clear();
    else v.dismiss();
    retry();
    assert.equal(v.active, false);
    assert.equal(history.at(-1), null);
    assert.equal(results.length, 1);
  }
});
test("a small page mismatch retries only unresolved IDs, manual recheck excludes confirmations", async () => {
  let stale = true;
  const { v, history, reads, results } = create(
    async (id) => (stale && id === "2" ? photo("11") : photo()),
    undefined,
    async () => {
      throw Error("no pages");
    },
  );
  let prompts = 0;
  await v.add(
    {
      ...indexed(3, "remove"),
      onComplete: () => {
        prompts++;
      },
    },
    "相簿分頁筆數不符。",
  );
  assert.equal(prompts, 0);
  assert.deepEqual(results, [{ ok: ["1", "3"], missing: ["2"] }]);
  stale = false;
  history.at(-1)!.retry!();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.deepEqual(reads, ["1", "2", "3", "2", "2", "2"]);
  assert.deepEqual(results[1], { ok: ["2"], missing: [] });
  assert.equal(prompts, 1);
});
test("dismissing an ongoing check does not reopen the alert on persistent drift", async () => {
  const { v, results, history } = create(
    async () => photo(),
    undefined,
    async () => pageOf([], 1),
  );
  const done = v.add(indexed(143, "remove"), "相簿分頁筆數不符。");
  v.dismiss();
  await done;
  assert.equal(results[0].missing.length, 143);
  assert.equal(history.at(-1), null);
});

test("impossible 12-page total checks only page one per round, explicit read checks 330 sources once and never guesses", async () => {
  let pages = 0;
  const calls: string[] = [];
  const p = indexed(330, "remove");
  p.to = "";
  p.pageCounts.set("11", 13);
  const { v, results, history, reads } = create(
    async () => photo(),
    undefined,
    async () => {
      pages++;
      return pageOf([], 6287, 12);
    },
    async (id) => {
      calls.push(id);
      return id === "8" && calls.length <= 330 ? ["11", "33"] : ["33"];
    },
  );
  await v.add(p, "相簿分頁筆數不符。");
  assert.equal(pages, 3);
  assert.equal(calls.length, 0);
  assert.equal(results[0].missing.length, 330);
  const manual = history.at(-1)!;
  assert.equal(manual.directCount, 330);
  manual.retry!();
  manual.retry!();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.equal(pages, 3);
  assert.equal(reads.length, 0);
  assert.deepEqual(calls, p.remaining);
  assert.equal(results[1].ok.length, 329);
  assert.deepEqual(results[1].missing, ["8"]);
  assert.equal(history.at(-1)?.directCount, 1);
  history.at(-1)!.retry!();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 331);
  assert.equal(calls.at(-1), "8");
  assert.ok(history.at(-1)?.success);
});
test("individual removal checks keep pending IDs on quota, stop, invalid data and network errors", async () => {
  for (const state of ["quota", "stop", "bad", "offline"]) {
    let calls = 0;
    const { v, history, results } = create(
      async () => photo(),
      async () => (state === "quota" && calls ? 2899 : 0),
      async () => pageOf([], 6287, 12),
      async () => {
        calls++;
        if (calls === 1) {
          if (state === "stop") history.at(-1)!.stopReads!();
          return [];
        }
        if (state === "bad") return [""];
        throw Error("offline");
      },
    );
    await v.add(indexed(330, "remove"), "相簿分頁筆數不符。");
    history.at(-1)!.retry!();
    while (v.active) await new Promise((r) => setImmediate(r));
    assert.deepEqual(results[1].ok, ["1"]);
    assert.equal(results[1].missing.length, 329);
    assert.equal(history.at(-1)!.directCount, 329);
    assert.equal(calls, ["bad", "offline"].includes(state) ? 2 : 1);
  }
});

test("a live mixed page confirms both photo and video without per-item calls", async () => {
  const { v, reads, results } = create(
    async () => photo(),
    undefined,
    async () => ({ ...pageOf(["1"], 2), videos: ["2"] }),
  );
  await v.add(indexed(2), "delayed");
  assert.deepEqual(reads, []);
  assert.equal(results[0].ok.length, 2);
});

test("100 detached items on a short tail use one automatic live lookup each, no repeated listing", async () => {
  const p = indexed(100, "remove");
  p.fromById = new Map([["7", "33"]]);
  const calls: string[] = [];
  let pages = 0;
  const { v, results, history, waits, reads } = create(
    async () => photo(),
    undefined,
    async () => {
      pages++;
      return pageOf([], 5322, 11);
    },
    async (id) => {
      calls.push(id);
      return ["11"].filter(() => id === "7");
    },
  );
  await v.add(p, "Flickr 已接受解除，尚未核實。相簿分頁筆數不符。");
  assert.deepEqual(waits, [15000]);
  assert.deepEqual(calls, p.remaining);
  assert.equal(pages, 0);
  assert.deepEqual(reads, []);
  assert.equal(results[0].ok.length, 100);
  assert.ok(history.at(-1)?.success);
});
test("direct automatic read keeps unconfirmed items on quota, cancellation and positive membership", async () => {
  for (const state of ["quota", "stop", "present"]) {
    let calls = 0;
    const { v, history, results } = create(
      async () => photo(),
      async () => (state === "quota" ? 2899 : 0),
      undefined,
      async () => {
        calls++;
        if (state === "stop") history.at(-1)?.stopReads?.();
        return state === "present" ? ["11"] : [];
      },
    );
    await v.add(indexed(100, "remove"), "相簿分頁筆數不符。");
    assert.equal(calls, state === "quota" ? 0 : state === "stop" ? 1 : 100);
    assert.equal(history.at(-1)?.directCount, state === "stop" ? 99 : 100);
    assert.equal(results[0].ok.length, state === "stop" ? 1 : 0);
  }
});

const missingSet =
  "[flickr.photosets.getPhotos:1] Flickr 找不到相簿或目前無法讀取。";
test("removing the last 100 items confirms each actual membership once when the album is unavailable", async () => {
  const ids: string[] = [];
  let pages = 0;
  const { v, history, reads, results, waits } = create(
    async () => photo(),
    undefined,
    async () => {
      pages++;
      throw Error(missingSet);
    },
    async (id) => {
      ids.push(id);
      return id === "7" ? ["11"] : ["22"];
    },
  );
  const plan = indexed(100, "remove");
  await v.add(plan, "Flickr 已接受解除，尚未核實。" + missingSet);
  assert.equal(pages, 0);
  assert.deepEqual(waits, []);
  assert.deepEqual(reads, []);
  assert.deepEqual(ids, plan.remaining);
  assert.deepEqual(results[0].missing, ["7"]);
  assert.equal(results[0].ok.length, 99);
  assert.equal(history.at(-1)?.directCount, 1);
  history.at(-1)!.retry!();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.equal(ids.length, 101);
  assert.equal(ids.at(-1), "7");
  assert.equal(pages, 0);
});
test("background album disappearance checks both sides of moves and never infers success from a missing target", async () => {
  for (const mode of ["move", "add", "remove"]) {
    let scans = 0;
    const { v, results, reads, history } = create(
      async () => photo(),
      undefined,
      async () => {
        scans++;
        throw Error(missingSet);
      },
      async (id) => (id === "1" ? ["11", "22"] : id === "2" ? [] : ["22"]),
    );
    await v.add(indexed(3, mode), "delayed");
    assert.equal(scans, 1);
    assert.deepEqual(reads, []);
    assert.deepEqual(
      results[0].ok,
      mode === "move" ? ["3"] : mode === "remove" ? ["2", "3"] : ["1", "3"],
    );
    assert.equal(history.at(-1)?.directCount, mode === "move" ? 2 : 1);
  }
});
test("unavailable album caps automatic reads and preserves unsent, failed and unproven items", async () => {
  let calls = 0;
  const { v, history, results } = create(
    async () => photo(),
    undefined,
    async () => {
      throw Error("no pages");
    },
    async () => {
      if (++calls === 2) throw Error("offline");
      return [];
    },
  );
  await v.add(indexed(101, "remove"), missingSet);
  assert.equal(calls, 0);
  assert.equal(history.at(-1)?.directCount, 101);
  history.at(-1)!.retry!();
  while (v.active) await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
  assert.deepEqual(results[1].ok, ["1"]);
  assert.equal(results[1].missing.length, 100);
  const checked: string[] = [];
  const partial = create(
    async () => photo(),
    undefined,
    undefined,
    async (id) => {
      checked.push(id);
      return [];
    },
  );
  await partial.v.add(
    resumeRemoval(indexed(4, "remove"), {
      confirmed: ["1"],
      attempted: ["2", "3"],
    }),
    missingSet,
  );
  assert.deepEqual(checked, ["2", "3"]);
  assert.deepEqual(partial.results[0].ok, ["1", "2", "3"]);
  assert.match(partial.history.at(-1)!.text, /1 筆未送出解除/);
});
test("an unavailable target never completes a transfer that did not dispatch removal", async () => {
  const { v, results, history } = create(
    async () => photo(),
    undefined,
    undefined,
    async () => [],
  );
  await v.add(
    resumeRemoval(indexed(2, "move"), { confirmed: [], attempted: [] }),
    missingSet,
  );
  assert.deepEqual(results[0].ok, []);
  assert.match(history.at(-1)!.text, /2 筆未送出解除/);
});

test("live transfer checks use one context request per ID, retry only the conflicting ID", async () => {
  const hits: string[] = [];
  const p = indexed(3, "move");
  p.pageCounts.set("11", 2);
  p.pageCounts.set("22", 2);
  const { v, results, reads } = create(
    async () => {
      throw Error("unexpected getInfo");
    },
    undefined,
    async () => {
      throw Error("unexpected album read");
    },
    async (id) => {
      hits.push(id);
      return id === "2" && hits.length === 2 ? ["22", "11"] : ["22"];
    },
  );
  await v.add(p, "delayed");
  assert.deepEqual(hits, ["1", "2", "3", "2"]);
  assert.deepEqual(reads, []);
  assert.equal(results[0].ok.length, 3);
});
test("missing targets and malformed context lists cannot verify an addition", async () => {
  for (const sets of [[], ["22", "bad"]]) {
    const { v, results } = create(
      async () => photo("22"),
      undefined,
      undefined,
      async () => sets,
    );
    await v.add(plan(1), "");
    assert.deepEqual(results[0].missing, ["1"]);
  }
});

test("footer keeps live counts after closing the banner and clears on logout", async () => {
  const { v, history, traces, reads } = create(async () => photo("22"));
  const pending = v.add(plan(3), "");
  v.dismiss();
  await pending;
  assert.equal(history.at(-1), null);
  assert.ok(
    traces.some((t) => t?.running && t.verified === 2 && t.total === 3),
  );
  assert.equal(traces.at(-1)?.success, true);
  assert.equal(traces.at(-1)?.verified, 3);
  assert.deepEqual(reads, ["1", "2", "3"]);
  v.clear();
  assert.equal(traces.at(-1), null);
});
test("footer records waits and stops on unresolved checks without reopening the banner", async () => {
  const { v, history, traces, reads } = create(async () => photo("11"));
  const pending = v.add(plan(1), "");
  v.dismiss();
  await pending;
  assert.equal(history.at(-1), null);
  assert.ok(traces.some((t) => t?.waiting));
  const last = traces.at(-1);
  assert.ok(last?.problem && !last.running);
  assert.equal(last.verified, 0);
  assert.equal(reads.length, 3);
});
test("superseded checks cannot repopulate footer", async () => {
  const { v, traces } = create(async () => photo("22"));
  const running = v.add(plan(1), "");
  v.supersede(["1"]);
  await running;
  assert.equal(traces.at(-1), null);
});

test("move accepts every ID from a stable short target, but needs a complete source", async () => {
  const p = indexed(34, "move");
  const calls: string[] = [];
  const { v, results, reads, waits } = create(
    async () => photo(),
    undefined,
    async (album) => {
      calls.push(album);
      return album === "22" ? pageOf(p.remaining, 68) : pageOf(["99"]);
    },
  );
  await v.add(p, "delayed");
  assert.deepEqual(results, [{ ok: p.remaining, missing: [] }]);
  assert.deepEqual(calls, ["22", "11"]);
  assert.deepEqual(reads, []);
  assert.deepEqual(waits, []);
});

test("multi-source transfer rechecks just the pending source and keeps later confirmations", async () => {
  const p = indexed(4, "move");
  p.fromById = new Map([
    ["1", "11"],
    ["2", "11"],
    ["3", "33"],
    ["4", "33"],
  ]);
  const fresh: string[] = [];
  const { v, results, history } = create(
    async () => photo(),
    undefined,
    undefined,
    async (id) => {
      fresh.push(id);
      return ["22", "55"];
    },
  );
  await v.add(
    resumeRemoval(p, { attempted: ["1", "2"], confirmed: ["3", "4"] }),
    "Flickr 已接受解除，尚未核實。相簿分頁筆數不符。",
  );
  assert.deepEqual(fresh, ["1", "2"]);
  assert.equal(results[0].ok.length, 4);
  assert.equal(results[0].missing.length, 0);
  assert.ok(history.at(-1)?.success);
});

test("only a fully verified, current album job offers selection cleanup once", async () => {
  const offered: string[] = [];
  const job = (p: AlbumIntent, label: string) => ({
    ...p,
    onComplete: () => {
      offered.push(label);
    },
  });
  const { v } = create(async () => photo("22"));
  const old = v.add(job(plan(3), "old"), "");
  const next = v.add(job(plan(1), "new"), "");
  await Promise.all([old, next]);
  await v.add(
    job(
      resumeRemoval(plan(2, "move"), { confirmed: ["1"], attempted: [] }),
      "partial",
    ),
    "partial",
  );
  const bad = create(async () => photo("11"));
  await bad.v.add(job(plan(1, "move"), "failed"), "error");
  assert.deepEqual(offered, ["new"]);
});
