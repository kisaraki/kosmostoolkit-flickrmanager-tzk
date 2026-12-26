import {
  info as cachedInfo,
  syncMembership,
  markUncertain,
} from "./localCache";
import { Problem } from "./problem";
import { useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import type { Photo } from "./reload";
import { confirmText, type Access } from "./photoActions";
import { validName, mediaCounts } from "./albumAdmin";
import { numbered, type DeletionPlan } from "./basket";
export type BatchResult = {
  deleted: Set<string>;
  renamed: Map<string, string>;
  error: string;
};
type Row = {
  video: boolean;
  id: string;
  title: string;
  revision: string;
  albums?: string[];
};
function deleteText(id: string, video: boolean) {
  return video ? "刪除影片 " + id : confirmText(id, "delete");
}
export function BatchPhotos({
  photos: items,
  plan,
  label,
  op,
  access,
  changeAccess,
  close,
  finish,
  used,
}: {
  photos: Photo[];
  plan?: DeletionPlan;
  label: (id: string) => string;
  op: "delete" | "rename";
  access: Access;
  changeAccess: (scope: Access) => Promise<void>;
  close: () => void;
  finish: (r: BatchResult) => void;
  used: number;
}) {
  const deleting = op === "delete";
  const mixed = !!plan?.videos && plan.videos < items.length;
  const [includeVideos, include] = useState(false);
  const skipVideos = mixed && !includeVideos;
  const photos = useMemo(
    () => (skipVideos ? items.filter((p) => !p.video) : items),
    [skipVideos, items],
  );
  const count = photos.length;
  const videos = skipVideos ? 0 : (plan?.videos ?? 0);
  const summary = mediaCounts(count, videos);
  const [rows, show] = useState<Row[]>([]);
  const [prefix, setPrefix] = useState("");
  const [answer, type] = useState("");
  const [busy, status] = useState("");
  const [error, fail] = useState("");
  const running = useRef(false),
    stop = useRef(false);
  const allowed = deleting ? access === "delete" : access !== "read";
  const expected =
    count === 1
      ? deleteText(photos[0].id, !!photos[0].video)
      : "刪除 " + summary;
  const ready = count > 0 && rows.length === count;
  const valid = deleting
    ? answer === expected
    : prefix.trim() !== "" && validName(numbered(prefix, count - 1, count), "");
  const estimate = (deleting ? 5 : 4) * count + 2;
  async function submit() {
    if (
      running.current ||
      !count ||
      (allowed && !ready && used + estimate > 3000)
    )
      return;
    running.current = true;
    stop.current = false;
    fail("");
    try {
      if (!allowed) {
        status("請在瀏覽器完成授權…");
        await changeAccess(deleting ? "delete" : "write");
        return;
      }
      if (!ready) {
        const next: Row[] = [];
        for (const p of photos) {
          if (stop.current) return;
          status("核對項目版本 · " + (next.length + 1) + " / " + count);
          if (deleting) {
            const row = await invoke<{
              info: Row | null;
              albums: string[] | null;
              warning?: string;
            }>("check_sync", { id: p.id });
            if (
              !row.info ||
              row.info.id !== p.id ||
              row.info.video !== !!p.video ||
              !row.info.revision ||
              !Array.isArray(row.albums)
            )
              throw Error(
                "無法核對項目 " +
                  p.id +
                  " 的類型、版本或歸屬，尚未刪除任何項目。" +
                  (row.warning ?? ""),
              );
            syncMembership(p.id, row.albums);
            next.push({ ...row.info, albums: row.albums });
          } else next.push(await cachedInfo<Row>(p.id));
        }
        if (!stop.current) show(next);
        return;
      }
      if (!valid) return;
      const result: BatchResult = {
        deleted: new Set(),
        renamed: new Map(),
        error: "",
      };
      let rowId = "";
      try {
        for (const [i, row] of rows.entries()) {
          if (stop.current) {
            result.error = "已停止後續處理。";
            break;
          }
          const { id, revision } = row;
          rowId = id;
          status(
            (deleting ? "正在永久刪除" : "正在更名") +
              "並核實 · " +
              (i + 1) +
              " / " +
              count,
          );
          if (deleting) {
            await invoke("delete_media", {
              video: row.video,
              id,
              revision,
              confirmation: deleteText(id, row.video),
            });
            result.deleted.add(id);
          } else {
            const title = numbered(prefix, i, count);
            if (title !== row.title)
              result.renamed.set(
                id,
                await invoke<string>("rename_photo", { id, revision, title }),
              );
          }
        }
      } catch (e) {
        if (deleting && rowId) markUncertain(new Set([rowId]));
        result.error =
          "項目 " +
          rowId +
          " 未核實。" +
          String(e) +
          " 已停止，請先核對，勿重送。";
      }
      finish(result);
    } catch (e) {
      fail(String(e));
    } finally {
      running.current = false;
      status("");
    }
  }
  return (
    <Modal
      title={
        "膠片批次作業區 · " +
        (deleting ? "刪除 · " + summary : "照片更名 · " + count + " 張")
      }
      close={close}
      locked={!!busy}
    >
      <div className="photo-editor">
        {mixed && plan && (
          <label className="consent">
            <input
              type="checkbox"
              checked={includeVideos}
              disabled={!!busy}
              onChange={(e) => {
                include(e.target.checked);
                show([]);
                type("");
                fail("");
              }}
            />
            一併永久刪除 {plan.videos} 部影片
          </label>
        )}
        <p className={deleting ? "risk" : ""}>
          {deleting
            ? (plan?.limited
                ? "只處理膠片連選範圍，範圍外的選片會保留。"
                : "處理整個作業區，包含目前畫面外的選片。") +
              (skipVideos && plan
                ? "略過 " + plan.videos + " 部影片，保留在作業區。"
                : "") +
              "確認後將從 Flickr 圖庫與所有相簿永久刪除以下 " +
              summary +
              "，無法復原。"
            : "依加入作業區的順序加上編號。只修改 Flickr 標題，保留原檔及說明。"}
        </p>
        {!deleting && (
          <label>
            標題前綴
            <input
              value={prefix}
              disabled={!!busy}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="例如 台北街景"
            />
          </label>
        )}
        <details className="manifest" open>
          <summary>{ready ? "已讀取 Flickr 版本" : "本次作業範圍"}</summary>
          <div>
            {(ready ? rows : photos).map((p, i) => (
              <span key={p.id}>
                {deleting && (p.video ? "影片 · " : "照片 · ")}
                {p.title || "未命名"} · {p.id}
                {plan &&
                  " · 選自「" + label(plan.origins.get(p.id) ?? "") + "」"}
                {deleting
                  ? "albums" in p
                    ? " · " + p.albums?.length + " 本相簿"
                    : ""
                  : prefix.trim()
                    ? " → " + numbered(prefix, i, count)
                    : ""}
              </span>
            ))}
          </div>
        </details>
        {ready && deleting && (
          <label>
            輸入「{expected}」確認永久刪除
            <input
              placeholder={expected}
              value={answer}
              disabled={!!busy}
              onChange={(e) => type(e.target.value)}
              autoComplete="off"
            />
            {answer && !valid && (
              <small role="status">請完整輸入「{expected}」，包含空格。</small>
            )}
          </label>
        )}
        {!ready && (
          <p>
            預計至少 {estimate} 次 API 請求，含版本核對與變更。
            {used + estimate > 3000
              ? deleting
                ? "剩餘額度不足。請稍後再試，或取消後在膠片上用 Shift 連選較小範圍。目前最多可核對並刪除 " +
                  Math.max(0, Math.floor((3000 - used - 2) / 5)) +
                  " 筆。"
                : "剩餘額度不足，請縮小範圍或稍後再試。"
              : ""}
          </p>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
          </p>
        )}
        <div className="buttons">
          {busy ? (
            <button
              title="停止處理後面的項目，已完成的操作不會撤銷"
              onClick={() => {
                stop.current = true;
              }}
            >
              停止後續處理
            </button>
          ) : (
            <button title="取消此步驟並返回" onClick={close}>
              取消
            </button>
          )}
          <button
            title={
              !allowed
                ? "重新授權以繼續"
                : !ready
                  ? "讀取雲端版本，尚不變更照片"
                  : deleting
                    ? "永久刪除清單內的項目，無法復原"
                    : "依作業區順序更新 Flickr 標題"
            }
            className={deleting && ready ? "delete-final" : "cta"}
            disabled={
              !!busy || (allowed && (!ready ? used + estimate > 3000 : !valid))
            }
            onClick={() => void submit()}
          >
            {!allowed
              ? "切換權限"
              : !ready
                ? videos
                  ? "核對媒體清單"
                  : "核對照片清單"
                : deleting
                  ? plan?.limited
                    ? "永久刪除連選的 " + summary
                    : videos
                      ? "永久刪除 " + summary
                      : "永久刪除作業區照片"
                  : "確認批次更名"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
