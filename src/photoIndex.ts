import type { Report } from "./workerProgress";
import { assetOrder, type Options } from "./browser";
import { within } from "./common";
import {
  ALL,
  UNKNOWN,
  cameraDay,
  orderedDays,
  selectDay,
  type Photo,
} from "./reload";

export type Row = Pick<Photo, "id" | "date" | "uploaded" | "title">;
export type Filter = {
  kind: "date" | "uploaded";
  range: string[];
  options: Options;
};
export type Query = Filter & {
  preferred: string;
  reset: boolean;
  rows: Row[];
  reuse: boolean;
};
export type Segment = Filter & {
  rows: Row[];
  reset: boolean;
  start: number;
  reuse: boolean;
};
export type Part = {
  examined: number;
  positions: Uint32Array;
  counts: [string, number][];
};
export type Result = {
  groups: [string, number][];
  day: string;
  positions: Uint32Array;
};

export const threadCount = (cores: number) =>
  Math.min(4, Math.max(1, Math.floor(cores || 2) - 1));

// Frames from pagination share row references. A replacement, deletion or
// reorder invalidates offsets, even for two albums with identical counts.
export function prefixLength(before: Photo[], after: Photo[]) {
  if (before === after) return before.length;
  if (before.length > after.length) return 0;
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return 0;
  return before.length;
}
export function sliceFor(
  job: Query,
  base: number,
  lane: number,
  count: number,
): Segment {
  const i = Math.floor((job.rows.length * lane) / count);
  const end = Math.floor((job.rows.length * (lane + 1)) / count);
  return {
    reuse: job.reuse,
    kind: job.kind,
    range: job.range,
    options: job.options,
    reset: job.reset,
    start: base + i,
    rows: job.rows.slice(i, end),
  };
}

type Entry = { row: Row; position: number; lower: string; day: string };
export class Partition {
  private entries: Entry[] = [];
  private ordered: Entry[] = [];
  private counts = new Map<string, number>();
  run(segment: Segment, report?: Report): Part {
    const { options, kind, range, rows, reset, start } = segment;
    if (reset) this.entries = [];
    // An unchanged query only needs to examine the appended suffix.
    if (reset || !segment.reuse) {
      this.ordered = [];
      this.counts.clear();
    }
    const first = segment.reuse ? this.entries.length : 0;
    for (let i = 0; i < rows.length; i++) {
      if ((i & 1023) === 0 && rows.length >= 1024)
        report?.("建檔", i, rows.length);
      const row = rows[i];
      this.entries.push({
        row,
        position: start + i,
        lower: row.title.toLocaleLowerCase(),
        day: cameraDay(row.date),
      });
    }
    const examined = this.entries.length - first;
    const q = options.text.trim().toLocaleLowerCase();
    const counts = this.counts;
    const matches: Entry[] = [];
    for (let i = first; i < this.entries.length; i++) {
      if (((i - first) & 1023) === 0 && examined >= 1024)
        report?.("篩選", i - first, examined);
      const e = this.entries[i];
      if (
        (q && !e.lower.includes(q)) ||
        (options.stars[e.row.id] || 0) < options.min ||
        ((range[0] || range[1]) && !within(e.row[kind], range[0], range[1]))
      )
        continue;
      counts.set(e.day, (counts.get(e.day) ?? 0) + 1);
      matches.push(e);
    }
    const compare = assetOrder(options.order, options.stars);
    if (compare && matches.length >= 1024) report?.("排序", 0, matches.length);
    if (compare) matches.sort((a, b) => compare(a.row, b.row));
    if (!this.ordered.length) this.ordered = matches;
    else if (!compare) {
      for (const e of matches) this.ordered.push(e);
    } else if (matches.length) {
      // Equal keys in the existing run always precede appended positions.
      const previous = this.ordered;
      const combined: Entry[] = [];
      let i = 0,
        j = 0;
      while (i < previous.length && j < matches.length) {
        combined.push(
          compare(previous[i].row, matches[j].row) <= 0
            ? previous[i++]
            : matches[j++],
        );
      }
      while (i < previous.length) combined.push(previous[i++]);
      while (j < matches.length) combined.push(matches[j++]);
      this.ordered = combined;
    }
    return {
      examined,
      positions: Uint32Array.from(this.ordered, (e) => e.position),
      counts: [...counts],
    };
  }
}

// Runs arrive in arbitrary order. Use the original Flickr position for all
// ties so append operations and thread counts never change the display order.
export function mergeParts(
  rows: Row[],
  parts: Part[],
  options: Options,
  report?: Report,
) {
  const counts = new Map<string, number>();
  let size = 0;
  for (const part of parts) {
    size += part.positions.length;
    for (const [day, n] of part.counts)
      counts.set(day, (counts.get(day) ?? 0) + n);
  }
  const groups = orderedDays(counts);
  const order = new Uint32Array(size);
  const compare = assetOrder(options.order, options.stars);
  const cursors = parts.map(() => 0);
  for (let k = 0; k < size; k++) {
    if ((k & 1023) === 0 && size >= 1024) report?.("合併", k, size);
    let winner = -1,
      position = -1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].positions[cursors[i]];
      if (p === undefined) continue;
      if (
        winner === -1 ||
        (compare?.(rows[p], rows[position]) || p - position) < 0
      ) {
        winner = i;
        position = p;
      }
    }
    order[k] = position;
    cursors[winner]++;
  }
  return { groups, order };
}
export function forDay(
  rows: Row[],
  merged: ReturnType<typeof mergeParts>,
  preferred: string,
): Result {
  const { groups, order } = merged;
  const day = selectDay(groups, preferred);
  const positions =
    day === ALL || !day
      ? order.slice()
      : order.filter((p) =>
          day === UNKNOWN
            ? cameraDay(rows[p].date) === UNKNOWN
            : rows[p].date.slice(0, 10) === day,
        );
  return { day, groups, positions };
}
