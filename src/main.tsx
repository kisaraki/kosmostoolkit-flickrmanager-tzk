import { useCallback, useState, useRef, useMemo, useEffect } from "react";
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
import { recheck, type AlbumIntent, type Membership } from "./albumChecks";
import { Progress, Result, type Notice } from "./feedback";
import { Find, Dates, Modal, Cover } from "./shared";
import { Studio } from "./studio";
import { Updates } from "./updates";
import { SyncDialog } from "./syncDialog";
import { PhotoEditor, type Update } from "./photoEditor";
import type { Access, PhotoAction } from "./photoActions";
import { arrange, initialOptions } from "./browser";
import { useLibrary, useVisiblePage } from "./useLibrary";
import { within, batchCost } from "./common";
type Album = {
  id: string;
  title: string;
  count: number;
  videos: number | null;
};
const unfiled = "@unfiled";
type ScanReport = {
  step: number;
  status: string;
  photos: Photo[] | null;
  plain: number;
  automatic: number;
};
import {
  ALL,
  UNKNOWN,
  affectedDays,
  cameraDay,
  changedIds,
  groupDays,
  mergeDays,
  needsGroups,
  project,
  readDays,
  selectDay,
  virtualCounts,
  type DayPage,
  reconcile,
  type VerifiedFields,
  type Photo,
  type Mutation,
} from "./reload";
function Library() {
  const [session, sessionSet] = useState<"" | Access>("");
  const [editor, openEditor] = useState<{
    photo: Photo;
    op: PhotoAction;
  } | null>(null);
  const [sync, showSync] = useState(false);
  const lastId = useRef("");
  const confirmedDeleted = useRef(new Set<string>());
  const waiting = useRef(new Map<string, VerifiedFields>());
  const guard = (items: Photo[], current?: string) =>
    reconcile(
      items,
      waiting.current,
      (id) => invoke<VerifiedFields>("photo_info", { id }),
      current,
    );
  const canWrite = session === "write" || session === "delete";
  const [albums, setAlbums] = useState<Album[]>([]),
    [photos, setPhotos] = useState<Photo[]>([]);
  const [src, setSrc] = useState(""),
    [search, setSearch] = useState(""),
    [kind, setKind] = useState<"date" | "uploaded">("date"),
    [range, setRange] = useState(["", ""]);
  const [selected, select] = useState<Set<string>>(new Set()),
    [page, go] = useState(1),
    [busy, setBusy] = useState(""),
    [notice, setNotice] = useState<Notice | null>(null);
  const dismiss = useCallback(
    (shown: Notice) =>
      setNotice((current) => (current === shown ? null : current)),
    [],
  );
  function notify(text: string) {
    setNotice(text ? { text } : null);
  }
  const [total, setTotal] = useState(0),
    [loaded, setLoaded] = useState(0),
    [pages, setPages] = useState(0);
  const [mode, action] = useState(""),
    [from, origin] = useState(""),
    [to, target] = useState(""),
    [find, setFind] = useState(""),
    [step, confirm] = useState(false);
  const stop = useRef(false);
  const [used, setUsed] = useState(0);
  const [scan, setScan] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const special = src === unfiled;
  useEffect(() => {
    let disposed = false;
    const check = () =>
      void invoke<number>("usage")
        .then((n) => {
          if (!disposed) setUsed(n);
        })
        .catch(() => {});
    check();
    const timer = window.setInterval(check, busy ? 5000 : 30000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [!!busy]);
  const [options, setOptions] = useState(initialOptions);
  const incomplete = loaded < pages,
    match = (id: string) => albums.find((a) => a.id === id),
    label = (id: string) =>
      id === unfiled ? "待處理照片" : match(id)?.title || "所有照片";
  const activeAlbum = match(src);
  const [preferredDay, pickDay] = useState("");
  const shifted = useRef(false);
  const grouped = needsGroups(
    activeAlbum?.count ?? (!src && incomplete ? total : 0),
    photos.length,
  );
  const eligible = useMemo(
    () =>
      arrange(
        photos.filter((p) => within(p[kind], range[0], range[1])),
        options,
      ),
    [photos, range, kind, options],
  );
  const groups = useMemo(
    () => (grouped ? groupDays(eligible) : []),
    [grouped, eligible],
  );
  const day = selectDay(groups, preferredDay);
  const dayIndex = groups.findIndex(([key]) => key === day);
  const filtered = useMemo(
    () =>
      day && day !== ALL
        ? eligible.filter((p) => cameraDay(p.date) === day)
        : eligible,
    [day, eligible],
  );
  function changeDay(value: string) {
    notify("");
    pickDay(value);
    reset();
  }
  const library = useLibrary(filtered, selected, select, go);
  const shownPage = useVisiblePage(page, library.items.length, go);
  function reset() {
    library.clear();
    select(new Set());
    go(1);
  }
  function changeRange(v: string[]) {
    setNotice((prev) => (prev?.retry || prev?.success ? null : prev));
    setRange(v);
    reset();
  }
  async function openUnfiled(resume = false, preserveNotice = false) {
    stop.current = false;
    setScanning(true);
    let restart = !resume;
    try {
      if (restart) {
        setBusy("重新整理相簿，準備核對…");
        if (!preserveNotice) notify("");
        reset();
        pickDay("");
        shifted.current = false;
        setSrc(unfiled);
        setScan(null);
        setLoaded(0);
        setPages(0);
        setTotal(0);
        setPhotos([]);
        if (!special) setOptions((o) => ({ ...o, text: "", min: 0 }));
        setAlbums(await invoke<Album[]>("refresh"));
      }
      setBusy("核對待處理照片…");
      while (!stop.current) {
        const result = await invoke<ScanReport>("unfiled_step", { restart });
        restart = false;
        setScan(result);
        if (result.photos !== null) {
          if (result.photos.some((p) => confirmedDeleted.current.has(p.id))) {
            throw Error("Flickr 清單仍包含已核實刪除的照片，請稍後重新核對。");
          }
          result.photos = await guard(result.photos);
          setPhotos(result.photos);
          setTotal(result.photos.length);
          return;
        }
        setBusy(result.status + "　·　已讀取 " + result.step + " 次");
      }
    } catch (e) {
      setScan(null);
      notify("相簿歸屬尚未核對完成。" + String(e));
    } finally {
      setScanning(false);
      setBusy("");
    }
  }
  async function load(id: string, first = 1, all = false) {
    stop.current = false;
    if (first === 1) {
      setScan(null);
      reset();
      pickDay("");
      setNotice((prev) => (prev?.success || prev?.retry ? null : prev));
      shifted.current = false;
      setSrc(id);
      if (id !== src) setOptions((old) => ({ ...old, text: "", min: 0 }));
      setLoaded(0);
      setPages(0);
      setTotal(0);
      setPhotos([]);
    }
    let temp = first === 1 ? [] : photos,
      seen = new Set(temp.map((p) => p.id));
    let expected = first === 1 ? undefined : total;
    const overlap = first > 1 && shifted.current;
    const start = overlap ? first - 1 : first;
    if (first > 1 && day) pickDay(day);
    try {
      for (let p = start; !stop.current; p++) {
        setBusy(
          "載入 Flickr 第 " + p + " 頁" + (all ? "，建立拍攝日索引…" : ""),
        );
        const [items, count, n] = await invoke<[Photo[], number, number]>(
          "photos",
          { album: id, page: p },
        );
        expected ??= count;
        if (
          expected !== count ||
          (!(overlap && p === start) && items.some((item) => seen.has(item.id)))
        )
          throw Error("Flickr 分頁內容變動，請重新整理。");
        if (items.some((item) => confirmedDeleted.current.has(item.id))) {
          notify(
            "Flickr 清單仍列出已核實刪除的照片，已暫時隱藏。總數可能尚未更新，請稍後重新整理。",
          );
        }
        temp = temp.concat(
          (await guard(items)).filter(
            (x) =>
              !confirmedDeleted.current.has(x.id) &&
              !seen.has(x.id) &&
              seen.add(x.id),
          ),
        );
        setPhotos(temp);
        setTotal(count);
        setPages(n);
        setLoaded(p);
        shifted.current = false;
        if (p >= n || (!all && p >= first)) break;
      }
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy("");
    }
  }
  const [keys, keysOpen] = useState(false),
    [forget, askForget] = useState(false),
    [saved, keyStatus] = useState<boolean | null>(null);
  const [albumTitle, nameAlbum] = useState(""),
    [description, describe] = useState(""),
    [primary, cover] = useState("");
  const creating = mode === "create";
  const chosen = useMemo(
    () => (creating ? photos.filter((p) => selected.has(p.id)) : []),
    [creating, photos, selected],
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
      notify(String(e));
    }
  }
  async function clearKeys() {
    keysOpen(false);
    setBusy("清除本機金鑰…");
    try {
      await invoke("forget_key");
      library.load();
      setScan(null);
      setPhotos([]);
      setAlbums([]);
      setSrc("");
      setOptions(initialOptions);
      reset();
      sessionSet("");
      setSearch("");
      notify("已移除這台電腦上的 Flickr 金鑰並中斷連線。");
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy("");
    }
  }
  async function changeAccess(access: Access, change = false) {
    const a = await invoke<Album[]>("login", { access, change });
    setAlbums(a);
    sessionSet(access);
  }
  async function connect(access: Access, change = false) {
    setBusy("請在瀏覽器完成 Flickr 授權");
    notify("");
    try {
      await changeAccess(access, change);
      if (change) notify("已驗證並儲存 Flickr 金鑰。");
      if (session) return;
      lastId.current = "";
      confirmedDeleted.current.clear();
      waiting.current.clear();
      setOptions(initialOptions);
      library.load();
      changeRange(["", ""]);
      await load("");
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy("");
    }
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
    await refresh({ ...result, id: photo.id });
  }

  // Every remote mutation ends here, including partial or ambiguous writes.
  // A failed read never causes a write to be submitted again.
  async function refresh(
    change?: Mutation,
    attempt?: AlbumIntent,
    checked?: Membership,
  ) {
    if (special && !scan?.photos) return openUnfiled();
    stop.current = false;
    const plan = attempt ?? (!change ? notice?.retry : undefined);
    notify("");
    let rows: Map<string, Membership> | undefined;
    let retry: AlbumIntent | undefined;
    if (plan) {
      const check = await recheck(
        plan,
        (id) => invoke<Membership>("check_sync", { id }),
        setBusy,
        () => stop.current,
        checked,
      );
      rows = check.rows;
      retry = check.pending;
      const { ids, automatic, leave } = plan;
      change = retry
        ? { kind: "uncertain", ids, error: check.text }
        : { kind: "album", ids, automatic, leave };
      stop.current = false;
    }
    const current = change && "id" in change ? change.id : undefined;
    const ids = changedIds(change);
    const local = project(photos, change);
    const removed = photos.length - local.length;
    const partial = change?.kind === "uncertain";
    const message = !change
      ? ""
      : change.kind === "uncertain"
        ? change.error
        : change.kind === "delete"
          ? "已核實刪除照片 " + change.id + "。"
          : change.kind === "exif"
            ? "已核實替換原檔，已保留本機備份。"
            : change.kind === "rename"
              ? "已核實新標題「" + change.title + "」。"
              : (plan ? plan.mode === "create" : creating)
                ? "已核實新增相簿「" +
                  (plan?.title ?? albumTitle.trim()) +
                  "」，共 " +
                  ids.size +
                  " 張。"
                : "已核實 " + ids.size + " 張的相簿歸屬變更。";
    function loading(text: string) {
      setBusy(
        (partial
          ? retry
            ? "仍有 " + retry.remaining.length + " 張待核對。"
            : ""
          : message) + text,
      );
    }
    let next = local;
    let count = Math.max(0, total - removed);
    let pending = "";
    let delayed = "";
    // Scope is derived from the original index, even when this change empties a day.
    const days = change
      ? affectedDays(photos, change)
      : day && day !== ALL
        ? new Set([day])
        : new Set(
            library.items
              .slice((shownPage - 1) * 40, shownPage * 40)
              .map((p) => cameraDay(p.date)),
          );
    const byDay = grouped || special || incomplete;
    const scope =
      byDay && days.size
        ? days.size === 1
          ? [...days][0]
          : days.size + " 個拍攝日"
        : "相簿";
    function commit(items: Photo[]) {
      setPhotos(items);
      setTotal(special ? items.length : count);
      if (special && scan)
        setScan({ ...scan, photos: items, ...virtualCounts(items) });
      const visible = arrange(
        items.filter(
          (p) =>
            within(p[kind], range[0], range[1]) &&
            (!day || day === ALL || cameraDay(p.date) === day),
        ),
        options,
      );
      const available = new Set(visible.map((p) => p.id));
      select(
        (prev) =>
          new Set(
            [...prev].filter(
              (id) =>
                available.has(id) && !(change?.kind === "album" && ids.has(id)),
            ),
          ),
      );
    }
    if (removed && incomplete) shifted.current = true;
    if (day) pickDay(day);
    loading("同步相簿清單…");
    if (change) commit(local);
    try {
      let catalog = albums;
      try {
        catalog = await invoke<Album[]>("refresh");
        setAlbums(catalog);
      } catch (e) {
        pending += "相簿清單未更新。" + String(e);
      }
      if (src && !special && !catalog.some((a) => a.id === src)) {
        await load("");
        setNotice({
          text: message + "來源相簿已不存在，已回到所有照片。",
          success: !partial,
        });
        return;
      }
      if (!byDay) {
        loading("重新載入相簿…");
        const [items, n, maximum] = await invoke<[Photo[], number, number]>(
          "photos",
          { album: src, page: 1 },
        );
        count = n;
        const fresh = await guard(
          items.filter((p) => !confirmedDeleted.current.has(p.id)),
          current,
        );
        next = project(fresh, change);
        if (next.length !== items.length) {
          delayed = "Flickr 清單更新較慢，已依核實結果顯示。";
          count = Math.max(0, n - (items.length - next.length));
        }
        setLoaded(1);
        setPages(maximum);
      } else {
        // A successful batch already checked its target and source. On partial
        // failures recover membership only for affected IDs in this view.
        if (partial) {
          const recovered = new Map<string, Photo | null>();
          const touched = new Map(
            next.filter((x) => ids.has(x.id)).map((x) => [x.id, x]),
          );
          let checks = 0;
          for (const id of rows?.keys() ?? ids) {
            if (stop.current || checks++ >= 20) {
              pending += " 部分批次尚未核實，請重建索引。";
              break;
            }
            const p = touched.get(id);
            if (!p) continue;
            if (!rows)
              loading(
                "核對可能已變更的照片 " +
                  (recovered.size + 1) +
                  " / " +
                  ids.size,
              );
            const r =
              rows?.get(id) ?? (await invoke<Membership>("check_sync", { id }));
            if (!r.info) {
              pending += " 有照片查無資料，請核對其 ID。";
              continue;
            }
            const current = {
              ...p,
              title: r.info.title,
              date: r.info.date,
              thumb: r.info.thumb || p.thumb,
            };
            if (!r.albums && src && !pending)
              pending += " 部分照片的相簿歸屬尚未核實。";
            if (r.albums && special) {
              const auto = catalog
                .filter((a) => a.title.trim() === "自動上傳")
                .map((a) => a.id);
              if (r.albums.some((a) => !auto.includes(a)))
                recovered.set(id, null);
              else
                recovered.set(id, {
                  ...current,
                  album: r.albums.length ? "僅自動上傳" : "完全無相簿",
                });
            } else if (r.albums && src && !r.albums.includes(src))
              recovered.set(id, null);
            else recovered.set(id, current);
          }
          next = next.flatMap((p) =>
            recovered.has(p.id) ? (recovered.get(p.id) ?? []) : [p],
          );
          if (next.length !== local.length) {
            count -= local.length - next.length;
            if (incomplete) shifted.current = true;
          }
        }
        const fresh = await readDays(days, async (key, p) => {
          if (stop.current) throw Error("已停止讀取。");
          loading("重新載入 " + key + " · 第 " + p + " 頁");
          return invoke<DayPage>("reload_day", {
            album: src,
            day: key,
            page: p,
          });
        });
        if (days.has(UNKNOWN)) {
          for (const p of next.filter((x) => cameraDay(x.date) === UNKNOWN)) {
            if (change && !ids.has(p.id)) {
              fresh.set(p.id, p);
              continue;
            }
            if (stop.current) throw Error("已停止讀取。");
            loading("核對日期不詳的照片…");
            const info = await invoke<Pick<Photo, "date" | "title" | "thumb">>(
              "photo_info",
              { id: p.id },
            );
            fresh.set(p.id, {
              ...p,
              title: info.title,
              date: info.date,
              thumb: info.thumb || p.thumb,
            });
          }
        }
        for (const row of await guard([...fresh.values()], current))
          fresh.set(row.id, row);
        const merged = mergeDays(next, days, fresh, change);
        next = merged.items;
        if (merged.missing)
          pending +=
            " 有 " + merged.missing + " 張未出現在日期查詢，已保留原資料。";
        const index = catalog.find((a) => a.id === src);
        if (index && !incomplete && index.count !== next.length)
          pending += " 相簿張數與索引不符，請重建索引。";
      }
      commit(next);
      setNotice({
        text:
          message +
          (pending || delayed || (partial ? "" : scope + "已同步並重新載入。")),
        success: !partial && !pending,
        retry,
      });
    } catch (e) {
      commit(next);
      setNotice({
        text:
          message + pending + " 重新載入未完成，未重送任何變更。" + String(e),
        retry,
      });
    } finally {
      setBusy("");
    }
  }
  function begin(m: string) {
    notify("");
    action(m);
    nameAlbum("");
    describe("");
    cover([...selected][0] ?? "");
    origin(m === "create" || m === "add" || special ? "" : src);
    target("");
    confirm(false);
    setFind("");
  }
  const applying = useRef(false);
  async function apply() {
    if (applying.current || busy) return;
    applying.current = true;
    action("");
    const ids = new Set(selected);
    lastId.current = [...ids][0] ?? "";
    setBusy("批次處理並核對 " + ids.size + " 張，請勿關閉程式");
    notify("");
    const title = albumTitle.trim();
    const automatic =
      special && (creating ? title : match(to)?.title.trim()) === "自動上傳";
    const leave = special
      ? !automatic
      : (mode === "remove" || mode === "move") && src === from;
    const plan = {
      mode,
      from,
      to,
      ids,
      remaining: [...ids],
      automatic,
      leave,
      title,
    };
    const onProgress = new Channel<{
      text: string;
      created: string | null;
      writing: boolean;
    }>();
    let writing = false;
    onProgress.onmessage = (event) => {
      if (event.created) plan.to = event.created;
      writing ||= event.writing;
      setBusy(event.text);
    };
    try {
      let error: string | undefined;
      try {
        if (creating) {
          await invoke<string>("create_album", {
            title,
            description,
            ids: [primary, ...[...ids].filter((id) => id !== primary)],
            onProgress,
          });
          setSearch("");
        } else
          await invoke<number>("apply_batch", {
            mode,
            from,
            to,
            ids: [...ids],
            onProgress,
          });
      } catch (e) {
        error = String(e);
      } finally {
        // Ignore late channel events once verification or reload has taken over.
        onProgress.onmessage = () => {};
      }
      if (error === undefined)
        await refresh({ kind: "album", ids, automatic, leave });
      else if (!writing) {
        setBusy("");
        notify(error);
      } else if (creating && !plan.to) {
        // A name cannot identify the created album. Only reload the catalogue.
        await refresh({ kind: "uncertain", ids: new Set(), error });
      } else await refresh(undefined, plan);
    } finally {
      applying.current = false;
    }
  }
  const actions: Record<string, string> = {
    add: "加入相簿",
    remove: "解除相簿",
    move: "轉移相簿",
    create: "新增相簿",
  };
  const invalid = creating
    ? !mainPhoto || !albumTitle.trim() || selected.size > 2900
    : (mode !== "remove" && !to) ||
      (mode !== "add" && !from) ||
      from === to ||
      selected.size > 2900;
  const calls = creating ? selected.size : batchCost(mode, selected.size);
  const minReads =
    mode === "remove"
      ? 1
      : Math.ceil(selected.size / 500) + Number(mode === "move");
  const link = (p: Photo) =>
    void invoke("view_photo", { id: p.id }).catch((e) => notify(String(e)));
  return (
    <>
      <Studio<Photo>
        ready={!!session && (!special || !!scan?.photos?.length)}
        items={library.items}
        library={library}
        selected={selected}
        setSelected={select}
        options={options}
        setOptions={setOptions}
        scope={JSON.stringify([
          src,
          !!session,
          kind,
          range,
          day,
          library.subset,
        ])}
        onPhotoAction={(photo, op) => {
          if (session && !busy) {
            notify("");
            lastId.current = photo.id;
            openEditor({ photo, op });
          }
        }}
        title={label(src)}
        hideCount={special && !scan?.photos}
        page={shownPage}
        go={go}
        image={(it) => it.thumb}
        busy={!!busy}
        top={
          <>
            <Updates disabled={!!busy} connected={!!session} />
            <button disabled={!!busy} onClick={manageKeys}>
              金鑰管理
            </button>
            {session ? (
              <>
                <button disabled={!!busy} onClick={() => showSync(true)}>
                  核對同步
                </button>
                <button
                  disabled={!!busy}
                  onClick={() => void refresh()}
                  title={
                    day && day !== ALL
                      ? "同步並重新載入 " + day
                      : "同步並重新載入"
                  }
                >
                  <RefreshCw size={14} />
                </button>
                <select
                  aria-label="Flickr 權限"
                  title="切換權限需重新授權"
                  value={session}
                  disabled={!!busy}
                  onChange={(e) => connect(e.target.value as Access)}
                >
                  <option value="read">唯讀</option>
                  <option value="write">編輯與管理</option>
                  <option value="delete">管理與刪除</option>
                </select>
              </>
            ) : (
              <span className="session">
                <span className="dot" /> 尚未連線
              </span>
            )}
          </>
        }
        left={
          <>
            <div className="sectiontitle">圖庫</div>
            <button
              className={"nav " + (!src ? "current" : "")}
              onClick={() => {
                notify("");
                if (!src && photos.length) void refresh();
                else void load("");
              }}
              disabled={!session || !!busy}
            >
              <Images size={16} />
              所有照片
            </button>
            <button
              className={"nav " + (special ? "current" : "")}
              disabled={!session || !!busy}
              onClick={() =>
                special && scan?.photos ? refresh() : openUnfiled()
              }
              title="完全沒有相簿，或只屬於「自動上傳」。僅在本機彙整。"
            >
              <FolderMinus size={16} />
              待處理照片
              <small>
                {special && scan?.photos ? total.toLocaleString() : ""}
              </small>
            </button>
            <div className="sidehead">
              我的相簿 <small>{albums.length.toLocaleString()}</small>
            </div>
            <Find value={search} change={setSearch} hint="尋找相簿" />
            <nav>
              {albums
                .filter((a) =>
                  a.title.toLowerCase().includes(search.toLowerCase()),
                )
                .map((a) => (
                  <button
                    title={
                      a.title +
                      " · " +
                      a.count +
                      " 張照片" +
                      (a.videos === null ? "" : " · " + a.videos + " 部影片")
                    }
                    key={a.id}
                    disabled={!!busy}
                    className={"nav " + (src === a.id ? "current" : "")}
                    onClick={() => {
                      notify("");
                      if (src === a.id && photos.length) void refresh();
                      else void load(a.id, 1, a.count > 500);
                    }}
                  >
                    <Folder size={15} />
                    <span>{a.title}</span>
                    <small>{a.count} 張</small>
                  </button>
                ))}
              {!session ? (
                <p>連線後顯示您的 Flickr 相簿</p>
              ) : (
                !albums.some((a) =>
                  a.title.toLowerCase().includes(search.toLowerCase()),
                ) && <p>沒有符合的相簿</p>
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
              {session === "delete"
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
                    await invoke("logout");
                    library.load();
                    setScan(null);
                    setPhotos([]);
                    setAlbums([]);
                    setSrc("");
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
            {!busy && notice && (
              <Result
                notice={notice}
                dismiss={dismiss}
                retry={() => void refresh()}
              />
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
                        {key}　·　{n.toLocaleString()} 張
                      </option>
                    ))}
                    <option value={ALL}>全部日期 · 跨日選取</option>
                  </select>
                </label>
                <button
                  aria-label="較新一天"
                  disabled={!!busy || dayIndex < 1}
                  onClick={() => changeDay(groups[dayIndex - 1][0])}
                >
                  ‹
                </button>
                <button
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
                <button disabled={!!busy} onClick={() => void refresh()}>
                  {day === ALL ? "同步本頁日期" : "同步此群"}
                </button>
              </div>
            )}
            {busy && (
              <Progress
                text={busy}
                stop={
                  busy.startsWith("載入") ||
                  busy.includes("重新載入 ") ||
                  busy.includes("核對日期不詳") ||
                  busy.includes("核對可能") ||
                  busy.startsWith("正在重新核對") ||
                  scanning
                    ? () => {
                        stop.current = true;
                      }
                    : undefined
                }
              />
            )}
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
                    ? "目前沒有待處理照片"
                    : scan
                      ? "已暫停核對"
                      : "尚未完成核對"}
              </h2>
              <p>
                {scanning
                  ? "只讀取相片資訊，完成後才顯示縮圖。"
                  : scan?.photos
                    ? "目前沒有符合這兩項條件的照片。"
                    : "請按上方按鈕繼續或重新核對。"}
              </p>
            </div>
          ) : (
            <div className="intro">
              <Cover />
              <h2>連接 Flickr 圖庫</h2>
              <p>以縮圖瀏覽您的相片，依日期選取並整理相簿。</p>
              <div className="buttons">
                <button
                  className="cta"
                  disabled={!!busy}
                  onClick={() => connect("read")}
                >
                  唯讀連線 <ArrowRight size={15} />
                </button>
                <button disabled={!!busy} onClick={() => connect("write")}>
                  <ArrowLeftRight size={14} />
                  編輯照片與相簿
                </button>
                <button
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
            </div>
          )
        }
        summary={
          session && special ? (
            <div className="summary scan-summary">
              <span>
                {scan?.photos
                  ? "完全無相簿 " +
                    scan.plain.toLocaleString() +
                    " 張　·　僅自動上傳 " +
                    scan.automatic.toLocaleString() +
                    " 張　·　核對 " +
                    scan.step +
                    " 次"
                  : "完全無相簿 ＋ 僅「自動上傳」　·　核對完成後顯示"}
                {!busy &&
                scan &&
                !albums.some((a) => a.title.trim() === "自動上傳")
                  ? "　未找到「自動上傳」相簿"
                  : ""}
              </span>
              {scan?.photos && (
                <button
                  disabled={!!busy}
                  title="重新核對所有相簿，可能需要大量 API 請求"
                  onClick={() => openUnfiled()}
                >
                  完整重建索引
                </button>
              )}
              {!busy && !scan?.photos && (
                <button onClick={() => openUnfiled(!!scan)}>
                  {scan ? "繼續核對" : "重新核對"}
                </button>
              )}
            </div>
          ) : (
            session && (
              <div className="summary">
                <span>
                  已載入 {photos.length.toLocaleString()} 張　／　
                  {total.toLocaleString()} 筆
                  {activeAlbum?.videos != null
                    ? activeAlbum.count + activeAlbum.videos === total
                      ? "（" +
                        activeAlbum.count.toLocaleString() +
                        " 張照片、" +
                        activeAlbum.videos.toLocaleString() +
                        " 部影片）"
                      : "（相簿總數不一致，請重新整理）"
                    : "含影片"}
                  　·　{loaded} / {pages || 1} 頁
                </span>
                {grouped && (
                  <button
                    disabled={!!busy}
                    title="重新讀取相簿中所有頁的中繼資料"
                    onClick={() => load(src, 1, true)}
                  >
                    重建索引
                  </button>
                )}
                {incomplete && (
                  <div className="buttons">
                    <button
                      disabled={!!busy}
                      onClick={() => load(src, loaded + 1)}
                    >
                      下一批
                    </button>
                    <button
                      disabled={!!busy}
                      onClick={() => load(src, loaded + 1, true)}
                    >
                      全部載入 · 約 {pages - loaded} 次
                    </button>
                  </div>
                )}
              </div>
            )
          )
        }
        right={
          <>
            <details className="fold" open>
              <summary>相簿管理</summary>
              <div className="inside">
                <p>
                  {canWrite
                    ? "選取後可批次改變相簿歸屬。"
                    : session
                      ? "切換至管理模式後即可編輯相簿。"
                      : "管理模式可批次調整相簿歸屬，保留原始相片。"}
                </p>
                {special && (
                  <p>
                    這是虛擬相簿。加入「自動上傳」以外的相簿後，照片會從這裡移出。
                  </p>
                )}
                <div className="albumactions">
                  {Object.entries(actions).map(([m, t]) => (
                    <button
                      key={m}
                      disabled={
                        !canWrite ||
                        !selected.size ||
                        !!busy ||
                        (special && m !== "add" && m !== "create")
                      }
                      style={
                        m === "create"
                          ? { gridColumn: "1/-1", color: "var(--accent)" }
                          : undefined
                      }
                      onClick={() => begin(m)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            </details>
            <details className="fold" open>
              <summary>Flickr API 用量</summary>
              <div className="inside quota">
                <b>
                  {used.toLocaleString()} <span>/ 3,000 次</span>
                </b>
                <progress max={3000} value={used} />
                <p>
                  本程式最近一小時的請求。每把金鑰合計建議低於 3,600 次。申請需
                  Pro，超量或特定商用未來可能收費。
                </p>
              </div>
            </details>
          </>
        }
        openDetails={link}
        details={(it) => (
          <button className="openlink" onClick={() => link(it)}>
            <ExternalLink size={13} />在 Flickr 開啟相片
          </button>
        )}
        footer={
          <>
            <span>REST　{used.toLocaleString()} / 3,000 次</span>
            <small>
              This product uses the Flickr API but is not endorsed or certified
              by SmugMug, Inc.
            </small>
          </>
        }
      />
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
                <button onClick={() => askForget(false)}>返回</button>
                <button className="danger" onClick={clearKeys}>
                  確認移除
                </button>
              </div>
            </>
          ) : (
            <div className="buttons" style={{ marginTop: 18 }}>
              {saved !== false && (
                <button className="danger" onClick={() => askForget(true)}>
                  移除金鑰
                </button>
              )}
              <button onClick={() => keysOpen(false)}>關閉</button>
              <button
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
      {session && sync && (
        <SyncDialog
          initial={
            notice?.retry?.remaining[0] ??
            (selected.size === 1 ? [...selected][0] : lastId.current)
          }
          photos={photos}
          albums={albums}
          close={(checked) => {
            showSync(false);
            const plan = notice?.retry;
            const id = checked?.info?.id;
            if (id && plan?.remaining.includes(id)) {
              const remaining = [
                id,
                ...plan.remaining.filter((key) => key !== id),
              ];
              void refresh(undefined, { ...plan, remaining }, checked);
            }
          }}
        />
      )}
      {editor && session && (
        <PhotoEditor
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
      {mode && (
        <Modal
          title={actions[mode] + " · " + selected.size + " 張"}
          close={() => action("")}
        >
          {step ? (
            <>
              <p>
                {creating && (
                  <>
                    新相簿　<strong>{albumTitle.trim()}</strong>
                    <br />
                    封面　{mainPhoto?.title || "未命名"}（{primary}）<br />
                    說明　{description || "未填寫"}
                    <br />
                  </>
                )}
                {from && (
                  <>
                    來源　{label(from)}
                    <br />
                  </>
                )}
                {to && (
                  <>
                    目標　{label(to)}
                    <br />
                  </>
                )}
                只改變相簿歸屬，保留照片原檔。
                {mode === "move" ? "讀回核實全數加入目標後，才解除來源。" : ""}
              </p>
              <p>
                預計 {calls} 次寫入，另需至少 {minReads}{" "}
                次讀回核對，實際依相簿頁數而定。本程式近一小時尚餘{" "}
                {Math.max(0, 3000 - used)} 次
                {from && from !== src ? "，另需分頁檢查來源相簿" : ""}
                。完成後會同步清單並重新載入相關拍攝日，另計讀取用量。批次中斷可能已有部分生效，請先核對。
                {calls + minReads + used > 3000 && (
                  <strong>目前額度不足，請減少張數或稍後再試。</strong>
                )}
              </p>
              <div className="buttons">
                <button onClick={() => confirm(false)}>返回</button>
                <button
                  className="cta"
                  disabled={calls + minReads + used > 3000}
                  onClick={apply}
                >
                  確認變更
                </button>
              </div>
            </>
          ) : (
            <>
              {creating && (
                <>
                  <label>
                    相簿名稱
                    <input
                      value={albumTitle}
                      maxLength={255}
                      onChange={(e) => nameAlbum(e.target.value)}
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
                          {p.title || "未命名"} · {p.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {mainPhoto?.thumb && (
                    <img
                      style={{ maxHeight: 100, maxWidth: "100%" }}
                      src={mainPhoto.thumb}
                      alt="封面預覽"
                    />
                  )}
                  <p>
                    將加入全部 {selected.size} 張已選照片，保留原有相簿歸屬。
                  </p>
                  {albums.some((a) => a.title === albumTitle.trim()) && (
                    <p className="risk">已有同名相簿，會另外建立一本。</p>
                  )}
                </>
              )}
              {!creating && mode !== "add" && (
                <label>
                  來源相簿
                  <select
                    disabled={!!src}
                    value={from}
                    onChange={(e) => origin(e.target.value)}
                  >
                    <option value="">請選擇</option>
                    {albums.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} · {a.count}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!creating && mode !== "remove" && (
                <>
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
                  <label>
                    目標相簿
                    <select value={to} onChange={(e) => target(e.target.value)}>
                      <option value="">請選擇</option>
                      {albums
                        .filter(
                          (a) =>
                            a.id !== (from || src) &&
                            a.title.toLowerCase().includes(find.toLowerCase()),
                        )
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.title} · {a.count}
                          </option>
                        ))}
                    </select>
                  </label>
                </>
              )}
              {selected.size > 2900 && (
                <p>單批最多 2,900 張，請縮小選取範圍。</p>
              )}
              <button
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
createRoot(document.getElementById("root")!).render(<Library />);
