type FileRef = { id: number; name: string };
export type UploadLane = { item?: FileRef; done: number; error?: boolean };

// Claim one item at a time. A missing receipt stops new work, never a request
// already sent to Flickr. The caller syncs once after every worker settles.
export async function uploadQueue<T extends FileRef>(
  files: readonly T[],
  send: (file: T) => Promise<boolean>,
  report: (snapshot: UploadLane[]) => void,
) {
  const lanes: UploadLane[] = Array.from({ length: 4 }, () => ({ done: 0 }));
  let next = 0,
    stopped = false;
  async function worker(index: number) {
    let done = 0;
    while (!stopped && next < files.length) {
      const item = files[next++];
      lanes[index] = { done, item };
      report([...lanes]);
      const ok = await send(item);
      if (ok) done++;
      else stopped = true;
      lanes[index] = { done, error: !ok };
      report([...lanes]);
    }
  }
  await Promise.all(lanes.map((_, i) => worker(i)));
  return !stopped;
}
