import { ui, language } from "./i18n";
import { syncMembership } from "./localCache";
import { Problem } from "./problem";
import { albumLabels } from "./albumAdmin";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { photoId, comparison } from "./sync";

type Photo = { id: string; title: string; date: string };
type Result = {
  account: string;
  info: (Photo & { thumb: string }) | null;
  albums: string[] | null;
  warning: string | null;
};
export function SyncDialog({
  initial,
  photos,
  albums,
  close,
}: {
  initial: string;
  photos: Photo[];
  albums: { id: string; title: string }[];
  close: () => void;
}) {
  const [value, setValue] = useState(initial);
  const id = photoId(value);
  const [result, show] = useState<(Result & { time: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const local = photos.find((p) => p.id === id);
  async function check() {
    if (!id || busy) return;
    setBusy(true);
    fail("");
    show(null);
    try {
      const data = await invoke<Result>("check_sync", { id });
      syncMembership(id, data.albums);
      show({ ...data, time: new Date().toLocaleString(language) });
    } catch (e) {
      fail(ui.cannotVerifyDoNotResendChanges + String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={ui.verifySync} close={close} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label>
          {ui.flickrPhotoIDOrShareURL}
          <input
            autoFocus
            disabled={busy}
            value={value}
            placeholder={ui.enterNumberIDFlickrComOr}
            onChange={(e) => {
              setValue(e.target.value);
              show(null);
              fail("");
            }}
          />
        </label>
        <small>{ui.readOnlyQuery1To2}</small>
        {value.trim() && !id && (
          <p className="bad">{ui.enterNumberIDFullPhotoURL}</p>
        )}
        {result && (
          <section role="status">
            <h3>
              {result.info ? ui.flickrStillHasThisPhoto : ui.flickrAlbum} · {id}
            </h3>
            <small>
              {ui.account} {result.account}　·　{result.time}
            </small>
            <p>
              <strong>{comparison(local, result.info)}</strong>
            </p>
            {local && (
              <p>
                {ui.desktopList}　{local.title || ui.untitled}
                <br />
                {local.date || ui.unknownShootingTime}
              </p>
            )}
            {result.info && (
              <p>
                Flickr　{result.info.title || ui.untitled}
                <br />
                {result.info.date || ui.unknownShootingTime}
              </p>
            )}
            {result.albums && (
              <>
                <h3>
                  {ui.flickrAlbumMembership} {result.albums.length}
                </h3>
                <p>
                  {albumLabels(
                    result.albums,
                    new Map(albums.map((a) => [a.id, a.title])),
                  )
                    .map(({ id, title }) => title + "（" + id + "）")
                    .join("\n") || ui.notInAlbum}
                </p>
                <small>{ui.albumNameFromDesktopListPlease}</small>
              </>
            )}
            {result.warning && (
              <p className="bad">
                {ui.albumNotVerified}
                {result.warning}
              </p>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="bad">
            <Problem reason={error} />
          </p>
        )}
        <div className="buttons">
          {result?.info && (
            <button
              title={ui.goToFlickrToViewThis}
              type="button"
              disabled={busy}
              onClick={() =>
                void invoke("view_photo", { id }).catch((e) => fail(String(e)))
              }
            >
              {ui.openFlickr}
            </button>
          )}
          <button
            title={ui.readOnlyCompareWithLatestFlickr}
            type="submit"
            disabled={!id || busy}
            className="cta"
          >
            {busy ? ui.verifying : result ? ui.reQuery : ui.queryFlickr}
          </button>
        </div>
      </form>
    </Modal>
  );
}
