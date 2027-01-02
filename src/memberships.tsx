import { ui } from "./i18n";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Folder } from "lucide-react";
import { grace, needsRefresh } from "./membershipIndex";
import { sets, membership, observeFocus, watchCache } from "./localCache";
import { albumLabels, type Album } from "./albumAdmin";

// The inspector follows the focused media ID, not the multi-album selection.
export function Memberships({
  id,
  albums,
  open,
  paused,
}: {
  id: string;
  albums: Album[];
  open: (id: string) => void;
  paused: boolean;
}) {
  const row = useSyncExternalStore(watchCache, () => membership(id));
  const [failure, fail] = useState<{ row: typeof row; message: string }>();
  const [tick, refresh] = useState(0);
  const error = failure && failure.row === row ? failure.message : "";
  const now = Date.now();
  const stale = !!row && needsRefresh(row, now);
  const current = row && row.expires + grace > now ? row : undefined;
  useEffect(() => observeFocus(id), [id]);
  useEffect(() => {
    if (!current) return;
    const next = current.expires + (stale ? grace : 0);
    const timer = setTimeout(
      () => refresh((t) => t + 1),
      Math.max(1, next - Date.now() + 1),
    );
    return () => clearTimeout(timer);
  }, [current, stale, tick]);
  useEffect(() => {
    if (paused || error || (row && !stale)) return;
    let live = true;
    // Cached labels paint in the first render. Only network misses are delayed.
    const timer = setTimeout(() => {
      sets(id).catch((e) => {
        if (live) fail({ row, message: String(e) });
      });
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, row, paused, error, stale]);
  const names = useMemo(
    () => new Map(albums.map((a) => [a.id, a.title])),
    [albums],
  );
  const rows = useMemo(
    () => current && albumLabels(current.ids, names),
    [names, current],
  );
  return (
    <section className="memberships" aria-label={ui.albumMembership2}>
      <strong>
        {ui.albumMembership2}
        {current && " · " + current.ids.length}
      </strong>
      {error && (
        <div role="alert">
          <small>
            {current
              ? ui.updateFailedWillKeepLastRecord
              : ui.currentlyUnableToConfirmAlbumMembership}
            {error}
          </small>
          <button
            type="button"
            disabled={paused}
            title={ui.reReadTheAlbumThisItem}
            onClick={() => fail(undefined)}
          >
            {ui.retry}
          </button>
        </div>
      )}
      {current && stale && !error && (
        <small role="status">
          {paused ? ui.lastRecordUpdatedAfterCompletion : ui.lastRecordUpdating}
        </small>
      )}
      {!current ? (
        !error && (
          <small role="status">
            {paused ? ui.queryAfterCompletion : ui.loading}
          </small>
        )
      ) : !rows?.length ? (
        <small>{stale ? ui.noAlbumAddedWhenLastQuery : ui.noAlbumAdded}</small>
      ) : (
        <ul>
          {rows.map(({ id: key, title }, index) => {
            const duplicate =
              rows[index - 1]?.title === title ||
              rows[index + 1]?.title === title;
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={paused || !names.has(key)}
                  title={title + " · Flickr ID " + key}
                  onClick={() => open(key)}
                >
                  <Folder size={13} />
                  <span>
                    {title}
                    {(duplicate || !names.get(key)) && " · " + key}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
