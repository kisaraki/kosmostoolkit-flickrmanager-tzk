import { ui } from "./i18n";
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
    setMessage(ui.downloadingVerifyingTheSignatureAndInstalling);
    try {
      await invoke("install_update", { version });
      setMessage(ui.installerStarted);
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
    setMessage(ui.checkingGitHubForUpdates);
    if (startup && mode === "auto") setOpen(true);
    try {
      const version = await invoke<string | null>("check_update");
      setNext(version);
      if (version && autoInstall(mode, startup, version)) {
        await install(version);
        return;
      }
      setMessage(version ? ui.updateAvailableV + version : ui.youAreUpToDate);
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
      .catch(() => setError(ui.couldNotReadAppVersion));
    if (mode !== "manual") void check(true);
  }, []);
  return (
    <>
      <button
        disabled={disabled}
        title={next ? ui.newVersionV + next : ui.versionAndUpdates}
        aria-label={ui.versionAndUpdates}
        className={next ? "cta" : ""}
        onClick={() => setOpen(true)}
      >
        <ArrowDownToLine size={15} />
        {next ? ui.updateAvailable : ui.update}
      </button>
      <button
        disabled={disabled}
        title={ui.aboutTzKflickrmanager}
        onClick={() => showAbout(true)}
      >
        {ui.about}
      </button>
      {about && (
        <Modal title={ui.aboutTzKflickrmanager} close={() => showAbout(false)}>
          <h3>tzKflickrmanager</h3>
          <p>{ui.byKOSMOSTOOLKITTZK}</p>
          <p>
            {ui.versionV}
            {current || "…"}
          </p>
          <div className="buttons">
            <button title={ui.closeWindow} onClick={() => showAbout(false)}>
              {ui.close}
            </button>
          </div>
        </Modal>
      )}
      {open && (
        <Modal
          title={ui.versionAndUpdates}
          close={() => setOpen(false)}
          locked={locked}
        >
          <h3>tzKflickrmanager　v{current || "…"}</h3>
          <p role="status">{message || ui.clickCheckForUpdatesToFind}</p>
          {error && (
            <p className="bad" role="alert">
              <Problem reason={error} />
            </p>
          )}
          <label>
            {ui.atStartup}
            <select
              disabled={phase !== "idle"}
              value={mode}
              onChange={(e) => {
                const value = modeFrom(e.target.value);
                localStorage.setItem(key, value);
                setMode(value);
              }}
            >
              <option value="manual">{ui.manualCheck}</option>
              <option value="notify">{ui.autoCheckNotifyMeWhenA}</option>
              <option value="auto">{ui.downloadInstallAndRestart}</option>
            </select>
          </label>
          <small>{ui.fromGitHubReleasesUpdateFilesMust}</small>
          {next && (
            <p>
              {connected
                ? ui.pleaseNoteTheSelectedContentAnd
                : ui.afterInstallationTheAppWillRestart}
            </p>
          )}
          <div className="buttons">
            <button
              title={ui.openDownloadPageForMacOSAnd}
              disabled={locked}
              onClick={() =>
                void invoke("open_download_page").catch((e) =>
                  setError(String(e)),
                )
              }
            >
              {ui.downloadPage}
            </button>
            <button
              title={ui.checkForLatestVersionWillNot}
              disabled={phase !== "idle"}
              onClick={() => void check(false)}
            >
              <RefreshCw size={14} />
              {ui.checkForUpdates}
            </button>
            {next && (
              <button
                title={ui.installVerifiedVersionAndRestartPlease}
                className="cta"
                disabled={connected || phase !== "idle"}
                onClick={() => void install(next)}
              >
                {ui.installAndRestart}
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
