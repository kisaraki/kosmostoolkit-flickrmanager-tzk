# 原始碼交付、獨立發行與官方更新

[首頁](../README.md) · [建置](REBUILD.md) · [驗收](ACCEPTANCE.md)

## 只交付原始碼

交付方需要 Git 和 Node.js。匯出工具會讀取指定提交內的[必要檔案清單](../scripts/rebuild-inputs.json)，核對路徑後將整份提交封裝。請用解壓副本執行重建檢查及完整重建，並附上當次驗收紀錄。請使用經過測試的提交，保留工作中的修改。若另有未完成工作，在另一個乾淨副本操作。先確認 `git rev-parse HEAD` 是要交付的版本，然後從根目錄執行。macOS 和 Windows 指令相同。

```sh
git status --short --branch
git rev-parse HEAD
node scripts/handoff.mjs
```

[匯出工具](../scripts/handoff.mjs)使用 Git 的已提交內容。偵測到已追蹤檔案有變更時會停止，未追蹤和忽略的本機文件不會打包。它不需要 npm 套件、帳號、原始照片或更新私鑰，也不會安裝或上傳。每次在 `release/` 建立新目錄，避免覆寫先前的驗收資料。

1. **檢查**　打開 `HANDOFF.txt`，確認版本、完整提交、檔名與雜湊。檢視 ZIP 清單，確認保留 [MIT 授權](../LICENSE)、文件、兩個程式和隱藏目錄，排除帳號紀錄、憑證、私鑰、使用者照片及建置快取。工具不會自動判斷已提交的內容是否含敏感資訊。
2. **重建**　使用剛產生的 ZIP，按[收件流程](REBUILD.md#收到原始碼-zip)在新位置解壓。照 [Agent.md](../Agent.md) 重建，填寫[每個平台的驗收紀錄](ACCEPTANCE.md#交付紀錄)。匯出成功只證明檔案已經打包。
3. **移交**　將 ZIP、`SHA256SUMS.txt`、`HANDOFF.txt` 與驗收紀錄放在一起。連同目標平台及交付範圍提供給接手方，從可信管道另附完整提交或 ZIP 雜湊。校驗碼可比對同一份 ZIP，從 GitHub 另下載相同提交的 ZIP 可能有不同壓縮格式。
4. **再現**　若接手方已有同一提交的 Git 副本，直接核對 `git rev-parse HEAD`。若只有已驗證的原始碼 ZIP，原封轉交該份 ZIP 和紀錄即可，重建不依賴 Git。

在沒有 Git 紀錄的 Mac，若確實要打包**目前工作檔**，可用 `zsh scripts/package-local.zsh --source-only`。它依路徑清單輸出 `release/FlickrManager-source.zip`，可包含未提交檔案。請先查驗內容，記錄實際 SHA-256，勿將它標記成未經確認的原始提交。新增根目錄檔案時須同步維護清單。

## 交付範圍

| 命令 | 產物與影響 |
| --- | --- |
| `npm run rebuild` | 目前平台的主程式或安裝檔，不安裝、不使用官方更新私鑰 |
| `npm run app:mac`、`npm.cmd run app:windows` | 在該主機各封裝主程式與 Frame Jury，無公開發行 |
| `zsh scripts/package-local.zsh` | 先備妥兩套 macOS app。程式會製作本機 ZIP，並直接更新 `~/Applications/FlickrManager` 的兩套程式。`--with-windows` 也會寫入 Mac 安裝位置 |
| `zsh scripts/release.zsh` | Apple Silicon Mac 產生正式版主程式七個檔案、簽署更新、驗證校驗碼。腳本本身不推送也不安裝 |

## 其他單位獨立發行前

一般重建沿用原產品設定。若要另行發佈，原始碼仍指向原專案的下載頁、更新服務與本機識別。**請在首次對外散布前先決定這些歸屬，並用隔離的系統帳號測試。** 相同識別可能使用到原版的帳號資料或覆蓋原版。

| 要替換或複核的項目 | 檔案與驗收 |
| --- | --- |
| 名稱、圖示、識別與路徑 | [Tauri 設定](../src-tauri/tauri.conf.json)、[Windows 舊版處理](../src-tauri/windows/legacy.nsh)、[macOS 安裝](../packaging/)、[本機打包](../scripts/package-local.zsh)。確認不會移除原產品或接管舊版。 |
| 憑證與使用者資料 | [憑證庫名稱](../flickr-core/src/auth.rs)、[用量目錄](../flickr-core/src/quota.rs)、[待刪除紀錄](../flickr-core/src/trash.rs)、[WebView 快取](../src/localCache.ts)。另行規劃資料移轉，勿將測試帳號與正式資料混用。 |
| 更新發布者 | [端點與公鑰](../src-tauri/tauri.conf.json)、[允許的來源](../src-tauri/src/updates.rs)、[清單產生](../scripts/manifest.mjs)、[驗證工具](../src-tauri/examples/verify_release.rs)、[打包](../scripts/release.zsh)。新單位自行管理新金鑰對，保留版本與來源驗證。 |
| 網站及自動化 | [下載頁](../docs/index.html)、[安裝測試](../.github/workflows/installers.yml)、[重建入口](../scripts/rebuild.mjs) 與 README。核對所有平台的檔名、倉庫、下載網址與版本。 |
| 服務 | 以自己的 Flickr 應用程式與測試帳號授權。外部模型、Ollama 及 ExifTool 只在使用相關功能時配置。不得把維護者的 API 金鑰嵌入安裝包。 |

可用 `git grep -n -E 'kisaraki|local\.personal\.albumindex|tzKflickrmanager'` 盤點耦合處。若同時再發行 Frame Jury，也要檢查 `jury/src-tauri/tauri.conf.json`。更新金鑰的私鑰只由發行方保管，既有客戶端只信任其內建公鑰，換新私鑰不會讓舊程式自動接受新發行者。

## 原專案維護者發行流程

1. 確認此次為正式桌面軟體發行。文件交接可直接使用來源 commit。正式發行同步調整 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`Cargo.lock` 中的 `album-index`、`src-tauri/tauri.conf.json`、`docs/index.html`、`.github/workflows/installers.yml` 的預設標籤。`frame-jury` 和 `flickr-core` 使用自己的版本。
2. 在 Apple Silicon Mac 準備 [建置工具與 Windows GNU 目標](REBUILD.md#在-apple-silicon-mac-交叉建置-windows)。依 [驗收清單](ACCEPTANCE.md) 執行檢查。在正式打包前確認獨立建置目錄、乾淨來源及預期的目標版本，避免混入同名舊產物。
3. 僅在受控環境準備 `~/.tauri/tzKflickrmanager.key` 及 `.key.pub`。公鑰須匹配 Tauri 設定。目前腳本使用空密碼參數，若組織使用受保護的簽章服務，請改造簽署步驟並保留原有驗證。禁止將私鑰或密碼交給聊天工具、提交至 Git 或放入來源 ZIP。
4. 從根目錄執行 `npm ci`、`npm test`、`zsh scripts/release.zsh`。此腳本載入 `scripts/dev-env.zsh`，會使用其共用目錄。輸出於 `release/v<版本>/`。一般發行使用完整建置，`--package-only` 會沿用已有產物。
5. 核對下列七件檔案。清單內的更新檔簽章綁定版本。macOS 本機 ad-hoc 程式簽章、Developer ID／公證、Windows Authenticode 與更新簽章是不同機制，本流程不提供 Developer ID、公證或 Authenticode 簽章。

```text
tzKflickrmanager-macOS-arm64.pkg
tzKflickrmanager-macOS-arm64.app.tar.gz
tzKflickrmanager-macOS-arm64.app.tar.gz.sig
tzKflickrmanager-Windows-x64-setup.exe
tzKflickrmanager-Windows-x64-setup.exe.sig
latest.json
SHA256SUMS.txt
```

6. 以相符的 Git 標籤建立 GitHub Release 草稿，附上七檔。手動觸發 `Test packaged installers`，`tag` 傳 `v<版本>`，`checksums` 傳 `SHA256SUMS.txt` 本身的 SHA-256。工作流程測試下載的成品，並不從原始碼重新編譯。分別檢查 Windows、macOS 的安裝、遷移及啟動結果。
7. 發佈後回下載全部檔案。從根目錄執行下方驗證，將 `dir` 指向回下載的目錄。核對 GitHub Pages（`main/docs`）與 `releases/latest/download/latest.json` 為相同版本。舊版應收到升級，同版應維持。對外公告須說明實測平台和待驗項目。

```zsh
(cd "$dir" && shasum -a 256 -c SHA256SUMS.txt)
cargo run --locked -p album-index --example verify_release -- "$dir"
```

若公開檔案、簽章或平台與預期不符，停止推送更新並查核來源。保留上一版可用的安裝檔與驗收紀錄，修復版使用新遞增版本，避免破壞既有版本的下載與核對依據。
