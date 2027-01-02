import { ui, language } from "./i18n";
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
  waiting: ui.queued,
  sending: ui.uploading,
  done: ui.uploaded,
  error: ui.notConfirmed,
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
      warn(ui.unableToConnectToWorkWindow),
    );
  }
  function cancel() {
    drag.current = null;
    mark(undefined);
  }
  useEffect(() => {
    void setupFrame().catch(() => warn(ui.unableToRestoreWindowSettingsPlease));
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
    void off.then(refresh).catch(() => warn(ui.unableToReceiveList));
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
      warn(ui.windowSettingsIncompletePleaseTryAgain);
    }
  }
  const hint =
    warning ||
    (!view
      ? ui.pleaseConnectWithEditingPermissionsFirst
      : view.readOnly
        ? ui.readOnlyRightClickToRemove
        : dragging !== undefined
          ? ui.dragToOutsideWindowReleaseTo
          : sending
            ? `${ui.uploading} ${sending} ${ui.uploadCompletedCount} ${done}/${rows.length}`
            : view.message ||
              (view.busy
                ? ui.workWindowBusy
                : pending
                  ? `${ui.queued} ${pending} ${ui.queuedUploadHint}`
                  : done
                    ? `${ui.uploaded} ${done} ${ui.items3}`
                    : ui.dragPhotosOrVideos));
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
        title={fixed ? ui.positionAndSizeLocked : ui.dragAndDropDragTheBorder}
        onMouseDown={(e) => {
          if (
            !fixed &&
            !e.ctrlKey &&
            e.button === 0 &&
            !(e.target as HTMLElement).closest("button")
          ) {
            e.preventDefault();
            void panel.startDragging().catch(() => warn(ui.cannotMoveWindow));
          }
        }}
      >
        {fixed ? <LockKeyhole size={14} /> : <GripHorizontal size={16} />}
        <strong>{ui.quickUpload}</strong>
        <span>{rows.length}</span>
        {view?.readOnly && <ShieldCheck size={14} aria-label={ui.scopeRead} />}
        <button
          aria-label={ui.hideQuickUploadArea}
          title={ui.hideKeepList}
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
              <span>{ui.filename}</span>
              <span>{ui.addedAt}</span>
            </div>
            <div
              className="files"
              ref={list}
              role="list"
              aria-label={ui.uploadList}
            >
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
                    new Date(row.addedAt).toLocaleString(language) +
                    " · " +
                    statuses[row.status] +
                    (disabled ? "" : " " + ui.dragOutAndRemove)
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
          {ui.allCompleteClearList}
          <button
            onClick={() => send({ type: "keep", revision: view.revision })}
          >
            {ui.keep}
          </button>
          <button
            onClick={() => send({ type: "clear", revision: view.revision })}
          >
            {ui.clear}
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
            title={ui.restoreBottomRightCornerAnd250}
            onClick={() => void changeFrame(true)}
          >
            <Maximize size={14} />
            {ui.reset2}
          </button>
          <button
            role="menuitemcheckbox"
            aria-checked={fixed}
            title={ui.lockPositionAndSize}
            onClick={() => void changeFrame(false)}
          >
            <LockKeyhole size={14} />
            {ui.lock}
            {fixed && <Check size={15} />}
          </button>
          <button
            role="menuitemcheckbox"
            aria-checked={readOnly}
            disabled={!view || view.busy || view.confirm}
            title={ui.prohibitTwoWindowsChangingListOr}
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
            {ui.scopeRead}
            {readOnly && <Check size={15} />}
          </button>
          <button
            role="menuitem"
            disabled={disabled || !pending}
            title={ui.uploadAllUploadedFilesVisibleOnly}
            onClick={() => {
              pop(undefined);
              if (view) send({ type: "start", revision: view.revision });
            }}
          >
            <Upload size={14} />
            {ui.startUpload}
          </button>
        </div>
      )}
    </main>
  );
}
document.title = ui.quickUpload;
createRoot(document.getElementById("root")!).render(<QuickPanel />);
