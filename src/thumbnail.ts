// Keep the wall, filmstrip and inspector on a single bounded download queue.
// Only queued work with a mounted consumer is allowed to start.
export class ThumbnailQueue {
  private active = 0;
  private waiting: (() => void)[] = [];
  private background: (() => void)[] = [];
  private demand = new Map<string, number>();
  constructor(private limit = 12) {}
  watch(key: string) {
    this.demand.set(key, (this.demand.get(key) ?? 0) + 1);
    return () => {
      const n = (this.demand.get(key) ?? 0) - 1;
      if (n > 0) this.demand.set(key, n);
      else this.demand.delete(key);
    };
  }
  async run(key: string, load: () => Promise<string>, background = false) {
    if (this.active >= this.limit)
      await new Promise<void>((resolve) =>
        (background ? this.background : this.waiting).push(resolve),
      );
    else this.active++;
    try {
      if (!background && !this.demand.has(key)) throw Error("已離開此頁");
      return await load();
    } finally {
      const next = this.waiting.shift() ?? this.background.shift();
      if (next) next();
      else this.active--;
    }
  }
}

// Only change the size suffix of a known Flickr thumbnail. Never request
// originals or replace the per-photo secret.
export function alternateThumbnail(src: string) {
  try {
    const u = new URL(src);
    if (
      u.protocol !== "https:" ||
      !u.hostname.endsWith(".staticflickr.com") ||
      u.username ||
      u.password ||
      u.port ||
      !/^\/\d+\/\d+_[a-z0-9]+_[nms]\.jpg$/i.test(u.pathname)
    )
      return;
    u.pathname = u.pathname.replace(
      /_[nms]\.jpg$/i,
      u.pathname.endsWith("_m.jpg") ? "_s.jpg" : "_m.jpg",
    );
    return u.href;
  } catch {
    return;
  }
}
