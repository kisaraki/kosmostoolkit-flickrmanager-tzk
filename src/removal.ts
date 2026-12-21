import type { Basket } from "./basket";
import { cameraDay, type Photo } from "./reload";

export type Origins = [string, string[]][];
export function groupPicks(basket: Basket, photos: Photo[], day: string) {
  const keep = new Set(
    photos.filter((p) => cameraDay(p.date) === day).map((p) => p.id),
  );
  return new Map([...basket].filter(([id]) => keep.has(id)));
}
export function memberships(rows: Map<string, string[]>) {
  const union = new Map<string, string[]>();
  for (const [id, albums] of rows)
    for (const album of new Set(albums)) {
      const ids = union.get(album) ?? [];
      ids.push(id);
      union.set(album, ids);
    }
  return union;
}
export function matchingSources(
  rows: Map<string, string[]>,
  source: string,
  basket: Basket,
): Origins {
  const groups = new Map<string, string[]>();
  for (const [id, { source: original }] of basket) {
    const album = source === "@origins" ? original : source;
    if (!album || !rows.get(id)?.includes(album)) continue;
    const ids = groups.get(album) ?? [];
    ids.push(id);
    groups.set(album, ids);
  }
  return [...groups];
}
export function withoutPicks(basket: Basket, ids: Set<string>) {
  return new Map([...basket].filter(([id]) => !ids.has(id)));
}
