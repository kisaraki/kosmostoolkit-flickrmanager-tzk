import { AlbumCover, type CoverProps } from "./albumCover";
import { Problem } from "./problem";
import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Image, Folder, LoaderCircle, Pencil, Trash2 } from "lucide-react";
import { Modal } from "./shared";
import {
  albumLabels,
  catalogChange,
  confirmationFor,
  mediaCounts,
  validName,
  type Album,
  type AlbumAction,
  type AlbumOutcome,
  type AlbumPreview,
  type CatalogChange,
} from "./albumAdmin";
import type { Access } from "./photoActions";
import "./albumMenu.css";

export type AlbumTarget = { album: Album; x: number; y: number };
type Props = CoverProps & {
  target: AlbumTarget;
  albums: Album[];
  access: Access;
  changeAccess: (access: Access) => Promise<void>;
  close: () => void;
  finish: (change: CatalogChange, preview: AlbumPreview | null) => void;
};
type Mode = "cover" | "rename" | "remove" | "purge" | "purgeAll";
export function AlbumMenu({
  target,
  albums,
  access,
  changeAccess,
  close,
  finish,
  ...cover
}: Props) {
  const { album, x, y } = target;
  const menu = useRef<HTMLDialogElement>(null);
  const [mode, choose] = useState<Mode | null>(null);
  const [name, rename] = useState(album.title);
  const [preview, show] = useState<AlbumPreview | null>(null);
  const [answer, typeAnswer] = useState("");
  const [busy, setBusy] = useState("");
  const [error, fail] = useState("");
  const [stopping, stop] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    const el = menu.current;
    if (!el) return;
    el.showModal();
    el.style.left =
      Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 5)) + "px";
    el.style.top =
      Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 5)) + "px";
  }, []);
  if (!mode)
    return (
      <dialog
        ref={menu}
        className="context album-menu"
        aria-label={"管理相簿 " + album.title}
        onCancel={close}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            const buttons = Array.from(
              e.currentTarget.querySelectorAll("button"),
            );
            buttons[
              (buttons.indexOf(document.activeElement as HTMLButtonElement) +
                (e.key === "ArrowUp" ? buttons.length - 1 : 1)) %
                buttons.length
            ].focus();
          }
        }}
      >
        <strong>{album.title}</strong>
        <button
          title="修改相簿名稱，保留照片標題"
          onClick={() => choose("rename")}
        >
          <Pencil size={14} />
          相簿更名
        </button>
        <button
          title="從相簿中選取一張照片作為 Flickr 封面"
          onClick={() => choose("cover")}
        >
          <Image size={14} />
          變更相簿封面
        </button>
        <button
          title="選擇只移除相簿，或同時永久刪除照片與影片"
          className="danger"
          onClick={() => choose("remove")}
        >
          <Trash2 size={14} />
          刪除相簿
        </button>
      </dialog>
    );
  if (mode === "cover")
    return (
      <AlbumCover
        {...cover}
        album={album}
        access={access}
        changeAccess={changeAccess}
        close={close}
      />
    );
  const purge = mode === "purge" || mode === "purgeAll";
  const editing = mode === "rename";
  const required = purge ? "delete" : "write";
  const allowed = purge ? access === "delete" : access !== "read";
  const canStop = purge && allowed;
  const typed = preview ? confirmationFor(preview) : "";
  const targetCount = preview
    ? preview.total + (preview.includeVideos ? preview.videos : 0)
    : 0;
  const batch = preview && preview.photos.length < targetCount;
  const summary =
    preview &&
    mediaCounts(
      preview.photos.length,
      preview.photos.filter((p) => p.video).length,
    );
  const shared = preview?.photos.filter((row) => row.others.length) ?? [];
  const names = new Map(albums.map((a) => [a.id, a.title]));
  const params = { id: album.id, expected: album.title };
  function discard() {
    if (preview) void invoke("discard_album_preview").catch(() => {});
    show(null);
    typeAnswer("");
    fail("");
  }
  function dismiss() {
    if (running.current) return;
    discard();
    close();
  }
  async function submit() {
    if (running.current) return;
    running.current = true;
    stop(false);
    fail("");
    let onProgress: Channel<string> | undefined;
    try {
      if (!allowed) {
        setBusy("請在瀏覽器完成 Flickr 授權…");
        await changeAccess(required);
        return;
      }
      if (editing && !validName(name, album.title)) return;
      if (purge && preview && (!typed || answer !== typed)) return;
      onProgress = new Channel<string>();
      onProgress.onmessage = setBusy;
      if (purge && !preview) {
        setBusy("讀取相簿與媒體清單…");
        show(
          await invoke<AlbumPreview>("preview_album_removal", {
            ...params,
            includeVideos: mode === "purgeAll",
            onProgress,
          }),
        );
        return;
      }
      const action: AlbumAction = editing
        ? { kind: "rename", title: name.trim() }
        : purge && preview
          ? { kind: "purge", token: preview.token, confirmation: answer }
          : { kind: "remove" };
      setBusy(
        editing
          ? "正在更名並核對相簿說明…"
          : purge
            ? "重新核對刪除範圍…"
            : "正在移除相簿並核實…",
      );
      let result: AlbumOutcome;
      try {
        result = await invoke<AlbumOutcome>("manage_album", {
          ...params,
          action,
          onProgress,
        });
      } catch (e) {
        result = {
          removed: false,
          renamed: null,
          deleted: [],
          error: String(e) + " 請核對 Flickr 狀態，勿重送。",
        };
      }
      finish(catalogChange(album, action, result), preview);
    } catch (e) {
      fail(String(e));
    } finally {
      if (onProgress) onProgress.onmessage = () => {};
      running.current = false;
      setBusy("");
    }
  }
  return (
    <Modal
      title={editing ? "相簿更名" : "刪除相簿"}
      close={dismiss}
      locked={!!busy}
    >
      <div className="album-editor">
        <div className="photo-identity">
          <Folder size={24} />
          <div>
            <strong>{album.title}</strong>
            <small>
              相簿 ID {album.id}　·　{preview?.total ?? album.count} 張照片
              {(preview?.videos ?? album.videos) != null
                ? "　·　" + (preview?.videos ?? album.videos) + " 部影片"
                : ""}
            </small>
          </div>
        </div>
        {editing ? (
          <>
            <label>
              新相簿名稱
              <input
                autoFocus
                value={name}
                disabled={!!busy}
                onFocus={(e) => e.target.select()}
                onChange={(e) => rename(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    allowed
                  )
                    void submit();
                }}
              />
            </label>
            <small>
              保留相簿說明、封面及照片歸屬。名稱須為 1 至 255 個字元。
            </small>
          </>
        ) : (
          <>
            <fieldset disabled={!!busy}>
              <legend>刪除範圍</legend>
              {(["remove", "purge", "purgeAll"] as const).map((key) => (
                <label key={key} className="consent">
                  <input
                    type="radio"
                    name="removal"
                    checked={mode === key}
                    onChange={() => {
                      discard();
                      choose(key);
                    }}
                  />
                  <span>
                    {key === "remove"
                      ? "僅移除相簿"
                      : key === "purge"
                        ? "同時刪除照片"
                        : "同時刪除照片與影片"}
                    <small>
                      {key === "remove"
                        ? "保留 Flickr 圖庫與其他相簿中的所有照片和影片。"
                        : key === "purge"
                          ? "永久刪除照片，影片仍留在 Flickr 圖庫。"
                          : "永久刪除相簿內的所有照片和影片，其他相簿也會失去相同項目。"}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            {purge && !preview && (
              <p className="risk">
                涵蓋整本相簿，不受日期或畫面選取範圍限制。先核對清單，此步驟不會刪除原檔。每筆約需
                2 次查詢，確認後另需約 4 次請求。額度不足時會分批。
              </p>
            )}
            {purge && preview && (
              <>
                <p className="risk">
                  {batch
                    ? "本批永久刪除 " +
                      summary +
                      "（共 " +
                      targetCount +
                      " 筆），保留相簿。其餘項目需另行核對。"
                    : "將移除相簿並永久刪除 " + summary + "。"}
                  {!preview.includeVideos &&
                    preview.videos > 0 &&
                    "影片仍保留在圖庫。"}
                  其中 {shared.length} 筆也在其他相簿。永久刪除後無法復原。
                </p>
                <details className="manifest" open={shared.length > 0}>
                  <summary>
                    本批清單及受影響的其他相簿（{preview.photos.length} 筆）
                  </summary>
                  <div>
                    {[
                      ...shared,
                      ...preview.photos.filter((p) => !p.others.length),
                    ].map((p) => (
                      <p key={p.id}>
                        {p.video ? "影片" : "照片"} · {p.title || "未命名"} ·{" "}
                        {p.id}
                        {p.others.length > 0 && (
                          <small>
                            同時從{" "}
                            {albumLabels(p.others, names)
                              .map(
                                ({ id, title }) =>
                                  "「" + title + "」(" + id + ")",
                              )
                              .join("、")}{" "}
                            刪除
                          </small>
                        )}
                      </p>
                    ))}
                  </div>
                </details>
                <label>
                  輸入「{typed}」確認永久刪除
                  <input
                    autoComplete="off"
                    disabled={!!busy}
                    value={answer}
                    onChange={(e) => typeAnswer(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        {error && (
          <p className="bad" role="alert">
            <Problem reason={error} />
          </p>
        )}
        {busy && (
          <p className="album-work" role="status">
            <LoaderCircle className="spin" size={14} />
            {stopping ? "正在停止，等待目前請求完成…" : busy}
          </p>
        )}
        <div className="buttons">
          {busy && canStop ? (
            <button
              title="停止處理後面的照片，已完成的操作不會撤銷"
              disabled={stopping}
              onClick={() => {
                stop(true);
                void invoke("stop_album_work").catch((e) => {
                  stop(false);
                  fail(String(e));
                });
              }}
            >
              停止後續處理
            </button>
          ) : (
            <button
              title="取消此步驟並返回"
              disabled={!!busy}
              onClick={dismiss}
            >
              取消
            </button>
          )}
          <button
            title={
              !allowed
                ? "重新授權以繼續操作"
                : editing
                  ? "儲存新的相簿名稱"
                  : purge
                    ? "核對刪除範圍，永久刪除無法復原"
                    : "移除整本相簿，保留照片"
            }
            className={
              allowed && (mode === "remove" || preview) ? "delete-final" : "cta"
            }
            disabled={
              !!busy ||
              (allowed &&
                (editing
                  ? !validName(name, album.title)
                  : purge && !!preview && answer !== typed))
            }
            onClick={() => void submit()}
          >
            {!allowed
              ? purge
                ? "切換為管理與刪除"
                : "切換為編輯與管理"
              : editing
                ? "確認更名"
                : !purge
                  ? "確認僅移除相簿"
                  : !preview
                    ? mode === "purgeAll"
                      ? "核對照片與影片清單"
                      : "核對照片清單"
                    : batch
                      ? "永久刪除本批項目"
                      : mode === "purgeAll"
                        ? "永久刪除相簿與全部媒體"
                        : "永久刪除相簿與照片"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
