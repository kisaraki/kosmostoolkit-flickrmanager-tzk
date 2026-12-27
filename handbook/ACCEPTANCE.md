# 重建驗收與交付紀錄

[重建流程](REBUILD.md) · [操作契約](ARCHITECTURE.md) · [發行驗收](RELEASE.md)

## 可在無憑證環境完成的檢查

1. 從指定 commit 或來源 ZIP 在獨立目錄重建。使用全新的輸出目錄以排除舊版 `dist`、`node_modules`、Rust 產物。若沿用 npm 或 Cargo 已下載的套件，記錄快取條件。
2. 執行 `npm run rebuild -- --check` 和 `npm run rebuild`。Windows 用 `npm.cmd`。核對兩個前端皆已產生，TypeScript、Rust 各組測試均通過，記錄忽略數。看最後的 Tauri 封裝輸出，避免把純前端建置回報為桌面版。
3. 在有 rustfmt 和 Clippy 的環境執行以下檢查。有 Git 時另執行 `git diff --check` 和 `git status --short`，確認鎖定檔及來源沒有非預期修改。

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
```

4. macOS 在 zsh 核對產物和 CPU，將 app 封裝成此次交付用的 ZIP 後才計算 ZIP 的校驗碼。此步不安裝。若已存在同名 ZIP，先選新的交付檔名。

```zsh
app="${CARGO_TARGET_DIR:-target}/release/bundle/macos/tzKflickrmanager.app"
file "$app/Contents/MacOS/tzKflickrmanager"
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist"
ditto -c -k --keepParent "$app" tzKflickrmanager-local.zip
shasum -a 256 tzKflickrmanager-local.zip
```

5. Windows 在 PowerShell 查核本次版本與雜湊，核對輸出為 x64。若為 GNU 交叉建置，使用實際產物路徑。

```powershell
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "target" }
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$exe = Join-Path $target "release\bundle\nsis\tzKflickrmanager_${version}_x64-setup.exe"
Get-Item $exe | Select-Object FullName,Length,@{N="Version";E={$_.VersionInfo.ProductVersion}}
Get-FileHash -Algorithm SHA256 $exe
```

6. 在隔離的測試帳號驗收啟動、關於、HELP、結束。可離線操作，避免自動更新或沿用原有憑證。Windows 安裝、舊版遷移、啟動與解除安裝需在 Windows 主機或對應工作流程驗證。結果分開記錄。

### 兩項需本機資源的測試

預設 Rust 測試會略過以下兩項。如有可用的測試憑證庫和 ExifTool，可個別執行。第一項在原生憑證庫建立、讀取並清除隨機測試項目，第二項用暫存 JPEG 和 PNG 驗證 EXIF。兩者都不需要 Flickr 帳號。

```sh
cargo test --locked -p flickr-core --lib native_store_round_trip -- --ignored
cargo test --locked -p flickr-core --lib round_trip_images -- --ignored
```

## 高風險流程的回歸案例

用測試替身記錄送出的方法、次數、ID 和順序。請勿以真實照片或付費服務驗證刪除與失敗分支。下表可用來設計回歸測試和人工驗收，並非每一列都有完整的端對端自動化。

| 情境 | 應觀察到的結果 | 可參照的測試 |
| --- | --- | --- |
| HELP 在 LF 和 CRLF 兩種換行格式 | 能解析 12 節，每列有三欄，搜尋「同步」「待刪除」能找到內容 | [help.test.ts](../src/help.test.ts) |
| 混合照片與影片，切相簿、換頁、Shift 連選再移出 | ID 不重複，保留其他選片。從膠片移出不刪除遠端媒體 | [basket](../src/basket.test.ts)、[browser](../src/browser.test.ts) |
| 53 筆符合解除來源、202 筆不符合 | 顯示兩個數字，只送出 53 筆，其餘留在作業區 | [removal](../src/removal.test.ts)、[命令測試](../src-tauri/src/main.rs) |
| 100 筆有 80 筆即時確認已在目標，或轉移目標未核實 | 前者只寫入 20 筆且核對完整選片，後者不解除來源 | [核心批次測試](../flickr-core/src/lib.rs) |
| 相簿分頁缺失、總數變動、API 額度不足 | 保留已核實與未送出清單，有限次重查後停止，沒有重播寫入 | [albumVerifier](../src/albumVerifier.test.ts)、[quota](../flickr-core/src/quota.rs) |
| 大圖庫切回、每週工作接續、一般相簿異動 | 暖快取不重抓完整圖庫，失效項目重新查詢。分別計算 REST、縮圖、寫入次數 | [libraryIndex](../src/libraryIndex.test.ts)、[weekly](../src/weekly.test.ts)、[分類](../flickr-core/src/unfiled/tests.rs) |
| 模擬昨日移入 3 筆或 70 筆，同日重啟與跨帳號 | 無異常且有刪除權限時分別最多清理 3、50 筆。當日不補入下一批，不跨帳號。原始版本已改則停止相關刪除 | [trash](../flickr-core/src/trash.rs) |
| 復原時原相簿消失或仍完整 | 遺失者重建並重用替代相簿，歸屬完整者只解除本機標記 | [trash](../flickr-core/src/trash.rs) |
| Frame Jury 來源變更、進度與付費界線 | 失效進度不套用，未確認前不送出付費請求 | [進度](../jury/src-tauri/src/progress/tests.rs)、[評審](../jury/src-tauri/src/lib.rs) |

### 唯讀連線測試

本機連線檢查可用 `cargo run --locked -p flickr-core --bin probe`，依終端機列印的臨時網址在瀏覽器完成唯讀授權，只會讀取相簿及第一頁媒體。不要對外分享網址或金鑰。

使用 `cargo run --locked -p flickr-core --bin probe -- --unfiled` 可唯讀實測「待處理照片」。程式用與桌面版相同的分類流程，另外依照片 ID 核對兩類結果。當核對涵蓋所有實體相簿時，測試還會逐頁讀取全圖庫的媒體 ID，以「全圖庫項目減去所有實體相簿的項目」驗算完全無相簿的清單。大型圖庫可能需要數百次以上的 API 請求。請等到 `verified=true` 再採用結果。測試不下載照片或影片檔案。

## 交付紀錄

```text
來源倉庫、完整 commit 或來源 ZIP 與 SHA-256
產品、版本、目標平台與架構
主機 OS、Node、npm、Rust、Cargo 版本
建置命令、相依套件快取與輸出目錄
TypeScript、Rust 各組通過／失敗／略過
格式、Clippy、文件連結及 HELP 檢查結果
成品名稱、大小、SHA-256、簽章種類
啟動、安裝、升級、解除安裝各自的實測平台與結果
實際連線或純模擬、未測範圍、已知限制與失敗重現方式
```

回報前移除憑證、授權連結、照片、帳號識別、個人路徑與可能包含個資的畫面。
