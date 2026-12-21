import { Flag, Search, RotateCcw } from "lucide-react";
import { allResults, type ResultQuery } from "../../src/filters";
export function ResultControls({
  query,
  update,
  counts,
  busy,
}: {
  query: ResultQuery;
  update: (next: ResultQuery) => void;
  counts: Record<ResultQuery["category"], number>;
  busy: boolean;
}) {
  const change = (next: Partial<ResultQuery>) => update({ ...query, ...next });
  return (
    <div className="result-filters">
      <select
        aria-label="入選類別"
        value={query.category}
        disabled={busy}
        onChange={(e) =>
          change({ category: e.target.value as ResultQuery["category"] })
        }
      >
        {(["全部", "精選", "潛力", "未入選"] as const).map((k) => (
          <option key={k} value={k}>
            {k} · {counts[k]}
          </option>
        ))}
      </select>
      <label className="find">
        <Search size={14} />
        <input
          type="search"
          aria-label="搜尋檔名、暫題、評語或建議"
          placeholder="檔名、暫題、評語或建議"
          disabled={busy}
          value={query.text}
          onChange={(e) => change({ text: e.target.value })}
        />
      </label>
      <label className="minimum-score">
        <input
          aria-label="最低分數"
          type="number"
          min="0"
          max="100"
          placeholder="0"
          value={query.threshold}
          disabled={busy}
          onChange={(e) => {
            const n = e.target.value;
            change({
              threshold:
                n === ""
                  ? ""
                  : String(Math.min(100, Math.max(0, Math.round(Number(n))))),
            });
          }}
        />
        分以上
      </label>
      <button
        title="只看待複核的評審結果"
        aria-label="只看待複核的評審結果"
        aria-pressed={query.flagged}
        disabled={busy}
        onClick={() => change({ flagged: !query.flagged })}
      >
        <Flag size={13} fill={query.flagged ? "currentColor" : "none"} />
        <span>待複核</span>
      </button>
      <button
        className="tool"
        title="重設結果篩選"
        aria-label="重設結果篩選"
        disabled={busy || query === allResults}
        onClick={() => update(allResults)}
      >
        <RotateCcw size={14} />
      </button>
    </div>
  );
}
