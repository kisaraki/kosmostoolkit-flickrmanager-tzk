import { invoke } from "@tauri-apps/api/core";

// This cache is only for display and preparing a preview. Commit checks,
// verification, manual sync and destructive previews always read Flickr.
type Entry = { key: string; expires: number; value: unknown };
let account = "";
let generation = 0;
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
  const n = source.count();
  n.onsuccess = () => {
    let extra = n.result - 5000;
    const scan = source.openCursor();
    scan.onsuccess = () => {
      const item = scan.result;
      if (item && (Number(item.key) <= Date.now() || extra > 0)) {
        item.delete();
        extra--;
        item.continue();
      }
    };
  };
}
let writes = 0;
export function setCacheAccount(id: string) {
  account = id;
  generation++;
  if (id) void prune().catch(() => {});
}
function epochKey() {
  return "tzk.cache.version." + account;
}
export function invalidateCache() {
  generation++;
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
        value.expires > Date.now() &&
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
          expires: Date.now() + (kind === "thumb" ? 7 * 86400000 : 600000),
        });
        if (++writes % 100 === 0) void prune().catch(() => {});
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
  return cached("info", id, () => invoke<T>("photo_info", { id }));
}
export function sets(id: string) {
  return cached("sets", id, () => invoke<string[]>("photo_albums", { id }));
}
