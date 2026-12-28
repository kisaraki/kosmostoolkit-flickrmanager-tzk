import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Album } from "./albumAdmin";
import type { TrashItem } from "./trash";
import { Modal } from "./shared";

export type Share = {
  folder: string;
  cloud: boolean;
  drafts: Pick<Album, "id" | "title">[];
};
export type Snapshot = { sharing: Share | null; items: TrashItem[] };

export function VirtualFolders({
  share,
  account,
  drafts,
  count,
  close,
  apply,
  offline,
  logout,
}: {
  share: Share | null;
  account: string;
  drafts: Album[];
  count: number;
  close: () => void;
  apply: (result: Snapshot) => void;
  offline: string;
  logout: () => Promise<void>;
}) {
  const [cloud, setCloud] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  async function run(op: "attach" | "stop" | "read" | "logout") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (op === "logout") {
        await logout();
        return;
      }
      const result =
        op === "read"
          ? await invoke<Snapshot>("read_shared")
          : await invoke<Snapshot | null>("share_folder", {
              owner: account,
              enable: op === "attach",
              cloud,
              drafts: op === "attach" ? drafts : [],
            });
      if (result) {
        apply(result);
        close();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="虛擬相簿同步" close={close} locked={busy || !!offline}>
      <p>Flickr 帳號　{account}</p>
      {share ? (
        <>
          <p>
            {share.cloud ? "雲端硬碟" : "網路資料夾"}　
            <span style={{ overflowWrap: "anywhere" }}>{share.folder}</span>
          </p>
          {offline ? (
            <p className="bad">
              共用資料夾無法讀取，已暫停清理。請檢查連線後重試。
              <br />
              {offline}
            </p>
          ) : (
            <p>
              共用空相簿 {drafts.length} 本，待刪除 {count} 筆。回到視窗或每 30
              秒自動檢查。雲端硬碟需等待檔案同步。
            </p>
          )}
          <p className="risk">
            {share.cloud
              ? "雲端模式停用每日自動清理。手動永久刪除或發佈空相簿前，請等兩台同步完成，並避免同時操作。"
              : "網路模式共用每日最多 50 筆的清理紀錄。切換至含刪除權限時可能執行今日清理。"}
          </p>
          {confirm && (
            <p>
              停止後，本機改用空白清單。共用資料及其他電腦的清理排程仍會保留。若要取消待刪除標記，請先復原。
            </p>
          )}
        </>
      ) : (
        <>
          <p>
            兩台請登入同一帳號，各自選擇指向同一個私人資料夾的路徑與相同模式。會合併本機{" "}
            {drafts.length} 本空相簿及 {count} 筆待刪除項目。
          </p>
          <label>
            共用方式
            <select
              value={cloud ? "cloud" : "network"}
              disabled={busy}
              onChange={(e) => setCloud(e.target.value === "cloud")}
            >
              <option value="cloud">
                雲端硬碟（iCloud、OneDrive、Dropbox）
              </option>
              <option value="network">即時網路資料夾（NAS、SMB）</option>
            </select>
          </label>
          <p className="risk">
            {cloud
              ? "請讓資料夾在兩台電腦上保持可離線使用。每日自動清理會停用，永久刪除前請等兩台同步完成。"
              : "僅適用支援檔案鎖的即時共用資料夾。兩台每天合計自動永久刪除最多 50 筆。請勿用於雲端硬碟副本。"}
          </p>
          <p>
            資料夾內含帳號識別碼、相簿名稱、媒體資料與縮圖網址。僅選擇可信任且無其他人能修改的資料夾。選定後立即啟用。
          </p>
        </>
      )}
      <small>
        「待處理照片」依 Flickr
        歸屬重新計算。原檔、登入權杖、金鑰和作業區選片不會寫入共用資料夾。
      </small>
      {error && <p className="bad">{error}</p>}
      <div className="buttons">
        {offline ? (
          <button
            disabled={busy}
            title="中斷連線並保留共用設定"
            onClick={() => run("logout")}
          >
            登出
          </button>
        ) : (
          <button disabled={busy} title="返回圖庫" onClick={close}>
            取消
          </button>
        )}
        {share && (
          <button
            disabled={busy}
            title="本機停止使用這個資料夾，保留共用紀錄"
            onClick={() => (confirm ? run("stop") : setConfirm(true))}
          >
            {confirm ? "確認停止共用" : "停止共用"}
          </button>
        )}
        <button
          className="cta"
          disabled={busy}
          title={
            share
              ? "立即重讀共用紀錄，保留 Flickr 原檔"
              : "選擇既有資料夾，合併本機清單並開始同步"
          }
          onClick={() => run(share ? "read" : "attach")}
        >
          {busy ? "處理中…" : share ? "立即同步" : "選擇資料夾並啟用"}
        </button>
      </div>
    </Modal>
  );
}
