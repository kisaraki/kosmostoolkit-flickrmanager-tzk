import { DEFAULT_PAGE_SIZE, pageCount } from "./common";
import { useMemo, useState, useEffect } from "react";
import {
  libraryView,
  toggleId,
  visibleSelection,
  type Subset,
} from "./filters";

export function useVisiblePage(
  page: number,
  count: number,
  go: (page: number) => void,
  pending = false,
  pageSize = DEFAULT_PAGE_SIZE,
) {
  const visible = Math.min(page, pageCount(count, pageSize));
  useEffect(() => {
    if (!pending && page !== visible) go(visible);
  }, [page, visible, go, pending]);
  return visible;
}

export function useLibrary<T extends { id: string | number }>(
  base: T[],
  selected: Set<T["id"]>,
  select: (ids: Set<T["id"]>) => void,
  go: (page: number) => void,
  reviewed?: ReadonlySet<T["id"]>,
  persistent = false,
) {
  type K = T["id"];
  const [flags, setFlags] = useState<Set<K>>(new Set());
  const [subset, setSubset] = useState<Subset>("all");
  const view = useMemo(
    () => libraryView(base, subset, selected, flags, reviewed),
    [base, subset, selected, flags, reviewed],
  );
  function load(savedFlags = new Set<K>(), savedSubset: Subset = "all") {
    setFlags(savedFlags);
    setSubset(savedSubset);
  }
  function switchTo(next: Subset) {
    if (next === subset) next = "all";
    const target = libraryView(base, next, selected, flags, reviewed);
    if (!persistent) select(visibleSelection(target.items, selected));
    setSubset(next);
    go(1);
  }
  function flag(id: K) {
    if (persistent && selected.size) {
      const next = new Set(flags);
      const remove = [...selected].every((key) => flags.has(key));
      for (const key of selected)
        if (remove) next.delete(key);
        else next.add(key);
      setFlags(next);
      return;
    }
    const updated = toggleId(flags, id);
    setFlags(updated);
    if (subset === "flagged" && !updated.has(id) && selected.has(id))
      select(toggleId(selected, id));
  }
  return {
    ...view,
    subset,
    flags,
    flag,
    load,
    switchTo,
    clear: () => setSubset("all"),
  };
}
