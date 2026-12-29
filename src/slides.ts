import type { Photo } from "./reload";
export const ratios = ["4:3", "3:2", "16:9", "21:9", "1:1"] as const;
export const defaults = {
  seconds: "3.0",
  width: "1024",
  height: "768",
  portrait: false,
  ratio: "4:3" as (typeof ratios)[number],
  locked: true,
  fullscreen: false,
  original: false,
  fit: true,
  rounds: "1",
};
export type Settings = typeof defaults;
export type Show = {
  items: Pick<Photo, "id" | "title" | "thumb" | "video">[];
  width: number;
  height: number;
  fullscreen: boolean;
  original: boolean;
  fit: boolean;
  rounds: number;
  interval: number;
};
export function resize(s: Settings, key: "width" | "height", value: string) {
  const next = { ...s, [key]: value };
  if (!s.locked || !Number(value)) return next;
  const [a, b] = s.ratio.split(":").map(Number);
  const ratio = s.portrait ? b / a : a / b;
  if (key === "width") next.height = String(Math.round(Number(value) / ratio));
  else next.width = String(Math.round(Number(value) * ratio));
  return next;
}
export function orient(s: Settings, portrait: boolean) {
  if (portrait === s.portrait) return s;
  return { ...s, portrait, width: s.height, height: s.width };
}
export function milliseconds(value: string) {
  const n = Number(value);
  return /^(?:[0-9]+(?:[.]\d)?|[.]\d)$/.test(value) && n >= 0.1 && n <= 2147483
    ? Math.round(n * 1000)
    : 0;
}
// Match the unsigned value accepted by the native window. Never turn an
// empty or malformed field into the unlimited playback sentinel.
export const maxRounds = 0xffff_ffff;
export function parseRounds(value: string): number | undefined {
  const n = Number(value);
  return /^\d+$/.test(value) && n <= maxRounds ? n : undefined;
}
const keys = new Map<string, Action>([
  ["ArrowLeft", "prev"],
  ["PageUp", "prev"],
  ["ArrowRight", "next"],
  ["PageDown", "next"],
  [" ", "pause"],
  ["Home", "first"],
  ["End", "last"],
  ["Escape", "close"],
]);
export type Action = "prev" | "next" | "pause" | "first" | "last" | "close";
export const shortcuts = (key: string): Action | undefined => keys.get(key);
export type Cursor = { index: number; paused: boolean; round: number };
export function step(
  cursor: Cursor,
  action: Action,
  count: number,
  rounds: number,
): Cursor | null {
  const { index, paused, round } = cursor;
  switch (action) {
    case "close":
      return null;
    case "pause":
      return { ...cursor, paused: !paused };
    case "first":
      return { ...cursor, index: 0 };
    case "last":
      return { ...cursor, index: count - 1 };
    case "prev":
      if (index > 0) return { ...cursor, index: index - 1 };
      if (round === 1 && rounds !== 0) return cursor;
      return { index: count - 1, paused, round: Math.max(1, round - 1) };
    case "next":
      if (index + 1 < count) return { ...cursor, index: index + 1 };
      if (rounds !== 0 && round >= rounds) return null;
      return { index: 0, paused, round: round + 1 };
  }
}

// Prefetch only to disk. The foreground can promote a pending job without
// starting a second transfer, even if the user skips across the strip.
export function preload(
  items: Pick<Photo, "id" | "video">[],
  download: (id: string) => Promise<void>,
) {
  const pending = new Set(items.filter((p) => !p.video).map((p) => p.id));
  const jobs = new Map<
    string,
    { result: Promise<boolean>; finish: (ok: boolean) => void }
  >();
  let active = 0,
    priority = "";
  function job(id: string) {
    let task = jobs.get(id);
    if (!task) {
      let finish!: (ok: boolean) => void;
      const result = new Promise<boolean>((done) => {
        finish = done;
      });
      task = { result, finish };
      jobs.set(id, task);
    }
    return task;
  }
  function pump() {
    while (active < 2 && pending.size) {
      const id = pending.has(priority)
        ? priority
        : pending.values().next().value!;
      pending.delete(id);
      const task = job(id);
      active++;
      void download(id)
        .then(
          () => task.finish(true),
          () => task.finish(false),
        )
        .finally(() => {
          active--;
          pump();
        });
    }
  }
  pump();
  return {
    load(id: string) {
      if (!pending.has(id) && !jobs.has(id)) return Promise.resolve(false);
      priority = id;
      const task = job(id);
      pump();
      return task.result;
    },
    stop() {
      for (const id of pending) jobs.get(id)?.finish(false);
      pending.clear();
    },
  };
}
