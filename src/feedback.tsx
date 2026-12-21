import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, X } from "lucide-react";
import type { AlbumIntent } from "./albumChecks";

export type Notice = { text: string; success?: boolean; retry?: AlbumIntent };

export function Progress({ text, stop }: { text: string; stop?: () => void }) {
  const [compact, collapse] = useState(false);
  return (
    <div className="strip feedback">
      <LoaderCircle className="spin" size={15} />
      <span role="status">{compact ? "作業進行中" : text}</span>
      {stop && <button onClick={stop}>讀完本頁停止</button>}
      <button
        className="plain"
        aria-expanded={!compact}
        title="收合不會中斷作業"
        onClick={() => collapse(!compact)}
      >
        {compact ? "顯示進度" : "收合進度"}
      </button>
    </div>
  );
}
export function Result({
  notice,
  dismiss,
  retry,
}: {
  notice: Notice;
  dismiss: (notice: Notice) => void;
  retry: () => void;
}) {
  useEffect(() => {
    if (!notice.success) return;
    const timer = window.setTimeout(() => dismiss(notice), 5000);
    return () => window.clearTimeout(timer);
  }, [notice, dismiss]);
  return (
    <div
      className={notice.success ? "strip feedback success" : "note feedback"}
    >
      {notice.success && <CheckCircle2 size={15} />}
      <span role="status">{notice.text}</span>
      {notice.retry && (
        <button onClick={retry} title="只讀取 Flickr，每次最多核對 20 張">
          再次核對
        </button>
      )}
      <button
        className="plain"
        aria-label="關閉提示"
        title="關閉提示"
        onClick={() => dismiss(notice)}
      >
        <X size={15} />
      </button>
    </div>
  );
}
