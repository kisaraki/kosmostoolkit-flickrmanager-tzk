import { useState, useEffect, type ComponentProps } from "react";
import { invoke } from "@tauri-apps/api/core";
import { cached } from "./localCache";

// Keep scrolling from creating dozens of simultaneous CDN downloads.
const queue: Array<() => void> = [];
let running = 0;
async function download(url: string) {
  if (running >= 6) await new Promise<void>((resume) => queue.push(resume));
  running++;
  try {
    return await invoke<string>("cached_thumbnail", { url });
  } finally {
    running--;
    queue.shift()?.();
  }
}
export function CachedImage({ src, ...props }: ComponentProps<"img">) {
  const [loaded, setLoaded] = useState<{ url: string; data: string }>();
  const url = typeof src === "string" && src.startsWith("https://") ? src : "";
  useEffect(() => {
    if (!url) return;
    let active = true;
    const timer = setTimeout(() => {
      void cached<string>("thumb", url, () => download(url))
        .catch(() => url)
        .then((data) => {
          if (active) setLoaded({ url, data });
        });
    }, 25);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url]);
  return (
    <img
      {...props}
      src={url ? (loaded?.url === url ? loaded.data : undefined) : src}
    />
  );
}
