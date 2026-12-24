import { info as cachedInfo } from "./localCache";
import { CachedImage } from "./cachedImage";
import { Problem } from "./problem";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Download,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  LoaderCircle,
  Image,
} from "lucide-react";
import { Modal } from "./shared";
import {
  type Access,
  type Fields,
  type PhotoAction,
  changes,
  permitted,
  actionNames,
  tags,
  confirmText,
} from "./photoActions";
import "./photoEditor.css";

type Photo = { id: string; title: string; thumb: string; date: string };
type Info = Photo & { revision: string; format: string };
type Preview = { fields: Fields; bytes: number; token: string };
type Saved = { path: string; bytes: number; fields: Fields };
export type Update =
  | { kind: "delete" }
  | { kind: "rename"; title: string }
  | { kind: "exif"; info: Info };
type Props = {
  position?: string;
  skip?: () => void;
  photo: Photo;
  op: PhotoAction;
  access: Access;
  changeAccess: (access: Access) => Promise<void>;
  close: () => void;
  finish: (result: Update) => void;
  uncertainWrite: (error: string) => void;
};
function size(bytes: number) {
  return (
    (bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 }) +
    " MiB"
  );
}
export function PhotoEditor({
  position,
  skip,
  photo,
  op,
  access,
  changeAccess,
  close,
  finish,
  uncertainWrite,
}: Props) {
  const { id } = photo;
  const [info, setInfo] = useState<Info>();
  const [busy, setBusy] = useState("核對照片與擁有者…");
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [answer, setAnswer] = useState("");
  const [preview, prepare] = useState<Preview>();
  const [fields, edit] = useState<Fields>({});
  const [saved, store] = useState<Saved>();
  const [uncertain, lock] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    let active = true;
    (op === "delete"
      ? invoke<Info>("photo_info", { id })
      : cachedInfo<Info>(id)
    )
      .then((data) => {
        if (active) {
          setInfo(data);
          setTitle(data.title);
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setBusy("");
      });
    return () => {
      active = false;
    };
  }, [id, op]);
  useEffect(() => {
    const token = preview?.token;
    return () => {
      if (token) void invoke("discard_exif", { id, token }).catch(() => {});
    };
  }, [id, preview?.token]);
  function cancel() {
    if (!running.current) close();
  }
  async function run(label: string, fn: () => Promise<void>, remote = false) {
    if (running.current || busy || uncertain) return;
    running.current = true;
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
      if (remote) {
        lock(true);
        uncertainWrite(String(e));
      }
    } finally {
      running.current = false;
      setBusy("");
    }
  }
  const expected = confirmText(id, op === "delete" ? "delete" : "replace");
  const revision = info?.revision;
  const token = preview?.token;
  const delta = changes(preview?.fields ?? {}, fields);
  const supported = !!info && ["jpg", "jpeg", "png"].includes(info.format);
  const confirmation = (
    <label>
      請輸入「{expected}」確認
      <input
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder={expected}
      />
    </label>
  );
  const permission = (next: Access) => (
    <>
      <p>
        此操作需要{next === "delete" ? "刪除" : "編輯"}權限。請在 Flickr
        使用目前帳號重新授權，授權後仍需確認操作。
      </p>
      <div className="buttons">
        <button title="返回並保留雲端原檔" onClick={cancel}>
          {saved ? "只保留本機副本" : "取消"}
        </button>
        <button
          title="重新授權以執行此操作"
          onClick={() => run("請在瀏覽器完成授權…", () => changeAccess(next))}
        >
          <ShieldCheck size={14} />
          切換為{next === "delete" ? "刪除" : "編輯"}權限
        </button>
      </div>
    </>
  );
  return (
    <Modal title={actionNames[op]} close={cancel} locked={!!busy && !!info}>
      <div className="photo-editor">
        <div className="photo-identity">
          {photo.thumb ? (
            <CachedImage alt="" src={photo.thumb} />
          ) : (
            <Image size={24} />
          )}
          <div>
            <strong>{(info?.title ?? photo.title) || "未命名"}</strong>
            <small>
              Flickr ID　{id}　·　
              {position ? "膠片批次作業區 " + position : "僅此一張"}
            </small>
            <small>
              {info?.date || photo.date || "拍攝時間未知"}
              {info?.format ? " · " + info.format.toUpperCase() : ""}
            </small>
          </div>
        </div>
        {skip && (
          <button
            title="跳至下一張，這張不會上傳"
            disabled={!!busy}
            onClick={skip}
          >
            {saved ? "保留本機副本並處理下一張" : "略過此張"}
          </button>
        )}
        {info && (
          <fieldset disabled={!!busy || uncertain}>
            {!permitted(access, op) ? (
              permission(op === "delete" ? "delete" : "write")
            ) : op === "rename" ? (
              <>
                <label>
                  新標題
                  <input
                    aria-label="新標題"
                    autoFocus
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <small>
                  更改 Flickr 照片標題。原始檔名、照片說明和 EXIF 都會保留。
                </small>
                <div className="buttons">
                  <button title="取消此步驟並返回" onClick={cancel}>
                    取消
                  </button>
                  <button
                    title="更新 Flickr 標題，保留原檔與說明"
                    className="cta"
                    disabled={
                      !title.trim() ||
                      title.trim() === info.title ||
                      Array.from(title.trim()).length > 255
                    }
                    onClick={() =>
                      run(
                        "正在更名…",
                        async () => {
                          const result = await invoke<string>("rename_photo", {
                            id,
                            revision,
                            title: title.trim(),
                          });
                          finish({ kind: "rename", title: result });
                        },
                        true,
                      )
                    }
                  >
                    儲存標題
                  </button>
                </div>
              </>
            ) : op === "delete" ? (
              <>
                <p className="risk">
                  將從 Flickr
                  帳號及所有相簿永久刪除這張照片。此操作無法復原。若只想從目前相簿移除，請取消並選「解除相簿」。
                </p>
                {confirmation}
                <div className="buttons">
                  <button title="取消此步驟並返回" onClick={cancel}>
                    取消
                  </button>
                  <button
                    title="永久從 Flickr 和所有相簿刪除，無法復原"
                    className="delete-final"
                    disabled={answer !== expected}
                    onClick={() =>
                      run(
                        "正在刪除，請勿關閉程式…",
                        async () => {
                          await invoke("delete_media", {
                            video: false,
                            id,
                            revision,
                            confirmation: answer,
                          });
                          finish({ kind: "delete" });
                        },
                        true,
                      )
                    }
                  >
                    <Trash2 size={14} />
                    永久刪除這張照片
                  </button>
                </div>
              </>
            ) : !preview ? (
              <>
                {supported ? (
                  <>
                    <p>
                      編輯 EXIF 需要下載這張照片的原檔，最多 200
                      MiB。瀏覽縮圖不會下載原檔。
                    </p>
                    <small>
                      先儲存原檔備份與修改版，再決定是否傳回
                      Flickr。原檔可能含位置等私人資訊。
                    </small>
                  </>
                ) : (
                  <p>此照片沒有可編輯的 JPEG 或 PNG 原檔。無法以縮圖代替。</p>
                )}
                <div className="buttons">
                  <button title="取消此步驟並返回" onClick={cancel}>
                    取消
                  </button>
                  <button
                    title="下載完整原檔以讀取 EXIF，會消耗傳輸流量"
                    className="cta"
                    disabled={!supported}
                    onClick={() =>
                      run("下載原檔並讀取 EXIF…", async () => {
                        const data = await invoke<Preview>("download_exif", {
                          id,
                          revision,
                        });
                        prepare(data);
                        edit(data.fields);
                      })
                    }
                  >
                    <Download size={14} />
                    下載原檔以編輯
                  </button>
                </div>
              </>
            ) : !saved ? (
              <>
                <p>
                  原檔 {size(preview.bytes)}　·　清空欄位會移除該 EXIF 標籤。
                </p>
                <div className="exif-fields">
                  {tags.map(([key, label, hint]) => (
                    <label
                      key={key}
                      className={Object.hasOwn(delta, key) ? "changed" : ""}
                    >
                      {label}
                      <input
                        aria-label={label}
                        value={fields[key] ?? ""}
                        placeholder={hint}
                        onChange={(e) =>
                          edit({ ...fields, [key]: e.target.value })
                        }
                      />
                    </label>
                  ))}
                </div>
                <small>
                  拍攝時間請使用 YYYY:MM:DD HH:mm:ss。儲存在系統圖片資料夾的
                  FlickrManager 子目錄，尚不會上傳。
                </small>
                <div className="buttons">
                  <button title="取消此步驟並返回" onClick={cancel}>
                    取消
                  </button>
                  <button
                    title="捨棄本次編輯，恢復下載時的欄位值"
                    onClick={() => edit(preview.fields)}
                  >
                    還原欄位
                  </button>
                  <button
                    title="另存原檔及修改版，不覆蓋 Flickr"
                    className="cta"
                    disabled={!Object.keys(delta).length}
                    onClick={() =>
                      run("正在驗證影像並儲存本機副本…", async () => {
                        store(
                          await invoke<Saved>("save_exif", {
                            id,
                            token,
                            changes: delta,
                          }),
                        );
                      })
                    }
                  >
                    <Save size={14} />
                    儲存本機副本
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>已儲存原檔備份和修改版，影像資料核對一致。</p>
                <small className="backup-path">{saved.path}</small>
                <dl className="exif-review">
                  {tags
                    .filter(([k]) => Object.hasOwn(delta, k))
                    .map(([k, label]) => (
                      <div key={k}>
                        <dt>{label}</dt>
                        <dd>
                          {preview.fields[k] || "未設定"} →{" "}
                          {saved.fields[k] || "已清除"}
                        </dd>
                      </div>
                    ))}
                </dl>
                <p className="risk">
                  替換會上傳 {size(saved.bytes)} 完整檔案，覆蓋 Flickr
                  原檔。其餘 EXIF
                  可能包含位置資訊，直接圖片網址也可能改變。Flickr
                  顯示的拍攝時間可能與檔案不同。
                </p>
                {access === "read" ? (
                  permission("write")
                ) : (
                  <>
                    {confirmation}
                    <div className="buttons">
                      <button
                        title="保留電腦上的修改版，不上傳"
                        onClick={cancel}
                      >
                        只保留本機副本
                      </button>
                      <button
                        title="上傳完整檔案並覆蓋雲端原檔，請先備份"
                        disabled={answer !== expected}
                        className="danger"
                        onClick={() =>
                          run(
                            "上傳並核對 Flickr 原檔版本，請勿關閉程式…",
                            async () => {
                              const result = await invoke<Info>(
                                "replace_photo",
                                { id, token, confirmation: answer },
                              );
                              finish({ kind: "exif", info: result });
                            },
                            true,
                          )
                        }
                      >
                        <Upload size={14} />
                        替換 Flickr 原檔
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </fieldset>
        )}
        {busy && (
          <p role="status" className="edit-busy">
            <LoaderCircle className="spin" size={16} />
            {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
            {uncertain ? " 請關閉後使用「核對同步」，勿重送變更。" : ""}
          </p>
        )}
        {(uncertain || (!info && error)) && (
          <div className="buttons">
            <button title="關閉此視窗" onClick={cancel}>
              關閉
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
