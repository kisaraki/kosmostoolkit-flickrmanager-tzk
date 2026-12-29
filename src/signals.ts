import type { Activity } from "./libraryIndex";
export function signal(
  activity: Activity | null,
  kind: "index" | "sync",
  provisional = false,
) {
  if (activity?.catalog && kind === "sync")
    return { color: "amber", text: "相簿清單待更新，仍可瀏覽已知相簿" };
  if (activity?.deferred)
    return { color: "amber", text: "相簿歸屬尚未確認，請勿重送變更" };
  if (!activity && provisional)
    return {
      color: "amber",
      text: "Flickr 總數與實收筆數不同，可繼續瀏覽，無須重試",
    };
  const index = kind === "index";
  if (!activity || !(index ? activity.rebuilding : activity.syncing))
    return { color: "green", text: "無需手動操作" };
  if (activity.error)
    return { color: "red", text: index ? "請立即手動重建" : "請立即手動同步" };
  return {
    color: "blue",
    text: activity.paused
      ? "已暫停，請按繼續"
      : activity.waiting
        ? "等待額度，自動續行"
        : index
          ? "自動重建中"
          : "自動同步中",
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
      label: activity.deferred || activity.catalog ? "更新清單" : "重試同步",
      retry: true,
      full: !!activity.rebuilding,
    };
  return {
    label:
      scope === "list"
        ? "重新整理"
        : scope === "day"
          ? "同步此群"
          : "同步本頁日期",
    retry: false,
    full: false,
  };
}
