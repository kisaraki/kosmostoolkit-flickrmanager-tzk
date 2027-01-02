import { ui, formatMessage } from "./i18n";
import { DownloadDialog } from "./download";
import type { TransferLane } from "./transferQueue";
import { UploadPane } from "./upload";
import { SidebarCounts } from "./sidebarCounts";
import { needsRefresh } from "./membershipIndex";
import { Background } from "./background";
import type { CheckTrace } from "./albumVerifier";
import { Trash2, ArrowDownUp } from "lucide-react";
import { AlbumOrderDialog } from "./albumOrderDialog";
import {
  arrange,
  orderKey,
  orderModes,
  readOrder,
  sameCatalog,
  type AlbumOrder,
} from "./albumOrder";
import {
  TRASH,
  TrashDetails,
  TrashMenu,
  TrashDialog,
  trashRequest,
  type TrashPrompt,
  type TrashItem,
} from "./trash";
import { albumUnavailable } from "./membershipPages";
import { startWeekly } from "./weeklyJob";
import type { CacheStatus } from "./weekly";
import {
  restorePreviews,
  setCacheAccount,
  rememberCatalog,
  reconcileUnfiled,
  rememberAlbum,
  commitMemberships,
  markUncertain,
  cacheMutation,
  refreshFocus,
  syncMembership,
  syncMembershipBatch,
  membership,
  clearCache,
} from "./localCache";
import { signal, syncCommand } from "./signals";
import { CachedImage, PreviewRetry, retryThumbnails } from "./cachedImage";
import { RemoveDialog } from "./removeDialog";
import { Problem } from "./problem";
import { groupPicks, withoutPicks, type Origins } from "./removal";
import {
  useCallback,
  useState,
  useRef,
  useReducer,
  useMemo,
  useEffect,
} from "react";
import { createRoot } from "react-dom/client";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  Images,
  ArrowRight,
  Folder,
  ExternalLink,
  RefreshCw,
  LogOut,
  ArrowLeftRight,
  ShieldCheck,
  FolderMinus,
} from "lucide-react";
import {
  resumeRemoval,
  type RemovalProgress,
  type AlbumIntent,
  type Membership,
} from "./albumChecks";
import { AlbumVerifier, type Verification } from "./albumVerifier";
import { Progress, Result, type Notice } from "./feedback";
import { Find, Dates, Modal, Cover } from "./shared";
import { Studio } from "./studio";
import { Memberships } from "./memberships";
import { Updates } from "./updates";
import { SyncDialog } from "./syncDialog";
import { PhotoEditor, type Update } from "./photoEditor";
import type { Access, PhotoAction } from "./photoActions";
import { usePhotoView } from "./usePhotoView";
import { initialOptions } from "./browser";
import { useLibrary, useVisiblePage } from "./useLibrary";
import { batchCost, FLICKR_GRID_PAGE_SIZE, take } from "./common";
import { AlbumMenu, type AlbumTarget } from "./albumMenu";
import {
  albumList,
  filterAlbums,
  isDraft,
  type Album,
  type CatalogChange,
  type AlbumPreview,
} from "./albumAdmin";
import { SlideButton, SlideSettings, PlayerWindow } from "./slideshow";
import { defaults } from "./slides";
import { BatchStrip } from "./batchStrip";
import { albumActions } from "./batchActions";
import {
  selection,
  readDrafts,
  reconcileBasket,
  movePick,
  cleanupScope,
  updateSources,
  type AlbumCleanup,
  sources,
  type Basket,
  deletionPlan,
  type DeletionPlan,
} from "./basket";
import { BatchPhotos, type BatchResult } from "./batchPhotos";
import { DraftAlbum } from "./draftAlbum";
import {
  LibraryIndex,
  unfiled,
  emptyFrame,
  type Activity,
} from "./libraryIndex";
import {
  ALL,
  UNKNOWN,
  project,
  cameraDay,
  needsGroups,
  groupView,
  type VerifiedFields,
  type Photo,
  type Mutation,
} from "./reload";
function freshSets(id: string) {
  const row = membership(id);
  return row && !needsRefresh(row) ? row.ids : undefined;
}
type Login = {
  albums: Album[];
  gap: { reported: number; received: number } | null;
};
const browseHint = ui.albumListToBeVerifiedCurrently;

function Library() {
  const [slideSetup, configureSlides] = useState(false);
  const [settings, setSettings] = useState(defaults);
  const [cacheOwner, setOwner] = useState("");
  const [orderAccount, setOrderAccount] = useState("");
  const [weekly, setWeekly] = useState<CacheStatus>();
  const [cachePaused, pauseCache] = useState(false);
  const stopWeekly = useRef<() => void>(() => {});
  function stopCache() {
    stopWeekly.current();
    setOwner("");
    setWeekly(undefined);
    pauseCache(false);
  }
  const [session, sessionSet] = useState<"" | Access>("");
  const [editor, openEditor] = useState<{
    photo: Photo;
    op: PhotoAction;
    queue: Photo[];
    total: number;
  } | null>(null);
  const [albumMenu, openAlbumMenu] = useState<AlbumTarget | null>(null);
  const [sync, showSync] = useState(false);
  const lastId = useRef("");
  const confirmedDeleted = useRef(new Set<string>());
  const waiting = useRef(new Map<string, VerifiedFields>());
  const [catalogGap, setCatalogGap] = useState<Login["gap"]>(null);
  const pendingTrashRead = useRef(false);
  const [downloads, setDownloads] = useState<{
    items: Photo[];
    before: Basket;
    trash: boolean;
  }>();
  const [transferLanes, reportTransfers] = useState<TransferLane[]>([]);
  const [uploadOpen, showUpload] = useState(false);
  const canWrite = !catalogGap && (session === "write" || session === "delete");
  const [maintenance, manageIndex] = useState(false);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [frame, setFrame] = useState(emptyFrame);
  const { loaded, pages, total } = frame;
  const [inTrash, viewTrash] = useState(false);
  const [legacyTrash, setLegacyTrash] = useState<TrashItem[]>([]);
  const [trashAlbum, setTrashAlbum] = useState<string | null>(null);
  const [trashProblem, setTrashProblem] = useState("");
  const [trashRows, setTrashRows] = useState<TrashItem[]>([]);
  const [counts] = useState(() => new SidebarCounts());
  const [countVersion, recount] = useReducer((n: number) => n + 1, 0);
  const nav = useMemo(
    () => counts.view(trashRows),
    [counts, countVersion, trashRows],
  );
  const [trashPrompt, askTrash] = useState<TrashPrompt | null>(null);
  const [trashPoint, trashMenu] = useState<number[] | null>(null);
  const [trashProgress, setTrashProgress] = useState("");
  const trashMap = useMemo(
    () => new Map(trashRows.map((p) => [p.id, p])),
    [trashRows],
  );
  const src = inTrash ? TRASH : frame.src;
  const photos = useMemo(
    () =>
      inTrash
        ? trashRows
        : frame.photos.filter(
            (p) => !trashMap.has(p.id) && !confirmedDeleted.current.has(p.id),
          ),
    [inTrash, trashRows, trashMap, frame.photos],
  );
  const scan = frame.scan;
  const [activity, status] = useState<Activity | null>(null);
  const scanning = !!activity && !activity.error;
  const [search, setSearch] = useState(""),
    [kind, setKind] = useState<"date" | "uploaded">("date"),
    [range, setRange] = useState(["", ""]);
  const [media, setMedia] = useState<"all" | "photo" | "video">("all");
  const [normalBasket, setNormalBasket] = useState<Basket>(new Map());
  const [trashBasket, setTrashBasket] = useState<Basket>(new Map());
  const [cleanups, setCleanups] = useState<AlbumCleanup[]>([]);
  const cleanup = cleanups[0];
  const cleanupPicks = useMemo(
    () => cleanup && cleanupScope(normalBasket, cleanup),
    [normalBasket, cleanup],
  );
  // A completed batch may already have been cleared while verification ran.
  useEffect(() => {
    if (cleanup && !cleanupPicks?.done.size)
      setCleanups((queue) => queue.filter((item) => item !== cleanup));
  }, [cleanup, cleanupPicks]);
  function offerCleanup(label: string, done: ReadonlySet<string> = selected) {
    if (inTrash || !normalBasket.size || !done.size) return;
    const request = { label, before: normalBasket, done };
    setCleanups((queue) => [...queue, request]);
  }
  function answerCleanup(clear?: "all" | "done") {
    if (clear && cleanup)
      setNormalBasket((current) =>
        withoutPicks(current, cleanupScope(current, cleanup)[clear]),
      );
    setCleanups((queue) => queue.filter((item) => item !== cleanup));
  }
  const basket = inTrash ? trashBasket : normalBasket,
    setBasket = inTrash ? setTrashBasket : setNormalBasket;
  const [multi, setMulti] = useState<
    { op: "rename"; photos: Photo[] } | ({ op: "delete" } & DeletionPlan) | null
  >(null);
  const [drafts, setDrafts] = useState<Album[]>([]);
  const [draftEditor, editDraft] = useState<Album | null | "new">(null);
  const draftKey = useRef("");
  const [sorting, showOrder] = useState(false);
  const [ordering, setOrdering] = useState<AlbumOrder>({ mode: "name" });
  const catalogue = useMemo(
    () => albumList(nav.albums, drafts),
    [nav.albums, drafts],
  );
  const ordered = useMemo(
    () =>
      ordering.mode === "name"
        ? catalogue
        : arrange([...nav.albums, ...drafts], ordering),
    [catalogue, nav.albums, drafts, ordering],
  );
  const remote = useMemo(() => new Map(albums.map((a) => [a.id, a])), [albums]);
  const photoCount = useMemo(
    () => [...basket.values()].filter(({ photo }) => !photo.video).length,
    [basket],
  );
  const hasVideo = photoCount < basket.size;
  const selected = useMemo(() => new Set(basket.keys()), [basket]);
  const groupsBySource = useMemo(() => sources(basket), [basket]);
  function select(ids: Set<string>) {
    setBasket((prev) => selection(prev, ids, available, src));
  }
  function drop(ids: Set<string>) {
    setBasket((prev) => withoutPicks(prev, ids));
  }
  function resetAccount() {
    showUpload(false);
    pendingTrashRead.current = false;
    setCatalogGap(null);
    stopCache();
    setCacheAccount("");
    verifier.clear();
    index.close();
    counts.reset();
    recount();
    setFrame(emptyFrame());
    setMedia("all");
    configureSlides(false);
    setDownloads(undefined);
    setSettings(defaults);
    setCleanups([]);
    setNormalBasket(new Map());
    setTrashBasket(new Map());
    setTrashRows([]);
    setLegacyTrash([]);
    setTrashAlbum(null);
    setTrashProblem("");
    viewTrash(false);
    askTrash(null);
    trashMenu(null);
    setDrafts([]);
    showOrder(false);
    setOrdering({ mode: "name" });
    setOrderAccount("");
    draftKey.current = "";
    library.load();
  }
  function saveDrafts(rows: Album[]) {
    if (!draftKey.current) throw Error("本機空相簿儲存空間無法使用。");
    localStorage.setItem(draftKey.current, JSON.stringify(rows));
    setDrafts(rows);
  }
  function openTrashSelection(kind: "restore" | "purge", plan: DeletionPlan) {
    const items = plan.photos.map((p) => trashMap.get(p.id));
    if (!items.length || !items.every((p): p is TrashItem => !!p)) {
      notify(ui.pleaseSelectItemsFromTheDeleted);
      return;
    }
    askTrash({ kind, items });
  }
  function showTrash(items: TrashItem[]) {
    setTrashRows(items);
    const byId = new Map(items.map((p) => [p.id, p]));
    const ids = new Set(byId.keys());
    setNormalBasket((prev) => withoutPicks(prev, ids));
    setTrashBasket(
      (prev) =>
        new Map(
          [...prev].filter(([id, entry]) => {
            const current = byId.get(id);
            return (
              current &&
              "token" in entry.photo &&
              entry.photo.token === current.token
            );
          }),
        ),
    );
  }
  async function runTrash(
    prompt: TrashPrompt | "list" | "open",
    confirmation = "",
    startup = false,
  ) {
    const op =
      typeof prompt === "string"
        ? prompt
        : prompt.kind === "choose"
          ? "stage"
          : prompt.kind;
    const rows =
      typeof prompt === "string"
        ? []
        : prompt.kind === "choose"
          ? prompt.plan.photos
          : prompt.items;
    askTrash(null);
    setBusy(ui.verifyingDeletedAlbum);

    try {
      if ((op === "purge" || op === "empty") && session !== "delete")
        await changeAccess("delete");
      if ((op === "restore" || op === "stage" || op === "import") && !canWrite)
        await changeAccess("write");
      if (op !== "list" && op !== "open")
        setTrashProgress(
          ui.preparingToProcess + " " + rows.length + (" " + ui.item2),
        );
      const result = await trashRequest(
        op,
        setTrashProgress,
        rows,
        confirmation,
      );
      const visibleAgain = new Set(trashRows.map((p) => p.id));
      for (const p of result.items) visibleAgain.delete(p.id);
      if (!startup && op === "list" && visibleAgain.size) {
        markUncertain(visibleAgain);
        index.sync(scope.current);
      }
      showTrash(result.items);
      setLegacyTrash(result.legacy ?? []);
      setTrashAlbum(result.album ?? null);
      setTrashProblem(result.error || "");
      if (result.staged.length) markUncertain(new Set(result.staged));
      if (result.staged.length) verifier.supersede(result.staged);
      const restored = Object.entries(result.restored);
      if (restored.length || (op === "restore" && result.error)) {
        const ids = new Set(rows.map((p) => p.id));
        if (result.error) markUncertain(ids);
        const affected = syncMembershipBatch(
          restored,
          new Set(result.affected),
        );
        counts.restored(restored);
        recount();
        if (restored.length) affected.add(unfiled);
        index.restored(ids, affected, !!result.error);
      }
      const deleted = new Set(result.deleted);
      if (deleted.size) {
        counts.deleted(deleted, (id) => {
          const row = trashMap.get(id);
          return (
            row && { video: row.video, albums: row.originals.map((a) => a.id) }
          );
        });
        recount();
        for (const id of deleted) {
          confirmedDeleted.current.add(id);
          waiting.current.delete(id);
        }
        setNormalBasket((prev) => withoutPicks(prev, deleted));
        const change = {
          kind: "batch" as const,
          ids: deleted,
          deleted,
          renamed: new Map<string, string>(),
          error: result.error || "",
        };
        cacheMutation(change);
        verifier.supersede(deleted);
        if (!startup) index.changed(change);
      }
      const message = [
        result.staged.length
          ? ui.movedToFlickrTrash +
            " " +
            result.staged.length +
            (" " + ui.itemOriginalFlickrFileStillPreserved)
          : "",
        restored.length
          ? ui.restored + " " + restored.length + (" " + ui.items)
          : "",
        deleted.size
          ? (op === "open" ? ui.dailyCleanup : ui.permanentlyDelete) +
            (ui.completed2 + " ") +
            deleted.size +
            (" " + ui.items)
          : "",
        result.deferred
          ? ui.todayHas + " " + result.deferred + (" " + ui.cleanupQueueNotice)
          : "",
        result.error || "",
      ].join("");
      if (message)
        setNotice({
          text: message,
          success: !result.error && !result.deferred && op !== "open",
        });
      return deleted.size;
    } catch (e) {
      notify(ui.albumUnderDeletionPleaseCheckList + String(e));
      setTrashProblem(String(e));
      return 0;
    } finally {
      setTrashProgress("");
      if (!startup) setBusy("");
    }
  }
  function directDelete(plan: DeletionPlan) {
    askTrash(null);
    if (plan.photos.length > 1 || plan.limited || plan.videos)
      setMulti({ op: "delete", ...plan });
    else
      openEditor({ op: "delete", photo: plan.photos[0], queue: [], total: 1 });
  }
  function batchPhotos(op: PhotoAction, range?: ReadonlySet<string>) {
    if (catalogGap) return notify(browseHint);
    if (inTrash && op !== "delete") {
      notify(ui.pleaseFirstRestoreSelectedItemsThen);
      return;
    }
    if (!session || busy) return;
    if (hasVideo && op !== "delete") {
      notify(ui.filmstripContainsMediaPleaseRemoveMedia);
      return;
    }
    const plan = op === "delete" ? deletionPlan(basket, range) : undefined;
    const list = plan?.photos ?? chosen;
    if (!list.length) {
      notify(ui.pleaseAddPhotosOrVideosTo);
      return;
    }
    notify("");
    lastId.current = list[0].id;
    if (plan) {
      if (inTrash) openTrashSelection("purge", plan);
      else askTrash({ kind: "choose", plan });
    } else if (list.length > 1 && op === "rename")
      setMulti({ op, photos: list });
    else
      openEditor({
        op,
        photo: list[0],
        queue: list.slice(1),
        total: list.length,
      });
  }
  function nextEditor() {
    if (!editor?.queue.length) {
      openEditor(null);
      return;
    }
    const [photo, ...queue] = editor.queue;
    openEditor({ ...editor, photo, queue });
  }
  async function batchFinished(result: BatchResult) {
    setMulti(null);
    for (const id of result.deleted) {
      confirmedDeleted.current.add(id);
      waiting.current.delete(id);
    }
    for (const [id, title] of result.renamed)
      waiting.current.set(id, { ...waiting.current.get(id), title });
    const ids = new Set([...result.deleted, ...result.renamed.keys()]);
    setBasket((before) =>
      reconcileBasket(
        before,
        [...before.values()].map(({ photo }) => ({
          ...photo,
          title: result.renamed.get(photo.id) ?? photo.title,
        })),
        confirmedDeleted.current,
      ),
    );
    await refresh({ kind: "batch", ids, ...result });
  }
  const [page, go] = useState(1),
    [pageSize, setPageSize] = useState(FLICKR_GRID_PAGE_SIZE),
    [busy, setBusy] = useState(""),
    [notice, setNotice] = useState<Notice | null>(null);
  const dismiss = useCallback(
    (shown: Notice) =>
      setNotice((current) => (current === shown ? null : current)),
    [],
  );
  function notify(text: string, problem = false) {
    setNotice(text ? { text, problem } : null);
  }
  const [mode, action] = useState(""),
    [from, origin] = useState(""),
    [to, target] = useState(""),
    [find, setFind] = useState(""),
    [step, confirm] = useState(false);
  const [checkTrace, setCheckTrace] = useState<CheckTrace | null>(null);
  const [verification, showVerification] = useState<Verification | null>(null);
  const [usageError, setUsageError] = useState("");
  const [used, setUsed] = useState(0);
  const quotaLimit = 3000;
  const quotaPercent = Math.min(100, Math.max(0, (used / quotaLimit) * 100));
  const special = src === unfiled;
  useEffect(() => {
    let disposed = false;
    const check = () =>
      void invoke<number>("usage")
        .then((n) => {
          if (!disposed) {
            setUsed(n);
            setUsageError("");
          }
        })
        .catch((e) => {
          if (!disposed) setUsageError(String(e));
        });
    check();
    const timer = window.setInterval(check, busy ? 5000 : 30000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [!!busy]);
  const [options, setOptions] = useState(initialOptions);
  const incomplete = loaded < pages || !!frame.gap,
    match = (id: string) => remote.get(id),
    label = (id: string) =>
      id === TRASH
        ? ui.trash
        : id === unfiled
          ? ui.unfiledMedia2
          : match(id)?.title || ui.allPhotosAndVideos;
  const activeAlbum = match(src);
  const numberLabel = (n?: number) =>
    !session
      ? ""
      : n === undefined
        ? ui.toBeCounted
        : n.toLocaleString() + (" " + ui.items3);
  const autoAlbums = nav.albums.filter((a) => a.title.trim() === "自動上傳");
  const [preferredDay, pickDay] = useState<string>();
  const videoCount = useMemo(
    () => photos.reduce((n, p) => n + Number(!!p.video), 0),
    [photos],
  );
  const shownMedia = useMemo(
    () =>
      media === "all"
        ? photos
        : photos.filter((p) => !!p.video === (media === "video")),
    [media, photos],
  );
  const automaticGroups = needsGroups(
    activeAlbum
      ? (media === "video" ? 0 : activeAlbum.count) +
          (media === "photo" ? 0 : (activeAlbum.videos ?? 0))
      : !src && incomplete && media === "all"
        ? total
        : 0,
    shownMedia.length,
  );
  const grouped = groupView(automaticGroups, preferredDay);
  const { groups, day, filtered, pending, threads, fallback, monitor } =
    usePhotoView(
      src,
      shownMedia,
      grouped,
      preferredDay ?? "",
      kind,
      range,
      options,
    );
  const retained = useMemo(
    () =>
      day && day !== ALL && basket.size
        ? groupPicks(basket, shownMedia, day)
        : null,
    [basket, shownMedia, day],
  );
  const available = useMemo(
    () => new Map(filtered.map((p) => [p.id, p])),
    [filtered],
  );
  const dayIndex = groups.findIndex(([key]) => key === day);
  function changeDay(value: string) {
    notify("");
    pickDay(value);
    reset();
  }
  const groupToggle = !automaticGroups && shownMedia.length > 0 && (
    <button
      type="button"
      disabled={!!busy || pending}
      aria-pressed={grouped}
      title={
        grouped
          ? ui.displayAllDatesWithinTheSelected
          : ui.groupByShootingDateDisplayLatest
      }
      onClick={() => changeDay(grouped ? ALL : "")}
    >
      {grouped ? ui.ungroup : ui.groupByDateTaken2}
    </button>
  );
  const library = useLibrary(filtered, selected, select, go, undefined, true);
  const shownPage = useVisiblePage(
    page,
    library.items.length,
    go,
    pending,
    pageSize,
  );
  function reset() {
    library.clear();
    go(1);
  }
  function changeRange(v: string[]) {
    setNotice((prev) => (prev?.success ? null : prev));
    setRange(v);
    reset();
  }
  const lock = useRef(false);
  const picks = useRef(selected);
  picks.current = inTrash ? new Set(normalBasket.keys()) : selected;
  const [index] = useState(
    () =>
      new LibraryIndex({
        read: invoke,
        blocked: (): boolean => lock.current || verifier.active,
        selection: () => picks.current,
        restore: restorePreviews,
        publish: (v) => {
          setFrame(v);
          if (v.photos.length)
            setNormalBasket((prev) =>
              prev.size
                ? reconcileBasket(prev, v.photos, confirmedDeleted.current)
                : prev,
            );
        },
        listed: (id, total, rows) => {
          if (!id) {
            counts.inventory(total);
            if (rows) counts.fromCache(rows, freshSets);
          } else if (rows) {
            if (id === unfiled) {
              reconcileUnfiled(rows);
              counts.unfiled(rows);
            } else counts.listed(id, rows);
          }
          recount();
        },
        catalog: (list) => {
          setCatalogGap(null);
          counts.catalog(list);
          recount();
          rememberCatalog(list);
          setAlbums(list);
        },
        completeAlbum: rememberAlbum,

        status,
        deleted: confirmedDeleted.current,
        waiting: waiting.current,
      }),
  );
  function commitAlbum(plan: AlbumIntent, ids: Set<string>) {
    // Only the verified origin changes. Clearing is a separate local choice.
    setNormalBasket((prev) =>
      updateSources(prev, ids, plan.mode, plan.to, plan.fromById),
    );
    commitMemberships(plan, ids);
    counts.apply(plan, ids, freshSets);
    recount();
    index.verifiedAlbum(plan, ids);
  }
  const [verifier] = useState(
    () =>
      new AlbumVerifier({
        members: (album, page) => invoke("member_page", { album, page }),
        // Live read for IDs already known to this session. Never use cached sets.
        contexts: (id) => invoke<string[]>("photo_albums", { id }),
        read: (id) => invoke<Membership>("check_sync", { id }),
        usage: () => invoke<number>("usage"),
        observed: syncMembership,
        blocked: () => lock.current,
        status: showVerification,
        trace: setCheckTrace,
        finish: (plan, confirmed, missing, unsent, pagination) => {
          // In a partially dispatched transfer every target ID was verified
          // before the first source write. Keep unsent IDs in their sources.
          if (plan.mode === "move" && unsent.size) {
            commitMemberships({ ...plan, mode: "add" }, unsent);

            index.verifiedAlbum({ ...plan, mode: "add" }, unsent);
          }
          if (missing.size) markUncertain(missing, plan);
          if (confirmed.size) commitAlbum(plan, confirmed);
          if (missing.size) index.unresolvedAlbum(plan, missing, pagination);
        },
      }),
  );
  const dismissVerification = useCallback(
    (shown: Notice) => {
      if (shown.running || shown.retry) verifier.dismiss();
      else showVerification((current) => (current === shown ? null : current));
    },
    [verifier],
  );
  const scope = useRef<string[]>([]);
  scope.current =
    day && day !== ALL
      ? [day]
      : [
          ...new Set(
            take(library.items, shownPage, pageSize).map((p) =>
              cameraDay(p.date),
            ),
          ),
        ];
  useEffect(() => {
    if (!session || inTrash || uploadOpen) return;
    const focus = () => {
      // Only live Flickr data can affect the pending list.
      if (!lock.current && !verifier.active) index.onFocus(scope.current);
    };
    window.addEventListener("focus", focus);
    const visible = () => {
      if (document.visibilityState === "visible") focus();
    };
    document.addEventListener("visibilitychange", visible);
    const interval = window.setInterval(visible, 300000);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(interval);
    };
  }, [session, index, verifier, inTrash, uploadOpen]);
  useEffect(
    () => () => {
      verifier.clear();
      index.close();
    },
    [index, verifier],
  );
  function load(id: string) {
    if (catalogGap && (id === TRASH || id === unfiled))
      return notify(browseHint);
    if (id === TRASH || inTrash) {
      reset();
      pickDay(undefined);
      setOptions(initialOptions);
      setRange(["", ""]);
      setMedia("all");
      notify("");
      viewTrash(id === TRASH);
      if (id === TRASH) {
        void runTrash("list");
        return;
      }
    }
    if (id === src && (scanning || loaded)) {
      if (id === unfiled && !scanning) index.sync([]);
      else index.onFocus(scope.current);
      return;
    }
    reset();
    pickDay(undefined);
    notify("");
    if (id !== src) setOptions((o) => ({ ...o, text: "", min: 0 }));
    index.open(id);
  }
  const [keys, keysOpen] = useState(false),
    [forget, askForget] = useState(false),
    [saved, keyStatus] = useState<boolean | null>(null);
  const [albumTitle, nameAlbum] = useState(""),
    [description, describe] = useState(""),
    [primary, cover] = useState("");
  const draftTarget = drafts.find((a) => a.id === to);
  const newDestination = mode === "move" && to === "@new";
  const creating = mode === "create" || newDestination || !!draftTarget;
  const title = draftTarget?.title ?? albumTitle.trim();
  const visibleAlbums = useMemo(
    () => filterAlbums(ordered, search),
    [ordered, search],
  );
  const chosen = useMemo(
    () => [...basket.values()].map((x) => x.photo),
    [basket],
  );
  const mainPhoto = chosen.find((p) => p.id === primary);
  async function manageKeys() {
    try {
      keyStatus(await invoke<boolean>("key_saved"));
      askForget(false);
      keysOpen(true);
    } catch (e) {
      keyStatus(null);
      askForget(false);
      keysOpen(true);
      notify(String(e), true);
    }
  }
  async function clearKeys() {
    keysOpen(false);
    setBusy(ui.clearLocalKey);
    try {
      await invoke("forget_key");
      resetAccount();
      setAlbums([]);
      setOptions(initialOptions);
      reset();
      sessionSet("");
      setSearch("");
      notify(ui.flickrKeyRemovedFromThisComputer);
    } catch (e) {
      notify(String(e), true);
    } finally {
      setBusy("");
    }
  }
  async function changeAccess(access: Access, change = false): Promise<void> {
    if (catalogGap) throw Error(browseHint);
    const { albums: a, gap } = await invoke<Login>("login", { access, change });
    if (gap) throw Error(browseHint);
    rememberCatalog(a);
    setAlbums(a);
    if (access === "read") showUpload(false);
    sessionSet(access);
  }
  async function connect(access: Access, change = false) {
    setBusy(ui.pleaseCompleteFlickrAuthorizationInYour);
    notify("");
    try {
      const result = await invoke<Login>("login", { access, change });
      let list = result.albums;
      setAlbums(list);
      if (access === "read") showUpload(false);
      sessionSet(access);
      if (change) notify(ui.verifiedAndSavedFlickrKey);
      if (session) {
        if (result.gap) return;
        rememberCatalog(list);
        if (access === "delete" && session !== access) await runTrash("open");
        return;
      }
      lastId.current = "";
      confirmedDeleted.current.clear();
      waiting.current.clear();
      setOptions(initialOptions);
      resetAccount();
      setCatalogGap(result.gap);
      if (result.gap) {
        pendingTrashRead.current = true;
        counts.catalog(list);
        recount();
      }
      try {
        const account = await invoke<string>("account_id");
        setOrderAccount(account);
        const key = "tzk.empty." + account;
        await setCacheAccount(key);
        setOwner(key);
        setOrdering(readOrder(localStorage.getItem(orderKey(account))));
        setDrafts(readDrafts(localStorage.getItem(key)));
        draftKey.current = key;
      } catch (e) {
        notify(ui.unableToReadLocalAlbum + String(e));
      }
      changeRange(["", ""]);
      pickDay(undefined);
      const removed = result.gap ? 0 : await runTrash("open", "", true);
      if (removed)
        try {
          list = await invoke<Album[]>("refresh");
        } catch (e) {
          notify(
            ui.dailyCleanupCompleted +
              " " +
              removed +
              (" " + ui.itemAlbumListUpdateFailed) +
              String(e),
          );
        }
      index.start(list, !!result.gap);
    } catch (e) {
      notify(String(e), true);
    } finally {
      setBusy("");
    }
  }
  async function albumFinished(
    change: CatalogChange,
    preview: AlbumPreview | null,
  ) {
    const media = new Map(preview?.photos.map((p) => [p.id, p]));
    counts.deleted(change.ids, (id) => {
      const row = media.get(id);
      return (
        row && { video: row.video, albums: [change.album.id, ...row.others] }
      );
    });
    counts.admin(change.album.id, change.removed, change.renamed);
    recount();
    openAlbumMenu(null);
    for (const key of change.ids) {
      confirmedDeleted.current.add(key);
      waiting.current.delete(key);
    }
    setNormalBasket((before) =>
      reconcileBasket(
        before,
        [],
        confirmedDeleted.current,
        undefined,
        change.removed ? change.album.id : undefined,
      ),
    );
    if (change.renamed) setSearch("");
    await refresh(change);
    if (!change.warning && (change.renamed || change.removed))
      offerCleanup(change.renamed ? ui.renameAlbum : ui.deleteAlbum);
  }
  async function finished(photo: Photo, result: Update) {
    openEditor(null);
    if (result.kind === "delete") {
      confirmedDeleted.current.add(photo.id);
      waiting.current.delete(photo.id);
    } else if (result.kind === "rename")
      waiting.current.set(photo.id, {
        ...waiting.current.get(photo.id),
        title: result.title,
      });
    else
      waiting.current.set(photo.id, {
        title: result.info.title,
        date: result.info.date,
        thumb: result.info.thumb || photo.thumb,
      });
    setBasket((before) =>
      reconcileBasket(
        before,
        project([photo], { ...result, id: photo.id }),
        confirmedDeleted.current,
      ),
    );
    await refresh({ ...result, id: photo.id });
    if (editor?.queue.length) nextEditor();
  }

  // Album membership writes use commitAlbum after the read-only verification gate.
  // A failed read never causes a write to be submitted again.
  async function refresh(change?: Exclude<Mutation, { kind: "album" }>) {
    if (!change) {
      if (inTrash) {
        await runTrash("list");
        return;
      }
      refreshFocus();
      retryThumbnails();
      index.sync(scope.current);
      return;
    }
    if (
      change.kind === "delete" ||
      (change.kind === "batch" && change.deleted.size)
    ) {
      counts.deleted(
        change.kind === "delete" ? new Set([change.id]) : change.deleted,
        (id) => {
          const entry = normalBasket.get(id);
          const known = new Set(membership(id)?.ids);
          if (entry?.source) known.add(entry.source);
          return { video: entry?.photo.video, albums: [...known] };
        },
      );
      recount();
    }
    cacheMutation(change);
    if (change.kind === "catalog" && change.rescan) {
      const full = index.inventory();
      if (full) counts.fromCache(full, freshSets);
    }
    if (change.kind === "delete") verifier.supersede([change.id]);
    if (change.kind === "batch") verifier.supersede(change.deleted);
    if (change.kind === "catalog") verifier.supersede(change.ids);
    const ids = "ids" in change ? change.ids : new Set([change.id]);
    const admin = change.kind === "catalog" ? change : undefined;
    const partial = change.kind === "uncertain";
    const batchWarning = change.kind === "batch" && !!change.error;
    const message =
      change.kind === "batch"
        ? ui.verified + " " + ids.size + (" " + ui.itemChanged) + change.error
        : change.kind === "catalog"
          ? change.message
          : change.kind === "uncertain"
            ? change.error
            : change.kind === "delete"
              ? ui.deletedPhotoVerified + " " + change.id + "。"
              : change.kind === "exif"
                ? ui.replacedOriginalFileBackupPreserved
                : ui.verifiedNewTitle + change.title + "」。";
    if (admin?.removed && src === admin.album.id) {
      reset();
      pickDay(undefined);
    }
    index.changed(change, [], !!admin?.rescan);
    setBusy("");
    setNotice({
      text: message,
      problem: partial || !!admin?.warning || batchWarning,
      success: !partial && !admin?.warning && !batchWarning,
    });
  }
  function begin(m: string, draft?: Album) {
    if (catalogGap) return notify(browseHint);
    if (inTrash) {
      notify(ui.pleaseRestoreSelectedItemsBeforeChanging);
      return;
    }
    notify("");
    action(m);
    nameAlbum(draft?.title ?? "");
    describe("");
    cover([...selected][0] ?? "");
    origin(
      m === "create" || m === "add" || !allKnown
        ? ""
        : groupsBySource.size === 1
          ? [...groupsBySource.keys()][0]
          : "@origins",
    );
    target(draft?.id ?? "");
    confirm(false);
    setFind("");
  }
  const allKnown =
    groupsBySource.size > 0 &&
    [...groupsBySource.keys()].every((id) => !!match(id));
  const origins: [string, string[]][] = !from
    ? []
    : from === "@origins"
      ? [...groupsBySource]
      : [[from, [...selected]]];
  const applying = useRef(false);
  async function apply(removal?: Origins) {
    if (applying.current || busy || (mode === "remove" && !removal?.length))
      return;
    const batchOrigins = removal ?? origins;
    applying.current = true;
    action("");
    showVerification((current) => (current?.running ? current : null));
    const ids = new Set(
      removal ? removal.flatMap(([, keys]) => keys) : selected,
    );
    lastId.current = [...ids][0] ?? "";
    setBusy(
      ui.batchProcessingAndVerification +
        " " +
        ids.size +
        (" " + ui.itemDoNotCloseProgram),
    );
    notify("");
    const fromById = new Map(
      batchOrigins.flatMap(([source, keys]) =>
        keys.map((key) => [key, source] as const),
      ),
    );
    const label =
      creating && mode !== "move" ? ui.createAlbum : albumActions[mode];
    let plan: AlbumIntent = {
      onComplete: () => offerCleanup(label, ids),
      photos: chosen.filter((p) => ids.has(p.id)),
      mode,
      counted: { added: new Set(), removed: new Set() },
      from: removal ? removal[0][0] : from,
      fromById,
      to: creating ? "" : to,
      ids,
      remaining: [...ids],
      title: creating ? title : "",
    };
    const onProgress = new Channel<{
      text: string;
      created: string | null;
      writing: boolean;
    }>();
    let writing = false;
    let existing = 0;
    onProgress.onmessage = (event) => {
      if (event.created) plan.to = event.created;
      writing ||= event.writing;
      setBusy(event.text);
    };
    try {
      let error: string | undefined;
      try {
        type Receipt = {
          removal?: RemovalProgress;
          skipped?: string[];
          existing?: number;
          existingIds?: string[];
          created: string | null;
          error: string | null;
        };
        const receipt = await invoke<Receipt>("apply_batch", {
          mode: mode === "create" ? "add" : mode,
          origins: batchOrigins,
          target: creating
            ? { kind: "create", title, description }
            : mode === "remove"
              ? null
              : {
                  kind: "existing",
                  id: to,
                  overlap: [...ids].filter(
                    (id) =>
                      basket.get(id)?.source === to ||
                      membership(id)?.ids.includes(to),
                  ).length,
                },
          ids: creating
            ? [primary, ...[...ids].filter((id) => id !== primary)]
            : [...ids],
          onProgress,
        });
        existing = receipt.existing ?? 0;
        plan.existingIds = new Set(
          receipt.existingIds ?? (existing === ids.size ? ids : []),
        );
        writing = true;
        if (removal && receipt.skipped?.length) {
          // The source changed since preview. A skipped ID was never dispatched.
          commitMemberships(plan, new Set(receipt.skipped));
          for (const id of receipt.skipped) ids.delete(id);
          plan.remaining = [...ids];
          lastId.current = plan.remaining[0] ?? "";
        }
        if (receipt.created) {
          plan.to = receipt.created;
          setSearch("");
        }
        error = receipt.error ?? undefined;
        if (error && receipt.removal) {
          plan = resumeRemoval(plan, receipt.removal);
          // Dispatching any removal proves every target passed the write gate.
          // Partial and repeated readbacks share the same counted ID sets.
          if (plan.mode === "move")
            counts.apply({ ...plan, mode: "add" }, ids, freshSets);
          if (plan.confirmed?.size)
            counts.apply(plan, plan.confirmed, freshSets);
          recount();
        }
      } catch (e) {
        error = String(e);
      } finally {
        if (error && writing) markUncertain(ids, plan);
        // Ignore late channel events once verification or reload has taken over.
        onProgress.onmessage = () => {};
        if (draftTarget && plan.to) {
          const remaining = drafts.filter((a) => a.id !== draftTarget.id);
          try {
            saveDrafts(remaining);
          } catch {
            setDrafts(remaining);
            draftKey.current = "";
          }
        }
      }
      setBusy("");
      if (error === undefined) {
        verifier.supersede(ids);
        commitAlbum(plan, ids);
        plan.onComplete?.();
        setNotice({
          text: removal
            ? ui.verifiedRemove +
              " " +
              ids.size +
              (" " + ui.items) +
              (fromById.size > ids.size
                ? ui.other +
                  " " +
                  (fromById.size - ids.size) +
                  (" " + ui.itemsNotFromSourceNotSent)
                : "")
            : creating
              ? mode === "move"
                ? ui.verifiedTransfer +
                  " " +
                  ids.size +
                  (" " + ui.moveSelectionToNewAlbum) +
                  title +
                  "」。"
                : ui.verifiedNewAlbum +
                  title +
                  (ui.label + " ") +
                  ids.size +
                  (" " + ui.items)
              : ui.verified +
                " " +
                ids.size +
                (" " + ui.albumMembership) +
                (existing ? existing + (" " + ui.itemInTargetAlbumNotRe) : ""),
          success: true,
        });
      } else if (!writing) {
        if (albumUnavailable(error)) index.sync(scope.current);
        notify(error, true);
      } else if (creating && !plan.to) {
        // A name cannot identify the created album. Only reload the catalogue.
        await refresh({ kind: "uncertain", ids: new Set(), error });
      } else {
        plan.pageCounts = new Map(
          albums.map((a) => [
            a.id,
            Math.max(1, Math.ceil((a.count + (a.videos ?? 0)) / 500)),
          ]),
        );
        if (creating) plan.pageCounts.set(plan.to, Math.ceil(ids.size / 500));
        void verifier.add(plan, error);
      }
    } finally {
      applying.current = false;
    }
  }
  const blocked = !!(
    busy ||
    downloads ||
    slideSetup ||
    !session ||
    editor ||
    multi ||
    trashPrompt ||
    trashPoint ||
    albumMenu ||
    mode ||
    sync ||
    keys ||
    draftEditor ||
    sorting ||
    maintenance
  );
  lock.current = blocked;
  useEffect(() => {
    if (!pendingTrashRead.current || !session || catalogGap || busy) return;
    pendingTrashRead.current = false;
    // Recovery must not start a delayed permanent deletion.
    void runTrash("list");
  }, [session, catalogGap, busy]);
  const cacheState = useRef({ albums, scanning, cachePaused });
  cacheState.current = { albums, scanning, cachePaused };
  useEffect(() => {
    if (!cacheOwner || catalogGap) return;
    const stop = startWeekly(cacheOwner, {
      inventory: () => index.inventory(),
      albums: () => cacheState.current.albums,
      busy: () =>
        lock.current || cacheState.current.scanning || verifier.active,
      paused: () => cacheState.current.cachePaused,
      status: setWeekly,
      indexed: (photos) => {
        const current = confirmedDeleted.current.size
          ? photos.filter((p) => !confirmedDeleted.current.has(p.id))
          : photos;
        counts.inventory(current.length);
        counts.fromCache(current, freshSets);
        recount();
      },
    });
    stopWeekly.current = stop;
    return stop;
  }, [cacheOwner, index, verifier, catalogGap]);
  const invalid =
    !selected.size ||
    selected.size > 2900 ||
    (creating && (!mainPhoto || !title)) ||
    (!creating && mode !== "remove" && !match(to)) ||
    ((mode === "move" || mode === "remove") && !from) ||
    origins.some(([source]) => source === to);
  const calls =
    (mode === "remove" ? 0 : selected.size) +
    origins.reduce(
      (sum, [, keys]) => sum + batchCost("remove", keys.length),
      0,
    );
  const signalActivity =
    activity ??
    (catalogGap
      ? { error: true, syncing: true, catalog: true, text: browseHint }
      : null);
  const syncButton = syncCommand(
    signalActivity,
    special || !groups.length ? "list" : day === ALL ? "page" : "day",
    !!verification?.retry,
  );
  const minReads =
    (mode === "remove" ? 0 : Math.ceil(selected.size / 500)) +
    origins.length * 2;
  const link = (p: Photo) =>
    void invoke("view_photo", { id: p.id }).catch((e) =>
      notify(String(e), true),
    );
  return (
    <>
      <Studio<Photo>
        upload={
          canWrite && orderAccount
            ? {
                active: uploadOpen,
                toggle: showUpload,
                panel: (
                  <UploadPane
                    lanes={transferLanes}
                    report={reportTransfers}
                    key={orderAccount}
                    active={uploadOpen}
                    activate={() => showUpload(true)}
                    account={orderAccount}
                    busy={!!busy}
                    setBusy={setBusy}
                    syncing={scanning}
                    syncError={activity?.error ? activity.text : undefined}
                    finish={() => {
                      viewTrash(false);
                      reset();
                      setOptions(initialOptions);
                      setRange(["", ""]);
                      setMedia("all");
                      pickDay(undefined);
                      index.afterUpload();
                    }}
                    open={() => {
                      showUpload(false);
                      if (!special) load(unfiled);
                    }}
                  />
                ),
              }
            : undefined
        }
        slideshow={
          <SlideButton
            count={basket.size}
            busy={!!busy}
            open={() => configureSlides(true)}
          />
        }
        memberships={(it) =>
          inTrash ? (
            <TrashDetails item={trashMap.get(it.id)} />
          ) : (
            <Memberships
              key={it.id}
              id={it.id}
              albums={albums}
              open={load}
              paused={lock.current || verifier.active}
            />
          )
        }
        ready={!!session && (!special || !!scan?.photos?.length)}
        items={library.items}
        pending={pending}
        library={library}
        selected={selected}
        setSelected={select}
        options={options}
        setOptions={setOptions}
        scope={JSON.stringify([
          src,
          media,
          !!session,
          kind,
          range,
          day,
          library.subset,
        ])}
        batchStrip={
          session
            ? (marks) => (
                <BatchStrip
                  key={inTrash ? "trash" : "library"}
                  restore={
                    inTrash
                      ? (range) =>
                          openTrashSelection(
                            "restore",
                            deletionPlan(basket, range),
                          )
                      : undefined
                  }
                  move={(id, index) =>
                    setBasket((before) => movePick(before, id, index))
                  }
                  play={link}
                  photoCount={photoCount}
                  basket={basket}
                  label={label}
                  busy={!!busy}
                  marks={marks}
                  begin={begin}
                  browseOnly={!!catalogGap}
                  albumBlock={
                    catalogGap
                      ? browseHint
                      : !canWrite
                        ? ui.pleaseFirstSwitchToEditManage
                        : special && !scan?.photos
                          ? ui.pleaseWaitForUnfiledMediaComparison
                          : ""
                  }
                  download={(range) =>
                    setDownloads({
                      items: chosen.filter((p) => !range || range.has(p.id)),
                      before: basket,
                      trash: inTrash,
                    })
                  }
                  run={batchPhotos}
                  drop={drop}
                />
              )
            : undefined
        }
        onPhotoAction={batchPhotos}
        title={label(src)}
        hideCount={special && !scan?.photos}
        page={shownPage}
        pageSize={pageSize}
        setPageSize={setPageSize}
        go={go}
        image={(it) => it.thumb}
        busy={!!busy}
        top={
          <>
            <Updates disabled={!!busy} connected={!!session} />
            <button
              title={ui.settingsChangeOrRemoveThisMachine}
              disabled={!!busy}
              onClick={manageKeys}
            >
              {ui.apiKeys}
            </button>
            {session ? (
              <>
                <button
                  title={ui.searchForCloudStatusByPhoto}
                  disabled={!!busy}
                  onClick={() => showSync(true)}
                >
                  {ui.verifySync}
                </button>
                {inTrash && (
                  <button
                    disabled={!!busy}
                    onClick={() => void refresh()}
                    title={ui.readTrashList}
                    aria-label={ui.readTrashList}
                  >
                    <RefreshCw size={14} />
                  </button>
                )}
                <select
                  aria-label={ui.flickrPermissions}
                  title={
                    ui.switchPermissionsRequireReauthorizationManagementAnd
                  }
                  value={session}
                  disabled={!!busy || !!catalogGap}
                  onChange={(e) => connect(e.target.value as Access)}
                >
                  <option value="write">{ui.editAndManage}</option>
                  <option value="delete">{ui.manageAndDelete}</option>
                </select>
              </>
            ) : null}
          </>
        }
        left={
          <>
            <div className="sectiontitle">{ui.library}</div>
            <select
              className="media-filter"
              aria-label={ui.mediaType}
              title={ui.filterOnlyTheCurrentListWill}
              disabled={!session || !!busy}
              value={media}
              onChange={(e) => {
                setMedia(e.target.value as typeof media);
                changeDay("");
              }}
            >
              <option value="all">{ui.allMedia}</option>
              <option value="photo">{ui.photosOnly}</option>
              <option value="video">{ui.videosOnly}</option>
            </select>
            <button
              title={ui.browseAccountLibraryIncludingPhotosAnd}
              className={"nav " + (!src ? "current" : "")}
              onClick={() => {
                notify("");
                load("");
              }}
              disabled={!session || !!busy}
            >
              <Images size={16} />
              <span>{ui.allPhotosAndVideos}</span>
              <small>{numberLabel(nav.total)}</small>
            </button>
            <button
              className={"nav virtual-album " + (special ? "current" : "")}
              disabled={!session || !!busy || !!catalogGap}
              onClick={() => load(unfiled)}
              title={catalogGap ? browseHint : ui.showOnlyPhotosAndVideosNot2}
            >
              <FolderMinus size={16} />
              <span>{ui.unfiledMedia2}</span>
              <small>
                {catalogGap ? ui.toBeVerified : numberLabel(nav.pending)}
              </small>
            </button>
            <button
              title={
                catalogGap
                  ? browseHint
                  : trashProblem
                    ? ui.trashHasNotBeenFullyVerified
                    : legacyTrash.length
                      ? ui.aLegacyListIsWaitingTo
                      : ui.thisFlickrAlbumIsCreatedOn
              }
              className={"nav " + (inTrash ? "current" : "")}
              disabled={!session || !!busy || !!catalogGap}
              onClick={() => load(TRASH)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (session && !busy && !catalogGap)
                  trashMenu([e.clientX, e.clientY]);
              }}
            >
              <Trash2 size={16} />
              <span>{ui.trash}</span>
              <small>
                {catalogGap || trashProblem
                  ? ui.toBeVerified
                  : numberLabel(trashRows.length)}
                {legacyTrash.length ? " " + ui.legacy : ""}
              </small>
            </button>
            {autoAlbums.length ? (
              autoAlbums.map((a) => (
                <button
                  key={a.id}
                  className={"nav " + (src === a.id ? "current" : "")}
                  disabled={!!busy || !remote.has(a.id)}
                  title={ui.autoUpload2 + " " + a.id}
                  onClick={() => load(a.id)}
                >
                  <Folder size={16} />
                  <span>
                    {ui.autoUpload}
                    {autoAlbums.length > 1 ? " · " + a.id : ""}
                  </span>
                  <small>
                    {a.count.toLocaleString()}{" "}
                    {a.count === 1 ? ui.photoUnit : ui.photos3}
                    {a.videos
                      ? " · " +
                        a.videos.toLocaleString() +
                        (" " + (a.videos === 1 ? ui.videoUnit : ui.videos3))
                      : ""}
                  </small>
                </button>
              ))
            ) : (
              <button
                className="nav"
                disabled
                title={ui.afterConnectionAutoSearchForAlbum}
              >
                <Folder size={16} />
                {ui.autoUpload}
                <small>
                  {catalogGap ? ui.toBeVerified : session ? ui.notFound : ""}
                </small>
              </button>
            )}
            <div
              className="sidehead with-order"
              onContextMenu={(e) => {
                e.preventDefault();
                if (session && !busy) editDraft("new");
              }}
            >
              {ui.myAlbums}{" "}
              <small title={ui.numberOfAlbumsMatchingSearchAnd}>
                {search.trim()
                  ? visibleAlbums.length.toLocaleString() + " / "
                  : ""}
                {catalogue.length.toLocaleString()}
              </small>
              <button
                type="button"
                className="order-open"
                aria-label={ui.arrangeAlbums}
                title={ui.sortAllAlbums2 + orderModes[ordering.mode] + ui.show}
                disabled={
                  !session || !!busy || !catalogue.length || !!catalogGap
                }
                onClick={() => showOrder(true)}
              >
                <ArrowDownUp size={13} />
                {ui.sort}
              </button>
              <button
                className="plain"
                title={ui.createEmptyAlbum}
                aria-label={ui.createEmptyAlbum}
                disabled={!session || !!busy}
                onClick={() => editDraft("new")}
              >
                ＋
              </button>
            </div>
            <Find value={search} change={setSearch} hint={ui.findAlbums} />
            <nav
              onContextMenu={(e) => {
                if (e.target === e.currentTarget && session && !busy) {
                  e.preventDefault();
                  editDraft("new");
                }
              }}
            >
              {visibleAlbums.map((a) =>
                isDraft(a) ? (
                  <button
                    key={a.id}
                    className="nav virtual-album"
                    disabled={!!busy}
                    onClick={() => editDraft(a)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      editDraft(a);
                    }}
                    title={ui.localEmptyAlbumAddFirstMedia}
                  >
                    <Folder size={15} />
                    <span>{a.title}</span>
                    <small>{ui.local0Photos}</small>
                  </button>
                ) : (
                  <button
                    title={
                      a.title +
                      (!remote.has(a.id)
                        ? " " + ui.waitingForFlickrListUpdate
                        : "") +
                      " · " +
                      a.count +
                      (" " + ui.photos2) +
                      (a.videos === null
                        ? ""
                        : " · " + a.videos + (" " + ui.videos))
                    }
                    key={a.id}
                    disabled={!!busy || !remote.has(a.id)}
                    className={"nav " + (src === a.id ? "current" : "")}
                    aria-haspopup="menu"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (busy || !session || catalogGap || !remote.has(a.id))
                        return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      notify("");
                      openAlbumMenu({
                        album: remote.get(a.id)!,
                        x: e.clientX || rect.left + 18,
                        y: e.clientY || rect.bottom,
                      });
                    }}
                    onClick={() => {
                      notify("");
                      load(a.id);
                    }}
                  >
                    <Folder size={15} />
                    <span>{a.title}</span>
                    <small>
                      {a.count.toLocaleString()}{" "}
                      {a.count === 1 ? ui.photoUnit : ui.photos3}
                      {a.videos
                        ? " · " +
                          a.videos.toLocaleString() +
                          (" " + (a.videos === 1 ? ui.videoUnit : ui.videos3))
                        : ""}
                    </small>
                  </button>
                ),
              )}
              {!session ? (
                <p>{ui.afterConnectionDisplayYourFlickrAlbums}</p>
              ) : (
                !visibleAlbums.length && <p>{ui.noMatchingAlbumsFound}</p>
              )}
            </nav>
            <details className="fold" open={!!session}>
              <summary>{ui.dateAndTime}</summary>
              <fieldset disabled={!session || !!busy}>
                <Dates range={range} onChange={changeRange}>
                  <select
                    aria-label={ui.timeField}
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value as "date" | "uploaded");
                      reset();
                    }}
                  >
                    <option value="date">{ui.dateTaken2}</option>
                    <option value="uploaded">{ui.dateUploaded}</option>
                  </select>
                </Dates>
              </fieldset>
            </details>
            <div className="bottom">
              <span className={session ? "dot online" : "dot"} />
              {catalogGap
                ? ui.temporarilyReadOnly
                : session === "delete"
                  ? ui.editAndDelete
                  : session === "write"
                    ? ui.editablePhotosAndAlbums
                    : session
                      ? ui.readOnlyConnection
                      : ui.disconnected}
              {session && (
                <button
                  title={ui.disconnect}
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy(ui.disconnecting);
                    try {
                      await invoke("logout");
                    } catch (e) {
                      notify(String(e), true);
                      return;
                    } finally {
                      setBusy("");
                    }
                    resetAccount();
                    setAlbums([]);
                    setOptions(initialOptions);
                    reset();
                    sessionSet("");
                    notify("");
                    setSearch("");
                  }}
                >
                  <LogOut size={15} />
                </button>
              )}
            </div>
          </>
        }
        notice={
          <>
            {catalogGap && (
              <div className="note feedback" role="status">
                <span>
                  {ui.connectedFlickrReports} {catalogGap.reported}{" "}
                  {ui.albumsButReturned} {catalogGap.received}{" "}
                  {ui.browseAndSelectWhileChangesAnd}
                  {activity?.catalog && (
                    <small>
                      {ui.technicalReason}　{activity.text}
                    </small>
                  )}
                </span>
              </div>
            )}
            {!busy && notice && <Result notice={notice} dismiss={dismiss} />}
            {!busy && verification && (
              <Result notice={verification} dismiss={dismissVerification} />
            )}
            {session && groups.length > 0 && (
              <div className="summary date-groups">
                <label>
                  {ui.dateTaken}
                  <select
                    aria-label={ui.groupByDateTaken}
                    disabled={!!busy}
                    value={day}
                    onChange={(e) => changeDay(e.target.value)}
                  >
                    {groups.map(([key, n]) => (
                      <option value={key} key={key}>
                        {key === UNKNOWN ? ui.noDate : key}　·　
                        {n.toLocaleString()} {ui.items3}
                      </option>
                    ))}
                    {automaticGroups && (
                      <option value={ALL}>
                        {ui.allDatesSelectAcrossDates}
                      </option>
                    )}
                  </select>
                </label>
                <button
                  title={ui.goToANewerDateAnd}
                  aria-label={ui.newerDay}
                  disabled={!!busy || dayIndex < 1}
                  onClick={() => changeDay(groups[dayIndex - 1][0])}
                >
                  ‹
                </button>
                <button
                  title={ui.goToAnOlderDateAnd}
                  aria-label={ui.olderDay}
                  disabled={
                    !!busy || dayIndex < 0 || dayIndex >= groups.length - 1
                  }
                  onClick={() => changeDay(groups[dayIndex + 1][0])}
                >
                  ›
                </button>
                <span>
                  {incomplete ? ui.loaded + " " : ""}
                  {groups.length} {ui.groups}
                </span>
                {retained && (
                  <button
                    disabled={
                      !!busy ||
                      pending ||
                      !retained.size ||
                      retained.size === basket.size
                    }
                    title={ui.removeItemsOutsideThisAlbumAnd}
                    onClick={() => {
                      setBasket(retained);
                      setNotice({
                        success: true,
                        text:
                          ui.keepOnly +
                          " " +
                          day +
                          (" " + ui.selected2 + " ") +
                          retained.size +
                          (" " + ui.itemsInTheFilmstripOriginalsAre),
                      });
                    }}
                  >
                    {ui.keepThisGroupOnly}
                    {retained.size ? " · " + retained.size : ""}
                  </button>
                )}
              </div>
            )}
            {busy && <Progress text={busy} />}
          </>
        }
        empty={
          special ? (
            <div className="intro">
              <FolderMinus size={34} />
              <h2>
                {scanning
                  ? ui.verifyingAlbumMembership
                  : scan?.photos
                    ? ui.noUnfiledMediaFound
                    : scan
                      ? ui.processingPaused
                      : ui.notYetCompletedVerification}
              </h2>
              <p>
                {scanning
                  ? ui.onlyReadPhotoInformationThumbnailsWill
                  : scan?.photos
                    ? ui.noPhotosOrVideosMeetThe
                    : ui.checkBackgroundSyncStatus}
              </p>
            </div>
          ) : (
            <div className="intro">
              <Cover />
              <h2>{ui.connectToFlickr}</h2>
              <p>{ui.browseThumbnailsSelectByDateAnd}</p>
              <div className="buttons">
                <button
                  className="cta"
                  title={ui.editPhotosAndManageAlbums}
                  disabled={!!busy}
                  onClick={() => connect("write")}
                >
                  <ArrowLeftRight size={14} />
                  {ui.editPhotosAndAlbums}
                </button>
                <button
                  title={ui.grantFullAccessAndRunToday}
                  className="danger"
                  disabled={!!busy}
                  onClick={() => connect("delete")}
                >
                  {ui.includeDeleteAccess}
                </button>
              </div>
              <small>
                <ShieldCheck size={14} />
                {ui.keysAreKeptInTheSystem}
              </small>
              <small>{ui.deleteAccessAutomaticallyEmptiesUpTo}</small>
            </div>
          )
        }
        summary={
          inTrash ? (
            <div className="summary">
              <span
                title={
                  trashAlbum
                    ? ui.flickrAlbumID + " " + trashAlbum
                    : ui.createdWhenYouFirstMoveAn
                }
              >
                {ui.flickrTrash} {trashRows.length} {ui.items3}
              </span>
              {groupToggle}
              {legacyTrash.length > 0 && (
                <button
                  disabled={!!busy}
                  title={ui.reviewItemsStoredLocallyByAn}
                  onClick={() =>
                    askTrash({ kind: "import", items: legacyTrash })
                  }
                >
                  {ui.importLegacyList} {legacyTrash.length} {ui.items3}
                </button>
              )}
              {trashProblem ? (
                <span className="risk" title={trashProblem}>
                  {ui.reloadTheListToVerifyIt}
                </span>
              ) : (
                <span>{ui.permanentlyDeleteUpToThe50}</span>
              )}
              {trashRows.some((p) => p.held)
                ? " " + ui.automaticCleanupPausedForSomeItems
                : ""}
            </div>
          ) : (
            session && (
              <div className="summary scan-summary">
                <div
                  className="signal-group"
                  role="group"
                  aria-label={ui.indexAndSyncStatus}
                >
                  {(["index", "sync"] as const).map((kind) => {
                    const state = signal(signalActivity, kind, !!frame.gap);
                    const rebuild = kind === "index";
                    const name = rebuild
                      ? state.color === "red"
                        ? ui.rebuildNeeded
                        : state.color === "blue"
                          ? ui.indexing
                          : ui.indexMaintenance
                      : state.color === "blue"
                        ? ui.syncing
                        : syncButton.label;
                    const hint = rebuild
                      ? ui.indexMaintenanceConfirmBeforeFullRebuild
                      : syncButton.retry
                        ? ui.reReadCurrentListNoRe
                        : special
                          ? ui.reCheckFlickrUnfiledMediaList
                          : ui.checkForChangesOnFlickrImmediately;
                    return (
                      <button
                        key={kind}
                        className={"signal " + state.color}
                        title={
                          state.text +
                          (state.color === "blue" ? "" : " · " + hint)
                        }
                        aria-label={name + " · " + state.text}
                        disabled={!!busy || state.color === "blue"}
                        onClick={() => {
                          if (rebuild) manageIndex(true);
                          else if (
                            catalogGap &&
                            (!activity || activity.catalog)
                          )
                            index.retryCatalog();
                          else if (syncButton.retry) {
                            refreshFocus();
                            index.sync(scope.current, syncButton.full);
                          } else void refresh();
                        }}
                      >
                        <i />
                        {name}
                      </button>
                    );
                  })}
                </div>
                {groupToggle}
                {special ? (
                  <span>
                    {scan?.photos ? (
                      <>
                        {ui.unfiledMedia}{" "}
                        {(photos.length - videoCount).toLocaleString()}{" "}
                        {ui.photos4}
                        {videoCount.toLocaleString()} {ui.videos}
                      </>
                    ) : (
                      ui.showOnlyPhotosAndVideosNot
                    )}
                  </span>
                ) : (
                  <span>
                    {frame.gap?.retained ? ui.keepOriginalList : ui.loaded}{" "}
                    {formatMessage(ui.loadedMedia, {
                      photos: (photos.length - videoCount).toLocaleString(),
                      videos: videoCount.toLocaleString(),
                      total:
                        (trashRows.length ? "Flickr " : "") +
                        total.toLocaleString(),
                    })}
                    {frame.gap?.retained ? ui.thisRead + " " : ""}
                    {formatMessage(ui.pageProgress, {
                      loaded,
                      pages: pages || 1,
                    })}
                  </span>
                )}
                {frame.gap && (
                  <span
                    className="count-gap"
                    role="status"
                    title={ui.flickrPageCountAndTotalNumber}
                  >
                    {ui.received} {frame.gap.received.toLocaleString()}{" "}
                    {ui.itemsFlickrResponse}{" "}
                    {frame.gap.reported.toLocaleString()} {ui.itemsDifference}{" "}
                    {frame.gap.reported - frame.gap.received}{" "}
                    {ui.noteYouCanContinueBrowsingWithout}
                  </span>
                )}
                <PreviewRetry />
                {weekly && !weekly.done && (
                  <span
                    className={weekly.error ? "bad" : ""}
                    role="status"
                    title={ui.eachWeekTheFirstConnectionDownloads}
                  >
                    {cachePaused ? ui.weeklyCacheIsPaused : weekly.text}
                  </span>
                )}
                {weekly &&
                  !weekly.done &&
                  !weekly.error &&
                  !weekly.deferred && (
                    <button
                      title={ui.pauseOrResumeWeeklyBackgroundCache}
                      onClick={() => pauseCache((p) => !p)}
                    >
                      {cachePaused ? ui.resumeCache : ui.pauseCache}
                    </button>
                  )}
                {threads > 0 && (
                  <span title={ui.processSearchFilteringGroupingAndSorting}>
                    · {threads} {ui.backgroundThreads}
                    {pending ? " " + ui.inProgress3 : ""}
                  </span>
                )}
                {fallback && (
                  <span title={ui.thisEnvironmentCannotStartBackgroundThreads}>
                    {ui.compatibleMode}
                  </span>
                )}
                {activity &&
                  !activity.deferred &&
                  !(catalogGap && activity.catalog) && (
                    <span role="status" className={activity.error ? "bad" : ""}>
                      {activity.error ? (
                        <Problem
                          reason={activity.text}
                          summary={
                            activity.catalog
                              ? special
                                ? ui.albumListIsNotConsistentNo
                                : ui.albumListIsTemporarilyUsingThe
                              : activity.pagination
                                ? ui.albumListIsStillUpdatingPreserving
                                : ui.syncIsNotCompletePleaseCheck
                          }
                        />
                      ) : (
                        activity.text
                      )}
                    </span>
                  )}
                {activity && !activity.error && (
                  <button
                    title={
                      activity.paused
                        ? ui.continueWithIncompleteSync
                        : ui.pauseBackgroundReadingResumeLater
                    }
                    onClick={() => index.pause()}
                  >
                    {activity.paused ? ui.continue : ui.paused}
                  </button>
                )}
              </div>
            )
          )
        }
        right={
          <>
            <details className="fold">
              <summary>{ui.localCache}</summary>
              <div className="inside">
                <p>{ui.cacheRetention}</p>
                {weekly && (inTrash || weekly.done) && (
                  <p>{cachePaused ? ui.weeklyCacheIsPaused : weekly.text}</p>
                )}
                <p>{ui.firstConnectionOnMondayRebuildsAll}</p>
                <button
                  title={ui.clearLocalCaches}
                  disabled={!!busy}
                  onClick={() => {
                    stopCache();
                    void Promise.all([clearCache(), invoke("clear_originals")])
                      .then(() =>
                        setNotice({
                          success: true,
                          text: ui.allAccountsPhotoCachesClearedUsage,
                        }),
                      )
                      .catch((e) => notify(String(e), true));
                  }}
                >
                  {ui.clearAllAccountsPhotoCaches}
                </button>
              </div>
            </details>
            <details className="fold" open>
              <summary>{ui.flickrAPIUsage}</summary>
              <div className="inside quota">
                <div className="quota-row">
                  {!usageError && (
                    <span
                      className="quota-pie"
                      role="meter"
                      aria-label={ui.recent60MinutesFlickrAPIUsage}
                      aria-valuemin={0}
                      aria-valuemax={quotaLimit}
                      aria-valuenow={Math.min(used, quotaLimit)}
                      title={ui.blueIndicatesUsageRatioWithinThe}
                      style={{
                        background: `conic-gradient(#0063dc ${quotaPercent}%, #50545a 0)`,
                      }}
                    />
                  )}
                  <b>
                    {usageError ? "—" : used.toLocaleString()}{" "}
                    <span>
                      / {quotaLimit.toLocaleString()} {ui.times}
                    </span>
                  </b>
                  {!usageError && (
                    <span className="quota-percent">
                      {quotaPercent.toLocaleString(undefined, {
                        maximumFractionDigits: 2,
                      })}
                      %
                    </span>
                  )}
                </div>
                {usageError ? (
                  <Problem
                    reason={usageError}
                    summary={ui.unableToObtainQuotaPleaseCheck}
                  />
                ) : null}
                <p>{ui.localAPIRequestsWithinTheLast}</p>
              </div>
            </details>
          </>
        }
        openDetails={link}
        details={(it) =>
          !it.video && (
            <button
              title={ui.viewPhotoInBrowser}
              className="openlink"
              onClick={() => link(it)}
            >
              <ExternalLink size={13} />
              {ui.openInFlickr}
            </button>
          )
        }
        footer={
          <>
            <Background
              direction={downloads ? ui.download : ui.upload}
              transfers={transferLanes}
              flags={library.flags.size}
              monitor={monitor}
              threads={threads}
              fallback={fallback}
              activity={activity}
              check={checkTrace}
              weekly={weekly}
              paused={cachePaused}
              busy={trashProgress || busy}
            />
            <small>
              This product uses the Flickr API but is not endorsed or certified
              by SmugMug, Inc.
            </small>
          </>
        }
      />
      {downloads && (
        <DownloadDialog
          items={downloads.items}
          account={orderAccount}
          remaining={usageError ? undefined : Math.max(0, quotaLimit - used)}
          report={reportTransfers}
          busy={setBusy}
          close={() => setDownloads(undefined)}
          remove={(done) => {
            const update = downloads.trash ? setTrashBasket : setNormalBasket;
            update((current) =>
              withoutPicks(
                current,
                cleanupScope(current, {
                  label: ui.download,
                  before: downloads.before,
                  done,
                }).done,
              ),
            );
          }}
          whole={
            downloads.items.length === downloads.before.size &&
            downloads.before === basket
          }
        />
      )}
      {slideSetup && (
        <SlideSettings
          remaining={usageError ? undefined : Math.max(0, quotaLimit - used)}
          items={chosen}
          settings={settings}
          change={setSettings}
          close={() => configureSlides(false)}
        />
      )}
      {!blocked &&
        !inTrash &&
        cleanup &&
        cleanupPicks &&
        cleanupPicks.done.size > 0 && (
          <Modal
            title={
              cleanupPicks.all.size === normalBasket.size
                ? ui.clearFilmstripArea
                : ui.removeSelectedPhotosFromThisTask
            }
            close={() => answerCleanup()}
          >
            <p>
              <strong>
                {cleanup.label}
                {ui.completed}
              </strong>
              {ui.thereArePhotosInTheFilmstrip} {cleanupPicks.all.size}{" "}
              {ui.selectingPhotosForThisTask}
              {cleanupPicks.done.size < cleanupPicks.all.size && (
                <>
                  {ui.ofThese} {cleanupPicks.done.size}{" "}
                  {ui.photosHaveBeenRemovedButThere}{" "}
                  {cleanupPicks.all.size - cleanupPicks.done.size}{" "}
                  {ui.photosHaveNotBeenRemovedClearing}
                </>
              )}
              {cleanupPicks.all.size < normalBasket.size && (
                <>
                  {ui.other} {normalBasket.size - cleanupPicks.all.size}{" "}
                  {ui.photosSelectedDuringVerificationWillRemain}
                </>
              )}
            </p>
            <p>{ui.clearingWillRemoveSelectedPhotosPhotos}</p>
            <div className="buttons">
              <button
                title={ui.keepAllSelectedPhotosEsc}
                onClick={() => answerCleanup()}
              >
                {ui.keepSelectedItems}
              </button>
              {cleanupPicks.done.size < cleanupPicks.all.size && (
                <button
                  title={ui.unremovedPhotosWillBeKept}
                  onClick={() => answerCleanup("done")}
                >
                  {ui.onlyRemoveCompletedPhotos} {cleanupPicks.done.size}{" "}
                  {ui.items3}
                </button>
              )}
              <button
                className="cta"
                title={ui.onlyRemovePhotosBeforeThisTask}
                onClick={() => answerCleanup("all")}
              >
                {cleanupPicks.all.size === normalBasket.size
                  ? ui.clearFilmstrip
                  : ui.removeSelectedPhotos}{" "}
                · {cleanupPicks.all.size} {ui.items3}
              </button>
            </div>
          </Modal>
        )}
      {trashPoint && (
        <TrashMenu
          point={trashPoint}
          close={() => trashMenu(null)}
          disabled={!!busy || !trashRows.length}
          empty={() => {
            trashMenu(null);
            askTrash({ kind: "empty", items: trashRows });
          }}
        />
      )}
      {trashPrompt && (
        <TrashDialog
          prompt={trashPrompt}
          close={() => askTrash(null)}
          direct={directDelete}
          commit={(text) => void runTrash(trashPrompt, text)}
        />
      )}
      {trashProgress && (
        <Modal title={ui.trash} locked close={() => {}}>
          <p role="status">{trashProgress}</p>
          <button
            title={ui.finishThisTaskChangesWillBe}
            onClick={() =>
              void invoke("stop_album_work").catch((e) => notify(String(e)))
            }
          >
            {ui.stopAfterCurrentItem}
          </button>
        </Modal>
      )}
      {keys && (
        <Modal title={ui.flickrKeyManagement} close={() => keysOpen(false)}>
          <p>
            {saved === null
              ? ui.unableToReadSystemCertificateDatabase
              : saved
                ? ui.apiKeyAndSecretHaveBeen
                : ui.apiKeyAndSecretHaveNot}
          </p>
          <small>{ui.forMacOSUseAKeychainFor}</small>
          {forget ? (
            <>
              <p className="risk">{ui.removeThisComputerSKeyAnd}</p>
              <div className="buttons">
                <button
                  title={ui.goBackToThePreviousStep}
                  onClick={() => askForget(false)}
                >
                  {ui.goBack}
                </button>
                <button
                  title={ui.removeTheLocalKeyAndLog}
                  className="danger"
                  onClick={clearKeys}
                >
                  {ui.confirmRemoval}
                </button>
              </div>
            </>
          ) : (
            <div className="buttons" style={{ marginTop: 18 }}>
              {saved !== false && (
                <button
                  title={ui.viewTheEffectsOfRemovingThe}
                  className="danger"
                  onClick={() => askForget(true)}
                >
                  {ui.removeKey}
                </button>
              )}
              <button title={ui.closeWindow} onClick={() => keysOpen(false)}>
                {ui.close}
              </button>
              <button
                title={ui.whenDisconnectedRequestEditAccessAnd}
                className="cta"
                onClick={() => {
                  keysOpen(false);
                  void connect(session || "write", true);
                }}
              >
                {saved === false ? ui.setKey : ui.changeKey}
              </button>
            </div>
          )}
        </Modal>
      )}
      {session && sorting && (
        <AlbumOrderDialog
          albums={albums}
          drafts={drafts}
          initial={ordering}
          canWrite={canWrite}
          account={orderAccount}
          stale={!sameCatalog(nav.albums, albums)}
          close={() => showOrder(false)}
          accept={(list) => index.acceptOrder(list)}
          finish={(order, published) => {
            setOrdering(order);
            showOrder(false);
            const message = published
              ? ui.verifiedFlickrAlbumOrder
              : ui.appliedLocalAlbumOrder;
            try {
              if (!orderAccount) throw Error("無法識別本機帳號。");
              localStorage.setItem(
                orderKey(orderAccount),
                JSON.stringify(order),
              );
              setNotice({ text: message, success: true });
            } catch (e) {
              notify(
                message + ui.unableToSaveNextDisplayPreferences + String(e),
                true,
              );
            }
          }}
        />
      )}
      {session && draftEditor && (
        <DraftAlbum
          draft={draftEditor}
          close={() => editDraft(null)}
          canWrite={canWrite}
          count={inTrash ? 0 : basket.size}
          save={(row) => {
            const kept =
              draftEditor === "new"
                ? drafts
                : drafts.filter((a) => a.id !== draftEditor.id);
            saveDrafts(row ? [row, ...kept] : kept);
            offerCleanup(
              !row
                ? ui.deleteEmptyAlbum
                : draftEditor === "new"
                  ? ui.createEmptyAlbum
                  : ui.renameEmptyAlbum,
            );
            editDraft(null);
            setSearch("");
            setNotice({
              text: row
                ? ui.savedLocalEmptyAlbum + row.title + "」。"
                : ui.removedLocalEmptyAlbum,
              success: true,
            });
          }}
          publish={() => {
            if (draftEditor !== "new") {
              editDraft(null);
              begin("create", draftEditor);
            }
          }}
        />
      )}
      {session && albumMenu && (
        <AlbumMenu
          target={albumMenu}
          view={(id) => {
            void invoke("view_album", { id }).catch((e) =>
              notify(String(e), true),
            );
          }}
          account={orderAccount}
          hidden={(id) => trashMap.has(id) || confirmedDeleted.current.has(id)}
          onCover={(url) => {
            index.acceptOrder(
              albums.map((a) =>
                a.id === albumMenu.album.id ? { ...a, cover: url } : a,
              ),
            );
            openAlbumMenu(null);
            setNotice({
              text: ui.verified2 + albumMenu.album.title + ui.newCover2,
              success: true,
            });
          }}
          albums={albums}
          access={session}
          changeAccess={changeAccess}
          close={() => openAlbumMenu(null)}
          finish={albumFinished}
        />
      )}
      {session && sync && (
        <SyncDialog
          initial={selected.size === 1 ? [...selected][0] : lastId.current}
          photos={photos}
          albums={albums}
          close={() => showSync(false)}
        />
      )}
      {multi && session && (
        <BatchPhotos
          photos={multi.photos}
          op={multi.op}
          plan={multi.op === "delete" ? multi : undefined}
          label={label}
          access={session}
          changeAccess={changeAccess}
          close={() => setMulti(null)}
          finish={(result) => void batchFinished(result)}
          used={used}
        />
      )}
      {editor && session && (
        <PhotoEditor
          key={editor.photo.id}
          position={
            editor.total > 1
              ? editor.total - editor.queue.length + " / " + editor.total
              : undefined
          }
          skip={editor.queue.length ? nextEditor : undefined}
          photo={editor.photo}
          op={editor.op}
          access={session}
          changeAccess={changeAccess}
          close={() => openEditor(null)}
          finish={(result) => void finished(editor.photo, result)}
          uncertainWrite={(error) => {
            openEditor(null);
            void refresh({
              kind: "uncertain",
              ids: new Set([editor.photo.id]),
              error: error + (" " + ui.pleaseCheckBeforeReUpload),
            });
          }}
        />
      )}
      {maintenance && (
        <Modal title={ui.indexMaintenance} close={() => manageIndex(false)}>
          <p>{ui.theProgramWillAutomaticallySyncAnd}</p>
          <div className="buttons">
            <button
              title={ui.cancelThisStepAndReturn}
              onClick={() => manageIndex(false)}
            >
              {ui.cancel}
            </button>
            <button
              title={ui.reReadAllPagesOfCurrent}
              onClick={() => {
                manageIndex(false);
                refreshFocus();
                index.sync(scope.current, true);
              }}
            >
              {ui.fullIndexRebuild}
            </button>
          </div>
        </Modal>
      )}
      {mode === "remove" && (
        <RemoveDialog
          canWrite={canWrite}
          basket={basket}
          albums={albums}
          src={src}
          close={() => action("")}
          submit={(groups) => void apply(groups)}
        />
      )}
      {mode && mode !== "remove" && (
        <Modal
          title={albumActions[mode] + " · " + selected.size + (" " + ui.items3)}
          close={() => action("")}
        >
          <details className="manifest">
            <summary>
              {ui.filmstripAll} {chosen.length} {ui.items3}
            </summary>
            <div>
              {chosen.map((p) => (
                <span key={p.id}>
                  {p.video && ui.video3 + " "}
                  {p.title || ui.untitled} · {p.id}　{ui.source}{" "}
                  {label(basket.get(p.id)?.source ?? "")}
                </span>
              ))}
            </div>
          </details>
          {step ? (
            <>
              <p>
                {creating && (
                  <>
                    {ui.newAlbum}　<strong>{title}</strong>
                    <br />
                    {ui.cover}　{mainPhoto?.title || ui.untitled}（{primary}）
                    <br />
                    {ui.description}　{description || ui.notFilled}
                    <br />
                  </>
                )}
                {from && (
                  <>
                    {ui.source}　
                    {origins
                      .map(
                        ([id, keys]) =>
                          label(id) +
                          "（" +
                          id +
                          "）" +
                          keys.length +
                          (" " + ui.items3),
                      )
                      .join("、")}
                    <br />
                  </>
                )}
                {to && !creating && (
                  <>
                    {ui.target}　{label(to)}（{to}）
                    <br />
                  </>
                )}
                {ui.changeAlbumMembershipOnlyKeepOriginal}
                {mode === "move" ? ui.verifyAllItemsInTheAlbum : ""}
              </p>
              <p>
                {ui.maximum} {calls} {ui.nextWriteAtLeast} {minReads}{" "}
                {ui.readBackCheckAtLeastOnce} {Math.max(0, 3000 - used)}{" "}
                {ui.times}
                {from && from !== src ? ui.nextNeedToCheckSourceAlbum : ""}。
                {!creating &&
                  mode !== "remove" &&
                  ui.ifEstimatedSavingIsPossibleRead}
                {ui.preCheckReCheckAndSync}
                {calls + minReads + used > 3000 && (
                  <strong>{ui.currentQuotaIsInsufficientPleaseReduce}</strong>
                )}
              </p>
              <div className="buttons">
                <button
                  title={ui.goBackToThePreviousStep}
                  onClick={() => confirm(false)}
                >
                  {ui.goBack}
                </button>
                <button
                  title={ui.previewChangesAreWrittenToFlickr}
                  className="cta"
                  disabled={calls + minReads + used > 3000}
                  onClick={() => void apply()}
                >
                  {ui.confirmChanges}
                </button>
              </div>
            </>
          ) : (
            <>
              {mode !== "create" && mode !== "add" && (
                <label>
                  {ui.sourceAlbum}
                  <select
                    value={from}
                    onChange={(e) => {
                      origin(e.target.value);
                      if (!creating) target("");
                    }}
                  >
                    <option value="">{ui.chooseTheCommonSourceAlbumFor}</option>
                    {allKnown && groupsBySource.size > 1 && (
                      <option value="@origins">
                        {ui.sourceByFilmstrip} {groupsBySource.size}{" "}
                        {ui.thisAlbum}
                      </option>
                    )}
                    {catalogue
                      .filter((a) => !isDraft(a) && remote.has(a.id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title} · {a.count + (a.videos ?? 0)} {ui.items3}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {mode !== "create" && (
                <>
                  {!newDestination && (
                    <label>
                      {ui.searchTarget}
                      <input
                        value={find}
                        onChange={(e) => {
                          setFind(e.target.value);
                          target("");
                        }}
                        placeholder={ui.albumName}
                      />
                    </label>
                  )}
                  <label>
                    {ui.targetAlbum}
                    <select
                      value={to}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === "@new" && !albumTitle)
                          nameAlbum(find.trim().slice(0, 255));
                        target(value);
                        if (value !== "@new") describe("");
                      }}
                    >
                      <option value="">
                        {mode === "move"
                          ? ui.selectExistingAlbumOrCreateA
                          : ui.choose}
                      </option>
                      {mode === "move" && (
                        <option value="@new">{ui.createNewAlbum}</option>
                      )}
                      {filterAlbums(catalogue, find, origins).map((a) => (
                        <option
                          key={a.id}
                          value={a.id}
                          disabled={!isDraft(a) && !remote.has(a.id)}
                        >
                          {a.title} ·{" "}
                          {isDraft(a)
                            ? ui.localEmptyAlbum
                            : a.count + (a.videos ?? 0) + (" " + ui.items3)}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {creating && (
                <>
                  <label>
                    {ui.albumName}
                    <input
                      value={draftTarget?.title ?? albumTitle}
                      disabled={!!draftTarget}
                      maxLength={255}
                      onChange={(e) => {
                        nameAlbum(e.target.value);
                      }}
                    />
                  </label>
                  <label>
                    {ui.explanationOptional}
                    <input
                      value={description}
                      maxLength={2000}
                      onChange={(e) => describe(e.target.value)}
                    />
                  </label>
                  <label>
                    {ui.albumCover2}
                    <select
                      value={primary}
                      onChange={(e) => cover(e.target.value)}
                    >
                      {chosen.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.video && ui.video3 + " "}
                          {p.title || ui.untitled} · {p.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {mainPhoto?.thumb && (
                    <CachedImage
                      style={{ maxHeight: 100, maxWidth: "100%" }}
                      src={mainPhoto.thumb}
                      alt={ui.coverPreview}
                    />
                  )}
                  <p>
                    {mode === "move"
                      ? ui.createANewFlickrAlbumAnd +
                        " " +
                        selected.size +
                        (" " + ui.verifyBeforeRemovingSource)
                      : ui.addAll +
                        " " +
                        selected.size +
                        (" " + ui.keepExistingMemberships)}
                  </p>
                  {albums.some((a) => a.title === title) && (
                    <p className="risk">{ui.anAlbumWithTheSameName}</p>
                  )}
                </>
              )}
              {selected.size > 2900 && <p>{ui.batchUploadCanContainUpTo}</p>}
              <button
                title={ui.checkPhotosSourceDestinationAndEstimated}
                className="cta"
                disabled={!!invalid}
                onClick={() => confirm(true)}
              >
                {ui.previewChanges} <ArrowRight size={16} />
              </button>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  location.hash === "#slideshow" ? <PlayerWindow /> : <Library />,
);
