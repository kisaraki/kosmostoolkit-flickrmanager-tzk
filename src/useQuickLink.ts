import { ui } from "./i18n";
import { useEffect, useMemo, useRef } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { TransferLane } from "./transferQueue";
import {
  canChange,
  publicRows,
  type UploadItem,
  type QuickAction,
  type QuickView,
} from "./quickUpload";

let revision = 0;
function send(view: QuickView | null) {
  void emitTo("quick-upload", "quick-state", view).catch(() => {});
}

// The main pane remains mounted while browsing, even when the workspace is
// minimized. Only it may stage files, start the four workers or sync Flickr.
export function useQuickLink({
  rows,
  lanes,
  readOnly,
  busy,
  confirm,
  message,
  changeReadOnly,
  remove,
  stage,
  start,
  complete,
}: {
  rows: UploadItem[];
  lanes: TransferLane[];
  readOnly: boolean;
  busy: boolean;
  confirm: boolean;
  message: string;
  changeReadOnly: (value: boolean) => void;
  remove: (item: UploadItem) => void;
  stage: (token: number) => void;
  start: () => void;
  complete: (clear: boolean) => void;
}) {
  // A delayed menu click must not act on a new batch or a different account.
  const version = useMemo(() => ++revision, [rows, readOnly, busy, confirm]);
  const current = useRef({
    publish: () => {},
    act: (_action: QuickAction) => {},
    drop: (_id: number) => {},
  });
  const flags = { revision: version, readOnly, busy, confirm };
  function publish(notice = message) {
    const sending = new Set(lanes.flatMap((l) => (l.item ? [l.item.id] : [])));
    send({ ...flags, rows: publicRows(rows, sending), message: notice });
  }
  current.current = {
    publish,
    act(action) {
      if (action.type === "refresh" || action.revision !== version)
        return publish();
      if (busy) return;
      if (confirm) {
        if (action.type === "keep" || action.type === "clear")
          complete(action.type === "clear");
        return;
      }
      if (document.querySelector("dialog[open]"))
        return publish(ui.pleaseCloseTheDialogBoxOf);
      if (action.type === "readonly") return changeReadOnly(action.value);
      if (!canChange(flags, action.revision)) return;
      if (action.type === "start") start();
      if (action.type === "remove") {
        const item = rows.find((r) => r.id === action.id);
        if (item) remove(item);
      }
    },
    drop(id) {
      if (readOnly || confirm) return;
      if (document.querySelector("dialog[open]"))
        return publish(ui.pleaseCloseTheDialogBoxOf);
      stage(id);
    },
  };
  useEffect(() => {
    let stopped = false;
    const events = [
      listen<QuickAction>(
        "quick-action",
        ({ payload }) => {
          if (!stopped) current.current.act(payload);
        },
        { target: "main" },
      ),
      listen<[number, number, number]>(
        "quick-drop",
        ({ payload }) => {
          if (!stopped) current.current.drop(payload[0]);
        },
        { target: "main" },
      ),
    ];
    void Promise.all(events)
      .then(() => {
        if (!stopped) current.current.publish();
      })
      .catch(() => send(null));
    return () => {
      stopped = true;
      for (const event of events)
        void event.then((off) => off()).catch(() => {});
      send(null);
    };
  }, []);
  // Coalesce bursts of worker receipts. Send no local paths or account IDs.
  const scheduled = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (scheduled.current !== undefined) return;
    scheduled.current = window.setTimeout(
      () => {
        scheduled.current = undefined;
        current.current.publish();
      },
      lanes.length ? 100 : 0,
    );
  }, [version, lanes, message]);
  useEffect(() => () => clearTimeout(scheduled.current), []);
}
