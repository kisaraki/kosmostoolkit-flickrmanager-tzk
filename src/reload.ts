import type { CatalogChange } from "./albumAdmin";

export const UNKNOWN = "日期不詳";
export const ALL = "*";
export type Photo = {
  video?: boolean;
  id: string;
  title: string;
  date: string;
  uploaded: string;
  thumb: string;
  album?: string;
};
export type Mutation =
  | CatalogChange
  | {
      kind: "batch";
      ids: Set<string>;
      deleted: Set<string>;
      renamed: Map<string, string>;
      error: string;
    }
  | { kind: "delete"; id: string }
  | { kind: "rename"; id: string; title: string }
  | { kind: "exif"; id: string; info: Pick<Photo, "title" | "date" | "thumb"> }
  | {
      kind: "album";
      ids: Set<string>;
      leave: boolean;
      automatic: boolean;
      leaving?: Set<string>;
      affectedAlbums?: Set<string>;
    }
  | {
      kind: "uncertain";
      ids: Set<string>;
      error: string;
      affectedAlbums?: Set<string>;
    };

export function cameraDay(value: string) {
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day.startsWith("0000")) return UNKNOWN;
  const d = new Date(day + "T00:00:00Z");
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === day
    ? day
    : UNKNOWN;
}
export function needsGroups(count: number, loaded: number) {
  return Math.max(count, loaded) > 500;
}
// Undefined follows the album size. An empty choice opens the newest day.
// Large views keep their date selector even when viewing every date.
export function groupView(automatic: boolean, preferred?: string) {
  return automatic || (preferred !== undefined && preferred !== ALL);
}
export function groupDays(items: Photo[]) {
  const counts = new Map<string, number>();
  for (const p of items) {
    const day = cameraDay(p.date);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return orderedDays(counts);
}
export function orderedDays(counts: Map<string, number>) {
  return [...counts].sort(([a], [b]) =>
    a === UNKNOWN ? 1 : b === UNKNOWN ? -1 : b.localeCompare(a),
  );
}
export function selectDay(groups: [string, number][], preferred: string) {
  if (!groups.length) return "";
  if (preferred === ALL || groups.some(([key]) => key === preferred))
    return preferred;
  return (
    groups.find(([key]) => preferred && key < preferred)?.[0] ?? groups[0][0]
  );
}
export function changedIds(change?: Mutation) {
  return change
    ? "ids" in change
      ? change.ids
      : new Set([change.id])
    : new Set<string>();
}
export function affectedDays(items: Photo[], change: Mutation) {
  const ids = changedIds(change);
  const days = new Set(
    items.filter((p) => ids.has(p.id)).map((p) => cameraDay(p.date)),
  );
  if (change.kind === "exif") days.add(cameraDay(change.info.date));
  return days;
}
// A verified write takes precedence over possibly delayed search/list results.
export function project(items: Photo[], change?: Mutation) {
  if (!change || change.kind === "uncertain") return items;
  if (change.kind === "catalog")
    return items.filter((x) => !change.ids.has(x.id));
  if (change.kind === "batch")
    return items
      .filter((p) => !change.deleted.has(p.id))
      .map((p) =>
        change.renamed.has(p.id)
          ? { ...p, title: change.renamed.get(p.id)! }
          : p,
      );
  if (change.kind === "delete") return items.filter((x) => x.id !== change.id);
  if (change.kind === "album") {
    if (change.leave)
      return items.filter((x) => !(change.leaving ?? change.ids).has(x.id));
    if (change.automatic)
      return items.map((x) =>
        change.ids.has(x.id) ? { ...x, album: "僅自動上傳" } : x,
      );
    return items;
  }
  return items.map((p) => {
    if (p.id !== change.id) return p;
    if (change.kind === "rename") return { ...p, title: change.title };
    return {
      ...p,
      date: change.info.date,
      title: change.info.title,
      thumb: change.info.thumb || p.thumb,
    };
  });
}
export function virtualCounts(items: Photo[]) {
  const automatic = items.filter((p) => p.album === "僅自動上傳").length;
  return { plain: items.length - automatic, automatic };
}
export type DayPage = [Photo[], number, number, number];
export async function readDays(
  days: Set<string>,
  fetchPage: (day: string, page: number) => Promise<DayPage>,
) {
  const fresh = new Map<string, Photo>();
  for (const day of days) {
    if (day === UNKNOWN) continue;
    let total = -1,
      pages = -1,
      received = 0;
    for (let i = 1; ; i++) {
      const [results, count, n, rows] = await fetchPage(day, i);
      if (i > 1 && (total !== count || pages !== n))
        throw Error("日期分頁已變動，請稍後再試。");
      total = count;
      pages = n;
      received += rows;
      for (const p of results) {
        if (cameraDay(p.date) !== day || fresh.has(p.id))
          throw Error("拍攝日期不符或分頁重複，已保留原索引。");
        fresh.set(p.id, p);
      }
      if (i >= pages) break;
    }
    if (received !== total)
      throw Error("Flickr 日期搜尋結果不完整，已保留原索引。");
  }
  return fresh;
}
// The search endpoint spans all albums. Never add a foreign ID, erase a virtual
// classification or mistake a lagging search index for evidence of deletion.
export function mergeDays(
  items: Photo[],
  days: Set<string>,
  fresh: Map<string, Photo>,
  change?: Mutation,
) {
  let missing = 0;
  const result = items.map((p) => {
    if (!days.has(cameraDay(p.date))) return p;
    const found = fresh.get(p.id);
    if (!found) {
      missing++;
      return p;
    }
    return {
      ...p,
      ...found,
      album: p.album,
      thumb: found.thumb || p.thumb,
      uploaded: found.uploaded || p.uploaded,
    };
  });
  return { items: project(result, change), missing };
}

// Keep the authoritative single-photo result until the secondary index catches
// up. On a later conflicting reload ask getInfo again instead of pinning an
// old title forever. Only outstanding writes need the extra lookup.
export type VerifiedFields = Partial<Pick<Photo, "date" | "title" | "thumb">>;
export async function reconcile(
  incoming: Photo[],
  waiting: Map<string, VerifiedFields>,
  read: (id: string) => Promise<VerifiedFields>,
  current?: string,
  defer: () => boolean = () => false,
) {
  if (!waiting.size) return incoming;
  const out: Photo[] = [];
  for (const item of incoming) {
    let fields = waiting.get(item.id);
    if (!fields) {
      out.push(item);
      continue;
    }
    if (
      Object.entries(fields).every(
        ([key, value]) => item[key as keyof VerifiedFields] === value,
      )
    ) {
      waiting.delete(item.id);
      out.push(item);
      continue;
    }
    if (item.id !== current && !defer()) {
      const latest = await read(item.id);
      fields = {
        title: latest.title ?? item.title,
        ...(fields.date != null
          ? {
              date: latest.date ?? item.date,
              thumb: latest.thumb || item.thumb,
            }
          : {}),
      };
      waiting.set(item.id, fields);
    }
    out.push({ ...item, ...fields });
  }
  return out;
}
