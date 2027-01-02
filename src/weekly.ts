import { ui } from "./i18n";
import type { Photo } from "./reload";
import type { Album } from "./albumAdmin";
import {
  albumUnavailable,
  shortAlbumTail,
  type MemberPage,
} from "./membershipPages";

// Calendar arithmetic in local time, including year boundaries and DST.
export function monday(date = new Date()) {
  const d = new Date(date);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}
export type Inventory = [Photo[], number, number, string[]];
export type CacheStatus = {
  text: string;
  error?: boolean;
  done?: boolean;
  deferred?: boolean;
  waiting?: boolean;
};
type Host = {
  ready: (api: boolean) => Promise<void>;
  status: (v: CacheStatus) => void;
  inventory: () => Photo[] | undefined;
  albums: () => Album[];
  version: () => string;
  page: (n: number) => Promise<Inventory>;
  members: (album: string, n: number) => Promise<MemberPage>;
  warm: (url: string) => Promise<void>;
  get: <T>(key: string) => Promise<T | undefined>;
  put: (key: string, value: unknown) => Promise<void>;
  publish: (
    photos: Photo[],
    sets: Map<string, string[]> | null,
    version: string,
  ) => Promise<void>;
};
class ShortTail extends Error {}
async function collect<T extends { id: string }>(
  read: (
    n: number,
  ) => Promise<[T[], number, number, string[]] | { complete: T[] }>,
) {
  const rows: T[] = [];
  const seen = new Set<string>();
  let total: number | undefined,
    pages = 1;
  let fullPrefix = true;
  for (let n = 1; n <= pages; n++) {
    const response = await read(n);
    if ("complete" in response) return response.complete;
    const [part, size, count, videos] = response;
    if (total !== undefined && (total !== size || pages !== Math.max(1, count)))
      throw Error("清單分頁已變動");
    total = size;
    pages = Math.max(1, count);
    for (const id of [...part.map((p) => p.id), ...videos]) {
      if (seen.has(id)) throw Error("分頁出現重複項目");
      seen.add(id);
    }
    const length = part.length + videos.length;
    if (n < pages && length !== 500) fullPrefix = false;
    if (
      n === pages &&
      fullPrefix &&
      shortAlbumTail(pages, size, seen.size, length)
    )
      throw new ShortTail("清單分頁筆數不符");
    rows.push(...part);
  }
  if (seen.size !== total) throw Error("清單分頁筆數不符");
  return rows;
}

// Stable per-album keys let daily listings and weekly scans share pages.
export function albumKey(week: string, id: string) {
  return JSON.stringify(["members-v3", week, id]);
}
export type Checkpoint = {
  ids: string[];
  count: number;
  videos: number | null;
  updated?: number | null;
};
export function matchingCheckpoint(
  album: Album,
  saved?: Checkpoint,
): saved is Checkpoint {
  return (
    !!saved &&
    Array.isArray(saved.ids) &&
    saved.count === album.count &&
    (saved.updated ?? null) === (album.updated ?? null) &&
    saved.videos === album.videos &&
    (album.videos == null || saved.ids.length === album.count + album.videos) &&
    saved.ids.every((id) => typeof id === "string" && /^\d{1,31}$/.test(id)) &&
    new Set(saved.ids).size === saved.ids.length
  );
}
export async function rebuild(week: string, h: Host) {
  if ((await h.get<string>("complete")) === week) {
    h.status({ done: true, text: ui.weeklyCacheCompleted });
    return;
  }
  await h.ready(false);
  const photos =
    h.inventory() ??
    (await collect<Photo>(async (n) => {
      await h.ready(true);
      // A foreground read may finish while the weekly job is yielding.
      // Replace the partial result wholesale, never splice across snapshots.
      const complete = h.inventory();
      if (complete) return { complete };
      h.status({
        text: ui.weeklyCacheReadAllPhotos + " " + n + (" " + ui.page),
      });
      return h.page(n);
    }));
  const missing: Photo[] = [];
  let processed = 0;
  async function thumbnails(list: Photo[], retry = false) {
    let failedGroups = 0;
    for (let i = 0; i < list.length; i += 4) {
      await h.ready(false);
      const group = list.slice(i, i + 4);
      const results = await Promise.allSettled(
        group.map(async (p) => {
          if (p.video && !p.thumb) return;
          if (!p.thumb) throw Error("缺少縮圖網址");
          await h.warm(p.thumb);
        }),
      );
      for (const [j, r] of results.entries()) {
        if (r.status === "rejected") {
          if (r.reason instanceof DOMException) throw r.reason;
          missing.push(group[j]);
        }
      }
      failedGroups = results.every((r) => r.status === "rejected")
        ? failedGroups + 1
        : 0;
      if (failedGroups >= 3 && !retry)
        throw Error("多批縮圖連續失敗，請確認網路");
      processed += group.length;
      if (i % 40 === 0 || i + 4 >= list.length)
        h.status({
          text:
            ui.weeklyCache +
            " " +
            (retry ? ui.reload2 : ui.thumbnails) +
            " " +
            processed +
            " / " +
            list.length +
            (" " + ui.photos3),
        });
    }
  }
  await thumbnails(photos);
  // Restart only the membership pass when an edit overlaps it. Already
  // validated checkpoints for unrelated albums and all thumbnails survive.
  for (let attempt = 0; ; attempt++) {
    let publishing = false;
    try {
      const version = h.version();
      const memberships = new Map<string, string[]>();
      const albums = h.albums();
      let deferred = 0;
      for (const [i, album] of albums.entries()) {
        await h.ready(false);
        if (version !== h.version())
          throw Error("操作期間清單變動，將重新核對相簿");
        const key = albumKey(week, album.id);
        const saved = await h.get<Checkpoint>(key);
        let ids = matchingCheckpoint(album, saved) ? saved.ids : undefined;
        if (!ids) {
          const rows = await collect(async (n) => {
            await h.ready(true);
            if (version !== h.version()) throw Error("快取版本已變動");
            h.status({
              text:
                ui.weeklyQuickFetchAlbum +
                " " +
                (i + 1) +
                " / " +
                albums.length +
                (" " + ui.first + " ") +
                n +
                (" " + ui.page),
            });
            const page = await h.members(album.id, n);
            return [
              [
                ...page.ids.map((id) => ({ id, video: false })),
                ...page.videos.map((id) => ({ id, video: true })),
              ],
              page.total,
              page.pages,
              [],
            ];
          }).catch((error: unknown) => {
            if (error instanceof ShortTail || albumUnavailable(error))
              return null;
            throw error;
          });
          if (!rows) {
            deferred++;
            continue;
          }
          ids = rows.map((p) => p.id);
          const count = rows.filter((p) => p.video).length;
          if (version !== h.version()) throw Error("快取版本已變動");
          if (
            ids.length - count !== album.count ||
            (album.videos != null && count !== album.videos)
          ) {
            // The album and the catalogue can propagate at different times.
            // Keep other checkpoints, but never publish negative memberships.
            deferred++;
            continue;
          }
          await h.put(key, {
            ids,
            count: album.count,
            videos: album.videos,
            updated: album.updated,
          });
        }
        for (const id of ids) {
          if (!memberships.has(id)) memberships.set(id, []);
          memberships.get(id)!.push(album.id);
        }
      }
      if (missing.length) {
        processed = 0;
        await thumbnails(missing.splice(0), true);
      }
      await h.ready(false);
      if (version !== h.version()) throw Error("清單變動，將重新核對相簿");
      // One missing album makes negative memberships unsafe for every photo.
      // Keep thumbnail/basic data and the other albums' resumable checkpoints.
      publishing = true;
      await h.publish(photos, deferred ? null : memberships, version);
      if (missing.length)
        throw Error(missing.length + (" " + ui.thumbnailNotCompleted));
      if (version !== h.version()) throw Error("清單變動，將重新核對相簿");
      if (deferred) {
        h.status({
          deferred: true,
          text: `${ui.weeklyQuickFetchSavedProgress}${deferred} ${ui.listOfThisAlbumPendingVerification}`,
        });
        return;
      }
      await h.put("complete", week);
      h.status({
        done: true,
        text:
          ui.weeklyQuickFetchCompleted +
          " " +
          photos.length +
          (" " + ui.item4) +
          albums.length +
          (" " + ui.thisAlbum),
      });
      return;
    } catch (e) {
      if (
        publishing ||
        attempt >= 2 ||
        !/清單變動|快取版本已變動/.test(String(e))
      )
        throw e;
      await h.ready(false);
    }
  }
}
