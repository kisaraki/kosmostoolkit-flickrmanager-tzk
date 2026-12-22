import { recheck, type AlbumIntent, type Membership } from "./albumChecks";

export type Verification = {
  text: string;
  running?: boolean;
  problem?: boolean;
  success?: boolean;
};
type Host = {
  read: (id: string) => Promise<Membership>;
  usage: () => Promise<number>;
  blocked: () => boolean;
  status: (v: Verification | null) => void;
  finish: (
    plan: AlbumIntent,
    verified: Set<string>,
    unresolved: Set<string>,
  ) => void;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};
type Job = {
  plan: AlbumIntent;
  live: Set<string>;
  verified: Set<string>;
  controller: AbortController;
  rateLimited: boolean;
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
const retryDelay = [2500, 8000, 20000];
const limited = (s: string) =>
  /HTTP 429\b|限流|每小時最多|請求額度不足/.test(s);

// This queue has no write capability. A notification is never the owner of a
// job: dismissing one or changing albums has no effect on the pending reads.
export class AlbumVerifier {
  private jobs: Job[] = [];
  private tail = Promise.resolve();
  private hidden?: Job;
  constructor(private host: Host) {}
  clear() {
    for (const job of this.jobs) job.controller.abort();
    this.jobs = [];
    this.tail = Promise.resolve();
    this.hidden = undefined;
    this.host.status(null);
  }
  dismiss() {
    this.hidden = this.jobs[0];
    this.host.status(null);
  }
  // A newer change to the same ID takes precedence over late responses.
  supersede(ids: Iterable<string>) {
    const active = this.jobs[0];
    for (const id of ids)
      for (const job of this.jobs) {
        job.live.delete(id);
        job.verified.delete(id);
      }
    for (const job of this.jobs) if (!job.live.size) job.controller.abort();
    this.jobs = this.jobs.filter((j) => j.live.size);
    if (active && !active.live.size) this.host.status(null);
  }
  add(plan: AlbumIntent, error: string) {
    this.supersede(plan.ids);
    const job = {
      plan,
      live: new Set(plan.ids),
      verified: new Set(plan.confirmed),
      controller: new AbortController(),
      rateLimited: limited(error),
    };
    this.jobs.push(job);
    if (
      this.jobs.length === 1 &&
      plan.remaining.length &&
      (plan.roundsUsed ?? 0) <= retryDelay.length
    )
      this.show(job, "準備在背景核實 " + plan.remaining.length + " 張相片…");
    this.tail = this.tail.then(async () => {
      if (job.controller.signal.aborted) return;
      try {
        await this.run(job);
      } catch (e) {
        if (!job.controller.signal.aborted && job.live.size)
          this.host.status({
            problem: true,
            text: "背景核實未完成。" + String(e) + " 未重送變更。",
          });
      } finally {
        this.jobs = this.jobs.filter((j) => j !== job);
        if (this.hidden === job) this.hidden = undefined;
      }
    });
    return this.tail;
  }
  private show(job: Job, text: string) {
    if (!job.controller.signal.aborted && job.live.size && this.hidden !== job)
      this.host.status({ text, running: true });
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
    const report = (suffix: string) =>
      this.show(
        job,
        "背景核實 · " + verified.size + " / " + live.size + " 張　" + suffix,
      );
    const ready = async () => {
      while (!stop() && host.blocked()) await sleep(250);
    };
    let pending = [...new Set(plan.remaining)].filter((id) => live.has(id));
    let reason = "";
    let failures = 0;
    const used = plan.roundsUsed ?? 0;
    let round = used;
    if (
      round > 0 &&
      round <= retryDelay.length &&
      pending.length &&
      !job.rateLimited
    ) {
      report("等候 Flickr 更新，只重查 " + pending.length + " 張");
      await sleep(retryDelay[0]);
    }
    // Every round drains all unread pages before revisiting mismatches.
    // Consecutive service errors have their own limit, independent of batch size.
    rounds: while (round <= retryDelay.length && pending.length && !stop()) {
      // A round has a fixed order and a forward-only cursor. Only the next
      // round may revisit a failed read, even when it produced no row.
      const retry: string[] = [];
      let cursor = 0;
      while (cursor < pending.length && !stop()) {
        const batch = pending.slice(cursor, cursor + 20);
        const result = await recheck(
          { ...plan, remaining: batch },
          async (id, position) => {
            await ready();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            if (job.rateLimited) {
              report("Flickr 限流，稍後自動繼續");
              await sleep(60000);
              job.rateLimited = false;
            }
            if (!stop() && (await host.usage()) >= 2899) {
              report("保留操作額度，稍後自動繼續");
              do {
                await sleep(60000);
              } while (!stop() && (await host.usage()) >= 2899);
            }
            await ready();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            this.show(
              job,
              `背景核實 · 第 ${round + 1} 輪 · 檢查 ${cursor + position} / ${pending.length} 張 · 已確認 ${verified.size} / ${live.size} 張${used ? " · 含前景最多 4 輪" : ""}`,
            );
            const row = await host.read(id);
            await ready();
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
            report("讀取暫時失敗，稍後自動繼續");
            await sleep(retryDelay[failures - 1]);
          }
        } else failures = 0;
      }
      if (stop()) return;
      pending = retry.filter((id) => live.has(id));
      if (!pending.length || round >= retryDelay.length) break;
      round++;
      if (!job.rateLimited) {
        report(`第 ${round} 輪結束，稍後只重查未確認的 ${pending.length} 張`);
        await sleep(retryDelay[round - used - (used ? 0 : 1)]);
      }
    }
    await ready();
    if (stop()) return;
    const ok = verified;
    const missing = new Set([...live].filter((id) => !ok.has(id)));
    host.finish(plan, ok, missing);
    const skipped = [...(plan.skipped ?? [])].filter((id) =>
      live.has(id),
    ).length;
    if (skipped) {
      host.status({
        problem: true,
        text:
          (plan.mode === "add"
            ? "已確認加入目標 " + ok.size + " / " + live.size + " 張。"
            : "已核實 " + ok.size + " / " + live.size + " 張。") +
          skipped +
          " 張未送出解除「自動上傳」。請先核對目標，再用「解除相簿」處理仍在來源的照片。" +
          (plan.cause ?? "") +
          reason,
      });
    } else if (missing.size) {
      host.status({
        problem: true,
        text:
          "已核實 " +
          ok.size +
          " / " +
          live.size +
          " 張。" +
          missing.size +
          " 張仍無法確認。" +
          (reason || plan.cause || "") +
          " 已停止查詢，未重送變更。",
      });
    } else if (this.hidden !== job) {
      host.status({
        success: true,
        text: "已自動核實 " + ok.size + " 張照片的相簿歸屬。",
      });
    }
  }
}
