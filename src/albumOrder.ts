import { ui } from "./i18n";
import { compareAlbums, isDraft, type Album } from "./albumAdmin";

export const orderModes = {
  flickr: ui.flickrWebsiteOrder,
  manual: ui.manualOrder,
  name: ui.nameAZ,
  reverse: ui.nameZA,
  newest: ui.newestFirst,
  oldest: ui.oldestFirst,
};
export type OrderMode = keyof typeof orderModes;
export type AlbumOrder =
  { mode: "manual"; ids: string[] } | { mode: Exclude<OrderMode, "manual"> };
export const orderKey = (account: string) => "tzk.albumOrder." + account;
export function readOrder(raw: string | null): AlbumOrder {
  try {
    const item = JSON.parse(raw ?? "null");
    if (
      typeof item?.mode === "string" &&
      Object.hasOwn(orderModes, item.mode)
    ) {
      if (item.mode !== "manual") return { mode: item.mode };
      if (
        Array.isArray(item.ids) &&
        item.ids.every((id: unknown) => typeof id === "string")
      )
        return { mode: "manual", ids: [...new Set<string>(item.ids)] };
    }
  } catch {
    /* An unreadable preference never blocks login. */
  }
  return { mode: "name" };
}
export function createdTime(a: Album) {
  const t = a.created;
  return t && Number.isSafeInteger(t) && t > 0 && t <= 8640000000000 ? t : 0;
}
// Sorting is a view. Preserve the original sequence for stale-write checks.
export function arrange(albums: Album[], order: AlbumOrder) {
  const copy = [...albums];
  switch (order.mode) {
    case "flickr":
      return copy;
    case "manual": {
      const rank = new Map(order.ids.map((id, i) => [id, i]));
      return copy.sort(
        (a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size),
      );
    }
    case "name":
      return copy.sort(compareAlbums);
    case "reverse":
      return copy.sort((a, b) => compareAlbums(b, a));
    default:
      return copy.sort((a, b) => {
        const x = createdTime(a),
          y = createdTime(b);
        return (
          Number(!x) - Number(!y) ||
          (order.mode === "newest" ? y - x : x - y) ||
          compareAlbums(a, b)
        );
      });
  }
}

export function moveAlbum(rows: Album[], from: number, to: number) {
  if (!rows[from] || !rows[to] || from === to) return rows;
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
export const cloudOrder = (rows: Album[]) =>
  rows.filter((a) => !isDraft(a)).map((a) => a.id);
export function sameCatalog(a: Album[], b: Album[]) {
  return (
    a.length === b.length &&
    a.every((album, i) => album.id === b[i].id && album.title === b[i].title)
  );
}
