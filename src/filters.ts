import { ui } from "./i18n";
import { score, split } from "./common";
import type { Review } from "./common";

export type Subset = "all" | "selected" | "flagged" | "unscored";
export const subsetLabel = {
  all: ui.all,
  selected: ui.selected,
  flagged: ui.flagged,
  unscored: ui.unrated,
};

export function libraryView<T extends { id: string | number }>(
  base: T[],
  subset: Subset,
  selected: ReadonlySet<T["id"]>,
  flags: ReadonlySet<T["id"]>,
  reviewed?: ReadonlySet<T["id"]>,
) {
  const counts = { all: base.length, selected: 0, flagged: 0, unscored: 0 };
  const visible: T[] = [];
  for (const item of base) {
    const picked = selected.has(item.id),
      marked = flags.has(item.id),
      unrated = !!reviewed && !reviewed.has(item.id);
    if (picked) counts.selected++;
    if (marked) counts.flagged++;
    if (unrated) counts.unscored++;
    if (
      (subset === "selected" && picked) ||
      (subset === "flagged" && marked) ||
      (subset === "unscored" && unrated)
    )
      visible.push(item);
  }
  return { counts, items: subset === "all" ? base : visible };
}
export function visibleSelection<K>(
  items: readonly { id: K }[],
  selected: ReadonlySet<K>,
) {
  return new Set(items.filter((it) => selected.has(it.id)).map((it) => it.id));
}
export function toggleId<K>(current: ReadonlySet<K>, id: K) {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  return next;
}

export type ResultQuery = {
  category: "全部" | "精選" | "潛力" | "未入選";
  text: string;
  threshold: string;
  flagged: boolean;
};
export const allResults: ResultQuery = {
  category: "全部",
  text: "",
  threshold: "",
  flagged: false,
};
export function resultView(
  ranked: readonly { id: number; review: Review }[],
  photos: readonly { title: string }[],
  top: number,
  extra: number,
  flags: ReadonlySet<number>,
  query: ResultQuery,
) {
  const text = query.text.trim().toLocaleLowerCase();
  const counts = { 全部: ranked.length, 精選: 0, 潛力: 0, 未入選: 0 };
  const rows = ranked.flatMap((pick, index) => {
    const { id, review } = pick;
    const category = split(index, top, extra);
    counts[category]++;
    if (query.category !== "全部" && category !== query.category) return [];
    if (query.flagged && !flags.has(id)) return [];
    const total = score(review);
    if (total < Number(query.threshold)) return [];
    if (
      text &&
      ![photos[id].title, review.name, review.reason, review.advice].some((s) =>
        s.toLocaleLowerCase().includes(text),
      )
    )
      return [];
    return [{ pick, index, category, total }];
  });
  return {
    rows,
    counts,
    filtered:
      query.category !== "全部" || !!text || query.flagged || !!query.threshold,
  };
}
