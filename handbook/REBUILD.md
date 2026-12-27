# 從原始碼重建

[交接任務](../Agent.md) · [架構](ARCHITECTURE.md) · [驗收](ACCEPTANCE.md) · [正式發行](RELEASE.md)

本手冊的終點是已測試且能交付驗收的本機產物。以 `package.json`、`Cargo.toml`、兩個 Tauri 設定檔及鎖定檔為準。編譯器、作業系統、打包時間與簽章都可能使成品位元組不同。比對同一次交付請查 SHA-256，獨立重建請比對來源、版本、行為和測試。

## 1. 確定來源

```sh
git clone https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk.git
cd kosmostoolkit-flickrmanager-tzk
git rev-parse HEAD
git status --short --branch
```

- 已指定完整 commit 時，在新的 clone 中執行 `git switch --detach <完整提交編號>`，將尖括號內容換成該值。版本號相同的文件提交仍可能不同。**舊的 v0.8.1 標籤早於此次交接文件**，重現舊標籤請走下方手動流程或使用該版說明。
- 原始碼 ZIP 請先核對來源與校驗碼，再解壓至獨立可寫目錄。macOS 用 `shasum -a 256 原始碼.zip`，PowerShell 用 `Get-FileHash -Algorithm SHA256 .\原始碼.zip`。根目錄應有 `.cargo/config.toml`、`package-lock.json`、`Cargo.lock`、`scripts/`、`src/`、`src-tauri/`、`flickr-core/` 和 `jury/`。勿從已安裝程式抽取原始碼。
- 使用同一個終端機，在根目錄完成以下作業。避免混入其他專案設定的 `CARGO_BUILD_TARGET`、`CARGO_TARGET_DIR`、`RUSTFLAGS` 或簽章環境變數。首次建置需取得 npm、Cargo、Rust 平台及 Tauri 打包資源。來源包沒有預載這些相依套件。

## 2. 準備環境

本次實測基準為 macOS 15.8.4 arm64、Node.js 26.13.1、npm 11.20.0、Rust 與 Cargo 1.100.1。這些是重現問題的參考版本。使用倉庫鎖定的 Tauri CLI，無須安裝全域 CLI。可先執行 `node -v`、`npm -v`、`rustc -Vv`、`cargo -V` 記錄現況。

### macOS Apple Silicon

先以 `uname -sm`、`xcode-select -p`、`brew --version` 確認環境。缺少命令列工具時用 `xcode-select --install`，待完成後再繼續。已安裝 Homebrew 時，依缺項準備工具。

```zsh
brew install node rustup
export PATH="$(brew --prefix rustup)/bin:$PATH"
rustup toolchain install stable
rustup default stable
rustup component add rustfmt clippy
npm run rebuild -- --check
npm run rebuild
```

已有其他專案設定的預設工具鏈時，可在本次 shell 用 `export RUSTUP_TOOLCHAIN=stable` 選擇工具鏈。專案另有 `source scripts/dev-env.zsh`，會切換至 Homebrew 的 rustup 並設定共用的 `~/Library/Caches/FlickrManager/target`。驗證乾淨重建時可省略它，或另外指派全新的 `CARGO_TARGET_DIR`。

### Windows x64

以 PowerShell 7 執行。可用 `winget search` 確認本機可用的套件，依缺項安裝 Node.js、Rustup、Microsoft C++ Build Tools 和 WebView2 Runtime。在 Visual Studio Installer 選 C++ 桌面開發、x64 MSVC、Windows SDK。重開 x64 開發人員 PowerShell，確認 `Get-Command node,npm.cmd,rustup,cl,link` 指向預期工具。

```powershell
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc"
rustup toolchain install stable-x86_64-pc-windows-msvc
rustup component add rustfmt clippy
npm.cmd run rebuild -- --check
npm.cmd run rebuild
```

若要在 Windows 一併建置 Frame Jury，可直接執行 `pwsh -File scripts/build-windows.ps1`。此腳本會重新安裝相依套件、測試並封裝兩套程式。原生 MSVC 流程不使用 Mac 的 MinGW 設定。

## 3. 核對輸出

`npm run rebuild -- --check` 只顯示工具與目標目錄，並核對 npm、npm 鎖定檔、Rust 主套件及 Tauri 主程式版本。它無法代替實際編譯，也不檢查 WebView2 或所有系統工具。`npm run rebuild` 在檢查後依序執行安裝、編譯、測試及對應平台的封裝，任一步失敗即停止。最後檢查主執行檔或安裝檔存在且非空。

| 項目 | 預設位置 |
| --- | --- |
| 兩個前端 | `dist/index.html`、`jury/dist/index.html` |
| 主程式 macOS | `target/release/bundle/macos/tzKflickrmanager.app` |
| 主程式 Windows 原生 | `target/release/bundle/nsis/tzKflickrmanager_<版本>_x64-setup.exe` |
| 從 Mac 交叉編譯 Windows | `target/x86_64-pc-windows-gnu/release/bundle/nsis/` |

若指定了 `CARGO_TARGET_DIR`，用其值取代上表的 `target`。交付前依 [驗收清單](ACCEPTANCE.md) 檢查架構、版本與校驗碼。請勿將未簽署更新的本機產物放進官方自動更新通道。

## 4. 手動分步建置

需要定位錯誤或使用較早版本時，在根目錄依序執行。PowerShell 將 `npm` 換成 `npm.cmd`。`npm ci` 會重建 `node_modules`。若鎖定檔與清單不符，先核對來源提交。

```sh
npm ci
npm run build
npm test
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
```

- `npm run build` 執行 `tsc --noEmit` 和兩次 Vite 正式建置。兩個 `frontendDist` 都來自此步，直接執行 Tauri 正式編譯可能嵌入舊的前端。
- `npm test` 執行 `src/*.test.ts` 及 Rust workspace 測試。可分別用 `npm exec --offline -- tsx --test src/*.test.ts` 與 `cargo test --workspace --locked` 排查。
- macOS 封裝主程式用 `npm run tauri -- build --ci --bundles app -- --locked`。Windows 用 `npm.cmd run tauri -- build --ci --bundles nsis -- --locked`。前面的 `--` 將參數傳給 Tauri，後面的 `--` 將鎖定選項傳給 Cargo。

### 同時建置 Frame Jury

完成 `npm ci` 後，macOS 用 `npm run app:mac`，Windows 用 `npm.cmd run app:windows`。兩者會重建前端並依序封裝主程式與 Frame Jury，測試請另執行。建置無須模型、照片、API 金鑰或外部服務。EXIF 編輯才需要 ExifTool，本機模型評審才需要 Ollama 與對應模型。

### 在 Apple Silicon Mac 交叉建置 Windows

在已完成 `npm ci` 和 `npm run build` 的同一副本執行。使用 [GNU 工具鏈設定](../.cargo/config.toml)。此路徑可在不持有官方私鑰時產出 Windows 安裝檔。

```zsh
brew install mingw-w64 makensis
rustup target add x86_64-pc-windows-gnu
npm run tauri -- build --ci --bundles nsis --target x86_64-pc-windows-gnu -- --locked
```

交叉編譯完成後，請在 Windows x64 測試機驗收安裝、啟動及解除安裝。若需要舊式可攜 ZIP，`scripts/package-local.zsh --with-windows` 另依賴兩個 macOS app 及兩個 GNU release 執行檔，並會同時安裝本機程式。一般重建不必執行。

## 5. 開發與排錯

僅開發 Flickr 主程式可執行 `npm run tauri -- dev`，Tauri 會啟動本機 Vite。`npm run dev` 單獨只啟動前端，瀏覽器沒有桌面 IPC。測試請使用隔離的系統帳號或測試環境，避免接觸正式資料。

### 啟動兩套 macOS 開發版

在 Finder 打開專案的 scripts 資料夾，雙擊「啟動開發.command」。也可以在專案目錄執行 `./scripts/啟動開發.command`。兩扇視窗的標題會標示「開發版」。相簿管理與本機評審的 Vite 服務只在本機 1420 與 1421 埠提供，使用不同快取。介面變動會自動更新，Rust 程式碼變動會重新編譯。

雙程式啟動器需要 Ollama，會沿用已在 127.0.0.1:11434 運行的 Ollama，或暫時啟動僅限本機的服務。啟動本身不登入 Flickr、不送出相片。開發版仍會連接真實服務，請在測試時留意寫入與付費確認。按 Control+C 可關閉這次啟動的程序。若從新目錄執行，先完成 npm ci。

| 現象 | 排查順序 |
| --- | --- |
| 找不到 `cargo`、`cl`、`link` 或 macOS SDK | 檢查 PATH、`rustc -Vv` 的 host、Xcode 工具或 x64 開發環境。Windows 原生請選 MSVC。 |
| 缺少原生 npm 套件或 Vite 無法啟動 | 核對 Node 版本及 CPU。移除省略 optional 或 dev dependencies 的安裝設定，在目標平台重新 `npm ci`，勿直接複製其他平台的 `node_modules`。 |
| Rust 提示 lockfile 需要更新 | 確認三個 workspace 成員、`Cargo.lock` 與來源版本一致。保持 `--locked` 並查明差異。 |
| 找不到前端、圖示或 HELP 空白 | 確認 ZIP 含 README、兩套圖示與 `jury/`。執行 `npm run build` 及 HELP 測試。 |
| NSIS 找不到工具或下載失敗 | 查日誌第一個下載失敗的項目。原生 Windows 核對 Tauri 打包工具下載權限。交叉編譯另確認 `makensis` 與 `x86_64-w64-mingw32-gcc`。 |
| 出現找不到更新私鑰 | 確認是否誤跑正式發行腳本，改用主程式重建入口。不要索取原作者私鑰。 |
| 測試成功但找不到成品 | 核對最後一次 Tauri 輸出及 `CARGO_TARGET_DIR`。純 `npm run build` 只有網頁資產。 |
