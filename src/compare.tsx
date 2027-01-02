import { ui } from "./i18n";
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
    <section className="compare" aria-label={ui.compareTwoPhotos}>
      <div className="compare-tools">
        <button
          disabled={disabled}
          title={ui.moveBToTheLeftFixed}
          onClick={swap}
        >
          <ArrowLeftRight size={14} />
          {ui.swapAB}
        </button>
        <div className="grow" />
        <small>
          {zoom > 1 ? ui.dragAndDropToSynchronize : ui.synchronizeZoom}
        </small>
        <button
          disabled={zoom === 1}
          onClick={() => {
            setShift(center);
            reset();
          }}
          title={ui.resetTheZoomAndPositionOf}
        >
          <RotateCcw size={13} />
          {ui.reset}
        </button>
      </div>
      <div className="duo">
        {[a, b].map((side, i) => {
          const title = side.asset.title || ui.untitled,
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
                    {ui.reference}
                  </>
                ) : (
                  <>{ui.candidate}</>
                )}
                <div className="grow" />
                {side.rank ? (
                  <b>{side.rank}</b>
                ) : selected ? (
                  <span>
                    <Check size={12} />
                    {ui.selected}
                  </span>
                ) : null}
                {i === 1 && (
                  <>
                    <button
                      title={ui.previousCandidate}
                      aria-label={ui.previousCandidate}
                      disabled={disabled || !back}
                      onClick={() => move(-1)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <button
                      title={ui.next2}
                      aria-label={ui.next2}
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
                  title={
                    ui.onlyAdjustTheCheckboxForThis +
                    " " +
                    letter +
                    ui.doNotModifyTheOriginalFile
                  }
                  onClick={() => choose(i === 0)}
                >
                  {ui.keep} {letter}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
