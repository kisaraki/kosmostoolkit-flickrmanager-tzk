# tzKflickrmanager 專案工作規則

適用本倉庫。請以繁體中文（臺灣）說明結果，使用介面上的「相簿、作業區、核實、待複核」等名稱。首次接手先讀 [Agent.md](Agent.md) 的任務範圍和 [README](README.md) 的產品說明。依工作選讀下列文件，直接核對當前分支的程式與測試。

## 先辨識交付範圍

| 收到的工作 | 入口與完成條件 |
| --- | --- |
| 交給其他單位 | [原始碼匯出](handbook/RELEASE.md#只交付原始碼)。用乾淨的指定提交執行 `node scripts/handoff.mjs`，檢查 ZIP、校驗碼及交接單。 |
| 依交付版本重建 | [AI 任務](Agent.md#可直接貼給-ai-的任務)及下列步驟。預設只封裝 tzKflickrmanager，保留 Frame Jury 的建置與測試來源。 |
| 修改程式 | 先建立原版基準，以[回歸案例](handbook/ACCEPTANCE.md#高風險流程的回歸案例)保護既有行為。 |
| 獨立發行 | [發行手冊](handbook/RELEASE.md#其他單位獨立發行前)。列出產品識別、憑證、安裝路徑與更新來源的歸屬。 |

## AI 工具直接接手

- 預設交付 tzKflickrmanager。先讀 [Agent.md 的重建任務](Agent.md#可直接貼給-ai-的任務)。若收到無 Git 的 ZIP，保留外部交接單，在解壓的專案根目錄作業，勿依賴原開發者的掛載位置、快取或私鑰。
- [重建檔案清單](scripts/rebuild-inputs.json)供匯出及接收前檢查。新增入口、移動 Tauri 權限或變更必要資源時，同步維護清單及 [交接測試](src/handoff.test.ts)。請用完整的提交匯出。
- 驗收分開回報原始碼、環境檢查、測試、桌面封裝與實機結果。既有發行版的驗收紀錄不能代替本次產物的測試。

## 收到「重建」時

1. 確認目前位置是含 `package.json`、`Cargo.toml`、`src-tauri/`、`flickr-core/`、`jury/` 的根目錄。記錄作業系統、CPU、來源 commit 或 ZIP 校驗碼。Git 工作樹先看 `git status --short --branch`。保留未提交的變更，重現指定版本時用獨立副本。
2. 依 [重建手冊](handbook/REBUILD.md) 在目標主機準備工具。安裝或更新前確認平台。macOS 優先 Homebrew，Windows 優先 PowerShell 7 和 WinGet，Linux 工具優先 apt。Node 套件用 npm，Python 如有需要優先用 uv。此專案的正式桌面目標為 macOS Apple Silicon 和 Windows x64。
3. 若收到交接單，核對其完整提交或 ZIP 雜湊。校驗不符時取回原件。沒有 Git 紀錄的 ZIP 請沿用交付來源，不要另抓 main。
4. 在乾淨副本執行 `npm run rebuild -- --check`，接著 `npm run rebuild`。Windows 使用 `npm.cmd`。第二個命令會替換 `node_modules`。保留兩份 lockfile，遇到錯誤先找出第一個失敗命令。僅需重建時，不附帶升級套件、重寫功能或修改版本號。
5. 依 [驗收清單](handbook/ACCEPTANCE.md) 回報來源、環境、命令、結果、產物路徑及未驗證項目。來源包可在無 Git 的目錄解壓重建。只交付要求的平台與產物，不把交叉編譯當成原生安裝驗收。

## 修改程式時

- 從 [架構圖與操作契約](handbook/ARCHITECTURE.md) 定位入口。先用可重複的測試覆蓋問題，再做最小範圍修改。Tauri 命令變更須同時檢查前端參數、Rust 註冊、序列化和權限。
- 所有 Flickr 寫入以已連線帳號、已載入 ID、實際權限及最新核實為準。轉移先確認目標，後解除來源。缺頁、逾時、觸發限流、找不到相簿都不能推導成刪除成功。背景工作只重查，避免重送寫入。
- 照片和影片都進批次清單。保護待刪除相簿的帳號隔離、每日批次上限、原始版本、確認與復原。快取只作加速，切勿用快取取代永久刪除前的版本檢查。
- 原始金鑰、OAuth 回呼網址、含簽章的資訊、真實照片和本機資料不得放入對話、提交、測試資料或日誌。一般建置只用模擬資料。連線、付費、刪除、安裝或公開發行依當次及既有授權執行。開啟刪除權限連線可能觸發每日清理。
- 介面及 HELP 的中英文集中於 `src/messages.json`。修改後執行 `node scripts/help.mjs` 回寫 README。保留 01–12、每節一行原則與三欄表格，更新 `src/help.test.ts` 和 [操作指南](handbook/USAGE.md)。建置相關變更同步更新本手冊及 `scripts/package-local.zsh` 的來源清單。
- 常規檢查用 `npm run build`、`npm test`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets --locked -- -D warnings`、`git diff --check`。變更測試或跨平台腳本時也跑相應的交接驗收。既有例外或平台限制如實列出。

## 文件或交接工具異動

- [README.md](README.md) 是產品入口，同步呈現內嵌 HELP 的中文內容。交接文字放在 HELP 標記外。人員交辦用 [Agent.md](Agent.md)，倉庫工作規則統一放本檔。操作、建置、驗收及發行的細節各保留在對應手冊。
- 編輯後執行 [文件連結測試](src/handoff.test.ts)和 [HELP 測試](src/help.test.ts)。交接工具或來源清單變動時，從實際 ZIP 解壓至新目錄，確認不依賴 Git 紀錄、原機路徑或舊產物。更新文件不需改動產品版本。

## 分開處理的工作

`scripts/package-local.zsh` 無參數會寫入使用者的 Applications。`scripts/release.zsh` 會存取發行私鑰。單純交接請用 `npm run rebuild` 或 `git archive`。需要正式發行或建立其他單位的更新通道時，先依 [發行手冊](handbook/RELEASE.md) 確認目標倉庫、簽章、公鑰與版本。
