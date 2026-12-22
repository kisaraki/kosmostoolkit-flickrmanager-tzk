import type { Photo } from "./reload";

export type AlbumIntent = {
  mode: string;
  photos?: Photo[];
  from: string;
  fromById?: Map<string, string>;
  to: string;
  ids: Set<string>;
  remaining: string[];
  confirmed?: Set<string>;
  roundsUsed?: number;
  skipped?: Set<string>;
  cause?: string;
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
  read: (id: string, position: number) => Promise<Membership>,
  onVerified: (id: string) => void,
  stopped: () => boolean,
  checked?: Membership,
) {
  const rows = new Map<string, Membership>();
  const retry: string[] = [];
  const limit = Math.min(checked ? 1 : 20, plan.remaining.length);
  let attempted = 0;
  let problem = "";
  let failure = "";
  for (const id of plan.remaining.slice(0, limit)) {
    if (stopped()) break;
    // A thrown read is an attempt too. Keep it behind every unread ID.
    attempted++;
    try {
      const row = checked ?? (await read(id, attempted));
      rows.set(id, row);
      const reason = mismatch(plan, row, id);
      if (reason) {
        retry.push(id);
        problem ||= "照片 " + id + " " + reason + "。";
      } else onVerified(id);
      if (row.warning) {
        failure = row.warning;
        break;
      }
    } catch (error) {
      retry.push(id);
      failure = String(error);
      problem = "讀取失敗。" + failure;
      break;
    }
  }
  const remaining = [...plan.remaining.slice(attempted), ...retry];
  const text = remaining.length
    ? "已核實 " +
      (plan.ids.size - remaining.length) +
      " / " +
      plan.ids.size +
      " 張。" +
      problem +
      "正在自動核實，不會重送變更。"
    : "";
  return {
    attempted,
    rows,
    text,
    problem,
    failure,
    pending: remaining.length ? { ...plan, remaining } : undefined,
  };
}

// The receipt, not the last progress notification, identifies what was sent.
export type CleanupReceipt = {
  matched: string[];
  attempted: number;
  target_confirmed: boolean;
  pending: string[];
};
export function resumeCleanup(
  plan: AlbumIntent,
  state: CleanupReceipt,
  retries: number,
  cause: string,
) {
  const skipped = new Set(state.matched.slice(state.attempted));
  const pending = new Set(state.pending);
  const confirmed = new Set<string>();
  if (state.target_confirmed) {
    for (const id of plan.ids)
      if (!pending.has(id) && !skipped.has(id)) confirmed.add(id);
  }
  return {
    ...plan,
    // When the target gate failed no removal was sent. Only check addition.
    mode: state.target_confirmed ? "move" : "add",
    remaining: state.target_confirmed ? [...pending] : [...plan.ids],
    roundsUsed: Math.min(4, 1 + retries + Number(state.attempted > 0)),
    skipped,
    confirmed,
    cause,
  };
}
