import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Presentation,
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  X,
  Film,
  ImageOff,
} from "lucide-react";
import { Modal } from "./shared";
import { CachedImage } from "./cachedImage";
import { setPlayerAccount } from "./localCache";
import type { Photo } from "./reload";
import {
  ratios,
  resize,
  orient,
  milliseconds,
  maxRounds,
  parseRounds,
  preload,
  shortcuts,
  step,
  type Settings,
  type Show,
  type Cursor,
  type Action,
} from "./slides";
import "./slideshow.css";

export function SlideButton({
  count,
  busy,
  open,
}: {
  count: number;
  busy: boolean;
  open: () => void;
}) {
  return (
    <button
      className="tool"
      title={
        count < 2
          ? "請先在膠片批次作業區選取至少 2 筆"
          : "依膠片順序展示照片與影片封面"
      }
      aria-label="幻燈片模式"
      disabled={count < 2 || busy}
      onClick={open}
    >
      <Presentation size={16} />
      <span>幻燈片模式</span>
    </button>
  );
}

export function SlideSettings({
  items,
  remaining,
  settings: s,
  change,
  close,
}: {
  items: Photo[];
  remaining?: number;
  settings: Settings;
  change: (s: Settings) => void;
  close: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [error, fail] = useState("");
  const opening = useRef(false);
  const width = Number(s.width),
    height = Number(s.height),
    interval = milliseconds(s.seconds),
    rounds = parseRounds(s.rounds);
  const valid =
    s.fullscreen ||
    [width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 32768);
  const photos = items.filter((p) => !p.video).length;
  const videos = items.length - photos;
  const ratio =
    valid && !s.fullscreen ? width / height : screen.width / screen.height;
  const set = (patch: Partial<Settings>) => change({ ...s, ...patch });
  async function start() {
    if (
      opening.current ||
      !valid ||
      !interval ||
      rounds === undefined ||
      items.length < 2
    )
      return;
    opening.current = true;
    fail("");
    setPlaying(true);
    const show: Show = {
      items: items.map(({ id, title, thumb, video }) => ({
        id,
        title: title || "",
        thumb: thumb || "",
        video: !!video,
      })),
      width: s.fullscreen ? 0 : width,
      height: s.fullscreen ? 0 : height,
      interval,
      original: s.original,
      fullscreen: s.fullscreen,
      fit: s.fit,
      rounds,
    };
    try {
      await invoke("open_slideshow", { show });
      close();
    } catch (e) {
      fail(String(e));
      setPlaying(false);
    } finally {
      opening.current = false;
    }
  }
  function cancel() {
    if (playing) void invoke("close_slideshow").catch((e) => fail(String(e)));
    else close();
  }
  return (
    <Modal title="幻燈片模式" close={cancel}>
      {playing ? (
        <div className="show-active">
          <Presentation size={36} />
          <h3>正在獨立視窗展示 {items.length} 筆</h3>
          <p>請在播放視窗操作。按 Esc 結束展示並返回膠片區。</p>
          <button onClick={cancel} title="結束幻燈片並保留選片">
            結束展示
          </button>
        </div>
      ) : (
        <form
          className="show-setup"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div className="show-intro">
            <div className="show-sample">
              <div
                style={{
                  width: Math.min(112, 68 * ratio),
                  height: Math.min(68, 112 / ratio),
                }}
              >
                {items[0]?.thumb ? (
                  <CachedImage src={items[0].thumb} alt="第一張預覽" />
                ) : (
                  <Presentation size={20} />
                )}
              </div>
            </div>
            <div>
              <strong>
                {photos} 張照片　{videos} 部影片
              </strong>
              <small>依膠片順序從第 0 張開始</small>
              <small>
                {s.fullscreen
                  ? "全螢幕"
                  : valid
                    ? width + " × " + height + " px"
                    : "自訂視窗"}
                　·　{s.fit ? "符合視窗" : "原始尺寸"}
              </small>
            </div>
          </div>
          <div className="show-fields">
            <label>
              切換秒數
              <input
                type="number"
                min="0.1"
                max="2147483"
                required
                step="0.1"
                value={s.seconds}
                onChange={(e) => set({ seconds: e.target.value })}
              />
            </label>
            <label>
              循環播放次數
              <input
                type="number"
                inputMode="numeric"
                min="0"
                max={maxRounds}
                step="1"
                required
                value={s.rounds}
                aria-describedby="slide-rounds-help"
                aria-invalid={rounds === undefined}
                onChange={(e) => set({ rounds: e.target.value })}
              />
            </label>
            <label>
              照片縮放
              <select
                value={s.fit ? "fit" : "actual"}
                onChange={(e) => set({ fit: e.target.value === "fit" })}
              >
                <option value="fit">符合視窗</option>
                <option value="actual">原始尺寸</option>
              </select>
            </label>
            <label>
              展示來源
              <select
                value={s.original ? "original" : "thumb"}
                onChange={(e) =>
                  set({ original: e.target.value === "original" })
                }
              >
                <option value="thumb">縮圖</option>
                <option value="original">下載原檔</option>
              </select>
            </label>
          </div>
          <div className="show-checks">
            <label>
              <input
                type="checkbox"
                checked={s.fullscreen}
                onChange={(e) => set({ fullscreen: e.target.checked })}
              />
              全螢幕
            </label>
            <label>
              <input
                type="checkbox"
                disabled={s.fullscreen}
                checked={s.locked}
                onChange={(e) =>
                  change(
                    resize(
                      { ...s, locked: e.target.checked },
                      "width",
                      s.width,
                    ),
                  )
                }
              />
              固定比例
            </label>
            <small id="slide-rounds-help">0 無限循環，1 播放一輪</small>
          </div>
          <fieldset className="show-fields sizes" disabled={s.fullscreen}>
            {(["width", "height"] as const).map((k) => (
              <label key={k}>
                {k === "width" ? "寬度" : "高度"}（px）
                <input
                  type="number"
                  min="1"
                  max="32768"
                  required
                  step="1"
                  value={s[k]}
                  onChange={(e) => change(resize(s, k, e.target.value))}
                />
              </label>
            ))}
            <label>
              比例
              <select
                value={s.ratio}
                onChange={(e) =>
                  change(
                    resize(
                      {
                        ...s,
                        locked: true,
                        ratio: e.target.value as Settings["ratio"],
                      },
                      "width",
                      s.width,
                    ),
                  )
                }
              >
                {ratios.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              方向
              <select
                value={s.portrait ? "v" : "h"}
                onChange={(e) => change(orient(s, e.target.value === "v"))}
              >
                <option value="h">橫式</option>
                <option value="v">直式</option>
              </select>
            </label>
          </fieldset>
          {rounds === undefined && (
            <small role="alert">
              循環播放次數請輸入 0 到 4,294,967,295 之間的整數。
            </small>
          )}
          {(!interval || !valid) && (
            <small role="alert">
              請使用 0.1 秒的倍數，寬高請填入 1 到 32,768 之間的整數。
            </small>
          )}
          {s.original && !!photos && (
            <p className="show-warn">
              開始時將在背景下載 {photos} 張照片中尚未快取的原檔。每張通常需 1
              次 Flickr API 查詢，會使用網路流量與磁碟空間。原檔快取有效期 90
              天，無法取得時改用縮圖。
              {remaining !== undefined && photos > remaining && (
                <strong>
                  {" "}
                  本小時約剩 {remaining} 次查詢，可能無法下載全部原檔。
                </strong>
              )}
            </p>
          )}
          {videos > 0 && (
            <small>
              影片先顯示封面。5 秒內可選擇在 Flickr 播放，未回應會自動略過。
            </small>
          )}
          <small className="show-hint">
            ← → 或 PgUp / PgDn 切換　空白鍵暫停或繼續
            <br />
            Home / End 首張或末張　Esc 結束展示
          </small>
          <div className="buttons">
            <button type="button" title="保留選片並返回圖庫" onClick={cancel}>
              取消
            </button>
            <button
              type="submit"
              className="cta"
              disabled={
                items.length < 2 || !interval || !valid || rounds === undefined
              }
              title="從第 0 張開始展示"
            >
              <Play size={14} />
              開始展示
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
    </Modal>
  );
}

type Queue = ReturnType<typeof preload>;
const loadOriginal = (id: string, read: boolean) =>
  invoke<ArrayBuffer>("slide_original", { id, read });

export function PlayerWindow() {
  const [show, ready] = useState<Show>();
  const [progress, setProgress] = useState("");
  const [error, fail] = useState("");
  const jobs = useRef<Queue | null>(null);
  function exit() {
    void invoke("close_slideshow").catch((e) => fail(String(e)));
  }
  useEffect(() => {
    let alive = true;
    const quit = (event: KeyboardEvent) => {
      if (event.key === "Escape") exit();
    };
    window.addEventListener("keydown", quit);
    void invoke<[Show, string]>("slideshow_data")
      .then(([data, account]) => {
        if (!alive) return;
        setPlayerAccount(account);
        let done = 0;
        const total = data.items.reduce(
          (count, row) => count + Number(!row.video),
          0,
        );
        if (data.original)
          jobs.current = preload(data.items, async (id) => {
            try {
              await loadOriginal(id, false);
            } finally {
              if (alive) setProgress("已處理 " + ++done + " / " + total);
            }
          });
        window.removeEventListener("keydown", quit);
        ready(data);
      })
      .catch((e) => fail(String(e)));
    return () => {
      alive = false;
      jobs.current?.stop();
      window.removeEventListener("keydown", quit);
    };
  }, []);
  if (!show || error)
    return (
      <main className="show-player">
        <p>{error || "正在準備展示…"}</p>
        <button onClick={exit}>結束展示</button>
      </main>
    );
  return (
    <Player progress={progress} show={show} queue={jobs.current} exit={exit} />
  );
}

function Player({
  show,
  progress,
  queue,
  exit,
}: {
  show: Show;
  progress: string;
  queue: Queue | null;
  exit: () => void;
}) {
  const [cursor, move] = useState<Cursor>({
    index: 0,
    paused: false,
    round: 1,
  });
  const [controls, visible] = useState(true);
  const [videoOpened, opened] = useState(false);
  const [error, fail] = useState("");
  const [ready, loaded] = useState(false);
  const item = show.items[cursor.index];
  const duration = item.video ? 5000 : show.interval;
  const remaining = useRef(duration);
  const hide = useRef<number | undefined>(undefined);
  const { paused, index } = cursor;
  function act(action: Action) {
    const resume = videoOpened && action === "pause";
    if (resume) action = "next";
    const next = step(
      resume ? { ...cursor, paused: false } : cursor,
      action,
      show.items.length,
      show.rounds,
    );
    if (!next) {
      exit();
      return;
    }
    if (next.index !== index) {
      loaded(false);
      opened(false);
      fail("");
      remaining.current = show.items[next.index].video ? 5000 : show.interval;
    }
    move(next);
  }
  function reveal() {
    visible(true);
    clearTimeout(hide.current);
    hide.current = window.setTimeout(() => visible(false), 1800);
  }
  useEffect(() => {
    reveal();
    return () => clearTimeout(hide.current);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      const action = shortcuts(e.key);
      if (!action) return;
      e.preventDefault();
      if (e.repeat && (action === "pause" || action === "close")) return;
      act(action);
      reveal();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  // Pause preserves the unused time. A pending download never consumes the
  // slide's viewing interval. A video has its own five-second decision time.
  useEffect(() => {
    if (paused || (!ready && !item.video)) return;
    const started = performance.now();
    const timer = setTimeout(() => act("next"), remaining.current);
    return () => {
      clearTimeout(timer);
      if (cursorRef.current === index)
        remaining.current = Math.max(
          0,
          remaining.current - (performance.now() - started),
        );
    };
  }, [index, paused, ready]);
  const cursorRef = useRef(index);
  cursorRef.current = index;
  async function playVideo() {
    move({ ...cursor, paused: true });
    opened(true);
    try {
      await invoke("view_photo", { id: item.id });
    } catch (e) {
      if (cursorRef.current === index) {
        opened(false);
        fail("無法開啟影片。" + String(e));
      }
    }
  }
  const ui = controls || paused || !!item.video;
  return (
    <main
      className={"show-player" + (ui ? "" : " quiet")}
      onPointerMove={reveal}
    >
      <SlideFrame
        key={item.id}
        item={item}
        fit={show.fit}
        queue={queue}
        ready={loaded}
      />
      {item.video && (
        <section className="show-video" role="group" aria-label="影片播放">
          <Film size={20} />
          <strong>
            {videoOpened ? "已在 Flickr 開啟影片" : "要在 Flickr 播放影片嗎？"}
          </strong>
          <small>
            {error ||
              (videoOpened
                ? "回到此處後按「繼續展示」或空白鍵"
                : paused
                  ? "已暫停，自動略過計時也會暫停"
                  : "5 秒未回應將自動略過")}
          </small>
          <div>
            {!videoOpened && (
              <button
                className="cta"
                title="暫停展示，在瀏覽器開啟這部影片"
                onClick={() => void playVideo()}
              >
                在 Flickr 播放影片
              </button>
            )}
            <button
              title="略過影片封面"
              onClick={() => act(videoOpened ? "pause" : "next")}
            >
              {videoOpened ? "繼續展示" : "略過"}
            </button>
          </div>
        </section>
      )}
      <div className="show-controls">
        <div
          className="show-title"
          title={show.fullscreen ? undefined : "拖曳移動播放視窗"}
          onMouseDown={(event) => {
            if (!show.fullscreen && event.button === 0)
              void invoke("move_slideshow").catch(() => {});
          }}
        >
          <strong>第 {index} 張</strong>
          {show.rounds !== 1 && (
            <span className="show-round">
              第 {cursor.round} / {show.rounds || "∞"} 輪　
            </span>
          )}
          <span>{item.title || "未命名"}</span>
        </div>
        {progress && <small>{progress}</small>}
        <button title="上一張（← 或 PgUp）" onClick={() => act("prev")}>
          <ChevronLeft size={18} />
        </button>
        <button
          title={paused ? "繼續展示（空白鍵）" : "暫停（空白鍵）"}
          onClick={() => act("pause")}
        >
          {paused ? <Play size={16} /> : <Pause size={16} />}
        </button>
        <button title="下一張（→ 或 PgDn）" onClick={() => act("next")}>
          <ChevronRight size={18} />
        </button>
        <button title="結束展示（Esc）" onClick={exit}>
          <X size={17} />
        </button>
        <div
          className="show-line"
          style={{ width: ((index + 1) / show.items.length) * 100 + "%" }}
        />
      </div>
    </main>
  );
}

function SlideFrame({
  item,
  fit,
  queue,
  ready,
}: {
  item: Show["items"][number];
  fit: boolean;
  queue: Queue | null;
  ready: (ok: boolean) => void;
}) {
  const original = !!queue && !item.video;
  const [source, setSource] = useState<string>();
  const [failed, fallback] = useState(false);
  const [broken, missing] = useState(false);
  const waiting = original && !failed && !source;
  const url = source || item.thumb;
  useEffect(() => {
    if (!original) return;
    let active = true,
      blob = "";
    void queue
      .load(item.id)
      .then(async (ok) => {
        if (!active) return;
        if (!ok) throw Error("original");
        const data = await loadOriginal(item.id, true);
        if (!active) return;
        blob = URL.createObjectURL(new Blob([data]));
        setSource(blob);
      })
      .catch(() => {
        if (active) fallback(true);
      });
    return () => {
      active = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [item.id, queue, original]);
  const timer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (waiting || item.video) return;
    if (!url || broken) {
      ready(true);
      return;
    }
    timer.current = window.setTimeout(() => {
      missing(true);
      ready(true);
    }, 15000);
    return () => clearTimeout(timer.current);
  }, [waiting, url, broken, item.video, ready]);
  return (
    <>
      {url && !broken ? (
        <CachedImage
          key={url + (waiting ? "-preview" : "")}
          src={url}
          className={fit ? "show-fit" : "show-actual"}
          alt={item.title || "未命名"}
          draggable={false}
          onLoad={(e) => {
            if (!fit) {
              const el = e.currentTarget;
              el.style.width = el.naturalWidth / devicePixelRatio + "px";
              el.style.height = el.naturalHeight / devicePixelRatio + "px";
            }
            if (!waiting) {
              clearTimeout(timer.current);
              ready(true);
            }
          }}
          onUnavailable={() => {
            if (!waiting) missing(true);
          }}
          onError={() => {
            if (source) {
              fallback(true);
              setSource(undefined);
            } else if (!waiting) missing(true);
          }}
        />
      ) : (
        <div className="show-unavailable">
          <ImageOff size={24} />
          {waiting ? "載入中…" : "無法顯示預覽"}
        </div>
      )}
      {(waiting || failed) && (
        <small role="status" className="show-status">
          {waiting ? "正在載入原檔…" : "原檔無法顯示，改用縮圖"}
        </small>
      )}
    </>
  );
}
