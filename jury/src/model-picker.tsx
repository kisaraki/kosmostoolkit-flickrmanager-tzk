import { useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ListRestart } from "lucide-react";

export type Choice = {
  id: string;
  input: number;
  output: number;
  detail: "high" | "original";
};
export type Profile = Choice & {
  effort: string | null;
  maxOutput: number;
  assumedOutput: number;
  estimated: boolean;
  perPhoto: number;
};
export const blankChoice: Choice = {
  id: "",
  input: 0,
  output: 0,
  detail: "high",
};

export function ModelPicker({
  catalog,
  choice,
  change,
  apiKey,
  setKey,
}: {
  catalog: Choice[];
  choice: Choice;
  change: (v: Choice) => void;
  apiKey: string;
  setKey: (s: string) => void;
}) {
  const [available, setAvailable] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [manual, setManual] = useState(!choice.id);
  const [note, tell] = useState("");
  const request = useRef(0);
  const preset = catalog.find((x) => x.id === choice.id);
  const other = available.filter((id) => !catalog.some((x) => x.id === id));
  async function lookup() {
    const ticket = ++request.current;
    tell("");
    setLoading(true);
    try {
      const ids = await invoke<string[]>("list_models", { key: apiKey.trim() });
      if (request.current === ticket) {
        setAvailable(ids);
        tell(
          "讀到 " + ids.length + " 個模型。清單包含非影像模型，請核對用途。",
        );
      }
    } catch (e) {
      if (request.current === ticket) tell(String(e));
    } finally {
      if (request.current === ticket) setLoading(false);
    }
  }
  function choose(id: string) {
    change(catalog.find((x) => x.id === id) ?? { ...blankChoice, id });
  }
  const inList = preset || other.includes(choice.id);
  return (
    <div className="model-config">
      <label>
        OpenAI API Key（僅在本批使用）
        <input
          type="password"
          autoComplete="off"
          value={apiKey}
          placeholder="sk-…"
          onChange={(e) => {
            request.current++;
            setLoading(false);
            setAvailable([]);
            tell("");
            setKey(e.target.value);
          }}
        />
      </label>
      <div className="row">
        <button
          disabled={loading || apiKey.trim().length < 16}
          onClick={() => void lookup()}
        >
          <ListRestart size={15} />
          {loading ? "查詢中…" : "載入帳號全部模型"}
        </button>
        <small>僅向 OpenAI 查詢清單，不傳送照片。</small>
      </div>
      {note && <small role="status">{note}</small>}
      <label>
        本批評審模型
        <select
          aria-label="本批評審模型"
          value={inList && !manual ? choice.id : ""}
          onChange={(e) => {
            setManual(!e.target.value);
            choose(e.target.value);
          }}
        >
          <optgroup label="內建費率">
            {catalog.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}
                {available.length && !available.includes(c.id)
                  ? "（未列於此帳號）"
                  : ""}
              </option>
            ))}
          </optgroup>
          {!!other.length && (
            <optgroup label="帳號其他模型">
              {other.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </optgroup>
          )}
          <option value="">自行輸入模型 ID…</option>
        </select>
      </label>
      {(manual || !inList) && (
        <label>
          模型 ID
          <input
            autoComplete="off"
            placeholder="輸入 OpenAI 模型 ID"
            value={choice.id}
            onChange={(e) => {
              setManual(true);
              choose(e.target.value.trim());
            }}
          />
        </label>
      )}
      {!preset && (
        <>
          <small>
            請確認模型支援 Responses API、圖片輸入及 JSON
            結構化回覆，並依實際價格填寫費率。模型清單未提供價格與相容性。
          </small>
          <div className="custom-rates">
            {(["input", "output"] as const).map((k) => (
              <label key={k}>
                {k === "input" ? "輸入" : "輸出"} USD／百萬 tokens
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={choice[k] || ""}
                  placeholder="請填費率"
                  onChange={(e) =>
                    change({ ...choice, [k]: Number(e.target.value) })
                  }
                />
              </label>
            ))}
            <label>
              影像細節
              <select
                value={choice.detail}
                onChange={(e) =>
                  change({
                    ...choice,
                    detail: e.target.value as Choice["detail"],
                  })
                }
              >
                <option value="original">original</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>
        </>
      )}
    </div>
  );
}
