import { syncMembership } from "./localCache";
import { Problem } from "./problem";
import { albumLabels } from "./albumAdmin";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { photoId, comparison } from "./sync";

type Photo = { id: string; title: string; date: string };
type Result = {
  account: string;
  info: (Photo & { thumb: string }) | null;
  albums: string[] | null;
  warning: string | null;
};
export function SyncDialog({
  initial,
  photos,
  albums,
  close,
}: {
  initial: string;
  photos: Photo[];
  albums: { id: string; title: string }[];
  close: () => void;
}) {
  const [value, setValue] = useState(initial);
  const id = photoId(value);
  const [result, show] = useState<(Result & { time: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const local = photos.find((p) => p.id === id);
  async function check() {
    if (!id || busy) return;
    setBusy(true);
    fail("");
    show(null);
    try {
      const data = await invoke<Result>("check_sync", { id });
      syncMembership(id, data.albums);
      show({ ...data, time: new Date().toLocaleString("zh-TW") });
    } catch (e) {
      fail("無法核對，請勿重送變更。" + String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="核對同步" close={close} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label>
          Flickr 照片 ID 或分享網址
          <input
            autoFocus
            disabled={busy}
            value={value}
            placeholder="輸入數字 ID、flickr.com 或 flic.kr/p/…"
            onChange={(e) => {
              setValue(e.target.value);
              show(null);
              fail("");
            }}
          />
        </label>
        <small>
          唯讀查詢 1 至 2 次，不會重送操作。手機請比對同一帳號及照片 ID。
        </small>
        {value.trim() && !id && (
          <p className="bad">
            請輸入數字 ID、完整照片網址或 flic.kr/p/ 短網址。
          </p>
        )}
        {result && (
          <section role="status">
            <h3>
              {result.info ? "Flickr 仍有此照片" : "Flickr 查無照片"} · {id}
            </h3>
            <small>
              帳號 {result.account}　·　{result.time}
            </small>
            <p>
              <strong>{comparison(local, result.info)}</strong>
            </p>
            {local && (
              <p>
                桌面清單　{local.title || "未命名"}
                <br />
                {local.date || "拍攝時間未知"}
              </p>
            )}
            {result.info && (
              <p>
                Flickr　{result.info.title || "未命名"}
                <br />
                {result.info.date || "拍攝時間未知"}
              </p>
            )}
            {result.albums && (
              <>
                <h3>Flickr 相簿歸屬 · {result.albums.length}</h3>
                <p>
                  {albumLabels(
                    result.albums,
                    new Map(albums.map((a) => [a.id, a.title])),
                  )
                    .map(({ id, title }) => title + "（" + id + "）")
                    .join("\n") || "未加入相簿"}
                </p>
                <small>相簿名稱取自桌面清單，請以相簿 ID 為準。</small>
              </>
            )}
            {result.warning && (
              <p className="bad">相簿尚未核實。{result.warning}</p>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
          </p>
        )}
        <div className="buttons">
          {result?.info && (
            <button
              title="前往 Flickr 查看這張照片"
              type="button"
              disabled={busy}
              onClick={() =>
                void invoke("view_photo", { id }).catch((e) => fail(String(e)))
              }
            >
              開啟 Flickr
            </button>
          )}
          <button
            title="唯讀比對 Flickr 最新資料，不重送變更"
            type="submit"
            disabled={!id || busy}
            className="cta"
          >
            {busy ? "正在核對…" : result ? "重新查詢" : "查詢 Flickr"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
