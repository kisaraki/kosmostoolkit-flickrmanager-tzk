import type { Review } from "../../src/common";
import { initialOptions, type Options } from "../../src/browser";
import type { Subset } from "../../src/filters";

export type Pick = { id: number; review: Review };
export type Session = {
  group: string;
  range: string[];
  options: Options;
  selected: Set<number>;
  flags: Set<number>;
  subset: Subset;
  top: number;
  extra: number;
  reviews: Pick[];
  reviewCloud: boolean;
  initial: Pick[];
  pending: number[];
};
type Mark = {
  id: number;
  star: number;
  selected: boolean;
  flagged?: boolean;
  local: Review | null;
  cloud: Review | null;
  pending: boolean;
};
export type Snapshot = {
  settings: {
    group: string;
    range: string[];
    text: string;
    order: string;
    min: number;
    top: number;
    extra: number;
    reviewCloud: boolean;
    subset?: Subset;
  };
  marks: Mark[];
};
export type Saved = { data: Snapshot; skipped: number };

// Only serialise explicitly listed fields. A prior cloud result never grants permission.
export function capture(s: Session): Snapshot {
  const { group, range, top, extra, reviewCloud } = s;
  const { text, min, order, stars } = s.options;
  const marks = new Map<number, Mark>();
  function mark(id: number) {
    let m = marks.get(id);
    if (!m) {
      m = {
        id,
        star: 0,
        selected: false,
        local: null,
        cloud: null,
        pending: false,
      };
      marks.set(id, m);
    }
    return m;
  }
  // Preserve the original order of the outstanding batch, independent of later filters.
  for (const id of s.pending) mark(id).pending = true;
  for (const [id, n] of Object.entries(stars)) if (n) mark(Number(id)).star = n;
  for (const id of s.selected) mark(id).selected = true;
  for (const id of s.flags) mark(id).flagged = true;
  for (const p of s.reviews)
    mark(p.id)[reviewCloud ? "cloud" : "local"] = p.review;
  for (const p of s.initial)
    mark(p.id)[reviewCloud ? "local" : "cloud"] = p.review;
  return {
    settings: {
      group,
      range,
      text,
      order,
      min,
      top,
      extra,
      reviewCloud,
      subset: s.subset,
    },
    marks: [...marks.values()],
  };
}
export function restore(data?: Snapshot): Session {
  const local: Pick[] = [],
    cloud: Pick[] = [],
    pending: number[] = [];
  const selected = new Set<number>();
  const flags = new Set<number>();
  const stars: Record<string, number> = {};
  for (const m of data?.marks ?? []) {
    if (m.star) stars[m.id] = m.star;
    if (m.selected) selected.add(m.id);
    if (m.flagged) flags.add(m.id);
    if (m.local) local.push({ id: m.id, review: m.local });
    if (m.cloud) cloud.push({ id: m.id, review: m.cloud });
    if (m.pending) pending.push(m.id);
  }
  const settings = data?.settings;
  const reviewCloud =
    !!cloud.length && (!local.length || !!settings?.reviewCloud);
  return {
    group: settings?.group ?? "",
    range: settings?.range ?? ["", ""],
    options: settings
      ? { text: settings.text, min: settings.min, order: settings.order, stars }
      : initialOptions,
    top: settings?.top ?? 20,
    extra: settings?.extra ?? 10,
    selected,
    flags,
    subset: settings?.subset ?? "all",
    pending,
    reviewCloud,
    reviews: reviewCloud ? cloud : local,
    initial: reviewCloud ? local : cloud,
  };
}

export function outstanding(
  batch: readonly { id: number }[],
  completed: readonly Pick[],
) {
  const done = new Set(completed.map((p) => p.id));
  return batch.filter((it) => !done.has(it.id)).map((it) => it.id);
}
