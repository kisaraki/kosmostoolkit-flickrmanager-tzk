import { deadline, expiresAt, type Stored } from "./retention";
import { MembershipIndex, grace, needsRefresh } from "./membershipIndex";
import type { Album } from "./albumAdmin";
import type { AlbumIntent } from "./albumChecks";
import type { Mutation, Photo } from "./reload";
import {
  albumKey,
  monday,
  matchingCheckpoint,
  type Checkpoint,
} from "./weekly";
import { invoke } from "@tauri-apps/api/core";

// This cache is only for display and preparing a preview. Commit checks,
// verification, manual sync and destructive previews always read Flickr.
type Entry = Stored & {
  freshUntil?: number;
  staleAlbums?: string[];
  uncertain?: boolean;
  week?: string;
  value: unknown;
};
const upgraded = (() => {
  try {
    const key = "tzk.cache.retention.v2";
    const stamp = Number(localStorage.getItem(key));
    if (Number.isFinite(stamp) && stamp > 0) return stamp;
    const now = Date.now();
    localStorage.setItem(key, String(now));
    return now;
  } catch {
    return Date.now();
  }
})();

let account = "";
let generation = 0;
const observers = new Set<() => void>();
export function watchCache(onChange: () => void) {
  observers.add(onChange);
  return () => {
    observers.delete(onChange);
  };
}
function changed() {
  generation += 1;
  notifyListeners();
}
let dbPromise: Promise<IDBDatabase> | undefined;
const inflight = new Map<string, Promise<unknown>>();
function database() {
  return (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("tzk-photo-cache", 1);
    const timer = setTimeout(() => reject(Error("本機快取開啟逾時")), 2000);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("photos", {
        keyPath: "key",
      });
      store.createIndex("expiry", "expires");
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve(request.result);
    };
  }));
}
async function store() {
  return (await database())
    .transaction("photos", "readwrite")
    .objectStore("photos");
}
async function prune() {
  const source = (await store()).index("expiry");
  // A count cap evicts early albums while a large account is still warming.
  const scan = source.openCursor(IDBKeyRange.upperBound(Date.now()));
  scan.onsuccess = () => {
    const item = scan.result;
    if (item) {
      // Migrate lazily when the old deadline is reached, avoiding a full
      // rewrite of the thumbnail database at launch.
      const expires = expiresAt(item.value, upgraded);
      if (
        !item.value.freshUntil &&
        item.value.key.includes(',"sets",') &&
        expires + grace > Date.now()
      ) {
        item.update({
          ...item.value,
          policy: 2,
          freshUntil: expires,
          expires: expires + grace,
        });
        item.continue();
        return;
      }
      if (expires > Date.now())
        item.update({ ...item.value, policy: 2, expires });
      else item.delete();
      item.continue();
    }
  };
}
let writes = 0;
// Keep the durable forward records under their existing account/epoch keys.
// Reconstruct the reverse index from that key range only (never read thumbnails).
let index = new MembershipIndex();
let revision = 0;
let catalog = new Map<string, Album>();
let storageEpoch = "";
const localEdits = new Map<string, number>();
let focused = "";
function key(kind: string, id: string) {
  return JSON.stringify([
    account,
    kind,
    kind === "weekly" ? "" : storageEpoch,
    id,
  ]);
}
function notifyListeners() {
  for (const notify of observers) notify();
}
export function membership(id: string) {
  return index.photos.get(id);
}
export function observeFocus(id: string) {
  focused = id;
  return () => {
    if (focused === id) focused = "";
  };
}
export function refreshFocus() {
  if (focused) markUncertain(new Set([focused]));
}
// A separate player webview shares thumb keys, but does not need the
// account's entire membership index.
export function setPlayerAccount(id: string) {
  account = "tzk.empty." + id;
}
export async function setCacheAccount(id: string) {
  account = id;
  const current = (index = new MembershipIndex());
  catalog = new Map();
  localEdits.clear();
  storageEpoch = "";
  revision = 0;
  changed();
  if (!id) return;
  try {
    storageEpoch = localStorage.getItem(epochKey()) || "";
    const prefix =
      JSON.stringify([id, "sets", storageEpoch]).slice(0, -1) + ",";
    const catalogueKey = key("catalog", "albums");
    const db = await database();
    if (current !== index) return;
    const source = db.transaction("photos").objectStore("photos");
    const rows = source.getAll(IDBKeyRange.bound(prefix, prefix + "\uffff"));
    const names = source.get(catalogueKey);
    await new Promise<void>((resolve, reject) => {
      source.transaction.oncomplete = () => resolve();
      source.transaction.onabort = () => reject(source.transaction.error);
    });
    if (current !== index) return;
    const now = Date.now();
    for (const entry of rows.result as Entry[]) {
      const expires = entry.freshUntil ?? expiresAt(entry, upgraded);
      if (
        expires + grace <= now ||
        !Array.isArray(entry.value) ||
        !entry.value.every((a) => typeof a === "string")
      )
        continue;
      const photo = JSON.parse(entry.key)[3];
      current.replace(photo, {
        ids: entry.value,
        expires,
        uncertain: entry.uncertain,
        staleAlbums: entry.staleAlbums,
      });
    }
    if (names.result?.expires > now)
      for (const a of names.result.value as Album[]) catalog.set(a.id, a);
    notifyListeners();
    void prune().catch(() => {});
  } catch {
    /* Use live reads and session memory when storage is unavailable. */
  }
}
function epochKey() {
  return "tzk.cache.version." + account;
}
export async function clearCache() {
  const owner = account;
  if (owner) localStorage.setItem(epochKey(), String(Date.now()));
  const target = await store();
  const done = transactionDone(target);
  target.clear();
  await Promise.all([setCacheAccount(owner), done]);
}
function transactionDone(table: IDBObjectStore) {
  return new Promise<void>((resolve, reject) => {
    table.transaction.oncomplete = () => resolve();
    table.transaction.onabort = () =>
      reject(table.transaction.error ?? new Error("本機快取寫入失敗"));
  });
}
function save(write: (table: IDBObjectStore) => void) {
  if (!account) return;
  const current = index;
  void database()
    .then((db) => {
      if (current !== index) return;
      const table = db.transaction("photos", "readwrite").objectStore("photos");
      const done = transactionDone(table);
      write(table);
      return done;
    })
    .catch(() => {
      // On a failed write do not reuse old on-disk results in a later session.
      if (current === index)
        try {
          localStorage.setItem(epochKey(), String(Date.now()));
        } catch {}
    });
}

function persist(
  ids: Set<string>,
  albums = new Set<string>(),
  metadata = new Set<string>(),
) {
  if (albums.size) revision++;
  if (!ids.size && !albums.size && !metadata.size) return;
  save((table) => {
    for (const id of ids) {
      const row = index.photos.get(id);
      if (row)
        table.put({
          key: key("sets", id),
          value: row.ids,
          freshUntil: row.expires,
          expires: row.expires + grace,
          uncertain: row.uncertain,
          staleAlbums: row.staleAlbums,
          policy: 2,
        });
      else table.delete(key("sets", id));
    }
    for (const album of albums)
      table.delete(key("weekly", albumKey(monday(), album)));
    for (const id of metadata) {
      table.delete(key("info", id));
      table.delete(key("basic", id));
    }
  });
  if (ids.size) notifyListeners();
}

export function commitMemberships(plan: AlbumIntent, ids: Set<string>) {
  const affected = index.apply(plan, ids);
  for (const album of affected) localEdits.set(album, Date.now());
  persist(ids, affected);
}
export function markUncertain(ids: Set<string>, plan?: AlbumIntent) {
  const affected = new Set<string>();
  for (const id of ids) {
    const row = index.photos.get(id);
    index.replace(id, row && { ...row, uncertain: true });
    if (plan) {
      const source = plan.fromById?.get(id) ?? plan.from;
      if (source) affected.add(source);
      if (plan.to) affected.add(plan.to);
    }
  }
  persist(ids, affected);
}

export function cacheMutation(change: Exclude<Mutation, { kind: "album" }>) {
  const meta = "ids" in change ? change.ids : new Set([change.id]);
  const removed =
    change.kind === "catalog" || change.kind === "delete"
      ? meta
      : change.kind === "batch"
        ? change.deleted
        : new Set<string>();
  const affected = new Set<string>();
  const touched = new Set<string>();
  if (change.kind === "uncertain") markUncertain(meta);
  for (const id of removed) {
    for (const album of index.photos.get(id)?.ids ?? []) affected.add(album);
    index.deleted.add(id);
    index.replace(id);
    touched.add(id);
  }
  if (change.kind === "catalog") {
    const album = change.album.id;
    if (change.removed) {
      for (const id of index.reconcile(album, new Set())) touched.add(id);
      affected.add(album);
      catalog.delete(album);
    } else if (change.renamed) {
      catalog.set(album, { ...change.album, title: change.renamed });
    } else if (change.warning) {
      markUncertain(new Set(index.albums.get(album)));
      affected.add(album);
    }
  }
  if (meta.size) generation++;
  if (removed.size) revision++;
  for (const a of affected) localEdits.set(a, Date.now());
  persist(touched, affected, meta);
}

export function reconcileUnfiled(rows: Photo[]) {
  const automatic = new Set(
    [...catalog.values()]
      .filter((a) => a.title.trim() === "自動上傳")
      .map((a) => a.id),
  );
  const stale = index.reconcileUnfiled(rows, automatic);
  if (stale.size) {
    revision++;
    persist(stale);
  }
}

export function rememberCatalog(list: Album[]) {
  const next = new Map(list.map((a) => [a.id, a]));
  const changedAlbums = new Set<string>(),
    stale = new Set<string>();
  for (const [id, prev] of catalog) {
    const a = next.get(id);
    if (
      !a ||
      prev.count !== a.count ||
      prev.videos !== a.videos ||
      (prev.updated ?? null) !== (a.updated ?? null)
    ) {
      changedAlbums.add(id);
      if (Date.now() - (localEdits.get(id) ?? 0) > 120_000)
        index.suspect(id, stale);
    }
  }
  for (const id of next.keys()) if (!catalog.has(id)) changedAlbums.add(id);
  catalog = next;
  // The list API can lag the verified write by one or more polls.
  for (const [id, at] of localEdits)
    if (changedAlbums.has(id) || Date.now() - at > 120_000)
      localEdits.delete(id);
  persist(stale, changedAlbums);
  save((table) =>
    table.put({
      key: key("catalog", "albums"),
      value: list,
      ...deadline("sets"),
    }),
  );
}

// A complete album listing can correct one edge of a known set, but cannot
// reveal which other albums contain a previously unknown photo.
export function rememberAlbum(album: Album, ids: Set<string>) {
  const touched = index.reconcile(album.id, ids);
  if (touched.size) persist(touched, new Set([album.id]));
  const k = albumKey(monday(), album.id);
  const value = {
    ids: [...ids],
    count: album.count,
    videos: album.videos,
    updated: album.updated,
  };
  save((table) =>
    table.put({ key: key("weekly", k), value, ...deadline("sets") }),
  );
}

// Read only this week's ID lists for ordinary albums in the active account.
// No time stamp from Flickr => no shortcut for the virtual album.
export async function scanCheckpoints(albums: Album[]) {
  const current = index,
    stamp = revision,
    week = monday();
  const usable = albums.filter(
    (a) => a.title.trim() !== "自動上傳" && a.updated && a.videos != null,
  );
  if (!account || !usable.length) return {};
  try {
    const db = await database();
    if (current !== index || stamp !== revision) return {};
    const table = db.transaction("photos").objectStore("photos");
    const requests = usable.map((a) =>
      table.get(key("weekly", albumKey(week, a.id))),
    );
    await transactionDone(table);
    if (current !== index || stamp !== revision) return {};
    const out: Record<string, Checkpoint> = {};
    for (const [i, a] of usable.entries()) {
      const entry = requests[i].result;
      if (
        entry &&
        expiresAt(entry, upgraded) > Date.now() &&
        matchingCheckpoint(a, entry.value)
      )
        out[a.id] = entry.value;
    }
    return out;
  } catch {
    return {};
  }
}

export function syncMembership(id: string, albums: string[] | null) {
  if (!albums) {
    markUncertain(new Set([id]));
    return;
  }
  syncMembershipBatch(
    [[id, albums]],
    index.photos.has(id) ? new Set() : new Set(albums),
  );
}
export function syncMembershipBatch(
  rows: [string, string[]][],
  affected = new Set<string>(),
) {
  const touched = new Set<string>();
  for (const [id, albums] of rows) {
    const old = index.photos.get(id);
    if (old) {
      const diff = new Set(old.ids);
      for (const a of new Set(albums)) if (!diff.delete(a)) diff.add(a);
      for (const a of diff) affected.add(a);
    } else {
      // A cache miss isn't evidence of an addition. Only invalidate a known
      // complete weekly listing if the actual membership differs.
      for (const a of albums) if (!catalog.has(a)) affected.add(a);
    }
    index.received(id, albums);
    touched.add(id);
  }
  persist(touched, affected);
  return affected;
}
export function sets(id: string): Promise<string[]> {
  const current = index;
  if (current.deleted.has(id)) return Promise.reject(Error("已刪除的項目。"));
  const hit = current.photos.get(id);
  if (hit && !needsRefresh(hit)) return Promise.resolve(hit.ids);
  const active = current.pending.get(id);
  if (active) return active;
  const job = invoke<string[]>("photo_albums", { id })
    .then((ids) => {
      if (current !== index || current.pending.get(id) !== job) {
        const newer = current === index && current.photos.get(id);
        if (newer && !needsRefresh(newer)) return newer.ids;
        throw Error("歸屬已變更，請重新比對。");
      }
      if (!Array.isArray(ids)) throw Error("無法取得相簿歸屬。");
      if (hit) syncMembership(id, ids);
      else {
        current.received(id, ids);
        persist(new Set([id]));
      }
      return ids;
    })
    .finally(() => {
      if (current.pending.get(id) === job) current.pending.delete(id);
    });
  current.pending.set(id, job);
  return job;
}
export async function cached<T>(
  kind: "info" | "thumb",
  id: string,
  load: () => Promise<T>,
  validate?: (value: T) => boolean | Promise<boolean>,
): Promise<T> {
  if (!account) return load();
  let epoch: string;
  try {
    epoch = kind === "thumb" ? "" : localStorage.getItem(epochKey()) || "";
  } catch {
    return load();
  }
  const key = JSON.stringify([account, kind, epoch, id]);
  const ticket = generation;
  const token = ticket + "-" + key;
  const pending = inflight.get(token);
  if (pending) return pending as Promise<T>;
  async function run() {
    try {
      const db = await database();
      const value = await new Promise<Entry | undefined>((ok, fail) => {
        const req = db.transaction("photos").objectStore("photos").get(key);
        const timer = setTimeout(() => ok(undefined), 2000);
        req.onsuccess = () => {
          clearTimeout(timer);
          ok(req.result);
        };
        req.onerror = () => {
          clearTimeout(timer);
          fail(req.error);
        };
      });
      if (
        value &&
        expiresAt(value, upgraded) > Date.now() &&
        ticket === generation &&
        (!validate || (await validate(value.value as T)))
      )
        return value.value as T;
    } catch {
      /* No disk access: fetch normally. */
    }
    const value = await load();
    try {
      const table = await store();
      if (ticket === generation) {
        table.put({
          key,
          value,
          week: kind === "thumb" ? monday() : undefined,
          ...deadline(kind),
        });
        if (++writes % 1000 === 0) void prune().catch(() => {});
      }
    } catch {
      /* Quota or private browsing must not block the live read. */
    }
    return value;
  }
  const job = run().finally(() => inflight.delete(token));
  inflight.set(token, job);
  return job;
}
export function info<T>(id: string) {
  // Older photo revisions did not bind the media type. Refresh those on demand.
  return cached(
    "info",
    id,
    () => invoke<T>("photo_info", { id }),
    (value) => (value as { video?: boolean })?.video === false,
  );
}
async function record(key: string) {
  const db = await database();
  return new Promise<Entry | undefined>((resolve, reject) => {
    const req = db.transaction("photos").objectStore("photos").get(key);
    req.onsuccess = () =>
      resolve(
        req.result && expiresAt(req.result, upgraded) > Date.now()
          ? req.result
          : undefined,
      );
    req.onerror = () => reject(req.error);
  });
}

export function weeklyStore(owner: string, week: string, signal: AbortSignal) {
  function guard() {
    if (signal.aborted || !owner || owner !== account)
      throw new DOMException("工作已取消", "AbortError");
  }
  const key = (kind: string, id: string, epoch = "") =>
    JSON.stringify([owner, kind, epoch, id]);
  async function write(entries: Entry[], stamp?: string) {
    guard();
    const table = await store();
    guard();
    if (stamp !== undefined && version() !== stamp)
      throw Error("快取版本已變動");
    await new Promise<void>((resolve, reject) => {
      table.transaction.oncomplete = () => resolve();
      table.transaction.onabort = () =>
        reject(table.transaction.error ?? new Error("本機快取寫入失敗"));
      for (const entry of entries) table.put(entry);
    });
  }
  const version = () => {
    guard();
    return JSON.stringify([storageEpoch, revision]);
  };
  // Reusing a checkpoint must not extend the oldest membership deadline.
  let membershipExpiry = Infinity;
  return {
    version,
    async get<T>(id: string) {
      guard();
      if (id === "complete") membershipExpiry = Infinity;
      const saved = await record(key("weekly", id));
      if (saved && id !== "complete")
        membershipExpiry = Math.min(
          membershipExpiry,
          expiresAt(saved, upgraded),
        );
      return saved?.value as T | undefined;
    },
    async put(id: string, value: unknown) {
      const ttl = deadline(id === "complete" ? "complete" : "sets");
      if (id !== "complete")
        membershipExpiry = Math.min(membershipExpiry, ttl.expires);
      await write([{ key: key("weekly", id), value, ...ttl }], version());
    },
    async thumbnail(url: string, download: () => Promise<string>) {
      guard();
      const k = key("thumb", url);
      const old = await record(k);
      if (old?.week === week) return;
      guard();
      const value = await download();
      await write([{ key: k, week, value, ...deadline("thumb") }]);
    },
    async publish(
      photos: Photo[],
      sets: Map<string, string[]> | null,
      stamp: string,
    ) {
      for (let i = 0; i < photos.length; i += 250) {
        if (version() !== stamp) throw Error("快取版本已變動");
        const entries: Entry[] = [];
        const membership = deadline("sets");
        membership.expires = Math.min(membership.expires, membershipExpiry);
        for (const photo of photos.slice(i, i + 250)) {
          if (index.deleted.has(photo.id)) continue;
          entries.push({
            key: key("basic", photo.id, storageEpoch),
            value: photo,
            ...deadline("basic"),
          });
          if (sets)
            entries.push({
              key: key("sets", photo.id, storageEpoch),
              value: sets.get(photo.id) ?? [],
              ...membership,
              freshUntil: membership.expires,
              expires: membership.expires + grace,
            });
        }
        await write(entries, stamp);
        if (version() !== stamp) throw Error("快取版本已變動");
        if (sets)
          for (const photo of photos.slice(i, i + 250)) {
            index.received(
              photo.id,
              sets.get(photo.id) ?? [],
              membership.expires,
            );
          }
      }
      if (sets) notifyListeners();
    },
  };
}

// A listing occasionally omits the preview URL. Basic data is never used as
// editing authority or in place of a live membership/version check.
export async function restorePreviews(photos: Photo[]) {
  if (!account || photos.every((p) => p.thumb)) return photos;
  const owner = account;
  const ticket = generation;
  try {
    const epoch = localStorage.getItem(epochKey()) || "";
    return await Promise.all(
      photos.map(async (p) => {
        if (p.thumb) return p;
        const value = (
          await record(JSON.stringify([owner, "basic", epoch, p.id]))
        )?.value as Photo | undefined;
        return ticket === generation && value?.id === p.id && value.thumb
          ? { ...p, thumb: value.thumb }
          : p;
      }),
    );
  } catch {
    return photos;
  }
}
