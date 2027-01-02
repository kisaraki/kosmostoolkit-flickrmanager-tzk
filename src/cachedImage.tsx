import { ui } from "./i18n";
import {
  useState,
  useEffect,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { ImageOff } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { cached } from "./localCache";
import { alternateThumbnail, ThumbnailQueue } from "./thumbnail";

const queue = new ThumbnailQueue();
const failed = new Map<() => void, string>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function retryThumbnails() {
  for (const retry of [...failed.keys()]) retry();
}
export function PreviewRetry() {
  const count = useSyncExternalStore(
    subscribe,
    () => new Set(failed.values()).size,
  );
  useEffect(() => {
    window.addEventListener("online", retryThumbnails);
    return () => window.removeEventListener("online", retryThumbnails);
  }, []);
  return count ? (
    <button
      onClick={retryThumbnails}
      title={ui.retryPreviewForThumbnailsThatCannot}
    >
      {ui.retryPreview}
      {count}）
    </button>
  ) : null;
}

function decodes(src: string) {
  return new Promise<boolean>((resolve) => {
    const image = new Image();
    const done = (valid: boolean) => {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(valid);
    };
    const timer = setTimeout(() => done(false), 8000);
    image.onload = () => done(image.naturalWidth > 0);
    image.onerror = () => done(false);
    image.referrerPolicy = "no-referrer";
    image.src = src;
  });
}

const valid = (value: string) =>
  typeof value === "string" &&
  value.startsWith("data:image/") &&
  decodes(value);

// Share a cold download even if a catalogue edit changed the metadata epoch.
const downloads = new Map<string, Promise<string>>();
export function downloadThumbnail(url: string, background = false) {
  const current = downloads.get(url);
  if (current) return current;
  const job = queue
    .run(
      url,
      async () => {
        if (!navigator.onLine) throw Error("網路已離線");
        for (const candidate of [url, alternateThumbnail(url)]) {
          if (!candidate) continue;
          try {
            const data = await invoke<string>("cached_thumbnail", {
              url: candidate,
            });
            if (await valid(data)) return data;
          } catch {
            // A single size may be unavailable while another is ready.
          }
        }
        throw Error("無法下載縮圖");
      },
      background,
    )
    .finally(() => downloads.delete(url));
  downloads.set(url, job);
  return job;
}

async function preview(url: string) {
  try {
    return await cached("thumb", url, () => downloadThumbnail(url), valid);
  } catch {
    if (!navigator.onLine) throw Error("網路已離線");
    // Retain WebKit's own network fallback without caching a failed response.
    return queue.run(url, async () => {
      if (await decodes(url)) return url;
      throw Error("無法讀取縮圖");
    });
  }
}

type Props = ComponentProps<"img"> & { onUnavailable?: () => void };
function RemoteImage({
  src,
  onUnavailable,
  ...props
}: Props & { src: string }) {
  const [data, setData] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const unwatch = queue.watch(src);
    const timer = setTimeout(() => {
      void preview(src).then(
        (value) => {
          if (active) setData(value);
        },
        () => {
          if (active) setData("");
        },
      );
    }, 6);
    return () => {
      active = false;
      clearTimeout(timer);
      unwatch();
    };
  }, [src, attempt]);
  useEffect(() => {
    if (data !== "") return;
    onUnavailable?.();
    const retry = () => {
      setData(undefined);
      setAttempt((n) => n + 1);
    };
    failed.set(retry, src);
    notify();
    return () => {
      failed.delete(retry);
      notify();
    };
  }, [src, data]);
  if (data === undefined)
    return <span className="loading" aria-label={ui.loadingThumbnail} />;
  if (!data)
    return (
      <ImageOff size={20} aria-label={ui.unableToLoadThumbnailPleaseTry} />
    );
  return (
    <img
      {...props}
      src={data}
      referrerPolicy="no-referrer"
      onError={() => setData("")}
    />
  );
}

export function CachedImage({ src, onUnavailable, ...props }: Props) {
  if (typeof src === "string" && src.startsWith("https://"))
    return (
      <RemoteImage
        key={src}
        src={src}
        onUnavailable={onUnavailable}
        {...props}
      />
    );
  return <img {...props} src={src} />;
}
