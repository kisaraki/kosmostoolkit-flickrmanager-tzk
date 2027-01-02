import { ui, formatMessage } from "./i18n";
import {
  albumUnavailable,
  verifyPages,
  type ReadMembers,
} from "./membershipPages";
import {
  recheck,
  type AlbumIntent,
  type MembershipRead,
  type Membership,
} from "./albumChecks";

export type Verification = {
  text: string;
  waiting?: boolean;
  running?: boolean;
  problem?: boolean;
  success?: boolean;
  retry?: () => void;
  directCount?: number;
  stopReads?: () => void;
};
export type CheckTrace = Pick<
  Verification,
  "text" | "running" | "waiting" | "problem" | "success"
> & {
  verified: number;
  total: number;
  at: number;
};
type Host = {
  trace?: (value: CheckTrace | null) => void;
  members?: ReadMembers;
  observed?: (id: string, albums: string[]) => void;
  contexts?: (id: string) => Promise<string[]>;
  read: (id: string) => Promise<Membership>;
  usage: () => Promise<number>;
  blocked: () => boolean;
  status: (v: Verification | null) => void;
  finish: (
    plan: AlbumIntent,
    verified: Set<string>,
    unresolved: Set<string>,
    unsent: Set<string>,
    pagination: boolean,
  ) => void;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};
type Job = {
  plan: AlbumIntent;
  live: Set<string>;
  verified: Set<string>;
  controller: AbortController;
  rateLimited: boolean;
  cause: string;
  manual: boolean;
};
function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
const paginationError = (s: string) => /相簿分頁|照片分頁不完整/.test(s);
export const automaticRemovalLimit = 100;
const retryDelay = [2000, 6000];
const driftDelay = [15000, 30000];
const extraPageLimit = 30;
const limited = (s: string) =>
  /HTTP 429\b|限流|每小時最多|請求額度不足/.test(s);

// This queue has no write capability. A notification is never the owner of a
// job: dismissing one or changing albums has no effect on the pending reads.
export class AlbumVerifier {
  private jobs: Job[] = [];
  private tail = Promise.resolve();
  private hidden?: Job;
  private retryJob?: Job;
  constructor(private host: Host) {}
  get active() {
    return !!this.jobs.length;
  }
  clear() {
    for (const job of this.jobs) job.controller.abort();
    this.jobs = [];
    this.tail = Promise.resolve();
    this.hidden = undefined;
    this.host.trace?.(null);
    this.retryJob = undefined;
    this.host.status(null);
  }
  dismiss() {
    this.retryJob = undefined;
    this.hidden = this.jobs[0];
    this.host.status(null);
  }
  // A newer change to the same ID takes precedence over late responses.
  supersede(ids: Iterable<string>) {
    if (this.retryJob) {
      this.retryJob = undefined;
      this.host.status(null);
    }
    const active = this.jobs[0];
    for (const id of ids)
      for (const job of this.jobs) {
        job.live.delete(id);
        job.verified.delete(id);
      }
    for (const job of this.jobs) if (!job.live.size) job.controller.abort();
    this.jobs = this.jobs.filter((j) => j.live.size);
    if (active && !active.live.size) {
      this.host.trace?.(null);
      this.host.status(null);
    }
  }
  add(plan: AlbumIntent, error: string, manual = false) {
    this.supersede(plan.ids);
    const job = {
      plan,
      live: new Set(plan.ids),
      verified: new Set(plan.confirmed),
      controller: new AbortController(),
      rateLimited: limited(error),
      cause: error,
      manual,
    };
    this.jobs.push(job);
    if (this.jobs.length === 1 && plan.remaining.length)
      this.show(
        job,
        ui.preparingForBackgroundVerification +
          " " +
          plan.remaining.length +
          (" " + ui.selectFilmstrip),
      );
    this.tail = this.tail.then(async () => {
      if (job.controller.signal.aborted) return;
      try {
        await this.run(job);
      } catch (e) {
        if (!job.controller.signal.aborted && job.live.size)
          this.publish(job, {
            problem: true,
            text:
              ui.backgroundVerificationNotCompleted +
              String(e) +
              (" " + ui.noResendOfChanges),
          });
      } finally {
        this.jobs = this.jobs.filter((j) => j !== job);
        if (this.hidden === job) this.hidden = undefined;
      }
    });
    return this.tail;
  }
  // Dismissing a banner never stops verification. Keep the read-only footer
  // informed, without retaining the retry callback or the photo selection.
  private publish(job: Job, value: Verification, force = false) {
    if (job.controller.signal.aborted || !job.live.size) return;
    const { text, running, problem, success } = value;
    this.host.trace?.({
      text,
      running,
      waiting: value.waiting,
      problem,
      success,
      verified: job.verified.size,
      total: job.live.size,
      at: Date.now(),
    });
    if (this.hidden !== job || force) this.host.status(value);
  }
  private show(job: Job, text: string, waiting = false) {
    this.publish(job, { text, running: true, waiting });
  }
  private async run(job: Job) {
    const { host } = this;
    const {
      plan,
      controller: { signal },
      live,
      verified,
    } = job;
    const stop = () => signal.aborted || !live.size;
    const sleep = (ms: number) => (host.wait ?? wait)(ms, signal);
    const report = (suffix: string, waiting = false) =>
      this.show(
        job,
        ui.backgroundVerification +
          " " +
          verified.size +
          " / " +
          live.size +
          (" " + ui.items3) +
          suffix,
        waiting,
      );
    const ready = async () => {
      while (!stop() && host.blocked()) await sleep(250);
    };
    const reserve = async () => {
      await ready();
      if (stop()) return;
      if (job.rateLimited) {
        report(ui.flickrRateLimitWillContinueAutomatically, true);
        await sleep(60000);
        job.rateLimited = false;
      }
      if (!stop() && (await host.usage()) >= 2899) {
        report(ui.reservedOperationQuotaWillContinueAutomatically, true);
        do {
          await sleep(60000);
        } while (!stop() && (await host.usage()) >= 2899);
      }
      await ready();
    };
    let pending = [...new Set(plan.remaining)].filter((id) => live.has(id));
    // Never infer absence from an incomplete listing. Space out read-only
    // checks and bound both the rounds and the extra Flickr calls.
    let unavailable = albumUnavailable(job.cause);
    let drift = job.manual || paginationError(job.cause) || unavailable;
    // Do not rescan the same incomplete listing for a bounded detach.
    // User-triggered retries can exceed the automatic budget.
    const direct =
      plan.mode === "remove" &&
      !!host.contexts &&
      (job.manual ||
        (drift &&
          pending.length <= automaticRemovalLimit &&
          job.cause.includes("相簿分頁筆數不符")));
    let halted = false;
    const directWait = new AbortController();
    signal.addEventListener("abort", () => directWait.abort(), { once: true });
    const stopReads = () => {
      halted = true;
      directWait.abort();
    };
    const waitForDirect = (ms: number) =>
      (host.wait ?? wait)(ms, directWait.signal);
    if (drift && !unavailable && !job.manual && pending.length) {
      if (direct) {
        this.publish(job, {
          running: true,
          waiting: true,
          stopReads,
          text:
            ui.flickrHasAcceptedRemovalPageCount +
            " " +
            Math.min(
              automaticRemovalLimit,
              pending.length * (1 + driftDelay.length),
            ) +
            (" " + ui.queryAgainDoNotResendRemoval),
        });
      } else report(ui.flickrPageCountInconsistent15Seconds, true);
      await (direct ? waitForDirect(15000) : sleep(15000));
    }
    let reason = "";
    // A source can disappear after its last member is removed. Verify the
    // actual per-item result instead of treating a missing album as proof.
    const querySets = async (
      read: (id: string) => Promise<string[]>,
      id: string,
    ) => {
      const albums = await read(id);
      if (
        !Array.isArray(albums) ||
        !albums.every((a) => typeof a === "string" && /^\d+$/.test(a))
      )
        throw Error("相簿歸屬回應不完整");
      return albums;
    };
    const readTarget =
      plan.mode !== "remove" && plan.to ? host.contexts : undefined;
    const checkContexts = async () => {
      const read = host.contexts;
      if (
        !read ||
        (unavailable && !job.manual && pending.length > automaticRemovalLimit)
      ) {
        reason = ui.flickrCannotFindAlbumNotYet;
        return;
      }
      const conflicts: string[] = [];
      for (const [i, id] of pending.entries()) {
        await ready();
        if (stop()) return;
        if (halted) {
          reason = ui.verificationStopped;
          return;
        }
        if (!live.has(id)) continue;
        const source = plan.fromById?.get(id) ?? plan.from;
        const removing = plan.mode === "remove" || plan.mode === "move";
        const adding = plan.mode !== "remove";
        if ((removing && !source) || (adding && !plan.to)) {
          reason = ui.missingSourceOrTargetAlbumID;
          return;
        }
        try {
          if ((await host.usage()) >= 2899) {
            reason = ui.reservedOperationQuotaPleaseCheckAgain;
            return;
          }
          await ready();
          if (stop()) return;
          if (halted) {
            reason = ui.verificationStopped;
            return;
          }
          if (!live.has(id)) continue;
          this.publish(job, {
            running: true,
            text:
              (unavailable ? ui.flickrCannotFindAlbumCheckSource + " " : "") +
              `${ui.verifyMembershipOneByOne} ${i + 1} / ${pending.length} ${ui.itemConfirmed} ${verified.size} ${ui.items3}`,
            stopReads,
          });
          const albums = await querySets(read, id);
          if (stop()) return;
          if (!live.has(id)) continue;
          host.observed?.(id, albums);
          if (adding && !albums.includes(plan.to))
            reason = ui.someSelectedItemsAreNotIn;
          else if (removing && albums.includes(source))
            reason = ui.someSelectedItemsAreStillIn;
          else {
            verified.add(id);
            continue;
          }
          conflicts.push(id);
        } catch (e) {
          reason = e instanceof Error ? e.message : String(e);
          return;
        }
      }
      return conflicts;
    };
    if (unavailable || direct) {
      let budget = automaticRemovalLimit;
      for (const delay of [0, ...driftDelay]) {
        if (delay) {
          this.publish(job, {
            running: true,
            waiting: true,
            stopReads,
            text: `${ui.still} ${pending.length} ${ui.itemsToBeConfirmed}${delay / 1000} ${ui.autoRecheckInSecondsNoResend}`,
          });
          await waitForDirect(delay);
        }
        if (stop()) return;
        if (halted) {
          reason = ui.verificationStopped;
          break;
        }
        budget -= pending.length;
        const conflicts = await checkContexts();
        // Only a valid but stale response merits another read. Never
        // repeat a failed request, a manual pass or a stopped batch.
        if (
          job.manual ||
          unavailable ||
          halted ||
          !conflicts?.length ||
          conflicts.length > budget
        )
          break;
        pending = conflicts.filter((id) => live.has(id));
        if (!pending.length) break;
      }
      pending = [];
    }
    let failures = 0;
    let round = 0;
    let extraPages = 0;
    // Every round drains all unread pages before revisiting mismatches.
    // Consecutive service errors have their own limit, independent of batch size.
    rounds: while (round <= retryDelay.length && pending.length && !stop()) {
      // A round has a fixed order and a forward-only cursor. Only the next
      // round may revisit a failed read, even when it produced no row.
      const retry: string[] = [];
      let scanned = false;
      let pageReads = 0;
      const members = host.members;
      if (members && !(drift && pending.length <= 20)) {
        try {
          const matched = await verifyPages(
            plan,
            pending,
            async (album, page) => {
              if (drift && round && extraPages >= extraPageLimit)
                throw Error("相簿分頁補查已達上限。");
              await reserve();
              if (stop()) throw Error("已取消");
              pageReads++;
              if (drift && round) extraPages++;
              report(
                formatMessage(ui.verifyPage, { round: round + 1, album, page }),
              );
              return members(album, page);
            },
            readTarget ? 1 : 2,
          );
          if (stop()) return;
          if (matched) {
            scanned = true;
            for (const id of pending) {
              if (!live.has(id)) continue;
              if (matched.has(id)) verified.add(id);
              else retry.push(id);
            }
            reason = retry.length ? ui.albumMembershipDoesNotMatchExpected : "";
          }
        } catch (e) {
          if (stop()) return;
          reason = e instanceof Error ? e.message : String(e);
          if (albumUnavailable(reason)) {
            // Do not retry the same failed page or repeat earlier confirmations.
            unavailable = true;
            drift = true;
            job.cause = reason;
            pending = pending.filter((id) => live.has(id) && !verified.has(id));
            reason = "";
            await checkContexts();
            break rounds;
          }
          if (paginationError(reason)) drift = true;
          if (/重新連線並確認授權/.test(reason)) break rounds;
          job.rateLimited = limited(reason);
          // A failed or incomplete page cannot establish absence. Do not
          // fan out into hundreds of individual reads on a transient error.
          scanned = true;
          retry.push(...pending);
        }
      }
      let cursor = 0;
      while (!scanned && cursor < pending.length && !stop()) {
        const batch = pending.slice(cursor, cursor + 20);
        const result = await recheck(
          { ...plan, remaining: batch },
          async (id, position) => {
            await ready();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            await reserve();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            this.show(
              job,
              `${ui.backgroundVerificationRound} ${round + 1} ${ui.roundCheck} ${cursor + position} / ${pending.length} ${ui.entryConfirmed} ${verified.size} / ${live.size} ${ui.items3}`,
            );
            const row: MembershipRead = readTarget
              ? { kind: "contexts", albums: await querySets(readTarget, id) }
              : await host.read(id);
            await ready();
            if (!stop() && live.has(id) && row.albums && !row.warning)
              host.observed?.(id, row.albums);
            return row;
          },
          (id) => {
            if (live.has(id)) verified.add(id);
          },
          stop,
        );
        if (stop()) return;
        for (const id of batch.slice(0, result.attempted)) {
          if (live.has(id) && !verified.has(id)) retry.push(id);
        }
        cursor += result.attempted;
        if (result.attempted > 1) failures = 0;
        if (result.problem) reason = result.problem;
        if (result.failure && result.failure !== "已由新操作取代") {
          if (
            ++failures > retryDelay.length ||
            /重新連線並確認授權/.test(result.failure)
          )
            break rounds;
          job.rateLimited = limited(result.failure);
          if (!job.rateLimited && cursor < pending.length) {
            report(ui.readingTemporarilyFailedWillContinueAutomatically, true);
            await sleep(retryDelay[failures - 1]);
          }
        } else failures = 0;
      }
      if (stop()) return;
      pending = retry.filter((id) => live.has(id));
      const delays = drift ? driftDelay : retryDelay;
      if (!pending.length || job.manual || round >= delays.length) break;
      const costly = drift && extraPages + pageReads > extraPageLimit;
      const directFallback =
        drift &&
        paginationError(reason) &&
        !!host.contexts &&
        pending.length <= automaticRemovalLimit &&
        (costly || round + 1 === delays.length);
      if (costly && !directFallback) break;
      const delay = delays[round++];
      if (!job.rateLimited) {
        report(
          formatMessage(ui.retryVerification, {
            round,
            seconds: delay / 1000,
            count: pending.length,
          }),
          true,
        );
        await sleep(delay);
      }
      if (stop()) return;
      if (directFallback) {
        await checkContexts();
        break;
      }
    }
    await ready();
    if (stop()) return;
    const ok = verified;
    const unsent = new Set([...live].filter((id) => plan.unsent?.has(id)));
    const missing = new Set(
      [...live].filter(
        (id) => !ok.has(id) && (plan.mode === "add" || !unsent.has(id)),
      ),
    );
    host.finish(plan, ok, missing, unsent, drift && missing.size > 0);
    const onComplete =
      live.size === plan.ids.size && !unsent.size ? plan.onComplete : undefined;
    // Keep only unresolved IDs. A newer edit, logout or double click
    // invalidates the prompt, and this queue has no write command.
    let retry: (() => void) | undefined;
    if (
      (this.hidden !== job || unsent.size) &&
      drift &&
      missing.size &&
      (!unsent.size || plan.mode === "remove") &&
      this.jobs.length === 1
    ) {
      this.retryJob = job;
      retry = () => {
        if (this.retryJob !== job) return;
        this.retryJob = undefined;
        void this.add(
          {
            ...plan,
            ids: missing,
            onComplete,
            remaining: [...missing],
            confirmed: undefined,
          },
          job.cause,
          true,
        );
      };
    }
    if (unsent.size) {
      this.publish(
        job,
        {
          problem: true,
          retry,
          directCount: retry && host.contexts ? missing.size : undefined,
          text:
            (plan.mode === "add"
              ? ui.verifiedAndAddedToTarget + " "
              : ui.verifiedAndRemovedFromSource + " ") +
            ok.size +
            (" " + ui.items) +
            unsent.size +
            (plan.mode === "remove"
              ? " " + ui.entriesNotSentForRemovalRemain
              : " " + ui.entriesNotSentForRemovalPlease) +
            (missing.size
              ? missing.size + (" " + ui.entriesStillCannotBeConfirmed) + reason
              : "") +
            (" " + ui.technicalReason) +
            job.cause,
        },
        true,
      );
    } else if (missing.size) {
      this.publish(job, {
        problem: true,
        retry,
        directCount:
          retry && (unavailable || plan.mode === "remove") && host.contexts
            ? missing.size
            : undefined,
        text:
          ui.verified +
          " " +
          ok.size +
          " / " +
          live.size +
          (" " + ui.items) +
          missing.size +
          (" " + ui.entriesStillCannotBeConfirmed) +
          reason +
          (" " + ui.queryStoppedNoResentChanges) +
          (unavailable ? " " + job.cause : ""),
      });
    } else {
      onComplete?.();
      this.publish(job, {
        success: true,
        text:
          (job.manual ? ui.verified + " " : ui.automaticallyVerified + " ") +
          ok.size +
          (" " + ui.albumMembershipForSelectedFilm),
      });
    }
  }
}
