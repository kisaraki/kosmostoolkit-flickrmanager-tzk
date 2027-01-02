import { ui, challenge } from "./i18n";
export type Album = {
  id: string;
  title: string;
  count: number;
  videos: number | null;
  cover?: string;
  created?: number | null;
  updated?: number | null;
};
export type AlbumPreview = {
  token: string;
  total: number;
  videos: number;
  includeVideos: boolean;
  photos: { id: string; title: string; video: boolean; others: string[] }[];
};
export type AlbumAction =
  | { kind: "rename"; title: string }
  | { kind: "remove" }
  | { kind: "purge"; token: string; confirmation: string };
export type AlbumOutcome = {
  removed: boolean;
  renamed: string | null;
  deleted: string[];
  error: string | null;
};
export type CatalogChange = {
  kind: "catalog";
  album: Album;
  ids: Set<string>;
  removed: boolean;
  renamed: string | null;
  message: string;
  warning: boolean;
  rescan: boolean;
};
export function validName(title: string, previous: string) {
  const name = title.trim();
  return (
    !!name &&
    name !== previous &&
    Array.from(name).length <= 255 &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(name)
  );
}
function canonicalCounts(total: number, videos: number) {
  const photos = total - videos;
  return [photos && photos + " 張照片", videos && videos + " 部影片"]
    .filter(Boolean)
    .join("及 ");
}
export function mediaCounts(total: number, videos: number) {
  return challenge(canonicalCounts(total, videos));
}
export function confirmationFor(preview: AlbumPreview) {
  return (
    "刪除 " +
    canonicalCounts(
      preview.photos.length,
      preview.photos.filter((p) => p.video).length,
    )
  );
}
export function catalogChange(
  album: Album,
  action: AlbumAction,
  out: AlbumOutcome,
): CatalogChange {
  const { removed, renamed, deleted, error } = out;
  let message = renamed
    ? ui.albumRenamedTo + renamed + "」。"
    : removed
      ? ui.removedAlbum + album.title + "」。"
      : "";
  if (action.kind === "remove" && removed)
    message += ui.photosAndVideosArePreserved;
  if (deleted.length)
    message += ui.permanentlyDeleted + " " + deleted.length + (" " + ui.items);
  const batch = action.kind === "purge" && !removed && !error;
  if (batch) message += ui.batchCompletedAlbumStillRetainedPlease;
  if (error) message += error;
  const automatic = (name: string) => name.trim() === "自動上傳";
  const rescan =
    action.kind === "remove" ||
    (action.kind === "rename" &&
      automatic(album.title) !== automatic(action.title));
  return {
    kind: "catalog",
    album,
    ids: new Set(deleted),
    removed,
    renamed,
    message,
    warning: !!error || batch,
    rescan,
  };
}
// Keep confirmed changes visible if the catalogue is one revision behind.
export function applyCatalog(list: Album[], change: CatalogChange) {
  return list.flatMap((a) => {
    if (a.id !== change.album.id) return [a];
    if (change.removed) return [];
    return [{ ...a, title: change.renamed ?? a.title }];
  });
}

// Only sort the displayed catalogue. The background index compares Flickr's
// snapshots in their original order.
const byName = new Intl.Collator("zh-Hant-TW", {
  numeric: true,
  sensitivity: "base",
});
export function compareAlbums(
  a: Pick<Album, "title" | "id">,
  b: Pick<Album, "title" | "id">,
) {
  return (
    byName.compare(a.title.trim(), b.title.trim()) || byName.compare(a.id, b.id)
  );
}
export function isDraft(album: Album) {
  return album.id.startsWith("@local-");
}
export function albumList(albums: Album[], drafts: Album[]) {
  return [...albums, ...drafts].sort(compareAlbums);
}
function searchKey(text: string) {
  return text.normalize("NFKC").toLowerCase();
}
export function filterAlbums(
  list: Album[],
  query: string,
  origins: [string, string[]][] = [],
) {
  const excluded = new Set(origins.map(([id]) => id));
  const needle = searchKey(query).trim();
  return list.filter(
    (a) => !excluded.has(a.id) && searchKey(a.title).includes(needle),
  );
}
export function albumLabels(ids: string[], names: Map<string, string>) {
  return ids
    .map((id) => ({ id, title: names.get(id) || ui.album }))
    .sort(compareAlbums);
}
