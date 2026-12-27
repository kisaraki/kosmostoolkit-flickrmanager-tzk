import { CachedImage } from "./cachedImage";
import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronLeft, ChevronRight, Images, X } from "lucide-react";
import { Modal } from "./shared";
import { stripRange } from "./basket";
import { BatchActions, type BatchCommands } from "./batchActions";
import "./batchStrip.css";
import type { Photo } from "./reload";
type Props = BatchCommands & {
  marks: ReactNode;
  play: (item: Photo) => void;
  label: (key: string) => string;
  drop: (ids: Set<string>) => void;
};
export function BatchStrip({ label, drop, play, marks, ...commands }: Props) {
  const { basket, busy, restore, photoCount } = commands;
  const [preview, view] = useState("");
  const photoLocked = photoCount < basket.size;
  const picked = basket.get(preview);
  const rows = useMemo(() => [...basket.values()], [basket]);
  const rail = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLElement>(null);
  const [range, mark] = useState<{ anchor: string; end: string } | null>(null);
  const marked = useMemo(
    () =>
      range ? stripRange(basket, range.anchor, range.end) : new Set<string>(),
    [range, basket],
  );
  const select = (id: string, extend: boolean) => {
    mark({
      anchor: extend && range && marked.size ? range.anchor : id,
      end: id,
    });
  };
  function remove(ids: Set<string>) {
    if (busy || !ids.size) return;
    drop(ids);
    view("");
    mark(null);
  }
  useLayoutEffect(() => {
    if (!range) return;
    if (!marked.size) {
      mark(null);
      return;
    }
    // Leave range mode when returning to the library, but not when scrolling
    // unmounts the focused thumbnail in the virtual strip.
    const outside = (e: Event) => {
      if (e.target instanceof Element && e.target.closest("dialog")) return;
      if (e.target instanceof Node && !strip.current?.contains(e.target))
        mark(null);
    };
    const handleRange = (e: KeyboardEvent) => {
      if (
        document.querySelector("dialog[open]") ||
        !["Escape", "Delete", "Backspace", "ArrowLeft", "ArrowRight"].includes(
          e.key,
        )
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        mark(null);
        return;
      }
      if (busy || !marked.size || !range) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (!e.repeat) remove(marked);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const pos =
          rows.findIndex((r) => r.photo.id === range.end) +
          (e.key === "ArrowLeft" ? -1 : 1);
        if (!rows[pos]) return;
        select(rows[pos].photo.id, e.shiftKey);
        const el = rail.current;
        if (el)
          el.scrollLeft = Math.max(
            (pos + 1) * stride - el.clientWidth,
            Math.min(pos * stride, el.scrollLeft),
          );
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", handleRange, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", handleRange, true);
    };
  }, [range, marked, busy, rows, drop]);
  const previous = useRef(0);
  const [windowRange, show] = useState({ start: 0, end: 32 });
  const stride = 100;
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const measure = () => {
      const start = Math.max(0, Math.floor(el.scrollLeft / stride) - 4);
      const end = Math.min(
        basket.size,
        Math.ceil((el.scrollLeft + el.clientWidth) / stride) + 4,
      );
      show((old) =>
        old.start === start && old.end === end ? old : { start, end },
      );
    };
    if (basket.size > previous.current) el.scrollLeft = el.scrollWidth;
    previous.current = basket.size;
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [basket.size]);
  const { start, end } = windowRange;
  const scroll = (direction: number) =>
    rail.current?.scrollBy({
      left: direction * rail.current.clientWidth * 0.8,
      behavior: "smooth",
    });
  return (
    <section
      ref={strip}
      tabIndex={-1}
      id="batch-strip"
      onKeyDown={(e) => {
        if (
          !marked.size &&
          (["Delete", "F2", "Escape", "p", "P"].includes(e.key) ||
            /^[0-5]$/.test(e.key) ||
            (e.metaKey && e.key === "Backspace"))
        )
          return;
        if (e.key !== "?" && e.key !== "F1") e.stopPropagation();
      }}
      className="batch-strip"
      aria-label="膠片批次作業區"
    >
      <div className="batch-count">
        <div className="batch-total">
          <strong>膠片批次作業區</strong>
          <span aria-live="polite">
            {rows.length.toLocaleString()} {photoLocked ? "筆" : "張"}
          </span>
        </div>
        {marked.size ? <small>連選 {marked.size} 筆</small> : marks}
      </div>
      <button
        title="向左瀏覽較早加入的項目"
        className="plain"
        aria-label="向左捲動作業區"
        disabled={!rows.length}
        onClick={() => scroll(-1)}
      >
        <ChevronLeft size={16} />
      </button>
      <div ref={rail} className="batch-rail">
        {!rows.length && (
          <small>
            {restore
              ? "選取待刪除項目後，可復原或永久刪除。"
              : "點選照片或影片，可跨相簿累積選片。"}
          </small>
        )}
        {!!rows.length && (
          <div className="batch-track" style={{ width: rows.length * stride }}>
            {rows.slice(start, end).map(({ photo: p, source }, i) => (
              <div
                key={p.id}
                className="batch-frame"
                data-media={p.video ? "video" : "photo"}
                style={{ left: (start + i) * stride, width: stride - 6 }}
              >
                <button
                  className="batch-preview"
                  aria-pressed={marked.has(p.id)}
                  aria-label={"選取作業區項目 " + (p.title || p.id)}
                  title={
                    (p.title || p.id) +
                    " · " +
                    label(source) +
                    " · Shift 連選，雙擊預覽"
                  }
                  disabled={busy}
                  onClick={(e) => select(p.id, e.shiftKey)}
                  onDoubleClick={(e) => {
                    if (!e.shiftKey) view(p.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      view(p.id);
                    }
                  }}
                >
                  {p.thumb ? (
                    <CachedImage alt="" loading="lazy" src={p.thumb} />
                  ) : (
                    <Images size={16} />
                  )}
                  <small>
                    {p.video ? "▶ " : ""}
                    {start + i + 1}
                  </small>
                </button>
                <button
                  className="batch-drop"
                  disabled={busy}
                  title={
                    marked.has(p.id)
                      ? "移出選取的 " + marked.size + " 筆，保留原檔"
                      : "移出這一筆，保留原檔"
                  }
                  aria-label={
                    marked.has(p.id)
                      ? "移出選取的 " + marked.size + " 筆"
                      : "移出作業區 " + (p.title || p.id)
                  }
                  onClick={() =>
                    remove(marked.has(p.id) ? marked : new Set([p.id]))
                  }
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <button
        title="向右瀏覽後加入的項目"
        className="plain"
        aria-label="向右捲動作業區"
        disabled={!rows.length}
        onClick={() => scroll(1)}
      >
        <ChevronRight size={16} />
      </button>
      <BatchActions
        {...commands}
        marked={marked}
        remove={remove}
        cancelRange={() => mark(null)}
      />
      {picked && (
        <Modal title="膠片批次作業區" close={() => view("")}>
          <div className="photo-identity">
            {picked.photo.thumb && (
              <CachedImage alt="" src={picked.photo.thumb} />
            )}
            <div>
              <strong>{picked.photo.title || "未命名"}</strong>
              <small>
                來源　{label(picked.source)}　·　ID {preview}
              </small>
              <small>{picked.photo.date}</small>
            </div>
          </div>
          <div className="buttons">
            {picked.photo.video && (
              <button
                title="在瀏覽器開啟影片"
                onClick={() => play(picked.photo)}
              >
                在 Flickr 播放影片
              </button>
            )}
            <button
              title="只取消這筆選片，保留原檔"
              onClick={() => {
                remove(new Set([preview]));
              }}
            >
              移出作業區
            </button>
            <button title="關閉此視窗" onClick={() => view("")}>
              關閉
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
