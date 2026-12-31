import { useEffect, useRef, useState, type ReactNode } from "react";

// Keep the grid cells addressable for range selection and keyboard scrolling.
// Only mount CachedImage near the viewport: it starts an IPC request before
// the browser can apply native lazy loading to the resulting data URL.
const observers = new WeakMap<Element, IntersectionObserver>();
const pendingThumbs = new WeakMap<Element, () => void>();
export function NearViewport({
  children,
  selector,
}: {
  children: ReactNode;
  selector: string;
}) {
  const placeholder = useRef<HTMLSpanElement>(null);
  const [ready, show] = useState(false);
  useEffect(() => {
    const cell = placeholder.current?.parentElement;
    const root = cell?.closest(selector);
    if (!cell || !root || typeof IntersectionObserver === "undefined") {
      show(true);
      return;
    }
    let observer = observers.get(root);
    if (!observer) {
      observer = new IntersectionObserver(
        (entries, self) => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue;
            self.unobserve(target);
            pendingThumbs.get(target)?.();
            pendingThumbs.delete(target);
          }
        },
        { root, rootMargin: "280px 0px" },
      );
      observers.set(root, observer);
    }
    pendingThumbs.set(cell, () => show(true));
    observer.observe(cell);
    return () => {
      observer.unobserve(cell);
      pendingThumbs.delete(cell);
    };
  }, [selector]);
  return ready ? children : <span ref={placeholder} aria-hidden="true" />;
}
