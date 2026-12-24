import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Folder } from "lucide-react";
import { sets, cacheVersion, watchCache } from "./localCache";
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
  const version = useSyncExternalStore(watchCache, cacheVersion);
  const [result, setResult] = useState<{
    version: number;
    ids: string[];
    error?: string;
  }>();
  const current = result?.version === version ? result : undefined;
  useEffect(() => {
    if (paused || current) return;
    let live = true;
    const timer = setTimeout(() => {
      sets(id)
        .then((ids) => {
          if (live) setResult({ version, ids: [...new Set(ids)] });
        })
        .catch((error) => {
          if (live) setResult({ version, ids: [], error: String(error) });
        });
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, paused, version, current]);
  const names = useMemo(
    () => new Map(albums.map((a) => [a.id, a.title])),
    [albums],
  );
  const rows = useMemo(
    () => current && albumLabels(current.ids, names),
    [names, current],
  );
  return (
    <section className="memberships" aria-label="所屬相簿">
      <strong>
        所屬相簿{current && !current.error && " · " + current.ids.length}
      </strong>
      {!current ? (
        <small role="status">{paused ? "作業完成後查詢" : "讀取中…"}</small>
      ) : current.error ? (
        <div role="alert">
          <small>目前無法確認所屬相簿。{current.error}</small>
          <button
            type="button"
            disabled={paused}
            title="重新讀取此項目的所屬相簿"
            onClick={() => setResult(undefined)}
          >
            重試
          </button>
        </div>
      ) : !rows?.length ? (
        <small>未加入任何相簿</small>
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
