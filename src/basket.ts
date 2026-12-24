import type { Photo } from "./reload";
import type { Album } from "./albumAdmin";
export type Picked = { photo: Photo; source: string };
export type Basket = Map<string, Picked>;
export function selection(
  before: Basket,
  ids: Set<string>,
  visible: Photo[] | Map<string, Photo>,
  src: string,
) {
  const after: Basket = new Map();
  const adding =
    visible instanceof Map ? visible : new Map(visible.map((p) => [p.id, p]));
  for (const id of ids) {
    const saved = before.get(id);
    const photo = adding.get(id);
    if (saved) after.set(id, saved);
    else if (photo) after.set(id, { photo, source: src });
  }
  return after;
}
export function reconcileBasket(
  before: Basket,
  fresh: Photo[],
  deleted: Set<string>,
  changed?: { ids: Set<string>; source: string },
  removedAlbum?: string,
) {
  const after: Basket = new Map();
  const latest = new Map<string, Photo>();
  if (before.size)
    for (const p of fresh) if (before.has(p.id)) latest.set(p.id, p);
  for (const [id, { photo, source }] of before) {
    if (deleted.has(id)) continue;
    const current = latest.get(id);
    after.set(id, {
      photo: current
        ? { ...current, thumb: current.thumb || photo.thumb }
        : photo,
      source: changed?.ids.has(id)
        ? changed.source
        : source === removedAlbum
          ? ""
          : source,
    });
  }
  return after;
}
export function sources(basket: Basket) {
  const groups = new Map<string, string[]>();
  for (const [id, row] of basket) {
    const source = row.source;
    const bucket = groups.get(source) ?? [];
    bucket.push(id);
    groups.set(source, bucket);
  }
  return groups;
}
export function readDrafts(raw: string | null): Album[] {
  const data: unknown = JSON.parse(raw ?? "[]");
  if (
    !Array.isArray(data) ||
    data.some(
      (a) =>
        !a ||
        typeof a.id !== "string" ||
        !a.id.startsWith("@local-") ||
        typeof a.title !== "string",
    )
  )
    throw Error("本機相簿資料格式錯誤。");
  return data.map((a) => ({ id: a.id, title: a.title, count: 0, videos: 0 }));
}
export function numbered(prefix: string, index: number, count: number) {
  return (
    prefix.trim() +
    " " +
    String(index + 1).padStart(Math.max(2, String(count).length), "0")
  );
}

// A confirmed addition can arrive before Flickr's album listing catches up.
export function includeAdded(loaded: Photo[], added: Photo[]) {
  if (!added.length) return loaded;
  const seen = new Set(loaded.map((p) => p.id));
  const next = [...loaded];
  for (const p of added) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const copy = { ...p };
    delete copy.album;
    next.push(copy);
  }
  return next;
}

// Use the complete insertion order, never the virtualized DOM window.
export function stripRange(basket: Basket, anchor: string, end: string) {
  const ids = [...basket.keys()];
  const a = ids.indexOf(anchor);
  const b = ids.indexOf(end);
  if (a < 0 || b < 0) return new Set<string>();
  return new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
}

// Freeze the scope before opening a modal. An empty range must never fall
// back to the whole basket, even if a selection disappears during a reload.
export function deletionPlan(basket: Basket, range?: ReadonlySet<string>) {
  const photos: Photo[] = [];
  const origins = new Map<string, string>();
  let videos = 0;
  for (const [id, { photo, source }] of basket) {
    if (range && !range.has(id)) continue;
    if (photo.video) {
      videos++;
      continue;
    }
    photos.push(photo);
    origins.set(id, source);
  }
  return { photos, origins, videos, limited: range !== undefined };
}
export type DeletionPlan = ReturnType<typeof deletionPlan>;
