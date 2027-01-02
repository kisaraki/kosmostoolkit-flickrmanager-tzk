import { ui } from "./i18n";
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
    busy(ui.downloadingPleaseDoNotCloseThe);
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
              setError(ui.downloadStopped + result);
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
      setError(ui.downloadInterruptedPleaseCheckTheDownloaded + String(e));
    } finally {
      report([]);
      busy("");
      lock.current = false;
      setPhase("done");
    }
  }
  return (
    <Modal
      title={
        done
          ? ui.downloadResult
          : running
            ? ui.downloading
            : ui.selectFilmstrip2
      }
      close={close}
      locked={running || phase === "picking"}
    >
      <div className="downloads">
        <strong>
          {photos} {ui.photo3} {items.length - photos} {ui.videos}
        </strong>
        {!done && !running ? (
          <>
            <button disabled={phase === "picking"} onClick={pick}>
              {ui.selectDownloadFolder}
            </button>
            <small>{folder?.[1] || ui.pleaseSelectAStorageLocation}</small>
            {photos > 0 && (
              <>
                <label>
                  {ui.flickrSize}
                  <select
                    value={size}
                    onChange={(e) => {
                      setSize(e.target.value);
                      setAspect("native");
                    }}
                  >
                    <option value="original">{ui.originalUnmodified}</option>
                    <option value="sq75">{ui.label75x75Square}</option>
                    <option value="sq150">{ui.label150x150Square}</option>
                    {[
                      100, 240, 320, 400, 500, 640, 800, 1024, 1600, 2048, 3072,
                      4096, 5120, 6144,
                    ].map((px) => (
                      <option key={px} value={px}>
                        {ui.longEdge} {px} px
                      </option>
                    ))}
                  </select>
                </label>
                {cropping && (
                  <label>
                    {ui.outputRatio}
                    <select
                      value={aspect}
                      onChange={(e) => setAspect(e.target.value)}
                    >
                      <option value="native">{ui.flickrOriginalRatio}</option>
                      {["1:1", "4:3", "3:2", "16:9"].map((r) => (
                        <option value={r} key={r}>
                          {r} {ui.centerCropJPEG}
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
                    {ui.saveOriginalToSlideshowCache90}
                  </label>
                )}
                <small>{ui.downloadOnlySpecifiedSizeFromFlickr}</small>
              </>
            )}
            {photos < items.length && (
              <small>{ui.downloadFromFlickrForOriginalOr}</small>
            )}
            <small>
              {ui.upTo4DownloadsSimultaneouslyQuery}
              {remaining !== undefined &&
                ui.approximatelyRemaining +
                  " " +
                  remaining +
                  (" " + ui.apiRequests)}
            </small>
            {remaining !== undefined && remaining < items.length && (
              <strong>{ui.remainingQuotaMayBeInsufficientRecommend}</strong>
            )}
            {error && <span role="alert">{error}</span>}
            <div className="buttons">
              <button onClick={close} disabled={phase === "picking"}>
                {ui.cancel}
              </button>
              <button
                disabled={!folder || phase === "picking" || remaining === 0}
                onClick={start}
              >
                {ui.startDownload}
              </button>
            </div>
          </>
        ) : (
          <>
            <div role="status">
              {ui.processed2} {results.size} / {items.length}{" "}
              {ui.itemDownloaded} {success.size - skipped} {ui.skipped}{" "}
              {skipped} {ui.failed} {results.size - success.size}
              {done &&
                items.length > results.size &&
                " " + ui.notDownloaded2 + " " + (items.length - results.size)}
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
                        ? (r.skipped ? ui.verifiedSame + " " : "") +
                          r.name +
                          (r.warning
                            ? ui.savedCacheOrVerificationRecordNot
                            : "")
                        : done
                          ? ui.notDownloaded
                          : ui.waitingForResults}
                  </div>
                );
              })}
            </div>
            {running ? (
              <button
                disabled={!!error}
                onClick={() => {
                  stop.current = true;
                  setError(ui.stoppedSubsequentDownloadsOngoingFilesWill);
                }}
              >
                {error
                  ? ui.waitingForStartedDownloads
                  : ui.stopSubsequentDownloads}
              </button>
            ) : (
              <>
                <strong>
                  {success.size === items.length && whole
                    ? ui.clearFilmstripArea
                    : success.size
                      ? ui.removeConfirmedSelections
                      : ui.incompleteDownloadSelectionsPreserved}
                </strong>
                <small>{ui.removeDownloadedAndVerifiedItemsFailed}</small>
                <div className="buttons">
                  <button onClick={close}>{ui.keepSelectedItems}</button>
                  {success.size > 0 && (
                    <button
                      onClick={() => {
                        remove(success);
                        close();
                      }}
                    >
                      {success.size === items.length && whole
                        ? ui.clearFilmstrip
                        : ui.removeVerifiedItems}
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
