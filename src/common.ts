export function within(date: string, start: string, end: string) {
  const stamp = date.replace(" ", "T").slice(0, 16);
  return (
    (!start && !end) ||
    (stamp.length === 16 &&
      (!start || stamp >= start) &&
      (!end || stamp <= end))
  );
}
export const batchCost = (mode: string, n: number) =>
  (mode === "remove" ? 0 : n) + (mode === "add" ? 0 : Math.ceil(n / 50));
// Local display pages are independent of Flickr's REST page size.
export const DEFAULT_PAGE_SIZE = 40;
export const FLICKR_GRID_PAGE_SIZE = 500;
export const pageCount = (count: number, size: number) =>
  Math.max(1, Math.ceil(count / size));
export function take<T>(all: T[], p: number, size = DEFAULT_PAGE_SIZE) {
  return all.slice((p - 1) * size, p * size);
}
