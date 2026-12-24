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

// The live check intentionally bypasses disk cache. Do not let the ordinary
// source picker default to an unrelated remaining album after a prior detach.
export function automaticSources(
  albums: { id: string; title: string }[],
  live: string[],
) {
  const known = albums
    .filter((a) => a.title.trim() === "自動上傳")
    .map((a) => a.id);
  if (!live.length)
    throw Error(
      "Flickr 目前未列出自動上傳相簿。無法確認歸屬，請先同步相簿清單。",
    );
  const ids = new Set(live);
  if (
    ids.size !== live.length ||
    known.length !== ids.size ||
    known.some((id) => !ids.has(id))
  )
    throw Error("自動上傳相簿 ID 已變動，請關閉視窗並同步。未改用同名相簿。");
  return ids;
}
