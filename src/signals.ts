import type { Activity } from "./libraryIndex";
export function signal(activity: Activity | null, kind: "index" | "sync") {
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
