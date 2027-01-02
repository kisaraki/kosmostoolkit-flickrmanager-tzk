import {
  availableMonitors,
  primaryMonitor,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
  type Monitor,
} from "@tauri-apps/api/window";
import { placePanel, type Frame } from "./quickUpload";

const frameKey = "tzk.quick.frame";
const lockKey = "tzk.quick.locked";
const panel = getCurrentWindow();

function display(m: Monitor) {
  return { ...m.workArea.position, ...m.workArea.size, scale: m.scaleFactor };
}
export async function restoreFrame(reset = false) {
  const [primary, available] = await Promise.all([
    primaryMonitor(),
    availableMonitors(),
  ]);
  if (!available.length && !primary) return;
  let saved: Frame | undefined;
  if (!reset) {
    try {
      saved = JSON.parse(localStorage.getItem(frameKey) ?? "null");
    } catch {
      /* Replace invalid preferences with a visible default. */
    }
  }
  const frame = placePanel(
    (primary ? [primary, ...available] : available).map(display),
    saved,
  );
  await panel.setPosition(new PhysicalPosition(frame.x, frame.y));
  await panel.setSize(new PhysicalSize(frame.width, frame.height));
  remember(frame);
}
function remember(frame: Frame) {
  localStorage.setItem(
    frameKey,
    JSON.stringify({
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
    }),
  );
}
export function locked() {
  return localStorage.getItem(lockKey) === "1";
}
export async function lock(value: boolean) {
  await panel.setResizable(!value);
  localStorage.setItem(lockKey, value ? "1" : "0");
}
export async function setupFrame() {
  await restoreFrame();
  if (locked()) await lock(true);
  const [position, size] = await Promise.all([
    panel.outerPosition(),
    panel.outerSize(),
  ]);
  const frame = {
    x: position.x,
    y: position.y,
    width: size.width,
    height: size.height,
  };
  // Record native changes as they happen, including immediately before exit.
  await panel.onMoved(({ payload: { x, y } }) => {
    if (x <= -32000 && y <= -32000) return;
    Object.assign(frame, { x, y });
    remember(frame);
  });
  await panel.onResized(({ payload: { width, height } }) => {
    if (!width || !height) return;
    Object.assign(frame, { width, height });
    remember(frame);
  });
}
