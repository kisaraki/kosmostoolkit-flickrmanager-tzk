import { ui } from "./i18n";
import type { Photo } from "./reload";

export type AlbumIntent = {
  mode: string;
  photos?: Photo[];
  // A UI-only completion belongs to the original batch, including read-only retries.
  onComplete?: () => void;
  from: string;
  fromById?: Map<string, string>;
  to: string;
  ids: Set<string>;
  remaining: string[];
  confirmed?: Set<string>;
  existingIds?: Set<string>;
  // Shared across the original receipt, partial verification and read-only retry.
  counted?: { added: Set<string>; removed: Set<string> };
  unsent?: Set<string>;
  pageCounts?: Map<string, number>;
  title: string;
};
export type Membership = {
  kind?: "full";
  info: Pick<Photo, "date" | "title" | "thumb"> | null;
  albums: string[] | null;
  warning?: string | null;
};
// A context-only result must identify the actual target, never confirm a
// removal solely by omitting a source.
export type MembershipRead =
  | Membership
  | { kind: "contexts"; albums: string[]; warning?: never; info?: never };
function mismatch(plan: AlbumIntent, row: MembershipRead, id: string) {
  if (row.warning) return row.warning;
  if (!row.info && (row.kind !== "contexts" || plan.mode === "remove"))
    return ui.noPhotosFound;
  if (!row.albums) return ui.cannotReadAlbumMembership;
  if (plan.mode !== "remove" && (!plan.to || !row.albums.includes(plan.to)))
    return ui.targetAlbumNotListedWithPhotos;
  if (plan.mode === "remove" || plan.mode === "move") {
    const from = plan.fromById?.get(id) ?? plan.from;
    if (!from) return ui.missingSourceAlbumID;
    if (row.albums.includes(from))
      return plan.mode === "move"
        ? ui.alreadyInTargetStillInSource
        : ui.stillInSourceAlbum;
  }
  return "";
}

// Each pass is read-only. Queue mismatches behind unread photos so that a
// single delayed ID cannot starve the rest of a large selection.
export async function recheck(
  plan: AlbumIntent,
  read: (id: string, position: number) => Promise<MembershipRead>,
  onVerified: (id: string) => void,
  stopped: () => boolean,
  checked?: Membership,
) {
  const rows = new Map<string, MembershipRead>();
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
        problem ||= ui.photo + " " + id + " " + reason + "。";
      } else onVerified(id);
      if (row.warning) {
        failure = row.warning;
        break;
      }
    } catch (error) {
      retry.push(id);
      failure = String(error);
      problem = ui.failedToRead + failure;
      break;
    }
  }
  const remaining = [...plan.remaining.slice(attempted), ...retry];
  const text = remaining.length
    ? ui.verified +
      " " +
      (plan.ids.size - remaining.length) +
      " / " +
      plan.ids.size +
      (" " + ui.photos) +
      problem +
      ui.automaticallyVerifyingChangesWillNotBe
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

export type RemovalProgress = { confirmed: string[]; attempted: string[] };
export function resumeRemoval(
  plan: AlbumIntent,
  progress: RemovalProgress,
): AlbumIntent {
  const confirmed = new Set(progress.confirmed);
  const sent = new Set([...confirmed, ...progress.attempted]);
  const unsent = new Set([...plan.ids].filter((id) => !sent.has(id)));
  // The destination gate failed before any source write. Check only the
  // destination and never mark the transfer itself as completed.
  if (plan.mode === "move" && !sent.size)
    return { ...plan, mode: "add", unsent };
  return { ...plan, confirmed, unsent, remaining: progress.attempted };
}
