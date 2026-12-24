import { CachedImage } from "./cachedImage";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Pin,
  RotateCcw,
  Star,
} from "lucide-react";
import type { Asset } from "./browser";
import "./compare.css";

export function usePreview(
  local: boolean,
  scope: string,
  id: Asset["id"] | undefined,
  fallback?: string,
) {
  const [preview, setPreview] = useState<{
    id: Asset["id"];
    scope: string;
    src: string;
  } | null>(null);
  useEffect(() => {
    if (!local || id === undefined) {
      setPreview(null);
      return;
    }
    let pending = true;
    // Avoid decoding every intermediate photo during fast keyboard navigation.
    const timer = window.setTimeout(() => {
      void invoke<string>("inspect_thumbnail", { id })
        .then((data) => {
          if (pending)
            setPreview({ id, scope, src: "data:image/jpeg;base64," + data });
        })
        .catch(() => {
          if (pending) setPreview({ id, scope, src: "" });
        });
    }, 95);
    return () => {
      pending = false;
      window.clearTimeout(timer);
    };
  }, [local, scope, id]);
  return preview && preview.scope === scope && preview.id === id
    ? preview.src || fallback || ""
    : fallback;
}

type Side = {
  asset: Asset;
  src?: string;
  position: number;
  marked: boolean;
  stars: number;
  rank?: string;
};
type Props = {
  context?: (e: React.MouseEvent, left: boolean) => void;
  a: Side;
  b: Side;
  zoom: number;
  swap: () => void;
  move: (dir: number) => void;
  back: boolean;
  forward: boolean;
  disabled: boolean;
  choose?: (left: boolean) => void;
  reset: () => void;
};
const center = { x: 0, y: 0 };
export function Compare({
  context,
  a,
  b,
  zoom,
  swap,
  move,
  back,
  forward,
  disabled,
  choose,
  reset,
}: Props) {
  const [shift, setShift] = useState(center);
  const origin = useRef<{
    x: number;
    y: number;
    id: number;
    start: typeof center;
  } | null>(null);
  const limit = (value: number) =>
    Math.max(-(zoom - 1) / 2, Math.min((zoom - 1) / 2, value));
  useEffect(() => {
    if (zoom === 1) setShift(center);
  }, [zoom]);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (zoom <= 1 || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = {
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      start: { x: limit(shift.x), y: limit(shift.y) },
    };
  }
  function moveImage(e: PointerEvent<HTMLDivElement>) {
    const from = origin.current;
    if (!from || e.pointerId !== from.id) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setShift({
      x: limit(from.start.x + (e.clientX - from.x) / rect.width),
      y: limit(from.start.y + (e.clientY - from.y) / rect.height),
    });
  }
  return (
    <section className="compare" aria-label="雙張比較">
      <div className="compare-tools">
        <button
          disabled={disabled}
          title="將 B 換到左側固定 (X)"
          onClick={swap}
        >
          <ArrowLeftRight size={14} />
          交換 A / B
        </button>
        <div className="grow" />
        <small>{zoom > 1 ? "拖曳同步平移" : "同步縮放"}</small>
        <button
          disabled={zoom === 1}
          onClick={() => {
            setShift(center);
            reset();
          }}
          title="重設兩張照片的縮放和位置"
        >
          <RotateCcw size={13} />
          重設
        </button>
      </div>
      <div className="duo">
        {[a, b].map((side, i) => {
          const title = side.asset.title || "未命名",
            letter = i === 0 ? "A" : "B";
          const selected = side.marked && !!choose;
          return (
            <div
              key={side.asset.id}
              className={
                "half" + (i ? " candidate" : "") + (selected ? " picked" : "")
              }
              data-media={side.asset.video ? "video" : "photo"}
              onContextMenu={context ? (e) => context(e, i === 0) : undefined}
              aria-label={letter + " " + title}
            >
              <div className="half-heading">
                <strong>{letter}</strong>
                {i === 0 ? (
                  <>
                    <Pin size={13} />
                    參考
                  </>
                ) : (
                  <>候選</>
                )}
                <div className="grow" />
                {side.rank ? (
                  <b>{side.rank}</b>
                ) : selected ? (
                  <span>
                    <Check size={12} />
                    已選
                  </span>
                ) : null}
                {i === 1 && (
                  <>
                    <button
                      title="上一張候選"
                      aria-label="上一張候選"
                      disabled={disabled || !back}
                      onClick={() => move(-1)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <button
                      title="下一張候選"
                      aria-label="下一張候選"
                      disabled={disabled || !forward}
                      onClick={() => move(1)}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </>
                )}
              </div>
              <div
                className={"compare-photo" + (zoom > 1 ? " magnified" : "")}
                onPointerDown={begin}
                onPointerMove={moveImage}
                onLostPointerCapture={() => (origin.current = null)}
                onDoubleClick={() => {
                  setShift(center);
                  reset();
                }}
              >
                {side.src ? (
                  <CachedImage
                    src={side.src}
                    alt={title}
                    draggable={false}
                    referrerPolicy="no-referrer"
                    style={{
                      transform:
                        "translate(" +
                        limit(shift.x) * 100 +
                        "%," +
                        limit(shift.y) * 100 +
                        "%) scale(" +
                        zoom +
                        ")",
                    }}
                  />
                ) : side.src === undefined ? (
                  <span className="loading" />
                ) : (
                  <ImageOff size={23} />
                )}
              </div>
              <div className="compare-title">
                <small>#{side.position + 1}</small>
                <b title={title}>{title}</b>
                {side.stars > 0 && (
                  <span>
                    {side.stars}
                    <Star size={12} fill="currentColor" />
                  </span>
                )}
              </div>
              {choose && (
                <button
                  disabled={disabled}
                  className="keep"
                  title={"只調整這一對的勾選，保留 " + letter + "，不更動原檔"}
                  onClick={() => choose(i === 0)}
                >
                  保留 {letter}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
