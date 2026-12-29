import { useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { mediaCounts } from "./albumAdmin";
import type { Photo } from "./reload";
import type { DeletionPlan } from "./basket";

export const TRASH = "@trash";
export type TrashItem = Photo & {
  originals: { id: string; title: string }[];
  added: number;
  token: string;
  held: boolean;
  first_seen?: string | null;
};
export type TrashPrompt =
  | { kind: "choose"; plan: DeletionPlan }
  | { kind: "restore" | "purge" | "empty" | "import"; items: TrashItem[] };
type Result = {
  items: TrashItem[];
  album?: string | null;
  legacy?: TrashItem[];
  staged: string[];
  deleted: string[];
  restored: Record<string, string[]>;
  affected: string[];
  deferred: number;
  error: string | null;
};
export function trashRequest(
  action: "list" | "open" | "stage" | "import" | "restore" | "purge" | "empty",
  progress: (s: string) => void,
  photos: Photo[] = [],
  confirmation = "",
) {
  const onProgress = new Channel<string>();
  onProgress.onmessage = progress;
  return invoke<Result>("trash_action", {
    action,
    onProgress,
    confirmation,
    targets: photos.map((p) => ({
      id: p.id,
      video: !!p.video,
      token: "token" in p ? p.token : null,
    })),
  });
}
function names(item: TrashItem) {
  return item.originals.map((a) => a.title || a.id).join("、") || "無原相簿";
}
export function TrashDetails({ item }: { item?: TrashItem }) {
  if (!item) return null;
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <p>
        {item.first_seen ? "首次讀取" : "移入於"}{" "}
        {new Date(item.added).toLocaleString()}
      </p>
      {item.first_seen && <p>依本機首次讀取的時間及版本排隊，最快隔天清理。</p>}
      <p>原相簿　{names(item)}</p>
      {item.held && (
        <p className="risk">已暫停自動刪除，請先核對 Flickr 現況。</p>
      )}
    </div>
  );
}
export function TrashMenu({
  point,
  close,
  empty,
  disabled,
}: {
  point: number[];
  close: () => void;
  empty: () => void;
  disabled: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.style.left =
      Math.max(4, Math.min(point[0], innerWidth - el.offsetWidth - 5)) + "px";
    el.style.top =
      Math.max(4, Math.min(point[1], innerHeight - el.offsetHeight - 5)) + "px";
  }, [point]);
  return (
    <dialog
      ref={ref}
      className="context album-menu"
      aria-label="管理待刪除相簿"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <button
        className="danger"
        disabled={disabled}
        onClick={empty}
        title="列出所有待刪除項目，確認後從 Flickr 永久刪除"
      >
        清空待刪除相簿
      </button>
    </dialog>
  );
}
export function TrashDialog({
  prompt,
  close,
  direct,
  commit,
}: {
  prompt: TrashPrompt;
  close: () => void;
  direct: (plan: DeletionPlan) => void;
  commit: (text: string) => void;
}) {
  const [text, edit] = useState("");
  const kind = prompt.kind;
  const rows = prompt.kind === "choose" ? prompt.plan.photos : prompt.items;
  const n = rows.length;
  const purge = kind === "purge" || kind === "empty";
  const importing = kind === "import";
  const phrase =
    (importing ? "移入" : kind === "empty" ? "清空" : "永久刪除") +
    " " +
    n +
    " 筆";
  const title = {
    choose: "刪除方式",
    import: "移入舊版清單",
    empty: "清空待刪除相簿",
    purge: "永久刪除選取項目",
    restore: "復原選取項目",
  }[kind];
  return (
    <Modal title={title} close={close}>
      <p>
        <strong>{mediaCounts(n, rows.filter((p) => p.video).length)}</strong>
        　共 {n} 筆
      </p>
      {kind === "choose" || importing ? (
        <>
          <p>
            {importing &&
              "這些是舊版留在本機的標記。確認前不會寫入 Flickr 或自動清理。"}
            移入後會加入 Flickr
            實體「待刪除相簿」，保留原檔、原相簿歸屬與可見權限。其他裝置也能在
            Flickr 看到有權瀏覽的項目。
          </p>
          <p className="risk">
            每天首次啟動並取得刪除權限後，永久刪除最早移入的最多 50 筆，不足 50
            筆全部刪除。其他裝置加入的項目從本機首次讀取起排隊，最快隔天清理。
          </p>
          <small>
            移入需讀取相簿、核對版本、加入並確認歸屬，約 {n * 4} 次 API
            請求另加相簿分頁。
          </small>
        </>
      ) : kind === "restore" ? (
        <p>
          補回缺少的原相簿歸屬，原相簿已不存在時會以原名稱重建。核實後才從
          Flickr「待刪除相簿」移出，保留原檔。
        </p>
      ) : (
        <p className="risk">
          {kind === "empty" ? "包括未選取及被篩選隱藏的所有項目。" : ""}將從
          Flickr
          圖庫和所有相簿永久刪除下列原檔，無法復原。若移入後檔案版本有變動，會停止刪除。
        </p>
      )}
      <ol
        style={{
          maxHeight: "24vh",
          overflow: "auto",
          paddingLeft: "2.4em",
          overflowWrap: "anywhere",
        }}
      >
        {rows.map((p, i) => (
          <li key={p.id}>
            {p.video ? "影片" : "照片"}　{p.title || "未命名"}　·　{p.id}
            {prompt.kind !== "choose" && (
              <small style={{ display: "block" }}>
                {prompt.items[i].first_seen ? "首次讀取 " : "移入 "}
                {new Date(prompt.items[i].added).toLocaleString()}　·　
                {names(prompt.items[i])}
                {prompt.items[i].held ? "　·　待核對" : ""}
              </small>
            )}
          </li>
        ))}
      </ol>
      {(purge || importing) && (
        <label>
          請輸入「{phrase}」確認
          <input
            placeholder={phrase}
            value={text}
            onChange={(e) => edit(e.target.value)}
            autoComplete="off"
          />
        </label>
      )}
      <div className="buttons">
        <button title="關閉並保留選片" onClick={close}>
          取消
        </button>
        {prompt.kind === "choose" && (
          <button
            title="進入 Flickr 永久刪除核對流程"
            className="danger"
            onClick={() => direct(prompt.plan)}
          >
            直接永久刪除…
          </button>
        )}
        <button
          className={purge ? "danger" : "cta"}
          disabled={!n || ((purge || importing) && text !== phrase)}
          title={
            purge
              ? "確認永久刪除原檔"
              : kind === "restore"
                ? "核對並補回原相簿"
                : "保留原相簿歸屬，加入 Flickr 待刪除相簿"
          }
          onClick={() => commit(text)}
        >
          {kind === "choose"
            ? "移入待刪除相簿"
            : kind === "restore"
              ? "復原"
              : title}
        </button>
      </div>
    </Modal>
  );
}
