import { ui } from "./i18n";
import { Problem } from "./problem";
import { useState } from "react";
import { Modal } from "./shared";
import { validName, type Album } from "./albumAdmin";

export function DraftAlbum({
  draft,
  close,
  save,
  publish,
  count,
  canWrite,
}: {
  draft: Album | "new";
  close: () => void;
  save: (album: Album | null) => void;
  publish: () => void;
  count: number;
  canWrite: boolean;
}) {
  const creating = draft === "new";
  const old = creating ? "" : draft.title;
  const [name, setName] = useState(old);
  const [removing, remove] = useState(false);
  const [error, fail] = useState("");
  const ok = validName(name, old);
  function submit() {
    try {
      if (removing) save(null);
      else if (ok)
        save({
          id: creating
            ? "@local-" + crypto.getRandomValues(new Uint32Array(4)).join("-")
            : draft.id,
          title: name.trim(),
          created: creating ? Math.floor(Date.now() / 1000) : draft.created,
          count: 0,
          videos: 0,
        });
    } catch (e) {
      fail(String(e));
    }
  }
  return (
    <Modal
      title={
        creating
          ? ui.createEmptyAlbum
          : removing
            ? ui.removeLocalEmptyAlbum3
            : ui.localEmptyAlbum
      }
      close={close}
    >
      {removing ? (
        <p>
          {ui.removeLocalEmptyAlbum2}
          {old}
          {ui.flickrLibraryAndFilmstripPhotosWill}
        </p>
      ) : (
        <>
          <label>
            {ui.albumName}
            <input
              maxLength={255}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
              }}
            />
          </label>
          <p>{ui.flickrRequiresAtLeastOnePhoto}</p>
          {!creating && (
            <button
              title={ui.selectCoverAndCreateAlbumOn}
              disabled={name !== old || !count || !canWrite}
              onClick={publish}
            >
              {!count
                ? ui.addPhotosToFilmstrip
                : !canWrite
                  ? ui.switchToEditMode
                  : ui.addToFilmstrip +
                    " " +
                    count +
                    (" " + ui.addPhotoAndSelectCover)}
            </button>
          )}
        </>
      )}
      {error && (
        <p className="bad">
          <Problem reason={error} />
        </p>
      )}
      <div className="buttons">
        {!creating && !removing && (
          <button
            title={ui.removeLocalEmptyAlbum}
            className="danger"
            onClick={() => remove(true)}
          >
            {ui.removeEmptyAlbum}
          </button>
        )}
        <button title={ui.cancelThisStepAndReturn} onClick={close}>
          {ui.cancel}
        </button>
        <button
          title={removing ? ui.removeLocalAlbumName : ui.saveLocalAlbumName}
          className={removing ? "danger" : "cta"}
          disabled={!removing && !ok}
          onClick={submit}
        >
          {removing
            ? ui.confirmRemoval
            : creating
              ? ui.createLocalEmptyAlbum
              : ui.renameAlbum}
        </button>
      </div>
    </Modal>
  );
}
