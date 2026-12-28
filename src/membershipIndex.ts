import type { AlbumIntent } from "./albumChecks";
import { deadline } from "./retention";

export type AlbumRow = {
  ids: string[];
  expires: number;
  uncertain?: boolean;
  staleAlbums?: string[];
};
export const grace = 86_400_000;
export function needsRefresh(row: AlbumRow, now = Date.now()) {
  return !!row.uncertain || !!row.staleAlbums?.length || row.expires <= now;
}

// Only complete per-photo lists are indexed, including confirmed empty lists.
// The reverse map covers cached items, never proof of a complete remote album.
export class MembershipIndex {
  readonly photos = new Map<string, AlbumRow>();
  readonly albums = new Map<string, Set<string>>();
  readonly pending = new Map<string, Promise<string[]>>();
  readonly deleted = new Set<string>();

  replace(id: string, row?: AlbumRow) {
    this.pending.delete(id);
    for (const a of this.photos.get(id)?.ids ?? []) {
      const members = this.albums.get(a);
      members?.delete(id);
      if (!members?.size) this.albums.delete(a);
    }
    if (!row) {
      this.photos.delete(id);
      return;
    }
    this.photos.set(id, row);
    for (const a of row.ids) {
      if (!this.albums.has(a)) this.albums.set(a, new Set());
      this.albums.get(a)!.add(id);
    }
  }

  received(id: string, ids: string[], expires = deadline("sets").expires) {
    if (!this.deleted.has(id))
      this.replace(id, { ids: [...new Set(ids)], expires });
  }

  // A delta does not renew the TTL of unrelated album memberships.
  patch(id: string, add?: string, remove?: string) {
    this.pending.delete(id);
    const row = this.photos.get(id);
    if (!row) return;
    const ids = new Set(row.ids);
    if (remove) ids.delete(remove);
    if (add) ids.add(add);
    const next = { ...row, ids: [...ids] };
    if (row.staleAlbums)
      next.staleAlbums = row.staleAlbums.filter(
        (a) => a !== add && a !== remove,
      );
    this.replace(id, next);
  }

  apply(plan: AlbumIntent, ids: Set<string>) {
    const affected = new Set<string>();
    for (const id of ids) {
      const from =
        plan.mode === "move" || plan.mode === "remove"
          ? (plan.fromById?.get(id) ?? plan.from)
          : "";
      const to = plan.mode === "remove" ? "" : plan.to;
      if (from) affected.add(from);
      if (to) affected.add(to);
      this.patch(id, to, from);
    }
    return affected;
  }

  // A completed virtual list detects external changes to *negative* cache
  // entries too. Absence is never evidence of which album a photo joined.
  reconcileUnfiled(
    rows: { id: string; album?: string }[],
    automatic: Set<string>,
  ) {
    const pending = new Map(rows.map((p) => [p.id, p.album]));
    const stale = new Set<string>();
    for (const [id, row] of this.photos) {
      if (row.uncertain) continue;
      const expected = row.ids.every((a) => automatic.has(a));
      const kind = pending.get(id);
      if (
        pending.has(id) === expected &&
        !(kind === "完全無相簿" && row.ids.length) &&
        !(kind === "僅自動上傳" && !row.ids.length)
      )
        continue;
      this.pending.delete(id);
      this.photos.set(id, { ...row, uncertain: true });
      stale.add(id);
    }
    return stale;
  }

  // A changed catalogue count is a hint, not evidence of removals. A subsequent
  // complete listing can settle that album without N per-item context requests.
  suspect(album: string, touched: Set<string>) {
    for (const id of this.albums.get(album) ?? []) {
      const row = this.photos.get(id)!;
      if (row.staleAlbums?.includes(album)) continue;
      this.photos.set(id, {
        ...row,
        staleAlbums: [...(row.staleAlbums ?? []), album],
      });
      touched.add(id);
    }
  }

  reconcile(album: string, members: Set<string>) {
    const touched = new Set<string>();
    for (const id of [...(this.albums.get(album) ?? [])]) {
      if (members.has(id)) {
        if (!this.photos.get(id)?.staleAlbums?.includes(album)) continue;
        this.patch(id, album);
      } else this.patch(id, undefined, album);
      touched.add(id);
    }
    for (const id of members) {
      if (!this.photos.has(id) || this.albums.get(album)?.has(id)) continue;
      this.patch(id, album);
      touched.add(id);
    }
    return touched;
  }
}
