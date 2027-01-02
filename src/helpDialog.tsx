import { ui } from "./i18n";
import { useState } from "react";
import { guide as sections } from "./i18n";
import { Modal } from "./shared";
import { searchHelp } from "./help";
import "./help.css";

export function HelpDialog({ close }: { close: () => void }) {
  const [query, setQuery] = useState("");
  const [category, choose] = useState("");
  const results = searchHelp(sections, query);
  const current = results.find((s) => s.title === category) ?? results[0];
  return (
    <Modal title={ui.helpTzKflickrmanager} close={close}>
      <div className="helpGuide">
        <input
          autoFocus
          type="search"
          aria-label={ui.searchHelp}
          placeholder={ui.searchActionsOrShortcutsEG}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            choose("");
          }}
        />
        <nav aria-label={ui.helpTopics}>
          {results.map((s) => (
            <button
              title={ui.read + s.title + ui.operationAndPrinciple}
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
          <p role="status">{ui.noMatchingOperationFoundPleaseShorten}</p>
        )}
        <footer>
          <span role="status">
            {results.length} {ui.topics}{" "}
            {results.reduce((n, s) => n + s.rows.length, 0)} {ui.entries}
          </span>
          <button
            title={ui.clearSearchAndReturnToFirst}
            onClick={() => {
              setQuery("");
              choose("");
            }}
          >
            {ui.showAll}
          </button>
          <button title={ui.closeHelpReturnToOriginalScreen} onClick={close}>
            {ui.closeHelp}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
