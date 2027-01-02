import { ui, challenge, checkedAnswer } from "./i18n";
import { info as cachedInfo } from "./localCache";
import { CachedImage } from "./cachedImage";
import { Problem } from "./problem";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Download,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  LoaderCircle,
  Image,
} from "lucide-react";
import { Modal } from "./shared";
import {
  type Access,
  type Fields,
  type PhotoAction,
  changes,
  permitted,
  actionNames,
  tags,
  confirmText,
} from "./photoActions";
import "./photoEditor.css";

type Photo = { id: string; title: string; thumb: string; date: string };
type Info = Photo & { revision: string; format: string };
type Preview = { fields: Fields; bytes: number; token: string };
type Saved = { path: string; bytes: number; fields: Fields };
export type Update =
  | { kind: "delete" }
  | { kind: "rename"; title: string }
  | { kind: "exif"; info: Info };
type Props = {
  position?: string;
  skip?: () => void;
  photo: Photo;
  op: PhotoAction;
  access: Access;
  changeAccess: (access: Access) => Promise<void>;
  close: () => void;
  finish: (result: Update) => void;
  uncertainWrite: (error: string) => void;
};
function size(bytes: number) {
  return (
    (bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 }) +
    " MiB"
  );
}
export function PhotoEditor({
  position,
  skip,
  photo,
  op,
  access,
  changeAccess,
  close,
  finish,
  uncertainWrite,
}: Props) {
  const { id } = photo;
  const [info, setInfo] = useState<Info>();
  const [busy, setBusy] = useState(ui.verifyPhotoWithOwner);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [answer, setAnswer] = useState("");
  const [preview, prepare] = useState<Preview>();
  const [fields, edit] = useState<Fields>({});
  const [saved, store] = useState<Saved>();
  const [uncertain, lock] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    let active = true;
    (op === "delete"
      ? invoke<Info>("photo_info", { id })
      : cachedInfo<Info>(id)
    )
      .then((data) => {
        if (active) {
          setInfo(data);
          setTitle(data.title);
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setBusy("");
      });
    return () => {
      active = false;
    };
  }, [id, op]);
  useEffect(() => {
    const token = preview?.token;
    return () => {
      if (token) void invoke("discard_exif", { id, token }).catch(() => {});
    };
  }, [id, preview?.token]);
  function cancel() {
    if (!running.current) close();
  }
  async function run(label: string, fn: () => Promise<void>, remote = false) {
    if (running.current || busy || uncertain) return;
    running.current = true;
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
      if (remote) {
        lock(true);
        uncertainWrite(String(e));
      }
    } finally {
      running.current = false;
      setBusy("");
    }
  }
  const canonical = confirmText(id, op === "delete" ? "delete" : "replace");
  const revision = info?.revision;
  const token = preview?.token;
  const delta = changes(preview?.fields ?? {}, fields);
  const supported = !!info && ["jpg", "jpeg", "png"].includes(info.format);
  const expected = challenge(canonical);
  const confirmation = (
    <label>
      {ui.enter}
      {expected}
      {ui.confirm}
      <input
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder={expected}
      />
    </label>
  );
  const permission = (next: Access) => (
    <>
      <p>
        {ui.thisOperationRequires}
        {next === "delete" ? ui.delete : ui.edit}
        {ui.permissionPleaseReauthorizeUsingYourFlickr}
      </p>
      <div className="buttons">
        <button title={ui.returnAndKeepCloudOriginal} onClick={cancel}>
          {saved ? ui.keepLocalCopyOnly : ui.cancel}
        </button>
        <button
          title={ui.reauthorizeToPerformThisOperation}
          onClick={() =>
            run(ui.pleaseCompleteAuthorizationInTheBrowser, () =>
              changeAccess(next),
            )
          }
        >
          <ShieldCheck size={14} />
          {ui.switchTo}
          {next === "delete" ? ui.delete : ui.edit}
          {ui.permission}
        </button>
      </div>
    </>
  );
  return (
    <Modal title={actionNames[op]} close={cancel} locked={!!busy && !!info}>
      <div className="photo-editor">
        <div className="photo-identity">
          {photo.thumb ? (
            <CachedImage alt="" src={photo.thumb} />
          ) : (
            <Image size={24} />
          )}
          <div>
            <strong>{(info?.title ?? photo.title) || ui.untitled}</strong>
            <small>
              Flickr ID　{id}　·　
              {position ? ui.filmstrip2 + " " + position : ui.onlyThisOne}
            </small>
            <small>
              {info?.date || photo.date || ui.unknownShootingTime}
              {info?.format ? " · " + info.format.toUpperCase() : ""}
            </small>
          </div>
        </div>
        {skip && (
          <button
            title={ui.skipToNextThisWillNot}
            disabled={!!busy}
            onClick={skip}
          >
            {saved ? ui.keepLocalCopyAndProcessNext : ui.skipThis}
          </button>
        )}
        {info && (
          <fieldset disabled={!!busy || uncertain}>
            {!permitted(access, op) ? (
              permission(op === "delete" ? "delete" : "write")
            ) : op === "rename" ? (
              <>
                <label>
                  {ui.newTitle}
                  <input
                    aria-label={ui.newTitle}
                    autoFocus
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <small>{ui.changeFlickrPhotoTitleOriginalFilename}</small>
                <div className="buttons">
                  <button title={ui.cancelThisStepAndReturn} onClick={cancel}>
                    {ui.cancel}
                  </button>
                  <button
                    title={ui.updateFlickrTitleKeepOriginalFilename}
                    className="cta"
                    disabled={
                      !title.trim() ||
                      title.trim() === info.title ||
                      Array.from(title.trim()).length > 255
                    }
                    onClick={() =>
                      run(
                        ui.inProgressOfRenaming,
                        async () => {
                          const result = await invoke<string>("rename_photo", {
                            id,
                            revision,
                            title: title.trim(),
                          });
                          finish({ kind: "rename", title: result });
                        },
                        true,
                      )
                    }
                  >
                    {ui.saveTitle}
                  </button>
                </div>
              </>
            ) : op === "delete" ? (
              <>
                <p className="risk">{ui.deleteFromFlickrAccountAndAll}</p>
                {confirmation}
                <div className="buttons">
                  <button title={ui.cancelThisStepAndReturn} onClick={cancel}>
                    {ui.cancel}
                  </button>
                  <button
                    title={ui.permanentlyDeleteFromFlickrAndAll}
                    className="delete-final"
                    disabled={answer !== expected}
                    onClick={() =>
                      run(
                        ui.deletingPleaseDoNotCloseThe,
                        async () => {
                          await invoke("delete_media", {
                            video: false,
                            id,
                            revision,
                            confirmation: checkedAnswer(canonical, answer),
                          });
                          finish({ kind: "delete" });
                        },
                        true,
                      )
                    }
                  >
                    <Trash2 size={14} />
                    {ui.permanentlyDeleteThisPhoto}
                  </button>
                </div>
              </>
            ) : !preview ? (
              <>
                {supported ? (
                  <>
                    <p>{ui.editingEXIFRequiresDownloadingTheOriginal}</p>
                    <small>{ui.saveTheOriginalFileBackupAnd}</small>
                  </>
                ) : (
                  <p>{ui.thisPhotoDoesNotHaveA}</p>
                )}
                <div className="buttons">
                  <button title={ui.cancelThisStepAndReturn} onClick={cancel}>
                    {ui.cancel}
                  </button>
                  <button
                    title={ui.downloadTheFullOriginalFileTo}
                    className="cta"
                    disabled={!supported}
                    onClick={() =>
                      run(
                        ui.downloadingOriginalFileAndReadingEXIF,
                        async () => {
                          const data = await invoke<Preview>("download_exif", {
                            id,
                            revision,
                          });
                          prepare(data);
                          edit(data.fields);
                        },
                      )
                    }
                  >
                    <Download size={14} />
                    {ui.downloadingOriginalFileForEditing}
                  </button>
                </div>
              </>
            ) : !saved ? (
              <>
                <p>
                  {ui.originalFile} {size(preview.bytes)}　
                  {ui.clearingTheFieldWillRemoveThe}
                </p>
                <div className="exif-fields">
                  {tags.map(([key, label, hint]) => (
                    <label
                      key={key}
                      className={Object.hasOwn(delta, key) ? "changed" : ""}
                    >
                      {label}
                      <input
                        aria-label={label}
                        value={fields[key] ?? ""}
                        placeholder={hint}
                        onChange={(e) =>
                          edit({ ...fields, [key]: e.target.value })
                        }
                      />
                    </label>
                  ))}
                </div>
                <small>{ui.pleaseUseYYYYMMDDHH}</small>
                <div className="buttons">
                  <button title={ui.cancelThisStepAndReturn} onClick={cancel}>
                    {ui.cancel}
                  </button>
                  <button
                    title={ui.cancelEditingRestoreTheFieldValues}
                    onClick={() => edit(preview.fields)}
                  >
                    {ui.restoreField}
                  </button>
                  <button
                    title={ui.saveOriginalAndModifiedVersionsDo}
                    className="cta"
                    disabled={!Object.keys(delta).length}
                    onClick={() =>
                      run(ui.verifyingImageAndSavingLocalCopy, async () => {
                        store(
                          await invoke<Saved>("save_exif", {
                            id,
                            token,
                            changes: delta,
                          }),
                        );
                      })
                    }
                  >
                    <Save size={14} />
                    {ui.savingLocalCopy}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>{ui.savedOriginalAndModifiedVersionsImage}</p>
                <small className="backup-path">{saved.path}</small>
                <dl className="exif-review">
                  {tags
                    .filter(([k]) => Object.hasOwn(delta, k))
                    .map(([k, label]) => (
                      <div key={k}>
                        <dt>{label}</dt>
                        <dd>
                          {preview.fields[k] || ui.notSet} →{" "}
                          {saved.fields[k] || ui.deleted}
                        </dd>
                      </div>
                    ))}
                </dl>
                <p className="risk">
                  {ui.replaceWithUpload} {size(saved.bytes)}{" "}
                  {ui.completeFileOverwriteFlickrOriginalOther}
                </p>
                {access === "read" ? (
                  permission("write")
                ) : (
                  <>
                    {confirmation}
                    <div className="buttons">
                      <button
                        title={ui.keepLocalModifiedVersionDoNot}
                        onClick={cancel}
                      >
                        {ui.keepLocalCopyOnly}
                      </button>
                      <button
                        title={ui.uploadCompleteFileAndOverwriteCloud}
                        disabled={answer !== expected}
                        className="danger"
                        onClick={() =>
                          run(
                            ui.uploadAndVerifyFlickrOriginalVersion,
                            async () => {
                              const result = await invoke<Info>(
                                "replace_photo",
                                {
                                  id,
                                  token,
                                  confirmation: checkedAnswer(
                                    canonical,
                                    answer,
                                  ),
                                },
                              );
                              finish({ kind: "exif", info: result });
                            },
                            true,
                          )
                        }
                      >
                        <Upload size={14} />
                        {ui.replaceFlickrOriginal}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </fieldset>
        )}
        {busy && (
          <p role="status" className="edit-busy">
            <LoaderCircle className="spin" size={16} />
            {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
            {uncertain ? " " + ui.pleaseCloseAndUseVerifySync : ""}
          </p>
        )}
        {(uncertain || (!info && error)) && (
          <div className="buttons">
            <button title={ui.closeWindow} onClick={cancel}>
              {ui.close}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
