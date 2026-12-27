# 原始碼交付、獨立發行與官方更新

[首頁](../README.md) · [建置](REBUILD.md) · [驗收](ACCEPTANCE.md)

## 只交付原始碼

交付同一個已檢查的 commit。Git 匯出只包含已提交檔案，先確認 `git status --short`，檢查變更與授權。原始碼 ZIP 可在沒有 Git 紀錄的電腦使用。以下以 macOS 為例，輸出到倉庫以外的目錄。

```zsh
rev=$(git rev-parse HEAD)
out=$(mktemp -d)
git archive --format=zip --prefix=tzKflickrmanager/ -o "$out/source-$rev.zip" "$rev"
(cd "$out" && shasum -a 256 "source-$rev.zip" > SHA256SUMS.txt && shasum -a 256 -c SHA256SUMS.txt)
echo "$out"
```

將 ZIP、完整 commit、校驗碼與 [驗收紀錄](ACCEPTANCE.md#交付紀錄) 一起交給接手者。另一路徑是 `zsh scripts/package-local.zsh --source-only`，可從沒有 Git 的目錄打包目前工作檔至 `release/FlickrManager-source.zip`。它會收錄清單中的目錄和未提交內容，交付前檢視 `unzip -Z1` 清單，勿含金鑰、個人測試資料、帳號紀錄或建置快取。新增根目錄檔案時也要維護來源清單。兩種方式都要保留 [MIT 授權](../LICENSE) 和著作權聲明。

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
