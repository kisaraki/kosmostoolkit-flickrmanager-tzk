export type Phase =
  "準備" | "建檔" | "篩選" | "排序" | "等候" | "合併" | "分群" | "完成";
export type Step = { phase: Phase; done: number; total: number };
export type Report = (phase: Phase, done: number, total: number) => void;
export type Pulse = Step & { lane: number };
export type Lane = Step & { at: number };
type Snapshot = {
  lanes: (Lane | null)[];
  started: number;
  finished?: number;
  visible?: number;
  failure?: string;
};

// Only the footer subscribes. The grid should never render on worker messages.
export class WorkerProgress {
  private state: Snapshot = { lanes: [], started: 0 };
  private listeners = new Set<() => void>();
  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          notify();
        });
    };
    this.listeners.add(schedule);
    return () => {
      this.listeners.delete(schedule);
      cancelAnimationFrame(frame);
    };
  };
  private publish(state: Snapshot) {
    this.state = state;
    for (const fn of this.listeners) fn();
  }
  start(count: number, reuseDay: boolean) {
    const started = Date.now();
    const lanes = Array.from({ length: count }, (_, i): Lane | null =>
      reuseDay && i > 0
        ? null
        : { phase: reuseDay ? "分群" : "準備", done: 0, total: 0, at: started },
    );
    this.publish({ lanes, started });
  }
  report(update: Pulse) {
    if (this.state.finished !== undefined || !this.state.lanes[update.lane])
      return;
    const lanes = this.state.lanes.slice();
    lanes[update.lane] = { ...update, at: Date.now() };
    this.publish({ ...this.state, lanes });
  }
  finish(visible: number, count: number) {
    const finished = Date.now();
    const lanes = this.state.lanes.slice();
    lanes[0] = { phase: "完成", done: count, total: count, at: finished };
    this.publish({ ...this.state, finished, visible, lanes });
  }
  reset(failure?: string) {
    this.publish({ lanes: [], started: 0, failure });
  }
}

// Avoid flooding the UI during large scans. Completion is sent separately.
export function throttleSteps(
  send: (step: Step) => void,
  clock = () => performance.now(),
): Report {
  let last = -Infinity;
  return (phase, done, total) => {
    const now = clock();
    if (now - last < 60) return;
    last = now;
    send({ phase, done, total });
  };
}
