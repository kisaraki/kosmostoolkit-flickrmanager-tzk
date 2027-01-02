import { ui, challenge } from "./i18n";
import {
  info as cachedInfo,
  syncMembership,
  markUncertain,
} from "./localCache";
import { Problem } from "./problem";
import { useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import type { Photo } from "./reload";
import { confirmText, type Access } from "./photoActions";
import { validName, mediaCounts } from "./albumAdmin";
import { numbered, type DeletionPlan } from "./basket";
export type BatchResult = {
  deleted: Set<string>;
  renamed: Map<string, string>;
  error: string;
};
type Row = {
  video: boolean;
  id: string;
  title: string;
  revision: string;
  albums?: string[];
};
function deleteText(id: string, video: boolean) {
  return video ? "刪除影片 " + id : confirmText(id, "delete");
}
export function BatchPhotos({
  photos: items,
  plan,
  label,
  op,
  access,
  changeAccess,
  close,
  finish,
  used,
}: {
  photos: Photo[];
  plan?: DeletionPlan;
  label: (id: string) => string;
  op: "delete" | "rename";
  access: Access;
  changeAccess: (scope: Access) => Promise<void>;
  close: () => void;
  finish: (r: BatchResult) => void;
  used: number;
}) {
  const deleting = op === "delete";
  const mixed = !!plan?.videos && plan.videos < items.length;
  const [includeVideos, include] = useState(false);
  const skipVideos = mixed && !includeVideos;
  const photos = useMemo(
    () => (skipVideos ? items.filter((p) => !p.video) : items),
    [skipVideos, items],
  );
  const count = photos.length;
  const videos = skipVideos ? 0 : (plan?.videos ?? 0);
  const summary = mediaCounts(count, videos);
  const [rows, show] = useState<Row[]>([]);
  const [prefix, setPrefix] = useState("");
  const [answer, type] = useState("");
  const [busy, status] = useState("");
  const [error, fail] = useState("");
  const running = useRef(false),
    stop = useRef(false);
  const allowed = deleting ? access === "delete" : access !== "read";
  const expected =
    count === 1
      ? challenge(deleteText(photos[0].id, !!photos[0].video))
      : ui.delete + " " + summary;
  const ready = count > 0 && rows.length === count;
  const valid = deleting
    ? answer === expected
    : prefix.trim() !== "" && validName(numbered(prefix, count - 1, count), "");
  const estimate = (deleting ? 5 : 4) * count + 2;
  async function submit() {
    if (
      running.current ||
      !count ||
      (allowed && !ready && used + estimate > 3000)
    )
      return;
    running.current = true;
    stop.current = false;
    fail("");
    try {
      if (!allowed) {
        status(ui.pleaseCompleteAuthorizationInTheBrowser);
        await changeAccess(deleting ? "delete" : "write");
        return;
      }
      if (!ready) {
        const next: Row[] = [];
        for (const p of photos) {
          if (stop.current) return;
          status(ui.checkItemVersion + " " + (next.length + 1) + " / " + count);
          if (deleting) {
            const row = await invoke<{
              info: Row | null;
              albums: string[] | null;
              warning?: string;
            }>("check_sync", { id: p.id });
            if (
              !row.info ||
              row.info.id !== p.id ||
              row.info.video !== !!p.video ||
              !row.info.revision ||
              !Array.isArray(row.albums)
            )
              throw Error(
                ui.cannotVerifyItem +
                  " " +
                  p.id +
                  (" " + ui.typeVersionOrMembershipNoItems) +
                  (row.warning ?? ""),
              );
            syncMembership(p.id, row.albums);
            next.push({ ...row.info, albums: row.albums });
          } else next.push(await cachedInfo<Row>(p.id));
        }
        if (!stop.current) show(next);
        return;
      }
      if (!valid) return;
      const result: BatchResult = {
        deleted: new Set(),
        renamed: new Map(),
        error: "",
      };
      let rowId = "";
      try {
        for (const [i, row] of rows.entries()) {
          if (stop.current) {
            result.error = ui.processingStopped;
            break;
          }
          const { id, revision } = row;
          rowId = id;
          status(
            (deleting ? ui.permanentlyDeleting : ui.renaming) +
              (ui.verify + " ") +
              (i + 1) +
              " / " +
              count,
          );
          if (deleting) {
            await invoke("delete_media", {
              video: row.video,
              id,
              revision,
              confirmation: deleteText(id, row.video),
            });
            result.deleted.add(id);
          } else {
            const title = numbered(prefix, i, count);
            if (title !== row.title)
              result.renamed.set(
                id,
                await invoke<string>("rename_photo", { id, revision, title }),
              );
          }
        }
      } catch (e) {
        if (deleting && rowId) markUncertain(new Set([rowId]));
        result.error =
          ui.item +
          " " +
          rowId +
          (" " + ui.notVerified) +
          String(e) +
          (" " + ui.stoppedPleaseCheckFirstDoNot);
      }
      finish(result);
    } catch (e) {
      fail(String(e));
    } finally {
      running.current = false;
      status("");
    }
  }
  return (
    <Modal
      title={
        ui.filmstrip +
        " " +
        (deleting
          ? ui.delete2 + " " + summary
          : ui.albumRename + " " + count + (" " + ui.photos3))
      }
      close={close}
      locked={!!busy}
    >
      <div className="photo-editor">
        {mixed && plan && (
          <label className="consent">
            <input
              type="checkbox"
              checked={includeVideos}
              disabled={!!busy}
              onChange={(e) => {
                include(e.target.checked);
                show([]);
                type("");
                fail("");
              }}
            />
            {ui.permanentlyDelete2} {plan.videos} {ui.videos}
          </label>
        )}
        <p className={deleting ? "risk" : ""}>
          {deleting
            ? (plan?.limited
                ? ui.selectOnlyFromFilmstripKeepItems
                : ui.processEntireFilmstripIncludingItemsOutside) +
              (skipVideos && plan
                ? ui.skip +
                  " " +
                  plan.videos +
                  (" " + ui.partialFilmstripKeepInFilmstrip)
                : "") +
              (ui.confirmAndPermanentlyDeleteFromFlickr + " ") +
              summary +
              ui.cannotBeRecovered
            : ui.addNumbersInOrderOfEntry}
        </p>
        {!deleting && (
          <label>
            {ui.titlePrefix}
            <input
              value={prefix}
              disabled={!!busy}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder={ui.eGTaipeiStreetScene}
            />
          </label>
        )}
        <details className="manifest" open>
          <summary>
            {ready ? ui.readFlickrVersion : ui.currentFilmstrip}
          </summary>
          <div>
            {(ready ? rows : photos).map((p, i) => (
              <span key={p.id}>
                {deleting && (p.video ? ui.video2 + " " : ui.photo2 + " ")}
                {p.title || ui.untitled} · {p.id}
                {plan &&
                  " " +
                    ui.selectedFrom +
                    label(plan.origins.get(p.id) ?? "") +
                    "」"}
                {deleting
                  ? "albums" in p
                    ? " · " + p.albums?.length + (" " + ui.thisAlbum)
                    : ""
                  : prefix.trim()
                    ? " → " + numbered(prefix, i, count)
                    : ""}
              </span>
            ))}
          </div>
        </details>
        {ready && deleting && (
          <label>
            {ui.type}
            {expected}
            {ui.toConfirmPermanentDeletion}
            <input
              placeholder={expected}
              value={answer}
              disabled={!!busy}
              onChange={(e) => type(e.target.value)}
              autoComplete="off"
            />
            {answer && !valid && (
              <small role="status">
                {ui.pleaseEnter}
                {expected}
                {ui.includingSpaces}
              </small>
            )}
          </label>
        )}
        {!ready && (
          <p>
            {ui.atLeast} {estimate} {ui.timesAPIRequestIncludingVersionCheck}
            {used + estimate > 3000
              ? deleting
                ? ui.remainingQuotaIsInsufficientPleaseTry +
                  " " +
                  Math.max(0, Math.floor((3000 - used - 2) / 5)) +
                  (" " + ui.items)
                : ui.remainingQuotaIsInsufficientPleaseReduce
              : ""}
          </p>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
          </p>
        )}
        <div className="buttons">
          {busy ? (
            <button
              title={ui.stopProcessingTheFollowingItemsCompleted}
              onClick={() => {
                stop.current = true;
              }}
            >
              {ui.stopAfterCurrentItem}
            </button>
          ) : (
            <button title={ui.cancelThisStepAndReturn} onClick={close}>
              {ui.cancel}
            </button>
          )}
          <button
            title={
              !allowed
                ? ui.reauthorizeToContinue
                : !ready
                  ? ui.readCloudVersionNoChangesTo
                  : deleting
                    ? ui.permanentlyDeleteItemsInTheList
                    : ui.updateFlickrTitleInOrderOf
            }
            className={deleting && ready ? "delete-final" : "cta"}
            disabled={
              !!busy || (allowed && (!ready ? used + estimate > 3000 : !valid))
            }
            onClick={() => void submit()}
          >
            {!allowed
              ? ui.switchPermissions
              : !ready
                ? videos
                  ? ui.verifyMediaList
                  : ui.verifyPhotoList
                : deleting
                  ? plan?.limited
                    ? ui.permanentlyDeleteSelected + " " + summary
                    : videos
                      ? ui.permanentlyDelete + " " + summary
                      : ui.permanentlyDeleteFilmstripPhotos
                  : ui.confirmBatchRename}
          </button>
        </div>
      </div>
    </Modal>
  );
}
