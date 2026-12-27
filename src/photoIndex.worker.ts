import { throttleSteps, type Step, type Pulse } from "./workerProgress";
import {
  Partition,
  mergeParts,
  sliceFor,
  forDay,
  type Row,
  type Query,
  type Part,
  type Segment,
} from "./photoIndex";

const partition = new Partition();
let ports: MessagePort[] = [];
let rows: Row[] = [];
let merged: ReturnType<typeof mergeParts> | undefined;
type Message =
  { ports: MessagePort[] } | { lane: MessagePort } | { job: Query };
const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<Message>) => void;
  postMessage: (data: unknown, transfer: Transferable[]) => void;
};

function pulse(lane: number, step: Step) {
  worker.postMessage({ lane, ...step } satisfies Pulse, []);
}
function remote(port: MessagePort, segment: Segment, lane: number) {
  return new Promise<Part>((resolve, reject) => {
    port.onmessage = ({ data }: MessageEvent<Part | Step | null>) => {
      if (!data) return reject(Error("索引工作失敗"));
      if ("phase" in data) return pulse(lane, data);
      pulse(lane, { phase: "完成", done: data.examined, total: data.examined });
      resolve(data);
    };
    port.onmessageerror = reject;
    port.postMessage(segment);
  });
}
// Only one query runs at a time. Each helper returns a sorted run directly
// to the coordinator without copying intermediate arrays into React.
async function compute(job: Query) {
  let examined = 0;
  if (!job.reuse || job.rows.length || !merged) {
    if (job.reset) rows = [];
    const base = rows.length;
    const piece = (i: number) => sliceFor(job, base, i, ports.length + 1);
    const pending = ports.map((port, i) => remote(port, piece(i + 1), i + 1));
    for (const row of job.rows) rows.push(row);
    const report = throttleSteps((step) => pulse(0, step));
    const own = partition.run(piece(0), report);
    examined = own.examined;
    if (pending.length)
      pulse(0, { phase: "等候", done: own.examined, total: own.examined });
    merged = mergeParts(
      rows,
      [own, ...(await Promise.all(pending))],
      job.options,
      report,
    );
  }
  pulse(0, { phase: "分群", done: 0, total: merged.order.length });
  const result = forDay(rows, merged, job.preferred);
  worker.postMessage({ ...result, examined }, [result.positions.buffer]);
}
worker.onmessage = ({ data }) => {
  if ("ports" in data) ports = data.ports;
  else if ("lane" in data) {
    const port = data.lane;
    port.onmessage = (e: MessageEvent<Segment>) => {
      try {
        const part = partition.run(
          e.data,
          throttleSteps((step) => port.postMessage(step)),
        );
        port.postMessage(part, [part.positions.buffer]);
      } catch {
        port.postMessage(null);
      }
    };
  } else void compute(data.job).catch(() => worker.postMessage(null, []));
};
