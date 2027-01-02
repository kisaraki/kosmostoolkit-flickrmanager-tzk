import { ui } from "./i18n";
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
  move: (id: string, index: number) => void;
  drop: (ids: Set<string>) => void;
};
export function BatchStrip({
  label,
  drop,
  move,
  play,
  marks,
  ...commands
}: Props) {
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
  // Listen on the window because the origin can leave the virtualised rail.
  const [drag, setDrag] = useState<{
    id: string;
    from: number;
    to: number;
    x: number;
    y: number;
  } | null>(null);
  const cancelDrag = useRef<(() => void) | null>(null);
  const suppress = useRef(false);
  useLayoutEffect(() => () => cancelDrag.current?.(), [basket, busy]);
  function beginDrag(
    e: React.PointerEvent<HTMLButtonElement>,
    id: string,
    from: number,
  ) {
    const el = rail.current;
    if (!el || busy || e.button !== 0 || !e.isPrimary || rows.length < 2)
      return;
    cancelDrag.current?.();
    suppress.current = false;
    const pointer = e.pointerId,
      startX = e.clientX,
      startY = e.clientY;
    let x = startX,
      y = startY,
      frame = 0,
      active = false,
      to = from;
    const locate = () => {
      const rect = el.getBoundingClientRect();
      to = Math.max(
        0,
        Math.min(
          rows.length - 1,
          Math.floor((el.scrollLeft + x - rect.left) / stride),
        ),
      );
      setDrag({ id, from, to, x, y });
    };
    function tick() {
      const rect = el!.getBoundingClientRect();
      const delta =
        x < rect.left + 32
          ? x - rect.left - 32
          : x > rect.right - 32
            ? x - rect.right + 32
            : 0;
      if (delta) {
        el!.scrollLeft +=
          Math.sign(delta) * Math.min(18, Math.ceil(Math.abs(delta) / 3));
        locate();
      }
      frame = requestAnimationFrame(tick);
    }
    const motion = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      x = event.clientX;
      y = event.clientY;
      if (!active) {
        if (Math.hypot(x - startX, y - startY) < 5) return;
        active = true;
        suppress.current = true;
        frame = requestAnimationFrame(tick);
      }
      event.preventDefault();
      locate();
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      if (active) {
        x = event.clientX;
        y = event.clientY;
        locate();
      }
      const bounds = el.getBoundingClientRect();
      cancel();
      if (
        active &&
        to !== from &&
        y >= bounds.top - 20 &&
        y <= bounds.bottom + 20
      ) {
        move(id, to);
        mark(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && active) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    function cancel() {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", motion);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      cancelDrag.current = null;
      if (active) {
        setDrag(null);
        setTimeout(() => {
          suppress.current = false;
        }, 0);
      }
    }
    cancelDrag.current = cancel;
    window.addEventListener("pointermove", motion);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
  }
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
      aria-label={ui.filmstrip2}
    >
      <div className="batch-count">
        <div className="batch-total">
          <strong>{ui.filmstrip2}</strong>
          <span aria-live="polite">
            {rows.length.toLocaleString()}{" "}
            {photoLocked ? ui.items3 : ui.photos3}
          </span>
        </div>
        {marked.size ? (
          <small>
            {ui.select} {marked.size} {ui.items3}
          </small>
        ) : (
          marks
        )}
      </div>
      <button
        title={ui.goLeftInFilmstrip2}
        className="plain"
        aria-label={ui.goLeftInFilmstrip}
        disabled={!rows.length}
        onClick={() => scroll(-1)}
      >
        <ChevronLeft size={16} />
      </button>
      <div ref={rail} className="batch-rail">
        {!rows.length && (
          <small>
            {restore
              ? ui.afterSelectingItemsForDeletionYou
              : ui.selectPhotosOrVideosYouCan}
          </small>
        )}
        {!!rows.length && (
          <div className="batch-track" style={{ width: rows.length * stride }}>
            {rows.slice(start, end).map(({ photo: p, source }, i) => (
              <div
                key={p.id}
                className={
                  drag?.id === p.id ? "batch-frame moving" : "batch-frame"
                }
                data-media={p.video ? "video" : "photo"}
                style={{ left: (start + i) * stride, width: stride - 6 }}
              >
                <button
                  className="batch-preview"
                  aria-pressed={marked.has(p.id)}
                  aria-label={ui.selectFilmstripItems + " " + (p.title || p.id)}
                  title={
                    (p.title || p.id) +
                    " · " +
                    label(source) +
                    (" " + ui.dragAndDropToSortShift)
                  }
                  disabled={busy}
                  onDragStart={(e) => e.preventDefault()}
                  onPointerDown={(e) => beginDrag(e, p.id, start + i)}
                  onClick={(e) => {
                    if (!suppress.current) select(p.id, e.shiftKey);
                  }}
                  onDoubleClick={(e) => {
                    if (!e.shiftKey && !suppress.current) view(p.id);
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
                    {start + i}
                  </small>
                </button>
                <button
                  className="batch-drop"
                  disabled={busy}
                  title={
                    marked.has(p.id)
                      ? ui.removeSelected +
                        " " +
                        marked.size +
                        (" " + ui.keepOriginalNote)
                      : ui.removeThisEntryKeepOriginalFile
                  }
                  aria-label={
                    marked.has(p.id)
                      ? ui.removeSelected +
                        " " +
                        marked.size +
                        (" " + ui.items3)
                      : ui.removeFromFilmstrip + " " + (p.title || p.id)
                  }
                  onClick={() =>
                    remove(marked.has(p.id) ? marked : new Set([p.id]))
                  }
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            {drag && (
              <>
                <div
                  className="strip-marker"
                  style={{
                    left: (drag.to + Number(drag.to > drag.from)) * stride - 2,
                  }}
                />
                <div
                  className="strip-ghost"
                  style={{ left: drag.x, top: drag.y }}
                >
                  {rows[drag.from]?.photo.thumb && (
                    <CachedImage alt="" src={rows[drag.from].photo.thumb} />
                  )}
                  <span>
                    {drag.from} → {drag.to}
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <button
        title={ui.browseRight}
        className="plain"
        aria-label={ui.rollRight}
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
        <Modal title={ui.filmstrip2} close={() => view("")}>
          <div className="photo-identity">
            {picked.photo.thumb && (
              <CachedImage alt="" src={picked.photo.thumb} />
            )}
            <div>
              <strong>{picked.photo.title || ui.untitled}</strong>
              <small>
                {ui.source}　{label(picked.source)}　·　ID {preview}
              </small>
              <small>{picked.photo.date}</small>
            </div>
          </div>
          <div className="buttons">
            {picked.photo.video && (
              <button
                title={ui.openInBrowser}
                onClick={() => play(picked.photo)}
              >
                {ui.playOnFlickr}
              </button>
            )}
            <button
              title={ui.cancelSelectionOnlyKeepOriginalFile}
              onClick={() => {
                remove(new Set([preview]));
              }}
            >
              {ui.removeFromFilmstrip}
            </button>
            <button title={ui.closeWindow} onClick={() => view("")}>
              {ui.close}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
