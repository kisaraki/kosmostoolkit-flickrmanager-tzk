import { ui } from "./i18n";
import type { PhotoAction } from "./photoActions";
import type { Basket } from "./basket";

export const albumActions: Record<string, string> = {
  add: ui.addToAlbum,
  create: ui.createAlbum,
  move: ui.moveToAlbum,
  remove: ui.removeFromAlbum,
};
const hints: Record<string, string> = {
  add: ui.addToTargetAlbumKeepOriginal,
  create: ui.createAnAlbumInTheFilmstrip,
  move: ui.moveToAnExistingOrNew,
  remove: ui.removeOnlyItemsMatchingTheSource,
};

export type BatchCommands = {
  busy: boolean;
  browseOnly?: boolean;
  photoCount: number;
  basket: Basket;
  albumBlock: string;
  download: (range?: ReadonlySet<string>) => void;
  begin: (mode: string) => void;
  restore?: (range?: ReadonlySet<string>) => void;
  run: (op: PhotoAction, range?: ReadonlySet<string>) => void;
};

export function BatchActions({
  basket,
  busy,
  browseOnly,
  photoCount,
  albumBlock,
  begin,
  download,
  restore,
  run,
  marked,
  remove,
  cancelRange,
}: BatchCommands & {
  marked: Set<string>;
  remove: (ids: Set<string>) => void;
  cancelRange: () => void;
}) {
  const save = (
    <button
      disabled={busy || browseOnly || !basket.size}
      title={
        marked.size
          ? ui.downloadSelectedRange
          : ui.downloadPhotosAndVideosFromThe
      }
      onClick={() => download(marked.size ? marked : undefined)}
    >
      {ui.download}
    </button>
  );
  // A strip range replaces the whole-basket commands, never changes their scope.
  if (marked.size)
    return (
      <div className={"batch-ops range-ops" + (restore ? " trash-ops" : "")}>
        <button
          title={ui.cancelSelectionDoNotDeleteOriginal}
          disabled={busy}
          onClick={() => remove(marked)}
        >
          {ui.remove} {marked.size} {ui.items3}
        </button>
        <button
          className="danger"
          title={ui.verifySelectedItemsWithinTheRange}
          disabled={busy || browseOnly}
          onClick={() => run("delete", marked)}
        >
          {restore ? ui.permanentlyDeleteSelectedItems : ui.deleteSelectedItems}
        </button>
        {restore ? (
          <button
            title={ui.restoreSelectedRangeAndReturnTo}
            disabled={busy}
            onClick={() => restore(marked)}
          >
            {ui.restore}
          </button>
        ) : null}
        {save}
        <button
          title={ui.cancelRangeKeepAllSelectedItems}
          onClick={cancelRange}
        >
          {ui.clearRange}
        </button>
      </div>
    );
  const photoLocked = photoCount < basket.size;
  const unavailable = busy || browseOnly || !basket.size;
  return (
    <>
      {!restore && (
        <div
          className="batch-ops batch-albums"
          role="group"
          aria-label={ui.albumManagement}
        >
          {Object.entries(albumActions).map(([mode, title]) => (
            <button
              key={mode}
              disabled={unavailable || !!albumBlock}
              title={
                albumBlock ||
                (!basket.size ? ui.pleaseFirstAddSelectedFilmsTo : hints[mode])
              }
              onClick={() => begin(mode)}
            >
              {title}
            </button>
          ))}
        </div>
      )}
      <div
        className="batch-ops batch-media"
        role="group"
        aria-label={restore ? ui.selectedForDeletion : ui.mediaManagement}
      >
        {restore ? (
          <button
            style={{ gridColumn: "1/-1" }}
            title={ui.restoreToOriginalAlbumAndRemove}
            disabled={unavailable}
            onClick={() => restore()}
          >
            {ui.restore}
          </button>
        ) : (
          <>
            <button
              title={
                photoLocked
                  ? ui.pleaseFirstRemoveFilmsFromThe
                  : ui.editTheFlickrTitleOfThe
              }
              disabled={unavailable || photoLocked}
              onClick={() => run("rename")}
            >
              {ui.rename}
            </button>
            <button
              title={
                photoLocked
                  ? ui.pleaseFirstRemoveFilmsFromThe
                  : ui.editEXIFOfEachOriginalFile
              }
              disabled={unavailable || photoLocked}
              onClick={() => run("exif")}
            >
              EXIF
            </button>
          </>
        )}
        <button
          title={
            restore
              ? ui.permanentlyDeleteSelectedFilmsFromThe
              : ui.moveToTheTrashOrPermanently
          }
          className="danger"
          disabled={unavailable}
          onClick={() => run("delete")}
        >
          {restore
            ? ui.permanentlyDelete
            : photoLocked
              ? photoCount
                ? ui.deleteMedia
                : ui.deleteVideo
              : ui.deletePhoto}
        </button>
        {save}
        <button
          title={ui.clearAllSelectedFilmsFromThe}
          disabled={busy || !basket.size}
          onClick={() => remove(new Set(basket.keys()))}
        >
          {restore ? ui.cancelSelection : ui.clear}
        </button>
      </div>
    </>
  );
}
