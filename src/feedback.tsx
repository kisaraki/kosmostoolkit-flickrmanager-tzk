import { Problem } from "./problem";
import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, X } from "lucide-react";

export type Notice = {
  text: string;
  problem?: boolean;
  success?: boolean;
  running?: boolean;
};

export function Progress({ text }: { text: string }) {
  const [compact, collapse] = useState(false);
  return (
    <div className="strip feedback">
      <LoaderCircle className="spin" size={15} />
      <span role="status">{compact ? "作業進行中" : text}</span>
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
}: {
  notice: Notice;
  dismiss: (notice: Notice) => void;
}) {
  useEffect(() => {
    if (!notice.success) return;
    const timer = window.setTimeout(() => dismiss(notice), 5000);
    return () => window.clearTimeout(timer);
  }, [notice, dismiss]);
  return (
    <div
      className={
        notice.running
          ? "strip feedback"
          : notice.success
            ? "strip feedback success"
            : "note feedback"
      }
    >
      {notice.success && <CheckCircle2 size={15} />}
      {notice.running && <LoaderCircle className="spin" size={15} />}
      <span role="status">
        {notice.problem ? <Problem reason={notice.text} /> : notice.text}
      </span>
      <button
        className="plain"
        title={notice.running ? "關閉提示，核實仍會在背景繼續" : "關閉提示"}
        aria-label="關閉提示"
        onClick={() => dismiss(notice)}
      >
        <X size={15} />
      </button>
    </div>
  );
}
