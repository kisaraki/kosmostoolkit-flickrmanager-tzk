import { recheck, type AlbumIntent, type Membership } from "./albumChecks";

export type Verification = {
  text: string;
  running?: boolean;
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
    for (const id of ids) for (const job of this.jobs) job.live.delete(id);
    for (const job of this.jobs) if (!job.live.size) job.controller.abort();
    this.jobs = this.jobs.filter((j) => j.live.size);
    if (active && !active.live.size) this.host.status(null);
  }
  add(plan: AlbumIntent, error: string) {
    this.supersede(plan.ids);
    const job = {
      plan,
      live: new Set(plan.ids),
      controller: new AbortController(),
      rateLimited: limited(error),
    };
    this.jobs.push(job);
    if (this.jobs.length === 1)
      this.show(job, "準備在背景核實 " + plan.ids.size + " 張相片…");
    this.tail = this.tail.then(async () => {
      if (job.controller.signal.aborted) return;
      try {
        await this.run(job);
      } catch (e) {
        if (!job.controller.signal.aborted && job.live.size)
          this.host.status({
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
    } = job;
    const stop = () => signal.aborted || !live.size;
    const sleep = (ms: number) => (host.wait ?? wait)(ms, signal);
    const verified = new Set<string>();
    const report = (suffix: string) =>
      this.show(
        job,
        "背景核實 · " + verified.size + " / " + live.size + " 張　" + suffix,
      );
    const ready = async () => {
      while (!stop() && host.blocked()) await sleep(250);
    };
    let pending = [...plan.remaining];
    let reason = "";
    let failures = 0;
    let round = 0;
    // Every round drains all unread pages before revisiting mismatches.
    // Consecutive service errors have their own limit, independent of batch size.
    rounds: while (pending.length && !stop()) {
      const retry: string[] = [];
      while (pending.length && !stop()) {
        pending = pending.filter((id) => live.has(id));
        if (!pending.length) break;
        const batch = pending.splice(0, 20);
        const result = await recheck(
          { ...plan, remaining: batch },
          async (id) => {
            await ready();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            if (job.rateLimited) {
              report("Flickr 限流，稍後自動繼續");
              await sleep(60000);
              job.rateLimited = false;
            }
            while (!stop() && (await host.usage()) >= 2899) {
              report("保留操作額度，稍後自動繼續");
              await sleep(60000);
            }
            await ready();
            if (stop() || !live.has(id)) throw Error("已由新操作取代");
            const row = await host.read(id);
            await ready();
            return row;
          },
          (stage, n) =>
            this.show(
              job,
              "背景核實 · " +
                (verified.size + n) +
                " / " +
                live.size +
                " 張　" +
                stage +
                " · 第 " +
                (round + 1) +
                " 輪",
            ),
          stop,
        );
        if (stop()) return;
        const remaining = new Set(result.pending?.remaining);
        for (const id of batch) {
          if (!live.has(id)) continue;
          if (!remaining.has(id)) verified.add(id);
          else if (result.rows.has(id)) retry.push(id);
        }
        const unread = batch
          .slice(result.rows.size)
          .filter((id) => live.has(id));
        pending.unshift(...unread);
        if (result.problem) reason = result.problem;
        if (result.failure && result.failure !== "已由新操作取代") {
          if (
            ++failures > retryDelay.length ||
            /重新連線並確認授權/.test(result.failure)
          )
            break rounds;
          job.rateLimited = limited(result.failure);
          if (!job.rateLimited && pending.length) {
            report("讀取暫時失敗，稍後自動繼續");
            await sleep(retryDelay[failures - 1]);
          }
        } else failures = 0;
      }
      if (stop()) return;
      if (pending.length || !retry.length || round >= retryDelay.length) break;
      pending = retry;
      report("等候 Flickr 更新，將自動核實剩餘照片");
      await sleep(retryDelay[round++]);
    }
    await ready();
    if (stop()) return;
    const ok = new Set([...verified].filter((id) => live.has(id)));
    const missing = new Set([...live].filter((id) => !ok.has(id)));
    host.finish(plan, ok, missing);
    if (missing.size) {
      host.status({
        text:
          "已核實 " +
          ok.size +
          " / " +
          live.size +
          " 張。" +
          missing.size +
          " 張仍無法確認。" +
          reason +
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
