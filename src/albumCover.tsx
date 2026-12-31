import { useEffect, useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CachedImage } from "./cachedImage";
import { NearViewport } from "./nearViewport";
import { Modal } from "./shared";
import type { Photo } from "./reload";
import type { Album } from "./albumAdmin";
import type { Access } from "./photoActions";
import "./albumCover.css";

type Cover = { primary: string; url: string };
type Page = { current: Cover | null; photos: Photo[]; pages: number };
export type CoverProps = {
  account: string;
  hidden: (id: string) => boolean;
  onCover: (url: string) => void;
};
export function AlbumCover({
  album,
  account,
  hidden,
  onCover,
  close,
  access,
  changeAccess,
}: CoverProps & {
  album: Album;
  close: () => void;
  access: Access;
  changeAccess: (access: Access) => Promise<void>;
}) {
  const { id, title: expected } = album;
  const [current, setCurrent] = useState<Cover | null>(null);
  const [request, load] = useState({ page: 1, readCover: true });
  const [data, setData] = useState<Page | null>(null);
  const [selected, select] = useState<Photo | null>(null);
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const { page, readCover } = request;
  useEffect(() => {
    let active = true;
    invoke<Page>("cover_page", { id, expected, account, page, readCover })
      .then((result) => {
        if (!active) return;
        if (result.current) setCurrent(result.current);
        setData(result);
      })
      .catch((err) => {
        if (active) fail(String(err));
      });
    return () => {
      active = false;
    };
  }, [request, id, expected, account, page, readCover]);
  function go(n: number, refresh = false) {
    select(null);
    fail("");
    setData(null);
    if (refresh) setCurrent(null);
    load({ page: n, readCover: refresh });
  }
  const photos = data?.photos.filter((p) => !p.video && !hidden(p.id)) ?? [];
  const choice = selected && photos.find((p) => p.id === selected.id);
  async function save() {
    if (
      running.current ||
      error ||
      !choice ||
      !current ||
      choice.id === current.primary
    )
      return;
    running.current = true;
    setBusy(true);
    try {
      if (access === "read") {
        await changeAccess("write");
        return;
      }
      const result = await invoke<Cover>("set_album_cover", {
        id,
        expected,
        account,
        page,
        previous: current.primary,
        photo: choice.id,
      });
      onCover(result.url || choice.thumb);
    } catch (e) {
      fail(String(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title="變更相簿封面" locked={busy} close={close}>
      <div className="album-cover">
        <strong title={expected}>{expected}</strong>
        <div className="cover-pair">
          <div>
            {current?.url && <CachedImage src={current.url} alt="目前封面" />}
            <span>目前封面</span>
          </div>
          <div>
            {choice?.thumb && <CachedImage src={choice.thumb} alt="新封面" />}
            <span>{choice ? "新封面" : "請從下方選一張照片"}</span>
          </div>
        </div>
        {error && <div role="alert">{error}</div>}
        <div key={page} className="cover-grid" aria-label="相簿內的照片">
          {photos.map((p) => (
            <button
              key={p.id}
              disabled={busy || !!error || p.id === current?.primary}
              aria-pressed={choice?.id === p.id}
              title={
                (p.id === current?.primary ? "目前封面 · " : "") +
                (p.title || p.id) +
                " " +
                p.date
              }
              onClick={() => select(p)}
            >
              <NearViewport selector=".cover-grid">
                <CachedImage
                  src={p.thumb}
                  alt={p.title || p.id}
                  draggable={false}
                />
              </NearViewport>
            </button>
          ))}
          {!photos.length && !error && (
            <p>{data ? "此頁沒有可選的照片。" : "正在讀取相簿…"}</p>
          )}
        </div>
        <div className="row">
          <button
            title="查看上一頁照片"
            disabled={busy || !data || !!error || page <= 1}
            onClick={() => go(page - 1)}
          >
            上一頁
          </button>
          {page} / {data?.pages ?? "…"}
          <button
            title="查看下一頁照片"
            disabled={busy || !data || !!error || page >= data.pages}
            onClick={() => go(page + 1)}
          >
            下一頁
          </button>
          <button
            title="重新取得目前封面和第一頁照片"
            disabled={busy || (!data && !error)}
            onClick={() => go(1, true)}
          >
            重新讀取
          </button>
          <button disabled={busy} onClick={close} title="關閉視窗並保留原封面">
            取消
          </button>
          <button
            className="primary"
            title="將選取的照片設為 Flickr 相簿封面"
            disabled={busy || !!error || !choice || !current}
            onClick={save}
          >
            {busy
              ? "處理中…"
              : access === "read"
                ? "取得編輯權限"
                : "確認變更封面"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
