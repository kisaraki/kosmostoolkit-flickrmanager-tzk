import { test } from "node:test";
import assert from "node:assert/strict";
import { monday, rebuild, albumKey } from "./weekly";
type Host = Parameters<typeof rebuild>[1];
function setup(n = 4) {
  const records = new Map<string, unknown>();
  const all = Array.from({ length: n }, (_, i) => ({
    id: String(i),
    title: "",
    date: "",
    uploaded: "",
    thumb: "url" + i,
  }));
  const calls: string[] = [],
    downloads = new Set<string>();
  const h: Host = {
    ready: async () => {},
    status: () => {},
    version: () => "0",
    inventory: () => all,
    albums: () =>
      ["A", "B"].map((id) => ({ id, title: id, count: 2, videos: 0 })),
    page: async () => {
      throw Error("unexpected duplicate scan");
    },
    members: async (album) => {
      calls.push(album);
      return {
        ids: album === "A" ? ["0", "1"] : ["0", "2"],
        pages: 1,
        total: 2,
        videos: [],
      };
    },
    get: async <T>(k: string) => records.get(k) as T | undefined,
    put: async (k, v) => {
      records.set(k, v);
    },
    warm: async (u) => {
      downloads.add(u);
    },
    publish: async (p, sets) => {
      assert.equal(p.length, n);
      assert.ok(sets);
      assert.deepEqual(sets.get("0"), ["A", "B"]);
      assert.equal(sets.has("3"), false);
    },
  };
  return { h, all, calls, downloads, records };
}
test("weeks use local Monday across the year boundary and late first starts", () => {
  for (const day of [30, 31, 32, 33, 34, 35, 36])
    assert.equal(monday(new Date(2024, 11, day, 23, 59)), "2024-12-30");
  assert.equal(monday(new Date(2025, 0, 6)), "2025-01-06");
});
test("more than 5000 thumbnails, one rebuild per week and independent accounts", async () => {
  const { h, calls, downloads } = setup(6031);
  let active = 0,
    max = 0;
  h.warm = async (u) => {
    active++;
    max = Math.max(max, active);
    await Promise.resolve();
    downloads.add(u);
    active--;
  };
  await rebuild("2026-04-06", h);
  assert.equal(downloads.size, 6031);
  assert.equal(max, 4);
  downloads.clear();
  await rebuild("2026-04-06", h);
  assert.equal(downloads.size, 0);
  assert.deepEqual(calls, ["A", "B"]);
  const other = setup();
  await rebuild("2026-04-06", other.h);
  assert.equal(other.downloads.size, 4);
  await rebuild("2026-04-13", h);
  assert.equal(downloads.size, 6031);
  assert.deepEqual(calls, ["A", "B", "A", "B"]);
});
test("a failed page is not completed and restart reuses successful albums", async () => {
  const { h, records, calls } = setup();
  const read = h.members;
  h.members = async (a, p) =>
    a === "B"
      ? { ids: ["1", "1"], pages: 1, total: 2, videos: [] }
      : read(a, p);
  await assert.rejects(rebuild("week", h), /重複/);
  assert.equal(records.has("complete"), false);
  h.members = read;
  await rebuild("week", h);
  assert.deepEqual(calls, ["A", "B"]);
  assert.equal(records.get("complete"), "week");
});
test("independent inventory after navigation validates videos and excludes them from downloads", async () => {
  const { h, all, downloads } = setup();
  h.inventory = () => undefined;
  h.page = async (p) => [
    all.slice((p - 1) * 2, p * 2),
    5,
    2,
    p === 1 ? ["99"] : [],
  ];
  await rebuild("week", h);
  assert.equal(downloads.size, 4);
  h.page = async () => [all, 8, 1, []];
  await assert.rejects(rebuild("later", h), /筆數不符/);
});
test("lost thumbnails retry only failures and persistent errors leave the week incomplete", async () => {
  const { h, records } = setup();
  const reads: string[] = [];
  h.warm = async (u) => {
    reads.push(u);
    if (u === "url2") throw Error("offline");
  };
  await assert.rejects(rebuild("week", h), /1 張/);
  assert.deepEqual(reads, ["url0", "url1", "url2", "url3", "url2"]);
  assert.ok(!records.has("complete"));
});
test("changes during browsing and failed storage commits never mark a week complete", async () => {
  const { h, records } = setup();
  h.publish = async () => {
    throw new DOMException("quota", "QuotaExceededError");
  };
  await assert.rejects(rebuild("week", h), /quota/);
  assert.ok(!records.has("complete"));
  h.publish = async () => {
    h.version = () => "new";
  };
  await assert.rejects(rebuild("week", h), /變動/);
  assert.ok(!records.has("complete"));
});
test("short album tail leaves memberships unpublished, finishes other checkpoints and resumes just the affected album", async () => {
  const { h, calls, records } = setup();
  const statuses: string[] = [];
  let stale = true;
  h.status = (s) => statuses.push(s.text);
  h.albums = () => [
    { id: "A", title: "自動上傳", count: 502, videos: 0 },
    { id: "B", title: "B", count: 2, videos: 0 },
  ];
  h.members = async (a, n) => {
    calls.push(a + n);
    if (a === "B") return { ids: ["0", "1"], videos: [], total: 2, pages: 1 };
    return {
      ids:
        n === 1
          ? Array.from({ length: 500 }, (_, i) => String(i))
          : stale
            ? ["500"]
            : ["500", "501"],
      videos: [],
      total: stale ? 1120 : 502,
      pages: 2,
    };
  };
  let published = 0;
  h.publish = async (_, sets) => {
    published++;
    if (stale) assert.equal(sets, null);
    else assert.deepEqual(sets?.get("0"), ["A", "B"]);
  };
  await rebuild("w", h);
  assert.equal(published, 1);
  assert.equal(records.has("complete"), false);
  assert.match(statuses.at(-1)!, /下次連線/);
  stale = false;
  await rebuild("w", h);
  assert.equal(published, 2);
  assert.equal(records.get("complete"), "w");
  assert.deepEqual(calls, ["A1", "A2", "B1", "A1", "A2"]);
});

test("mixed inventory warms covers only and publishes video membership", async () => {
  const { h, all, downloads } = setup(3);
  h.inventory = () => [
    all[0],
    { ...all[1], video: true },
    { ...all[2], video: true, thumb: "" },
  ];
  h.albums = () => [{ id: "A", title: "mix", count: 1, videos: 1 }];
  h.members = async () => ({ ids: ["0"], videos: ["1"], total: 2, pages: 1 });
  h.publish = async (p, sets) => {
    assert.equal(p[1].video, true);
    assert.deepEqual(sets?.get("1"), ["A"]);
  };
  await rebuild("2026-04-06", h);
  assert.deepEqual([...downloads], ["url0", "url1"]);
});

test("an unavailable album does not discard the weekly cache or publish false empty memberships", async () => {
  const { h, records, calls } = setup();
  const original = h.members;
  h.members = async (a, n) => {
    if (a === "A") throw Error("[flickr.photosets.getPhotos:1]");
    return original(a, n);
  };
  h.publish = async (_, sets) => {
    assert.equal(sets, null);
  };
  await rebuild("w", h);
  assert.deepEqual(calls, ["B"]);
  assert.equal(records.has("complete"), false);
});

test("an edit during the weekly scan reuses unaffected pages and never repeats thumbnails", async () => {
  const { h, records, calls } = setup();
  let warmed = 0,
    version = 0;
  h.version = () => String(version);
  h.warm = async () => {
    warmed++;
  };
  const read = h.members;
  h.members = async (a, n) => {
    const page = await read(a, n);
    if (a === "B" && !version) version++;
    return page;
  };
  await rebuild("week", h);
  assert.deepEqual(calls, ["A", "B", "B"]);
  assert.equal(warmed, 4);
  assert.equal(records.get("complete"), "week");
});
test("this week's validated daily listing saves a page but a count mismatch forces a read", async () => {
  const { h, records, calls } = setup();
  records.set(albumKey("week", "A"), { ids: ["0", "1"], count: 2, videos: 0 });
  records.set(albumKey("week", "B"), { ids: ["0"], count: 1, videos: 0 });
  await rebuild("week", h);
  assert.deepEqual(calls, ["B"]);
});

test("same-size album replacement or incomplete checkpoint cannot bypass live weekly reads", async () => {
  const { h, records, calls } = setup();
  const old = h.albums();
  h.albums = () => old.map((a) => ({ ...a, updated: 10 }));
  records.set(albumKey("week", "A"), {
    ids: ["0", "1"],
    count: 2,
    videos: 0,
    updated: 9,
  });
  records.set(albumKey("week", "B"), {
    ids: ["2", "2"],
    count: 2,
    videos: 0,
    updated: 10,
  });
  await rebuild("week", h);
  assert.deepEqual(calls, ["A", "B"]);
  records.delete("complete");
  await rebuild("week", h);
  assert.deepEqual(calls, ["A", "B"]);
});

test("weekly inventory yields to a complete foreground snapshot, never splices pages", async () => {
  const { h, all } = setup();
  let requests = 0;
  h.inventory = () => (requests ? all : undefined);
  h.page = async () => {
    requests++;
    return [[{ ...all[0], id: "unrelated" }], 2, 2, []];
  };
  h.publish = async (rows) => assert.deepEqual(rows, all);
  await rebuild("week", h);
  assert.equal(requests, 1);
});

test("one inconsistent album count leaves only that checkpoint pending and publishes no partial memberships", async () => {
  const { h, records, calls } = setup();
  const read = h.members;
  h.members = async (id, n) =>
    id === "A" ? { ids: ["0"], videos: [], total: 1, pages: 1 } : read(id, n);
  let deferred = false;
  h.status = (state) => {
    deferred = !!state.deferred;
  };
  const publish = h.publish;
  h.publish = async (_, sets) => {
    assert.equal(sets, null);
  };
  await rebuild("week", h);
  assert.ok(deferred);
  assert.deepEqual(calls, ["B"]);
  assert.ok(!records.has(albumKey("week", "A")) && !records.has("complete"));
  assert.ok(records.has(albumKey("week", "B")));
  h.publish = publish;
  h.members = read;
  await rebuild("week", h);
  assert.deepEqual(calls, ["B", "A"]);
  assert.equal(records.get("complete"), "week");
});
