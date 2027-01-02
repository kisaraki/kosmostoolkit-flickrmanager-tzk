import { ui, challenge, checkedAnswer } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { mediaCounts } from "./albumAdmin";
import type { Photo } from "./reload";
import type { DeletionPlan } from "./basket";

export const TRASH = "@trash";
export type TrashItem = Photo & {
  originals: { id: string; title: string }[];
  added: number;
  token: string;
  held: boolean;
  first_seen?: string | null;
};
export type TrashPrompt =
  | { kind: "choose"; plan: DeletionPlan }
  | { kind: "restore" | "purge" | "empty" | "import"; items: TrashItem[] };
type Result = {
  items: TrashItem[];
  album?: string | null;
  legacy?: TrashItem[];
  staged: string[];
  deleted: string[];
  restored: Record<string, string[]>;
  affected: string[];
  deferred: number;
  error: string | null;
};
export function trashRequest(
  action: "list" | "open" | "stage" | "import" | "restore" | "purge" | "empty",
  progress: (s: string) => void,
  photos: Photo[] = [],
  confirmation = "",
) {
  const onProgress = new Channel<string>();
  onProgress.onmessage = progress;
  return invoke<Result>("trash_action", {
    action,
    onProgress,
    confirmation,
    targets: photos.map((p) => ({
      id: p.id,
      video: !!p.video,
      token: "token" in p ? p.token : null,
    })),
  });
}
function names(item: TrashItem) {
  return (
    item.originals.map((a) => a.title || a.id).join("、") || ui.noOriginalAlbum
  );
}
export function TrashDetails({ item }: { item?: TrashItem }) {
  if (!item) return null;
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <p>
        {item.first_seen ? ui.firstRead : ui.moveTo}{" "}
        {new Date(item.added).toLocaleString()}
      </p>
      {item.first_seen && <p>{ui.queueByLocalFirstReadTime}</p>}
      <p>
        {ui.originalAlbum}　{names(item)}
      </p>
      {item.held && (
        <p className="risk">{ui.pausedAutoDeletePleaseCheckFlickr}</p>
      )}
    </div>
  );
}
export function TrashMenu({
  point,
  close,
  empty,
  disabled,
}: {
  point: number[];
  close: () => void;
  empty: () => void;
  disabled: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.style.left =
      Math.max(4, Math.min(point[0], innerWidth - el.offsetWidth - 5)) + "px";
    el.style.top =
      Math.max(4, Math.min(point[1], innerHeight - el.offsetHeight - 5)) + "px";
  }, [point]);
  return (
    <dialog
      ref={ref}
      className="context album-menu"
      aria-label={ui.manageTrash}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <button
        className="danger"
        disabled={disabled}
        onClick={empty}
        title={ui.reviewAllItemsBeforePermanentlyDeleting}
      >
        {ui.emptyTrash}
      </button>
    </dialog>
  );
}
export function TrashDialog({
  prompt,
  close,
  direct,
  commit,
}: {
  prompt: TrashPrompt;
  close: () => void;
  direct: (plan: DeletionPlan) => void;
  commit: (text: string) => void;
}) {
  const [text, edit] = useState("");
  const kind = prompt.kind;
  const rows = prompt.kind === "choose" ? prompt.plan.photos : prompt.items;
  const n = rows.length;
  const purge = kind === "purge" || kind === "empty";
  const importing = kind === "import";
  const canonical =
    (importing ? "移入" : kind === "empty" ? "清空" : "永久刪除") +
    " " +
    n +
    " 筆";
  const phrase = challenge(canonical);
  const title = {
    choose: ui.deletionOptions,
    import: ui.importLegacyList2,
    empty: ui.emptyTrash,
    purge: ui.permanentlyDeleteSelectedItems2,
    restore: ui.restoreSelectedItems,
  }[kind];
  return (
    <Modal title={title} close={close}>
      <p>
        <strong>{mediaCounts(n, rows.filter((p) => p.video).length)}</strong>　
        {ui.total2} {n} {ui.items3}
      </p>
      {kind === "choose" || importing ? (
        <>
          <p>
            {importing && ui.theseAreMarkedItemsLeftOn}
            {ui.movingItemsToTheFlickrTrash}
          </p>
          <p className="risk">{ui.onTheFirstConnectionWithDelete}</p>
          <small>
            {ui.readingAlbumsCheckingVersionsAddingItems} {n * 4}{" "}
            {ui.apiRequestsPlusAlbumPages}
          </small>
        </>
      ) : kind === "restore" ? (
        <p>{ui.missingOriginalMembershipsAreRestoredMissing}</p>
      ) : (
        <p className="risk">
          {kind === "empty" ? ui.thisIncludesAllUnselectedAndFiltered : ""}
          {ui.theseOriginalsWillBePermanentlyDeleted}
        </p>
      )}
      <ol
        style={{
          maxHeight: "24vh",
          overflow: "auto",
          paddingLeft: "2.4em",
          overflowWrap: "anywhere",
        }}
      >
        {rows.map((p, i) => (
          <li key={p.id}>
            {p.video ? ui.video : ui.photo}　{p.title || ui.untitled}　·　{p.id}
            {prompt.kind !== "choose" && (
              <small style={{ display: "block" }}>
                {prompt.items[i].first_seen
                  ? ui.firstRead + " "
                  : ui.move2 + " "}
                {new Date(prompt.items[i].added).toLocaleString()}　·　
                {names(prompt.items[i])}
                {prompt.items[i].held ? ui.pendingVerification : ""}
              </small>
            )}
          </li>
        ))}
      </ol>
      {(purge || importing) && (
        <label>
          {ui.enter}
          {phrase}
          {ui.confirm}
          <input
            placeholder={phrase}
            value={text}
            onChange={(e) => edit(e.target.value)}
            autoComplete="off"
          />
        </label>
      )}
      <div className="buttons">
        <button title={ui.closeAndKeepSelection} onClick={close}>
          {ui.cancel}
        </button>
        {prompt.kind === "choose" && (
          <button
            title={ui.reviewPermanentDeletionFromFlickr}
            className="danger"
            onClick={() => direct(prompt.plan)}
          >
            {ui.deletePermanently}
          </button>
        )}
        <button
          className={purge ? "danger" : "cta"}
          disabled={!n || ((purge || importing) && text !== phrase)}
          title={
            purge
              ? ui.confirmPermanentDeletionOfOriginals
              : kind === "restore"
                ? ui.checkAndRestoreOriginalAlbums
                : ui.keepOriginalMembershipsAndAddTo
          }
          onClick={() => commit(checkedAnswer(canonical, text))}
        >
          {kind === "choose"
            ? ui.moveToTrash
            : kind === "restore"
              ? ui.restore
              : title}
        </button>
      </div>
    </Modal>
  );
}
