import { WorkerProgress, throttleSteps, type Step } from "./workerProgress";
import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, initialOptions } from "./browser";
import { within } from "./common";
import {
  ALL,
  UNKNOWN,
  cameraDay,
  groupDays,
  selectDay,
  type Photo,
} from "./reload";
import {
  Partition,
  mergeParts,
  forDay,
  sliceFor,
  threadCount,
  prefixLength,
  type Query,
} from "./photoIndex";

function photos(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    title: ["雪", "a", "盛夏", "A"][i % 4] + (i % 33),
    date:
      i % 71 === 0
        ? ""
        : i % 125 === 0
          ? "2024-02-30"
          : "2024-03-0" + (1 + (i % 5)) + " 12:30:00",
    uploaded: "2024-04-0" + (1 + (i % 4)) + " 15:20:00",
    thumb: "",
  }));
}
function verify(
  rows: Photo[],
  q: Query,
  merged: ReturnType<typeof mergeParts>,
) {
  const sorted = arrange(
    rows.filter((p) => within(p[q.kind], q.range[0], q.range[1])),
    q.options,
  );
  const groups = groupDays(sorted);
  for (const preferred of [ALL, UNKNOWN, "", "2024-03-02", "2024-03-06"]) {
    const day = selectDay(groups, preferred);
    const result = forDay(rows, merged, preferred);
    assert.deepEqual(result.groups, groups);
    assert.equal(result.day, day);
    const filtered =
      day && day !== ALL
        ? sorted.filter((p) => cameraDay(p.date) === day)
        : sorted;
    assert.deepEqual(
      Array.from(result.positions, (i) => rows[i].id),
      filtered.map((p) => p.id),
    );
  }
}
const query: Query = {
  preferred: ALL,
  kind: "date",
  range: ["", ""],
  rows: [],
  reset: true,
  reuse: false,
  options: initialOptions,
};
test("hardware based thread count leaves capacity for UI and never exceeds four", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 8, 32].map(threadCount),
    [1, 1, 1, 2, 3, 4, 4],
  );
});
test("incremental indexing detects replacement, reorder, and shrink", () => {
  const rows = photos(1000);
  assert.equal(prefixLength(rows.slice(0, 500), rows), 500);
  assert.equal(prefixLength(rows, rows.slice(0, 500)), 0);
  assert.equal(prefixLength(rows, rows.slice().reverse()), 0);
  assert.equal(
    prefixLength(rows, [...rows.slice(0, 999), { ...rows[999], title: "new" }]),
    0,
  );
});
for (const order of ["natural", "name", "new", "old", "stars"]) {
  test(
    "stable " +
      order +
      " ordering and day counts across parallel shards, append and filter changes",
    () => {
      const rows = photos(2063);
      const stars = Object.fromEntries(rows.map((r, i) => [r.id, i % 6]));
      const lanes = Array.from({ length: 4 }, () => new Partition());
      for (const [base, end] of [
        [0, 501],
        [501, 2063],
        [2063, 2063],
        [0, 1171],
      ]) {
        const filter = base === end;
        const q: Query = {
          ...query,
          kind: filter ? "uploaded" : "date",
          range: filter ? ["2024-04-02T00:00", "2024-04-04T15:20"] : ["", ""],
          options: {
            text: filter ? " a " : "",
            min: filter ? 2 : 0,
            order,
            stars,
          },
          reuse: base === 501,
          reset: !base,
          rows: rows.slice(base, end),
        };
        const parts = lanes
          .map((lane, i) => lane.run(sliceFor(q, base, i, lanes.length)))
          .reverse();
        verify(rows.slice(0, end), q, mergeParts(rows, parts, q.options));
      }
    },
  );
}
test("50,000 rows keep exact positions, including noncontiguous dates and invalid timestamps", () => {
  const rows = photos(50000);
  const q = { ...query, rows, options: { ...initialOptions, order: "new" } };
  const parts = Array.from({ length: 4 }, (_, i) =>
    new Partition().run(sliceFor(q, 0, i, 4)),
  );
  verify(rows, q, mergeParts(rows, parts, q.options));
});
test("no matches, no stale counts or indexes", () => {
  const rows = photos(850);
  const q = {
    ...query,
    rows,
    options: { ...initialOptions, text: "no match" },
  };
  const parts = [new Partition().run(sliceFor(q, 0, 0, 1))];
  verify(rows, q, mergeParts(rows, parts, q.options));
});

test("each lane reports its own work for full, incremental and filtered indexes", () => {
  const slots = Array.from({ length: 4 }, () => new Partition());
  const all = photos(17003);
  const start = { ...query, rows: all.slice(0, 17000) };
  const reports: Step[] = [];
  const report = (phase: Step["phase"], done: number, total: number) =>
    reports.push({ phase, done, total });
  const parts = slots.map((p, i) => p.run(sliceFor(start, 0, i, 4), report));
  assert.deepEqual(
    parts.map((p) => p.examined),
    [4250, 4250, 4250, 4250],
  );
  const merged = mergeParts(start.rows, parts, start.options, report);
  assert.equal(merged.order.length, 17000);
  for (const phase of ["建檔", "篩選", "合併"])
    assert.ok(
      reports.some((r) => r.phase === phase && r.done > 0 && r.done < r.total),
      phase,
    );
  const extra = { ...start, rows: all.slice(17000), reset: false, reuse: true };
  assert.deepEqual(
    slots.map((p, i) => p.run(sliceFor(extra, 17000, i, 4)).examined),
    [0, 1, 1, 1],
  );
  const filter = {
    ...extra,
    rows: [],
    reuse: false,
    options: { ...query.options, text: "xyz" },
  };
  const filtered = slots.map((p, i) => p.run(sliceFor(filter, 17003, i, 4)));
  assert.ok(filtered.every((p) => p.positions.length === 0));
  assert.equal(
    filtered.reduce((n, p) => n + p.examined, 0),
    all.length,
  );
});
test("rapid worker messages are throttled and snapshots stay local to a single view", () => {
  const p = new WorkerProgress();
  let now = 0;
  const reports: Step[] = [];
  const tick = throttleSteps(
    (step) => {
      reports.push(step);
      p.report({ ...step, lane: 1 });
    },
    () => now,
  );
  p.start(4, false);
  for (; now <= 300; now++) tick("篩選", now, 500);
  assert.equal(reports.length, 6);
  assert.equal(p.snapshot().lanes[1]?.done, 300);
  assert.equal(p.snapshot().lanes[0]?.done, 0);
  p.report({ lane: 1, phase: "完成", done: 500, total: 500 });
  p.finish(175, 500);
  assert.equal(p.snapshot().visible, 175);
  p.report({ lane: 1, phase: "篩選", done: 100, total: 500 });
  assert.equal(p.snapshot().lanes[1]?.phase, "完成");
  p.start(4, true);
  assert.deepEqual(
    p.snapshot().lanes.map((v) => v?.phase),
    ["分群", undefined, undefined, undefined],
  );
  p.reset("timeout");
  assert.equal(p.snapshot().failure, "timeout");
  p.reset();
  assert.equal(p.snapshot().lanes.length, 0);
  assert.equal(p.snapshot().failure, undefined);
});
