import { ui } from "./i18n";
import type { Activity } from "./libraryIndex";
export function signal(
  activity: Activity | null,
  kind: "index" | "sync",
  provisional = false,
) {
  if (activity?.catalog && kind === "sync")
    return { color: "amber", text: ui.albumListNeedsUpdatingStillBrowse };
  if (activity?.deferred)
    return { color: "amber", text: ui.albumMembershipHasNotBeenConfirmed };
  if (!activity && provisional)
    return {
      color: "amber",
      text: ui.flickrTotalCountDiffersFromReceived,
    };
  const index = kind === "index";
  if (!activity || !(index ? activity.rebuilding : activity.syncing))
    return { color: "green", text: ui.noManualOperationRequired };
  if (activity.error)
    return {
      color: "red",
      text: index
        ? ui.pleaseManuallyRebuildImmediately
        : ui.pleaseManuallySyncImmediately,
    };
  return {
    color: "blue",
    text: activity.paused
      ? ui.hasBeenPausedPleasePressContinue
      : activity.waiting
        ? ui.waitingForQuotaWillAutoRetry
        : index
          ? ui.automaticallyRebuilding
          : ui.automaticallySyncing,
  };
}

// The sync light is the sole list refresh action. Preserve the failed job's
// scope on retry. A pending membership check has its own read-only control.
export function syncCommand(
  activity: Activity | null,
  scope: "list" | "day" | "page",
  membershipRetry: boolean,
) {
  if (activity?.error && !(activity.deferred && membershipRetry))
    return {
      label:
        activity.deferred || activity.catalog ? ui.refreshList : ui.retrySync,
      retry: true,
      full: !!activity.rebuilding,
    };
  return {
    label:
      scope === "list"
        ? ui.refresh
        : scope === "day"
          ? ui.syncGroup
          : ui.syncThisPageDate,
    retry: false,
    full: false,
  };
}
