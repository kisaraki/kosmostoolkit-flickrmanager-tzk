import { DEFAULT_PAGE_SIZE } from "./common";
export type Asset = {
  video?: boolean;
  id: string | number;
  title: string;
  date: string;
  uploaded?: string;
  album?: string;
  size?: number;
  fallback?: boolean;
};
export type Options = {
  text: string;
  order: string;
  min: number;
  stars: Record<string, number>;
};
export const initialOptions: Options = {
  text: "",
  order: "natural",
  min: 0,
  stars: {},
};
const collator = new Intl.Collator("zh-Hant", {
  numeric: true,
  sensitivity: "base",
});
export function arrange<T extends Asset>(items: T[], options: Options) {
  const { text, min, order, stars } = options;
  const q = text.trim().toLocaleLowerCase();
  const result = items.filter(
    (it) =>
      (!q || it.title.toLocaleLowerCase().includes(q)) &&
      (stars[it.id] || 0) >= min,
  );
  const compare = assetOrder(order, stars);
  return compare ? result.sort(compare) : result;
}
export function assetOrder(
  order: string,
  stars: Options["stars"],
): ((a: Asset, b: Asset) => number) | undefined {
  switch (order) {
    case "name":
      return (a, b) => collator.compare(a.title, b.title);
    case "old":
      return (a, b) => a.date.localeCompare(b.date);
    case "new":
      return (a, b) => b.date.localeCompare(a.date);
    case "stars":
      return (a, b) => (stars[b.id] || 0) - (stars[a.id] || 0);
    case "size":
      return (a, b) => (b.size || 0) - (a.size || 0);
  }
}
export const pageOf = (i: number, size = DEFAULT_PAGE_SIZE) =>
  1 + Math.floor(Math.max(0, i) / size);
export function chooseIds<K extends Asset["id"]>(
  items: readonly { id: K }[],
  chosen: Set<K>,
  index: number,
  anchor: number,
  toggle = false,
  range: boolean | "toggle" = false,
) {
  const id = items[index]?.id;
  if (id === undefined) return chosen;
  const next = new Set<K>(toggle ? chosen : []);
  if (range && items[anchor]) {
    const remove = range === "toggle" && chosen.has(id);
    for (let i = Math.min(anchor, index); i <= Math.max(anchor, index); i++) {
      if (remove) next.delete(items[i].id);
      else next.add(items[i].id);
    }
  } else if (toggle && next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
export function invert<K extends Asset["id"]>(
  items: readonly { id: K }[],
  selected: Set<K>,
) {
  return new Set(items.map((x) => x.id).filter((id) => !selected.has(id)));
}

/** Prefer the two selected images, counting in display order even across pages. */
export function comparePair<K extends Asset["id"]>(
  items: readonly { id: K }[],
  selected: ReadonlySet<K>,
  focus: number,
): [number, number] | undefined {
  if (items.length < 2 || !items[focus]) return;
  let first = -1,
    second = -1;
  if (selected.size) {
    for (let i = 0; i < items.length; i++) {
      if (!selected.has(items[i].id)) continue;
      if (first < 0) first = i;
      else {
        second = i;
        break;
      }
    }
  }
  if (first < 0) first = focus;
  if (second >= 0)
    return [
      first,
      focus !== first && selected.has(items[focus].id) ? focus : second,
    ];
  if (first !== focus) return [first, focus];
  return [first, first + 1 < items.length ? first + 1 : first - 1];
}
export function comparisonStep(
  n: number,
  pin: number,
  count: number,
  step: number,
) {
  if (count < 2 || step === 0) return n;
  let next = Math.max(0, Math.min(count - 1, n + step));
  if (next === pin) next += Math.sign(step);
  return next >= 0 && next < count ? next : n;
}
export function selectionAction(
  e: Pick<
    KeyboardEvent,
    | "key"
    | "code"
    | "ctrlKey"
    | "metaKey"
    | "altKey"
    | "shiftKey"
    | "isComposing"
  >,
) {
  if (e.isComposing || e.altKey || (!e.ctrlKey && !e.metaKey)) return;
  const key = e.key.toLowerCase();
  if (key === "a" || e.code === "KeyA") return e.shiftKey ? "clear" : "all";
  if (!e.shiftKey && (key === "i" || e.code === "KeyI")) return "invert";
}
export function keepOne<K>(selected: ReadonlySet<K>, keep: K, discard: K) {
  const next = new Set(selected);
  next.delete(discard);
  next.add(keep);
  return next;
}
