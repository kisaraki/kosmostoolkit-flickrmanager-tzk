import { ui, challenge, checkedAnswer } from "./i18n";
import { AlbumCover, type CoverProps } from "./albumCover";
import { Problem } from "./problem";
import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  ExternalLink,
  Image,
  Folder,
  LoaderCircle,
  Pencil,
  Trash2,
} from "lucide-react";
import { Modal } from "./shared";
import {
  albumLabels,
  catalogChange,
  confirmationFor,
  mediaCounts,
  validName,
  type Album,
  type AlbumAction,
  type AlbumOutcome,
  type AlbumPreview,
  type CatalogChange,
} from "./albumAdmin";
import type { Access } from "./photoActions";
import "./albumMenu.css";

export type AlbumTarget = { album: Album; x: number; y: number };
type Props = CoverProps & {
  target: AlbumTarget;
  view: (id: string) => void;
  albums: Album[];
  access: Access;
  changeAccess: (access: Access) => Promise<void>;
  close: () => void;
  finish: (change: CatalogChange, preview: AlbumPreview | null) => void;
};
type Mode = "cover" | "rename" | "remove" | "purge" | "purgeAll";
export function AlbumMenu({
  target,
  view,
  albums,
  access,
  changeAccess,
  close,
  finish,
  ...cover
}: Props) {
  const { album, x, y } = target;
  const menu = useRef<HTMLDialogElement>(null);
  const [mode, choose] = useState<Mode | null>(null);
  const [name, rename] = useState(album.title);
  const [preview, show] = useState<AlbumPreview | null>(null);
  const [answer, typeAnswer] = useState("");
  const [busy, setBusy] = useState("");
  const [error, fail] = useState("");
  const [stopping, stop] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    const el = menu.current;
    if (!el) return;
    el.showModal();
    el.style.left =
      Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 5)) + "px";
    el.style.top =
      Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 5)) + "px";
  }, []);
  if (!mode)
    return (
      <dialog
        ref={menu}
        className="context album-menu"
        aria-label={ui.manageAlbum + " " + album.title}
        onCancel={close}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            const buttons = Array.from(
              e.currentTarget.querySelectorAll("button"),
            );
            buttons[
              (buttons.indexOf(document.activeElement as HTMLButtonElement) +
                (e.key === "ArrowUp" ? buttons.length - 1 : 1)) %
                buttons.length
            ].focus();
          }
        }}
      >
        <strong>{album.title}</strong>
        <button
          title={ui.viewAlbumInBrowser}
          onClick={() => {
            close();
            view(album.id);
          }}
        >
          <ExternalLink size={14} />
          {ui.openInFlickr}
        </button>
        <button
          title={ui.editAlbumNameKeepPhotoTitles}
          onClick={() => choose("rename")}
        >
          <Pencil size={14} />
          {ui.renameAlbum}
        </button>
        <button
          title={ui.selectAPhotoFromTheAlbum}
          onClick={() => choose("cover")}
        >
          <Image size={14} />
          {ui.changeAlbumCover}
        </button>
        <button
          title={ui.albumDeleteOptions}
          className="danger"
          onClick={() => choose("remove")}
        >
          <Trash2 size={14} />
          {ui.deleteAlbum}
        </button>
      </dialog>
    );
  if (mode === "cover")
    return (
      <AlbumCover
        {...cover}
        album={album}
        access={access}
        changeAccess={changeAccess}
        close={close}
      />
    );
  const purge = mode === "purge" || mode === "purgeAll";
  const editing = mode === "rename";
  const required = purge ? "delete" : "write";
  const allowed = purge ? access === "delete" : access !== "read";
  const canStop = purge && allowed;
  const canonical = preview ? confirmationFor(preview) : "";
  const typed = challenge(canonical);
  const targetCount = preview
    ? preview.total + (preview.includeVideos ? preview.videos : 0)
    : 0;
  const batch = preview && preview.photos.length < targetCount;
  const summary =
    preview &&
    mediaCounts(
      preview.photos.length,
      preview.photos.filter((p) => p.video).length,
    );
  const shared = preview?.photos.filter((row) => row.others.length) ?? [];
  const names = new Map(albums.map((a) => [a.id, a.title]));
  const params = { id: album.id, expected: album.title };
  function discard() {
    if (preview) void invoke("discard_album_preview").catch(() => {});
    show(null);
    typeAnswer("");
    fail("");
  }
  function dismiss() {
    if (running.current) return;
    discard();
    close();
  }
  async function submit() {
    if (running.current) return;
    running.current = true;
    stop(false);
    fail("");
    let onProgress: Channel<string> | undefined;
    try {
      if (!allowed) {
        setBusy(ui.completeFlickrAuthorizationInYourBrowser);
        await changeAccess(required);
        return;
      }
      if (editing && !validName(name, album.title)) return;
      if (purge && preview && (!typed || answer !== typed)) return;
      onProgress = new Channel<string>();
      onProgress.onmessage = setBusy;
      if (purge && !preview) {
        setBusy(ui.loadingAlbumAndMediaList);
        show(
          await invoke<AlbumPreview>("preview_album_removal", {
            ...params,
            includeVideos: mode === "purgeAll",
            onProgress,
          }),
        );
        return;
      }
      const action: AlbumAction = editing
        ? { kind: "rename", title: name.trim() }
        : purge && preview
          ? {
              kind: "purge",
              token: preview.token,
              confirmation: checkedAnswer(canonical, answer),
            }
          : { kind: "remove" };
      setBusy(
        editing
          ? ui.renamingAndVerifyingAlbumDescription
          : purge
            ? ui.recheckingDeletionScope
            : ui.removingAlbumAndVerifying,
      );
      let result: AlbumOutcome;
      try {
        result = await invoke<AlbumOutcome>("manage_album", {
          ...params,
          action,
          onProgress,
        });
      } catch (e) {
        result = {
          removed: false,
          renamed: null,
          deleted: [],
          error: String(e) + (" " + ui.pleaseCheckFlickrStatusDoNot),
        };
      }
      finish(catalogChange(album, action, result), preview);
    } catch (e) {
      fail(String(e));
    } finally {
      if (onProgress) onProgress.onmessage = () => {};
      running.current = false;
      setBusy("");
    }
  }
  return (
    <Modal
      title={editing ? ui.renameAlbum : ui.deleteAlbum}
      close={dismiss}
      locked={!!busy}
    >
      <div className="album-editor">
        <div className="photo-identity">
          <Folder size={24} />
          <div>
            <strong>{album.title}</strong>
            <small>
              {ui.albumID} {album.id}　·　{preview?.total ?? album.count}{" "}
              {ui.photos2}
              {(preview?.videos ?? album.videos) != null
                ? "　·　" +
                  (preview?.videos ?? album.videos) +
                  (" " + ui.videos)
                : ""}
            </small>
          </div>
        </div>
        {editing ? (
          <>
            <label>
              {ui.newAlbumName}
              <input
                autoFocus
                value={name}
                disabled={!!busy}
                onFocus={(e) => e.target.select()}
                onChange={(e) => rename(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    allowed
                  )
                    void submit();
                }}
              />
            </label>
            <small>{ui.keepAlbumDescriptionCoverAndPhoto}</small>
          </>
        ) : (
          <>
            <fieldset disabled={!!busy}>
              <legend>{ui.deletionScope}</legend>
              {(["remove", "purge", "purgeAll"] as const).map((key) => (
                <label key={key} className="consent">
                  <input
                    type="radio"
                    name="removal"
                    checked={mode === key}
                    onChange={() => {
                      discard();
                      choose(key);
                    }}
                  />
                  <span>
                    {key === "remove"
                      ? ui.removeAlbumOnly
                      : key === "purge"
                        ? ui.alsoDeletePhotos
                        : ui.alsoDeletePhotosAndVideos}
                    <small>
                      {key === "remove"
                        ? ui.allPhotosAndVideosStayIn
                        : key === "purge"
                          ? ui.permanentlyDeletePhotosVideosStayIn
                          : ui.permanentlyDeleteAllPhotosAndVideos}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            {purge && !preview && (
              <p className="risk">{ui.thisAppliesToTheEntireAlbum}</p>
            )}
            {purge && preview && (
              <>
                <p className="risk">
                  {batch
                    ? ui.permanentlyDeleteThisBatchOf +
                      " " +
                      summary +
                      (ui.total + " ") +
                      targetCount +
                      (" " + ui.itemsTheAlbumWillRemainReview)
                    : ui.removeTheAlbumAndPermanentlyDelete +
                      " " +
                      summary +
                      "。"}
                  {!preview.includeVideos &&
                    preview.videos > 0 &&
                    ui.videosStayInYourLibrary}
                  {ui.ofThese} {shared.length} {ui.itemsAlsoAppearInOtherAlbums}
                </p>
                <details className="manifest" open={shared.length > 0}>
                  <summary>
                    {ui.itemsAndOtherAffectedAlbums}
                    {preview.photos.length} {ui.items2}
                  </summary>
                  <div>
                    {[
                      ...shared,
                      ...preview.photos.filter((p) => !p.others.length),
                    ].map((p) => (
                      <p key={p.id}>
                        {p.video ? ui.video : ui.photo} ·{" "}
                        {p.title || ui.untitled} · {p.id}
                        {p.others.length > 0 && (
                          <small>
                            {ui.alsoRemoveFrom}{" "}
                            {albumLabels(p.others, names)
                              .map(
                                ({ id, title }) =>
                                  "「" + title + "」(" + id + ")",
                              )
                              .join("、")}{" "}
                            {ui.delete}
                          </small>
                        )}
                      </p>
                    ))}
                  </div>
                </details>
                <label>
                  {ui.type}
                  {typed}
                  {ui.toConfirmPermanentDeletion}
                  <input
                    autoComplete="off"
                    disabled={!!busy}
                    value={answer}
                    onChange={(e) => typeAnswer(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        {error && (
          <p className="bad" role="alert">
            <Problem reason={error} />
          </p>
        )}
        {busy && (
          <p className="album-work" role="status">
            <LoaderCircle className="spin" size={14} />
            {stopping ? ui.stoppingWaitingForCurrentRequestTo : busy}
          </p>
        )}
        <div className="buttons">
          {busy && canStop ? (
            <button
              title={ui.stopProcessingTheNextPhotoCompleted}
              disabled={stopping}
              onClick={() => {
                stop(true);
                void invoke("stop_album_work").catch((e) => {
                  stop(false);
                  fail(String(e));
                });
              }}
            >
              {ui.stopAfterCurrentItem}
            </button>
          ) : (
            <button
              title={ui.cancelThisStepAndReturn}
              disabled={!!busy}
              onClick={dismiss}
            >
              {ui.cancel}
            </button>
          )}
          <button
            title={
              !allowed
                ? ui.reauthorizeToContinueOperation
                : editing
                  ? ui.saveNewAlbumName
                  : purge
                    ? ui.verifyDeletionRangePermanentDeleteCannot
                    : ui.removeEntireAlbumKeepPhotos
            }
            className={
              allowed && (mode === "remove" || preview) ? "delete-final" : "cta"
            }
            disabled={
              !!busy ||
              (allowed &&
                (editing
                  ? !validName(name, album.title)
                  : purge && !!preview && answer !== typed))
            }
            onClick={() => void submit()}
          >
            {!allowed
              ? purge
                ? ui.switchToManagementAndDelete
                : ui.switchToEditAndManage
              : editing
                ? ui.confirmRename
                : !purge
                  ? ui.confirmRemoveAlbum
                  : !preview
                    ? mode === "purgeAll"
                      ? ui.reviewAlbumMedia
                      : ui.verifyPhotoList
                    : batch
                      ? ui.permanentlyDeleteThisBatch
                      : mode === "purgeAll"
                        ? ui.permanentlyDeleteAlbumAndAllMedia
                        : ui.permanentlyDeleteAlbumAndPhotos}
          </button>
        </div>
      </div>
    </Modal>
  );
}
