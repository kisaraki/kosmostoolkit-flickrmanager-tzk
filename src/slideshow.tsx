import { ui } from "./i18n";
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
          ? ui.pleaseSelectAtLeast2Items
          : ui.displayPhotosAndVideoCoversIn
      }
      aria-label={ui.slideshow}
      disabled={count < 2 || busy}
      onClick={open}
    >
      <Presentation size={16} />
      <span>{ui.slideshow}</span>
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
    <Modal title={ui.slideshow} close={cancel}>
      {playing ? (
        <div className="show-active">
          <Presentation size={36} />
          <h3>
            {ui.playingInASeparateWindow} {items.length} {ui.items3}
          </h3>
          <p>{ui.pleaseOperateInThePlaybackWindow}</p>
          <button onClick={cancel} title={ui.endDisplayAndKeepSelected}>
            {ui.endSlideshow}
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
                  <CachedImage src={items[0].thumb} alt={ui.firstPreview} />
                ) : (
                  <Presentation size={20} />
                )}
              </div>
            </div>
            <div>
              <strong>
                {photos} {ui.photos2}　{videos} {ui.videos}
              </strong>
              <small>{ui.startFromThe0thFilmstrip}</small>
              <small>
                {s.fullscreen
                  ? ui.fullScreen
                  : valid
                    ? width + " × " + height + " px"
                    : ui.customWindow}
                　·　{s.fit ? ui.fitWindow : ui.originalSize}
              </small>
            </div>
          </div>
          <div className="show-fields">
            <label>
              {ui.secondsPerSlide}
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
              {ui.loopCount0Unlimited}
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
              {ui.photoScaling}
              <select
                value={s.fit ? "fit" : "actual"}
                onChange={(e) => set({ fit: e.target.value === "fit" })}
              >
                <option value="fit">{ui.fitWindow}</option>
                <option value="actual">{ui.originalSize}</option>
              </select>
            </label>
            <label>
              {ui.imageSource}
              <select
                value={s.original ? "original" : "thumb"}
                onChange={(e) =>
                  set({ original: e.target.value === "original" })
                }
              >
                <option value="thumb">{ui.thumbnails}</option>
                <option value="original">{ui.downloadOriginals}</option>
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
              {ui.fullScreen}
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
              {ui.lockRatio}
            </label>
            <small id="slide-rounds-help">
              {ui.label0InfiniteLoop1PlayOne}
            </small>
          </div>
          <fieldset className="show-fields sizes" disabled={s.fullscreen}>
            {(["width", "height"] as const).map((k) => (
              <label key={k}>
                {k === "width" ? ui.width : ui.height}（px）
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
              {ui.ratio}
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
              {ui.direction}
              <select
                value={s.portrait ? "v" : "h"}
                onChange={(e) => change(orient(s, e.target.value === "v"))}
              >
                <option value="h">{ui.landscape}</option>
                <option value="v">{ui.portrait}</option>
              </select>
            </label>
          </fieldset>
          {rounds === undefined && (
            <small role="alert">{ui.loopPlaybackCountInput0To}</small>
          )}
          {(!interval || !valid) && (
            <small role="alert">{ui.use01SecondsMultiplesWidth}</small>
          )}
          {s.original && !!photos && (
            <p className="show-warn">
              {ui.atStartupTheAppWillDownload} {photos}{" "}
              {ui.photosInTheBackgroundAllowAbout}
              {remaining !== undefined && photos > remaining && (
                <strong>
                  {" "}
                  {ui.approximatelyRemaining} {remaining}{" "}
                  {ui.requestsSomeOriginalsMayBeUnavailable}
                </strong>
              )}
            </p>
          )}
          {videos > 0 && <small>{ui.videosShowACoverChoosePlayback}</small>}
          <small className="show-hint">
            {ui.orPgUpPgDnToNavigateSpace}
            <br />
            {ui.homeEndForFirstOrLast}
          </small>
          <div className="buttons">
            <button
              type="button"
              title={ui.keepSelectedImagesAndReturnTo}
              onClick={cancel}
            >
              {ui.cancel}
            </button>
            <button
              type="submit"
              className="cta"
              disabled={
                items.length < 2 || !interval || !valid || rounds === undefined
              }
              title={ui.startFromThe0thImage}
            >
              <Play size={14} />
              {ui.startSlideshow}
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
              if (alive)
                setProgress(ui.processed2 + " " + ++done + " / " + total);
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
        <p>{error || ui.preparingToDisplay}</p>
        <button onClick={exit}>{ui.endSlideshow}</button>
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
        fail(ui.unableToOpenTheVideo + String(e));
      }
    }
  }
  const showControls = controls || paused || !!item.video;
  return (
    <main
      className={"show-player" + (showControls ? "" : " quiet")}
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
        <section
          className="show-video"
          role="group"
          aria-label={ui.videoIsPlaying}
        >
          <Film size={20} />
          <strong>
            {videoOpened
              ? ui.aVideoHasAlreadyBeenOpened
              : ui.doYouWantToPlayThe}
          </strong>
          <small>
            {error ||
              (videoOpened
                ? ui.returnHereAndClickResumeOr
                : paused
                  ? ui.pausedTheTimerWillAlsoBe
                  : ui.willBeSkippedAfter5Seconds)}
          </small>
          <div>
            {!videoOpened && (
              <button
                className="cta"
                title={ui.pausedDisplayOpenTheVideoIn}
                onClick={() => void playVideo()}
              >
                {ui.playOnFlickr}
              </button>
            )}
            <button
              title={ui.skipVideoCover}
              onClick={() => act(videoOpened ? "pause" : "next")}
            >
              {videoOpened ? ui.resume : ui.skip}
            </button>
          </div>
        </section>
      )}
      <div className="show-controls">
        <div
          className="show-title"
          title={show.fullscreen ? undefined : ui.dragAndDropToMovePlayback}
          onMouseDown={(event) => {
            if (!show.fullscreen && event.button === 0)
              void invoke("move_slideshow").catch(() => {});
          }}
        >
          <strong>
            {ui.round} {index} {ui.photos3}
          </strong>
          {show.rounds !== 1 && (
            <span className="show-round">
              {ui.round} {cursor.round} / {show.rounds || "∞"} {ui.cycle}　
            </span>
          )}
          <span>{item.title || ui.untitled}</span>
        </div>
        {progress && <small>{progress}</small>}
        <button title={ui.previousOrPgUp} onClick={() => act("prev")}>
          <ChevronLeft size={18} />
        </button>
        <button
          title={paused ? ui.resumeWithSpace : ui.pauseWithSpace}
          onClick={() => act("pause")}
        >
          {paused ? <Play size={16} /> : <Pause size={16} />}
        </button>
        <button title={ui.nextOrPgDn} onClick={() => act("next")}>
          <ChevronRight size={18} />
        </button>
        <button title={ui.endDisplayEsc} onClick={exit}>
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
          alt={item.title || ui.untitled}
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
          {waiting ? ui.loading2 : ui.previewNotAvailable}
        </div>
      )}
      {(waiting || failed) && (
        <small role="status" className="show-status">
          {waiting
            ? ui.loadingOriginalFile
            : ui.originalFileNotDisplayableUsingThumbnail}
        </small>
      )}
    </>
  );
}
