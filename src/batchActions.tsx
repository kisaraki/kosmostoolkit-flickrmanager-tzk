import type { PhotoAction } from "./photoActions";
import type { Basket } from "./basket";

export const albumActions: Record<string, string> = {
  add: "加入相簿",
  create: "新增相簿",
  move: "轉移相簿",
  remove: "解除相簿",
};
const hints: Record<string, string> = {
  add: "加入目標相簿，保留原歸屬",
  create: "以作業區選片建立 Flickr 相簿並指定封面",
  move: "轉移至既有或新建相簿，核實全部選片後才解除來源",
  remove: "只解除符合來源的選片，保留原檔及其他相簿",
};

export type BatchCommands = {
  busy: boolean;
  browseOnly?: boolean;
  photoCount: number;
  basket: Basket;
  albumBlock: string;
  download: (range?: ReadonlySet<string>) => void;
  begin: (mode: string) => void;
  restore?: (range?: ReadonlySet<string>) => void;
  run: (op: PhotoAction, range?: ReadonlySet<string>) => void;
};

export function BatchActions({
  basket,
  busy,
  browseOnly,
  photoCount,
  albumBlock,
  begin,
  download,
  restore,
  run,
  marked,
  remove,
  cancelRange,
}: BatchCommands & {
  marked: Set<string>;
  remove: (ids: Set<string>) => void;
  cancelRange: () => void;
}) {
  const save = (
    <button
      disabled={busy || browseOnly || !basket.size}
      title={marked.size ? "下載連選範圍" : "下載作業區的照片與影片"}
      onClick={() => download(marked.size ? marked : undefined)}
    >
      下載
    </button>
  );
  // A strip range replaces the whole-basket commands, never changes their scope.
  if (marked.size)
    return (
      <div className={"batch-ops range-ops" + (restore ? " trash-ops" : "")}>
        <button
          title="只取消這段選片，不會刪除原檔或解除相簿"
          disabled={busy}
          onClick={() => remove(marked)}
        >
          移出 {marked.size} 筆
        </button>
        <button
          className="danger"
          title="只核對連選範圍內的照片與影片，範圍外的選片會保留"
          disabled={busy || browseOnly}
          onClick={() => run("delete", marked)}
        >
          {restore ? "永久刪除選取項目…" : "刪除選取項目…"}
        </button>
        {restore ? (
          <button
            title="復原連選範圍並補回原相簿"
            disabled={busy}
            onClick={() => restore(marked)}
          >
            復原
          </button>
        ) : null}
        {save}
        <button
          title="取消範圍，保留作業區全部選片（Esc）"
          onClick={cancelRange}
        >
          取消連選
        </button>
      </div>
    );
  const photoLocked = photoCount < basket.size;
  const unavailable = busy || browseOnly || !basket.size;
  return (
    <>
      {!restore && (
        <div
          className="batch-ops batch-albums"
          role="group"
          aria-label="相簿管理"
        >
          {Object.entries(albumActions).map(([mode, title]) => (
            <button
              key={mode}
              disabled={unavailable || !!albumBlock}
              title={
                albumBlock ||
                (!basket.size ? "請先將選片加入膠片批次作業區" : hints[mode])
              }
              onClick={() => begin(mode)}
            >
              {title}
            </button>
          ))}
        </div>
      )}
      <div
        className="batch-ops batch-media"
        role="group"
        aria-label={restore ? "待刪除選片" : "媒體管理"}
      >
        {restore ? (
          <button
            style={{ gridColumn: "1/-1" }}
            title="補回原相簿並解除待刪除標記"
            disabled={unavailable}
            onClick={() => restore()}
          >
            復原
          </button>
        ) : (
          <>
            <button
              title={
                photoLocked
                  ? "請先移出作業區內的影片"
                  : "修改作業區照片的 Flickr 標題（F2）"
              }
              disabled={unavailable || photoLocked}
              onClick={() => run("rename")}
            >
              更名
            </button>
            <button
              title={
                photoLocked
                  ? "請先移出作業區內的影片"
                  : "逐張編輯原檔的 EXIF，可只保留本機副本"
              }
              disabled={unavailable || photoLocked}
              onClick={() => run("exif")}
            >
              EXIF
            </button>
          </>
        )}
        <button
          title={
            restore
              ? "從 Flickr 永久刪除作業區的選片"
              : "選擇移入待刪除相簿或直接永久刪除"
          }
          className="danger"
          disabled={unavailable}
          onClick={() => run("delete")}
        >
          {restore
            ? "永久刪除"
            : photoLocked
              ? photoCount
                ? "刪除媒體"
                : "刪除影片"
              : "刪除照片"}
        </button>
        {save}
        <button
          title="清空作業區的全部選片，不刪除原檔（Esc）"
          disabled={busy || !basket.size}
          onClick={() => remove(new Set(basket.keys()))}
        >
          {restore ? "取消選片" : "清空"}
        </button>
      </div>
    </>
  );
}
