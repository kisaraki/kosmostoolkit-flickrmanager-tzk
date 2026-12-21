import type { Photo } from "./reload";

export type AlbumIntent = {
  mode: string;
  from: string;
  fromById?: Map<string, string>;
  leaving?: Set<string>;
  to: string;
  ids: Set<string>;
  remaining: string[];
  leave: boolean;
  automatic: boolean;
  title: string;
};
export type Membership = {
  info: Pick<Photo, "date" | "title" | "thumb"> | null;
  albums: string[] | null;
  warning?: string | null;
};

function mismatch(plan: AlbumIntent, row: Membership, id: string) {
  if (row.warning) return row.warning;
  if (!row.info) return "查無照片";
  if (!row.albums) return "無法讀取相簿歸屬";
  if (plan.mode !== "remove" && (!plan.to || !row.albums.includes(plan.to)))
    return "目標相簿尚未列出照片";
  if (plan.mode === "remove" || plan.mode === "move") {
    const from = plan.fromById?.get(id) ?? plan.from;
    if (!from) return "缺少來源相簿 ID";
    if (row.albums.includes(from))
      return plan.mode === "move" ? "已在目標，仍在來源" : "仍在來源相簿";
  }
  return "";
}

// Each pass is read-only. Queue mismatches behind unread photos so that a
// single delayed ID cannot starve the rest of a large selection.
export async function recheck(
  plan: AlbumIntent,
  read: (id: string) => Promise<Membership>,
  progress: (text: string) => void,
  stopped: () => boolean,
  checked?: Membership,
) {
  const rows = new Map<string, Membership>();
  const retry: string[] = [];
  const limit = Math.min(checked ? 1 : 20, plan.remaining.length);
  let problem = "";
  for (const id of plan.remaining.slice(0, limit)) {
    if (stopped()) break;
    progress(
      "正在重新核對相簿歸屬 · 第 " + (rows.size + 1) + " / " + limit + " 張",
    );
    try {
      const row = checked ?? (await read(id));
      rows.set(id, row);
      const reason = mismatch(plan, row, id);
      if (reason) {
        retry.push(id);
        problem ||= "照片 " + id + " " + reason + "。";
      }
      if (row.warning) break;
    } catch (error) {
      problem = "讀取失敗。" + String(error);
      break;
    }
  }
  const remaining = [...plan.remaining.slice(rows.size), ...retry];
  const text = remaining.length
    ? "已核實 " +
      (plan.ids.size - remaining.length) +
      " / " +
      plan.ids.size +
      " 張。" +
      problem +
      "請再次核對，勿重送變更。"
    : "";
  return {
    rows,
    text,
    pending: remaining.length ? { ...plan, remaining } : undefined,
  };
}
