# 重建驗收與交付紀錄

[重建流程](REBUILD.md) · [操作契約](ARCHITECTURE.md) · [發行驗收](RELEASE.md)

## 驗收範圍

| 回報結果 | 最低證據 |
| --- | --- |
| 已核對來源 | 完整提交與預期相符，或原始 ZIP 的 SHA-256 與收到的可信校驗碼一致 |
| 已重建 | 同一來源的建置、測試摘要、主機及工具鏈，實際產物的路徑、版本、架構和校驗碼 |
| 已驗收安裝 | 在對應作業系統實際安裝、啟動及退出。更新、舊版遷移、解除安裝各記錄結果 |
| 已驗收服務 | 另列授權範圍與實測情境。純模擬的相簿測試不可標示為已登入或已變更 Flickr |

同一個 ZIP 的檔名、雜湊與交接單必須一致。異常時保留原件，先查明差異。不同建置主機各交一份紀錄，不合併為「兩平台都成功」。

## 可在無憑證環境完成的檢查

1. 從指定 commit 或來源 ZIP 在獨立目錄重建。使用全新的輸出目錄以排除舊版 `dist`、`node_modules`、Rust 產物。若沿用 npm 或 Cargo 已下載的套件，記錄快取條件。
2. 執行 `npm run rebuild -- --check` 和 `npm run rebuild`。Windows 用 `npm.cmd`。核對兩個前端皆已產生，TypeScript、Rust 各組測試均通過，記錄忽略數。看最後的 Tauri 封裝輸出，避免把純前端建置回報為桌面版。
3. 在有 rustfmt 和 Clippy 的環境執行以下檢查。有 Git 時另執行 `git diff --check` 和 `git status --short`，確認鎖定檔及來源沒有非預期修改。

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
```

4. **macOS 本機驗收**　核對架構與版本後，將這次建置的 app 複製到暫存目錄。在該副本補上整個 app 的本機 ad-hoc 簽章，封裝 ZIP 並解壓複驗。此流程不會讀取開發者私鑰或修改已安裝程式。只適用於自行建置的本機測試版，勿以此取代其他發行者的正式簽章。

```zsh
(
  set -eu
  app="${CARGO_TARGET_DIR:-target}/release/bundle/macos/tzKflickrmanager.app"
  file "$app/Contents/MacOS/tzKflickrmanager"
  /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist"
  stage=$(mktemp -d)
  copy="$stage/tzKflickrmanager.app"
  ditto --norsrc --noextattr "$app" "$copy"
  codesign --force --deep --sign - "$copy"
  codesign --verify --strict --deep "$copy"
  ditto -c -k --keepParent "$copy" "$stage/tzKflickrmanager-local.zip"
  ditto -x -k "$stage/tzKflickrmanager-local.zip" "$stage/unpacked"
  codesign --verify --strict --deep "$stage/unpacked/tzKflickrmanager.app"
  shasum -a 256 "$stage/tzKflickrmanager-local.zip"
)
```

兩次驗證均通過才使用最後列出的 ZIP，驗收後請移至交付目錄。若原始輸出顯示 `code has no resources but signature indicates they must be present`，可能只有內部執行檔已有簽章。若副本仍失敗，保留錯誤並查驗打包內容。這種本機簽章沒有 Apple Developer ID 或公證，請勿關閉系統安全防護。

5. Windows 在 PowerShell 查核本次版本與雜湊，核對輸出為 x64。若為 GNU 交叉建置，使用實際產物路徑。NSIS 安裝程式本身可能顯示為 PE32。請另核對應用程式執行檔的架構及建置日誌中的 `Target: x64`。在 Mac 上可用 `file target/x86_64-pc-windows-gnu/release/tzKflickrmanager.exe`，應看到 `PE32+` 和 `x86-64`。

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
| 批次下載與快取 | 用暫存目錄測試相同檔案略過、同名異檔保留、截斷媒體拒收及停止派送。確認清單只移出本次已核實項目，原圖快取可供幻燈片沿用。 | [下載檢查](../flickr-core/src/download.rs)、[格式檢查](../flickr-core/src/download/validate.rs)、[佇列](../src/uploadQueue.test.ts) |
| 隨手上傳區 | 用模擬檔案確認兩窗共用清單與時間，兩批連續拖入、拖出放開、Esc 取消、唯讀與鎖定分離。分別從兩個視窗開啟和解除唯讀，檢查另一邊的按鈕或勾選同步。恢復工作視窗時隱藏浮動視窗，最小化時重新顯示，手動關閉後不再自動顯示。用替代上傳服務驗證最小化時最多 4 筆並行，完成只清一次，失敗保留未確認項目。關閉重開檢查位置、大小及預設。 | [視窗與清單](../src/quickUpload.test.ts)、[工作佇列](../src/uploadQueue.test.ts)、[拖入測試](../src-tauri/src/upload.rs) |
| 最小化與狀態列選單 | 調整工作視窗尺寸並選片，切到其他程式不應收起。連續最小化與恢復，確認原尺寸、位置與選片。右鍵「隨手上傳區」可切換勾選，關閉小視窗也會取消勾選。兩個視窗都開啟或工作視窗收起時，選「離開」都應結束程式。 | [視窗事件](../src-tauri/src/tray.rs)、[Windows 安裝包測試](../.github/workflows/installers.yml) |
| 初次授權，Flickr 回報 743 本，兩次實收相同的 742 本 | 能瀏覽選片。管理、每日清理、無相簿媒體判斷與每週快取暫停。30 秒後只排一次重查，成功後沿用原授權，僅讀取待刪除清單。重複 ID 或兩次 ID 不同不得以不完整清單登入 | [lib.rs](../flickr-core/src/lib.rs)、[main.rs](../src-tauri/src/main.rs)、[libraryIndex.test.ts](../src/libraryIndex.test.ts) |
| 相簿總數不符，從無相簿媒體連續切換兩本相簿 | 重新分頁一次仍不一致時保留清單。兩本相簿各自顯示正確媒體，不重複讀全帳號清單。每週快取略過筆數不符的相簿，完整核對前不寫入整體歸屬 | [libraryIndex.test.ts](../src/libraryIndex.test.ts)、[weekly.test.ts](../src/weekly.test.ts)、[lib.rs](../flickr-core/src/lib.rs) |
| HELP 在 LF 和 CRLF 兩種換行格式 | 能解析 12 節，每列有三欄，搜尋「同步」「待刪除」能找到內容 | [help.test.ts](../src/help.test.ts) |
| 混合照片與影片，切相簿、換頁、Shift 連選再移出 | ID 不重複，保留其他選片。從膠片移出不刪除遠端媒體 | [basket](../src/basket.test.ts)、[browser](../src/browser.test.ts) |
| 跨相簿拖曳至首尾、再加入及 Shift 連選 | 編號從 0 開始，重整後順序與來源保留。取消拖曳不更動順序 | [basket](../src/basket.test.ts) |
| 幻燈片設定與播放 | 0 或 1 筆停用，2 筆以上可開始。核對 1024 × 768、全螢幕、橫直比、0.1 秒、兩種縮放、鍵盤控制與影片 5 秒自動略過 | [slides](../src/slides.test.ts)及雙平台實機 |
| 幻燈片循環播放次數 | 1 播完一輪後結束，3 播完三輪後結束，0 持續循環直到 Esc。空白、負數及小數不能開始。測試暫停、換張與末張影片略過時的輪次。 | [播放測試](../src/slides.test.ts)、[視窗參數](../src-tauri/src/slideshow.rs) |
| 原檔快取 | 影片不下載原檔。相同帳號和縮圖命中快取，換帳號、版本變動、過期、下載失敗或清除時不沿用。無法取得原檔改用縮圖 | [顯示快取測試](../flickr-core/src/slides.rs) |
| 膠片批次作業區的完成詢問 | 成功後僅詢問一次。保留、關閉或 Esc 不清空。清空不送 Flickr 請求，等待期間新增或重選的項目保留。失敗、部分完成、被新操作取代都不問 | [basket.test.ts](../src/basket.test.ts)、[albumVerifier.test.ts](../src/albumVerifier.test.ts) |
| 499、500、501 筆照片與影片 | 前兩者可手動切換分群，501 筆自動分群。換日、取消分群回到第一頁並保留選片，無須重讀清單 | [reload.test.ts](../src/reload.test.ts) |
| 53 筆符合解除來源、202 筆不符合 | 顯示兩個數字，只送出 53 筆。選「僅移出已完成」後其餘 202 筆留在作業區 | [removal](../src/removal.test.ts)、[命令測試](../src-tauri/src/main.rs) |
| 100 筆有 80 筆即時確認已在目標，或轉移目標未核實 | 前者只寫入 20 筆且核對完整選片，後者不解除來源 | [核心批次測試](../flickr-core/src/lib.rs) |
| 轉移 34 筆，實收 534 筆、回報 568 筆，或僅缺一筆 | 已明確出現的 ID 可作為歸屬證明，缺少的 ID 未核實前不可解除來源，短頁不能證明已解除 | [核心批次測試](../flickr-core/src/lib.rs) |
| 跨來源轉移，第一組解除已接受但仍待核實 | 其餘已授權來源各送一次，只補查待確認組。寫入逾時或限流停止派送 | [收據](../src-tauri/src/main.rs)和[背景核實](../src/albumVerifier.test.ts) |
| 轉移 34 筆，目標列出 132 筆但總數仍為 98 筆 | 已找到全部選片才接續解除，缺任一筆或出現重複 ID 時不能放行。新建目標包含封面 | [目標核實](../flickr-core/src/lib.rs) |
| 來源只列出 1,730 筆，總數仍為 1,764 筆 | 差額不能證明解除。等待後重讀，只有未確認的項目需補查。登出或新操作可使舊結果失效 | [背景重查](../src/albumVerifier.test.ts) |
| 相簿分頁缺失、總數變動、API 額度不足 | 保留已核實與未送出清單，有限次重查後停止，沒有重播寫入 | [albumVerifier](../src/albumVerifier.test.ts)、[quota](../flickr-core/src/quota.rs) |
| Flickr 實體待刪除相簿 | 測試同名相簿隔離、頁數錯誤、跨機復原、外部首次讀取隔日清理、凍結當日 50 筆、清空前清單改變與舊版確認移入 | [相簿讀寫](../flickr-core/src/trash/physical.rs) · [待刪除流程](../flickr-core/src/trash.rs) |
| 跨機更新無相簿媒體 | 模擬另一台新增無相簿項目、建立相簿、等量替換成員。檢查切回視窗後的清單、手動重新整理、取消切換、離線保留及筆數失效。確認不重送變更 | [圖庫索引](../src/libraryIndex.test.ts) · [歸屬快取](../src/membershipIndex.test.ts) |
| 側欄即時筆數 | 轉移含重疊的照片與影片、分段核實、舊清單晚到、移入待刪除相簿及復原後，核對兩處自動上傳、無相簿媒體及圖庫總數。確認沒有新增計數用的 Flickr 請求 | [側欄計數](../src/sidebarCounts.test.ts) |
| 大圖庫切回、每週工作接續、一般相簿異動 | 暖快取不重抓完整圖庫，失效項目重新查詢。分別計算 REST、縮圖、寫入次數 | [libraryIndex](../src/libraryIndex.test.ts)、[weekly](../src/weekly.test.ts)、[分類](../flickr-core/src/unfiled/tests.rs) |
| 模擬昨日移入 3 筆或 70 筆，同日重啟與跨帳號 | 無異常且有刪除權限時分別最多清理 3、50 筆。當日不補入下一批，不跨帳號。原始版本已改則停止相關刪除 | [trash](../flickr-core/src/trash.rs) |
| 復原時原相簿消失或仍完整 | 遺失者重建並重用替代相簿，歸屬完整者只從 Flickr 待刪除相簿移出 | [trash](../flickr-core/src/trash.rs) |
| Frame Jury 來源變更、進度與付費界線 | 失效進度不套用，未確認前不送出付費請求 | [進度](../jury/src-tauri/src/progress/tests.rs)、[評審](../jury/src-tauri/src/lib.rs) |

### 唯讀連線測試

本機連線檢查可用 `cargo run --locked -p flickr-core --bin probe`，依終端機列印的臨時網址在瀏覽器完成唯讀授權，只會讀取相簿及第一頁媒體。不要對外分享網址或金鑰。

使用 `cargo run --locked -p flickr-core --bin probe -- --unfiled` 可唯讀實測「無相簿媒體」。程式用與桌面版相同的分類流程，另外依照片 ID 核對無相簿結果並排除「自動上傳」成員。當核對涵蓋所有實體相簿時，測試還會逐頁讀取全圖庫的媒體 ID，以「全圖庫項目減去所有實體相簿的項目」驗算完全無相簿的清單。大型圖庫可能需要數百次以上的 API 請求。請等到 `verified=true` 再採用結果。測試不下載照片或影片檔案。

## 交付紀錄

每份紀錄對應一個「產品 × 建置主機 × 目標平台」。複製下表，逐項填入實測值。狀態可用「通過、失敗、未測、不適用」，失敗或未測要附原因。

| 項目 | 結果與證據 |
| --- | --- |
| 交付日期、單位與範圍 |  |
| 倉庫、完整提交或來源 ZIP 檔名與 SHA-256 |  |
| 產品、版本、目標 OS 與 CPU |  |
| 建置主機、工具鏈與 Node、npm、Rust、Cargo 版本 |  |
| 乾淨副本、套件快取、鎖定檔有無變動 |  |
| 實際命令、輸出目錄、第一個失敗步驟及重現方式 |  |
| 前端、Rust 各組測試通過／失敗／略過數 |  |
| TypeScript、Vite、格式、Clippy、文件連結、HELP |  |
| 產物相對路徑、大小、版本、架構、SHA-256、簽章種類 |  |
| 實際安裝／啟動／退出／升級／解除安裝平台及結果 |  |
| 模擬範圍、服務連線、未測項目、風險或待辦 |  |

來源 ZIP 與成品 ZIP 分別記錄雜湊。回報前移除憑證、授權連結、照片、帳號識別、個人路徑與可能包含個資的畫面。
