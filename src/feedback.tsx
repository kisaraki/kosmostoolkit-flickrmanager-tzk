import { ui } from "./i18n";
import { Problem } from "./problem";
import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, X } from "lucide-react";

export type Notice = {
  text: string;
  problem?: boolean;
  success?: boolean;
  running?: boolean;
  retry?: () => void;
  directCount?: number;
  stopReads?: () => void;
};

export function Progress({ text }: { text: string }) {
  const [compact, collapse] = useState(false);
  return (
    <div className="strip feedback">
      <LoaderCircle className="spin" size={15} />
      <span role="status">{compact ? ui.operationInProgress : text}</span>
      <button
        className="plain"
        aria-expanded={!compact}
        title={ui.closeWithoutInterruptingOperation}
        onClick={() => collapse(!compact)}
      >
        {compact ? ui.showProgress : ui.closeProgress}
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
              notice.directCount
                ? ui.unconfirmedSelectionsArePreservedDoNot
                : notice.retry
                  ? ui.thereArePhotosThatAreNot
                  : undefined
            }
          />
        ) : (
          notice.text
        )}
      </span>
      {notice.stopReads && (
        <button
          title={ui.afterTheCurrentCheckIsCompleted}
          onClick={notice.stopReads}
        >
          {ui.stopReChecking}
        </button>
      )}
      {notice.retry && (
        <button
          title={ui.readMembershipOfUnconfirmedAlbumsOnce}
          onClick={notice.retry}
        >
          {notice.directCount
            ? `${ui.verifyIndividuallyUpTo} ${notice.directCount} ${ui.requests}`
            : ui.recheckMembershipOnly}
        </button>
      )}
      <button
        className="plain"
        title={
          notice.running
            ? ui.closePromptVerificationWillContinueIn
            : ui.closePrompt
        }
        aria-label={ui.closePrompt}
        onClick={() => dismiss(notice)}
      >
        <X size={15} />
      </button>
    </div>
  );
}
