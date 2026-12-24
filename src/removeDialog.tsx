import { automaticRemovalLimit } from "./albumVerifier";
import { sets as cachedSets } from "./localCache";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { albumList, type Album } from "./albumAdmin";
import type { Basket } from "./basket";
import {
  automaticSources,
  memberships,
  matchingSources,
  type Origins,
} from "./removal";
import { Problem } from "./problem";

export function RemoveDialog({
  basket,
  autoOnly,
  canWrite,
  albums,
  src,
  close,
  submit,
}: {
  basket: Basket;
  autoOnly: boolean;
  canWrite: boolean;
  albums: Album[];
  src: string;
  close: () => void;
  submit: (groups: Origins) => void;
}) {
  const [snapshot] = useState(() => new Map(basket));
  const rows = useRef(new Map<string, string[]>());
  const [done, progress] = useState(0);
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const [source, choose] = useState("");
  const [preview, confirm] = useState(false);
  const [left, budget] = useState(0);
  const [started, start] = useState(!autoOnly);
  const [ready, finish] = useState(false);
  useEffect(() => {
    if (!started) return;
    let stopped = false;
    async function run() {
      let automatic: Set<string> | undefined;
      if (autoOnly) {
        const live = await invoke<string[]>("automatic_album_ids");
        if (stopped) return;
        automatic = automaticSources(albums, live);
        const used = await invoke<number>("usage");
        if (used + snapshot.size - rows.current.size > 3000)
          throw Error("本小時剩餘額度不足以核對這批選片。請稍後再試。");
      }
      for (const id of snapshot.keys()) {
        if (stopped) return;
        if (rows.current.has(id)) continue;
        const sets = automatic
          ? (await invoke<string[]>("photo_albums", { id })).filter((a) =>
              automatic.has(a),
            )
          : await cachedSets(id);
        if (stopped) return;
        rows.current.set(id, sets);
        progress(rows.current.size);
      }
      const used = await invoke<number>("usage");
      if (stopped) return;
      budget(Math.max(0, 3000 - used));
      const union = memberships(rows.current);
      if (!autoOnly && union.has(src) && albums.some((a) => a.id === src))
        choose(src);
      else if (union.size === 1) choose([...union.keys()][0]);
      finish(true);
    }
    void run().catch((e) => {
      if (!stopped) fail(String(e));
    });
    return () => {
      stopped = true;
    };
  }, [snapshot, attempt, started, autoOnly]);
  const union = ready ? memberships(rows.current) : new Map<string, string[]>();
  const options = ready
    ? albumList(
        albums.filter((a) => union.has(a.id)),
        [],
      )
    : [];
  const names = new Map(options.map((a) => [a.id, a.title]));
  const groups = ready ? matchingSources(rows.current, source, snapshot) : [];
  const multiple =
    ready &&
    !autoOnly &&
    new Set([...snapshot.values()].map((x) => x.source)).size > 1 &&
    [...snapshot].every(
      ([id, x]) =>
        names.has(x.source) && rows.current.get(id)?.includes(x.source),
    );
  const matched = new Set(groups.flatMap(([, ids]) => ids));
  const min = groups.reduce(
    (n, [, ids]) => n + Math.ceil(ids.length / 50) + 2,
    0,
  );
  const valid =
    ready &&
    matched.size > 0 &&
    matched.size <= 2900 &&
    left >= min &&
    groups.every(([id]) => names.has(id));
  return (
    <Modal
      title={
        (autoOnly ? "核對自動上傳" : "解除相簿") +
        " · 作業區 " +
        snapshot.size +
        " 筆"
      }
      close={close}
    >
      {!started ? (
        <p>
          將直接向 Flickr 核對相簿 ID
          和每筆選片的最新歸屬，不讀取本機快取，也不會變更相簿。最多查詢{" "}
          {snapshot.size} 筆，另需讀取相簿清單。可隨時取消。
        </p>
      ) : !ready ? (
        <>
          <p role="status">
            比對 Flickr 相簿歸屬　{done} / {snapshot.size} 筆
          </p>
          <progress max={snapshot.size} value={done} />
          <p>
            最多使用 {snapshot.size} 次 Flickr 查詢。
            {autoOnly
              ? "另需讀取相簿清單。"
              : "快取有效時直接比對，否則約每秒一筆。"}
            關閉視窗可停止，不會變更選片。
          </p>
          {error && (
            <Problem
              reason={error}
              summary="來源比對未完成，尚未解除任何選片。請排除原因後繼續比對。"
            />
          )}
        </>
      ) : !options.length ? (
        <p>
          {autoOnly
            ? "已核對 " +
              snapshot.size +
              " 筆，全部都不在「自動上傳」，無須再次解除。選片已保留。"
            : union.size
              ? "相簿清單已變動，請關閉並同步後再試。"
              : "這些選片都沒有相簿歸屬，無需解除。"}
        </p>
      ) : (
        <>
          {autoOnly && (
            <p role="status">
              仍在「自動上傳」{" "}
              {Array.from(rows.current.values()).filter((a) => a.length).length}{" "}
              筆，不在其中{" "}
              {
                Array.from(rows.current.values()).filter((a) => !a.length)
                  .length
              }{" "}
              筆。
              {canWrite ? "只會處理您確認的來源。" : "目前為唯讀，未送出變更。"}
            </p>
          )}
          {!preview && (
            <label>
              來源相簿
              <select value={source} onChange={(e) => choose(e.target.value)}>
                <option value="">選擇要解除的相簿</option>
                {multiple && <option value="@origins">依作業區各自來源</option>}
                {options.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} · {union.get(a.id)?.length} 筆 · ID {a.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {union.size > options.length && (
            <p>部分相簿不在目前帳號的清單中，請同步後再查看。</p>
          )}
          {source && (
            <>
              <p role="status">
                <strong>
                  符合來源 {matched.size} 筆，不符合來源{" "}
                  {snapshot.size - matched.size} 筆
                </strong>
              </p>
              {preview &&
                groups.map(([id, ids]) => (
                  <p key={id}>
                    「{names.get(id)}」（{id}）解除 {ids.length} 筆
                  </p>
                ))}
              <p>
                只解除符合來源的選片。核實成功後移出作業區，其餘選片保留。原檔與其他相簿歸屬不變。
              </p>
              {[true, false].map((hit) => (
                <details key={String(hit)} className="manifest">
                  <summary>
                    {hit ? "將解除" : "保留在作業區"} ·{" "}
                    {hit ? matched.size : snapshot.size - matched.size} 筆
                  </summary>
                  <div>
                    {[...snapshot]
                      .filter(([id]) => matched.has(id) === hit)
                      .map(([id, { photo }]) => (
                        <span key={id}>
                          {photo.title || "未命名"} · {id}
                        </span>
                      ))}
                  </div>
                </details>
              ))}
              {canWrite && (
                <>
                  <p>
                    送出前只補查來源清單未列出的選片，已不在來源的項目會留在作業區。移出最後一筆時
                    Flickr
                    會移除空相簿。若解除後找不到相簿或分頁筆數不符，未確認項目在{" "}
                    {automaticRemovalLimit}{" "}
                    筆以內時會自動逐筆核對一次。每次逐筆比對最多每筆 1 次請求。
                  </p>
                  <p>
                    至少還需 {min} 次請求，依相簿頁數增加。近一小時尚餘 {left}{" "}
                    次。
                  </p>
                </>
              )}
              {canWrite && (matched.size > 2900 || min > left) ? (
                <p className="bad">
                  超過單批上限或剩餘額度，請減少選片或稍後再試。
                </p>
              ) : null}
            </>
          )}
        </>
      )}
      <div className="buttons">
        <button title="取消此步驟並返回" onClick={close}>
          取消
        </button>
        {!started && (
          <button
            className="cta"
            title="僅查詢，不會解除"
            onClick={() => start(true)}
          >
            開始核對
          </button>
        )}
        {error && (
          <button
            title="接續查詢未完成的選片歸屬"
            onClick={() => {
              fail("");
              retry((n) => n + 1);
            }}
          >
            繼續比對
          </button>
        )}
        {preview && (
          <button
            title="回到上一步，暫不送出變更"
            onClick={() => confirm(false)}
          >
            返回
          </button>
        )}
        {canWrite && ready && options.length > 0 && (
          <button
            title={
              preview
                ? "只解除已比對相符的選片，保留原檔"
                : "核對來源、符合筆數及保留筆數"
            }
            className="cta"
            disabled={!valid}
            onClick={() => (preview ? submit(groups) : confirm(true))}
          >
            {preview ? "確認解除 " + matched.size + " 筆" : "預覽變更"}
          </button>
        )}
      </div>
    </Modal>
  );
}
