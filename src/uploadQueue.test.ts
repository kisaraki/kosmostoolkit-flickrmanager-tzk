import test from "node:test";
import assert from "node:assert/strict";
import { transferQueue, type TransferLane } from "./transferQueue.ts";

test("four uploads overlap, refill free slots and send each item once", async () => {
  const files = Array.from({ length: 11 }, (_, id) => ({
    id,
    name: String(id),
  }));
  let active = 0,
    peak = 0;
  const sent: number[] = [];
  const states: TransferLane[][] = [];
  assert.equal(
    await transferQueue(
      files,
      async (file) => {
        sent.push(file.id);
        peak = Math.max(peak, ++active);
        await new Promise((resolve) =>
          setTimeout(resolve, file.id === 0 ? 10 : 1),
        );
        active--;
        return true;
      },
      (lanes) => states.push(lanes),
    ),
    true,
  );
  assert.equal(peak, 4);
  assert.deepEqual(
    sent,
    files.map((f) => f.id),
  );
  assert.equal(states[3].filter((l) => l.item).length, 4);
  assert.equal(
    states.at(-1)?.reduce((n, l) => n + l.done, 0),
    11,
  );
  assert.ok(states.at(-1)?.every((l) => !l.item));
});

test("uncertain receipt stops dispatch, drains in-flight files and leaves pending items alone", async () => {
  const sent: number[] = [];
  let settled = 0;
  let last: TransferLane[] = [];
  const ok = await transferQueue(
    Array.from({ length: 8 }, (_, id) => ({ id, name: "media" })),
    async (file) => {
      sent.push(file.id);
      if (file.id === 1) return false;
      await new Promise((resolve) => setTimeout(resolve, 5));
      settled++;
      return true;
    },
    (lanes) => (last = lanes),
  );
  assert.equal(ok, false);
  assert.deepEqual(sent, [0, 1, 2, 3]);
  assert.equal(settled, 3);
  assert.ok(last[1].error);
  assert.ok(last.every((l) => !l.item));
});

test("a rejected job prevents new dispatch and the queue waits for other active jobs", async () => {
  const sent: number[] = [];
  let settled = 0;
  let last: TransferLane[] = [];
  const job = transferQueue(
    Array.from({ length: 8 }, (_, id) => ({ id, name: "image" })),
    async (file) => {
      sent.push(file.id);
      if (file.id === 1) throw Error("interrupted");
      await new Promise((resolve) => setTimeout(resolve, 15));
      settled++;
      return true;
    },
    (lanes) => (last = lanes),
  );
  await assert.rejects(job, /interrupted/);
  assert.equal(settled, 3);
  assert.deepEqual(sent, [0, 1, 2, 3]);
  assert.ok(last.every((l) => !l.item));
});

test("stopping a download drains started files and does not claim the next one", async () => {
  const sent: string[] = [];
  let last: TransferLane[] = [];
  let stopped = false;
  const result = await transferQueue(
    Array.from({ length: 7 }, (_, n) => ({ id: String(n), name: "photo" })),
    async (file) => {
      sent.push(file.id);
      await Promise.resolve();
      if (file.id === "0") stopped = true;
      return file.id === "1" ? "skip" : true;
    },
    (lanes) => (last = lanes),
    () => stopped,
  );
  assert.equal(result, false);
  assert.deepEqual(sent, ["0", "1", "2", "3"]);
  assert.ok(last.every((l) => !l.item && l.done === 1 && !l.error));
});

test("one unavailable download is counted and does not block others", async () => {
  const sent: number[] = [];
  let last: TransferLane[] = [];
  await transferQueue(
    Array.from({ length: 6 }, (_, id) => ({ id, name: "photo" })),
    async (file) => {
      sent.push(file.id);
      return file.id === 0 ? "failed" : true;
    },
    (lanes) => (last = lanes),
  );
  assert.equal(
    last.reduce((n, l) => n + l.done, 0),
    6,
  );
  assert.equal(sent.length, 6);
});
