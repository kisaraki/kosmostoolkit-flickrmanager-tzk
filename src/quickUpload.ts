export type Frame = { x: number; y: number; width: number; height: number };
type Display = Frame & { scale: number };
export function placePanel(
  [primary, ...others]: Display[],
  saved?: Frame,
): Frame {
  if (
    saved &&
    [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite) &&
    saved.width > 0 &&
    saved.height > 0
  ) {
    const screen = [primary, ...others].find(
      (d) =>
        saved.x >= d.x &&
        saved.y >= d.y &&
        saved.x < d.x + d.width &&
        saved.y < d.y + d.height,
    );
    if (screen) {
      const width = Math.min(
        screen.width,
        Math.max(Math.round(210 * screen.scale), saved.width),
      );
      const height = Math.min(
        screen.height,
        Math.max(Math.round(180 * screen.scale), saved.height),
      );
      return {
        x: Math.min(screen.x + screen.width - width, saved.x),
        y: Math.min(screen.y + screen.height - height, saved.y),
        width,
        height,
      };
    }
  }
  const side = Math.round(250 * primary.scale),
    inset = Math.round(24 * primary.scale);
  return {
    x: primary.x + Math.max(0, primary.width - side - inset),
    y: primary.y + Math.max(0, primary.height - side - inset),
    width: side,
    height: side,
  };
}

export function dragOutside(
  start: { x: number; y: number },
  x: number,
  y: number,
  width: number,
  height: number,
) {
  return (
    (x < 0 || y < 0 || x >= width || y >= height) &&
    Math.hypot(start.x - x, start.y - y) >= 6
  );
}

export type UploadItem = {
  id: number;
  name: string;
  size: number;
  video: boolean;
  addedAt: number;
  remote?: string;
  error?: string;
};
export function publicRows(
  rows: UploadItem[],
  sending: ReadonlySet<number | string>,
) {
  return rows.map(({ id, name, addedAt, video, error, remote }) => ({
    id,
    name,
    video,
    addedAt,
    status: error
      ? ("error" as const)
      : remote
        ? ("done" as const)
        : sending.has(id)
          ? ("sending" as const)
          : ("waiting" as const),
  }));
}
export type QuickView = {
  revision: number;
  rows: ReturnType<typeof publicRows>;
  readOnly: boolean;
  busy: boolean;
  confirm: boolean;
  message: string;
};
export type QuickAction =
  | { type: "refresh" }
  | { type: "remove"; revision: number; id: number }
  | { type: "readonly"; revision: number; value: boolean }
  | { type: "start" | "keep" | "clear"; revision: number };
export function canChange(
  v: Omit<QuickView, "rows" | "message">,
  revision: number,
) {
  return v.revision === revision && !v.readOnly && !v.busy && !v.confirm;
}
