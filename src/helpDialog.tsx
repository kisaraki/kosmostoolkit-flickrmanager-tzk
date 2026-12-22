import { useState } from "react";
import readme from "../README.md?raw";
import { Modal } from "./shared";
import { parseHelp, searchHelp } from "./help";
import "./help.css";
const sections = parseHelp(readme);
export function HelpDialog({ close }: { close: () => void }) {
  const [query, setQuery] = useState("");
  const [category, choose] = useState("");
  const results = searchHelp(sections, query);
  const current = results.find((s) => s.title === category) ?? results[0];
  return (
    <Modal title="HELP 使用說明 · tzKflickrmanager" close={close}>
      <div className="helpGuide">
        <input
          autoFocus
          type="search"
          aria-label="搜尋使用說明"
          placeholder="搜尋功能或快捷鍵，例如「解除相簿」、「EXIF」、「F2」"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            choose("");
          }}
        />
        <nav aria-label="說明分類">
          {results.map((s) => (
            <button
              title={"閱讀「" + s.title + "」的操作方式與原理"}
              key={s.title}
              aria-current={s === current}
              onClick={() => choose(s.title)}
            >
              {s.title}
              <span>{s.rows.length}</span>
            </button>
          ))}
        </nav>
        {current ? (
          <article
            key={current.title + query}
            tabIndex={0}
            aria-label={current.title}
          >
            <h3>{current.title}</h3>
            <p>{current.principle}</p>
            <dl>
              {current.rows.map(([name, how, why]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{how}</dd>
                  <dd>{why}</dd>
                </div>
              ))}
            </dl>
          </article>
        ) : (
          <p role="status">找不到符合的操作。請縮短關鍵字或清除搜尋。</p>
        )}
        <footer>
          <span role="status">
            {results.length} 類 ·{" "}
            {results.reduce((n, s) => n + s.rows.length, 0)} 項
          </span>
          <button
            title="清除搜尋並回到第一類"
            onClick={() => {
              setQuery("");
              choose("");
            }}
          >
            顯示全部
          </button>
          <button title="關閉說明，返回原本畫面" onClick={close}>
            關閉說明
          </button>
        </footer>
      </div>
    </Modal>
  );
}
