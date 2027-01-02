import { ui } from "./i18n";
import { WorkerProgress, type Pulse } from "./workerProgress";
import { useEffect, useMemo, useRef, useState } from "react";
import IndexWorker from "./photoIndex.worker?worker&inline";
import {
  prefixLength,
  threadCount,
  type Filter,
  type Query,
  type Result,
} from "./photoIndex";
import { ALL, cameraDay, groupDays, selectDay, type Photo } from "./reload";
import { arrange, type Options } from "./browser";
import { within } from "./common";

type Input = Filter & {
  photos: Photo[];
  preferred: string;
  src: string;
  grouped: boolean;
};
type View = Pick<Result, "day" | "groups"> & { filtered: Photo[] };
function immediate(q: Input): View {
  const eligible = arrange(
    q.photos.filter((p) => within(p[q.kind], q.range[0], q.range[1])),
    q.options,
  );
  const groups = q.grouped ? groupDays(eligible) : [];
  const day = selectDay(groups, q.preferred);
  return {
    groups,
    day,
    filtered:
      day && day !== ALL
        ? eligible.filter((p) => cameraDay(p.date) === day)
        : eligible,
  };
}

// Keep at most one in-flight job and the latest desired view. Intermediate
// keystrokes never form a backlog, nor can a late result replace newer input.
class ViewPool {
  private workers: Worker[] = [];
  private active?: Input;
  private next?: Input;
  private previous?: Input;
  private timer?: number;
  constructor(
    count: number,
    private done: (input: Input, view: View) => void,
    private fail: (reason: string) => void,
    private monitor: WorkerProgress,
  ) {
    try {
      const ports: MessagePort[] = [];
      for (let i = 0; i < count; i++) {
        const worker = new IndexWorker({ name: "Flickr index " + (i + 1) });
        this.workers.push(worker);
        worker.onerror = worker.onmessageerror = () =>
          this.fail(ui.thread + " " + (i + 1) + (" " + ui.reportError));
        if (i) {
          const { port1, port2 } = new MessageChannel();
          worker.postMessage({ lane: port2 }, [port2]);
          ports.push(port1);
        }
      }
      this.workers[0].postMessage({ ports }, ports);
      this.workers[0].onmessage = (
        e: MessageEvent<(Result & { examined: number }) | Pulse | null>,
      ) => {
        if (!this.workers.length) return;
        if (e.data && "lane" in e.data) return this.monitor.report(e.data);
        const job = this.active;
        window.clearTimeout(this.timer);
        this.active = undefined;
        if (!job || !e.data) return this.fail(ui.unableToObtainPartitionResult);
        this.monitor.finish(e.data.positions.length, e.data.examined);
        this.previous = job;
        if (!this.next) {
          const { groups, day, positions } = e.data;
          const filtered: Photo[] = [];
          for (const n of positions) filtered.push(job.photos[n]);
          this.done(job, { groups, day, filtered });
        }
        this.pump();
      };
    } catch (e) {
      this.close();
      throw e;
    }
  }
  request(input: Input) {
    this.next = input;
    this.pump();
  }
  private pump() {
    if (this.active || !this.next) return;
    const current = this.next;
    this.active = current;
    this.next = undefined;
    const last = this.previous;
    const { photos, options, range, kind, preferred } = current;
    const prefix = last ? prefixLength(last.photos, photos) : 0;
    const reuse =
      !!last &&
      prefix > 0 &&
      last.options === options &&
      last.range === range &&
      last.kind === kind;
    const job: Query = {
      reuse,
      preferred,
      kind,
      range,
      options,
      reset: prefix === 0,
      rows: photos.slice(prefix).map(({ id, title, date, uploaded }) => ({
        id,
        title,
        date,
        uploaded,
      })),
    };
    try {
      this.monitor.start(this.workers.length, reuse && !job.rows.length);
      this.workers[0].postMessage({ job });
      this.timer = window.setTimeout(
        () => this.fail(ui.machineCleanupTakesOver30Seconds),
        30000,
      );
    } catch {
      this.fail(ui.unableToSendMachineCleanupWork);
    }
  }
  close() {
    window.clearTimeout(this.timer);
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
    this.previous = this.active = this.next = undefined;
  }
}

export function usePhotoView(
  src: string,
  photos: Photo[],
  grouped: boolean,
  preferred: string,
  kind: Filter["kind"],
  range: string[],
  options: Options,
) {
  const input = useMemo(
    () => ({ src, photos, grouped, preferred, kind, range, options }),
    [src, photos, grouped, preferred, kind, range, options],
  );
  const [last, setLast] = useState<{ input: Input; view: View }>();
  const [monitor] = useState(() => new WorkerProgress());
  const [failed, fallback] = useState(false);
  const pool = useRef<ViewPool | null>(null);
  const large = photos.length > 500;
  const threaded = large && !failed;
  const count = threadCount(navigator.hardwareConcurrency);
  useEffect(() => {
    if (!threaded) {
      if (!failed) monitor.reset();
      setLast(undefined);
      return;
    }
    let alive = true;
    const fail = (reason: string) => {
      if (alive) {
        pool.current?.close();
        monitor.reset(reason);
        fallback(true);
      }
    };
    try {
      pool.current = new ViewPool(
        count,
        (input, view) => {
          if (alive) setLast({ input, view });
        },
        fail,
        monitor,
      );
    } catch {
      fail(ui.unableToStartMachineThread);
    }
    return () => {
      alive = false;
      pool.current?.close();
      pool.current = null;
    };
  }, [src, threaded, count, failed, monitor]);
  useEffect(() => {
    if (threaded) pool.current?.request(input);
  }, [input, threaded]);
  return useMemo(() => {
    if (!threaded)
      return {
        ...immediate(input),
        pending: false,
        monitor,
        threads: 0,
        fallback: large,
      };
    const previous = last?.input.src === src ? last : undefined;
    const show =
      previous &&
      previous.input.kind === kind &&
      previous.input.options === options &&
      previous.input.range === range &&
      previous.input.preferred === preferred &&
      prefixLength(previous.input.photos, photos) ===
        previous.input.photos.length;
    return {
      groups: previous?.view.groups ?? [],
      day: previous?.view.day ?? "",
      filtered: show ? previous.view.filtered : [],
      pending: previous?.input !== input,
      monitor,
      threads: count,
      fallback: false,
    };
  }, [input, threaded, last, count, monitor]);
}
