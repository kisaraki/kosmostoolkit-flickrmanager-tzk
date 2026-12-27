# 用 Codex 或其他 AI 重建 tzKflickrmanager

**交付方**請交出指定提交的完整原始碼、校驗碼及目標平台。**接手方**請先核對來源，再把解壓後含 `package.json` 和 `Cargo.toml` 的目錄開成 AI 工作區。AI 需要能讀寫這份副本、執行終端機指令，並取得建置相依套件。單獨提供提示詞、截圖或安裝檔無法還原相同版本。

[給交付方的打包步驟](handbook/RELEASE.md#只交付原始碼) · [環境與排錯](handbook/REBUILD.md) · [驗收與紀錄](handbook/ACCEPTANCE.md) · [程式架構](handbook/ARCHITECTURE.md)

## 可直接貼給 AI 的任務

預設在目前主機重建相簿管理主程式。若有指定來源提交、ZIP 校驗碼或目標平台，請把交接單的資料一起貼入。工具若未自動載入 [AGENTS.md](AGENTS.md)，請將該檔和本檔一併加入工作區上下文。

```text
請用這份原始碼重建 tzKflickrmanager，完成可驗收的本機桌面產物。請以繁體中文回報。
1. 先讀 AGENTS.md、Agent.md 和 README.md 的「從原始碼重建」，再按 handbook/REBUILD.md 執行。
2. 確認交付版本、完整 Git 提交或 ZIP 的 SHA-256、主機系統與 CPU。若提供了 HANDOFF.txt，
   比對其來源紀錄。缺少來源證據要註明，校驗失敗請停止。不要自行換用 main 或最新版。
3. 在全新副本和獨立輸出目錄操作，保留原始碼、兩份鎖定檔和使用者現有安裝。
   先執行 npm run rebuild -- --check，再執行 npm run rebuild。Windows 請改用 npm.cmd。
4. 依 handbook/ACCEPTANCE.md 確認版本、架構、測試、產物路徑、大小與 SHA-256。
   Mac 請對本機副本完成 ad-hoc 簽署，驗證整個 app 並解壓複驗。
   若失敗，記下第一個失敗步驟和錯誤，修復可重現的環境問題後再試。
   若必須改原始碼，請把建議修補和原版結果分開，勿略過失敗測試。
5. 只使用模擬資料。不要登入 Flickr、傳送照片、呼叫付費服務、取用發行私鑰、
   覆蓋已安裝程式、推送或公開發行。回報已完成、未測及受阻項目，附驗收紀錄。
```

## 依委託範圍補充一句

| 需要的成果 | 附加指示 |
| --- | --- |
| macOS Apple Silicon | 交付 arm64 的 `tzKflickrmanager.app`，使用 ditto 封裝為 ZIP 並核對版本。 |
| Windows x64 | 在 Windows 使用 MSVC 建立 NSIS 安裝程式。若只有 Mac，先交叉建置並註明 Windows 原生建置與安裝尚待驗收。 |
| 兩個平台 | 同一份原始碼分別建置。每個平台各交一份驗收紀錄，區分建置主機和實際測試主機。 |
| 另含本機評審 | 依[雙程式建置](handbook/REBUILD.md#同時建置-frame-jury)另外封裝 Frame Jury，分開核對名稱、版本及產物。 |
| 只盤點可否重建 | 只跑環境檢查，列出缺件與修復步驟，不安裝套件或編譯。 |

## 接手後如何判斷已完成

1. **來源相符**　有 Git 時記下完整提交。沒有 Git 時核對原始 ZIP 校驗碼，保留原 ZIP 和交接單。原始碼包必須保留 `.cargo/`、`jury/`、圖示和兩份鎖定檔。缺檔時從同一提交取回。
2. **建置相符**　環境檢查只核對工具和設定。編譯前端只產生網頁。桌面重建要看到「已重建，尚未安裝」並核對實體檔案。校驗碼用於檢查同一份檔案的傳輸完整性，跨主機編譯的成品可能有不同雜湊。
3. **證據可重做**　每個平台填寫一份[交付紀錄](handbook/ACCEPTANCE.md#交付紀錄)。未經實機測試的啟動、安裝、更新和 Flickr 連線應分別標示。
4. **後續維護**　要更改行為，先用原版通過[回歸案例](handbook/ACCEPTANCE.md#高風險流程的回歸案例)，再依[架構圖](handbook/ARCHITECTURE.md)定位程式與測試。另建品牌或更新管道前，先核對[產品識別與資料隔離](handbook/RELEASE.md#其他單位獨立發行前)。
