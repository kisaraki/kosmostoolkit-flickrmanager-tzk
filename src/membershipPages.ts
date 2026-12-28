import type { AlbumIntent } from "./albumChecks";

// Match only the specific Flickr read failure, never code 1 from a write,
// a permission error or an empty page. The marker survives Tauri error wrapping.
export const albumUnavailable = (error: unknown) =>
  String(error).includes("[flickr.photosets.getPhotos:1]");

// A page is a live, owner-checked set of IDs, never a thumbnail or cache hit.
export type MemberPage = {
  ids: string[];
  videos: string[];
  total: number;
  pages: number;
};
// Only for browsing and deferring cache writes. Never evidence of
// membership or absence. Call after checking stable page counts and unique IDs.
export function shortAlbumTail(
  pages: number,
  total: number,
  received: number,
  lastSize: number,
) {
  return (
    // The advertised total can predate a removal by one or more pages.
    // Validate the shape of what was actually returned, not that old total.
    pages >= 1 &&
    Math.ceil(received / 500) === pages &&
    lastSize > 0 &&
    lastSize <= 500 &&
    received - lastSize === (pages - 1) * 500 &&
    received < total
  );
}

export type ReadMembers = (album: string, page: number) => Promise<MemberPage>;

// Compare scanning affected albums with live per-item verification.
// Never infer absence from the catalogue count, a truncated list or mixed pages.
export async function verifyPages(
  plan: AlbumIntent,
  pending: string[],
  read: ReadMembers,
  costPerItem: 1 | 2 = 2,
) {
  const counts = plan.pageCounts;
  if (!counts || pending.length < 2) return;
  const sources = new Map<string, string[]>();
  if (plan.mode === "move" || plan.mode === "remove") {
    for (const id of pending) {
      const source = plan.fromById?.get(id) ?? plan.from;
      if (!source) return;
      if (!sources.has(source)) sources.set(source, []);
      sources.get(source)!.push(id);
    }
  }
  const target = plan.mode !== "remove" ? plan.to : "";
  if ((!target && plan.mode !== "remove") || sources.has(target)) return;
  const albums = [...sources.keys()];
  if (target) albums.unshift(target);
  const estimate = albums.reduce(
    (n, id) => n + (counts.get(id) ?? Infinity),
    0,
  );
  let budget = pending.length * costPerItem - 1;
  if (estimate > budget) return;
  const ok = new Set(pending);
  for (const album of albums) {
    const positive = album === target;
    const ids = positive
      ? pending
      : sources.get(album)!.filter((id) => ok.has(id));
    if (!ids.length) continue;
    const wanted = new Set(ids);
    const seen = new Set<string>();
    let pages = 1,
      total: number | undefined;
    let fullPrefix = true;
    for (let page = 1; page <= pages; page++) {
      if (budget-- <= 0) throw Error("相簿頁數增加，停止本輪分頁核實。");
      const row = await read(album, page);
      const count = Math.max(1, row.pages);
      if (total !== undefined && (total !== row.total || pages !== count))
        throw Error("相簿分頁總數變動。");
      total = row.total;
      pages = count;
      counts.set(album, pages);
      // If the declared pages cannot possibly cover the reported total,
      // scanning every page still cannot establish absence.
      if (!positive && total > pages * 500)
        throw Error(
          `相簿分頁筆數不符。Flickr 回報 ${total} 筆，但 ${pages} 頁最多容納 ${pages * 500} 筆。`,
        );
      const entries = [...row.ids, ...row.videos];
      if (entries.length > 500) throw Error("相簿分頁超過 500 筆。");
      for (const id of entries) {
        if (seen.has(id)) throw Error("相簿分頁含重複項目。");
        seen.add(id);
        wanted.delete(id);
      }
      // Flickr can return a stale total in either direction.
      // Only the target can be proven from positive matches alone.
      if (
        positive &&
        !wanted.size &&
        fullPrefix &&
        page === row.pages &&
        total > 0 &&
        entries.length > 0 &&
        seen.size !== total
      )
        break;
      fullPrefix &&= entries.length === 500;
      if (seen.size > total || (page === pages && seen.size !== total))
        throw Error(
          `相簿分頁筆數不符。第 ${page} 頁累計 ${seen.size} 筆，Flickr 回報共 ${total} 筆。`,
        );
      if (positive && !wanted.size) break;
    }
    for (const id of ids) {
      const found = !wanted.has(id);
      if (found !== positive) ok.delete(id);
    }
  }
  return ok;
}
