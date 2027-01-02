import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen, emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  FileImage,
  FileVideo,
  GripHorizontal,
  LockKeyhole,
  Maximize,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { dragOutside, type QuickView, type QuickAction } from "./quickUpload";
import { locked, lock, setupFrame, restoreFrame } from "./quickFrame";
import "./quickPanel.css";

const panel = getCurrentWindow();
const statuses = {
  waiting: "待上傳",
  sending: "上傳中",
  done: "已上傳",
  error: "未確認",
};
const two = (n: number) => String(n).padStart(2, "0");
function time(at: number) {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join(":");
}
function QuickPanel() {
  const [view, show] = useState<QuickView | null>(null);
  const [fixed, setFixed] = useState(locked);
  const [menu, pop] = useState<{ left: number; top: number }>();
  const [warning, warn] = useState("");
  const [over, hover] = useState(false);
  const [dragging, mark] = useState<number>();
  const drag = useRef<{
    x: number;
    y: number;
    pointer: number;
    revision: number;
    id: number;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = view?.rows ?? [];
  const readOnly = !view || view.readOnly;
  const disabled = readOnly || view.busy || view.confirm;
  const pending = rows.filter((r) => r.status === "waiting").length;
  const sending = rows.filter((r) => r.status === "sending").length;
  const done = rows.filter((r) => r.status === "done").length;
  function send(action: QuickAction) {
    void emitTo("main", "quick-action", action).catch(() =>
      warn("無法連線至工作視窗"),
    );
  }
  function cancel() {
    drag.current = null;
    mark(undefined);
  }
  useEffect(() => {
    void setupFrame().catch(() => warn("無法還原視窗設定，請按右鍵選「預設」"));
    const off = listen<QuickView | null>(
      "quick-state",
      ({ payload }) => {
        show(payload);
        if (!payload || payload.busy || payload.readOnly) cancel();
        if (!payload) pop(undefined);
        hover(false);
      },
      { target: "quick-upload" },
    );
    const refresh = () => send({ type: "refresh" });
    void off.then(refresh).catch(() => warn("無法接收清單"));
    const close = () => {
      pop(undefined);
      cancel();
      hover(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    let overTimer: number | undefined;
    const dnd = panel.listen("tauri://drag-over", () => {
      hover(true);
      clearTimeout(overTimer);
      overTimer = window.setTimeout(() => hover(false), 450);
    });
    const leave = panel.listen("tauri://drag-leave", () => hover(false));
    window.addEventListener("focus", refresh);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      clearTimeout(overTimer);
      for (const event of [off, dnd, leave])
        void event.then((fn) => fn()).catch(() => {});
      window.removeEventListener("focus", refresh);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, []);
  const last = useRef(0);
  useEffect(() => {
    if (rows.length > last.current && list.current)
      list.current.scrollTop = list.current.scrollHeight;
    last.current = rows.length;
  }, [rows.length]);
  async function changeFrame(reset: boolean) {
    pop(undefined);
    try {
      if (reset) await restoreFrame(true);
      else {
        await lock(!fixed);
        setFixed(!fixed);
      }
      warn("");
    } catch {
      warn("視窗設定未完成，請再試一次");
    }
  }
  const hint =
    warning ||
    (!view
      ? "請先以編輯權限連接 Flickr"
      : view.readOnly
        ? "唯讀 · 右鍵可解除"
        : dragging !== undefined
          ? "拖到視窗外放開，移出清單"
          : sending
            ? `上傳中 ${sending} 筆 · 完成 ${done}/${rows.length}`
            : view.message ||
              (view.busy
                ? "工作視窗忙碌中"
                : pending
                  ? `待上傳 ${pending} 筆 · 右鍵開始上傳`
                  : done
                    ? `已上傳 ${done} 筆`
                    : "拖入照片或影片"));
  return (
    <main
      className={over && !disabled ? "over" : ""}
      onContextMenu={(e) => {
        e.preventDefault();
        cancel();
        pop({
          left: Math.max(4, Math.min(e.clientX, window.innerWidth - 168)),
          top: Math.max(4, Math.min(e.clientY, window.innerHeight - 158)),
        });
      }}
      onPointerDownCapture={(e) => {
        if (menu && !(e.target as HTMLElement).closest("[role=menu]")) {
          pop(undefined);
          e.stopPropagation();
        }
      }}
    >
      <header
        className={fixed ? "fixed" : ""}
        title={fixed ? "位置與尺寸已鎖定" : "拖曳移動，拉動邊框調整大小"}
        onMouseDown={(e) => {
          if (
            !fixed &&
            !e.ctrlKey &&
            e.button === 0 &&
            !(e.target as HTMLElement).closest("button")
          ) {
            e.preventDefault();
            void panel.startDragging().catch(() => warn("無法移動視窗"));
          }
        }}
      >
        {fixed ? <LockKeyhole size={14} /> : <GripHorizontal size={16} />}
        <strong>隨手上傳區</strong>
        <span>{rows.length}</span>
        {view?.readOnly && <ShieldCheck size={14} aria-label="唯讀" />}
        <button
          aria-label="隱藏隨手上傳區"
          title="隱藏，保留清單"
          onClick={() => void panel.close()}
        >
          <X size={15} />
        </button>
      </header>
      <section>
        <svg
          className="mark"
          viewBox="0 0 120 120"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M47 21H29a12 12 0 0 0-12 12v56a12 12 0 0 0 12 12h62a12 12 0 0 0 12-12V33a12 12 0 0 0-12-12H73"
            stroke="#a3dbff"
            strokeWidth="2.5"
          />
          <path
            d="M60 77V14M36 38l24-24 24 24"
            stroke="#ff96c5"
            strokeWidth="7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {rows.length > 0 && (
          <>
            <div className="labels">
              <span>檔名</span>
              <span>拖入時間</span>
            </div>
            <div className="files" ref={list} role="list" aria-label="上傳清單">
              {rows.map((row) => (
                <div
                  key={row.id}
                  role="listitem"
                  data-status={row.status}
                  aria-disabled={disabled}
                  className={dragging === row.id ? "moving" : ""}
                  title={
                    row.name +
                    " · " +
                    new Date(row.addedAt).toLocaleString("zh-TW") +
                    " · " +
                    statuses[row.status] +
                    (disabled ? "" : " · 拖出移除")
                  }
                  onPointerDown={(e) => {
                    if (disabled || !view || e.button !== 0 || !e.isPrimary)
                      return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = {
                      x: e.clientX,
                      y: e.clientY,
                      id: row.id,
                      revision: view.revision,
                      pointer: e.pointerId,
                    };
                  }}
                  onPointerMove={(e) => {
                    const start = drag.current;
                    if (
                      start &&
                      start.pointer === e.pointerId &&
                      Math.hypot(start.x - e.clientX, start.y - e.clientY) >= 6
                    )
                      mark(start.id);
                  }}
                  onPointerUp={(e) => {
                    const start = drag.current;
                    cancel();
                    if (
                      !disabled &&
                      start &&
                      start.pointer === e.pointerId &&
                      start.id === row.id &&
                      dragOutside(
                        start,
                        e.clientX,
                        e.clientY,
                        window.innerWidth,
                        window.innerHeight,
                      )
                    )
                      send({
                        type: "remove",
                        id: start.id,
                        revision: start.revision,
                      });
                  }}
                  onLostPointerCapture={cancel}
                  onPointerCancel={cancel}
                >
                  {row.status === "done" ? (
                    <Check size={14} />
                  ) : row.status === "error" ? (
                    <span>!</span>
                  ) : row.video ? (
                    <FileVideo size={14} />
                  ) : (
                    <FileImage size={14} />
                  )}
                  <span>{row.name}</span>
                  <time>{time(row.addedAt)}</time>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
      {view?.confirm ? (
        <footer className="confirm">
          全部完成，清空清單？
          <button
            onClick={() => send({ type: "keep", revision: view.revision })}
          >
            保留
          </button>
          <button
            onClick={() => send({ type: "clear", revision: view.revision })}
          >
            清空
          </button>
        </footer>
      ) : (
        <footer title={hint} role="status">
          {hint}
        </footer>
      )}
      {menu && (
        <div role="menu" style={menu}>
          <button
            role="menuitem"
            title="恢復右下角及 250 × 250 大小"
            onClick={() => void changeFrame(true)}
          >
            <Maximize size={14} />
            預設
          </button>
          <button
            role="menuitemcheckbox"
            aria-checked={fixed}
            title="鎖定位置及大小"
            onClick={() => void changeFrame(false)}
          >
            <LockKeyhole size={14} />
            鎖定{fixed && <Check size={15} />}
          </button>
          <button
            role="menuitemcheckbox"
            aria-checked={readOnly}
            disabled={!view || view.busy || view.confirm}
            title="禁止兩個視窗變更清單或開始上傳"
            onClick={() => {
              pop(undefined);
              if (view)
                send({
                  type: "readonly",
                  value: !readOnly,
                  revision: view.revision,
                });
            }}
          >
            <ShieldCheck size={14} />
            唯讀{readOnly && <Check size={15} />}
          </button>
          <button
            role="menuitem"
            disabled={disabled || !pending}
            title="上傳全部待上傳原檔，僅自己可見，可能含定位資訊。使用流量和 API 額度。"
            onClick={() => {
              pop(undefined);
              if (view) send({ type: "start", revision: view.revision });
            }}
          >
            <Upload size={14} />
            開始上傳
          </button>
        </div>
      )}
    </main>
  );
}
document.title = "隨手上傳區";
createRoot(document.getElementById("root")!).render(<QuickPanel />);
