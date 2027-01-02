import { ui } from "./i18n";
import { Modal } from "./shared";
import { transferQueue, type TransferLane } from "./transferQueue";
import { useControlClick } from "./controlClick";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CloudUpload,
  FolderOpen,
  Film,
  Image,
  LockKeyhole,
  ShieldCheck,
  X,
} from "lucide-react";
import { chooseIds } from "./browser";
import "./upload.css";

import { useQuickLink } from "./useQuickLink";
import type { UploadItem as Item } from "./quickUpload";

type Selection = { items: Omit<Item, "addedAt">[]; skipped: number };
const size = (bytes: number) =>
  bytes < 1048576
    ? Math.ceil(bytes / 1024) + " KB"
    : (bytes / 1048576).toFixed(1) + " MB";
type Props = {
  active: boolean;
  activate: () => void;
  account: string;
  busy: boolean;
  setBusy: (message: string) => void;
  lanes: TransferLane[];
  report: (lanes: TransferLane[]) => void;
  finish: () => void;
  open: () => void;
  syncing: boolean;
  syncError?: string;
};
export function UploadPane({
  active,
  activate,
  account,
  busy,
  setBusy,
  lanes,
  report,
  finish,
  open,
  syncing,
  syncError,
}: Props) {
  const [rows, setRows] = useState<Item[]>([]);
  const [readOnly, setReadOnly] = useState(false);
  const blocked = busy || readOnly;
  const [message, note] = useState("");
  const [clearPrompt, askClear] = useState<"manual" | "complete">();
  const sending = new Set(lanes.flatMap((l) => (l.item ? [l.item.id] : [])));
  const [batch, setBatch] = useState(false);
  const running = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(new Set<number>());
  const anchor = useRef<number | undefined>(undefined);
  const eligible = rows.filter((p) => !p.remote && !p.error);
  const controlClick = useControlClick();
  const selected = eligible.filter((p) => checked.has(p.id));
  function pick(id: number, shift: boolean) {
    if (blocked || running.current) return;
    const index = eligible.findIndex((p) => p.id === id);
    if (index < 0) return;
    const start = Math.max(
      0,
      eligible.findIndex((p) => p.id === anchor.current),
    );
    setChecked((before) =>
      chooseIds(eligible, before, index, start, true, shift ? "toggle" : false),
    );
    if (!shift) anchor.current = id;
  }
  function all(select: boolean) {
    anchor.current = undefined;
    setChecked(new Set(select ? eligible.map((p) => p.id) : []));
  }
  const done = rows.filter((p) => p.remote).length;
  const failed = rows.filter((p) => p.error).length;
  const staging = useRef<(id?: number, quick?: boolean) => void>(() => {});
  type Input = { dropId?: number; quick: boolean; at: number };
  const pending = useRef<Input[] | null>(null);
  staging.current = async (dropId?: number, quick = false) => {
    if ((!active && !quick) || readOnly || clearPrompt) return;
    const input = { dropId, quick, at: Date.now() };
    if (pending.current && dropId !== undefined) {
      pending.current.push(input);
      return;
    }
    if (busy || running.current) return;
    running.current = true;
    const queue: Input[] = [input];
    pending.current = queue;
    setBusy(ui.readingFiles);
    let skipped = 0;
    let problem = "";
    try {
      for (const request of queue) {
        try {
          const result = await invoke<Selection>("select_uploads", {
            account,
            dropId: request.dropId ?? null,
          });
          const addedAt =
            request.dropId === undefined ? Date.now() : request.at;
          skipped += result.skipped;
          if (!result.items.length) continue;
          setRows((before) => [
            ...before,
            ...result.items.map((row) => ({ ...row, addedAt })),
          ]);
          if (request.quick && document.hidden) activate();
          setChecked(
            (before) => new Set([...before, ...result.items.map((p) => p.id)]),
          );
        } catch (e) {
          problem = String(e);
        }
      }
      note(
        problem ||
          (skipped
            ? ui.skipped2 +
              " " +
              skipped +
              (" " + ui.duplicateBlankOrUnsupportedFiles)
            : ""),
      );
    } finally {
      pending.current = null;
      running.current = false;
      setBusy("");
    }
  };
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const listener = listen<[number, number, number]>(
      "upload-drop",
      ({ payload: [id, x, y] }) => {
        if (stopped || document.querySelector("dialog[open]")) return;
        const r = area.current?.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        if (
          r &&
          x / scale >= r.left &&
          x / scale < r.right &&
          y / scale >= r.top &&
          y / scale < r.bottom
        )
          staging.current(id);
      },
      { target: "main" },
    ).catch(() => {
      if (!stopped) note(ui.dragAndDropFunctionalityIsNot);
    });
    return () => {
      stopped = true;
      void listener.then((unlisten) => unlisten?.());
    };
  }, [active]);
  async function remove(items: Item[]) {
    if (blocked || running.current) return;
    const ids = new Set(items.map((p) => p.id));
    running.current = true;
    setBusy(ui.removingFromList);
    try {
      await invoke("forget_uploads", { ids: [...ids] });
      setRows((before) => before.filter((p) => !ids.has(p.id)));
      setChecked((before) => new Set([...before].filter((id) => !ids.has(id))));
      if (anchor.current !== undefined && ids.has(anchor.current))
        anchor.current = undefined;
      note("");
      if (items.length === rows.length) setBatch(false);
    } catch (e) {
      note(String(e));
    } finally {
      running.current = false;
      setBusy("");
    }
  }
  async function start(quick = false) {
    if (
      (!active && !quick) ||
      blocked ||
      running.current ||
      clearPrompt ||
      !eligible.length
    )
      return;
    if (quick) activate();
    running.current = true;
    anchor.current = undefined;
    setBusy(ui.uploadingPleaseDoNotCloseThe);
    note("");
    try {
      setBatch(false);
      const ok = await transferQueue(
        eligible,
        async (p) => {
          try {
            const remote = await invoke<string>("upload_media", {
              account,
              id: p.id,
            });
            if (!remote) throw new Error(ui.noFlickrMediaIDReceived);
            setRows((before) =>
              before.map((row) => (row.id === p.id ? { ...row, remote } : row)),
            );
            return true;
          } catch (e) {
            setRows((before) =>
              before.map((row) =>
                row.id === p.id
                  ? { ...row, error: String(e) || ui.noUploadResultReceived }
                  : row,
              ),
            );
            note(ui.sendingFilesHasBeenStoppedPlease);
            return false;
          }
        },
        report,
      );
      if (ok && !failed) askClear("complete");
    } catch (e) {
      note(ui.uploadInterruptedPleaseCheckTheUploaded + String(e));
    } finally {
      report([]);
      running.current = false;
      setBusy("");
      setBatch(true);
      finish();
    }
  }
  function changeReadOnly(value: boolean) {
    if (!running.current && !busy && !clearPrompt) setReadOnly(value);
  }
  useQuickLink({
    rows,
    lanes,
    readOnly,
    busy: busy || clearPrompt === "manual",
    confirm: clearPrompt === "complete",
    message,
    changeReadOnly,
    stage: (id) => staging.current(id, true),
    remove: (item) => void remove([item]),
    start: () => void start(true),
    complete: (clear) => {
      if (running.current || clearPrompt !== "complete") return;
      askClear(undefined);
      if (clear) void remove(rows);
    },
  });
  if (!active) return null;
  return (
    <div className="upload-area" ref={area}>
      {clearPrompt && (
        <Modal
          title={
            clearPrompt === "complete"
              ? ui.allUploadsCompleted
              : ui.clearUploadArea
          }
          close={() => askClear(undefined)}
        >
          <p>
            {clearPrompt === "complete"
              ? ui.receivedAllFilesFlickrResponse
              : ""}
            {ui.clearAll2} {rows.length} {ui.itemsFromTheUploadQueue}
          </p>
          <p>{ui.removeFromListButNotDelete}</p>
          {failed > 0 && (
            <p className="upload-error">
              {ui.remaining} {failed} {ui.resultsNotVerifiedPleaseKeepThe}
            </p>
          )}
          <div className="row">
            <button onClick={() => askClear(undefined)}>{ui.keepList}</button>
            <button
              disabled={blocked}
              onClick={() => {
                askClear(undefined);
                void remove(rows);
              }}
            >
              {ui.confirmClear}
            </button>
          </div>
        </Modal>
      )}
      {readOnly && <div role="status">{ui.sharedListHasBeenSetTo}</div>}
      <div className="upload-head">
        <h2>{ui.uploadToFlickr}</h2>
        <span>{ui.unfiledMedia2}</span>
        <button
          type="button"
          aria-pressed={readOnly}
          disabled={busy || !!clearPrompt}
          title={
            readOnly
              ? ui.removeUploadListReadOnly
              : ui.protectUploadListSyncWithQuick
          }
          onClick={() => changeReadOnly(!readOnly)}
        >
          <ShieldCheck size={16} />
          {ui.scopeRead}
        </button>
        <button
          disabled={blocked}
          title={ui.selectOneOrMorePhotosAnd}
          onClick={() => staging.current()}
        >
          <FolderOpen size={16} />
          {ui.openFiles}
        </button>
        <button
          disabled={blocked || !rows.length}
          title={ui.clearListKeepOriginalFilesOn}
          onClick={() => askClear("manual")}
        >
          {ui.clearAll}
        </button>
      </div>
      <div className={"upload-drop" + (rows.length ? " compact" : "")}>
        <CloudUpload size={rows.length ? 24 : 54} strokeWidth={1.5} />
        <strong>{ui.dragAndDropPhotosOrVideos}</strong>
        {!rows.length && <span>{ui.alsoClickOpenFileToSelect}</span>}
      </div>
      {eligible.length > 0 && (
        <div className="upload-selection">
          <button
            disabled={blocked || selected.length === eligible.length}
            onClick={() => all(true)}
            title={ui.selectAllUploadFiles}
          >
            {ui.selectAll}
          </button>
          <button
            disabled={blocked || !selected.length}
            onClick={() => all(false)}
            title={ui.cancelAllSelectionsKeepFileList}
          >
            {ui.cancelAllSelection}
          </button>
          {ui.selected} {selected.length} / {eligible.length} {ui.items3}{" "}
          <small>{ui.shiftSelectOrToggleEntireSegment}</small>
        </div>
      )}
      {rows.length > 0 && (
        <div className="upload-files">
          {rows.map((p) => (
            <div
              key={p.id}
              className="upload-item"
              data-status={
                p.error
                  ? "error"
                  : p.remote
                    ? "done"
                    : sending.has(p.id)
                      ? "sending"
                      : "waiting"
              }
              data-media={p.video ? "video" : "photo"}
            >
              <button
                className="upload-pick"
                {...controlClick((shift) => pick(p.id, shift))}
                role="checkbox"
                aria-label={p.name}
                aria-checked={!p.remote && !p.error && checked.has(p.id)}
                disabled={blocked || !!p.remote || !!p.error}
                title={
                  p.remote
                    ? "Flickr ID " + p.remote
                    : p.error || ui.toggleSelectionShiftClickToSelect
                }
                onClick={(e) => pick(p.id, e.shiftKey)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                  e.preventDefault();
                  const next =
                    eligible[
                      eligible.indexOf(p) + (e.key === "ArrowDown" ? 1 : -1)
                    ];
                  if (!next) return;
                  if (e.shiftKey) {
                    anchor.current ??= p.id;
                    pick(next.id, true);
                  } else anchor.current = next.id;
                  area.current
                    ?.querySelector<HTMLButtonElement>(
                      '[data-upload-id="' + next.id + '"]',
                    )
                    ?.focus();
                }}
                data-upload-id={p.id}
              >
                <span className="upload-check" aria-hidden="true">
                  {!p.remote && !p.error && checked.has(p.id) ? "✓" : ""}
                </span>
                {p.video ? <Film size={18} /> : <Image size={18} />}
                <span title={p.name}>{p.name}</span>
                <small>{size(p.size)}</small>
                <span
                  className={
                    p.error ? "upload-error" : p.remote ? "upload-ok" : ""
                  }
                  title={p.remote ? "Flickr ID " + p.remote : undefined}
                >
                  {p.remote
                    ? ui.uploaded
                    : p.error
                      ? ui.notConfirmed
                      : sending.has(p.id)
                        ? ui.uploading2
                        : ui.queued}
                </span>
              </button>
              <button
                title={ui.removeFromList + " " + p.name}
                disabled={blocked}
                onClick={() => remove([p])}
              >
                <X size={15} />
              </button>
              {p.error && <small className="upload-error">{p.error}</small>}
            </div>
          ))}
        </div>
      )}
      {message && (
        <div role="alert" className="upload-error">
          {message}
        </div>
      )}
      {batch && (
        <div className="upload-sync" role="status">
          {syncError ||
            (syncing
              ? ui.syncingAndRebuildingUnfiledMediaIndex
              : ui.filmProcessingMayTakeSomeTime)}
          <button
            disabled={busy}
            title={ui.goBackToLibraryToView}
            onClick={open}
          >
            {ui.viewUnfiledMedia}
          </button>
        </div>
      )}
      <div className="upload-bottom">
        <div>
          <strong aria-live="polite">
            {ui.uploadThisTime} {eligible.length} {ui.item3}{" "}
            {size(eligible.reduce((n, p) => n + p.size, 0))}　{ui.uploaded}{" "}
            {done} {ui.items3}
            {failed ? ui.notConfirmed + " " + failed + (" " + ui.items3) : ""}
          </strong>
          <small>{ui.allUploadedFilesWillBeSent}</small>
          <small>
            <LockKeyhole size={13} />
            {ui.privateNotInAlbumUseOriginal}
          </small>
        </div>
        <button
          disabled={blocked || !eligible.length}
          title={ui.uploadAllQueuedFilesThenSync}
          onClick={() => void start()}
        >
          <CloudUpload size={18} />
          {sending.size ? ui.uploading2 : ui.startUpload}
        </button>
      </div>
    </div>
  );
}
