import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LibraryIndex,
  emptyFrame,
  unfiled,
  type Activity,
} from "./libraryIndex";
import type { Photo, VerifiedFields } from "./reload";
const photo = (id: string, date = "2026-01-02"): Photo => ({
  id,
  date,
  title: id,
  uploaded: "",
  thumb: "",
});
const album = { id: "11", title: "trip", count: 1, videos: 0 };
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(done: () => boolean, timeout = 6000) {
  const limit = Date.now() + timeout;
  while (!done()) {
    assert.ok(Date.now() < limit, "timeout");
    await sleep(10);
  }
}
type Params = Record<string, unknown>;
function setup(
  respond: (command: string, args: Params) => unknown,
  callbacks: Partial<
    Pick<
      ConstructorParameters<typeof LibraryIndex>[0],
      "catalog" | "completeAlbum"
    >
  > = {},
) {
  const h = {
    view: emptyFrame(),
    activity: null as Activity | null,
    calls: [] as string[],
    blocked: false,
    usage: 0,
    deleted: new Set<string>(),
    waiting: new Map<string, VerifiedFields>(),
    selected: new Set<string>(),
  };
  const index = new LibraryIndex({
    blocked: () => h.blocked,
    selection: () => h.selected,
    deleted: h.deleted,
    waiting: h.waiting,
    read: async <T>(cmd: string, args: Params = {}) => {
      if (cmd === "usage") return h.usage as T;
      h.calls.push(cmd);
      return (await respond(cmd, args)) as T;
    },
    publish: (v) => (h.view = v),
    catalog: () => {},
    ...callbacks,
    status: (a) => (h.activity = a),
  });
  const idle = async () => {
    await until(() => !h.activity || !!h.activity.error);
    assert.equal(h.activity, null);
  };
  return { h, index, idle };
}
test("first page is usable before the final page, video counts validate, stale responses cannot overwrite navigation", async () => {
  let complete!: (v: unknown) => void;
  const { h, index, idle } = setup((cmd, a) => {
    if (a.album === "11") return [[photo("3")], 2, 1, ["4"]];
    return a.page === 1
      ? [[photo("1")], 2, 2, []]
      : new Promise((r) => (complete = r));
  });
  index.start([album]);
  await until(() => !!complete);
  assert.equal(h.view.loaded, 1);
  h.selected.add("1");
  index.open("11");
  complete([[photo("2")], 2, 2, []]);
  await idle();
  assert.deepEqual(h.view.photos, [photo("3")]);
  assert.equal(h.view.total, 2);
  assert.equal(h.view.src, "11");
  index.close();
});
test("warm navigation needs no network, selected IDs survive, logout clears all cache", async () => {
  let kept: unknown;
  const { index, h, idle } = setup((cmd, a) => {
    if (a.album === "11") kept = a.kept;
    return [[photo(a.album ? "3" : "1")], 1, 1, []];
  });
  index.start([album]);
  await idle();
  h.selected.add("1");
  index.open("11");
  await idle();
  assert.deepEqual(kept, ["1"]);
  index.open("");
  await idle();
  index.open("11");
  await idle();
  assert.equal(h.calls.length, 2);
  index.close();
  index.start([album]);
  await idle();
  assert.equal(h.calls.length, 3);
  index.close();
});
test("two nearby verified renames project immediately, coalesce into one read, and resist stale search data", async () => {
  const { index, h, idle } = setup(() => [[photo("1")], 1, 1, []]);
  index.start([]);
  await idle();
  for (const title of ["old", "final"]) {
    h.waiting.set("1", { title });
    index.changed({ kind: "rename", title, id: "1" });
    assert.equal(h.view.photos[0].title, title);
  }
  await idle();
  assert.deepEqual(h.calls, ["photos", "photos"]);
  assert.equal(h.view.photos[0].title, "final");
  index.close();
});
test("background rebuild leaves previous content on screen until the final page", async () => {
  let count = 0,
    resolve!: (v: unknown) => void;
  const { index, h, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [];
    if (!count++) return [[photo("1")], 1, 1, []];
    if (a.page === 1) return [[photo("2")], 2, 2, []];
    return new Promise((r) => (resolve = r));
  });
  index.start([]);
  await idle();
  index.sync([], true);
  await until(() => !!resolve);
  assert.deepEqual(h.view.photos, [photo("1")]);
  resolve([[photo("3")], 2, 2, []]);
  await idle();
  assert.deepEqual(h.view.photos, [photo("2"), photo("3")]);
  index.close();
});
test("duplicate page auto-repairs without requiring a button or resubmitting a write", async () => {
  let pass = 0;
  const { index, h, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [];
    if (a.page === 1) pass++;
    return [[photo(pass === 1 ? "1" : String(a.page))], 2, 2, []];
  });
  index.start([]);
  await idle();
  assert.equal(pass, 2);
  assert.equal(h.view.photos.length, 2);
  assert.deepEqual(h.calls, ["photos", "photos", "photos", "photos"]);
  index.close();
});
test("a group refresh only asks for that day, album count drift schedules full rebuild", async () => {
  let count = 2;
  const { index, h, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [{ ...album, count }];
    if (cmd === "reload_day") {
      assert.deepEqual(a.scope, ["1"]);
      return [[photo("1")], 1, 1, 1];
    }
    return a.page === 1
      ? [[photo("1")], count, 2, []]
      : [
          [photo("2", "2026-01-03"), ...(count === 3 ? [photo("3")] : [])],
          count,
          2,
          [],
        ];
  });
  index.open("11");
  await idle();
  index.sync(["2026-01-02"]);
  await idle();
  assert.deepEqual(h.calls, ["photos", "photos", "refresh", "reload_day"]);
  count = 3;
  index.sync(["2026-01-02"]);
  await idle();
  assert.equal(h.view.photos.length, 3);
  assert.equal(h.calls.length, 7);
  index.close();
});
test("foreground work and pause suspend virtual steps, resume reuses same scan", async () => {
  const { index, h, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [album];
    if (a.restart) {
      h.blocked = true;
      return { photos: null, status: "scan", step: 1 };
    }
    return { photos: [photo("5")], step: 2 };
  });
  index.open(unfiled);
  await until(() => h.blocked);
  index.pause();
  h.blocked = false;
  await sleep(240);
  assert.equal(h.calls.length, 2);
  index.pause();
  await idle();
  assert.equal(h.view.scan?.photos?.length, 1);
  assert.deepEqual(h.calls, ["refresh", "unfiled_step", "unfiled_step"]);
  index.close();
});
test("a failed background read keeps the existing frame and is recoverable", async () => {
  let fail = false;
  const { index, h, idle } = setup((cmd) => {
    if (fail) throw Error("offline");
    return cmd === "refresh" ? [] : [[photo("1")], 1, 1, []];
  });
  index.start([]);
  await idle();
  fail = true;
  index.sync([], true);
  await until(() => !!h.activity?.error);
  assert.equal(h.view.photos[0].id, "1");
  fail = false;
  index.sync([], true);
  await idle();
  index.close();
});
test("API reserve pauses automatic reads without blocking cached viewing", async () => {
  const { index, h } = setup(() => {
    throw Error("no remote calls expected");
  });
  h.usage = 2900;
  index.start([]);
  await until(() => !!h.activity?.text.includes("額度"));
  assert.equal(h.calls.length, 0);
  index.close();
});
test("editing metadata while paging preserves completed pages and does not restart the scan", async () => {
  let finish!: (rows: unknown) => void;
  const { index, h, idle } = setup((cmd, a) =>
    a.page === 1 ? [[photo("1")], 2, 2, []] : new Promise((r) => (finish = r)),
  );
  index.start([]);
  await until(() => !!finish);
  h.waiting.set("1", { title: "verified" });
  index.changed({ kind: "rename", id: "1", title: "verified" });
  finish([[photo("2")], 2, 2, []]);
  await idle();
  assert.equal(h.view.photos[0].title, "verified");
  assert.deepEqual(h.calls, ["photos", "photos"]);
  index.close();
});
test("a new upload in all photos automatically replaces the index after a lightweight head check", async () => {
  let uploaded = false;
  const { index, h, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [];
    if (cmd === "index_head") return [3, ["3", "1"]];
    if (a.page === 1)
      return [
        uploaded ? [photo("3"), photo("1")] : [photo("1")],
        uploaded ? 3 : 2,
        2,
        [],
      ];
    return [[photo("2")], uploaded ? 3 : 2, 2, []];
  });
  index.start([]);
  await idle();
  uploaded = true;
  index.sync(["2026-01-02"]);
  await idle();
  assert.equal(h.view.photos[0].id, "3");
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "index_head",
    "photos",
    "photos",
  ]);
  index.close();
});
test("a confirmed removal stays removed during a delayed server listing and a shared selection survives", async () => {
  const { index, h, idle } = setup((cmd) =>
    cmd === "refresh" ? [album] : [[photo("1"), photo("2")], 2, 1, []],
  );
  index.open("11");
  await idle();
  h.selected.add("1");
  index.changed({
    kind: "album",
    ids: new Set(["1", "2"]),
    leave: true,
    leaving: new Set(["1"]),
  });
  assert.deepEqual(h.view.photos, [photo("2")]);
  await idle();
  assert.deepEqual(h.view.photos, [photo("2")]);
  assert.deepEqual([...h.selected], ["1"]);
  index.close();
});
test("late verification projects against the album that is open now", async () => {
  const { index, h, idle } = setup((_cmd, a) => [
    [photo(a.album === "11" ? "1" : "2")],
    1,
    1,
    [],
  ]);
  index.open("11");
  await idle();
  index.open("22");
  await idle();
  const move = {
    mode: "move",
    ids: new Set(["1"]),
    remaining: ["1"],
    from: "11",
    to: "22",
    title: "",
    photos: [photo("1")],
  };
  index.verifiedAlbum(move, move.ids);
  assert.equal(h.view.src, "22");
  assert.deepEqual(
    h.view.photos.map((p) => p.id),
    ["2", "1"],
  );
  index.close();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const detach = {
  mode: "move",
  from: "11",
  to: "33",
  title: "新相簿",
  remaining: ["1"],
  ids: new Set(["1"]),
  photos: [photo("1")],
};
test("verified transfer waits for catalogue lag without rescanning the source or date", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let lists = 0;
  const { index, h } = setup((cmd, a) => {
    if (cmd === "refresh")
      return [
        { ...album, title: "自動上傳", count: ++lists < 3 ? 3 : 2 },
        { ...album, id: "33" },
      ];
    if (cmd === "reload_day") {
      assert.deepEqual(a.scope, ["2"]);
      return [[photo("2")], 1, 1, 1];
    }
    return a.page === 1
      ? [[photo("1"), photo("2")], 3, 2, []]
      : [[photo("3", "2026-01-03")], 3, 2, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.verifiedAlbum(detach, detach.ids);
  for (const ms of [750, 2500, 8000]) {
    t.mock.timers.tick(ms);
    await flush();
    assert.deepEqual(
      h.view.photos.map((p) => p.id),
      ["2", "3"],
    );
    assert.ok(!h.activity?.error);
  }
  assert.equal(h.activity, null);
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "refresh",
    "refresh",
  ]);
  index.close();
});
test("account-wide day search over budget never commits partial results or flags false drift", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { index, h } = setup((cmd, a) => {
    if (cmd === "refresh") return [{ ...album, count: 1 }];
    if (cmd === "reload_day")
      return [
        a.page === 1 ? [{ ...photo("2"), title: "partial" }] : [],
        3,
        3,
        1,
      ];
    return [[photo(String(a.page))], 2, 2, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.sync(["2026-01-02"]); // An explicit day refresh must still run.
  index.verifiedAlbum(detach, detach.ids);
  t.mock.timers.tick(750);
  await flush();
  assert.equal(h.activity, null);
  assert.deepEqual(h.view.photos, [photo("2")]);
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "reload_day",
    "reload_day",
  ]);
  index.close();
});
test("repeated mixed pages stop after three retries and retain verified removals until recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stale = false;
  const { index, h } = setup((cmd) => {
    if (cmd === "refresh") return [album];
    if (stale) return [[photo("1"), photo("2")], 1, 1, []];
    return [[photo("1"), photo("2")], 2, 1, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  stale = true;
  index.sync([], true); // explicit rebuild already pending
  index.verifiedAlbum(detach, detach.ids);
  for (const ms of [750, 2500, 8000, 20000]) {
    t.mock.timers.tick(ms);
    await flush();
    assert.deepEqual(h.view.photos, [photo("2")]);
  }
  assert.ok(h.activity?.pagination && h.activity.error);
  assert.match(h.activity.text, /累計 2 筆/);
  assert.equal(h.calls.filter((c) => c === "refresh").length, 1);
  stale = false;
  index.sync([], true);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.activity, null);
  assert.deepEqual(h.view.photos, [photo("2")]);
  index.close();
});
test("album changes coalesce, retain unrelated warm views and skip redundant day searches", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { index, h } = setup((cmd, a) => {
    if (cmd === "refresh") return [album, { ...album, id: "33", count: 3 }];
    return [[photo("1")], 1, 1, []];
  });
  index.start([album]);
  for (const src of ["11", ""]) {
    index.open(src);
    t.mock.timers.tick(80);
    await flush();
  }
  const change = { ...detach, mode: "add" };
  index.verifiedAlbum(change, change.ids);
  index.verifiedAlbum(change, change.ids);
  t.mock.timers.tick(750);
  await flush();
  index.open("11");
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls, ["photos", "photos", "refresh"]);
  assert.equal(h.view.photos.length, 1);
  index.close();
});
test("unconfirmed album membership does not rebuild all photos", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { index, h } = setup((cmd) =>
    cmd === "refresh" ? [album] : [[photo("1")], 1, 1, []],
  );
  index.open("");
  t.mock.timers.tick(80);
  await flush();
  index.unresolvedAlbum(detach, detach.ids);
  t.mock.timers.tick(750);
  await flush();
  assert.deepEqual(h.calls, ["photos", "refresh"]);
  index.close();
});

test("reloading a wall preserves known preview URLs only for matching IDs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let pass = 0;
  const { index, h } = setup((cmd) => {
    if (cmd === "refresh") return [album];
    return ++pass === 1
      ? [[{ ...photo("1"), thumb: "one" }], 1, 1, []]
      : [[photo("2"), { ...photo("1"), title: "updated" }], 2, 1, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.sync([], true);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.view.photos, [
    photo("2"),
    { ...photo("1"), title: "updated", thumb: "one" },
  ]);
  index.close();
});

test("incomplete Auto Upload verification cancels pending rebuild and focus never retries it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const rows = Array.from({ length: 6477 - 47 }, (_, i) =>
    photo(String(i + 1)),
  );
  const ids = new Set(rows.slice(0, 143).map((p) => p.id));
  const plan = { ...detach, mode: "remove", to: "", ids };
  const { h, index } = setup((cmd, args) => {
    if (cmd === "refresh") return [{ ...album, count: 6287, videos: 47 }];
    const current = h.calls.includes("refresh") ? rows.slice(143) : rows;
    const n = Number(args.page);
    return [
      current.slice((n - 1) * 500, n * 500),
      current.length + 47,
      13,
      n === 13 ? Array.from({ length: 47 }, (_, i) => "v" + i) : [],
    ];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  assert.equal(h.view.photos.length, 6430);
  index.sync([], true);
  index.unresolvedAlbum(plan, ids, true);
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(300000);
    index.onFocus([]);
    await flush();
  }
  assert.equal(h.calls.length, 13);
  assert.ok(h.activity?.deferred && !h.activity.rebuilding);
  assert.equal(h.view.total, 6477);
  index.verifiedAlbum(plan, ids);
  t.mock.timers.tick(750);
  await flush();
  assert.equal(h.view.total, 6334);
  assert.equal(h.view.photos.length, 6287);
  assert.equal(h.activity, null);
  assert.equal(h.calls.at(-1), "refresh");
  index.close();
});
test("uncertain membership preserves the view until an explicit sync and permits full recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let changed = false;
  const { h, index } = setup((cmd, args) => {
    if (cmd === "refresh") return [{ ...album, count: 2 }];
    return [[photo(args.page === 1 ? (changed ? "3" : "1") : "2")], 2, 2, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.unresolvedAlbum(detach, detach.ids, true);
  changed = true;
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "photos",
    "photos",
  ]);
  assert.deepEqual(
    h.view.photos.map((p) => p.id),
    ["3", "2"],
  );
  assert.equal(h.activity, null);
  index.close();
});

test("manual retry of an incomplete multi-page album does not trigger another full scan", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let drift = false;
  const { h, index } = setup((cmd, args) => {
    if (cmd === "refresh") return [{ ...album, count: 2 }];
    return [[photo(String(args.page))], drift ? 3 : 2, 2, []];
  });
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  drift = true;
  index.sync([], true);
  for (const ms of [100, 2500, 8000, 20000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "photos",
    "photos",
  ]);
  assert.equal(h.view.total, 2);
  assert.ok(h.activity?.pagination && h.activity.error);
  index.close();
});

test("Auto Upload 6334/6403 shows all 13 pages and probes the tail before a full retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const rows = Array.from({ length: 6287 }, (_, i) => photo(String(i + 1)));
  const videos = Array.from({ length: 47 }, (_, i) => "v" + i);
  const auto = { ...album, title: "自動上傳", count: 6356, videos: 47 };
  let reported = 6403;
  const { h, index } = setup((cmd, args) => {
    if (cmd === "refresh") return [auto];
    if (cmd === "member_page") {
      assert.deepEqual(args, { album: "11", page: 13 });
      return {
        ids: rows.slice(5953).map((p) => p.id),
        videos: [],
        total: reported,
        pages: 13,
      };
    }
    if (cmd === "photos") {
      const page = Number(args.page);
      const part = rows.slice(
        Math.max(0, (page - 1) * 500 - 47),
        page * 500 - 47,
      );
      return [part, reported, 13, page === 1 ? videos : []];
    }
    throw Error("unexpected " + cmd);
  });
  index.start([auto]);
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  assert.equal(h.view.loaded, 13);
  assert.equal(h.view.pages, 13);
  assert.equal(h.view.total, 6334);
  assert.equal(h.view.photos.length, 6287);
  assert.equal(h.view.photos.at(-1)?.id, "6287");
  assert.equal(h.view.gap?.reported, 6403);
  assert.equal(h.view.gap?.received, 6334);
  assert.equal(h.activity, null);
  assert.equal(index.inventory(), undefined);
  for (const ms of [2500, 8000, 20000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.equal(h.calls.length, 13);
  t.mock.timers.tick(300000);
  index.onFocus([]);
  index.onFocus([]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls.slice(13), ["refresh", "member_page"]);
  assert.equal(h.view.gap?.reported, 6403);
  assert.equal(h.activity, null);
  reported = 6334;
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.calls.filter((x) => x === "photos").length, 26);
  assert.equal(h.view.gap, undefined);
  assert.equal(h.view.photos.length, 6287);
  assert.equal(h.activity, null);
  index.close();
});
test("short tail never replaces previously known photos with an incomplete set", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rows = Array.from({ length: 504 }, (_, i) => photo(String(i)));
  let short = false;
  const { h, index } = setup((cmd, a) =>
    cmd === "refresh"
      ? [{ ...album, count: 504 }]
      : [
          a.page === 1
            ? rows.slice(0, 500)
            : rows.slice(500, short ? 502 : 504),
          504,
          2,
          [],
        ],
  );
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  short = true;
  index.sync([], true);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.view.photos.length, 504);
  assert.ok(h.view.gap?.retained);
  assert.equal(h.view.gap?.received, 502);
  assert.equal(h.activity, null);
  index.close();
});
test("short-tail handling never accepts missing earlier pages, mixed or duplicate IDs, overflows, or incomplete account inventory", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Array.from({ length: 500 }, (_, i) => photo(String(i)));
  for (const problem of [
    "prefix",
    "duplicate",
    "video",
    "empty",
    "changed",
    "excess",
    "account",
  ]) {
    const { h, index } = setup((_, a) =>
      a.page === 1
        ? [problem === "prefix" ? first.slice(1) : first, 502, 2, []]
        : [
            problem === "empty"
              ? []
              : problem === "excess"
                ? [photo("501"), photo("502"), photo("503")]
                : [photo(problem === "duplicate" ? "1" : "501")],
            problem === "changed" ? 503 : 502,
            2,
            problem === "video" ? ["1"] : [],
          ],
    );
    index.open(problem === "account" ? "" : "11");
    for (const ms of [80, 2500, 8000, 20000]) {
      t.mock.timers.tick(ms);
      await flush();
    }
    assert.ok(h.activity?.error, problem);
    assert.equal(h.view.gap, undefined);
    assert.equal(index.inventory(), undefined);
    index.close();
  }
});

test("Auto Upload 13 to 12 pages with stale 6287 total keeps selections and later recovers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const original = Array.from({ length: 6240 }, (_, i) =>
    photo(String(i + 1), i < 330 ? "2025-08-11" : "2025-08-12"),
  );
  const videos = Array.from({ length: 47 }, (_, i) => "v" + i);
  const auto = { ...album, title: "自動上傳", count: 6240, videos: 47 };
  let removed = false,
    reported = 6287;
  const { h, index } = setup((cmd, args) => {
    if (cmd === "refresh") return [auto];
    const rows = removed ? original.slice(330) : original;
    if (cmd === "member_page") {
      assert.deepEqual(args, { album: "11", page: 12 });
      return {
        ids: rows.slice(5453).map((p) => p.id),
        videos: [],
        total: reported,
        pages: 12,
      };
    }
    if (cmd === "photos") {
      const page = Number(args.page);
      return [
        rows.slice(Math.max(0, (page - 1) * 500 - 47), page * 500 - 47),
        reported,
        removed ? 12 : 13,
        page === 1 ? videos : [],
      ];
    }
    throw Error("unexpected " + cmd);
  });
  index.start([auto]);
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  const ids = new Set(original.slice(0, 330).map((p) => p.id));
  h.selected = ids;
  const removal = { ...detach, mode: "remove", to: "", ids };
  removed = true;
  index.unresolvedAlbum(removal, ids, true);
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.view.loaded, 12);
  assert.equal(h.view.pages, 12);
  assert.equal(h.view.gap?.reported, 6287);
  assert.equal(h.view.gap?.received, 5957);
  assert.ok(h.view.gap?.retained);
  assert.equal(h.view.photos.length, 6240);
  assert.equal(h.selected.size, 330);
  assert.equal(h.activity, null);
  for (const ms of [2500, 8000, 20000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.equal(h.calls.length, 26);
  t.mock.timers.tick(300000);
  index.onFocus([]);
  index.onFocus([]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls.slice(26), ["refresh", "member_page"]);
  assert.equal(h.activity, null);
  index.verifiedAlbum(removal, ids);
  t.mock.timers.tick(750);
  await flush();
  assert.equal(h.view.photos.length, 5910);
  assert.equal(h.view.total, 5957);
  assert.equal(h.activity, null);
  assert.ok(h.view.gap && !h.view.gap.retained);
  reported = 5957;
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.view.gap, undefined);
  assert.equal(h.activity, null);
  assert.equal(h.view.photos.length, 5910);
  index.close();
});

test("cold start uses actual pages, including full last pages, single pages and reductions beyond one page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [size, total] of [
    [5957, 6287],
    [500, 830],
    [499, 829],
    [1000, 2001],
    [501, 1550],
  ]) {
    const rows = Array.from({ length: size }, (_, i) => photo(String(i + 1)));
    const pages = Math.ceil(size / 500);
    const { h, index } = setup((_, a) => [
      rows.slice((Number(a.page) - 1) * 500, Number(a.page) * 500),
      total,
      pages,
      [],
    ]);
    index.open("11");
    t.mock.timers.tick(80);
    await flush();
    assert.equal(h.view.gap?.received, size);
    assert.equal(h.view.photos.length, size);
    assert.equal(h.view.total, size);
    assert.equal(h.view.loaded, pages);
    assert.equal(h.activity, null);
    index.close();
  }
});

test("ordered mixed rows count once and match the album catalogue on sync", async () => {
  const entries = [
    photo("1", "2026-01-03"),
    { ...photo("2"), video: true, album: undefined },
  ];
  const mixed = { ...album, videos: 1 };
  const { h, index, idle } = setup((cmd, a) => {
    if (cmd === "refresh") return [mixed];
    if (cmd === "reload_day") {
      assert.deepEqual(a.scope, ["2"]);
      return [[entries[1]], 1, 1, 1];
    }
    return [[entries[a.page === 1 ? 0 : 1]], 2, 2, []];
  });
  index.start([mixed]);
  await idle();
  index.open("11");
  await idle();
  assert.equal(h.view.total, 2);
  assert.deepEqual(h.view.photos, entries);
  h.calls.length = 0;
  index.sync(["2026-01-02"]);
  await idle();
  assert.deepEqual(h.calls, ["refresh", "reload_day"]);
  assert.deepEqual(h.view.photos, entries);
  index.close();
});

test("53,058 items share one full account inventory with weekly work and warm navigation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1800000000000 });
  const all = Array.from({ length: 53058 }, (_, i) => ({
    ...photo(String(i)),
    video: i < 47,
  }));
  const { h, index } = setup((cmd, a) => {
    if (cmd === "refresh") return [album];
    if (cmd === "index_head")
      return [all.length, all.slice(0, 500).map((p) => p.id)];
    if (a.album) return [[photo("1")], 1, 1, []];
    const n = Number(a.page);
    return [all.slice((n - 1) * 500, n * 500), all.length, 107, []];
  });
  const tick = async (ms = 80) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  index.start([album]);
  await tick();
  assert.equal(h.calls.length, 107);
  h.calls = [];
  index.open("11");
  await tick();
  assert.equal(index.inventory()?.length, all.length);
  index.open("");
  await tick();
  assert.equal(h.view.photos.length, all.length);
  assert.deepEqual(h.calls, ["photos"]);
  index.open("11");
  await tick();
  await tick(130000);
  h.calls = [];
  index.open("");
  await tick();
  assert.deepEqual(h.calls, ["refresh", "index_head"]);
  assert.equal(h.view.photos.length, 53058);
  h.calls = [];
  index.restored(new Set(["1"]), new Set(), false);
  await tick(800);
  assert.deepEqual(h.calls, []);
  index.restored(new Set(["1"]), new Set(["11"]), false);
  await tick(800);
  assert.deepEqual(h.calls, ["refresh"]);
  h.deleted.add("1");
  index.changed({ kind: "delete", id: "1" });
  await tick(800);
  assert.deepEqual(h.calls, ["refresh", "refresh"]);
  assert.equal(index.inventory()?.length, 53057);
  index.close();
  assert.equal(index.inventory(), undefined);
});
test("album edits while indexing finish remaining account pages once, then refresh catalogue", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (rows: unknown) => void;
  const { h, index } = setup((cmd, a) =>
    cmd === "refresh"
      ? [album]
      : a.page === 1
        ? [[photo("1")], 2, 2, []]
        : new Promise((r) => (finish = r)),
  );
  index.start([album]);
  t.mock.timers.tick(80);
  await flush();
  index.verifiedAlbum(detach, detach.ids);
  finish([[photo("2")], 2, 2, []]);
  await flush();
  t.mock.timers.tick(750);
  await flush();
  assert.deepEqual(h.calls, ["photos", "photos", "refresh"]);
  assert.equal(h.view.photos.length, 2);
  index.close();
});
test("adding even to Auto Upload immediately removes the item from the unfiled view", async () => {
  const { index, h, idle } = setup((cmd) =>
    cmd === "refresh"
      ? [{ ...album, title: "自動上傳" }]
      : {
          photos: [photo("1"), { ...photo("2"), video: true }],
          step: 1,
          status: "",
        },
  );
  index.open(unfiled);
  await idle();
  const ids = new Set(["2"]);
  index.verifiedAlbum(
    {
      mode: "add",
      from: "",
      to: album.id,
      title: "自動上傳",
      ids,
      remaining: [],
    },
    ids,
  );
  assert.deepEqual(
    h.view.photos.map((p) => p.id),
    ["1"],
  );
  index.close();
});
test("manual pending refresh reads membership again even when the remote album totals are unchanged", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let remote = [photo("1")];
  const { h, index } = setup((cmd, a) => {
    if (cmd === "refresh") return [album];
    if (cmd === "unfiled_step") return { photos: remote, status: "", step: 1 };
    if (cmd === "reload_day") return [[photo("1")], 1, 1, 1];
    throw Error(cmd);
  });
  index.open(unfiled);
  t.mock.timers.tick(80);
  await flush();
  remote = [{ ...photo("2", "2026-02-03"), video: true }];
  index.sync(["2026-01-02"]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.view.photos, remote);
  assert.deepEqual(h.calls, [
    "refresh",
    "unfiled_step",
    "refresh",
    "unfiled_step",
  ]);
  index.close();
});
test("a different device can swap auto upload members without changing either media count", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let updated = 1;
  const current = () => ({ ...album, title: "自動上傳", count: 2, updated });
  const { h, index } = setup((cmd, a) => {
    if (cmd === "refresh") return [current()];
    if (cmd === "reload_day") return [[photo("1")], 1, 1, 1];
    return [
      [a.page === 1 ? photo("1") : photo(String(updated + 1), "2025-10-06")],
      2,
      2,
      [],
    ];
  });
  index.start([current()]);
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  updated++;
  index.sync(["2026-01-02"]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(
    h.view.photos.map((p) => p.id),
    ["1", "3"],
  );
  index.close();
});

test("a second client sees a new unassigned upload without scanning unchanged photosets on every focus", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  let cloud = [photo("1")];
  const { h, index } = setup((cmd) => {
    if (cmd === "photos") return [cloud, cloud.length, 1, []];
    if (cmd === "refresh") return [album];
    if (cmd === "index_head") return [cloud.length, cloud.map((p) => p.id)];
    if (cmd === "unfiled_step") return { photos: cloud, step: 1, status: "" };
    throw Error(cmd);
  });
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  index.start([album]);
  await tick(80);
  index.open(unfiled);
  await tick(80);
  h.calls = [];
  const focus = async () => {
    index.onFocus([]);
    index.onFocus([]);
    await tick(100);
  };
  await focus();
  assert.deepEqual(h.calls, []);
  await tick(30000);
  await focus();
  assert.deepEqual(h.calls, ["refresh", "index_head"]);
  h.calls = [];
  cloud = [photo("2"), ...cloud];
  await tick(30000);
  await focus();
  assert.deepEqual(h.calls, ["refresh", "index_head", "unfiled_step"]);
  assert.deepEqual(h.view.photos, cloud);
  assert.equal(index.inventory(), undefined);
  h.calls = [];
  await tick(30000);
  await focus();
  assert.deepEqual(h.calls, ["refresh", "index_head"]);
  index.close();
});
test("a warm virtual view picks up an external album change and keeps the previous result when a page is offline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  let stamp = 1,
    fail = false;
  const { h, index } = setup((cmd) => {
    if (cmd === "refresh") return [{ ...album, updated: stamp }];
    if (cmd === "photos") return [[photo("1")], 1, 1, []];
    if (cmd === "unfiled_step") {
      if (fail) throw Error("offline");
      return { photos: [photo(String(stamp))], step: 1, status: "" };
    }
    throw Error(cmd);
  });
  const open = async (id: string) => {
    index.open(id);
    t.mock.timers.tick(80);
    await flush();
  };
  await open(unfiled);
  await open("");
  stamp++;
  t.mock.timers.tick(31000);
  await open(unfiled);
  assert.equal(h.view.photos[0].id, "2");
  assert.equal(h.activity, null);
  stamp++;
  fail = true;
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.equal((h.activity as Activity | null)?.error, true);
  assert.equal(h.view.photos[0].id, "2");
  index.close();
});

test("cancelling an unfinished album navigation cannot permanently block virtual refresh", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  let id = "1";
  const { h, index } = setup((cmd) =>
    cmd === "refresh" ? [album] : { photos: [photo(id)], step: 1, status: "" },
  );
  index.open(unfiled);
  t.mock.timers.tick(80);
  await flush();
  index.open("11");
  index.open(unfiled);
  id = "2";
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(h.view.photos[0].id, id);
  index.close();
});
test("an account refresh invalidates a warm unfiled list when another device uploads outside every album", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  let remote = [photo("1")];
  const { h, index } = setup((cmd) => {
    if (cmd === "refresh") return [album];
    if (cmd === "photos") return [remote, remote.length, 1, []];
    if (cmd === "unfiled_step") return { photos: remote, step: 1, status: "" };
    throw Error(cmd);
  });
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  index.start([album]);
  await tick(80);
  index.open(unfiled);
  await tick(80);
  index.open("");
  remote = [photo("2"), ...remote];
  index.sync([]);
  await tick(100);
  index.open(unfiled);
  await tick(80);
  assert.deepEqual(h.view.photos, remote);
  index.close();
});

const drift = "相簿總數變動，請重新整理";
const walk = { ...album, id: "22", title: "walk" };
test("a broken catalogue never blocks browsing known album IDs or repeats on each click", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let broken = true;
  const { index, h } = setup((cmd, a) => {
    if (cmd === "refresh") {
      if (broken) throw drift;
      return [album, walk];
    }
    return [[photo(String(a.album || "9"))], 1, 1, []];
  });
  const tick = async (ms = 100) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  index.start([album, walk]);
  await tick();
  index.sync([]);
  await tick();
  for (const ms of [2500, 8000, 20000]) await tick(ms);
  assert.match(h.activity?.text ?? "", /相簿總數變動/);
  h.calls = [];
  for (const id of ["11", "22", "11", ""]) {
    index.open(id);
    await tick();
    assert.deepEqual(h.view.photos, [photo(id || "9")]);
    assert.equal(h.activity, null);
  }
  assert.deepEqual(h.calls, ["photos", "photos"]);
  broken = false;
  index.sync([]);
  await tick();
  assert.equal(h.activity, null);
  assert.deepEqual(h.calls.slice(2), ["refresh", "photos"]);
  index.close();
});
test("a late failed catalogue from pending photos cannot block the next album", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail!: (e: string) => void;
  const { h, index } = setup((cmd, a) =>
    cmd === "refresh"
      ? new Promise((_, reject) => {
          fail = reject;
        })
      : [[photo(String(a.album))], 1, 1, []],
  );
  index.start([album, walk]);
  index.open(unfiled);
  t.mock.timers.tick(80);
  await flush();
  index.open("22");
  fail(drift);
  t.mock.timers.tick(80);
  await flush();
  assert.deepEqual(h.calls, ["refresh", "photos"]);
  assert.deepEqual(h.view.photos, [photo("22")]);
  assert.equal(h.activity, null);
  index.close();
});
test("catalogue drift does not turn a live album sync into a photo retry loop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { h, index } = setup((cmd) => {
    if (cmd === "refresh") throw Error(drift);
    return [[photo(String(h.calls.length))], 1, 1, []];
  });
  index.start([album]);
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.sync([]);
  for (const ms of [100, 2500, 8000, 20000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.deepEqual(h.calls, ["photos", "refresh", "photos"]);
  assert.deepEqual(h.view.photos, [photo("3")]);
  assert.ok(h.activity?.error && !h.activity.rebuilding);
  index.open(unfiled);
  t.mock.timers.tick(80);
  await flush();
  assert.equal(h.calls.at(-1), "refresh");
  assert.ok(h.activity?.error);
  assert.equal(h.view.loaded, 0);
  index.close();
});
test("navigation prioritises the new album but still settles a pending membership edit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { h, index } = setup((cmd, a) =>
    cmd === "refresh"
      ? [album, walk]
      : [[photo(String(a.album || "1"))], 1, 1, []],
  );
  index.start([album, walk]);
  t.mock.timers.tick(80);
  await flush();
  index.verifiedAlbum(detach, detach.ids);
  index.open("22");
  t.mock.timers.tick(80);
  await flush();
  assert.deepEqual(h.view.photos, [photo("22")]);
  t.mock.timers.tick(750);
  await flush();
  assert.deepEqual(h.calls, ["photos", "photos", "refresh"]);
  assert.equal(h.activity, null);
  index.close();
});

test("a catalogue error during a full album rebuild does not require repeating the rebuild", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stale = true;
  const { h, index } = setup((cmd, a) => {
    if (cmd === "refresh") {
      if (stale) throw "相簿分頁重複，第 2 頁含重複的相簿。";
      return [{ ...album, count: 2 }];
    }
    return [[photo(String(a.page))], 2, 2, []];
  });
  index.start([{ ...album, count: 2 }]);
  index.open("11");
  t.mock.timers.tick(80);
  await flush();
  index.sync([], true);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls, [
    "photos",
    "photos",
    "refresh",
    "photos",
    "photos",
  ]);
  assert.ok(h.activity?.catalog);
  stale = false;
  index.sync([]);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(h.calls.slice(5), ["refresh"]);
  assert.equal(h.activity, null);
  index.close();
});

test("a provisional login displays known albums, never persists a partial list and recovers without reindexing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stale = true;
  const lists: string[][] = [];
  const checkpoints: string[] = [];
  const { h, index } = setup(
    (cmd, args) => {
      if (cmd === "refresh") {
        if (stale) throw "相簿總數變動，Flickr 回報 743 本，實收 742 本。";
        return [album, walk];
      }
      return [[photo(String(args.album || "1"))], 1, 1, []];
    },
    {
      catalog: (rows) => lists.push(rows.map((r) => r.id)),
      completeAlbum: (a) => checkpoints.push(a.id),
    },
  );
  const tick = async (ms = 100) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  index.start([album], true);
  await tick();
  assert.deepEqual(h.view.photos, [photo("1")]);
  index.open("11");
  await tick();
  assert.deepEqual(h.view.photos, [photo("11")]);
  assert.deepEqual(checkpoints, []);
  assert.deepEqual(lists, []);
  await tick(30000);
  assert.deepEqual(h.calls, ["photos", "photos", "refresh"]);
  assert.deepEqual(h.view.photos, [photo("11")]);
  await tick(120000);
  assert.equal(h.calls.length, 3);
  stale = false;
  index.retryCatalog();
  await tick();
  assert.deepEqual(lists, [["11", "22"]]);
  assert.deepEqual(h.calls, ["photos", "photos", "refresh", "refresh"]);
  assert.equal(h.activity, null);
  index.open("22");
  await tick();
  assert.deepEqual(checkpoints, ["22"]);
  index.close();
});
test("provisional catalogue check is cancelled by logout and cannot run on the next account", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { h, index } = setup(() => [[photo("1")], 1, 1, []]);
  index.start([album], true);
  t.mock.timers.tick(80);
  await flush();
  index.close();
  index.start([walk]);
  t.mock.timers.tick(80);
  await flush();
  t.mock.timers.tick(60000);
  await flush();
  assert.deepEqual(h.calls, ["photos", "photos"]);
  index.close();
});

test("the single login recheck yields to paging and refreshes only the catalogue", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (result: unknown) => void;
  const lists: string[][] = [];
  const { index, h } = setup(
    (cmd, args) => {
      if (cmd === "refresh") return [album, walk];
      if (args.page === 1) return [[photo("1")], 2, 2, []];
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    { catalog: (list) => lists.push(list.map((r) => r.id)) },
  );
  index.start([album], true);
  t.mock.timers.tick(80);
  await flush();
  t.mock.timers.tick(30000);
  await flush();
  assert.deepEqual(h.calls, ["photos", "photos"]);
  finish([[photo("2")], 2, 2, []]);
  await flush();
  t.mock.timers.tick(750);
  await flush();
  assert.deepEqual(lists, [["11", "22"]]);
  assert.deepEqual(h.view.photos, [photo("1"), photo("2")]);
  assert.deepEqual(h.calls, ["photos", "photos", "refresh"]);
  index.close();
});

test("verified album order updates the catalogue without downloading or losing the selected group", async () => {
  const other = { ...album, id: "22" };
  let ids: string[] = [];
  const { index, h, idle } = setup(() => [[photo("1")], 1, 1, []], {
    catalog: (list) => {
      ids = list.map((a) => a.id);
    },
  });
  index.start([album, other]);
  await idle();
  index.open("11");
  await idle();
  h.selected.add("1");
  const calls = h.calls.length;
  index.acceptOrder([other, album]);
  await idle();
  assert.deepEqual(ids, ["22", "11"]);
  assert.deepEqual(h.view.photos, [photo("1")]);
  assert.equal(h.view.src, "11");
  assert.ok(h.selected.has("1"));
  assert.equal(h.calls.length, calls);
  index.open("");
  await idle();
  index.open("11");
  await idle();
  assert.equal(h.calls.length, calls);
  index.close();
});

test("one upload batch refreshes the account head and rebuilds only the unfiled view, preserving selection", async () => {
  const { index, h, idle } = setup((command, args) => {
    if (command === "refresh") return [album];
    if (command === "photos") return [[photo("1")], 1, 1, []];
    if (command === "index_head") return [3, ["3", "2", "1"]];
    if (command === "unfiled_step") {
      assert.equal(args.restart, true);
      return {
        photos: [photo("2"), { ...photo("3"), video: true }],
        step: 1,
        status: "",
      };
    }
    throw Error(command);
  });
  index.start([album]);
  await idle();
  h.selected.add("1");
  h.calls.length = 0;
  index.afterUpload();
  await idle();
  assert.deepEqual(h.calls, ["refresh", "index_head", "unfiled_step"]);
  assert.deepEqual(
    h.view.photos.map((p) => p.id),
    ["2", "3"],
  );
  assert.equal(h.view.src, unfiled);
  assert.equal(index.inventory(), undefined);
  assert.deepEqual([...h.selected], ["1"]);
  index.close();
});
