import { ui, language } from "./i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Activity as ActivityIcon, ChevronUp } from "lucide-react";
import { Modal } from "./shared";
import type { TransferLane } from "./transferQueue";
import type { Lane, WorkerProgress } from "./workerProgress";
import type { Activity } from "./libraryIndex";
import type { CheckTrace } from "./albumVerifier";
import type { CacheStatus } from "./weekly";
import "./background.css";

type Props = {
  transfers: TransferLane[];
  direction: string;
  monitor: WorkerProgress;
  threads: number;
  fallback: boolean;
  activity: Activity | null;
  check: CheckTrace | null;
  weekly?: CacheStatus;
  paused: boolean;
  busy: string;
  flags: number;
};
type Task = {
  name: string;
  state: string;
  detail: string;
  running?: boolean;
  problem?: boolean;
};
function tasks({ activity: a, check: c, weekly: w, paused, busy }: Props) {
  const rows: Task[] = [];
  if (busy)
    rows.push({
      name: ui.currentTask,
      state: ui.processing2,
      detail: busy,
      running: true,
    });
  if (c?.running)
    rows.push({
      name: ui.verification,
      state:
        (c.waiting ? ui.waiting2 + " " : "") +
        c.verified +
        " / " +
        c.total +
        (" " + ui.items3),
      detail: c.text,
      running: !c.waiting,
    });
  if (a)
    rows.push({
      name: a.rebuilding ? ui.index : ui.sync,
      state: a.deferred
        ? ui.pendingConfirmation
        : a.error
          ? ui.incomplete
          : a.paused
            ? ui.paused
            : a.waiting
              ? ui.waitingForQuota
              : ui.inProgress,
      detail: a.text,
      running: !a.error && !a.paused && !a.deferred && !a.waiting,
      problem: a.error || a.deferred,
    });
  if (w && !w.done) {
    const blocked = busy || c?.running || (a && !a.error);
    const waiting = w.waiting || blocked;
    rows.push({
      name: ui.cache,
      state: w.error
        ? ui.incomplete
        : w.deferred
          ? ui.pendingContinuation
          : paused
            ? ui.paused
            : blocked
              ? ui.waitingForOtherWork
              : w.waiting
                ? ui.waiting
                : ui.inProgress,
      detail: w.text,
      problem: !!w.error,
      running: !paused && !waiting && !w.deferred && !w.error,
    });
  }
  return rows;
}
const time = (at: number) =>
  new Date(at).toLocaleTimeString(language, { hour12: false });
function describe(
  lane: Lane | null,
  index: number,
  threads: number,
  failure?: string,
) {
  if (failure) return ui.compatibilityMode2 + " " + failure;
  if (index >= threads)
    return threads
      ? ui.notEnabledAssignedBasedOnAvailable
      : ui.notEnabledUseOnlyWhenOver;
  if (!lane) return ui.readyUsesPreviousSortingOrder;
  const detail =
    lane.phase === "完成"
      ? ui.check + " " + lane.done.toLocaleString() + (" " + ui.items3)
      : lane.phase === "等候"
        ? ui.waitingForOtherPartitions
        : lane.total
          ? lane.done.toLocaleString() +
            " / " +
            lane.total.toLocaleString() +
            (" " + ui.items3)
          : "";
  return [phaseLabel(lane.phase), detail, time(lane.at)]
    .filter(Boolean)
    .join(" · ");
}

function LaneMeter({
  number,
  lane,
  label,
  enabled,
  recent,
  failed,
}: {
  number: number;
  lane: Lane | null;
  label: string;
  enabled: boolean;
  recent: boolean;
  failed: boolean;
}) {
  const done = lane?.phase === "完成";
  const idle = !lane || (!recent && done);
  const percent = done
    ? 100
    : lane?.total &&
        lane.phase !== "排序" &&
        lane.phase !== "等候" &&
        lane.phase !== "分群"
      ? Math.floor((100 * lane.done) / lane.total)
      : undefined;
  const text = failed
    ? ui.compatibility
    : !enabled
      ? ui.disabled
      : idle
        ? ui.ready
        : done
          ? ui.done
          : percent === undefined
            ? phaseLabel(lane.phase)
            : percent + "%";
  const name = ui.thread + " " + number;
  return (
    <div
      className="threadMeter"
      data-lane={number}
      data-state={
        idle
          ? "idle"
          : done
            ? "done"
            : percent === undefined
              ? "working"
              : "measured"
      }
      title={name + " · " + label}
      role="progressbar"
      aria-label={name}
      aria-valuetext={idle ? text : label}
      aria-valuenow={idle ? 0 : percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <b>{number}</b>
      <div className="threadTrack">
        <i
          style={{
            width: idle ? "0%" : percent === undefined ? "38%" : percent + "%",
          }}
        />
      </div>
      <span>{text}</span>
    </div>
  );
}
function Age({ at }: { at: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <>
      {Math.max(0, Math.floor((now - at) / 1000))} {ui.sAgo}
    </>
  );
}

export function Background(props: Props) {
  const { monitor, threads, check, fallback } = props;
  const view = useSyncExternalStore(monitor.subscribe, monitor.snapshot);
  const [open, show] = useState(false);
  const [expired, expire] = useState<number>();
  useEffect(() => {
    if (!view.finished) return;
    const timer = window.setTimeout(() => expire(view.finished), 1600);
    return () => window.clearTimeout(timer);
  }, [view.finished]);
  const recent = !view.finished || view.finished !== expired;
  const failure = fallback
    ? view.failure || ui.machineSortingSwitchedToCompatibilityMode
    : undefined;
  const lanes = [0, 1, 2, 3].map((i) =>
    i < threads ? (view.lanes[i] ?? null) : null,
  );
  const labels = lanes.map((v, i) => describe(v, i, threads, failure));
  const rows = tasks(props);
  const local = !!threads && !!view.started && !view.finished;
  const running = rows.filter((r) => r.running);
  const primary =
    rows[0]?.name === ui.verification ? rows[0] : (running[0] ?? rows[0]);
  const active = local || running.length > 0;
  const warning = !!failure || rows.some((r) => r.problem);
  const { direction } = props;
  const uploading = props.transfers.length > 0;
  const summary = uploading
    ? direction +
      (ui.zhProcessed + " ") +
      props.transfers.reduce((n, l) => n + l.done, 0) +
      (" " + ui.items3)
    : primary
      ? primary.name + " · " + primary.state
      : local
        ? ui.inSortingList
        : failure
          ? ui.compatibilityMode
          : ui.backgroundIdle;
  return (
    <>
      <div
        className="poolMeters"
        role="group"
        aria-label={
          uploading ? direction + ui.thread : ui.machineBackgroundThread
        }
      >
        {uploading
          ? props.transfers.map((lane, i) => {
              const state = lane.item
                ? direction + ui.inProgress2
                : lane.error
                  ? ui.notConfirmed
                  : lane.done
                    ? ui.done
                    : ui.ready;
              const label =
                direction +
                (ui.thread + " ") +
                (i + 1) +
                " · " +
                state +
                (" " + ui.processed + " ") +
                lane.done +
                (" " + ui.items3) +
                (lane.item ? " · " + lane.item.name : "");
              return (
                <div
                  className="threadMeter"
                  key={i}
                  data-lane={i + 1}
                  data-state={
                    lane.item ? "working" : lane.done ? "done" : "idle"
                  }
                  title={label}
                  role="status"
                  aria-label={label}
                >
                  <b>{i + 1}</b>
                  <div className="threadTrack">
                    <i
                      style={{
                        width: lane.item ? "38%" : lane.done ? "100%" : "0%",
                      }}
                    />
                  </div>
                  <span>{state}</span>
                </div>
              );
            })
          : lanes.map((v, i) => (
              <LaneMeter
                key={i}
                number={i + 1}
                lane={v}
                label={labels[i]}
                enabled={i < threads}
                recent={recent}
                failed={!!failure}
              />
            ))}
      </div>
      <button
        type="button"
        className="taskToggle"
        data-running={active}
        data-warning={warning}
        aria-haspopup="dialog"
        aria-label={ui.viewBackgroundWork + " " + summary}
        title={[
          ui.viewBackgroundWorkAndRecentVerification,
          ...rows.map((r) => r.detail),
        ].join("\n")}
        onClick={() => show(true)}
      >
        <ActivityIcon size={14} />
        <span>{summary}</span>
        {running.length > 1 && <b>+{running.length - 1}</b>}
        <ChevronUp size={12} />
      </button>
      {open && (
        <Modal title={ui.backgroundWork} close={() => show(false)}>
          <div className="taskReport">
            <h3>
              {ui.machineSorting}{" "}
              {view.visible !== undefined &&
                threads > 0 &&
                " " +
                  ui.display +
                  " " +
                  view.visible.toLocaleString() +
                  (" " + ui.items3)}
              <em>
                {failure
                  ? ui.compatibilityMode
                  : local
                    ? ui.inProgress
                    : threads
                      ? ui.ready
                      : ui.notEnabled}
              </em>
            </h3>
            {lanes.map((_, i) => (
              <div className="threadDetail" data-lane={i + 1} key={i}>
                <b>{i + 1}</b>
                <strong>
                  {i === 0 ? ui.filterAndMerge : ui.partitionFilter}
                </strong>
                <span>{labels[i]}</span>
              </div>
            ))}
            <p>{ui.displayNumberOfEntriesCheckedIn}</p>
            <h3>{ui.flickrAndCache}</h3>
            {rows.length === 0 && <p>{ui.noWorkToBeExecuted}</p>}
            {rows.map((r) => (
              <div className="jobDetail" key={r.name}>
                <strong className={r.problem ? "bad" : ""}>
                  {r.name} · {r.state}
                </strong>
                {r.name === ui.verification && check && (
                  <em>
                    <Age at={check.at} />
                  </em>
                )}
                <p>{r.detail}</p>
              </div>
            ))}
            {check && !check.running && (
              <div className="jobDetail">
                <strong>
                  {ui.lastVerification} {time(check.at)}
                </strong>
                <p className={check.problem ? "bad" : ""}>{check.text}</p>
              </div>
            )}
            <p>
              {ui.manuallyFlagAsFlagged} {props.flags.toLocaleString()}{" "}
              {ui.entriesClosingTheWindowWillNot}
            </p>
          </div>
        </Modal>
      )}
    </>
  );
}
function phaseLabel(phase: Lane["phase"]) {
  return {
    準備: ui.preparing,
    建檔: ui.create,
    篩選: ui.filter,
    排序: ui.sort,
    等候: ui.waiting3,
    合併: ui.merge,
    分群: ui.group,
    完成: ui.done,
  }[phase];
}
