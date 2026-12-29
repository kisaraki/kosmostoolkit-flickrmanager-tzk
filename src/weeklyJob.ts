import { invoke } from "@tauri-apps/api/core";
import { weeklyStore } from "./localCache";
import { monday, rebuild, type CacheStatus } from "./weekly";
import { downloadThumbnail } from "./cachedImage";
import type { Album } from "./albumAdmin";
import type { Photo } from "./reload";

export function startWeekly(
  owner: string,
  host: {
    inventory: () => Photo[] | undefined;
    albums: () => Album[];
    busy: () => boolean;
    paused: () => boolean;
    status: (value: CacheStatus) => void;
    indexed: (photos: Photo[]) => void;
  },
) {
  const control = new AbortController();
  const { signal } = control;
  const week = monday();
  const cache = weeklyStore(owner, week, signal);
  const status = (value: CacheStatus) => {
    if (!signal.aborted) host.status(value);
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
    });
  const ready = async (api: boolean) => {
    for (;;) {
      signal.throwIfAborted();
      if (host.busy() || host.paused() || !navigator.onLine) {
        if (!navigator.onLine)
          status({ waiting: true, text: "每週快取 · 等候網路恢復" });
        await sleep(400);
        continue;
      }
      if (api && (await invoke<number>("usage")) >= 2800) {
        status({
          waiting: true,
          text: "每週快取 · 保留 200 次 API 額度，稍後接續",
        });
        await sleep(60000);
        continue;
      }
      signal.throwIfAborted();
      if (!host.busy() && !host.paused()) return;
    }
  };
  async function run() {
    // Foreground login and page one have priority.
    await sleep(900);
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        await rebuild(week, {
          ...cache,
          publish: async (photos, sets, stamp) => {
            await cache.publish(photos, sets, stamp);
            if (sets && !signal.aborted && cache.version() === stamp)
              host.indexed(photos);
          },
          inventory: host.inventory,
          albums: host.albums,
          ready,
          status,
          page: (n) => invoke("cache_page", { page: n }),
          members: (album, page) => invoke("member_page", { album, page }),
          warm: (url) =>
            cache.thumbnail(url, () => downloadThumbnail(url, true)),
        });
        return;
      } catch (e) {
        if (signal.aborted) return;
        const message = String(e);
        if (/QuotaExceeded|空間不足/.test(message)) {
          status({
            error: true,
            text: "每週快取 · 儲存空間不足，請釋放空間後重新連線。",
          });
          return;
        }
        if (/分頁|相簿張數已變動/.test(message)) {
          status({
            error: true,
            text:
              "每週快取 · 已保存進度，下次連線接續。仍可瀏覽相簿。" + message,
          });
          return;
        }
        if (/HTTP 429|限流|每小時最多/.test(message)) {
          status({
            waiting: true,
            text: "每週快取 · Flickr 限流，稍後自動接續",
          });
          await sleep(60000);
        } else if (
          /清單變動|快取版本已變動/.test(message) &&
          !message.includes("分頁")
        ) {
          status({ waiting: true, text: "每週快取 · 等候相簿更新" });
          await sleep(5000);
        } else if (attempt < 2) {
          status({ waiting: true, text: "每週快取 · 稍後接續。" + message });
          await sleep(30000 * (attempt + 1));
        } else {
          status({
            error: true,
            text: "每週快取未完成，下次連線接續。" + message,
          });
          return;
        }
      }
    }
  }
  status({ waiting: true, text: "每週快取 · 等候圖庫載入" });
  const task = navigator.locks
    ? navigator.locks.request("tzk-weekly-" + owner, { signal }, run)
    : run();
  void task.catch((e) =>
    status({ error: true, text: "每週快取未完成。" + String(e) }),
  );
  return () => control.abort();
}
