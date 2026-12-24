import { deadline, expiresAt, type Stored } from "./retention";
import { monday } from "./weekly";
import type { Photo } from "./reload";
import { invoke } from "@tauri-apps/api/core";

// This cache is only for display and preparing a preview. Commit checks,
// verification, manual sync and destructive previews always read Flickr.
type Entry = Stored & { week?: string; value: unknown };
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
export function cacheVersion() {
  return generation;
}
export function watchCache(onChange: () => void) {
  observers.add(onChange);
  return () => {
    observers.delete(onChange);
  };
}
function changed() {
  generation += 1;
  for (const notify of observers) notify();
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
      if (expires > Date.now())
        item.update({ ...item.value, policy: 2, expires });
      else item.delete();
      item.continue();
    }
  };
}
let writes = 0;
export function setCacheAccount(id: string) {
  account = id;
  changed();
  if (id) void prune().catch(() => {});
}
function epochKey() {
  return "tzk.cache.version." + account;
}
export function invalidateCache() {
  changed();
  if (account)
    try {
      localStorage.setItem(epochKey(), String(Date.now()));
    } catch {
      setCacheAccount("");
    }
}
export async function clearCache() {
  invalidateCache();
  const target = await store();
  await new Promise<void>((ok, fail) => {
    target.transaction.oncomplete = () => ok();
    target.transaction.onabort = () => fail(Error("本機快取清除失敗"));
    target.clear();
  });
}
export async function cached<T>(
  kind: "info" | "sets" | "thumb",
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
export function sets(id: string) {
  return cached("sets", id, () => invoke<string[]>("photo_albums", { id }));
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
  async function write(entries: Entry[]) {
    guard();
    const table = await store();
    guard();
    await new Promise<void>((resolve, reject) => {
      table.transaction.oncomplete = () => resolve();
      table.transaction.onabort = () =>
        reject(table.transaction.error ?? new Error("本機快取寫入失敗"));
      for (const entry of entries) table.put(entry);
    });
  }
  const version = () => {
    guard();
    return localStorage.getItem(epochKey()) || "";
  };
  // A resumed scan must not renew yesterday’s album data for another day.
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
      await write([{ key: key("weekly", id), value, ...ttl }]);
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
          entries.push({
            key: key("basic", photo.id, stamp),
            value: photo,
            ...deadline("basic"),
          });
          if (sets)
            entries.push({
              key: key("sets", photo.id, stamp),
              value: sets.get(photo.id) ?? [],
              ...membership,
            });
        }
        await write(entries);
      }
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
