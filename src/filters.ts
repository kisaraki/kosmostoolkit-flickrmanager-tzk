import { ui } from "./i18n";
export type Subset = "all" | "selected" | "flagged";
export const subsetLabel = {
  all: ui.all,
  selected: ui.selected,
  flagged: ui.flagged,
};

export function libraryView<T extends { id: string | number }>(
  base: T[],
  subset: Subset,
  selected: ReadonlySet<T["id"]>,
  flags: ReadonlySet<T["id"]>,
) {
  const counts = { all: base.length, selected: 0, flagged: 0 };
  const visible: T[] = [];
  for (const item of base) {
    const picked = selected.has(item.id),
      marked = flags.has(item.id);
    if (picked) counts.selected++;
    if (marked) counts.flagged++;
    if ((subset === "selected" && picked) || (subset === "flagged" && marked))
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
