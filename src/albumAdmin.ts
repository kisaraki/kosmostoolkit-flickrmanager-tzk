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
export function mediaCounts(total: number, videos: number) {
  const photos = total - videos;
  return [photos && photos + " 張照片", videos && videos + " 部影片"]
    .filter(Boolean)
    .join("及 ");
}
export function confirmationFor(preview: AlbumPreview) {
  return (
    "刪除 " +
    mediaCounts(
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
    ? "相簿已更名為「" + renamed + "」。"
    : removed
      ? "已移除相簿「" + album.title + "」。"
      : "";
  if (action.kind === "remove" && removed) message += "照片與影片均已保留。";
  if (deleted.length) message += "已核實永久刪除 " + deleted.length + " 筆。";
  const batch = action.kind === "purge" && !removed && !error;
  if (batch)
    message += "本批完成，相簿仍保留。請於額度足夠時重新核對其餘項目。";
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
    .map((id) => ({ id, title: names.get(id) || "相簿" }))
    .sort(compareAlbums);
}
