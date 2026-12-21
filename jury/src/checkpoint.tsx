import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Save, CircleCheck, LoaderCircle, AlertTriangle } from "lucide-react";
import { Modal } from "../../src/shared";
import { capture, type Session } from "./progress";

type Status = "off" | "saving" | "saved" | "error" | "blocked";

export function useCheckpoint(
  generation: number,
  session: Session,
  busy: boolean,
) {
  const [status, setStatus] = useState<Status>("off");
  const [error, setError] = useState("");
  const [modal, setModal] = useState<"info" | "forget" | null>(null);
  const enabled = useRef(false);
  const seen = useRef(0);
  const ticket = useRef(0);
  const chain = useRef(Promise.resolve());
  const saving = status === "saving";
  const active = generation !== 0;
  const blocked = status === "blocked";

  function load(saved: boolean, warning: string | null) {
    enabled.current = saved;
    ++ticket.current;
    setStatus(warning ? "blocked" : saved ? "saved" : "off");
    setError(warning || "");
    setModal(null);
  }
  function persist(forget = false) {
    if (!active || blocked) return;
    const version = ++ticket.current;
    setModal(null);
    setStatus("saving");
    setError("");
    enabled.current = !forget;
    // Keep one native write in flight, coalescing queued changes to the newest edit.
    chain.current = chain.current.then(async () => {
      if (version !== ticket.current) return;
      try {
        if (forget) await invoke("forget_progress", { generation });
        else {
          if (
            ![session.top, session.extra].every(
              (n) => Number.isInteger(n) && n >= 0 && n <= 4294967295,
            )
          )
            throw new Error("請先將精選與潛力張數改為有效的非負整數。");
          await invoke("save_progress", { generation, data: capture(session) });
        }
        if (version === ticket.current) setStatus(forget ? "off" : "saved");
      } catch (e) {
        if (version === ticket.current) {
          if (forget) enabled.current = true;
          setStatus("error");
          setError(String(e));
        }
      }
    });
  }

  useEffect(() => {
    if (seen.current !== generation) {
      seen.current = generation;
      return; // Loading is read-only. Never rewrite an incomplete scan.
    }
    if (enabled.current && active) persist();
  }, [generation, session]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        event.isComposing ||
        (event.code !== "KeyS" && event.key.toLowerCase() !== "s") ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (!active || busy || saving || blocked || event.repeat) return;
      if (status === "saved") persist();
      else setModal("info");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const Icon = error
    ? AlertTriangle
    : saving
      ? LoaderCircle
      : status === "saved"
        ? CircleCheck
        : Save;
  const summary = {
    off: "未開啟",
    saving: "儲存中",
    saved: "已儲存",
    error: "未儲存",
    blocked: "無法讀取",
  }[status];
  return {
    load,
    saving,
    button: active && (
      <button
        className={"nav checkpoint " + status}
        disabled={busy || saving}
        onClick={() => setModal("info")}
        title="管理這個資料夾的本機進度 (⌘ / Ctrl + S)"
      >
        <Icon size={16} className={saving ? "spin" : ""} />
        挑片進度<small aria-live="polite">{summary}</small>
      </button>
    ),
    notice: active && error && (
      <div className="note" role="alert">
        <span>進度未儲存。{error}</span>
        {!blocked && (
          <button disabled={busy} onClick={() => persist()}>
            重試儲存
          </button>
        )}
      </div>
    ),
    dialog: active && modal && (
      <Modal
        title={modal === "forget" ? "清除此資料夾的進度？" : "挑片進度"}
        close={() => setModal(null)}
      >
        {modal === "forget" ? (
          <>
            <p>
              將關閉自動儲存並刪除這個資料夾的本機進度檔。畫面上的星等、選取及評語暫時保留，關閉視窗或切換資料夾就會失去這份進度。
            </p>
            <p>原始照片和已匯出的相簿都會保留。</p>
            <div className="buttons">
              <button onClick={() => setModal(null)}>取消</button>
              <button className="danger" onClick={() => persist(true)}>
                關閉並清除進度
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              開啟後，每次挑片及每張評審完成時，會自動儲存到這台電腦。下次開啟同一個資料夾就能繼續。
            </p>
            <div className="scoregrid">
              <span>
                手動選取<b>{session.selected.size} 張</b>
              </span>
              <span>
                已標星
                <b>
                  {Object.values(session.options.stars).filter(Boolean).length}{" "}
                  張
                </b>
              </span>
              <span>
                目前評審<b>{session.reviews.length} 張</b>
              </span>
              <span>
                待續評<b>{session.pending.length} 張</b>
              </span>
            </div>
            <p>
              會記住選片篩選條件、排序、精選及潛力名額、待複核旗標、手動星等、兩輪評語及未完成的本機清單。每個資料夾保留最新一份進度。
            </p>
            <small>
              進度檔為本機明文，可能含子資料夾名稱、搜尋字詞及評語。照片、縮圖、API
              Key、付費設定與授權都不會存入。開啟資料夾不會自動送評。
            </small>
            {error && <p className="risk">{error}</p>}
            <div className="buttons checkpoint-actions">
              {enabled.current && (
                <button onClick={() => setModal("forget")}>關閉並清除…</button>
              )}
              <button onClick={() => setModal(null)}>
                {enabled.current || blocked ? "關閉" : "暫不儲存"}
              </button>
              {!blocked && (
                <button
                  className="cta"
                  disabled={busy || saving}
                  onClick={() => persist()}
                >
                  {enabled.current ? "立即儲存" : "儲存並開啟自動儲存"}
                </button>
              )}
            </div>
          </>
        )}
      </Modal>
    ),
  };
}
