type FileRef = { id: number | string; name: string };
export type TransferLane = { item?: FileRef; done: number; error?: boolean };

// Claim one item at a time. A missing receipt stops new work, never a request
// already sent to Flickr. The caller syncs once after every worker settles.
export async function transferQueue<T extends FileRef>(
  files: readonly T[],
  send: (file: T) => Promise<boolean | "skip" | "failed">,
  report: (snapshot: TransferLane[]) => void,
  shouldStop: () => boolean = () => false,
) {
  const lanes: TransferLane[] = Array.from({ length: 4 }, () => ({ done: 0 }));
  let next = 0,
    stopped = false;
  async function worker(index: number) {
    let done = 0;
    while (!stopped && next < files.length && !shouldStop()) {
      const item = files[next++];
      try {
        lanes[index] = { done, item };
        report([...lanes]);
        const ok = await send(item);
        if (ok !== false) done++;
        if (ok === false) stopped = true;
        lanes[index] = { done, error: !ok || ok === "failed" };
        report([...lanes]);
      } catch (error) {
        stopped = true;
        lanes[index] = { done, error: true };
        report([...lanes]);
        throw error;
      }
    }
  }
  // Even a thrown callback must not unlock the UI while sibling writes run.
  const results = await Promise.allSettled(lanes.map((_, i) => worker(i)));
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
  return !stopped && next === files.length;
}
