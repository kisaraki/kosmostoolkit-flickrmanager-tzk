import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import type { Photo } from "./reload";
import { transferQueue, type TransferLane } from "./transferQueue";
import "./download.css";

type Result = { name: string; skipped: boolean; warning: boolean };
type Props = {
  items: Photo[];
  account: string;
  remaining?: number;
  whole: boolean;
  close: () => void;
  remove: (ids: Set<string>) => void;
  busy: (label: string) => void;
  report: (lanes: TransferLane[]) => void;
};
export function DownloadDialog({
  items,
  account,
  remaining,
  whole,
  close,
  remove,
  busy,
  report,
}: Props) {
  const [folder, setFolder] = useState<[number, string]>();
  const [size, setSize] = useState("original");
  const [aspect, setAspect] = useState("native");
  const [cache, setCache] = useState(true);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<
    "options" | "picking" | "running" | "done"
  >("options");
  const [results, setResults] = useState<Map<string, Result | string>>(
    new Map(),
  );
  const lock = useRef(false);
  const stop = useRef(false);
  const photos = items.filter((p) => !p.video).length;
  const cropping = size !== "original" && !size.startsWith("sq");
  const success = new Set<string>();
  let skipped = 0;
  for (const [id, result] of results)
    if (typeof result !== "string") {
      success.add(id);
      if (result.skipped) skipped++;
    }
  const running = phase === "running",
    done = phase === "done";
  async function pick() {
    if (lock.current) return;
    lock.current = true;
    setPhase("picking");
    setError("");
    try {
      const target = await invoke<[number, string] | null>("download_folder");
      if (target) setFolder(target);
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setPhase("options");
    }
  }
  async function start() {
    if (lock.current || !folder) return;
    lock.current = true;
    setPhase("running");
    busy("下載中，請勿關閉程式");
    setError("");
    try {
      const queue = items.map((p) => ({ ...p, name: p.title || p.id }));
      await transferQueue(
        queue,
        async (p) => {
          let result: Result | string;
          try {
            result = await invoke<Result>("download_media", {
              item: {
                account,
                folder: folder[0],
                id: p.id,
                video: !!p.video,
                thumb: p.thumb,
                size,
                aspect: cropping ? aspect : "native",
                cache,
              },
            });
            if (
              !result ||
              typeof result.name !== "string" ||
              !result.name ||
              typeof result.skipped !== "boolean"
            )
              throw Error("沒有收到完整的存檔結果，請核對目的資料夾。");
          } catch (e) {
            result = String(e);
            if (
              !stop.current &&
              /3000 次|API 用量|連線或選片已變更|下載資料夾不存在|下載位置已變更|請重新連線|請先連線|無法讀寫下載檔案|HTTP (401|429)\b/.test(
                result,
              )
            ) {
              stop.current = true;
              setError("已停止後續下載。" + result);
            }
          }
          setResults((before) => new Map(before).set(p.id, result));
          return typeof result === "string"
            ? "failed"
            : result.skipped
              ? "skip"
              : true;
        },
        report,
        () => stop.current,
      );
    } catch (e) {
      setError("下載中斷，請核對已下載的項目。" + String(e));
    } finally {
      report([]);
      busy("");
      lock.current = false;
      setPhase("done");
    }
  }
  return (
    <Modal
      title={done ? "下載結果" : running ? "正在下載" : "下載膠片選片"}
      close={close}
      locked={running || phase === "picking"}
    >
      <div className="downloads">
        <strong>
          {photos} 張照片 · {items.length - photos} 部影片
        </strong>
        {!done && !running ? (
          <>
            <button disabled={phase === "picking"} onClick={pick}>
              選擇下載資料夾…
            </button>
            <small>{folder?.[1] || "請先選擇存放位置"}</small>
            {photos > 0 && (
              <>
                <label>
                  Flickr 尺寸
                  <select
                    value={size}
                    onChange={(e) => {
                      setSize(e.target.value);
                      setAspect("native");
                    }}
                  >
                    <option value="original">原圖（不修改）</option>
                    <option value="sq75">正方形 75 × 75</option>
                    <option value="sq150">正方形 150 × 150</option>
                    {[
                      100, 240, 320, 400, 500, 640, 800, 1024, 1600, 2048, 3072,
                      4096, 5120, 6144,
                    ].map((px) => (
                      <option key={px} value={px}>
                        長邊 {px} px
                      </option>
                    ))}
                  </select>
                </label>
                {cropping && (
                  <label>
                    輸出比例
                    <select
                      value={aspect}
                      onChange={(e) => setAspect(e.target.value)}
                    >
                      <option value="native">Flickr 原比例</option>
                      {["1:1", "4:3", "3:2", "16:9"].map((r) => (
                        <option value={r} key={r}>
                          {r} 置中裁切（JPEG）
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {size === "original" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={cache}
                      onChange={(e) => setCache(e.target.checked)}
                    />
                    將原圖另存至幻燈片快取（90 天）
                  </label>
                )}
                <small>
                  只下載 Flickr 提供的指定尺寸。檔名包含媒體
                  ID、尺寸與比例，比例用短橫線表示。原圖可能含定位資訊。
                </small>
              </>
            )}
            {photos < items.length && (
              <small>
                影片另取 Flickr 提供的原始或最高解析度
                MP4，不套用照片裁切。沒有可用檔案時保留選片。
              </small>
            )}
            <small>
              最多 4 筆同時下載。每筆查詢一次 Flickr
              尺寸，已驗證相同的檔案會略過，不覆寫同名檔。
              {remaining !== undefined &&
                "本小時約剩 " + remaining + " 次 API 請求。"}
            </small>
            {remaining !== undefined && remaining < items.length && (
              <strong>剩餘額度可能不足，建議縮小選取範圍。</strong>
            )}
            {error && <span role="alert">{error}</span>}
            <div className="buttons">
              <button onClick={close} disabled={phase === "picking"}>
                取消
              </button>
              <button
                disabled={!folder || phase === "picking" || remaining === 0}
                onClick={start}
              >
                開始下載
              </button>
            </div>
          </>
        ) : (
          <>
            <div role="status">
              已處理 {results.size} / {items.length} 筆 · 已下載{" "}
              {success.size - skipped} · 相同略過 {skipped} · 失敗{" "}
              {results.size - success.size}
              {done &&
                items.length > results.size &&
                " · 未下載 " + (items.length - results.size)}
            </div>
            {error && <span role="alert">{error}</span>}
            <small>{folder?.[1]}</small>
            <div className="download-list">
              {items.map((p) => {
                const r = results.get(p.id);
                return (
                  <div key={p.id} data-failed={typeof r === "string"}>
                    {p.title || p.id} ·{" "}
                    {typeof r === "string"
                      ? r
                      : r
                        ? (r.skipped ? "已核對相同 · " : "") +
                          r.name +
                          (r.warning ? "（已存檔，快取或核對紀錄未寫入）" : "")
                        : done
                          ? "未下載"
                          : "等待結果"}
                  </div>
                );
              })}
            </div>
            {running ? (
              <button
                disabled={!!error}
                onClick={() => {
                  stop.current = true;
                  setError("已停止後續下載，已開始的檔案會繼續處理。");
                }}
              >
                {error ? "正在等候已開始的下載…" : "停止後續下載"}
              </button>
            ) : (
              <>
                <strong>
                  {success.size === items.length && whole
                    ? "是否清空膠片批次作業區？"
                    : success.size
                      ? "是否移出已確認的選片？"
                      : "未完成下載，已保留選片。"}
                </strong>
                <small>
                  只移出已下載及核對相同的項目。失敗、未下載及範圍外的選片會保留。電腦和
                  Flickr 上的檔案不受影響。
                </small>
                <div className="buttons">
                  <button onClick={close}>保留選片</button>
                  {success.size > 0 && (
                    <button
                      onClick={() => {
                        remove(success);
                        close();
                      }}
                    >
                      {success.size === items.length && whole
                        ? "清空作業區"
                        : "移出已確認項目"}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
