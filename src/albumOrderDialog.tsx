import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CachedImage } from "./cachedImage";
import { NearViewport } from "./nearViewport";
import {
  ArrowDown,
  ArrowUp,
  Folder,
  GripVertical,
  RefreshCw,
} from "lucide-react";
import { Modal } from "./shared";
import { isDraft, type Album } from "./albumAdmin";
import {
  arrange,
  cloudOrder,
  createdTime,
  moveAlbum,
  orderModes,
  sameCatalog,
  type AlbumOrder,
  type OrderMode,
} from "./albumOrder";
import "./albumOrder.css";

const time = new Intl.DateTimeFormat("zh-TW", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const manual = (rows: Album[]): AlbumOrder => ({
  mode: "manual",
  ids: rows.map((a) => a.id),
});
type Drag = { pointer: number; from: number; to: number; y: number };

export function AlbumOrderDialog({
  albums,
  drafts,
  initial,
  canWrite,
  account,
  stale,
  close,
  accept,
  finish,
}: {
  albums: Album[];
  drafts: Album[];
  initial: AlbumOrder;
  canWrite: boolean;
  account: string;
  stale: boolean;
  close: () => void;
  accept: (list: Album[]) => void;
  finish: (order: AlbumOrder, published: boolean) => void;
}) {
  const [base, setBase] = useState(albums);
  const [order, setOrder] = useState(initial);
  const [selected, select] = useState("");
  const [position, setPosition] = useState("");
  const [confirm, ask] = useState(false);
  const [busy, status] = useState("");
  const [error, fail] = useState("");
  const [uncertain, requireRead] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [target, mark] = useState<number | null>(null);
  const rows = useMemo(
    () => arrange([...base, ...drafts], order),
    [base, drafts, order],
  );
  const desired = useMemo(() => cloudOrder(rows), [rows]);
  const names = useMemo(() => {
    const seen = new Set<string>(),
      dupes = new Set<string>();
    for (const a of rows) {
      if (seen.has(a.title)) dupes.add(a.title);
      seen.add(a.title);
    }
    return dupes;
  }, [rows]);
  const changed = desired.some((id, i) => id !== base[i]?.id);
  const outdated = stale || !sameCatalog(albums, base);
  const current = selected ? rows.findIndex((a) => a.id === selected) : 0;
  const canPublish = changed && canWrite && account && !outdated && !uncertain;
  function choose(i: number) {
    if (!rows[i]) return;
    select(rows[i].id);
    setPosition("");
  }
  function move(from: number, to: number) {
    const next = moveAlbum(rows, from, to);
    if (next === rows) return;
    choose(from);
    setOrder(manual(next));
    requestAnimationFrame(() =>
      list.current?.children[to]?.scrollIntoView({ block: "nearest" }),
    );
  }
  function begin(e: PointerEvent<HTMLSpanElement>, from: number) {
    if (busy || confirm || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    choose(from);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { from, to: from, pointer: e.pointerId, y: e.clientY };
    mark(from);
  }
  function track() {
    const d = drag.current,
      box = list.current;
    if (!d || !box) return;
    const y = d.y - box.getBoundingClientRect().top - box.clientTop;
    const height = box.firstElementChild?.getBoundingClientRect().height || 1;
    d.to = Math.min(
      rows.length - 1,
      Math.max(0, Math.floor((box.scrollTop + y) / height)),
    );
    mark(d.to);
  }
  function cancel() {
    drag.current = null;
    mark(null);
  }
  const dragging = target !== null;
  useEffect(() => {
    if (!dragging) return;
    const timer = window.setInterval(() => {
      const d = drag.current,
        box = list.current;
      if (!d || !box) return;
      const rect = box.getBoundingClientRect();
      const step = d.y < rect.top + 26 ? -12 : d.y > rect.bottom - 26 ? 12 : 0;
      if (step) {
        box.scrollTop += step;
        track();
      }
    }, 30);
    window.addEventListener("blur", cancel);
    return () => {
      clearInterval(timer);
      window.removeEventListener("blur", cancel);
    };
  }, [dragging, rows]);

  async function request(save: boolean) {
    if (busy || (save && !canPublish)) return;
    status(save ? "正在核對並儲存網站順序…" : "正在讀取網站順序…");
    fail("");
    try {
      const next = save
        ? await invoke<Album[]>("order_albums", {
            account,
            expected: base.map((a) => [a.id, a.title]),
            order: desired,
          })
        : await invoke<Album[]>("refresh");
      accept(next);
      if (save) {
        finish({ mode: "flickr" }, true);
        return;
      }
      setBase(next);
      select("");
      setPosition("");
      setOrder({ mode: "flickr" });
      requireRead(false);
      list.current?.scrollTo(0, 0);
    } catch (e) {
      fail(String(e));
      if (save) requireRead(true);
    } finally {
      status("");
      ask(false);
    }
  }
  const locked = !!busy || confirm;
  const dest = Number(position);
  const canMove =
    Number.isInteger(dest) &&
    dest >= 1 &&
    dest <= rows.length &&
    dest !== current + 1 &&
    current >= 0;
  return (
    <Modal title="排列相簿" close={close} locked={!!busy}>
      <div className="album-order">
        <div className="order-bar">
          <select
            aria-label="相簿排序方式"
            title="先預覽全部相簿的排列"
            disabled={locked}
            value={order.mode}
            onChange={(e) => {
              const mode = e.target.value as OrderMode;
              setOrder(mode === "manual" ? manual(rows) : { mode });
              select("");
              setPosition("");
              list.current?.scrollTo(0, 0);
            }}
          >
            {Object.entries(orderModes).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <button
            title="捨棄目前預覽，重新讀取 Flickr 的完整相簿順序"
            disabled={locked}
            onClick={() => void request(false)}
          >
            <RefreshCw size={13} />
            重新讀取網站順序
          </button>
        </div>
        <small>
          全部 {base.length} 本 Flickr 相簿
          {drafts.length > 0 ? "、" + drafts.length + " 本本機空相簿" : ""}
          。拖曳左側把手，或點選相簿後指定位置。
        </small>
        <div
          ref={list}
          className="order-list"
          role="group"
          aria-label="相簿排列預覽"
        >
          {rows.map((a, i) => (
            <button
              type="button"
              key={a.id}
              className={
                "order-entry" +
                (target === i && i !== current
                  ? i < current
                    ? " insert-before"
                    : " insert-after"
                  : "")
              }
              aria-pressed={i === current}
              disabled={locked}
              title={a.title + " · " + a.id + " · 可用 Alt 與上下方向鍵移動"}
              onClick={() => choose(i)}
              onKeyDown={(e) => {
                if (
                  e.altKey &&
                  (e.key === "ArrowUp" || e.key === "ArrowDown")
                ) {
                  e.preventDefault();
                  move(i, i + (e.key === "ArrowUp" ? -1 : 1));
                }
              }}
            >
              <span
                className="order-grip"
                title="按住並上下拖曳排列"
                onPointerDown={(e) => begin(e, i)}
                onPointerMove={(e) => {
                  if (drag.current?.pointer === e.pointerId) {
                    drag.current.y = e.clientY;
                    track();
                  }
                }}
                onPointerUp={(e) => {
                  const d = drag.current;
                  if (d?.pointer === e.pointerId) {
                    d.y = e.clientY;
                    track();
                    cancel();
                    move(d.from, d.to);
                  }
                }}
                onPointerCancel={cancel}
                onLostPointerCapture={cancel}
                onClick={(e) => e.stopPropagation()}
              >
                <GripVertical size={16} />
              </span>
              <span className="order-no">{i + 1}</span>
              <span className="order-cover">
                {a.cover && !isDraft(a) ? (
                  <NearViewport selector=".order-list">
                    <CachedImage
                      src={a.cover}
                      alt={a.title + " 的相簿封面"}
                      draggable={false}
                    />
                  </NearViewport>
                ) : (
                  <Folder
                    size={17}
                    aria-label={isDraft(a) ? "本機空相簿" : "尚無封面"}
                  />
                )}
              </span>
              <span className="order-title">
                {a.title || "未命名"}
                {names.has(a.title) && !isDraft(a) ? " · " + a.id : ""}
              </span>
              {isDraft(a) && <span className="order-draft">本機</span>}
              <span className="order-date">
                {createdTime(a)
                  ? time.format(createdTime(a) * 1000)
                  : "建立時間不詳"}
              </span>
            </button>
          ))}
        </div>
        <div className="order-position">
          <button
            aria-label="上移相簿"
            title="將選取的相簿往上移一位"
            disabled={locked || current <= 0}
            onClick={() => move(current, current - 1)}
          >
            <ArrowUp size={14} />
          </button>
          <button
            aria-label="下移相簿"
            title="將選取的相簿往下移一位"
            disabled={locked || current < 0 || current >= rows.length - 1}
            onClick={() => move(current, current + 1)}
          >
            <ArrowDown size={14} />
          </button>
          <span>{rows[current]?.title}</span>
          移至第{" "}
          <input
            type="number"
            aria-label="相簿位置"
            placeholder={String(current + 1)}
            min={1}
            max={rows.length}
            step={1}
            value={position}
            disabled={locked}
            onChange={(e) => setPosition(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canMove) move(current, dest - 1);
            }}
          />{" "}
          位
          <button
            disabled={locked || !canMove}
            onClick={() => move(current, dest - 1)}
            title="移至輸入的位置"
          >
            移動
          </button>
        </div>
        {busy ? (
          <p role="status">{busy}</p>
        ) : confirm ? (
          <p className="order-confirm">
            要將這 {desired.length} 本相簿的順序儲存至 Flickr
            嗎？網站與其他裝置會看見新順序。待刪除相簿位置、相簿內容及本機空相簿均不會寫入變更。
          </p>
        ) : (
          <small>
            「僅套用本機」會記住此帳號的顯示方式。儲存至 Flickr
            只更新目前的排列，不會自動重排日後新增的相簿。
            {!canWrite
              ? "請切換至編輯與管理權限才能儲存網站順序。"
              : outdated
                ? "相簿清單有變動，請先重新讀取網站順序。"
                : !changed
                  ? "網站順序未變動。"
                  : ""}
          </small>
        )}
        {error && (
          <p className="order-error" role="alert">
            {error}
          </p>
        )}
        <div className="buttons">
          {confirm ? (
            <>
              <button
                disabled={!!busy}
                onClick={() => ask(false)}
                title="返回預覽，不更新網站"
              >
                返回
              </button>
              <button
                disabled={!!busy || !canPublish}
                className="cta"
                onClick={() => void request(true)}
                title="送出一次並讀回核實"
              >
                確認儲存至 Flickr
              </button>
            </>
          ) : (
            <>
              <button disabled={locked} onClick={close} title="捨棄這次排序">
                取消
              </button>
              <button
                disabled={locked}
                onClick={() => finish(order, false)}
                title="只變更此帳號在這台電腦的排列"
              >
                僅套用本機
              </button>
              <button
                className="cta"
                disabled={locked || !canPublish}
                onClick={() => ask(true)}
                title="核對全部相簿，確認後才更新網站"
              >
                儲存至 Flickr
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
