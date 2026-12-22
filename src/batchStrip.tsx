import { CachedImage } from "./cachedImage";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Images, X } from "lucide-react";
import { Modal } from "./shared";
import type { Basket } from "./basket";
import type { PhotoAction } from "./photoActions";
import "./batchStrip.css";
type Props = {
  basket: Basket;
  label: (key: string) => string;
  busy: boolean;
  drop: (id?: string) => void;
  run: (op: PhotoAction) => void;
};
export function BatchStrip({ basket, label, busy, drop, run }: Props) {
  const [preview, view] = useState("");
  const picked = basket.get(preview);
  const rows = useMemo(() => [...basket.values()], [basket]);
  const rail = useRef<HTMLDivElement>(null);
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
    <section className="batch-strip" aria-label="膠片批次作業區">
      <div className="batch-count">
        <strong>膠片批次作業區</strong>
        <span>{rows.length.toLocaleString()} 張</span>
      </div>
      <button
        title="向左瀏覽較早加入的照片"
        className="plain"
        aria-label="向左捲動作業區"
        disabled={!rows.length}
        onClick={() => scroll(-1)}
      >
        <ChevronLeft size={16} />
      </button>
      <div ref={rail} className="batch-rail">
        {!rows.length && (
          <small>點選照片加入，可跨相簿累積。再次點選即可移出。</small>
        )}
        {!!rows.length && (
          <div className="batch-track" style={{ width: rows.length * stride }}>
            {rows.slice(start, end).map(({ photo: p, source }, i) => (
              <div
                key={p.id}
                className="batch-frame"
                style={{ left: (start + i) * stride, width: stride - 6 }}
              >
                <button
                  className="batch-preview"
                  aria-label={"預覽作業區照片 " + (p.title || p.id)}
                  title={(p.title || p.id) + " · " + label(source)}
                  disabled={busy}
                  onClick={() => view(p.id)}
                >
                  {p.thumb ? (
                    <CachedImage alt="" loading="lazy" src={p.thumb} />
                  ) : (
                    <Images size={16} />
                  )}
                  <small>{start + i + 1}</small>
                </button>
                <button
                  className="batch-drop"
                  disabled={busy}
                  title="移出作業區，保留照片"
                  aria-label={"移出作業區 " + (p.title || p.id)}
                  onClick={() => drop(p.id)}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <button
        title="向右瀏覽後加入的照片"
        className="plain"
        aria-label="向右捲動作業區"
        disabled={!rows.length}
        onClick={() => scroll(1)}
      >
        <ChevronRight size={16} />
      </button>
      <div className="batch-ops">
        <button
          title="修改作業區照片的 Flickr 標題（F2）"
          disabled={!rows.length || busy}
          onClick={() => run("rename")}
        >
          更名
        </button>
        <button
          title="逐張編輯原檔的 EXIF，可只保留本機副本"
          disabled={!rows.length || busy}
          onClick={() => run("exif")}
        >
          EXIF
        </button>
        <button
          title="核對作業區全部照片後才可永久刪除"
          className="danger"
          disabled={!rows.length || busy}
          onClick={() => run("delete")}
        >
          刪除照片
        </button>
        <button
          title="清空作業區，不刪除照片"
          disabled={!rows.length || busy}
          onClick={() => drop()}
        >
          清空
        </button>
      </div>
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
            <button
              title="只取消這張選片，保留原檔"
              onClick={() => {
                drop(preview);
                view("");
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
