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
  direction: "上傳" | "下載";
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
      name: "目前操作",
      state: "處理中",
      detail: busy,
      running: true,
    });
  if (c?.running)
    rows.push({
      name: "核實",
      state: (c.waiting ? "等待 " : "") + c.verified + " / " + c.total + " 筆",
      detail: c.text,
      running: !c.waiting,
    });
  if (a)
    rows.push({
      name: a.rebuilding ? "索引" : "同步",
      state: a.deferred
        ? "待確認"
        : a.error
          ? "未完成"
          : a.paused
            ? "暫停"
            : a.waiting
              ? "等待額度"
              : "進行中",
      detail: a.text,
      running: !a.error && !a.paused && !a.deferred && !a.waiting,
      problem: a.error || a.deferred,
    });
  if (w && !w.done) {
    const blocked = busy || c?.running || (a && !a.error);
    const waiting = w.waiting || blocked;
    rows.push({
      name: "快取",
      state: w.error
        ? "未完成"
        : w.deferred
          ? "待接續"
          : paused
            ? "暫停"
            : blocked
              ? "等待其他工作"
              : w.waiting
                ? "等待中"
                : "進行中",
      detail: w.text,
      problem: !!w.error,
      running: !paused && !waiting && !w.deferred && !w.error,
    });
  }
  return rows;
}
const time = (at: number) =>
  new Date(at).toLocaleTimeString("zh-TW", { hour12: false });
function describe(
  lane: Lane | null,
  index: number,
  threads: number,
  failure?: string,
) {
  if (failure) return "相容模式 · " + failure;
  if (index >= threads)
    return threads
      ? "未啟用 · 依可用核心數分配"
      : "未啟用 · 清單超過 500 筆時才使用";
  if (!lane) return "待命 · 本次沿用上次排序";
  const detail =
    lane.phase === "完成"
      ? "檢查 " + lane.done.toLocaleString() + " 筆"
      : lane.phase === "等候"
        ? "等候其他分區"
        : lane.total
          ? lane.done.toLocaleString() +
            " / " +
            lane.total.toLocaleString() +
            " 筆"
          : "";
  return [lane.phase, detail, time(lane.at)].filter(Boolean).join(" · ");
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
    ? "相容"
    : !enabled
      ? "停用"
      : idle
        ? "待命"
        : done
          ? "完成"
          : percent === undefined
            ? lane.phase
            : percent + "%";
  const name = "執行緒 " + number;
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
  return <>{Math.max(0, Math.floor((now - at) / 1000))} 秒前更新</>;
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
    ? view.failure || "本機整理已切換相容模式"
    : undefined;
  const lanes = [0, 1, 2, 3].map((i) =>
    i < threads ? (view.lanes[i] ?? null) : null,
  );
  const labels = lanes.map((v, i) => describe(v, i, threads, failure));
  const rows = tasks(props);
  const local = !!threads && !!view.started && !view.finished;
  const running = rows.filter((r) => r.running);
  const primary = rows[0]?.name === "核實" ? rows[0] : (running[0] ?? rows[0]);
  const active = local || running.length > 0;
  const warning = !!failure || rows.some((r) => r.problem);
  const { direction } = props;
  const uploading = props.transfers.length > 0;
  const summary = uploading
    ? direction +
      "中 · 已處理 " +
      props.transfers.reduce((n, l) => n + l.done, 0) +
      " 筆"
    : primary
      ? primary.name + " · " + primary.state
      : local
        ? "整理清單中"
        : failure
          ? "相容模式"
          : "背景待命";
  return (
    <>
      <div
        className="poolMeters"
        role="group"
        aria-label={uploading ? direction + "執行緒" : "本機背景執行緒"}
      >
        {uploading
          ? props.transfers.map((lane, i) => {
              const state = lane.item
                ? direction + "中"
                : lane.error
                  ? "未確認"
                  : lane.done
                    ? "完成"
                    : "待命";
              const label =
                direction +
                "執行緒 " +
                (i + 1) +
                " · " +
                state +
                " · 已處理 " +
                lane.done +
                " 筆" +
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
        aria-label={"查看背景工作 · " + summary}
        title={[
          "查看背景工作與最近核實結果",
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
        <Modal title="背景工作" close={() => show(false)}>
          <div className="taskReport">
            <h3>
              本機整理{" "}
              {view.visible !== undefined &&
                threads > 0 &&
                " · 顯示 " + view.visible.toLocaleString() + " 筆"}
              <em>
                {failure
                  ? "相容模式"
                  : local
                    ? "進行中"
                    : threads
                      ? "待命"
                      : "尚未啟用"}
              </em>
            </h3>
            {lanes.map((_, i) => (
              <div className="threadDetail" data-lane={i + 1} key={i}>
                <b>{i + 1}</b>
                <strong>{i === 0 ? "篩選與合併" : "分區篩選"}</strong>
                <span>{labels[i]}</span>
              </div>
            ))}
            <p>
              各列顯示本次檢查的筆數。切換拍攝日可沿用排序。相簿變更是否完成，請看下方核實結果。
            </p>
            <h3>Flickr 與快取</h3>
            {rows.length === 0 && <p>目前沒有待執行的工作。</p>}
            {rows.map((r) => (
              <div className="jobDetail" key={r.name}>
                <strong className={r.problem ? "bad" : ""}>
                  {r.name} · {r.state}
                </strong>
                {r.name === "核實" && check && (
                  <em>
                    <Age at={check.at} />
                  </em>
                )}
                <p>{r.detail}</p>
              </div>
            ))}
            {check && !check.running && (
              <div className="jobDetail">
                <strong>上次核實 · {time(check.at)}</strong>
                <p className={check.problem ? "bad" : ""}>{check.text}</p>
              </div>
            )}
            <p>
              本次連線手動標為待複核 {props.flags.toLocaleString()}{" "}
              筆。關閉視窗不會停止工作或重送變更。
            </p>
          </div>
        </Modal>
      )}
    </>
  );
}
