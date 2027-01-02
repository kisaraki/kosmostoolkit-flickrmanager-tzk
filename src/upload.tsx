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
    setBusy("正在讀取檔案…");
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
            ? "已略過 " + skipped + " 筆重複、空白、無法讀取或不支援的檔案。"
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
      if (!stopped) note("拖曳功能無法啟用，請使用「開啟檔案」。");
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
    setBusy("正在移出清單…");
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
    setBusy("上傳中，請勿關閉程式");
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
            if (!remote) throw new Error("未收到 Flickr 媒體 ID");
            setRows((before) =>
              before.map((row) => (row.id === p.id ? { ...row, remote } : row)),
            );
            return true;
          } catch (e) {
            setRows((before) =>
              before.map((row) =>
                row.id === p.id
                  ? { ...row, error: String(e) || "未收到上傳結果" }
                  : row,
              ),
            );
            note(
              "已停止送出新檔案。請先到 Flickr 核對未確認的項目。再按「開始上傳」只會送出剩餘待上傳檔案。",
            );
            return false;
          }
        },
        report,
      );
      if (ok && !failed) askClear("complete");
    } catch (e) {
      note("上傳工作中斷，請先到 Flickr 核對已送出的檔案。" + String(e));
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
          title={clearPrompt === "complete" ? "全部上傳完成" : "清空上傳區"}
          close={() => askClear(undefined)}
        >
          <p>
            {clearPrompt === "complete" ? "已收到全部檔案的 Flickr 回覆。" : ""}
            是否清空上傳區的 {rows.length} 筆資料？
          </p>
          <p>只移出清單，不會刪除本機或 Flickr 上的檔案。</p>
          {failed > 0 && (
            <p className="upload-error">
              尚有 {failed} 筆結果未確認，建議保留清單以便核對。
            </p>
          )}
          <div className="row">
            <button onClick={() => askClear(undefined)}>保留清單</button>
            <button
              disabled={blocked}
              onClick={() => {
                askClear(undefined);
                void remove(rows);
              }}
            >
              確認清空
            </button>
          </div>
        </Modal>
      )}
      {readOnly && (
        <div role="status">共用清單已設為唯讀。再次按「唯讀」即可解除。</div>
      )}
      <div className="upload-head">
        <h2>上傳至 Flickr</h2>
        <span>無相簿媒體</span>
        <button
          type="button"
          aria-pressed={readOnly}
          disabled={busy || !!clearPrompt}
          title={
            readOnly ? "解除上傳清單唯讀" : "保護上傳清單，與隨手上傳區同步"
          }
          onClick={() => changeReadOnly(!readOnly)}
        >
          <ShieldCheck size={16} />
          唯讀
        </button>
        <button
          disabled={blocked}
          title="從本機選取一或多個照片與影片檔案"
          onClick={() => staging.current()}
        >
          <FolderOpen size={16} />
          開啟檔案
        </button>
        <button
          disabled={blocked || !rows.length}
          title="只清除清單，保留本機及 Flickr 原檔"
          onClick={() => askClear("manual")}
        >
          全部清空
        </button>
      </div>
      <div className={"upload-drop" + (rows.length ? " compact" : "")}>
        <CloudUpload size={rows.length ? 24 : 54} strokeWidth={1.5} />
        <strong>將照片或影片拖曳到這裡</strong>
        {!rows.length && (
          <span>也可以按「開啟檔案」多選，選好後再開始上傳。</span>
        )}
      </div>
      {eligible.length > 0 && (
        <div className="upload-selection">
          <button
            disabled={blocked || selected.length === eligible.length}
            onClick={() => all(true)}
            title="選取全部待上傳檔案"
          >
            全選
          </button>
          <button
            disabled={blocked || !selected.length}
            onClick={() => all(false)}
            title="取消全部勾選，保留檔案清單"
          >
            取消全選
          </button>
          已選 {selected.length} / {eligible.length} 筆{" "}
          <small>Shift 連選或取消整段 · Control／Ctrl 切換單筆</small>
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
                    : p.error || "切換選取，Shift 點擊可選取或取消整段"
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
                    ? "已上傳"
                    : p.error
                      ? "未確認"
                      : sending.has(p.id)
                        ? "上傳中…"
                        : "待上傳"}
                </span>
              </button>
              <button
                title={"從本機清單移出 " + p.name}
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
              ? "正在同步並重建無相簿媒體索引…"
              : "影片處理可能需要一些時間。")}
          <button disabled={busy} title="返回圖庫查看無相簿媒體" onClick={open}>
            查看無相簿媒體
          </button>
        </div>
      )}
      <div className="upload-bottom">
        <div>
          <strong aria-live="polite">
            本次上傳 {eligible.length} 筆 ·{" "}
            {size(eligible.reduce((n, p) => n + p.size, 0))}　已上傳 {done} 筆
            {failed ? "　未確認 " + failed + " 筆" : ""}
          </strong>
          <small>
            全部待上傳檔案都會送出，不受勾選影響。若不想上傳，請先按 ×
            移出清單。
          </small>
          <small>
            <LockKeyhole size={13} />
            僅自己可見 · 不加入相簿 ·
            使用原檔，可能含定位資訊。上傳及同步會使用網路流量與 API 額度。
          </small>
        </div>
        <button
          disabled={blocked || !eligible.length}
          title="上傳全部待上傳檔案，完成後同步並重建索引"
          onClick={() => void start()}
        >
          <CloudUpload size={18} />
          {sending.size ? "上傳中…" : "開始上傳"}
        </button>
      </div>
    </div>
  );
}
