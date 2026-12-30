import { shortAlbumTail, type MemberPage } from "./membershipPages";
import type { AlbumIntent } from "./albumChecks";
import { applyCatalog, type Album, type CatalogChange } from "./albumAdmin";
import { includeAdded } from "./basket";
import {
  affectedDays,
  cameraDay,
  mergeDays,
  project,
  readDays,
  reconcile,
  UNKNOWN,
  virtualCounts,
  type DayPage,
  type Mutation,
  type Photo,
  type VerifiedFields,
} from "./reload";

export const unfiled = "@unfiled";
type ScanReport = {
  step: number;
  completed?: [string, string[], number] | null;
  status: string;
  photos: Photo[] | null;
  plain: number;
  automatic: number;
};
// Display-only evidence. Never feed a short album into membership checks,
// the account inventory or a destructive preview.
type CountGap = {
  reported: number;
  received: number;
  tail: MemberPage;
  retained: boolean;
};
export type Frame = {
  gap?: CountGap;
  src: string;
  photos: Photo[];
  total: number;
  loaded: number;
  pages: number;
  scan: ScanReport | null;
};
export const emptyFrame = (src = ""): Frame => ({
  src,
  photos: [],
  total: 0,
  loaded: 0,
  pages: 0,
  scan: null,
});
export type Activity = {
  rebuilding?: boolean;
  syncing?: boolean;
  waiting?: boolean;
  text: string;
  error?: boolean;
  pagination?: boolean;
  catalog?: boolean;
  deferred?: boolean;
  paused?: boolean;
};
type Host = {
  read: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  blocked: () => boolean;
  selection: () => Iterable<string>;
  restore?: (items: Photo[]) => Promise<Photo[]>;
  publish: (view: Frame) => void;
  // Only accepted live results. Cached frames and local projections must not
  // undo a newer sidebar change when the user navigates.
  listed?: (src: string, total: number, rows?: Photo[]) => void;
  catalog: (albums: Album[]) => void;
  scanCheckpoints?: (albums: Album[]) => Promise<Record<string, unknown>>;
  completeAlbum?: (album: Album, ids: Set<string>) => void;
  status: (activity: Activity | null) => void;
  deleted: Set<string>;
  waiting: Map<string, VerifiedFields>;
};
type PhotoPage = [Photo[], number, number, string[]];
const obsolete = Symbol("obsolete");
class PaginationDrift extends Error {}
class CatalogDrift extends PaginationDrift {}
class CatalogUnavailable extends Error {}
class IncompleteAlbum extends PaginationDrift {}
const dayBudget = Symbol("daily search would exceed album cost");
const retryDelays = [2500, 8000, 20000];
const age = 120_000;
const virtualAge = 30_000;
type Head = [number, string[]];
function sameHead(before: Head | undefined, [total, ids]: Head) {
  return (
    !!before &&
    total === before[0] &&
    ids.length === Math.min(total, 500) &&
    ids.length === before[1].length &&
    ids.every((id, i) => id === before[1][i])
  );
}
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// Only the target, actual sources and the virtual membership list can change.
// In particular, album writes never change the all-photos inventory.
function affectedAlbums(plan: AlbumIntent, ids: Set<string>) {
  const affected = new Set([unfiled]);
  if (plan.to) affected.add(plan.to);
  if (plan.mode === "move" || plan.mode === "remove")
    for (const id of ids) {
      const source = plan.fromById?.get(id) ?? plan.from;
      if (source) affected.add(source);
    }
  return affected;
}

// One worker per account. Every await is a cancellation boundary, including
// the last page: a slow response must never paint a different album.
export class LibraryIndex {
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private tail = Promise.resolve();
  private paused = false;
  private cache = new Map<string, { view: Frame; time: number }>();
  private current = emptyFrame();
  private virtualHead?: Head;
  private albums: Album[] = [];
  private needList = false;
  private partial = false;
  private probe?: ReturnType<typeof setTimeout>;
  private probeQueued = false;
  // Only a write creates a cross-view obligation. An interrupted read
  // (including an unfiled scan) belongs to the view that requested it.
  private catalogDirty = false;
  private catalogRevision = 0;
  private full = false;
  private forceLive = false;
  private syncing = false;
  private report(activity: Activity) {
    this.host.status({
      ...activity,
      rebuilding: this.full,
      syncing: this.syncing || !this.full,
    });
  }
  private days = new Set<string>();
  private pendingCatalog = new Map<string, CatalogChange>();
  private overlays = new Map<string, Photo | null>();
  private synced = 0;
  private changedAt = 0;
  private lastWrite = 0;
  private retryAt = 0;
  private stopped = false;
  private deferred = false;
  constructor(private host: Host) {}
  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.epoch++;
    this.paused = false;
  }
  close() {
    this.cancel();
    clearTimeout(this.probe);
    this.probe = undefined;
    this.partial = this.probeQueued = false;
    this.cache.clear();
    this.virtualHead = undefined;
    this.forceLive = false;
    this.current = emptyFrame();
    this.albums = [];
    this.days.clear();
    this.pendingCatalog.clear();
    this.overlays.clear();
    this.catalogDirty = this.needList = false;
    this.full = this.stopped = this.deferred = false;
    this.synced = this.changedAt = this.lastWrite = 0;
    this.host.status(null);
  }
  start(albums: Album[], partial = false) {
    this.close();
    this.albums = albums;
    this.partial = partial;
    // Never persist an incomplete login as a replacement for the trusted list.
    if (!partial) this.host.catalog(albums);
    else this.probe = setTimeout(() => this.retryCatalog(), 30_000);
    this.open("");
  }
  private installCatalog(list: Album[], src: string) {
    const old = new Map(this.albums.map((a) => [a.id, a]));
    let changed = false,
      currentChanged = false;
    for (const a of list) {
      const b = old.get(a.id);
      old.delete(a.id);
      if (
        !b ||
        a.count !== b.count ||
        a.videos !== b.videos ||
        a.updated !== b.updated ||
        (a.title.trim() === "自動上傳") !== (b.title.trim() === "自動上傳")
      ) {
        changed = true;
        if (a.id === src && b) currentChanged = true;
        this.cache.delete(a.id);
      }
    }
    for (const id of old.keys()) this.cache.delete(id);
    changed ||= old.size > 0;
    if (changed) this.cache.delete(unfiled);
    this.albums = list;
    return { changed, currentChanged };
  }

  // Do not discard the filmstrip, active group or cached photos for a pure reorder.
  acceptOrder(list: Album[]) {
    this.catalogRevision++;
    const src = this.current.src;
    const { changed, currentChanged } = this.installCatalog(list, src);
    this.host.catalog(list);
    if (src && src !== unfiled && !list.some((a) => a.id === src))
      this.open("");
    else if (currentChanged || (changed && src === unfiled)) this.sync([]);
  }
  retryCatalog() {
    if (!this.partial) return;
    clearTimeout(this.probe);
    this.probe = undefined;
    // Do not interrupt paging or restart a pending check on navigation.
    if (this.timer) {
      if (!this.needList) this.probeQueued = true;
      return;
    }
    this.needList = true;
    this.schedule(0);
  }
  private display(frame: Frame, complete = false) {
    this.current = frame;
    this.host.publish(frame);
    if (!complete) return;
    this.synced = Date.now();
    this.cache.delete(frame.src);
    this.cache.set(frame.src, { view: frame, time: this.synced });
    // A complete account is also the inventory for the weekly job. It must
    // not evict itself or compete with recently viewed individual albums.
    let size = 0,
      count = 0;
    for (const [id, { view }] of [...this.cache].reverse()) {
      if (!id) {
        if (view.photos.length > 100_000) this.cache.delete(id);
        continue;
      }
      if (size + view.photos.length > 25_000 || count >= 5) {
        this.cache.delete(id);
        continue;
      }
      size += view.photos.length;
      count++;
    }
  }
  inventory() {
    if (
      !this.current.src &&
      this.synced &&
      this.current.loaded === this.current.pages
    )
      return this.current.photos;
    return this.cache.get("")?.view.photos;
  }
  private kept() {
    const ids = new Set(this.host.selection());
    for (const { view } of this.cache.values())
      for (const p of view.photos) ids.add(p.id);
    for (const p of this.current.photos) ids.add(p.id);
    return [...ids];
  }
  open(src: string) {
    this.cancel();
    this.stopped = this.deferred = false;
    this.changedAt = 0;
    this.forceLive = false;
    this.days.clear();
    this.overlays.clear();
    const hit = this.cache.get(src);
    this.synced = hit?.time ?? 0;
    if (hit) {
      this.cache.delete(src);
      this.cache.set(src, hit);
    }
    this.display(hit?.view ?? emptyFrame(src));
    this.full = !hit || Date.now() - hit.time >= age;
    // A cold album can read its own pages immediately. Settle any outstanding
    // write afterwards, even if the user keeps switching between albums.
    this.needList = this.catalogDirty && (!this.full || src === unfiled);
    // An older large account can use the same live catalogue and head check
    // as foreground sync. A changed count or ordering still forces a rebuild.
    if (
      !src &&
      this.full &&
      hit &&
      hit.view.pages > 3 &&
      hit.view.loaded === hit.view.pages
    ) {
      this.needList = true;
      this.full = false;
    }
    if (this.full && hit?.view.gap) {
      this.needList = true;
      this.full = false;
    }
    if (src === unfiled && (!hit || Date.now() - hit.time >= virtualAge)) {
      this.needList = true;
      if (hit) this.full = false;
    }
    if (this.full || this.needList) this.schedule(80);
    else if (this.probeQueued) this.retryCatalog();
    else this.host.status(null);
  }
  // Recheck a stale view on return to the window, never on each click.
  onFocus(days: string[]) {
    if (
      !this.stopped &&
      !this.paused &&
      !this.timer &&
      Date.now() - this.synced >=
        (this.current.src === unfiled ? virtualAge : age)
    ) {
      if (this.current.src === unfiled && this.current.scan) {
        // Check for cross-device changes without replaying the account scan.
        this.needList = true;
        this.schedule(100);
      } else this.sync(days);
    }
  }
  sync(days: string[], full = false) {
    if (this.timer && !this.stopped && !this.paused) return;
    this.needList = true;
    this.forceLive ||= full;
    this.full ||=
      this.deferred ||
      full ||
      this.current.src === unfiled ||
      !this.synced ||
      (!this.current.scan && !this.current.gap && this.current.pages <= 1);
    for (const d of days) this.days.add(d);
    this.schedule(100);
  }
  pause() {
    this.paused = !this.paused;
    if (this.paused) this.report({ text: "背景索引已暫停", paused: true });
    else this.report({ text: "繼續背景同步…" });
  }
  // The user may have navigated since the write. Project against the current
  // album, never against the album which was open when verification began.
  verifiedAlbum(plan: AlbumIntent, ids: Set<string>) {
    const { src } = this.current;
    const special = src === unfiled;
    const removing = plan.mode === "move" || plan.mode === "remove";
    const automatic =
      special &&
      (
        this.albums.find((a) => a.id === plan.to)?.title ?? plan.title
      ).trim() === "自動上傳";
    const leaving = special
      ? undefined
      : new Set(
          [...ids].filter(
            (id) =>
              removing &&
              !!src &&
              (plan.fromById?.get(id) ?? plan.from) === src,
          ),
        );
    const leave = special
      ? !automatic && plan.mode !== "remove"
      : !!leaving?.size;
    const added =
      src && !special && plan.mode !== "remove" && plan.to === src
        ? (plan.photos ?? []).filter((p) => ids.has(p.id))
        : [];
    this.changed(
      {
        kind: "album",
        ids,
        automatic,
        leave,
        leaving,
        affectedAlbums: affectedAlbums(plan, ids),
      },
      added,
      plan.mode === "remove" || (plan.mode === "move" && automatic),
    );
  }
  unresolvedAlbum(plan: AlbumIntent, ids: Set<string>, pagination = false) {
    const affected = affectedAlbums(plan, ids);
    if (pagination) {
      for (const id of affected) this.cache.delete(id);
      this.needList = true;
      // A membership scan just failed on these same pages. Keep a usable
      // view intact and let an explicit sync (or a new edit) resume work.
      if (affected.has(this.current.src) && this.synced) {
        this.cancel();
        this.full = false;
        this.deferred = this.stopped = true;
        this.host.status({
          error: true,
          syncing: true,
          deferred: true,
          text: "相簿歸屬待確認",
        });
      }
      return;
    }
    this.changed({
      kind: "uncertain",
      ids,
      error: "相簿歸屬未完全核實。",
      affectedAlbums: affectedAlbums(plan, ids),
    });
  }
  restored(ids: Set<string>, affected: Set<string>, failed: boolean) {
    if (!affected.size && !failed) return;
    // Restoring membership cannot change the account inventory. On failure
    // a create may have reached Flickr without returning the new album ID.
    const affectedAlbums = new Set([unfiled, ...affected]);
    if (failed)
      for (const key of [...this.cache.keys(), this.current.src])
        if (key) affectedAlbums.add(key);
    this.changed({ kind: "uncertain", ids, error: "", affectedAlbums });
  }
  // Only verified local changes are projected. Coalesce their readbacks, never
  // replay writes. Keep a dirty catalogue across navigation and new edits.
  changed(change: Mutation, added: Photo[] = [], rescan = false) {
    this.lastWrite = this.changedAt = Date.now();
    const before = this.current;
    const metadata =
      change.kind === "rename" ||
      change.kind === "exif" ||
      (change.kind === "batch" && !change.deleted.size && !change.error);
    if (metadata) {
      for (const entry of this.cache.values()) {
        const photos = project(entry.view.photos, change);
        entry.view = {
          ...entry.view,
          photos,
          scan: entry.view.scan && { ...entry.view.scan, photos },
        };
      }
    } else if ("affectedAlbums" in change && change.affectedAlbums) {
      for (const id of change.affectedAlbums) this.cache.delete(id);
    } else if (
      change.kind === "delete" ||
      (change.kind === "batch" && !change.error) ||
      (change.kind === "catalog" && !change.warning)
    ) {
      // Only verified deletions. Keep unrelated views warm, including the
      // complete account. Never turn a provisional album into a complete one.
      for (const [key, entry] of this.cache) {
        if (
          change.kind === "catalog" &&
          (key === change.album.id || key === unfiled)
        ) {
          this.cache.delete(key);
          continue;
        }
        const view = entry.view;
        const photos = project(view.photos, change);
        if (photos.length === view.photos.length) continue;
        if (key || view.total !== view.photos.length) this.cache.delete(key);
        else {
          const pages = Math.max(1, Math.ceil(photos.length / 500));
          entry.view = {
            ...view,
            photos,
            pages,
            loaded: pages,
            total: photos.length,
          };
        }
      }
    } else this.cache.clear();
    const indexed = includeAdded(before.photos, added);
    const photos = project(indexed, change);
    const special = before.src === unfiled;
    if (change.kind === "catalog") {
      this.pendingCatalog.set(change.album.id, change);
      this.albums = applyCatalog(this.albums, change);
      this.host.catalog(this.albums);
    }
    if (!metadata) {
      this.catalogDirty = this.needList = true;
      this.catalogRevision++;
    }
    if (
      change.kind === "catalog" &&
      change.removed &&
      before.src === change.album.id
    ) {
      this.open("");
      return;
    }
    if (change.kind === "album") {
      for (const p of added) this.overlays.set(p.id, p);
      if (change.leave)
        for (const id of change.leaving ?? change.ids)
          this.overlays.set(id, null);
    }
    const total = Math.max(
      0,
      before.total + photos.length - before.photos.length,
    );
    const trimmed =
      !before.src &&
      before.loaded === before.pages &&
      before.total === before.photos.length &&
      total < before.total;
    const pages = trimmed ? Math.max(1, Math.ceil(total / 500)) : before.pages;
    this.display({
      ...before,
      pages,
      loaded: trimmed ? pages : before.loaded,
      photos,
      total,
      scan: before.scan && { ...before.scan, photos, ...virtualCounts(photos) },
    });
    // A rename or EXIF edit does not change the album's pagination. Let
    // a running full read finish and overlay verified values on older pages.
    const membershipOnly =
      change.kind === "album" ||
      (change.kind === "uncertain" && !!change.affectedAlbums);
    if (
      (metadata || (!before.src && membershipOnly)) &&
      this.full &&
      this.timer &&
      !this.stopped
    )
      return;
    // A membership-only write leaves photo metadata unchanged. Keep pending
    // manual day refreshes and metadata work, but do not create duplicate ones.
    const confirmedDeletion =
      change.kind === "delete" ||
      (change.kind === "batch" && !change.error && !change.renamed.size);
    const days =
      membershipOnly || confirmedDeletion
        ? new Set<string>()
        : affectedDays(indexed, change);
    for (const d of days) this.days.add(d);
    this.full ||=
      !this.synced ||
      before.loaded < before.pages ||
      (change.kind === "uncertain" &&
        (!change.affectedAlbums || change.affectedAlbums.has(before.src))) ||
      (special && rescan) ||
      (!special && !!days.size && before.pages <= 1 && !this.overlays.size);
    this.schedule(750);
  }
  private schedule(ms: number, retry = 0) {
    this.cancel();
    const ticket = this.epoch;
    this.stopped = this.deferred = false;
    this.syncing = this.needList || this.days.size > 0 || !this.full;
    this.report({
      text: retry
        ? `Flickr 清單更新中，保留目前畫面，${ms / 1000} 秒後自動重試（${retry}/${retryDelays.length}）。請勿重送變更。`
        : this.full
          ? "背景建立索引…"
          : "背景同步…",
    });
    this.timer = setTimeout(() => {
      this.tail = this.tail.then(async () => {
        if (ticket !== this.epoch) return;
        try {
          await this.run(ticket, retry);
          if (ticket !== this.epoch) return;
          this.days.clear();
          this.full = false;
          this.forceLive = false;
          this.timer = undefined;
          // A membership edit may have arrived while paging through the
          // account. Finish the original read, then refresh only the catalogue.
          this.needList ||= this.catalogDirty || this.probeQueued;
          if (this.needList) this.schedule(750);
          else this.host.status(null);
        } catch (e) {
          if (ticket !== this.epoch || e === obsolete) return;
          if (e instanceof CatalogUnavailable) {
            this.timer = undefined;
            this.stopped = true;
            this.host.status({
              error: true,
              syncing: true,
              catalog: true,
              text: e.message,
            });
            return;
          }
          const pagination =
            e instanceof PaginationDrift ||
            /分頁|日期不符|總數變動|日期搜尋結果不完整/.test(String(e));
          // Never replay an entire multi-page album when a usable index
          // already exists and only the final count was inconsistent.
          if (
            pagination &&
            !(e instanceof IncompleteAlbum) &&
            retry < retryDelays.length
          ) {
            // During write propagation retry the affected days first, without
            // discarding the verified membership or replaying the mutation.
            if (
              !(e instanceof CatalogDrift) &&
              (!this.changedAt || retry === retryDelays.length - 1)
            )
              this.full = true;
            // A failed photo page doesn't invalidate a successful catalogue
            // read. Only repeat the catalogue for count drift or a virtual scan.
            this.needList ||=
              e instanceof CatalogDrift || this.current.src === unfiled;
            this.schedule(retryDelays[retry], retry + 1);
            return;
          }
          this.timer = undefined;
          this.stopped = true;
          const message = e instanceof PaginationDrift ? e.message : String(e);
          if (/HTTP 429/.test(message)) this.retryAt = Date.now() + 60_000;
          this.report({
            pagination,
            text: "背景同步未完成 · " + message,
            error: true,
          });
        }
      });
    }, ms);
  }
  private async run(ticket: number, retry: number) {
    const { host } = this;
    const src = this.current.src;
    const special = src === unfiled;
    const valid = () => {
      if (ticket !== this.epoch) throw obsolete;
    };
    async function wait(self: LibraryIndex) {
      valid();
      while (self.paused || host.blocked()) {
        await delay(150);
        valid();
      }
    }
    const read = async <T>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T> => {
      await wait(this);
      while (
        Date.now() < this.retryAt ||
        (await host.read<number>("usage")) >= 2900
      ) {
        valid();
        this.report({
          waiting: true,
          text: "接近請求上限，保留操作額度，稍後自動繼續",
        });
        for (let i = 0; i < 60; i++) {
          await delay(1000);
          valid();
        }
        await wait(this);
      }
      await wait(this);
      if (
        this.full &&
        (command === "photos" || command === "unfiled_step") &&
        (args?.page === 1 || command === "unfiled_step")
      )
        this.report({ text: "背景建立索引…" });
      const result = await host.read<T>(command, args);
      await wait(this);
      return result;
    };
    let matchedProjection = false;
    let checkedHead: Head | undefined;
    const recovering = this.partial;
    let list: Album[] | undefined;
    let catalogError: CatalogUnavailable | undefined;
    if (this.needList) {
      this.probeQueued = false;
      clearTimeout(this.probe);
      this.probe = undefined;
      let stamp: number;
      // A membership edit can arrive while this call waits for the
      // foreground lock. Do not replace a newer catalogue with its reply.
      do {
        stamp = this.catalogRevision;
        try {
          list = await read<Album[]>("refresh");
        } catch (e) {
          valid();
          if (!/相簿總數變動|相簿分頁重複/.test(String(e))) throw e;
          // The backend has already tried a fresh, independently paged list.
          // Never use partial results for membership or clear verified edits.
          catalogError = new CatalogUnavailable(String(e));
          list = undefined;
          if (stamp === this.catalogRevision)
            this.catalogDirty = this.needList = false;
          if (special || (!this.full && !this.days.size) || this.overlays.size)
            throw catalogError;
          break;
        }
        valid();
      } while (stamp !== this.catalogRevision);
    }
    if (list) {
      this.catalogDirty = false;
      for (const edit of this.pendingCatalog.values())
        list = applyCatalog(list, edit);
      this.pendingCatalog.clear();
      const { changed, currentChanged } = this.installCatalog(list, src);
      this.needList = false;
      this.partial = false;
      host.catalog(list);
      const album = list.find((a) => a.id === src);
      if (src && !special && !album) {
        this.open("");
        return;
      }
      if (album) {
        const photoCount = this.current.photos.filter((p) => !p.video).length;
        const countsMatch =
          album.count === photoCount &&
          (album.videos == null ||
            this.current.total === album.count + album.videos);
        const gap = this.current.gap;
        if (gap && !this.full) {
          // A stale reported total alone must not trigger another full scan.
          // Recheck the end cheaply, and rescan if the server view changed.
          if (this.overlays.size || currentChanged) this.full = true;
          else {
            const last = await read<MemberPage>("member_page", {
              album: src,
              page: gap.tail.pages,
            });
            valid();
            const same = (a: string[], b: string[]) =>
              a.length === b.length && a.every((id, i) => id === b[i]);
            this.full =
              last.pages !== gap.tail.pages ||
              last.total !== gap.reported ||
              !same(last.ids, gap.tail.ids) ||
              !same(last.videos, gap.tail.videos);
          }
        }
        matchedProjection =
          !gap &&
          countsMatch &&
          !!this.overlays.size &&
          !!this.synced &&
          this.current.loaded === this.current.pages;
        // A new album and the source count can propagate at different times.
        // Retry the catalogue alone before requesting every source page.
        if (!countsMatch && this.overlays.size && !this.full && retry < 2)
          throw new CatalogDrift(
            `相簿清單尚未一致，Flickr 回報 ${album.count} 張照片，目前索引 ${photoCount} 張。`,
          );
        // A persistent stale catalogue should get one actual listing,
        // not send the user back through the same catalogue retry loop.
        if (!countsMatch && !gap) this.full = true;
        // A remote edit may replace IDs while keeping both media counts.
        // A date search cannot add or remove membership.
        if (currentChanged && !this.changedAt && !this.overlays.size)
          this.full = true;
      }
      if (special && !this.changedAt && !this.full) {
        if (changed) this.full = true;
        else {
          // A new unassigned upload changes no photoset. Only compare the
          // account head; it never authorizes an ID or sets membership.
          checkedHead = await read<Head>("index_head");
          valid();
          if (!sameHead(this.virtualHead, checkedHead)) {
            this.full = true;
            this.cache.delete("");
          }
        }
      }
      if (!src && !this.full && !this.changedAt && !recovering) {
        const [count, top] = await read<[number, string[]]>("index_head");
        valid();
        if (
          count !== this.current.total ||
          top.length !== Math.min(count, 500) ||
          top.some((id, i) => id !== this.current.photos[i]?.id)
        )
          this.full = true;
      }
    }
    // The server may still be serving pre-write search results. Avoid a
    // getInfo request for every item in a large rename just to confirm it twice.
    let verifiedReads = 0;
    const clean = async (items: Photo[]) =>
      reconcile(
        (host.restore ? await host.restore(items) : items).filter(
          (p) => !host.deleted.has(p.id),
        ),
        host.waiting,
        (id) => read<VerifiedFields>("photo_info", { id }),
        undefined,
        () => Date.now() - this.lastWrite < 30_000 || verifiedReads++ >= 10,
      );
    if (!this.full && this.days.size) {
      const days = new Set(this.days);
      const scope = new Map<string, string[]>();
      for (const p of this.current.photos) {
        const key = cameraDay(p.date);
        if (!days.has(key)) continue;
        if (!scope.has(key)) scope.set(key, []);
        scope.get(key)!.push(p.id);
      }
      // A search covers the entire account. Bound the number of searches
      // when an edit spans many days or a day contains many unrelated photos.
      const limit = special ? Infinity : Math.max(1, this.current.pages);
      if (
        !special &&
        (scope.size >= limit || (scope.has(UNKNOWN) && !this.changedAt))
      ) {
        if (matchedProjection) this.display(this.current, true);
        else this.full = true;
      } else {
        let calls = 0;
        const fresh = await readDays(
          new Set(scope.keys()),
          async (day, page) => {
            if (++calls > limit) throw dayBudget;
            return read<DayPage>("reload_day", {
              day,
              page,
              scope: scope.get(day),
            });
          },
        ).catch((error: unknown) => {
          if (error !== dayBudget) throw error;
          return null;
        });
        valid();
        // An account-wide day search can exceed the size of this album.
        // Discard the partial search, not the verified source membership.
        if (!fresh) {
          if (matchedProjection) this.display(this.current, true);
          else this.full = true;
        } else {
          if (days.has(UNKNOWN)) {
            for (const p of this.current.photos)
              if (cameraDay(p.date) === UNKNOWN) fresh.set(p.id, p);
          }
          const checked = await clean([...fresh.values()]);
          valid();
          const merged = mergeDays(
            this.current.photos,
            days,
            new Map(checked.map((p) => [p.id, p])),
          );
          if (merged.missing && !this.changedAt) this.full = true;
          else
            this.display(
              {
                ...this.current,
                photos: merged.items,
                scan: this.current.scan && {
                  ...this.current.scan,
                  photos: merged.items,
                },
              },
              true,
            );
        }
      }
    }
    // A partial metadata response must not erase a usable URL for the same
    // account, view and photo. A new, nonempty URL always wins.
    const previous = new Map<string, string>();
    if (this.full)
      for (const p of this.current.photos)
        if (p.thumb) previous.set(p.id, p.thumb);
    const keepPreview = (p: Photo) => {
      const old = !p.thumb && previous.get(p.id);
      return old ? { ...p, thumb: old } : p;
    };
    if (this.full && special) {
      let restart = true;
      const cached = this.forceLive
        ? undefined
        : await host.scanCheckpoints?.(this.albums);
      valid();
      const byId = new Map(this.albums.map((a) => [a.id, a]));
      const account = this.cache.get("")?.view;
      const baseline: Head | undefined =
        checkedHead ??
        (account
          ? [account.total, account.photos.slice(0, 500).map((p) => p.id)]
          : this.virtualHead);
      for (;;) {
        const { completed, ...report } = await read<ScanReport>(
          "unfiled_step",
          {
            cached: restart ? cached : undefined,
            restart,
            kept: restart ? this.kept() : [],
          },
        );
        valid();
        restart = false;
        if (completed) {
          const [albumId, ids, videos] = completed;
          const album = byId.get(albumId);
          if (
            album &&
            album.count === ids.length - videos &&
            album.videos === videos &&
            new Set(ids).size === ids.length
          )
            host.completeAlbum?.(album, new Set(ids));
        }
        if (report.photos) {
          const photos = await clean(
            report.photos
              .filter((p) => this.overlays.get(p.id) !== null)
              .map(keepPreview),
          );
          valid();
          this.virtualHead = baseline;
          if (
            checkedHead &&
            checkedHead[1].length === Math.min(500, checkedHead[0])
          )
            host.listed?.("", checkedHead[0]);
          host.listed?.(src, photos.length, photos);
          this.display(
            {
              src,
              photos,
              loaded: 1,
              pages: 1,
              total: photos.length,
              scan: { ...report, photos, ...virtualCounts(photos) },
            },
            true,
          );
          break;
        }
        this.report({
          text: report.status + " · 已核對 " + report.step + " 次",
        });
      }
    } else if (this.full) {
      const seen = new Set<string>();
      const rows: Photo[] = [];
      const progressive = !this.current.loaded;
      let videoCount = 0;
      let fullPrefix = true;
      let expected: number | undefined,
        pages = 1;
      for (let page = 1; page <= pages; page++) {
        const [part, total, n, videos] = await read<PhotoPage>("photos", {
          album: src,
          page,
          kept: page === 1 ? this.kept() : [],
        });
        valid();
        if (expected !== undefined && (expected !== total || pages !== n))
          throw new PaginationDrift(
            `第 ${page} 頁的總筆數或頁數已變動（${expected} 筆 / ${pages} 頁 → ${total} 筆 / ${n} 頁）。`,
          );
        expected = total;
        pages = Math.max(1, n);
        for (const p of part) {
          if (seen.has(p.id))
            throw new PaginationDrift(`第 ${page} 頁出現重複照片 ID ${p.id}。`);
          seen.add(p.id);
        }
        videoCount += videos.length;
        for (const id of videos) {
          if (seen.has(id))
            throw new PaginationDrift(`第 ${page} 頁出現重複影片 ID ${id}。`);
          seen.add(id);
        }
        const done = page === pages;
        const length = part.length + videos.length;
        if (!done && length !== 500) fullPrefix = false;
        // All earlier pages must be full, unique and from one stable set
        // of totals. Only real albums can keep a provisional display.
        const short =
          !!src &&
          done &&
          fullPrefix &&
          shortAlbumTail(pages, total, seen.size, length);
        if (seen.size > total || (done && seen.size !== total && !short)) {
          const reason = `第 ${page} 頁累計 ${seen.size} 筆，Flickr 回報共 ${total} 筆。`;
          if (src && this.synced && page > 1) throw new IncompleteAlbum(reason);
          throw new PaginationDrift(reason);
        }
        rows.push(...(await clean(part)).map(keepPreview));
        valid();
        if (done && src && !short && !this.partial && !this.overlays.size) {
          const album = this.albums.find((a) => a.id === src);
          const videosInSet = videoCount + rows.filter((p) => p.video).length;
          if (
            album &&
            album.count === total - videosInSet &&
            (album.videos == null || album.videos === videosInSet)
          )
            host.completeAlbum?.(album, seen);
        }
        if (done || (progressive && (page === 1 || page % 4 === 0))) {
          let photos = host.waiting.size
            ? rows.map((p) => {
                const fields = host.waiting.get(p.id);
                return fields ? { ...p, ...fields } : p;
              })
            : rows.slice();
          if (done && this.overlays.size) {
            photos = includeAdded(
              photos.filter((p) => this.overlays.get(p.id) !== null),
              [...this.overlays.values()].filter((p): p is Photo => !!p),
            );
          }
          const retained =
            short &&
            !!this.synced &&
            this.current.photos.some(
              (p) => !seen.has(p.id) && !this.overlays.has(p.id),
            );
          const gap = short
            ? {
                reported: total,
                received: seen.size,
                retained,
                tail: {
                  ids: part.filter((p) => !p.video).map((p) => p.id),
                  videos: [
                    ...videos,
                    ...part.filter((p) => p.video).map((p) => p.id),
                  ],
                  total,
                  pages,
                },
              }
            : undefined;
          const actual = retained
            ? this.current.total
            : Math.max(
                0,
                (short ? seen.size : total) +
                  photos.length -
                  (seen.size - videoCount),
              );
          if (
            !src &&
            done &&
            this.cache.has(unfiled) &&
            !sameHead(this.virtualHead, [
              actual,
              photos.slice(0, 500).map((p) => p.id),
            ])
          )
            this.cache.delete(unfiled);
          if (!gap && (done || (!src && page === 1)))
            host.listed?.(src, actual, done ? photos : undefined);
          this.display(
            {
              src,
              photos: retained ? this.current.photos : photos,
              loaded: page,
              pages,
              ...(gap && { gap }),
              total: actual,
              scan: null,
            },
            done,
          );
        }
        if (!done)
          this.report({ text: "背景索引 " + page + " / " + pages + " 頁" });
      }
    } else if (!this.full && !this.days.size) this.display(this.current, true);
    if (catalogError) {
      // The independent media read finished. A later catalogue check
      // should not replay a whole rebuild or an old date range.
      this.full = this.forceLive = false;
      this.days.clear();
      throw catalogError;
    }
    if (!this.needList) this.changedAt = 0;
    this.overlays.clear();
  }
}
