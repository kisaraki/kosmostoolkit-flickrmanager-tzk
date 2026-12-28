import type { Album } from "./albumAdmin";
import type { AlbumIntent } from "./albumChecks";

type Memberships = (id: string) => string[] | undefined;
type Hidden = { id: string; video?: boolean; originals: { id: string }[] };
type Item = { video?: boolean; albums: string[] };
const grace = 120_000;
const subtract = (n: number, amount: number) => Math.max(0, n - amount);

// Display only. Never pass projected totals to the weekly cache, membership
// verifier, album deletion preview or write authorization.
export class SidebarCounts {
  private albums = new Map<string, Album>();
  private until = new Map<string, number>();
  private total?: number;
  private pending?: Set<string>;

  reset() {
    this.albums.clear();
    this.until.clear();
    this.total = this.pending = undefined;
  }

  catalog(list: Album[], now = Date.now()) {
    const next = new Map(list.map((a) => [a.id, a]));
    for (const [id, deadline] of this.until) {
      const wanted = this.albums.get(id),
        incoming = next.get(id);
      if (
        deadline <= now ||
        // Flickr can remove an empty source after detaching its last item.
        (!incoming && wanted?.count === 0 && wanted.videos === 0) ||
        (wanted?.count === incoming?.count &&
          wanted?.videos === incoming?.videos &&
          wanted?.title === incoming?.title)
      ) {
        this.until.delete(id);
      } else if (wanted) next.set(id, wanted);
      else next.delete(id);
    }
    this.albums = next;
  }

  inventory(total: number) {
    if (this.total !== undefined && this.total !== total)
      this.pending = undefined;
    this.total = total;
  }

  unfiled(rows: { id: string }[]) {
    this.pending = new Set(rows.map((p) => p.id));
  }

  restored(rows: [string, string[]][]) {
    if (!this.pending) return;
    for (const [id, albums] of rows) {
      if (albums.every((a) => this.automatic(a))) this.pending.add(id);
      else this.pending.delete(id);
    }
  }

  private automatic(id: string) {
    return this.albums.get(id)?.title.trim() === "自動上傳";
  }

  fromCache(photos: { id: string }[], lookup: Memberships) {
    if (photos.length !== this.total) return;
    const pending = new Set<string>();
    for (const { id } of photos) {
      const sets = lookup(id);
      if (!sets) return;
      if (sets.every((a) => this.automatic(a))) pending.add(id);
    }
    this.pending = pending;
  }

  listed(id: string, photos: { video?: boolean }[]) {
    const album = this.albums.get(id);
    if (!album || this.until.has(id)) return;
    const videos = photos.filter((p) => p.video).length;
    this.albums.set(id, { ...album, count: photos.length - videos, videos });
  }

  // A series of rapid writes compounds against the last verified result.
  private adjust(id: string, video: boolean, delta: number) {
    const a = this.albums.get(id);
    if (!a) return;
    const key = video ? "videos" : "count";
    this.albums.set(id, { ...a, [key]: Math.max(0, (a[key] ?? 0) + delta) });
    this.until.set(id, Date.now() + grace);
  }

  admin(id: string, removed: boolean, title: string | null) {
    const album = this.albums.get(id);
    if (!album || (!removed && !title)) return;
    const automatic = this.automatic(id);
    if (removed) this.albums.delete(id);
    else if (title) this.albums.set(id, { ...album, title });
    if (
      (removed && !automatic && (album.count > 0 || album.videos !== 0)) ||
      (!removed && this.automatic(id) !== automatic)
    )
      this.pending = undefined;
    this.until.set(id, Date.now() + grace);
  }

  apply(plan: AlbumIntent, ids: Set<string>, lookup: Memberships) {
    const adding = plan.mode !== "remove" && !!plan.to;
    const removing = plan.mode === "remove" || plan.mode === "move";
    const seen = plan.counted;
    if (adding && ids.size && plan.title && !this.albums.has(plan.to)) {
      this.albums.set(plan.to, {
        id: plan.to,
        title: plan.title,
        count: 0,
        videos: 0,
      });
    }
    for (const p of plan.photos ?? []) {
      const id = p.id;
      if (!ids.has(id)) continue;
      const source = plan.fromById?.get(id) ?? plan.from;
      if (adding && !seen?.added.has(id)) {
        if (!plan.existingIds?.has(id)) this.adjust(plan.to, !!p.video, 1);
        seen?.added.add(id);
      }
      if (removing && !seen?.removed.has(id)) {
        this.adjust(source, !!p.video, -1);
        seen?.removed.add(id);
      }
      if (!this.pending) continue;
      if (adding && !this.automatic(plan.to)) this.pending.delete(id);
      else if (removing && !this.automatic(source)) {
        const sets = lookup(id);
        if (!sets) this.pending = undefined;
        else if (sets.every((a) => a === source || this.automatic(a)))
          this.pending.add(id);
        else this.pending.delete(id);
      }
    }
  }

  deleted(ids: Set<string>, lookup: (id: string) => Item | undefined) {
    if (this.total !== undefined) this.total = subtract(this.total, ids.size);
    for (const id of ids) {
      this.pending?.delete(id);
      const row = lookup(id);
      if (row)
        for (const album of new Set(row.albums))
          this.adjust(album, !!row.video, -1);
    }
  }

  // The raw Flickr catalogue still includes locally hidden files. Subtract
  // them here only, so restoring an item or later purging it cannot count twice.
  view(trash: Hidden[]) {
    const visible = new Map(this.albums);
    let pending = this.pending?.size;
    for (const p of trash) {
      if (pending && this.pending?.has(p.id)) pending--;
      for (const { id } of p.originals) {
        const a = visible.get(id);
        if (!a) continue;
        const key = p.video ? "videos" : "count";
        if (a[key] != null)
          visible.set(id, { ...a, [key]: subtract(a[key], 1) });
      }
    }
    return {
      albums: [...visible.values()],
      total:
        this.total === undefined
          ? undefined
          : subtract(this.total, trash.length),
      pending,
    };
  }
}
