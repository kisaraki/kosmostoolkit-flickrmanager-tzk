import { useState, useEffect, useMemo, useRef } from "react";
import { Studio, FolderTree } from "../../src/studio";
import { arrange, initialOptions } from "../../src/browser";
import { useLibrary, useVisiblePage } from "../../src/useLibrary";
import { allResults, resultView, type ResultQuery } from "../../src/filters";
import { ResultControls } from "./result-controls";
import {
  ModelPicker,
  blankChoice,
  type Choice,
  type Profile,
} from "./model-picker";
import { useCheckpoint } from "./checkpoint";
import { restore, outstanding, type Saved, type Pick } from "./progress";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import {
  FolderOpen,
  Images,
  ShieldCheck,
  Star,
  Sparkles,
  Save,
  LoaderCircle,
  StopCircle,
} from "lucide-react";
import { Find, Dates, Modal, Cover, Message } from "../../src/shared";
import { within, take, score, compare, type Review } from "../../src/common";
type Item = {
  id: number;
  title: string;
  album: string;
  date: string;
  fallback: boolean;
  size: number;
};
type Quote = {
  model: Profile;
  bytes: number;
  payload: number;
  input: number;
  estimate: number;
  reserve: number;
  scaled: number;
};
type Offer = { batch: Item[]; shortlist: boolean; scope: string };
function volume(n: number) {
  return n >= 1e9
    ? (n / 1e9).toFixed(2) + " GB"
    : n >= 1e6
      ? (n / 1e6).toFixed(2) + " MB"
      : Math.ceil(n / 1000) + " KB";
}
type Collection = {
  items: Item[];
  skipped: number;
  label: string;
  generation: number;
  restored: Saved | null;
  warning: string | null;
};
const labels = ["原創", "構圖", "光影", "技術", "主題", "敘事", "衝擊", "情感"],
  caps = [20, 15, 10, 10, 15, 10, 10, 10];
function Jury() {
  const [items, list] = useState<Item[]>([]),
    [collection, setCollection] = useState(0),
    [root, folder] = useState(""),
    [group, setGroup] = useState(""),
    [filter, search] = useState("");
  const [busy, status] = useState(""),
    [note, message] = useState(""),
    [range, dates] = useState(["", ""]),
    [page, go] = useState(1);
  const [selected, select] = useState<Set<number>>(new Set()),
    [thumbs, cache] = useState<Record<number, string>>({});
  const [reviews, update] = useState<Pick[]>([]),
    [top, setTop] = useState(20),
    [extra, setExtra] = useState(10),
    [detail, open] = useState<Pick | null>(null);
  const [results, show] = useState(false),
    [saving, dialog] = useState(false),
    [album, name] = useState("我的選輯"),
    [moving, move] = useState(false),
    [allowed, allow] = useState(false);
  const cancel = useRef(false),
    thumbCache = useRef(new Map<number, string>());
  const [paid, setPaid] = useState(false),
    [transmitting, sending] = useState(false),
    [offer, ask] = useState<Offer | null>(null),
    [reviewCloud, setReviewCloud] = useState(false),
    [initial, setInitial] = useState<Pick[]>([]),
    [limit, setLimit] = useState(1),
    [fee, setFee] = useState("");
  const [apiKey, setKey] = useState(""),
    [consent, accept] = useState(false);
  const [catalog, setCatalog] = useState<Choice[]>([]);
  const [choice, setChoice] = useState<Choice>(blankChoice);
  const [priced, setPriced] = useState<{
    offer: Offer;
    choice: Choice;
    info: Quote;
  } | null>(null);
  const [pricingNote, priceMessage] = useState("");
  const quote =
    priced?.choice === choice && priced.offer === offer ? priced.info : null;
  useEffect(() => {
    void invoke<Choice[]>("model_catalog")
      .then((data) => {
        setCatalog(data);
        setChoice(data[0] ?? blankChoice);
      })
      .catch(() => message("內建模型未載入，仍可自行指定模型及費率。"));
  }, []);
  function pickModel(model: Choice) {
    accept(false);
    setPriced(null);
    priceMessage("");
    setChoice(model);
  }
  useEffect(() => {
    if (!offer) return;
    if (!choice.id || choice.input <= 0 || choice.output <= 0) {
      priceMessage("請先選取模型並補齊費率。");
      return;
    }
    let current = true;
    priceMessage("正在本機檢查原檔與估算本批費用…");
    const timer = window.setTimeout(() => {
      void invoke<Quote>("quote_paid", {
        ids: offer.batch.map((x) => x.id),
        choice,
      })
        .then((info) => {
          if (current) {
            setPriced({ offer, choice, info });
            priceMessage("");
          }
        })
        .catch((e) => {
          if (current) priceMessage("尚未送出照片。" + String(e));
        });
    }, 170);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [offer, choice]);
  function dismiss() {
    ask(null);
    setPriced(null);
    priceMessage("");
    accept(false);
    setKey("");
  }

  const groups = useMemo(
    () => [...new Set(items.map((i) => i.album))],
    [items],
  );
  const [options, setOptions] = useState(initialOptions);
  const [pending, setPending] = useState<number[]>([]);
  const [confirmRun, setConfirmRun] = useState<"resume" | "replace" | null>(
    null,
  );
  const matches = useMemo(
    () =>
      arrange(
        items.filter(
          (i) =>
            (!group || i.album === group) &&
            within(i.date, ...(range as [string, string])),
        ),
        options,
      ),
    [items, group, range, options],
  );
  const reviewed = useMemo(
    () => new Set([...reviews, ...initial].map((p) => p.id)),
    [reviews, initial],
  );
  const library = useLibrary(matches, selected, select, go, reviewed);
  const { subset, flags } = library;
  const [query, setQuery] = useState<ResultQuery>(allResults);
  function resultFilter(next: ResultQuery = allResults) {
    setQuery(next);
    go(1);
  }
  const session = useMemo(
    () => ({
      group,
      range,
      options,
      selected,
      flags,
      subset,
      top,
      extra,
      reviews,
      reviewCloud,
      initial,
      pending,
    }),
    [
      group,
      range,
      options,
      selected,
      flags,
      subset,
      top,
      extra,
      reviews,
      reviewCloud,
      initial,
      pending,
    ],
  );
  const checkpoint = useCheckpoint(collection, session, !!busy);
  const sorted = useMemo(
    () =>
      reviews
        .slice()
        .sort((a, b) => compare(a.review, b.review) || a.id - b.id),
    [reviews],
  );
  const ranking = useMemo(
    () => resultView(sorted, items, top, extra, flags, query),
    [sorted, items, top, extra, flags, query],
  );
  const current = results
    ? ranking.rows.map((r) => items[r.pick.id])
    : library.items;
  const shownPage = useVisiblePage(page, current.length, go);
  const visible = take(current, shownPage);
  const ids = visible.map((p) => p.id).join(",");
  useEffect(() => {
    let stopped = false;
    let index = 0;
    async function run() {
      while (!stopped && index < visible.length) {
        const it = visible[index++];
        const id = it.id;
        const image =
          thumbCache.current.get(id) ??
          (await invoke<string>("thumbnail", { id }).catch(() => ""));
        if (image && !stopped) {
          thumbCache.current.set(id, image);
          if (thumbCache.current.size > 160)
            thumbCache.current.delete(thumbCache.current.keys().next().value!);
        }
        if (!stopped)
          cache((v) => ({
            ...v,
            [id]: image ? "data:image/jpeg;base64," + image : "",
          }));
      }
    }
    cache({});
    void run();
    void run();
    return () => {
      stopped = true;
    };
  }, [ids, items]);
  function reset() {
    library.clear();
    go(1);
    select(new Set());
    show(false);
  }
  async function choose() {
    if (checkpoint.saving || busy) return;
    status("讀取目錄及拍攝時間…");
    try {
      const {
        items: data,
        skipped,
        label,
        generation,
        restored,
        warning,
      } = await invoke<Collection>("choose");
      const prior = restore(restored?.data);
      thumbCache.current.clear();
      allow(false);
      setPaid(false);
      setLimit(1);
      dismiss();
      setInitial(prior.initial);
      setReviewCloud(prior.reviewCloud);
      setFee("");
      setOptions(prior.options);
      library.load(prior.flags, prior.subset);
      setQuery(allResults);
      setCollection(generation);
      checkpoint.load(!!restored, warning);
      cache({});
      folder(label);
      list(data);
      const notes: string[] = [];
      if (restored) notes.push("已復原挑片進度，請重新確認送評範圍及來源。");
      if (restored?.skipped)
        notes.push(restored.skipped + " 張照片已變更或找不到，未套用舊進度。");
      if (skipped) notes.push(skipped + " 個檔案或子目錄無法讀取。");
      if (!data.length) notes.push("這個資料夾沒有支援的相片。");
      if (prior.group && !data.some((it) => it.album === prior.group))
        notes.push("找不到上次的子資料夾，可點「所有照片」重選。");
      message(notes.join(" "));
      go(1);
      show(false);
      search("");
      setGroup(prior.group);
      dates(prior.range);
      update(prior.reviews);
      select(prior.selected);
      setPending(prior.pending);
      setTop(prior.top);
      setExtra(prior.extra);
    } catch (e) {
      message(String(e));
    } finally {
      status("");
    }
  }
  const chosen = useMemo(
    () =>
      selected.size
        ? library.items.filter((p) => selected.has(p.id))
        : library.items,
    [library.items, selected],
  );
  const additional = useMemo(
    () => chosen.filter((p) => !reviewed.has(p.id)),
    [chosen, reviewed],
  );
  const canAppend = !reviewCloud && !initial.length && additional.length > 0;
  const valid =
    Number.isInteger(top) &&
    Number.isInteger(extra) &&
    top <= 4294967295 &&
    extra <= 4294967295 &&
    top >= 0 &&
    extra >= 0 &&
    top + extra > 0;
  const approved =
    !!offer &&
    !!quote &&
    consent &&
    apiKey.trim().length >= 16 &&
    limit + 1e-9 >= quote.reserve &&
    Number.isFinite(limit) &&
    allowed;
  function prepare(batch: Item[], shortlist = false) {
    if (!batch.length || !!busy || !allowed || !valid) return;
    accept(false);
    ask({
      batch,
      shortlist,
      scope: shortlist ? "本機入選作品" : group || root,
    });
  }
  function begin() {
    if (paid) void prepare(chosen);
    else if (reviews.length || pending.length) setConfirmRun("replace");
    else void start();
  }
  async function start(resume = false, append = false) {
    const cloud = !!offer;
    if (
      busy ||
      ((resume || append) && (cloud || reviewCloud || initial.length))
    )
      return;
    setConfirmRun(null);
    if (resume || append) setPaid(false);
    const batch = resume
      ? pending.map((id) => items[id])
      : append
        ? additional
        : (offer?.batch ?? chosen);
    if (!valid || !batch.length || !allowed || (cloud && !approved)) return;
    if (cloud) {
      const key = apiKey.trim();
      dismiss();
      status("檢查本批授權及預算…");
      try {
        await invoke("start_paid", {
          choice,
          ids: batch.map((x) => x.id),
          key,
          budget: limit,
          originalsConfirmed: consent,
        });
      } catch (e) {
        status("");
        message(String(e));
        return;
      }
    }
    sending(cloud);
    cancel.current = false;
    message("");
    // An empty library of reviews can safely record the first batch before inference.
    // A replacement batch only displaces previous work after the first valid score.
    const queued = append
      ? [...new Set([...pending, ...batch.map((it) => it.id)])].map(
          (id) => items[id],
        )
      : batch;
    if (append || (!cloud && !reviews.length && !pending.length))
      setPending(queued.map((item) => item.id));
    const completed: Pick[] = resume || append ? reviews.slice() : [];
    let ok = 0;
    let errors: string[] = [];
    let spent = 0,
      inputs = 0,
      outputs = 0;
    for (let n = 0; n < batch.length && !cancel.current; n++) {
      const p = batch[n];
      status("評審中　" + (n + 1) + " / " + batch.length + "　" + p.title);
      try {
        let review: Review;
        if (cloud) {
          const report = await invoke<{
            input: number;
            output: number;
            usd: number;
            review: Review;
          }>("paid_judge", { id: p.id });
          spent += report.usd;
          inputs += report.input;
          outputs += report.output;
          review = report.review;
          setFee(
            choice.id +
              " · 本批已回報 " +
              inputs +
              " 輸入、" +
              outputs +
              " 輸出 tokens · 估算 US$" +
              spent.toFixed(5),
          );
        } else review = await invoke<Review>("judge", { id: p.id });
        completed.push({ id: p.id, review });
        ok++;
        // Every successful photo is a checkpoint, even before the batch finishes.
        if (ok === 1) {
          if (!cloud) setFee("");
          setInitial(offer?.shortlist ? reviews : []);
          setReviewCloud(cloud);
          setQuery(allResults);
        }
        if (subset === "unscored")
          select((previous) => {
            if (!previous.has(p.id)) return previous;
            const next = new Set(previous);
            next.delete(p.id);
            return next;
          });
        update(completed.slice());
        setPending(cloud ? [] : outstanding(queued, completed));
      } catch (e) {
        errors.push(p.title + "　" + String(e));
        if (
          cloud ||
          String(e).includes("Ollama") ||
          (errors.length === 3 && ok === 0)
        )
          break;
      }
    }
    if (cloud)
      await invoke("end_paid").catch(() => message("請關閉程式以清除憑證"));
    sending(false);
    status("");
    if (ok) {
      show(true);
      go(1);
    }
    message(
      (cancel.current ? "已停止。" : "") +
        "完成 " +
        ok +
        " / " +
        batch.length +
        " 張。" +
        (errors.length
          ? "失敗 " + errors.length + " 張。" + errors.slice(0, 3).join("　")
          : ""),
    );
  }
  async function save() {
    dialog(false);
    status("核對副本並建立評審冊…");
    try {
      const msg = await invoke<string>("export_album", {
        album,
        picks: sorted.slice(0, top + extra),
        top,
        moving,
      });
      message(msg);
      if (moving) {
        thumbCache.current.clear();
        library.load();
        setQuery(allResults);
        checkpoint.load(false, null);
        setCollection(0);
        setInitial([]);
        setPending([]);
        setReviewCloud(false);
        setOptions(initialOptions);
        allow(false);
        setFee("");
        list([]);
        folder("");
        update([]);
        reset();
        setGroup("");
      }
    } catch (e) {
      message(String(e));
    } finally {
      status("");
    }
  }
  const count = Math.min(sorted.length, top + extra);
  const showCloud = transmitting || !!offer || (results ? reviewCloud : paid);
  const detailPos = detail ? sorted.indexOf(detail) : -1;
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) m.set(it.album, (m.get(it.album) || 0) + 1);
    return m;
  }, [items]);
  const folderList = groups.filter((g) =>
    g.toLowerCase().includes(filter.toLowerCase()),
  );
  function folderChange(path: string) {
    setGroup(path);
    setOptions((o) => ({ ...o, text: "", min: 0 }));
    reset();
  }
  const openResults = () => {
    show(true);
    resultFilter();
  };
  return (
    <>
      <Studio<Item>
        local
        ready={!!items.length}
        title={results ? "評審結果" : group || root || "所有照片"}
        scope={JSON.stringify([
          collection,
          root,
          group,
          results,
          reviewCloud,
          range,
          results ? query : subset,
          results && query.category !== "全部" ? [top, extra] : null,
        ])}
        items={current}
        library={library}
        selected={selected}
        setSelected={select}
        options={options}
        setOptions={setOptions}
        page={shownPage}
        go={go}
        busy={!!busy}
        image={(it) => thumbs[it.id]}
        ranked={results}
        info={reviewCloud ? "原檔複評" : "本機初選"}
        resultControls={
          results && (
            <ResultControls
              query={query}
              update={resultFilter}
              counts={ranking.counts}
              busy={!!busy}
            />
          )
        }
        clearResults={() => resultFilter()}
        ordinal={results ? (i) => ranking.rows[i].index + 1 : undefined}
        caption={results ? (i) => ranking.rows[i].pick.review.name : undefined}
        rank={
          results
            ? (i) => ranking.rows[i].total + " 分 · " + ranking.rows[i].category
            : undefined
        }
        top={
          <>
            {results && (
              <button
                disabled={!!busy}
                onClick={() => {
                  show(false);
                  go(1);
                }}
              >
                返回選片
              </button>
            )}
            <button disabled={!!busy || checkpoint.saving} onClick={choose}>
              <FolderOpen size={15} />
              {items.length ? "更換資料夾" : "開啟資料夾"}
            </button>
          </>
        }
        left={
          <>
            <div className="sectiontitle">圖庫</div>
            <button
              className={"nav " + (!group && !results ? "current" : "")}
              disabled={!items.length || !!busy}
              onClick={() => folderChange("")}
            >
              <Images size={16} />
              所有照片<small>{items.length || ""}</small>
            </button>
            <button
              className={"nav " + (results ? "current" : "")}
              disabled={!reviews.length || !!busy}
              onClick={openResults}
            >
              <Star size={16} />
              評審結果<small>{reviews.length || ""}</small>
            </button>
            {checkpoint.button}
            <div className="sidehead">
              資料夾<small>{groups.length}</small>
            </div>
            <Find value={filter} change={search} hint="尋找本機相簿" />
            <nav>
              {root && (
                <button
                  title={root}
                  className="folderroot"
                  disabled={!!busy}
                  onClick={() => folderChange("")}
                >
                  <FolderOpen size={15} />
                  <span>{root}</span>
                </button>
              )}
              <FolderTree
                groups={folderList}
                counts={counts}
                disabled={!!busy}
                change={folderChange}
                selected={results ? "" : group}
              />
              {!root ? (
                <p>開啟資料夾後，子資料夾會在這裡依層級顯示。</p>
              ) : (
                !folderList.length && <p>找不到相符的資料夾</p>
              )}
            </nav>
            <details className="fold" open={!!items.length && !results}>
              <summary>日期與時間</summary>
              <fieldset disabled={!!busy || !items.length || results}>
                <Dates
                  range={range}
                  onChange={(v) => {
                    dates(v);
                    reset();
                  }}
                >
                  <span>拍攝時間</span>
                </Dates>
              </fieldset>
            </details>
            <div className="bottom">
              <ShieldCheck size={14} />
              {showCloud ? "原檔送評須逐批同意" : "本機初選 · 無雲端費用"}
            </div>
          </>
        }
        notice={
          <>
            <Message text={note} clear={() => message("")} />
            {checkpoint.notice}
            {!busy && pending.length > 0 && (
              <div className="strip">
                <span>
                  本機初選已完成 {reviews.length} 張，尚有 {pending.length}{" "}
                  張待評。
                </span>
                <button onClick={() => setConfirmRun("resume")}>
                  繼續本機評審…
                </button>
              </div>
            )}
            {busy && (
              <div className="strip">
                <LoaderCircle className="spin" size={15} />
                <span>{busy}</span>
                {busy.startsWith("評審中") && (
                  <button
                    onClick={() => {
                      cancel.current = true;
                      status("已要求停止，正在完成目前這張照片…");
                    }}
                  >
                    <StopCircle size={14} />
                    本張完成後停止
                  </button>
                )}
              </div>
            )}
          </>
        }
        empty={
          <div className="intro">
            <Cover jury />
            <h2>開啟本機圖庫</h2>
            <p>瀏覽資料夾、標記星等，為作品進行攝影初選。</p>
            <button
              disabled={!!busy || checkpoint.saving}
              className="cta"
              onClick={choose}
            >
              <FolderOpen size={16} />
              選取照片資料夾
            </button>
            <small>JPEG　·　PNG　·　WebP　／　含子資料夾</small>
          </div>
        }
        right={
          <>
            <details open className="fold">
              <summary>評審設定</summary>
              <div className="inside">
                <div className="limits">
                  <label>
                    精選
                    <input
                      disabled={!!busy}
                      type="number"
                      min={0}
                      value={top}
                      onChange={(e) => setTop(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    潛力
                    <input
                      disabled={!!busy}
                      type="number"
                      min={0}
                      value={extra}
                      onChange={(e) => setExtra(Number(e.target.value))}
                    />
                  </label>
                </div>
                {!results && (
                  <select
                    className="engine"
                    aria-label="評審模型"
                    value={paid ? "cloud" : "local"}
                    disabled={!!busy}
                    onChange={(e) => setPaid(e.target.value === "cloud")}
                  >
                    <option value="local">本機 · Qwen3 VL</option>
                    <option value="cloud">付費原檔 · OpenAI</option>
                  </select>
                )}
                {((!results && paid) ||
                  (results && !reviewCloud && !initial.length)) && (
                  <label className="paid-preset">
                    {results ? "原檔複評模型" : "原檔評審模型"}
                    <select
                      className="engine"
                      aria-label="原檔評審模型"
                      disabled={!!busy}
                      value={
                        catalog.some((c) => c.id === choice.id) ? choice.id : ""
                      }
                      onChange={(e) =>
                        pickModel(
                          catalog.find((c) => c.id === e.target.value) ??
                            blankChoice,
                        )
                      }
                    >
                      {catalog.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.id}
                        </option>
                      ))}
                      <option value="">帳號全部模型／自訂…</option>
                    </select>
                  </label>
                )}
                <p>
                  {showCloud
                    ? "在費用視窗可載入帳號全部模型。送評會傳送完整原檔，可能包含 GPS。"
                    : results
                      ? "依八項評分加權排序，點選照片可查看評語。"
                      : "透過 Ollama 在本機分析縮圖。請使用獨立保存的原始檔案。"}
                </p>
                {items.length > 0 && (
                  <label className="consent">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={allowed}
                      onChange={(e) => allow(e.target.checked)}
                    />
                    我確認這些是可供評審的本機原始檔，未透過 Flickr 服務取得。
                  </label>
                )}
                {fee && <p className="bill">{fee}</p>}
              </div>
            </details>
          </>
        }
        openDetails={results ? (_, i) => open(ranking.rows[i].pick) : undefined}
        details={
          results
            ? (_, i) => (
                <div className="crit">
                  <strong>
                    #{ranking.rows[i].index + 1}　{ranking.rows[i].total} 分　
                    {ranking.rows[i].category}
                  </strong>
                  <p>{ranking.rows[i].pick.review.reason}</p>
                  <button
                    disabled={!!busy}
                    onClick={() => open(ranking.rows[i].pick)}
                  >
                    分項評分與建議
                  </button>
                </div>
              )
            : undefined
        }
        footer={
          <>
            <span>
              {showCloud ? "付費原檔 · 逐批確認" : "Qwen3 VL · 本機縮圖"}
            </span>
            <small>
              ＊缺少拍攝時間時採檔案修改時間　·　請勿使用透過 Flickr 取得的內容
            </small>
          </>
        }
        actions={
          results && ranking.filtered ? (
            <div className="bar">
              <b>
                顯示 {ranking.rows.length} / {sorted.length} 張　·　保留原排名
              </b>
              <button disabled={!!busy} onClick={() => resultFilter()}>
                回完整排名以匯出或複評
              </button>
            </div>
          ) : results ? (
            <div className="bar">
              <b>
                精選 {Math.min(sorted.length, top)} 張　·　潛力{" "}
                {Math.max(0, count - top)} 張
              </b>
              {!reviewCloud && !initial.length && (
                <button
                  disabled={!!busy || !allowed || !valid || !count}
                  onClick={() =>
                    void prepare(
                      sorted.slice(0, count).map((p) => items[p.id]),
                      true,
                    )
                  }
                >
                  原檔付費複評 {count} 張
                </button>
              )}
              {initial.length > 0 && (
                <button
                  disabled={!!busy}
                  onClick={() => {
                    update(initial);
                    setInitial(reviews);
                    setReviewCloud(!reviewCloud);
                    go(1);
                    message("");
                  }}
                >
                  {reviewCloud ? "回到本機初選" : "查看原檔複評"}
                </button>
              )}
              <button
                className="cta"
                disabled={!!busy || checkpoint.saving || !valid || !count}
                onClick={() => {
                  move(false);
                  dialog(true);
                }}
              >
                <Save size={16} />
                匯出入選作品
              </button>
            </div>
          ) : (
            <div className="bar">
              <b>
                {selected.size ? "手動選取" : "篩選範圍"}　{chosen.length} 張
              </b>
              <button
                disabled={!allowed || !!busy || !valid || !chosen.length}
                className="cta"
                onClick={begin}
              >
                <Sparkles size={16} />
                {paid ? "查看原檔及費用" : "開始本機評審"}
              </button>
            </div>
          )
        }
      />
      {checkpoint.dialog}
      {confirmRun && (
        <Modal
          title={
            confirmRun === "resume" ? "繼續上次的本機評審" : "本機評審範圍"
          }
          close={() => setConfirmRun(null)}
        >
          {confirmRun === "resume" ? (
            <>
              <p>
                保留已完成的 {reviews.length}{" "}
                張，只用本機模型評審上批尚未取得分數的 {pending.length}{" "}
                張，包含上批失敗的照片。這份清單獨立於目前的選取與篩選。
              </p>
              <details className="manifest">
                <summary>查看待評清單 · {pending.length} 張</summary>
                <div>
                  {pending.map((id) => (
                    <span key={id}>
                      {items[id].album} ／ {items[id].title}
                    </span>
                  ))}
                </div>
              </details>
            </>
          ) : (
            <>
              {canAppend && (
                <p>
                  目前範圍內有 {additional.length}{" "}
                  張尚未評分。選「追加」可保留已有的 {reviews.length}{" "}
                  張評語和其他待評照片，完成後合併排名。
                </p>
              )}
              <p className="risk">
                若選擇「取代」，將重新評審目前範圍的 {chosen.length}{" "}
                張。在取得第一張有效評分後，先前的評語及待評清單會被取代。請先匯出要保留的結果。
              </p>
            </>
          )}
          <label className="consent">
            <input
              type="checkbox"
              checked={allowed}
              onChange={(e) => allow(e.target.checked)}
            />
            我確認這些是可供評審的本機原始檔，未透過 Flickr 服務取得。
          </label>
          <p>僅在本機使用縮圖，不會產生雲端費用。</p>
          {!valid && <p className="risk">請先設定有效的精選與潛力名額。</p>}
          <div className="buttons">
            <button onClick={() => setConfirmRun(null)}>取消</button>
            <button
              className={confirmRun === "replace" && canAppend ? "" : "cta"}
              disabled={!allowed || !!busy || !valid}
              onClick={() => void start(confirmRun === "resume")}
            >
              {confirmRun === "resume"
                ? "繼續評審 " + pending.length + " 張"
                : "取代並重評 " + chosen.length + " 張"}
            </button>
            {confirmRun === "replace" && canAppend && (
              <button
                className="cta"
                disabled={!allowed || !!busy || !valid}
                onClick={() => void start(false, true)}
              >
                追加 {additional.length} 張
              </button>
            )}
          </div>
        </Modal>
      )}
      {detail && (
        <Modal
          title={"#" + (detailPos + 1) + "　" + detail.review.name}
          close={() => open(null)}
        >
          <small>{items[detail.id].title}</small>
          <div className="scoregrid">
            {detail.review.scores.map((s, i) => (
              <span key={i}>
                {labels[i]}
                <b>
                  {s} / {caps[i]}
                </b>
              </span>
            ))}
          </div>
          <h3>評分說明　·　{score(detail.review)} 分</h3>
          <p>{detail.review.reason}</p>
          <h3>改進建議</h3>
          <p>{detail.review.advice}</p>
        </Modal>
      )}
      {offer && (
        <Modal title="付費評審 · 確認傳送原檔" close={dismiss}>
          <ModelPicker
            catalog={catalog}
            choice={choice}
            change={pickModel}
            apiKey={apiKey}
            setKey={(key) => {
              setKey(key);
              accept(false);
            }}
          />
          <p>
            本批從「{offer.scope}」送出 <b>{offer.batch.length} 張原檔</b>。
            {quote && (
              <>
                合計 {volume(quote.bytes)}，逐張編碼後共約{" "}
                {volume(quote.payload)}，另有網路協定流量。
              </>
            )}
          </p>
          <p className="risk">
            保留原始畫質及檔案內的所有中繼資料，可能包含 GPS
            位置、時間、相機資訊或人物。請確認您有權將這些資料交給 OpenAI。
          </p>
          <details className="manifest">
            <summary>核對這 {offer.batch.length} 個檔案與大小</summary>
            <div>
              {offer.batch.map((p) => (
                <span key={p.id}>
                  {p.album} ／ {p.title}　{volume(p.size)}
                </span>
              ))}
            </div>
          </details>
          {pricingNote && (
            <p role="status" className="risk">
              {pricingNote}
            </p>
          )}
          {quote && (
            <>
              <p>
                <b>{quote.model.id}</b> · {quote.model.detail}{" "}
                細節。全程傳送原檔，服務端可能縮放。
                {quote.model.estimated
                  ? "此模型的影像 token 數採概估，縮放規則與實際用量可能不同。"
                  : "本批估計有 " + quote.scaled + " 張會縮放。"}
              </p>
              <p>
                <strong>估計 US${quote.estimate.toFixed(4)}</strong>。約{" "}
                {quote.input.toLocaleString()} 輸入 tokens，另估每張{" "}
                {quote.model.assumedOutput} 輸出 tokens。每百萬輸入 US$
                {quote.model.input}、輸出 US${quote.model.output}。每張輸出上限{" "}
                {quote.model.maxOutput} tokens。
              </p>
            </>
          )}
          <p>
            {offer.shortlist
              ? "本次只複評精選與潛力作品，初選結果可切回查看。"
              : "依全部送評張數計價。精選及潛力名額只影響匯出結果。"}
          </p>
          {((!offer.shortlist && reviews.length > 0) || pending.length > 0) && (
            <p className="risk">
              {offer.shortlist
                ? "複評成功後，將清除尚未完成的本機待評清單。"
                : "取得第一張付費評分後，將取代先前的評語與待評清單。請先匯出需要保留的結果。"}
            </p>
          )}
          <label>
            本批預算（美元）
            <input
              type="number"
              min="0"
              step="0.01"
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
                accept(false);
              }}
            />
          </label>
          <small>
            {quote && (
              <>
                每張預留 US${quote.model.perPhoto.toFixed(3)}，本批需 US$
                {quote.reserve.toFixed(3)}。
                {limit + 1e-9 < quote.reserve && <b>目前預算不足。</b>}
              </>
            )}
            預算不足時不送出下一張。這是本機估算，非帳務硬上限，實際費用以供應商帳單為準。失敗可能收費，不自動重試。
          </small>
          <label className="consent">
            <input
              type="checkbox"
              checked={consent}
              disabled={!quote}
              onChange={(e) => accept(e.target.checked)}
            />
            我有權傳送這批原檔，同意將原檔及內含的中繼資料交給 OpenAI
            並支付本批費用。
          </label>
          <div className="buttons">
            <button onClick={dismiss}>取消</button>
            <button
              className="cta"
              disabled={!approved}
              onClick={() => void start()}
            >
              確認付費傳送 {offer.batch.length} 張原檔
            </button>
          </div>
        </Modal>
      )}
      {saving && (
        <Modal title="匯出至本機相簿" close={() => dialog(false)}>
          <label>
            相簿名稱
            <input value={album} onChange={(e) => name(e.target.value)} />
          </label>
          <p>
            接著選擇目的資料夾。程式會依排名建立精選、潛力子資料夾，附上暫題與評審檔。
          </p>
          <label className="consent">
            <input
              type="checkbox"
              checked={moving}
              onChange={(e) => move(e.target.checked)}
            />
            移動入選原檔，驗證成功後移除來源照片
          </label>
          <p>
            {moving
              ? "將從原位置移除 " + count + " 張原檔。"
              : "預設保留原檔，另存 " + count + " 張副本。"}
          </p>
          <button
            className={moving ? "danger" : "cta"}
            disabled={!album.trim()}
            onClick={save}
          >
            {moving ? "確認移動，選擇目的地" : "選擇目的地並複製"}
          </button>
        </Modal>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Jury />);
