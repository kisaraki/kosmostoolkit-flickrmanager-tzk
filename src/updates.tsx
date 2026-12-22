import { Problem } from "./problem";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, RefreshCw } from "lucide-react";
import { Modal } from "./shared";
import { autoInstall, modeFrom } from "./updateMode";
const key = "tzk.updates.mode";
export function Updates({
  disabled,
  connected,
}: {
  disabled: boolean;
  connected: boolean;
}) {
  const [mode, setMode] = useState(() => modeFrom(localStorage.getItem(key)));
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [about, showAbout] = useState(false);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<"idle" | "check" | "install">("idle");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const started = useRef(false);
  const locked = phase === "install" || (phase === "check" && mode === "auto");
  async function install(version: string) {
    setOpen(true);
    setPhase("install");
    setError("");
    setMessage("正在下載、驗證簽章並安裝，完成後將重新啟動。");
    try {
      await invoke("install_update", { version });
      setMessage("安裝程式已啟動。");
    } catch (e) {
      setError(String(e));
      setMessage("");
    } finally {
      setPhase("idle");
    }
  }
  async function check(startup: boolean) {
    setNext(null);
    setError("");
    setPhase("check");
    setMessage("正在向 GitHub 檢查版本…");
    if (startup && mode === "auto") setOpen(true);
    try {
      const version = await invoke<string | null>("check_update");
      setNext(version);
      if (version && autoInstall(mode, startup, version)) {
        await install(version);
        return;
      }
      setMessage(version ? "可更新至 v" + version : "目前已是最新版本。");
      if (startup && mode === "auto") setOpen(false);
    } catch (e) {
      setMessage("");
      setError(String(e));
    } finally {
      setPhase("idle");
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void getVersion()
      .then(setCurrent)
      .catch(() => setError("無法取得程式版本。"));
    if (mode !== "manual") void check(true);
  }, []);
  return (
    <>
      <button
        disabled={disabled}
        title={next ? "有新版本 v" + next : "版本與更新"}
        aria-label="版本與更新"
        className={next ? "cta" : ""}
        onClick={() => setOpen(true)}
      >
        <ArrowDownToLine size={15} />
        {next ? "有新版" : "更新"}
      </button>
      <button
        disabled={disabled}
        title="關於 tzKflickrmanager"
        onClick={() => showAbout(true)}
      >
        關於
      </button>
      {about && (
        <Modal title="關於 tzKflickrmanager" close={() => showAbout(false)}>
          <h3>tzKflickrmanager</h3>
          <p>作者　KOSMOS TOOLKIT TZK</p>
          <p>版本　v{current || "…"}</p>
          <div className="buttons">
            <button title="關閉此視窗" onClick={() => showAbout(false)}>
              關閉
            </button>
          </div>
        </Modal>
      )}
      {open && (
        <Modal title="版本與更新" close={() => setOpen(false)} locked={locked}>
          <h3>tzKflickrmanager　v{current || "…"}</h3>
          <p role="status">{message || "按「檢查更新」查詢最新版本。"}</p>
          {error && (
            <p className="bad" role="alert">
              <Problem reason={error} />
            </p>
          )}
          <label>
            啟動時
            <select
              disabled={phase !== "idle"}
              value={mode}
              onChange={(e) => {
                const value = modeFrom(e.target.value);
                localStorage.setItem(key, value);
                setMode(value);
              }}
            >
              <option value="manual">僅手動檢查</option>
              <option value="notify">自動檢查，有新版時提醒我</option>
              <option value="auto">自動下載、安裝並重新啟動</option>
            </select>
          </label>
          <small>
            來源為 GitHub
            Releases。更新檔須通過簽章與版本驗證。自動安裝只會在下次啟動、連線
            Flickr 前進行。
          </small>
          {next && (
            <p>
              {connected
                ? "請先記下選取內容並中斷 Flickr 連線，再安裝並重新啟動。"
                : "安裝後程式會重新啟動。"}
            </p>
          )}
          <div className="buttons">
            <button
              title="開啟 macOS 和 Windows 下載頁"
              disabled={locked}
              onClick={() =>
                void invoke("open_download_page").catch((e) =>
                  setError(String(e)),
                )
              }
            >
              下載頁
            </button>
            <button
              title="查詢最新版本，不會立即安裝"
              disabled={phase !== "idle"}
              onClick={() => void check(false)}
            >
              <RefreshCw size={14} />
              檢查更新
            </button>
            {next && (
              <button
                title="安裝已驗證的版本並重新啟動，請先記下選片"
                className="cta"
                disabled={connected || phase !== "idle"}
                onClick={() => void install(next)}
              >
                安裝並重啟
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
