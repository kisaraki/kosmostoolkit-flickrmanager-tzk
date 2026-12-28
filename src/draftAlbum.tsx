import { Problem } from "./problem";
import { useState } from "react";
import { Modal } from "./shared";
import { validName, type Album } from "./albumAdmin";

export function DraftAlbum({
  draft,
  shared,
  close,
  save,
  publish,
  count,
  canWrite,
}: {
  draft: Album | "new";
  shared: boolean;
  close: () => void;
  save: (album: Album | null) => Promise<void>;
  publish: () => void;
  count: number;
  canWrite: boolean;
}) {
  const creating = draft === "new";
  const old = creating ? "" : draft.title;
  const [name, setName] = useState(old);
  const [removing, remove] = useState(false);
  const [error, fail] = useState("");
  const ok = validName(name, old);
  const [saving, setSaving] = useState(false);
  const place = shared ? "共用" : "本機";
  async function submit() {
    if (saving) return;
    setSaving(true);
    try {
      if (removing) await save(null);
      else if (ok)
        await save({
          id: creating
            ? "@local-" + crypto.getRandomValues(new Uint32Array(4)).join("-")
            : draft.id,
          title: name.trim(),
          count: 0,
          videos: 0,
        });
    } catch (e) {
      fail(String(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      title={
        creating
          ? "新增空相簿"
          : removing
            ? "移除" + place + "空相簿"
            : place + "空相簿"
      }
      locked={saving}
      close={close}
    >
      {removing ? (
        <p>
          移除{place}空相簿「{old}」？Flickr 圖庫與作業區的照片會保留。
        </p>
      ) : (
        <>
          <label>
            相簿名稱
            <input
              maxLength={255}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
              }}
            />
          </label>
          <p>
            Flickr 需要至少一張照片。
            {shared
              ? "空相簿會透過共用資料夾同步。請避免兩台同時發佈。"
              : "空相簿只儲存在這台電腦的目前帳號下。"}
            加入作業區照片並確認封面後才會建立雲端相簿。
          </p>
          {!creating && (
            <button
              title="選擇封面並在 Flickr 建立相簿"
              disabled={saving || name !== old || !count || !canWrite}
              onClick={publish}
            >
              {!count
                ? "請先將照片加入膠片批次作業區"
                : !canWrite
                  ? "請先切換為編輯權限"
                  : "加入作業區 " + count + " 張照片並選擇封面"}
            </button>
          )}
        </>
      )}
      {error && (
        <p className="bad">
          <Problem reason={error} />
        </p>
      )}
      <div className="buttons">
        {!creating && !removing && (
          <button
            title={"只移除" + place + "空相簿"}
            disabled={saving}
            className="danger"
            onClick={() => remove(true)}
          >
            移除空相簿
          </button>
        )}
        <button disabled={saving} title="取消此步驟並返回" onClick={close}>
          取消
        </button>
        <button
          title={
            removing ? "移除" + place + "相簿名稱" : "儲存" + place + "相簿名稱"
          }
          className={removing ? "danger" : "cta"}
          disabled={saving || (!removing && !ok)}
          onClick={submit}
        >
          {removing
            ? "確認移除"
            : creating
              ? "建立" + place + "空相簿"
              : "相簿更名"}
        </button>
      </div>
    </Modal>
  );
}
