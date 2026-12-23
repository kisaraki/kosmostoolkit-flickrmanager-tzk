import { Problem } from "./problem";
import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, X } from "lucide-react";

export type Notice = {
  text: string;
  problem?: boolean;
  success?: boolean;
  running?: boolean;
  retry?: () => void;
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
        {notice.problem ? (
          <Problem
            reason={notice.text}
            summary={
              notice.retry
                ? "尚有照片未確認，已停止自動查詢。請勿重送變更，稍後可只重查未確認的照片。"
                : undefined
            }
          />
        ) : (
          notice.text
        )}
      </span>
      {notice.retry && (
        <button
          title="只讀取尚未確認的相簿歸屬一次，不會重新加入或解除照片"
          onClick={notice.retry}
        >
          只重查歸屬
        </button>
      )}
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
