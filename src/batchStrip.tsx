import { CachedImage } from "./cachedImage";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Images, X } from "lucide-react";
import { Modal } from "./shared";
import { stripRange, type Basket } from "./basket";
import type { PhotoAction } from "./photoActions";
import "./batchStrip.css";
import type { Photo } from "./reload";
type Props = {
  photoCount: number;
  play: (item: Photo) => void;
  basket: Basket;
  label: (key: string) => string;
  busy: boolean;
  drop: (ids: Set<string>) => void;
  restore?: (range?: ReadonlySet<string>) => void;
  run: (op: PhotoAction, range?: ReadonlySet<string>) => void;
};
export function BatchStrip({
  basket,
  label,
  busy,
  drop,
  run,
  play,
  restore,
  photoCount,
}: Props) {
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
      onKeyDown={(e) => {
        if (
          !marked.size &&
          (e.key === "Delete" || (e.metaKey && e.key === "Backspace"))
        )
          return;
        if (e.key !== "?" && e.key !== "F1") e.stopPropagation();
      }}
      className="batch-strip"
      aria-label="膠片批次作業區"
    >
      <div className="batch-count">
        <strong>膠片批次作業區</strong>
        <span aria-live="polite">
          {rows.length.toLocaleString()} {photoLocked ? "筆" : "張"}
        </span>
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
              : "點選照片或影片加入，可跨相簿累積。再次點選即可移出。"}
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
      {marked.size ? (
        <div className="batch-ops range-ops">
          <button
            title="只取消這段選片，不會刪除原檔或解除相簿"
            disabled={busy}
            onClick={() => remove(marked)}
          >
            移出 {marked.size} 筆
          </button>
          <button
            className="danger"
            title="只核對連選範圍內的照片與影片，範圍外的選片會保留"
            disabled={busy}
            onClick={() => run("delete", marked)}
          >
            {restore ? "永久刪除選取項目…" : "刪除選取項目…"}
          </button>
          {restore ? (
            <button
              title="復原連選範圍並補回原相簿"
              disabled={busy}
              onClick={() => restore(marked)}
            >
              復原
            </button>
          ) : (
            <button
              title="取消範圍，保留作業區全部選片（Esc）"
              onClick={() => mark(null)}
            >
              取消連選
            </button>
          )}
        </div>
      ) : (
        <div className="batch-ops">
          {restore ? (
            <button
              style={{ gridColumn: "1/-1" }}
              title="補回原相簿並解除待刪除標記"
              disabled={!rows.length || busy}
              onClick={() => restore()}
            >
              復原
            </button>
          ) : (
            <>
              <button
                title={
                  photoLocked
                    ? "請先移出作業區內的影片"
                    : "修改作業區照片的 Flickr 標題（F2）"
                }
                disabled={!rows.length || busy || photoLocked}
                onClick={() => run("rename")}
              >
                更名
              </button>
              <button
                title={
                  photoLocked
                    ? "請先移出作業區內的影片"
                    : "逐張編輯原檔的 EXIF，可只保留本機副本"
                }
                disabled={!rows.length || busy || photoLocked}
                onClick={() => run("exif")}
              >
                EXIF
              </button>
            </>
          )}
          <button
            title={
              restore
                ? "從 Flickr 永久刪除作業區的選片"
                : "選擇移入待刪除相簿或直接永久刪除"
            }
            className="danger"
            disabled={!rows.length || busy}
            onClick={() => run("delete")}
          >
            {restore
              ? "永久刪除"
              : photoLocked
                ? photoCount
                  ? "刪除媒體"
                  : "刪除影片"
                : "刪除照片"}
          </button>
          <button
            title="清空作業區，不刪除原檔"
            disabled={!rows.length || busy}
            onClick={() => remove(new Set(basket.keys()))}
          >
            {restore ? "取消選片" : "清空"}
          </button>
        </div>
      )}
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
