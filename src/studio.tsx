import { useControlClick } from "./controlClick";
import { NearViewport } from "./nearViewport";
import appIcon from "../icon.svg";
import { HelpDialog } from "./helpDialog";
import { CachedImage } from "./cachedImage";
import {
  Fragment,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  type MouseEvent,
  type CSSProperties,
} from "react";
import { Compare, usePreview } from "./compare";
import {
  CloudUpload,
  Aperture,
  LayoutGrid,
  List,
  Columns2,
  Image as Picture,
  PanelLeft,
  PanelRight,
  ChevronRight,
  ChevronLeft,
  Check,
  CheckCheck,
  Expand,
  Minimize,
  Images,
  Star,
  Keyboard,
  CircleHelp,
  Search,
  ImageOff,
  X,
  CheckSquare2,
  SquareDashed,
  ZoomIn,
  ZoomOut,
  Folder,
  FolderOpen,
  Film,
  Flag,
  CircleDashed,
} from "lucide-react";
import { subsetLabel, type Subset } from "./filters";
import { Modal, Pages } from "./shared";
import {
  type Asset,
  type Options,
  chooseIds,
  invert,
  pageOf,
  comparePair,
  comparisonStep,
  selectionAction,
  keepOne,
} from "./browser";
import { DEFAULT_PAGE_SIZE, FLICKR_GRID_PAGE_SIZE, take } from "./common";
import "./studio.css";
import { shortcut, type PhotoAction } from "./photoActions";
type Mode = "grid" | "list" | "view" | "compare";
const sizes = (n?: number) =>
  n == null
    ? "—"
    : n >= 1e6
      ? (n / 1e6).toFixed(2) + " MB"
      : Math.ceil(n / 1e3) + " KB";
function Tool({
  label,
  click,
  active = false,
  disabled = false,
  children,
}: {
  label: string;
  click: () => void;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={"tool" + (active ? " on" : "")}
      disabled={disabled}
      onClick={click}
    >
      {children}
    </button>
  );
}
function Thumb({ src, name }: { src?: string; name: string }) {
  const [bad, failed] = useState("");
  if (src === undefined) return <span className="loading" />;
  if (!src || bad === src)
    return <ImageOff size={20} aria-label="無法讀取縮圖" />;
  return (
    <CachedImage
      src={src}
      alt={name}
      draggable={false}
      onError={() => failed(src)}
      referrerPolicy="no-referrer"
    />
  );
}

function Histogram({ src }: { src: string }) {
  const plot = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = plot.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, 512, 140);
    const img = new Image();
    img.onload = () => {
      const sample = document.createElement("canvas");
      sample.width = img.naturalWidth;
      sample.height = img.naturalHeight;
      const small = sample.getContext("2d");
      if (!small) return;
      small.drawImage(img, 0, 0);
      const px = small.getImageData(0, 0, sample.width, sample.height).data;
      const bins = [
        new Float32Array(256),
        new Float32Array(256),
        new Float32Array(256),
      ];
      for (let i = 0; i < px.length; i += 4)
        for (let j = 0; j < 3; j++) bins[j][px[i + j]]++;
      const max = Math.sqrt(Math.max(1, ...bins.map((b) => Math.max(...b))));
      ctx.globalCompositeOperation = "screen";
      for (let c = 0; c < 3; c++) {
        ctx.fillStyle = ["#e15650", "#4eac74", "#437ee5"][c];
        ctx.beginPath();
        ctx.moveTo(0, 140);
        for (let i = 0; i < 256; i++)
          ctx.lineTo(i * 2, 140 - (Math.sqrt(bins[c][i]) / max) * 133);
        ctx.lineTo(512, 140);
        ctx.closePath();
        ctx.fill();
      }
    };
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [src]);
  return (
    <canvas
      ref={plot}
      width="512"
      height="140"
      className="plot"
      role="img"
      aria-label="縮圖 RGB 直方圖"
    />
  );
}
function Rating({
  value,
  disabled = false,
  change,
}: {
  value: number;
  disabled?: boolean;
  change: (v: number) => void;
}) {
  return (
    <div className="stars" title="手動星等不影響原檔或 AI 評分">
      <span>星等</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          title={"設定手動星等為 " + n + " 星，不改原檔"}
          disabled={disabled}
          aria-label={n + " 星"}
          key={n}
          aria-pressed={value >= n}
          onClick={() => change(value === n ? 0 : n)}
        >
          <Star size={15} fill={value >= n ? "currentColor" : "none"} />
        </button>
      ))}
      <Tool
        label="清除星等 (0)"
        disabled={disabled || !value}
        click={() => change(0)}
      >
        <X size={13} />
      </Tool>
    </div>
  );
}
type Node = { title: string; path?: string; children: Map<string, Node> };
export function FolderTree({
  groups,
  counts,
  selected,
  change,
  disabled,
}: {
  groups: string[];
  counts: Map<string, number>;
  selected: string;
  change: (path: string) => void;
  disabled: boolean;
}) {
  const tree: Node = { title: "", children: new Map() };
  for (const group of groups) {
    let node = tree;
    for (const part of group.split(/[\\/]/)) {
      if (!node.children.has(part))
        node.children.set(part, { title: part, children: new Map() });
      node = node.children.get(part)!;
    }
    node.path = group;
  }
  function sub(node: Node, depth: number): ReactNode {
    return Array.from(node.children.values(), (child) => {
      const line = (
        <button
          type="button"
          disabled={disabled}
          className={"nav" + (selected === child.path ? " current" : "")}
          onClick={() => {
            if (child.path) change(child.path);
          }}
          title={child.path ?? child.title}
        >
          {selected === child.path ? (
            <FolderOpen size={15} />
          ) : (
            <Folder size={15} />
          )}
          <span>{child.title}</span>
          <small>{child.path ? counts.get(child.path) : ""}</small>
        </button>
      );
      return (
        <div key={child.title} className="branch">
          {child.children.size ? (
            <details open>
              <summary>
                {child.path ? (
                  line
                ) : (
                  <span className="folderTitle">{child.title}</span>
                )}
              </summary>
              {sub(child, depth + 1)}
            </details>
          ) : (
            line
          )}
        </div>
      );
    });
  }
  return <div className="tree">{sub(tree, 0)}</div>;
}
type StudioProps<T extends Asset> = {
  local?: boolean;
  hideCount?: boolean;
  title: string;
  scope: string;
  ready: boolean;
  pending?: boolean;
  busy: boolean;
  items: T[];
  selected: Set<T["id"]>;
  setSelected: (s: Set<T["id"]>) => void;
  options: Options;
  setOptions: (s: Options) => void;
  page: number;
  pageSize?: number;
  setPageSize?: (size: number) => void;
  go: (next: number) => void;
  image: (item: T) => string | undefined;
  left: ReactNode;
  right: ReactNode;
  top: ReactNode;
  notice: ReactNode;
  empty: ReactNode;
  footer: ReactNode;
  actions?: ReactNode;
  slideshow?: ReactNode;
  upload?: {
    active: boolean;
    toggle: (value: boolean) => void;
    panel: ReactNode;
  };
  batchStrip?: (marks: ReactNode) => ReactNode;
  summary?: ReactNode;
  details?: (item: T, index: number) => ReactNode;
  ranked?: boolean;
  rank?: (i: number) => string;
  caption?: (i: number) => string;
  memberships?: (item: T) => ReactNode;
  openDetails?: (it: T, i: number) => void;
  onPhotoAction?: (op: PhotoAction) => void;
  info?: string;
  library: {
    flags: ReadonlySet<T["id"]>;
    flag: (id: T["id"]) => void;
    subset: Subset;
    switchTo: (subset: Subset) => void;
    counts: Record<Subset, number>;
  };
  ordinal?: (i: number) => number;
  resultControls?: ReactNode;
  clearResults?: () => void;
};
export function Studio<T extends Asset>(p: StudioProps<T>) {
  const controlClick = useControlClick();
  const { items, page, selected, local, options, busy, ranked, library } = p;
  const uploading = !!p.upload?.active;
  const only = !ranked && library.subset === "selected";
  const ordinal = (n: number) => p.ordinal?.(n) ?? n + 1;
  const pageSize = p.pageSize ?? DEFAULT_PAGE_SIZE;
  const visible = take(items, page, pageSize),
    start = (page - 1) * pageSize;
  const [cursor, focus] = useState(0),
    [mode, view] = useState<Mode>("grid"),
    [side, left] = useState(true),
    [inspect, right] = useState(true),
    [film, reel] = useState(true),
    [wide, expand] = useState(false),
    [help, tips] = useState(false);
  const [width, resize] = useState(166),
    [zoom, magnify] = useState(1),
    [reference, pin] = useState(-1);
  const [menu, pop] = useState<{ x: number; y: number } | null>(null);
  const focusBatch = useRef(false);
  useLayoutEffect(() => {
    if (!menu && focusBatch.current) {
      focusBatch.current = false;
      document.getElementById("batch-strip")?.focus();
    }
  }, [menu]);
  const anchor = useRef<T["id"] | undefined>(undefined),
    grid = useRef<HTMLDivElement>(null),
    strip = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    last = useRef<Mode>("grid");
  const index =
    cursor >= start && cursor < start + visible.length ? cursor : start;
  const item = items[index];
  const thumb = item ? p.image(item) : undefined;
  const active = !!item && selected.has(item.id);
  const comparing =
    mode === "compare" && !!items[reference] && index !== reference && !!item;
  const reviewing = (mode === "view" || comparing) && !!item;
  const picture = usePreview(
    !!local,
    p.scope,
    reviewing ? item.id : undefined,
    thumb,
  );
  const fixed = comparing ? items[reference] : undefined;
  const referencePreview = usePreview(
    !!local,
    p.scope,
    fixed?.id,
    fixed ? p.image(fixed) : undefined,
  );
  function destination(step: number) {
    if (comparing) return comparisonStep(index, reference, items.length, step);
    return Math.min(items.length - 1, Math.max(0, index + step));
  }
  function swap() {
    if (!comparing || busy) return;
    pin(index);
    focus(reference);
    anchor.current = items[reference]?.id;
    p.go(pageOf(reference, pageSize));
  }
  function enterCompare() {
    if (busy) return;
    if (comparing) {
      change(last.current);
      return;
    }
    const pair = comparePair(
      items,
      ranked ? new Set<T["id"]>() : selected,
      index,
    );
    if (!pair) return;
    pin(pair[0]);
    focus(pair[1]);
    p.go(pageOf(pair[1], pageSize));
    anchor.current = items[pair[1]]?.id;
    change("compare");
  }
  const canSelect = !busy && !ranked && !!items.length;
  function setSelected(next: Set<T["id"]>) {
    if (only && comparing) change(last.current);
    p.setSelected(next);
  }
  const emptyBasket = !!p.batchStrip && !selected.size;
  // The current view can be empty while the cross-album basket has items.
  const markId = p.batchStrip ? selected.values().next().value : item?.id;
  function flag(id: T["id"] | undefined) {
    if (busy || emptyBasket || id === undefined) return;
    if (comparing) change(last.current);
    library.flag(id);
    pop(null);
  }
  const flagged = p.batchStrip
    ? selected.size > 0 && [...selected].every((id) => library.flags.has(id))
    : !!item && library.flags.has(item.id);
  const flagTitle = flagged ? "取消待複核" : "標為待複核";
  const ratings = p.batchStrip
    ? new Set([...selected].map((id) => options.stars[String(id)] || 0))
    : undefined;
  const ratingValue = ratings
    ? ratings.size > 1
      ? -1
      : [...ratings][0] || 0
    : item
      ? options.stars[item.id] || 0
      : 0;
  const size = width + "px";
  function navigate(n: number) {
    if (!items[n]) return;
    if (comparing && n === reference) {
      swap();
      return;
    }
    focus(n);
    const target = pageOf(n, pageSize);
    if (target !== page) p.go(target);
  }
  function change(next: Mode, target = index) {
    if (next !== "compare") pin(-1);
    if (next !== "view" && next !== "compare") {
      // Single and compare keep the paging of the view they were opened from.
      const nextSize =
        next === "grid" ? FLICKR_GRID_PAGE_SIZE : DEFAULT_PAGE_SIZE;
      if (p.setPageSize && pageSize !== nextSize) {
        focus(target);
        p.setPageSize(nextSize);
        p.go(pageOf(target, nextSize));
      }
      last.current = next;
      expand(false);
    }
    magnify(1);
    view(next);
    pop(null);
  }
  function open() {
    if (item?.video && p.openDetails) return p.openDetails(item, index);
    if (item) change(reviewing ? last.current : "view");
  }
  function pick(n: number, toggle = false, range = false, look = false) {
    if (!items[n] || busy) return;
    pop(null);
    navigate(n);
    if (
      !ranked &&
      (only ? (range ? !!p.batchStrip : toggle) : !look || toggle || range)
    ) {
      setSelected(
        chooseIds(
          items,
          selected,
          n,
          range
            ? Math.max(
                0,
                items.findIndex((it) => it.id === anchor.current),
              )
            : 0,
          toggle || !!p.batchStrip,
          range && p.batchStrip ? "toggle" : range,
        ),
      );
    }
    if (!range) anchor.current = items[n].id;
  }
  function click(n: number, e: MouseEvent) {
    if (e.detail > 1 && !e.shiftKey && !e.ctrlKey && !e.metaKey) return;
    pick(n, e.metaKey || e.ctrlKey, e.shiftKey);
  }
  function chooseAll() {
    if (canSelect && !only)
      setSelected(
        new Set([
          ...(p.batchStrip ? selected : []),
          ...items.map((it) => it.id),
        ]),
      );
  }
  function clear() {
    if (canSelect || (p.batchStrip && !busy && selected.size))
      setSelected(new Set());
  }
  function reverse() {
    if (canSelect && !only) {
      if (!p.batchStrip) return setSelected(invert(items, selected));
      const next = new Set(selected);
      for (const { id } of items) if (!next.delete(id)) next.add(id);
      setSelected(next);
    }
  }
  function alter(v: Partial<Options>) {
    if (mode === "compare") change(last.current);
    p.setOptions({ ...options, ...v });
    p.go(1);
    focus(0);
    anchor.current = undefined;
    if (!ranked && !p.batchStrip) setSelected(new Set());
  }
  function rate(star: number) {
    if (busy || emptyBasket || (!p.batchStrip && !item)) return;
    const stars = { ...options.stars };
    if (p.batchStrip && selected.size) {
      for (const id of selected) stars[id] = star;
    } else if (item) stars[item.id] = star;
    if (only) {
      if (star < options.min && !p.batchStrip && item) {
        const next = new Set(selected);
        next.delete(item.id);
        setSelected(next);
      }
      p.setOptions({ ...options, stars });
      if (options.order === "stars") {
        change(last.current);
        p.go(1);
        focus(0);
      }
    } else if (!ranked && (options.min || options.order === "stars"))
      alter({ stars });
    else p.setOptions({ ...options, stars });
    pop(null);
  }
  function context(e: MouseEvent, n: number) {
    e.preventDefault();
    if (busy) return;
    pick(n, false, false, true);
    pop({
      x: Math.max(4, Math.min(e.clientX, innerWidth - 226)),
      y: Math.max(
        4,
        Math.min(e.clientY, innerHeight - (p.batchStrip ? 185 : 316)),
      ),
    });
  }
  useEffect(() => {
    anchor.current = undefined;
    focus(0);
    pop(null);
    magnify(1);
    change("grid", 0);
  }, [p.scope]);
  useEffect(() => {
    const pos = index - start;
    const cell = grid.current?.children[pos] as HTMLElement | undefined;
    if (cell && scroller.current) {
      const r = cell.getBoundingClientRect(),
        s = scroller.current.getBoundingClientRect();
      if (r.top < s.top || r.bottom > s.bottom)
        cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    strip.current?.children[pos]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [index, mode, page, film, wide, width, p.scope]);
  useEffect(() => {
    if (!comparing) magnify(1);
  }, [item?.id, comparing]);
  useEffect(() => {
    if (mode === "compare" && !comparing) change(last.current);
  }, [mode, comparing]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.isComposing) return;
      const node = e.target as HTMLElement | null;
      if (node?.closest("input,select,textarea,[contenteditable=true]")) return;
      const key = e.key.toLowerCase(),
        mod = e.ctrlKey || e.metaKey;
      if (menu) {
        if (key === "escape") pop(null);
        return;
      }
      if (key === "?" || key === "f1") {
        e.preventDefault();
        tips(true);
        return;
      }
      if (uploading) {
        if (!busy && key === "escape") p.upload?.toggle(false);
        return;
      }
      if (busy || e.altKey) return;
      const op = shortcut(key, e.ctrlKey, e.metaKey, e.shiftKey);
      if (op && p.onPhotoAction && selected.size) {
        e.preventDefault();
        if (!e.repeat) p.onPhotoAction(op);
        return;
      }
      if (
        !p.ready &&
        !(
          p.batchStrip &&
          selected.size &&
          (key === "escape" || key === "p" || /^[0-5]$/.test(key))
        )
      )
        return;
      const action = selectionAction(e);
      if (action) {
        e.preventDefault();
        if (action === "clear") clear();
        else if (action === "all") chooseAll();
        else reverse();
        return;
      }
      if (mod) return;
      if (
        node?.matches("button:focus-visible,summary:focus-visible") &&
        [" ", "enter"].includes(key) &&
        !node.closest(".grid,.film")
      )
        return;
      const cols =
        mode === "grid" && grid.current
          ? Math.max(
              1,
              getComputedStyle(grid.current).gridTemplateColumns.split(" ")
                .length,
            )
          : 1;
      const steps: Record<string, number> = {
        arrowright: 1,
        arrowleft: -1,
        arrowdown: cols,
        arrowup: -cols,
        pageup: -pageSize,
        pagedown: pageSize,
        home: -index,
        end: items.length - 1 - index,
      };
      if (Object.hasOwn(steps, key)) {
        e.preventDefault();
        const n = destination(steps[key]);
        pick(n, false, e.shiftKey, reviewing || !!p.batchStrip);
        return;
      }
      if (key === "escape") {
        if (wide) expand(false);
        else if (reviewing) change(last.current);
        else if (!ranked && library.subset !== "all") library.switchTo("all");
        else clear();
      } else if (key === "enter") open();
      else if (key === " ") pick(index, true);
      else if (key === "c") enterCompare();
      else if (key === "p" && !e.repeat) flag(markId);
      else if (key === "x" && comparing) swap();
      else if ((key === "+" || key === "=") && reviewing)
        magnify((z) => Math.min(z + 0.5, 4));
      else if (key === "-" && reviewing) magnify((z) => Math.max(z - 0.5, 1));
      else if (key === "g") change("grid");
      else if (key === "e" && item) change("view");
      else if (key === "f" && item) {
        if (!reviewing) change("view");
        expand(!wide);
      } else if (/^[0-5]$/.test(key)) rate(Number(key));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  const modes: [Mode, string, ReactNode][] = [
    ["grid", "縮圖 (G)", <LayoutGrid size={15} />],
    ["list", "詳細資料", <List size={17} />],
    ["view", "單張檢視 (E)", <Picture size={16} />],
    ["compare", "雙張比較 (C)", <Columns2 size={16} />],
  ];
  const [previewOpen, setPreviewOpen] = useState(true);
  const marks = (
    <>
      <Rating
        disabled={busy || emptyBasket}
        value={ratingValue}
        change={rate}
      />
      <button
        className="inspector-flag"
        title={
          p.batchStrip
            ? "切換作業區全部選片的待複核旗標（P），不影響雲端"
            : "切換這張照片的待複核旗標（P）"
        }
        aria-pressed={flagged}
        disabled={busy || emptyBasket}
        onClick={() => flag(markId)}
      >
        <Flag size={13} fill={flagged ? "currentColor" : "none"} />
        {flagTitle}
        <kbd>P</kbd>
      </button>
    </>
  );
  const trueWide = wide && reviewing;
  const showLeft = side && !trueWide,
    showRight = inspect && !trueWide;
  const d = item ? item.date + (item.fallback ? " *" : "") : "";
  const label = item?.title || "未命名";
  const modeInfo = local ? "本機圖庫" : "Flickr";
  return (
    <div
      className={"shell" + (local ? " jury" : "") + (trueWide ? " full" : "")}
      style={{ "--cell": size } as CSSProperties}
    >
      <header className="topline">
        <div className="brand">
          <span>
            {local ? (
              <Aperture size={24} />
            ) : (
              <img src={appIcon} width={28} height={28} alt="" />
            )}
          </span>
          <strong>{local ? "Frame Jury" : "tzKflickrmanager"}</strong>
        </div>
        <div className="modes">
          {modes.map(([m, name, icon]) => (
            <Fragment key={m}>
              <Tool
                label={name}
                disabled={
                  (uploading ? busy : !p.ready) ||
                  (m === "view" && !item) ||
                  (m === "compare" && (busy || items.length < 2))
                }
                active={!uploading && mode === m}
                click={() => {
                  p.upload?.toggle(false);
                  if (m === "compare") enterCompare();
                  else change(m);
                }}
              >
                {icon}
                <span>
                  {m === "grid"
                    ? "縮圖"
                    : m === "list"
                      ? "清單"
                      : m === "compare"
                        ? "比較"
                        : "單張"}
                </span>
              </Tool>
              {m === "view" && !uploading && p.slideshow}
            </Fragment>
          ))}
          {p.upload && (
            <Tool
              label="上傳"
              disabled={busy}
              active={uploading}
              click={() => {
                expand(false);
                pop(null);
                change("grid");
                p.upload?.toggle(true);
              }}
            >
              <CloudUpload size={17} className="upload-mode" />
              <span>上傳</span>
            </Tool>
          )}
        </div>
        <div className="toolbar">
          {p.top}
          {!uploading && (
            <>
              <i className="sep" />
              <Tool
                label="顯示或隱藏資料夾"
                active={showLeft}
                click={() => {
                  expand(false);
                  left(trueWide || !side);
                }}
              >
                <PanelLeft size={17} />
              </Tool>
              <Tool
                label={
                  p.batchStrip ? "顯示或隱藏膠片批次作業區" : "顯示或隱藏膠卷列"
                }
                active={film && !trueWide}
                click={() => {
                  expand(false);
                  reel(trueWide || !film);
                }}
              >
                <Film size={16} />
              </Tool>
              <Tool
                label="顯示或隱藏資訊面板"
                active={showRight}
                click={() => {
                  expand(false);
                  right(trueWide || !inspect);
                }}
              >
                <PanelRight size={17} />
              </Tool>
            </>
          )}
          <Tool
            label={
              local ? "鍵盤快捷鍵與操作說明 (?)" : "HELP 使用說明 (? / F1)"
            }
            click={() => tips(true)}
          >
            {local ? <Keyboard size={18} /> : <CircleHelp size={18} />}
          </Tool>
        </div>
      </header>
      <div className="panes">
        {p.upload?.panel}
        {!uploading && (
          <>
            {showLeft && <aside className="folders">{p.left}</aside>}
            <main>
              <div className="path">
                <Images size={15} />
                <span>{modeInfo}</span>
                <ChevronRight size={13} />
                <strong title={p.title}>{p.title}</strong>
                {!p.hideCount && (
                  <small>
                    {items.length.toLocaleString()} {local ? "張" : "筆"}
                  </small>
                )}
                <div className="grow" />
                {ranked ? (
                  <span className="badge">{p.info} · 評審排名</span>
                ) : (
                  p.ready && (
                    <div className="subsets" role="group" aria-label="快速篩選">
                      {(
                        [
                          "selected",
                          "flagged",
                          ...(local ? ["unscored" as const] : []),
                        ] as const
                      ).map((key) => {
                        const Icon =
                          key === "selected"
                            ? CheckSquare2
                            : key === "flagged"
                              ? Flag
                              : CircleDashed;
                        const active = library.subset === key;
                        const label =
                          (active ? "取消篩選" : "只看") + subsetLabel[key];
                        return (
                          <button
                            key={key}
                            disabled={busy || (!active && !library.counts[key])}
                            title={label}
                            aria-label={
                              label + " " + library.counts[key] + " 張"
                            }
                            aria-pressed={active}
                            onClick={() => library.switchTo(key)}
                          >
                            <Icon size={13} />
                            <span>{subsetLabel[key]}</span>
                            {library.counts[key]}
                          </button>
                        );
                      })}
                    </div>
                  )
                )}
              </div>
              {p.notice}
              {p.summary}
              {p.ready && (
                <div className="controls">
                  {only ? (
                    <>
                      <b>只看已選</b>
                      <span>點選可瀏覽，取消勾選即可移出</span>
                      <div className="grow" />
                      <button
                        title="返回快速篩選前的範圍"
                        disabled={busy}
                        onClick={() => library.switchTo("all")}
                      >
                        返回原範圍
                      </button>
                    </>
                  ) : !ranked ? (
                    <>
                      <label className="find">
                        <Search size={14} />
                        <input
                          disabled={busy}
                          aria-label="搜尋相片檔名"
                          placeholder={local ? "搜尋檔名" : "搜尋標題"}
                          value={options.text}
                          onChange={(e) => alter({ text: e.target.value })}
                        />
                        {options.text && (
                          <Tool
                            label="清除搜尋"
                            disabled={busy}
                            click={() => alter({ text: "" })}
                          >
                            <X size={12} />
                          </Tool>
                        )}
                      </label>
                      <select
                        aria-label="排序方式"
                        disabled={busy}
                        value={options.order}
                        onChange={(e) => alter({ order: e.target.value })}
                      >
                        <option value="natural">原始順序</option>
                        <option value="name">名稱 A–Z</option>
                        <option value="new">拍攝由新到舊</option>
                        <option value="old">拍攝由舊到新</option>
                        <option value="stars">星等由高到低</option>
                        {local && <option value="size">檔案由大到小</option>}
                      </select>
                      <select
                        aria-label="篩選手動星等"
                        disabled={busy}
                        value={options.min}
                        onChange={(e) => alter({ min: Number(e.target.value) })}
                      >
                        <option value="0">全部星等</option>
                        {[5, 4, 3, 2, 1].map((s) => (
                          <option key={s} value={s}>
                            {s + " ★ 以上"}
                          </option>
                        ))}
                      </select>
                      <div className="grow" />
                      <Tool
                        label="全選篩選結果 (⌘/Ctrl+A)"
                        disabled={!canSelect}
                        click={chooseAll}
                      >
                        <CheckCheck size={16} />
                      </Tool>
                      <Tool
                        label="反向選取 (⌘/Ctrl+I)"
                        disabled={!canSelect}
                        click={reverse}
                      >
                        <CheckSquare2 size={15} />
                      </Tool>
                      {!p.batchStrip && (
                        <Tool
                          label="清除選取 (Esc)"
                          disabled={!canSelect || !selected.size}
                          click={clear}
                        >
                          <SquareDashed size={15} />
                        </Tool>
                      )}
                    </>
                  ) : (
                    p.resultControls
                  )}
                </div>
              )}
              {!p.ready ? (
                p.empty
              ) : !items.length && p.pending ? (
                <div className="empty" role="status">
                  正在整理照片…
                </div>
              ) : !items.length ? (
                <div className="empty">
                  <Search size={32} />
                  <strong>沒有符合條件的項目</strong>
                  {ranked ? (
                    <button
                      title="取消篩選並查看所有評審結果"
                      disabled={busy}
                      onClick={p.clearResults}
                    >
                      顯示全部評審結果
                    </button>
                  ) : library.subset !== "all" ? (
                    <button
                      title="返回快速篩選前的瀏覽範圍"
                      disabled={busy}
                      onClick={() => library.switchTo("all")}
                    >
                      取消快速篩選
                    </button>
                  ) : (
                    <button
                      title="取消標題及星等篩選"
                      disabled={busy}
                      onClick={() => alter({ text: "", min: 0 })}
                    >
                      清除搜尋與星等條件
                    </button>
                  )}
                </div>
              ) : comparing && fixed ? (
                <Compare
                  a={{
                    asset: fixed,
                    src: referencePreview,
                    position: ordinal(reference) - 1,
                    marked: selected.has(fixed.id),
                    stars: options.stars[fixed.id] || 0,
                    rank: p.rank?.(reference),
                  }}
                  b={{
                    asset: item,
                    src: picture,
                    position: ordinal(index) - 1,
                    marked: active,
                    stars: options.stars[item.id] || 0,
                    rank: p.rank?.(index),
                  }}
                  zoom={zoom}
                  reset={() => magnify(1)}
                  swap={swap}
                  back={destination(-1) !== index}
                  forward={destination(1) !== index}
                  move={(step) => navigate(destination(step))}
                  disabled={busy}
                  context={
                    p.onPhotoAction
                      ? (e, left) => context(e, left ? reference : index)
                      : undefined
                  }
                  choose={
                    ranked
                      ? undefined
                      : (left) =>
                          setSelected(
                            keepOne(
                              selected,
                              left ? fixed.id : item.id,
                              left ? item.id : fixed.id,
                            ),
                          )
                  }
                />
              ) : reviewing ? (
                <div
                  className={active ? "viewer picked" : "viewer"}
                  data-media={item.video ? "video" : "photo"}
                  onDoubleClick={open}
                  onContextMenu={(e) => context(e, index)}
                >
                  <div className="pan">
                    <div
                      style={{
                        width: zoom * 100 + "%",
                        height: zoom * 100 + "%",
                      }}
                    >
                      <Thumb src={picture} name={label} />
                    </div>
                  </div>
                  <button
                    title="瀏覽上一張照片"
                    className="prev"
                    disabled={index === 0 || busy}
                    aria-label="上一張"
                    onClick={() => navigate(destination(-1))}
                  >
                    <ChevronLeft size={24} />
                  </button>
                  <button
                    title="瀏覽下一張照片"
                    className="next"
                    disabled={index === items.length - 1 || busy}
                    aria-label="下一張"
                    onClick={() => navigate(destination(1))}
                  >
                    <ChevronRight size={24} />
                  </button>
                  <div className="viewerlabel">
                    <span>
                      {ranked
                        ? "#" + ordinal(index)
                        : index + 1 + " / " + items.length}
                    </span>
                    <b>{label}</b>
                    {!ranked && (
                      <button
                        title="切換目前照片的選取狀態（空白鍵）"
                        disabled={busy}
                        onClick={() => pick(index, true)}
                        className={active ? "mark" : ""}
                      >
                        {active ? (
                          <Check size={14} />
                        ) : (
                          <SquareDashed size={14} />
                        )}
                        {active ? "已選取" : "選取"}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  className="scroller"
                  ref={scroller}
                  key={page + ":" + mode + ":" + p.scope}
                >
                  {mode === "list" && (
                    <div className="listhead">
                      <span></span>
                      <span>檔名 / 標題</span>
                      <span>拍攝時間</span>
                      <span>{ranked ? "分數" : local ? "大小" : "星等"}</span>
                    </div>
                  )}
                  <div className={"grid " + mode} ref={grid}>
                    {visible.map((it, k) => {
                      const n = start + k,
                        checked = !ranked && selected.has(it.id),
                        name = it.title || "未命名",
                        src = p.image(it),
                        rating = options.stars[it.id] || 0;
                      return (
                        <article
                          key={it.id}
                          data-media={it.video ? "video" : "photo"}
                          className={
                            (checked ? "picked " : "") +
                            (n === index ? "focus" : "")
                          }
                          aria-label={name}
                          {...(p.batchStrip
                            ? controlClick((shift) => pick(n, true, shift))
                            : {})}
                          onClick={(e) => click(n, e)}
                          onDoubleClick={(e) => {
                            if (busy || e.shiftKey || e.ctrlKey || e.metaKey)
                              return;
                            if (it.video && p.openDetails) p.openDetails(it, n);
                            else change("view");
                          }}
                          onContextMenu={(e) => context(e, n)}
                        >
                          <button
                            title={
                              name +
                              (it.video
                                ? " · 雙擊在 Flickr 播放影片"
                                : " · 雙擊看單張，右鍵開啟操作選單")
                            }
                            className="photo"
                            aria-label={it.video ? "影片 · " + name : name}
                            aria-pressed={checked}
                            disabled={busy}
                            onFocus={() => {
                              if (
                                !busy &&
                                n !== index &&
                                document.activeElement?.matches(
                                  ":focus-visible",
                                )
                              )
                                navigate(n);
                            }}
                          >
                            {!local &&
                            mode === "grid" &&
                            src?.startsWith("https://") ? (
                              <NearViewport selector=".scroller">
                                <Thumb src={src} name={name} />
                              </NearViewport>
                            ) : (
                              <Thumb src={src} name={name} />
                            )}
                            {it.video && (
                              <span className="video-label">▶ 影片</span>
                            )}
                          </button>
                          {mode === "grid" && (
                            <span className="serial">
                              {String(ordinal(n)).padStart(2, "0")}
                            </span>
                          )}
                          {!ranked && (
                            <button
                              title={
                                checked
                                  ? "取消選取，保留原檔"
                                  : "將這個項目加入選取"
                              }
                              className="tick"
                              disabled={busy}
                              aria-label={
                                (checked ? "取消選取 " : "加入選取 ") + name
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                pick(n, true, e.shiftKey);
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              {checked && <Check size={12} strokeWidth={3} />}
                            </button>
                          )}
                          {p.batchStrip ? (
                            library.flags.has(it.id) && (
                              <span
                                className="review-flag marked"
                                role="img"
                                aria-label="待複核"
                              >
                                <Flag size={12} fill="currentColor" />
                              </span>
                            )
                          ) : (
                            <button
                              className={
                                "review-flag" +
                                (library.flags.has(it.id) ? " marked" : "")
                              }
                              title={
                                (library.flags.has(it.id)
                                  ? "取消待複核"
                                  : "標為待複核") + " (P)"
                              }
                              aria-label={
                                (library.flags.has(it.id)
                                  ? "取消待複核 "
                                  : "標為待複核 ") + name
                              }
                              aria-pressed={library.flags.has(it.id)}
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                flag(it.id);
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <Flag
                                size={12}
                                fill={
                                  library.flags.has(it.id)
                                    ? "currentColor"
                                    : "none"
                                }
                              />
                            </button>
                          )}
                          <div className="caption">
                            <b title={name}>
                              {ranked && mode === "list"
                                ? "#" + ordinal(n) + "　"
                                : ""}
                              {p.caption?.(n) || name}
                            </b>
                            {mode === "grid" &&
                              (ranked ? (
                                <span className="result">{p.rank?.(n)}</span>
                              ) : rating > 0 ? (
                                <span className="gold">
                                  {"★".repeat(rating)}
                                </span>
                              ) : null)}
                          </div>
                          {mode === "list" && (
                            <>
                              <span>
                                {it.date || "—"}
                                {it.fallback ? " *" : ""}
                              </span>
                              <span
                                className={
                                  ranked ? "result" : local ? "" : "gold"
                                }
                              >
                                {ranked
                                  ? p.rank?.(n)
                                  : local
                                    ? sizes(it.size)
                                    : "★".repeat(rating) || "—"}
                              </span>
                            </>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}
              {p.ready && (
                <div className="rack">
                  <Pages
                    page={page}
                    pageSize={pageSize}
                    count={items.length}
                    go={(v) => navigate((v - 1) * pageSize)}
                  />
                  <span className="counter">
                    {item
                      ? (index + 1).toLocaleString() +
                        " / " +
                        items.length.toLocaleString()
                      : ""}
                  </span>
                  <div className="grow" />
                  {reviewing ? (
                    <>
                      <Tool
                        label="縮小"
                        disabled={zoom <= 1}
                        click={() => magnify(zoom - 0.5)}
                      >
                        <ZoomOut size={15} />
                      </Tool>
                      <button
                        title="將預覽縮放重設為符合視窗"
                        className="plain"
                        onClick={() => magnify(1)}
                      >
                        {zoom === 1 ? "符合視窗" : zoom + "×"}
                      </button>
                      <Tool
                        label="放大縮圖"
                        disabled={zoom >= 4}
                        click={() => magnify(zoom + 0.5)}
                      >
                        <ZoomIn size={15} />
                      </Tool>
                    </>
                  ) : mode === "grid" ? (
                    <>
                      <LayoutGrid size={12} />
                      <input
                        aria-label="縮圖大小"
                        type="range"
                        value={width}
                        min={105}
                        max={310}
                        step={1}
                        onChange={(e) => resize(Number(e.target.value))}
                      />
                      <LayoutGrid size={17} />
                    </>
                  ) : null}
                  <Tool
                    label={trueWide ? "離開專注檢視 (F)" : "專注檢視 (F)"}
                    disabled={!item}
                    click={() => {
                      if (!reviewing) change("view");
                      expand(!trueWide);
                    }}
                  >
                    {trueWide ? <Minimize size={16} /> : <Expand size={16} />}
                  </Tool>
                </div>
              )}
              {!trueWide && p.actions}
            </main>
            {showRight && (
              <aside className="inspector">
                <details
                  open={previewOpen}
                  onToggle={(e) => setPreviewOpen(e.currentTarget.open)}
                  className="fold"
                >
                  <summary>相片預覽</summary>
                  {previewOpen && (
                    <div className="inside photo-preview">
                      {item ? (
                        <>
                          <button
                            className={
                              active ? "navigator picked" : "navigator"
                            }
                            data-media={item.video ? "video" : "photo"}
                            title={
                              item.video ? "在 Flickr 播放影片" : "切換單張檢視"
                            }
                            onClick={open}
                          >
                            <Thumb src={thumb} name={label} />
                            {item.video && (
                              <span className="video-label">
                                ▶ 在 Flickr 播放
                              </span>
                            )}
                          </button>
                          {local && thumb && <Histogram src={thumb} />}
                          <div className="filename" title={label}>
                            {label}
                          </div>
                          <dl>
                            {item.album && (local || !p.memberships) && (
                              <>
                                <dt>{local ? "資料夾" : "相簿歸屬"}</dt>
                                <dd>{item.album}</dd>
                              </>
                            )}
                            <dt>{item.fallback ? "修改時間" : "拍攝時間"}</dt>
                            <dd>{d || "—"}</dd>
                            {item.size != null && (
                              <>
                                <dt>檔案大小</dt>
                                <dd>{sizes(item.size)}</dd>
                              </>
                            )}
                            {item.uploaded && (
                              <>
                                <dt>上傳時間</dt>
                                <dd>{item.uploaded}</dd>
                              </>
                            )}
                            {!local && (
                              <>
                                <dt>Flickr ID</dt>
                                <dd>{item.id}</dd>
                              </>
                            )}
                          </dl>
                          {p.memberships?.(item)}
                          {!p.batchStrip && marks}
                          {p.details?.(item, index)}
                        </>
                      ) : (
                        <div className="vacant">
                          <Picture size={26} strokeWidth={1.35} />
                          <span>選取項目後預覽</span>
                        </div>
                      )}
                    </div>
                  )}
                </details>
                {p.right}
              </aside>
            )}
          </>
        )}
      </div>
      {!uploading &&
        film &&
        !trueWide &&
        (p.batchStrip?.(marks) ??
          (item && (
            <div className="filmrow">
              <button
                title="瀏覽上一張"
                className="filmarrow"
                disabled={busy || destination(-1) === index}
                aria-label="膠卷上一張"
                onClick={() => navigate(destination(-1))}
              >
                <ChevronLeft size={17} />
              </button>
              <div className="film" ref={strip}>
                {visible.map((it, k) => (
                  <button
                    title={it.title}
                    key={it.id}
                    data-media={it.video ? "video" : "photo"}
                    aria-label={"膠卷第 " + (start + k + 1) + " 張"}
                    className={
                      (comparing && start + k === reference
                        ? "reference "
                        : "") +
                      (start + k === index ? "focus " : "") +
                      (!ranked && selected.has(it.id) ? "picked" : "")
                    }
                    disabled={busy}
                    onClick={(e) => {
                      if (e.detail <= 1)
                        pick(
                          start + k,
                          e.ctrlKey || e.metaKey,
                          e.shiftKey,
                          reviewing,
                        );
                    }}
                    onDoubleClick={() => change("view")}
                    onContextMenu={(e) => context(e, start + k)}
                  >
                    <Thumb src={p.image(it)} name={it.title} />
                    <small>
                      {comparing && start + k === reference
                        ? "A · "
                        : comparing && start + k === index
                          ? "B · "
                          : ""}
                      {ordinal(start + k)}
                    </small>
                  </button>
                ))}
              </div>
              <button
                title="瀏覽下一張"
                className="filmarrow"
                disabled={busy || destination(1) === index}
                aria-label="膠卷下一張"
                onClick={() => navigate(destination(1))}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          )))}
      <footer>{p.footer}</footer>
      {menu && item && (
        <div
          className="scrim"
          onClick={() => pop(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            pop(null);
          }}
        >
          <div
            className="context"
            role="menu"
            style={{ left: menu.x, top: menu.y }}
            onClick={() => pop(null)}
          >
            <button
              title={
                item?.video
                  ? "在 Flickr 播放影片（Enter）"
                  : "切換單張及瀏覽畫面（Enter）"
              }
              onClick={open}
            >
              {item.video
                ? "在 Flickr 播放影片"
                : reviewing
                  ? "回到瀏覽"
                  : "單張檢視"}
              <kbd>Enter</kbd>
            </button>
            {items.length >= 2 && (
              <button title="切換左右雙張比較（C）" onClick={enterCompare}>
                {comparing ? "退出比較" : "雙張比較"}
                <kbd>C</kbd>
              </button>
            )}
            {!ranked && (
              <>
                <button
                  title="切換這張照片的選取狀態"
                  onClick={() => pick(index, true)}
                >
                  {active ? "取消這張" : "加入選取"}
                  <kbd>Space</kbd>
                </button>
                {!p.batchStrip && !only && (
                  <button
                    title="選取目前篩選結果，包括其他分頁"
                    onClick={chooseAll}
                  >
                    全選篩選結果<kbd>⌘ / Ctrl A</kbd>
                  </button>
                )}
                {!p.batchStrip && !only && (
                  <button title="交換篩選範圍內的勾選狀態" onClick={reverse}>
                    反向選取<kbd>⌘ / Ctrl I</kbd>
                  </button>
                )}
              </>
            )}
            {p.batchStrip ? (
              <button
                title="顯示膠片批次作業區，不變更選片"
                onClick={() => {
                  focusBatch.current = true;
                  expand(false);
                  reel(true);
                }}
              >
                前往作業區 · {selected.size} 筆
              </button>
            ) : (
              <button title="切換手動待複核旗標" onClick={() => flag(item.id)}>
                {flagTitle}
                <kbd>P</kbd>
              </button>
            )}
            {p.openDetails && !item.video && (
              <button
                title={
                  local ? "查看這張照片的評分細節" : "在瀏覽器查看這張照片"
                }
                onClick={() => p.openDetails?.(item, index)}
              >
                {local ? "評分明細" : "在 Flickr 開啟"}
              </button>
            )}
            {!p.batchStrip && <Rating value={ratingValue} change={rate} />}
          </div>
        </div>
      )}
      {help && !local && <HelpDialog close={() => tips(false)} />}
      {help && local && (
        <Modal title="瀏覽與選片" close={() => tips(false)}>
          <dl className="keylist">
            {[
              [
                "單擊 / 雙擊",
                p.batchStrip
                  ? "加入或移出膠片批次作業區 / 切換單張檢視"
                  : "單選 / 切換單張檢視",
              ],
              [
                local ? "⌘ 或 Ctrl 點擊" : "Control／Ctrl 或 ⌘ 點擊",
                "加入或取消個別照片",
              ],
              ["Shift 點擊", "從上次位置連續選取，可跨頁"],
              ["⌘ / Ctrl + A、I", "全選篩選結果、反向選取"],
              ...(local ? [["⌘ / Ctrl + S", "儲存此資料夾的挑片進度"]] : []),
              ["← ↑ ↓ →", "瀏覽相片，按住 Shift 可連選"],
              ["Home / End", "第一張 / 最後一張"],
              ["Page Up / Down", "前後翻頁"],
              ["空白鍵", "切換目前照片的選取狀態"],
              ["0 – 5", "清除或指定目前照片星等"],
              ["P", "標記或取消待複核，與勾選分開"],
              ["G / E / F", "縮圖 / 單張 / 專注檢視"],
              ["C / X", "進出雙張比較 / 交換 A 和 B"],
              ["＋ / －", "調整預覽縮放，放大後可同步拖曳雙圖"],
              ["Enter / Esc", "切換檢視 / 返回或清除選取"],
            ].map(([a, b]) => (
              <div key={a}>
                <dt>{a}</dt>
                <dd>{b}</dd>
              </div>
            ))}
          </dl>
          <p>
            {local
              ? "開啟「挑片進度」可在本機保留星等及評語。"
              : "星等只保留於本次瀏覽。"}
            手動星等不影響原檔、Flickr 或 AI
            評分。篩選及排序會重設選取。單張預覽使用縮圖。
          </p>
        </Modal>
      )}
    </div>
  );
}
