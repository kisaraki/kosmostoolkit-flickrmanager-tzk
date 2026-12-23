import { test } from "node:test";
import assert from "node:assert/strict";
import { ThumbnailQueue, alternateThumbnail } from "./thumbnail";

test("use the same Flickr photo and secret at another small size", () => {
  const url = "https://live.staticflickr.com/123/45_abcd_n.jpg";
  assert.equal(alternateThumbnail(url), url.replace("_n.", "_m."));
  assert.equal(
    alternateThumbnail(url.replace("_n.", "_m.")),
    url.replace("_n.", "_s."),
  );
  for (const other of [
    url.replace("_n.", "_o."),
    url.replace("https", "http"),
    url.replace(".com/", ".com.evil/"),
    "file:///a_n.jpg",
    url.replace("/123/", "/../"),
  ])
    assert.equal(alternateThumbnail(other), undefined);
});
test("leaving a wall skips obsolete work, but keeps shared filmstrip thumbnails", async () => {
  const queue = new ThumbnailQueue(1);
  const calls: string[] = [];
  let release!: () => void;
  queue.watch("busy");
  const first = queue.run(
    "busy",
    () =>
      new Promise((resolve) => {
        release = () => resolve("ok");
      }),
  );
  const jobs = Array.from({ length: 40 }, (_, i) => {
    const key = String(i);
    const stop = queue.watch(key);
    const pending = queue
      .run(key, async () => {
        calls.push(key);
        return key;
      })
      .catch(() => null);
    if (i === 8) queue.watch(key);
    stop();
    return pending;
  });
  queue.watch("current");
  const current = queue.run("current", async () => {
    calls.push("current");
    return "ok";
  });
  release();
  await Promise.all([first, current, ...jobs]);
  assert.deepEqual(calls, ["8", "current"]);
});
test("failed downloads release their slots and never exceed the limit", async () => {
  const queue = new ThumbnailQueue(3);
  let active = 0,
    max = 0;
  const tasks = Array.from({ length: 50 }, (_, i) => {
    const key = String(i);
    queue.watch(key);
    return queue.run(key, async () => {
      max = Math.max(max, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      if (i % 2) throw Error("offline");
      return key;
    });
  });
  const results = await Promise.allSettled(tasks);
  assert.equal(max, 3);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 25);
});

test("a visible thumbnail takes the next slot before queued weekly work", async () => {
  const pool = new ThumbnailQueue(1);
  let release!: () => void;
  const order: string[] = [];
  const start = pool.run(
    "a",
    () => new Promise((resolve) => (release = () => resolve("ok"))),
    true,
  );
  const load = (name: string) => async () => {
    order.push(name);
    return name;
  };
  const background = pool.run("background", load("background"), true);
  pool.watch("wall");
  const wall = pool.run("wall", load("wall"));
  release();
  await Promise.all([start, background, wall]);
  assert.deepEqual(order, ["wall", "background"]);
});
