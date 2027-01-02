import { ui } from "./i18n";
import { automaticRemovalLimit } from "./albumVerifier";
import { sets as cachedSets } from "./localCache";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./shared";
import { albumList, type Album } from "./albumAdmin";
import type { Basket } from "./basket";
import { memberships, matchingSources, type Origins } from "./removal";
import { Problem } from "./problem";

export function RemoveDialog({
  basket,
  canWrite,
  albums,
  src,
  close,
  submit,
}: {
  basket: Basket;
  canWrite: boolean;
  albums: Album[];
  src: string;
  close: () => void;
  submit: (groups: Origins) => void;
}) {
  const [snapshot] = useState(() => new Map(basket));
  const rows = useRef(new Map<string, string[]>());
  const [done, progress] = useState(0);
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const [source, choose] = useState("");
  const [preview, confirm] = useState(false);
  const [left, budget] = useState(0);
  const [ready, finish] = useState(false);
  useEffect(() => {
    let stopped = false;
    async function run() {
      for (const id of snapshot.keys()) {
        if (stopped) return;
        if (rows.current.has(id)) continue;
        const sets = await cachedSets(id);
        if (stopped) return;
        rows.current.set(id, sets);
        progress(rows.current.size);
      }
      const used = await invoke<number>("usage");
      if (stopped) return;
      budget(Math.max(0, 3000 - used));
      const union = memberships(rows.current);
      if (union.has(src) && albums.some((a) => a.id === src)) choose(src);
      else if (union.size === 1) choose([...union.keys()][0]);
      finish(true);
    }
    void run().catch((e) => {
      if (!stopped) fail(String(e));
    });
    return () => {
      stopped = true;
    };
  }, [snapshot, attempt]);
  const union = ready ? memberships(rows.current) : new Map<string, string[]>();
  const options = ready
    ? albumList(
        albums.filter((a) => union.has(a.id)),
        [],
      )
    : [];
  const names = new Map(options.map((a) => [a.id, a.title]));
  const groups = ready ? matchingSources(rows.current, source, snapshot) : [];
  const multiple =
    ready &&
    new Set([...snapshot.values()].map((x) => x.source)).size > 1 &&
    [...snapshot].every(
      ([id, x]) =>
        names.has(x.source) && rows.current.get(id)?.includes(x.source),
    );
  const matched = new Set(groups.flatMap(([, ids]) => ids));
  const min = groups.reduce(
    (n, [, ids]) => n + Math.ceil(ids.length / 50) + 2,
    0,
  );
  const valid =
    ready &&
    matched.size > 0 &&
    matched.size <= 2900 &&
    left >= min &&
    groups.every(([id]) => names.has(id));
  return (
    <Modal
      title={ui.removeAlbumFilmstrip + " " + snapshot.size + (" " + ui.items3)}
      close={close}
    >
      {!ready ? (
        <>
          <p role="status">
            {ui.compareFlickrAlbumMembership}　{done} / {snapshot.size}{" "}
            {ui.items3}
          </p>
          <progress max={snapshot.size} value={done} />
          <p>
            {ui.maximumUsage} {snapshot.size} {ui.nextFlickrQueryCacheIsValid}
          </p>
          {error && (
            <Problem
              reason={error}
              summary={ui.sourceComparisonNotCompletedNoItems}
            />
          )}
        </>
      ) : !options.length ? (
        <p>
          {union.size
            ? ui.albumListHasChangedPleaseClose
            : ui.theseSelectedItemsDoNotHave}
        </p>
      ) : (
        <>
          {!preview && (
            <label>
              {ui.sourceAlbum}
              <select value={source} onChange={(e) => choose(e.target.value)}>
                <option value="">{ui.selectAlbumToRemove}</option>
                {multiple && (
                  <option value="@origins">{ui.sourceByFilmstrip2}</option>
                )}
                {options.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} · {union.get(a.id)?.length} {ui.entryID} {a.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {union.size > options.length && <p>{ui.someAlbumsAreNotInThe}</p>}
          {source && (
            <>
              <p role="status">
                <strong>
                  {ui.sourceMatches} {matched.size} {ui.entrySourceDoesNotMatch}{" "}
                  {snapshot.size - matched.size} {ui.items3}
                </strong>
              </p>
              {preview &&
                groups.map(([id, ids]) => (
                  <p key={id}>
                    「{names.get(id)}」（{id}
                    {ui.remove2} {ids.length} {ui.items3}
                  </p>
                ))}
              <p>{ui.removeOnlyEntriesThatMatchThe}</p>
              {[true, false].map((hit) => (
                <details key={String(hit)} className="manifest">
                  <summary>
                    {hit ? ui.removeFrom : ui.keepInFilmstrip} ·{" "}
                    {hit ? matched.size : snapshot.size - matched.size}{" "}
                    {ui.items3}
                  </summary>
                  <div>
                    {[...snapshot]
                      .filter(([id]) => matched.has(id) === hit)
                      .map(([id, { photo }]) => (
                        <span key={id}>
                          {photo.title || ui.untitled} · {id}
                        </span>
                      ))}
                  </div>
                </details>
              ))}
              {canWrite && (
                <>
                  <p>
                    {ui.beforeSendingCheckTheSourceList} {automaticRemovalLimit}{" "}
                    {ui.checkedWithinTheNumberOfEntries}
                  </p>
                  <p>
                    {ui.atLeast2} {min} {ui.timesDependingOnTheNumberOf} {left}{" "}
                    {ui.times2}
                  </p>
                </>
              )}
              {canWrite && (matched.size > 2900 || min > left) ? (
                <p className="bad">{ui.exceedingTheBatchLimitOrRemaining}</p>
              ) : null}
            </>
          )}
        </>
      )}
      <div className="buttons">
        <button title={ui.cancelThisStepAndReturn} onClick={close}>
          {ui.cancel}
        </button>
        {error && (
          <button
            title={ui.continueToCheckTheUncompletedEntries}
            onClick={() => {
              fail("");
              retry((n) => n + 1);
            }}
          >
            {ui.continueComparing}
          </button>
        )}
        {preview && (
          <button
            title={ui.goBackToThePreviousStep}
            onClick={() => confirm(false)}
          >
            {ui.goBack}
          </button>
        )}
        {canWrite && ready && options.length > 0 && (
          <button
            title={
              preview
                ? ui.removeMatchingItems
                : ui.verifySourceNumberOfMatchesAnd
            }
            className="cta"
            disabled={!valid}
            onClick={() => (preview ? submit(groups) : confirm(true))}
          >
            {preview
              ? ui.confirmRemoval2 + " " + matched.size + (" " + ui.items3)
              : ui.previewChanges}
          </button>
        )}
      </div>
    </Modal>
  );
}
