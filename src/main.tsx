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
const browseHint = "相簿清單待確認，目前可瀏覽及選片。請稍後按「更新清單」。";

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
      notify("請重新選取待刪除相簿中的項目。");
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
    setBusy("正在核對待刪除相簿…");

    try {
      if ((op === "purge" || op === "empty") && session !== "delete")
        await changeAccess("delete");
      if ((op === "restore" || op === "stage" || op === "import") && !canWrite)
        await changeAccess("write");
      if (op !== "list" && op !== "open")
        setTrashProgress("準備處理 " + rows.length + " 筆…");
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
          ? "已移入 Flickr 待刪除相簿 " +
            result.staged.length +
            " 筆，Flickr 原檔仍保留。"
          : "",
        restored.length ? "已復原 " + restored.length + " 筆。" : "",
        deleted.size
          ? (op === "open" ? "每日清理" : "永久刪除") +
            "已完成 " +
            deleted.size +
            " 筆。"
          : "",
        result.deferred
          ? "今日有 " +
            result.deferred +
            " 筆待清理，切換至「管理與刪除」後將永久刪除。"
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
      notify("待刪除相簿作業中止，請核對清單。" + String(e));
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
      notify("請先復原選片，再修改資料。");
      return;
    }
    if (!session || busy) return;
    if (hasVideo && op !== "delete") {
      notify("作業區含影片。請先移出影片，再使用更名或 EXIF。");
      return;
    }
    const plan = op === "delete" ? deletionPlan(basket, range) : undefined;
    const list = plan?.photos ?? chosen;
    if (!list.length) {
      notify("請先將照片或影片加入膠片批次作業區。");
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
        ? "待刪除相簿"
        : id === unfiled
          ? "無相簿媒體"
          : match(id)?.title || "所有照片與影片";
  const activeAlbum = match(src);
  const numberLabel = (n?: number) =>
    !session ? "" : n === undefined ? "待統計" : n.toLocaleString() + " 筆";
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
          ? "顯示篩選範圍內的全部日期，保留作業區選片"
          : "依拍攝日分群，先顯示最新一天，保留作業區選片"
      }
      onClick={() => changeDay(grouped ? ALL : "")}
    >
      {grouped ? "不分群" : "依拍攝日分群"}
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
    setBusy("清除本機金鑰…");
    try {
      await invoke("forget_key");
      resetAccount();
      setAlbums([]);
      setOptions(initialOptions);
      reset();
      sessionSet("");
      setSearch("");
      notify("已移除這台電腦上的 Flickr 金鑰並中斷連線。");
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
    setBusy("請在瀏覽器完成 Flickr 授權");
    notify("");
    try {
      const result = await invoke<Login>("login", { access, change });
      let list = result.albums;
      setAlbums(list);
      if (access === "read") showUpload(false);
      sessionSet(access);
      if (change) notify("已驗證並儲存 Flickr 金鑰。");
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
        notify("無法讀取本機空相簿。" + String(e));
      }
      changeRange(["", ""]);
      pickDay(undefined);
      const removed = result.gap ? 0 : await runTrash("open", "", true);
      if (removed)
        try {
          list = await invoke<Album[]>("refresh");
        } catch (e) {
          notify(
            "每日清理完成 " + removed + " 筆，相簿清單更新失敗。" + String(e),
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
      offerCleanup(change.renamed ? "相簿更名" : "刪除相簿");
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
        ? "已核實 " + ids.size + " 筆項目的變更。" + change.error
        : change.kind === "catalog"
          ? change.message
          : change.kind === "uncertain"
            ? change.error
            : change.kind === "delete"
              ? "已核實刪除照片 " + change.id + "。"
              : change.kind === "exif"
                ? "已核實替換原檔，已保留本機備份。"
                : "已核實新標題「" + change.title + "」。";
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
      notify("請先復原選片，再變更相簿。");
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
    setBusy("批次處理並核對 " + ids.size + " 筆，請勿關閉程式");
    notify("");
    const fromById = new Map(
      batchOrigins.flatMap(([source, keys]) =>
        keys.map((key) => [key, source] as const),
      ),
    );
    const label = creating && mode !== "move" ? "新增相簿" : albumActions[mode];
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
            ? "已核實解除 " +
              ids.size +
              " 筆。" +
              (fromById.size > ids.size
                ? "另有 " +
                  (fromById.size - ids.size) +
                  " 筆已不在來源，未送出解除。"
                : "")
            : creating
              ? mode === "move"
                ? "已核實轉移 " +
                  ids.size +
                  " 筆選片至新相簿「" +
                  title +
                  "」。"
                : "已核實新增相簿「" + title + "」，共 " + ids.size + " 筆。"
              : "已核實 " +
                ids.size +
                " 筆的相簿歸屬。" +
                (existing ? existing + " 筆已在目標相簿，未重送加入。" : ""),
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
                        ? "請先在上方切換到「編輯與管理」"
                        : special && !scan?.photos
                          ? "請等候無相簿媒體比對完成"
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
              title="設定、變更或移除本機 Flickr 金鑰"
              disabled={!!busy}
              onClick={manageKeys}
            >
              金鑰管理
            </button>
            {session ? (
              <>
                <button
                  title="用照片或影片 ID 或網址查詢雲端狀態，不重送變更"
                  disabled={!!busy}
                  onClick={() => showSync(true)}
                >
                  核對同步
                </button>
                {inTrash && (
                  <button
                    disabled={!!busy}
                    onClick={() => void refresh()}
                    title="重讀待刪除清單"
                    aria-label="重讀待刪除清單"
                  >
                    <RefreshCw size={14} />
                  </button>
                )}
                <select
                  aria-label="Flickr 權限"
                  title="切換權限需重新授權，管理與刪除會執行今日待刪除清理"
                  value={session}
                  disabled={!!busy || !!catalogGap}
                  onChange={(e) => connect(e.target.value as Access)}
                >
                  <option value="read">唯讀</option>
                  <option value="write">編輯與管理</option>
                  <option value="delete">管理與刪除</option>
                </select>
              </>
            ) : null}
          </>
        }
        left={
          <>
            <div className="sectiontitle">圖庫</div>
            <select
              className="media-filter"
              aria-label="媒體類型"
              title="只篩選目前清單，不會清除作業區選片"
              disabled={!session || !!busy}
              value={media}
              onChange={(e) => {
                setMedia(e.target.value as typeof media);
                changeDay("");
              }}
            >
              <option value="all">全部媒體</option>
              <option value="photo">只看照片</option>
              <option value="video">只看影片</option>
            </select>
            <button
              title="瀏覽帳號圖庫，包括未加入相簿的照片與影片"
              className={"nav " + (!src ? "current" : "")}
              onClick={() => {
                notify("");
                load("");
              }}
              disabled={!session || !!busy}
            >
              <Images size={16} />
              <span>所有照片與影片</span>
              <small>{numberLabel(nav.total)}</small>
            </button>
            <button
              className={"nav virtual-album " + (special ? "current" : "")}
              disabled={!session || !!busy || !!catalogGap}
              onClick={() => load(unfiled)}
              title={
                catalogGap
                  ? browseHint
                  : "只顯示未加入任何相簿的照片與影片，排除「自動上傳」成員。開啟後再按一次，可立即核對其他電腦在 Flickr 的變更。"
              }
            >
              <FolderMinus size={16} />
              <span>無相簿媒體</span>
              <small>{catalogGap ? "待核對" : numberLabel(nav.pending)}</small>
            </button>
            <button
              title={
                catalogGap
                  ? browseHint
                  : trashProblem
                    ? "待刪除清單未完整核對，請重讀。"
                    : legacyTrash.length
                      ? "有尚未移入的舊版清單。點選檢查。"
                      : "Flickr 實體相簿，首次移入時建立。右鍵可清空並永久刪除全部項目"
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
              <span>待刪除相簿</span>
              <small>
                {catalogGap || trashProblem
                  ? "待核對"
                  : numberLabel(trashRows.length)}
                {legacyTrash.length ? " · 舊版" : ""}
              </small>
            </button>
            {autoAlbums.length ? (
              autoAlbums.map((a) => (
                <button
                  key={a.id}
                  className={"nav " + (src === a.id ? "current" : "")}
                  disabled={!!busy || !remote.has(a.id)}
                  title={"自動上傳 · " + a.id}
                  onClick={() => load(a.id)}
                >
                  <Folder size={16} />
                  <span>
                    自動上傳{autoAlbums.length > 1 ? " · " + a.id : ""}
                  </span>
                  <small>
                    {a.count.toLocaleString()} 張
                    {a.videos ? " · " + a.videos.toLocaleString() + " 部" : ""}
                  </small>
                </button>
              ))
            ) : (
              <button
                className="nav"
                disabled
                title="連線後會自動尋找名稱為「自動上傳」的相簿"
              >
                <Folder size={16} />
                自動上傳
                <small>{catalogGap ? "待核對" : session ? "未找到" : ""}</small>
              </button>
            )}
            <div
              className="sidehead with-order"
              onContextMenu={(e) => {
                e.preventDefault();
                if (session && !busy) editDraft("new");
              }}
            >
              我的相簿{" "}
              <small title="符合搜尋的相簿數量及全部相簿數量，含本機空相簿">
                {search.trim()
                  ? visibleAlbums.length.toLocaleString() + " / "
                  : ""}
                {catalogue.length.toLocaleString()}
              </small>
              <button
                type="button"
                className="order-open"
                aria-label="排列相簿"
                title={
                  "排列全部相簿，目前依" + orderModes[ordering.mode] + "顯示"
                }
                disabled={
                  !session || !!busy || !catalogue.length || !!catalogGap
                }
                onClick={() => showOrder(true)}
              >
                <ArrowDownUp size={13} />
                排序
              </button>
              <button
                className="plain"
                title="新增空相簿"
                aria-label="新增空相簿"
                disabled={!session || !!busy}
                onClick={() => editDraft("new")}
              >
                ＋
              </button>
            </div>
            <Find value={search} change={setSearch} hint="尋找相簿" />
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
                    title="本機空相簿 · 加入第一筆媒體並建立 Flickr 相簿後，其他電腦才看得到"
                  >
                    <Folder size={15} />
                    <span>{a.title}</span>
                    <small>本機 · 0 張</small>
                  </button>
                ) : (
                  <button
                    title={
                      a.title +
                      (!remote.has(a.id) ? " · 等候 Flickr 清單更新" : "") +
                      " · " +
                      a.count +
                      " 張照片" +
                      (a.videos === null ? "" : " · " + a.videos + " 部影片")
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
                      {a.count.toLocaleString()} 張
                      {a.videos
                        ? " · " + a.videos.toLocaleString() + " 部"
                        : ""}
                    </small>
                  </button>
                ),
              )}
              {!session ? (
                <p>連線後顯示您的 Flickr 相簿</p>
              ) : (
                !visibleAlbums.length && <p>沒有符合的相簿</p>
              )}
            </nav>
            <details className="fold" open={!!session}>
              <summary>日期與時間</summary>
              <fieldset disabled={!session || !!busy}>
                <Dates range={range} onChange={changeRange}>
                  <select
                    aria-label="時間欄位"
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value as "date" | "uploaded");
                      reset();
                    }}
                  >
                    <option value="date">拍攝時間</option>
                    <option value="uploaded">上傳時間</option>
                  </select>
                </Dates>
              </fieldset>
            </details>
            <div className="bottom">
              <span className={session ? "dot online" : "dot"} />
              {catalogGap
                ? "暫時唯讀"
                : session === "delete"
                  ? "可編輯與刪除"
                  : session === "write"
                    ? "可編輯照片與相簿"
                    : session
                      ? "唯讀連線"
                      : "尚未連線"}
              {session && (
                <button
                  title="中斷本機連線"
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy("正在中斷連線…");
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
                  已連線，Flickr 回報 {catalogGap.reported} 本相簿，實收{" "}
                  {catalogGap.received}{" "}
                  本。可先瀏覽及選片。清單完整前暫停變更及每日清理。 連線後 30
                  秒安排一次重查，仍有落差可按「更新清單」。
                  {activity?.catalog && (
                    <small>技術原因　{activity.text}</small>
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
                  拍攝日
                  <select
                    aria-label="拍攝日分群"
                    disabled={!!busy}
                    value={day}
                    onChange={(e) => changeDay(e.target.value)}
                  >
                    {groups.map(([key, n]) => (
                      <option value={key} key={key}>
                        {key}　·　{n.toLocaleString()} 筆
                      </option>
                    ))}
                    {automaticGroups && (
                      <option value={ALL}>全部日期 · 跨日選取</option>
                    )}
                  </select>
                </label>
                <button
                  title="切換至較新的拍攝日，保留作業區選片"
                  aria-label="較新一天"
                  disabled={!!busy || dayIndex < 1}
                  onClick={() => changeDay(groups[dayIndex - 1][0])}
                >
                  ‹
                </button>
                <button
                  title="切換至較舊的拍攝日，保留作業區選片"
                  aria-label="較舊一天"
                  disabled={
                    !!busy || dayIndex < 0 || dayIndex >= groups.length - 1
                  }
                  onClick={() => changeDay(groups[dayIndex + 1][0])}
                >
                  ›
                </button>
                <span>
                  {incomplete ? "已載入 " : ""}
                  {groups.length} 群
                </span>
                {retained && (
                  <button
                    disabled={
                      !!busy ||
                      pending ||
                      !retained.size ||
                      retained.size === basket.size
                    }
                    title="從作業區移出本相簿本拍攝日以外的選片，不刪除照片"
                    onClick={() => {
                      setBasket(retained);
                      setNotice({
                        success: true,
                        text:
                          "作業區僅保留 " +
                          day +
                          " 已選的 " +
                          retained.size +
                          " 筆，原檔不變。",
                      });
                    }}
                  >
                    僅保留本群選片{retained.size ? " · " + retained.size : ""}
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
                  ? "正在核對相簿歸屬"
                  : scan?.photos
                    ? "目前沒有無相簿媒體"
                    : scan
                      ? "已暫停核對"
                      : "尚未完成核對"}
              </h2>
              <p>
                {scanning
                  ? "只讀取相片資訊，完成後才顯示縮圖。"
                  : scan?.photos
                    ? "目前沒有符合條件的照片或影片。"
                    : "請查看背景同步狀態。"}
              </p>
            </div>
          ) : (
            <div className="intro">
              <Cover />
              <h2>連接 Flickr 圖庫</h2>
              <p>以縮圖瀏覽您的相片，依日期選取並整理相簿。</p>
              <div className="buttons">
                <button
                  title="只瀏覽與選片，不變更 Flickr 資料"
                  className="cta"
                  disabled={!!busy}
                  onClick={() => connect("read")}
                >
                  唯讀連線 <ArrowRight size={15} />
                </button>
                <button
                  title="授權編輯照片及管理相簿"
                  disabled={!!busy}
                  onClick={() => connect("write")}
                >
                  <ArrowLeftRight size={14} />
                  編輯照片與相簿
                </button>
                <button
                  title="授權管理並執行今日待刪除相簿清理"
                  className="danger"
                  disabled={!!busy}
                  onClick={() => connect("delete")}
                >
                  含刪除權限
                </button>
              </div>
              <small>
                <ShieldCheck size={14} />
                金鑰存入系統憑證庫，離開程式時清除連線權杖
              </small>
              <small>
                含刪除權限會自動清理待刪除相簿，每天永久刪除最多 50
                筆。要先復原請選編輯權限。
              </small>
            </div>
          )
        }
        summary={
          inTrash ? (
            <div className="summary">
              <span
                title={
                  trashAlbum
                    ? "Flickr 相簿 ID " + trashAlbum
                    : "第一次移入時建立 Flickr 相簿"
                }
              >
                Flickr 待刪除 · 共 {trashRows.length} 筆
              </span>
              {groupToggle}
              {legacyTrash.length > 0 && (
                <button
                  disabled={!!busy}
                  title="核對舊版留在本機的項目，確認後才加入 Flickr"
                  onClick={() =>
                    askTrash({ kind: "import", items: legacyTrash })
                  }
                >
                  移入舊版清單 · {legacyTrash.length} 筆
                </button>
              )}
              {trashProblem ? (
                <span className="risk" title={trashProblem}>
                  清單待核對，請重讀
                </span>
              ) : (
                <span>每日永久刪除最舊的最多 50 筆</span>
              )}
              {trashRows.some((p) => p.held) ? " · 部分項目已暫停自動清理" : ""}
            </div>
          ) : (
            session && (
              <div className="summary scan-summary">
                <div
                  className="signal-group"
                  role="group"
                  aria-label="索引與同步狀態"
                >
                  {(["index", "sync"] as const).map((kind) => {
                    const state = signal(signalActivity, kind, !!frame.gap);
                    const rebuild = kind === "index";
                    const name = rebuild
                      ? state.color === "red"
                        ? "索引需重建"
                        : state.color === "blue"
                          ? "索引中"
                          : "索引維護"
                      : state.color === "blue"
                        ? "同步中"
                        : syncButton.label;
                    const hint = rebuild
                      ? "開啟索引維護，確認後才會完整重建"
                      : syncButton.retry
                        ? "重讀目前清單，不會重送變更"
                        : special
                          ? "重查 Flickr 無相簿媒體清單，包含其他裝置新增或變更歸屬的項目"
                          : "立即檢查 Flickr 上的變動，平時自動同步";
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
                        無相簿媒體 ·{" "}
                        {(photos.length - videoCount).toLocaleString()} 張照片、
                        {videoCount.toLocaleString()} 部影片
                      </>
                    ) : (
                      "僅顯示未加入任何相簿的照片與影片"
                    )}
                  </span>
                ) : (
                  <span>
                    {frame.gap?.retained ? "保留原清單" : "已載入"}{" "}
                    {(photos.length - videoCount).toLocaleString()} 張照片、
                    {videoCount.toLocaleString()} 部影片　／　
                    {trashRows.length ? "Flickr " : ""}
                    {total.toLocaleString()} 筆 　·　
                    {frame.gap?.retained ? "本次讀取 " : ""}
                    {loaded} / {pages || 1} 頁
                  </span>
                )}
                {frame.gap && (
                  <span
                    className="count-gap"
                    role="status"
                    title="Flickr 提供的頁數與總筆數可能未同步。清單缺少的項目不會視為已解除。"
                  >
                    實收 {frame.gap.received.toLocaleString()} 筆，Flickr 回報{" "}
                    {frame.gap.reported.toLocaleString()} 筆，相差{" "}
                    {frame.gap.reported - frame.gap.received}{" "}
                    筆。可繼續瀏覽，無須重試。
                  </span>
                )}
                <PreviewRetry />
                {weekly && !weekly.done && (
                  <span
                    className={weekly.error ? "bad" : ""}
                    role="status"
                    title="每週第一次連線會下載全帳號縮圖，使用流量及磁碟空間。相簿核對會使用 API 額度。"
                  >
                    {cachePaused ? "每週快取已暫停" : weekly.text}
                  </span>
                )}
                {weekly &&
                  !weekly.done &&
                  !weekly.error &&
                  !weekly.deferred && (
                    <button
                      title="只暫停或接續每週背景快取，不影響目前瀏覽"
                      onClick={() => pauseCache((p) => !p)}
                    >
                      {cachePaused ? "繼續快取" : "暫停快取"}
                    </button>
                  )}
                {threads > 0 && (
                  <span title="在本機並行處理搜尋、篩選、分群與排序">
                    · {threads} 條背景執行緒{pending ? " · 整理中…" : ""}
                  </span>
                )}
                {fallback && (
                  <span title="此環境未能啟動背景執行緒，已自動切回相容模式">
                    · 相容模式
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
                                ? "相簿清單尚未一致，暫停判斷無相簿媒體。仍可開啟「我的相簿」瀏覽。"
                                : "相簿清單暫時沿用上次結果。可繼續瀏覽，稍後再按「更新清單」。"
                              : activity.pagination
                                ? "Flickr 清單仍在更新，已保留目前畫面。請稍後按「重試同步」，不用再次新增相簿或解除照片。"
                                : "同步未完成。請確認連線與可用額度，再重試同步。"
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
                        ? "接續未完成的同步"
                        : "暫停背景讀取，稍後可繼續"
                    }
                    onClick={() => index.pause()}
                  >
                    {activity.paused ? "繼續" : "暫停"}
                  </button>
                )}
              </div>
            )
          )
        }
        right={
          <>
            <details className="fold">
              <summary>本機快取</summary>
              <div className="inside">
                <p>
                  縮圖與照片清單保存 90 天，照片資訊保存 24 小時，相簿歸屬保存 7
                  天。幻燈片原檔快取有效期 90
                  天。變更後只更新相關項目，核實時直接讀取 Flickr。
                </p>
                {weekly && (inTrash || weekly.done) && (
                  <p>{cachePaused ? "每週快取已暫停" : weekly.text}</p>
                )}
                <p>
                  週一首次連線重建全帳號縮圖及相簿快取，錯過則當週補做。會使用網路流量、磁碟空間及
                  API 額度，可暫停。
                </p>
                <button
                  title="清除本機縮圖、資訊與幻燈片原檔快取，保留雲端照片及用量紀錄"
                  disabled={!!busy}
                  onClick={() => {
                    stopCache();
                    void Promise.all([clearCache(), invoke("clear_originals")])
                      .then(() =>
                        setNotice({
                          success: true,
                          text: "所有帳號的照片快取已清除，用量紀錄不變。",
                        }),
                      )
                      .catch((e) => notify(String(e), true));
                  }}
                >
                  清除所有帳號的照片快取
                </button>
              </div>
            </details>
            <details className="fold" open>
              <summary>Flickr API 用量</summary>
              <div className="inside quota">
                <div className="quota-row">
                  {!usageError && (
                    <span
                      className="quota-pie"
                      role="meter"
                      aria-label="最近 60 分鐘 Flickr API 用量"
                      aria-valuemin={0}
                      aria-valuemax={quotaLimit}
                      aria-valuenow={Math.min(used, quotaLimit)}
                      title="藍色表示最近 60 分鐘已使用的比例，灰色表示剩餘額度"
                      style={{
                        background: `conic-gradient(#0063dc ${quotaPercent}%, #50545a 0)`,
                      }}
                    />
                  )}
                  <b>
                    {usageError ? "—" : used.toLocaleString()}{" "}
                    <span>/ {quotaLimit.toLocaleString()} 次</span>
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
                    summary="無法取得用量，請檢查本機儲存空間。"
                  />
                ) : null}
                <p>
                  本機最近 60 分鐘的 API 請求，重啟後接續計算。3,000
                  次是本機保護上限。
                </p>
              </div>
            </details>
          </>
        }
        openDetails={link}
        details={(it) =>
          !it.video && (
            <button
              title="在瀏覽器查看這張 Flickr 照片"
              className="openlink"
              onClick={() => link(it)}
            >
              <ExternalLink size={13} />在 Flickr 開啟相片
            </button>
          )
        }
        footer={
          <>
            <Background
              direction={downloads ? "下載" : "上傳"}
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
                  label: "下載",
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
                ? "是否清空膠片批次作業區？"
                : "是否移出本次作業的選片？"
            }
            close={() => answerCleanup()}
          >
            <p>
              <strong>{cleanup.label}已完成。</strong>作業區中有{" "}
              {cleanupPicks.all.size} 筆本次選片。
              {cleanupPicks.done.size < cleanupPicks.all.size && (
                <>
                  其中 {cleanupPicks.done.size} 筆已解除，另有{" "}
                  {cleanupPicks.all.size - cleanupPicks.done.size}{" "}
                  筆未解除。清空會一併移出這些選片。
                </>
              )}
              {cleanupPicks.all.size < normalBasket.size && (
                <>
                  另有 {normalBasket.size - cleanupPicks.all.size}{" "}
                  筆在核實期間選入，會保留在作業區。
                </>
              )}
            </p>
            <p>清空只會移出選片。Flickr 上的照片、影片和相簿歸屬都會保留。</p>
            <div className="buttons">
              <button
                title="保留目前全部選片（Esc）"
                onClick={() => answerCleanup()}
              >
                保留選片
              </button>
              {cleanupPicks.done.size < cleanupPicks.all.size && (
                <button
                  title="未解除的選片會保留"
                  onClick={() => answerCleanup("done")}
                >
                  僅移出已完成 {cleanupPicks.done.size} 筆
                </button>
              )}
              <button
                className="cta"
                title="只移出本次作業前的選片，不刪除原檔"
                onClick={() => answerCleanup("all")}
              >
                {cleanupPicks.all.size === normalBasket.size
                  ? "清空作業區"
                  : "移出本次選片"}{" "}
                · {cleanupPicks.all.size} 筆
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
        <Modal title="待刪除相簿" locked close={() => {}}>
          <p role="status">{trashProgress}</p>
          <button
            title="完成目前一筆後停止，已完成的變更會保留"
            onClick={() =>
              void invoke("stop_album_work").catch((e) => notify(String(e)))
            }
          >
            停止後續處理
          </button>
        </Modal>
      )}
      {keys && (
        <Modal title="Flickr 金鑰管理" close={() => keysOpen(false)}>
          <p>
            {saved === null
              ? "無法讀取系統憑證庫"
              : saved
                ? "已儲存 API Key 與 Secret"
                : "尚未儲存 API Key 與 Secret"}
          </p>
          <small>
            macOS 使用鑰匙圈，Windows
            使用認證管理員。只需輸入一次金鑰，後續連線仍會前往 Flickr
            授權。新金鑰驗證成功後才會取代舊金鑰。
          </small>
          {forget ? (
            <>
              <p className="risk">
                將移除此電腦上的金鑰並中斷連線，未儲存的選取和星等會清除。Flickr
                上的照片與應用程式不受影響。
              </p>
              <div className="buttons">
                <button
                  title="回到上一步，暫不送出變更"
                  onClick={() => askForget(false)}
                >
                  返回
                </button>
                <button
                  title="移除本機金鑰並登出，未儲存的選片會清除"
                  className="danger"
                  onClick={clearKeys}
                >
                  確認移除
                </button>
              </div>
            </>
          ) : (
            <div className="buttons" style={{ marginTop: 18 }}>
              {saved !== false && (
                <button
                  title="查看移除金鑰及中斷連線的影響"
                  className="danger"
                  onClick={() => askForget(true)}
                >
                  移除金鑰
                </button>
              )}
              <button title="關閉此視窗" onClick={() => keysOpen(false)}>
                關閉
              </button>
              <button
                title="驗證並儲存 Flickr API Key 與 Secret"
                className="cta"
                onClick={() => {
                  keysOpen(false);
                  void connect(session || "read", true);
                }}
              >
                {saved === false ? "設定金鑰" : "變更金鑰"}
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
              ? "已核實 Flickr 網站相簿順序。"
              : "已套用本機相簿排序。";
            try {
              if (!orderAccount) throw Error("無法識別本機帳號。");
              localStorage.setItem(
                orderKey(orderAccount),
                JSON.stringify(order),
              );
              setNotice({ text: message, success: true });
            } catch (e) {
              notify(message + "無法保存下次顯示偏好。" + String(e), true);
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
                ? "刪除空相簿"
                : draftEditor === "new"
                  ? "新增空相簿"
                  : "空相簿更名",
            );
            editDraft(null);
            setSearch("");
            setNotice({
              text: row
                ? "已儲存本機空相簿「" + row.title + "」。"
                : "已移除本機空相簿。",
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
              text: "已核實「" + albumMenu.album.title + "」的新封面。",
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
              error: error + " 請先核對，勿重送。",
            });
          }}
        />
      )}
      {maintenance && (
        <Modal title="索引維護" close={() => manageIndex(false)}>
          <p>
            程式會自動同步並在需要時重建索引。若同步後仍缺少照片或數量不一致，可重新讀取目前圖庫或相簿的所有分頁，會增加
            Flickr 請求用量。選片會保留。
          </p>
          <div className="buttons">
            <button title="取消此步驟並返回" onClick={() => manageIndex(false)}>
              取消
            </button>
            <button
              title="重新讀取目前來源的所有分頁，會增加 API 用量"
              onClick={() => {
                manageIndex(false);
                refreshFocus();
                index.sync(scope.current, true);
              }}
            >
              完整重建索引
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
          title={albumActions[mode] + " · " + selected.size + " 筆"}
          close={() => action("")}
        >
          <details className="manifest">
            <summary>膠片批次作業區 · 全部 {chosen.length} 筆</summary>
            <div>
              {chosen.map((p) => (
                <span key={p.id}>
                  {p.video && "▶ 影片 · "}
                  {p.title || "未命名"} · {p.id}　來源{" "}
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
                    新相簿　<strong>{title}</strong>
                    <br />
                    封面　{mainPhoto?.title || "未命名"}（{primary}）<br />
                    說明　{description || "未填寫"}
                    <br />
                  </>
                )}
                {from && (
                  <>
                    來源　
                    {origins
                      .map(
                        ([id, keys]) =>
                          label(id) + "（" + id + "）" + keys.length + " 筆",
                      )
                      .join("、")}
                    <br />
                  </>
                )}
                {to && !creating && (
                  <>
                    目標　{label(to)}（{to}）
                    <br />
                  </>
                )}
                只改變相簿歸屬，保留原檔。
                {mode === "move" ? "讀回核實全數加入目標後，才解除來源。" : ""}
              </p>
              <p>
                最多 {calls} 次寫入，另需至少 {minReads}{" "}
                次讀回核對，實際依相簿頁數而定。本程式近一小時尚餘{" "}
                {Math.max(0, 3000 - used)} 次
                {from && from !== src ? "，另需分頁檢查來源相簿" : ""}。
                {!creating &&
                  mode !== "remove" &&
                  "若預估可省下請求，會先讀取目標相簿，略過已加入的項目。"}
                預查、補查與同步另計讀取用量。
                若回應延遲，將自動在背景核實，請勿重送變更。
                {calls + minReads + used > 3000 && (
                  <strong>目前額度不足，請減少選取數量或稍後再試。</strong>
                )}
              </p>
              <div className="buttons">
                <button
                  title="回到上一步，暫不送出變更"
                  onClick={() => confirm(false)}
                >
                  返回
                </button>
                <button
                  title="將預覽中的變更寫入 Flickr，完成後自動核實"
                  className="cta"
                  disabled={calls + minReads + used > 3000}
                  onClick={() => void apply()}
                >
                  確認變更
                </button>
              </div>
            </>
          ) : (
            <>
              {mode !== "create" && mode !== "add" && (
                <label>
                  來源相簿
                  <select
                    value={from}
                    onChange={(e) => {
                      origin(e.target.value);
                      if (!creating) target("");
                    }}
                  >
                    <option value="">請選擇所有選片共同的來源相簿</option>
                    {allKnown && groupsBySource.size > 1 && (
                      <option value="@origins">
                        依作業區各自來源 · {groupsBySource.size} 本相簿
                      </option>
                    )}
                    {catalogue
                      .filter((a) => !isDraft(a) && remote.has(a.id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title} · {a.count + (a.videos ?? 0)} 筆
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {mode !== "create" && (
                <>
                  {!newDestination && (
                    <label>
                      搜尋目標
                      <input
                        value={find}
                        onChange={(e) => {
                          setFind(e.target.value);
                          target("");
                        }}
                        placeholder="相簿名稱"
                      />
                    </label>
                  )}
                  <label>
                    目標相簿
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
                          ? "選擇既有相簿或建立新相簿"
                          : "請選擇"}
                      </option>
                      {mode === "move" && (
                        <option value="@new">＋ 建立新相簿</option>
                      )}
                      {filterAlbums(catalogue, find, origins).map((a) => (
                        <option
                          key={a.id}
                          value={a.id}
                          disabled={!isDraft(a) && !remote.has(a.id)}
                        >
                          {a.title} ·{" "}
                          {isDraft(a)
                            ? "本機空相簿"
                            : a.count + (a.videos ?? 0) + " 筆"}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {creating && (
                <>
                  <label>
                    相簿名稱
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
                    說明（選填）
                    <input
                      value={description}
                      maxLength={2000}
                      onChange={(e) => describe(e.target.value)}
                    />
                  </label>
                  <label>
                    相簿封面
                    <select
                      value={primary}
                      onChange={(e) => cover(e.target.value)}
                    >
                      {chosen.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.video && "▶ 影片 · "}
                          {p.title || "未命名"} · {p.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {mainPhoto?.thumb && (
                    <CachedImage
                      style={{ maxHeight: 100, maxWidth: "100%" }}
                      src={mainPhoto.thumb}
                      alt="封面預覽"
                    />
                  )}
                  <p>
                    {mode === "move"
                      ? "將建立 Flickr 相簿並加入全部 " +
                        selected.size +
                        " 筆選片。核實全數加入後才解除來源。"
                      : "將加入全部 " +
                        selected.size +
                        " 筆選片，保留原有相簿歸屬。"}
                  </p>
                  {albums.some((a) => a.title === title) && (
                    <p className="risk">已有同名相簿，會另外建立一本。</p>
                  )}
                </>
              )}
              {selected.size > 2900 && (
                <p>單批最多 2,900 張，請縮小選取範圍。</p>
              )}
              <button
                title="先查看照片、來源、目標及預計用量"
                className="cta"
                disabled={!!invalid}
                onClick={() => confirm(true)}
              >
                預覽變更 <ArrowRight size={16} />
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
