import { ui } from "./i18n";
import { pageCount } from "./common";
import { useEffect, useRef, type ReactNode } from "react";
import {
  Search,
  ChevronRight,
  ChevronLeft,
  CalendarDays,
  X,
} from "lucide-react";
import "./style.css";
export function Find({
  value,
  change,
  hint,
}: {
  value: string;
  change: (s: string) => void;
  hint: string;
}) {
  return (
    <label className="find">
      <Search size={15} />
      <input
        placeholder={hint}
        aria-label={hint}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
export function Dates({
  range,
  onChange,
  children,
}: {
  range: string[];
  onChange: (a: string[]) => void;
  children?: ReactNode;
}) {
  return (
    <div className="tools">
      <CalendarDays size={17} />
      {children}
      <input
        aria-label={ui.startTime}
        type="datetime-local"
        value={range[0]}
        onChange={(e) => onChange([e.target.value, range[1]])}
      />
      {ui.to}
      <input
        aria-label={ui.endTime}
        type="datetime-local"
        value={range[1]}
        onChange={(e) => onChange([range[0], e.target.value])}
      />
      <button
        title={ui.cancelTimeRangeRestriction}
        className="plain"
        onClick={() => onChange(["", ""])}
      >
        {ui.clearDate}
      </button>
      {range[0] && range[1] && range[0] > range[1] && (
        <b className="bad">{ui.incorrectOrderOfStartAndEnd}</b>
      )}
    </div>
  );
}
export function Pages({
  page,
  pageSize,
  count,
  go,
}: {
  page: number;
  pageSize: number;
  count: number;
  go: (v: number) => void;
}) {
  const n = pageCount(count, pageSize);
  return (
    <div className="pager">
      <button
        title={ui.showPreviousPage}
        aria-label={ui.previous}
        disabled={page <= 1}
        onClick={() => go(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      {page} / {n}
      <button
        title={ui.showNextPage}
        aria-label={ui.next}
        disabled={page >= n}
        onClick={() => go(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  );
}
export function Modal({
  title,
  close,
  locked = false,
  children,
}: {
  title: string;
  close: () => void;
  locked?: boolean;
  children: ReactNode;
}) {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    d.current?.showModal();
  }, []);
  return (
    <dialog
      ref={d}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
    >
      <div className="row">
        <h2>{title}</h2>
        <button
          title={ui.closeDialogBoxEsc}
          aria-label={ui.close}
          disabled={locked}
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Cover({ jury = false }: { jury?: boolean }) {
  const ridges = [
    [
      "#8c7976",
      "M0 163 53 135 81 142 134 116 157 119 184 109 209 119 260 92 275 98 330 119 378 113 410 101 434 106 472 91 494 93 525 76 596 96 670 130 720 120",
    ],
    [
      "#655d62",
      "M0 129 48 104 88 113 124 91 213 135 256 127 312 141 364 117 391 129 431 125 479 145 562 109 575 111 634 85 664 88 720 73",
    ],
    [
      "#414956",
      "M0 96 50 104 120 137 172 126 218 137 272 154 336 159 418 138 461 149 491 133 555 155 600 123 658 116 720 98",
    ],
    [
      "#22343e",
      "M0 132 90 139 151 164 178 155 282 176 344 181 413 168 488 173 529 163 611 146 663 155 720 127",
    ],
  ];
  return (
    <svg className="illustration" aria-hidden="true" viewBox="0 0 720 304">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0.05" y2="1">
          <stop stopColor="#334354" />
          <stop offset=".24" stopColor="#8d8183" />
          <stop offset=".53" stopColor="#e8b080" />
          <stop offset="1" stopColor="#394451" />
        </linearGradient>
        <radialGradient id="sun">
          <stop stopColor="#ffdf9d" />
          <stop offset="1" stopColor="#f8974a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="lake" x2="0" y2="1">
          <stop stopColor="#af8b70" />
          <stop offset="1" stopColor="#273943" />
        </linearGradient>
        <filter id="grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".8"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
      </defs>
      <g transform={jury ? "translate(720 0) scale(-1 1)" : ""}>
        <rect width="720" height="304" fill="url(#sky)" />
        <ellipse cx="436" cy="93" rx="240" ry="150" fill="url(#sun)" />
        <circle cx="436" cy="95" r="24" fill="#fff0c4" />
        {ridges.map(([fill, d]) => (
          <path key={fill} d={d + " V211 H0Z"} fill={fill} />
        ))}
        <path fill="url(#lake)" d="M0 191Q360 188 720 191V304H0Z" />
        {Array.from({ length: 46 }, (_, i) => (
          <path
            key={i}
            d={
              "M" +
              (406 + Math.sin(i * 53) * 22) +
              " " +
              (192 + i * 1.95) +
              " h" +
              (42 + Math.cos(i * 19) * 32)
            }
            stroke="#f6bc87"
            strokeWidth={0.4 + (i % 4) * 0.35}
            opacity={0.23 + Math.cos(i) * 0.2}
          />
        ))}
        <path
          d="M0 128L207 197 342 215 91 220 0 243Z M720 112L670 151 598 176 496 196 720 207Z"
          fill="#182831"
        />
        {Array.from({ length: 125 }, (_, i) => {
          const x = i * 1.62,
            h = 10 + Math.sin(i * 98) * 12 + (206 - x) * 0.14;
          return (
            <path
              key={i}
              fill="#182831"
              d={
                "M" +
                x +
                " " +
                (142 + x * 0.293) +
                " l7 -" +
                h +
                " 5 " +
                h +
                "Z"
              }
            />
          );
        })}
        <path
          d="M0 212L98 231 214 261 330 270 397 291 509 286 720 237V304H0Z"
          fill="#101b22"
        />
        <path
          fill="none"
          stroke="#222a36"
          strokeWidth="2.2"
          d="M277 57q8 -3 13 3 5 -7 13 -7M239 78q6 -3 12 2 4 -5 10 -6M313 81q5 -2 9 2 2 -4 8 -5"
        />
        <rect width="720" height="304" opacity=".1" filter="url(#grain)" />
      </g>
      <path
        fill="none"
        stroke="#fff"
        strokeWidth="2.5"
        opacity=".75"
        d="M20 52V20H52M668 20H700V52M20 252V284H52M668 284H700V252"
      />
    </svg>
  );
}
export function Message({ text, clear }: { text: string; clear: () => void }) {
  return text ? (
    <div className="note" role="status">
      <span>{text}</span>
      <button
        title={ui.hideThisMessage}
        className="plain"
        aria-label={ui.closePrompt}
        onClick={clear}
      >
        <X size={14} />
      </button>
    </div>
  ) : null;
}
