export type Review = {
  name: string;
  scores: number[];
  reason: string;
  advice: string;
};
export function within(date: string, start: string, end: string) {
  const stamp = date.replace(" ", "T").slice(0, 16);
  return (
    (!start && !end) ||
    (stamp.length === 16 &&
      (!start || stamp >= start) &&
      (!end || stamp <= end))
  );
}
export function score(r: Review) {
  return r.scores.reduce((a, b) => a + b, 0);
}
export function compare(a: Review, b: Review) {
  const x = a.scores,
    y = b.scores;
  return (
    score(b) - score(a) ||
    y[4] + y[5] - x[4] - x[5] ||
    y[1] - x[1] ||
    y[0] - x[0] ||
    y[7] - x[7] ||
    y[6] - x[6]
  );
}
export const batchCost = (mode: string, n: number) =>
  (mode === "remove" ? 0 : n) + (mode === "add" ? 0 : Math.ceil(n / 50));
export const split = (i: number, top: number, extra: number) =>
  i < top ? "精選" : i < top + extra ? "潛力" : "未入選";

// Local display pages are independent of Flickr's REST page size.
export const DEFAULT_PAGE_SIZE = 40;
export const FLICKR_GRID_PAGE_SIZE = 500;
export const pageCount = (count: number, size: number) =>
  Math.max(1, Math.ceil(count / size));
export function take<T>(all: T[], p: number, size = DEFAULT_PAGE_SIZE) {
  return all.slice((p - 1) * size, p * size);
}
