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
