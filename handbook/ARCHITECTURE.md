# 架構、資料與操作契約

[首頁](../README.md) · [重建](REBUILD.md) · [驗收](ACCEPTANCE.md)

## 重建時要保留的邊界

| 部分 | 啟動與設定 | 建置結果 |
| --- | --- | --- |
| 相簿主程式 | [React](../src/main.tsx)、[Rust](../src-tauri/src/main.rs)、[Tauri](../src-tauri/tauri.conf.json) | `dist/` 嵌入 `album-index`，以 `tzKflickrmanager` 封裝 |
| 本機評審 | [React](../jury/src/main.tsx)、[Rust](../jury/src-tauri/src/main.rs)、[Tauri](../jury/src-tauri/tauri.conf.json) | `jury/dist/` 嵌入 `frame-jury`，獨立封裝為 Frame Jury |
| Flickr 核心 | [Rust 函式庫](../flickr-core/src/lib.rs)與[依賴](../flickr-core/Cargo.toml) | 由主程式引用，無獨立安裝包 |
| 建置與驗收 | [npm 指令](../package.json)、[工作區](../Cargo.toml)、[重建腳本](../scripts/rebuild.mjs) | 一份 npm 鎖定檔與一份 Cargo 鎖定檔，測試涵蓋三個 Rust 成員 |

`npm run build` 先檢查兩套 TypeScript，再產生兩套前端。[語系檔](../src/messages.json) 集中管理介面、原生視窗、授權頁及兩種語言的 HELP。程式啟動時讀取系統顯示語言，先決定語系再載入視窗。修改 HELP 後用 `node scripts/help.mjs` 更新 README 中文說明。技術錯誤先依原文判斷，未知錯誤保留原文。兩個桌面程式各讀自己的 Tauri 設定，分別維護產品識別、權限、圖示及版本。重建相簿管理不需啟動模型或評審服務。

## 從哪裡讀程式

兩個桌面程式共用 npm 相依套件和部分 React 元件，分別執行 Tauri 程序。[Cargo workspace](../Cargo.toml) 包含三個成員。`album-index` 是主程式的 Rust 套件名，對外的執行檔名稱為 `tzKflickrmanager`，請保留兩者的對應。

```mermaid
flowchart TD
  entry["src/entry.ts"] --> ui
  entry --> quick["隨手上傳區"]
  quick <-->|清單版本與操作| ui
  ui["Flickr 工作區 · src/main.tsx"] --> view["共用瀏覽介面 · src/studio.tsx"]
  ui --> idx["圖庫、快取、批次與核實"]
  idx --> db["IndexedDB / localStorage"]
  idx -->|invoke / Channel| app["album-index · src-tauri"]
  app --> core["flickr-core"]
  core --> remote["Flickr API 與媒體服務"]
  core --> local["系統憑證庫、用量及待刪除紀錄"]
  app --> update["GitHub Releases 更新"]
  jury["Frame Jury · jury/src/main.tsx"] --> view
  jury -->|invoke| jr["frame-jury · jury/src-tauri"]
  jr --> files["本機影像、進度與匯出"]
  jr --> model["本機模型或使用者確認的付費評審"]
```

| 要改的功能 | 第一個入口 | 下一步追蹤 |
| --- | --- | --- |
| 狀態列、視窗連動與唯讀 | [狀態列](../src-tauri/src/tray.rs)、[共用清單](../src/useQuickLink.ts) | [視窗位置](../src/quickFrame.ts)、[小視窗介面](../src/quickPanel.tsx)、[工作視窗](../src/upload.tsx) |
| 批次上傳與下載 | [上傳](../src/upload.tsx)、[下載](../src/download.tsx)、[共用佇列](../src/transferQueue.ts) | [上傳來源](../src-tauri/src/upload.rs)、[下載目的地](../src-tauri/src/download.rs)、[檔案完整性](../flickr-core/src/download/validate.rs) |
| 瀏覽、搜尋、比較與選取 | [Studio](../src/studio.tsx)、[主工作區](../src/main.tsx) | `browser.ts`、`filters.ts`、`compare.tsx`、`basket.ts`、[膠片區](../src/batchStrip.tsx)、[批次命令](../src/batchActions.tsx)、`photoIndex.worker.ts` |
| 登入、權限、Flickr 命令 | [Rust 命令註冊](../src-tauri/src/main.rs) | [認證](../flickr-core/src/auth.rs)、[API](../flickr-core/src/lib.rs)、[用量](../flickr-core/src/quota.rs) |
| 縮圖、完整索引與每週工作 | [圖庫索引](../src/libraryIndex.ts)、[本機快取](../src/localCache.ts) | `useLibrary.ts`、`thumbnail.ts`、`retention.ts`、`membershipIndex.ts`、`weeklyJob.ts`、`weekly.ts` |
| 無相簿媒體 | [分類器](../flickr-core/src/unfiled.rs) | `unfiled_step` 命令、[分類測試](../flickr-core/src/unfiled/tests.rs) |
| 選片加入、解除、轉移 | [來源比對](../src/removal.ts)、[背景核實](../src/albumVerifier.ts) | `apply_batch`、`add_selection`、`check_members`、`albumChecks.ts`、`membershipPages.ts` |
| 相簿排列 | [本機排序偏好](../src/albumOrder.ts)、[預覽與確認](../src/albumOrderDialog.tsx)、[命令](../src-tauri/src/album_admin.rs) | [核對與送出完整順序](../flickr-core/src/album_order.rs) |
| 相簿本身的更名、刪除 | [介面操作](../src/albumAdmin.ts)、[命令](../src-tauri/src/album_admin.rs) | [相簿預覽與執行](../flickr-core/src/album_admin.rs) |
| 個別媒體、EXIF 與原檔 | [編輯器](../src/photoEditor.tsx) | [編輯與刪除](../flickr-core/src/edits.rs)、[ExifTool](../flickr-core/src/metadata.rs) |
| 待刪除與復原 | [介面](../src/trash.tsx) → [命令](../src-tauri/src/trash.rs) | [本機紀錄、復原與每日清理](../flickr-core/src/trash.rs) |
| 說明與更新 | [HELP](../src/helpDialog.tsx)、[更新介面](../src/updates.tsx) | `src/messages.json`、`src/i18n.ts`、`src/help.ts`、[更新驗證](../src-tauri/src/updates.rs)、[Tauri 設定](../src-tauri/tauri.conf.json) |
| 本機評審與付費複評 | [Frame Jury](../jury/src/main.tsx) → [命令](../jury/src-tauri/src/main.rs) | [掃描、評審、匯出](../jury/src-tauri/src/lib.rs)、[模型](../jury/src-tauri/src/cloud.rs)、[進度](../jury/src-tauri/src/progress.rs) |

## 隨手上傳區與工作視窗

[視窗入口](../src/entry.ts) 分開載入[隨手上傳區](../src/quickPanel.tsx)和主程式。小視窗由[狀態列](../src-tauri/src/tray.rs)控制顯示，使用[獨立視窗權限](../src-tauri/capabilities/quick.json)。macOS 透明背景需要 Tauri 的 `macos-private-api` 與 `macOSPrivateApi`。本機只記住視窗位置、尺寸與鎖定狀態，清單限本次連線。

恢復工作視窗時，狀態列只記住程式自動隱藏的小視窗。下次最小化時再顯示，手動關閉則取消這項記錄。兩處「唯讀」都切換同一個清單狀態，不能藉此提高 Flickr 授權。

兩個視窗共用[主程式的上傳清單](../src/upload.tsx)。小視窗透過[事件](../src/useQuickLink.ts)接收顯示資料、送出帶有清單版本的操作。過期指令不得套用到新檔案或其他帳號。兩個視窗拖入的檔案都由 [Rust](../src-tauri/src/upload.rs) 接收，一次性編號只能由工作視窗取用。拖出只移除清單中的項目。兩處「開始上傳」都使用同一組[四個工作執行緒](../src/transferQueue.ts)，不能另起第二批。Rust 在送出前檢查帳號、權限、檔案版本與是否已送出。

## 膠片排序與幻燈片

- [膠片區](../src/batchStrip.tsx)用指標座標和捲動位置求出零起算的落點。[選片](../src/basket.ts)調整 Map 順序，保留選片身分和來源。一般與待刪除的作業區各自排序。
- [設定與播放](../src/slideshow.tsx)共用[尺寸、換頁與下載佇列](../src/slides.ts)。開始時固定當前作業區的順序，主視窗保留對話框，獨立視窗處理快捷鍵。`rounds` 為含首輪的總輪數，0 表示無限循環。計時器、手動前進與影片略過共用換張邏輯，跨輪沿用同一份播放清單與原檔預載佇列。視窗結束後解除主畫面鎖定。
- [播放命令](../src-tauri/src/slideshow.rs)以目前帳號和已載入的 ID 授權展示，待刪除項目只授予展示讀取。預載最多兩筆，略過影片。原檔來源限定 Flickr 回傳的照片，查詢計入共用用量。網路傳輸在圖庫鎖外的背景執行緒進行，只有目前照片讀回前端。
- [展示快取](../flickr-core/src/slides.rs)以帳號、照片 ID 和縮圖網址的摘要作檔名。完整下載後才提交，90 天後失效，下次展示原檔時清理。登出不移除。EXIF、AI 原檔核對及刪除驗證均不讀取展示快取。

## 一次整理如何完成

1. **連線**　WebView 發出 `login`。Rust 透過臨時回環網址與瀏覽器完成授權。首次設定的 API 金鑰對由原生憑證庫保存，OAuth 授權只屬於當次連線。取得帳號識別後才讀對應的快取。唯讀、編輯、可刪除三種權限對應不同操作。`login` 回傳 `{albums, gap}`。兩次分頁取得相同、非空、無重複的原始 ID 集合且總數穩定但不符時，`gap` 記錄 `reported` 與 `received`。僅開放瀏覽，禁止用這份清單取代完整目錄或推論相簿不存在。Rust 的 `Library::api` 阻擋管理命令，只有指定讀取流程可用 `reader`。30 秒後安排一次清單核對。`refresh` 仍嚴格檢查完整性，成功後才恢復管理、週快取和無相簿媒體判斷。復原連線只呼叫待刪除的 `list`，避免延遲執行每日清理。
2. **讀取**　`photos` 載入分頁，`reload_day` 處理拍攝日。超過 500 筆自動依拍攝日分群，500 筆以下預設不分群並可在工作區切換。兩者都涵蓋照片和影片，沿用當前索引與作業區。縮圖與影片封面走預覽流程，影片播放導向 Flickr。`Library` 只承認這次連線載入或由作業區保留的 ID。`work` 透過 `spawn_blocking` 取得共享狀態鎖。處理縮圖和索引的平行工作不代表可任意平行重送寫入。
3. **選片**　以 Flickr ID 去重。檢視、勾選、星等及待複核分開管理。切換日期或相簿保留膠片作業區，桃紅框是照片、藍框是影片。一般作業區與待刪除的選片分開。每次選入帶有本機識別，重新載入時沿用，移出後再選入則更換。相簿操作完成時，清空詢問只涵蓋操作開始時至今仍選取的項目。原操作和後續唯讀核實共用一次完成通知，未送出、未核實或已被取代的操作不得提出清空詢問。解除來源候選取選片歸屬聯集，確認畫面列出符合與不符合筆數。
4. **寫入**　`apply_batch` 檢查帳號、目標、來源及選片。加入時可用快取估算重複數，只能依即時讀到的目標 ID 略過寫入。轉移時先加入並核實整批已在目標，再解除相符來源。確認目標時只重試讀取，保留原操作。若末頁累計值超過舊總數，僅在分頁穩定、無重複且全部選片 ID 都出現時接受目標歸屬。此例外不適用於來源檢查。單純解除時只送出已核對的交集，其餘留在作業區。新增相簿需封面，本機空相簿待首次放入媒體才建立遠端相簿。
5. **核實與同步**　將確認成功、已送出待查、未送出分開處理。背景核實按受影響項目查詢，目標必須有正面證據。只解除時，不能因歸屬清單少了一個 ID 就斷定成功。分頁不完整、拒絕存取及查無相簿需保留不確定狀態。背景核實最多三輪，分頁不符時延長等待，額外分頁重查限制為 30 次。持續不符的小批次可改查逐筆歸屬，單純解除的自動逐筆補查合計最多 100 次。重查只讀取，不能重播原寫入。核實後只刷新受影響的群組、歸屬與索引。
6. **錯誤處理**　[問題提示](../src/problem.tsx) 與 [狀態燈](../src/signals.ts) 區分下一步、技術原因和是否仍在執行。停止核實不會撤銷已送達 Flickr 的變更。手動完整重建保留為資料不一致時的修復入口。

## 背景進度如何回報

[本機執行緒](../src/photoIndex.worker.ts) 將各分區的工作量傳給協調執行緒，再依序送回 [工作池](../src/usePhotoView.ts)。進度訊息不會完成查詢或延長逾時。底列透過 [進度狀態](../src/workerProgress.ts) 訂閱更新，依畫面更新頻率合併通知。[背景工作明細](../src/background.tsx) 另讀取相簿核實、索引同步與每週快取的既有狀態。核實紀錄不保留重試函式，關閉提示不影響核實。不要為顯示進度額外輪詢 Flickr。

## 索引與 API 成本

| 資料 | 生命週期與重建原則 |
| --- | --- |
| 記憶體中的檢視 | 同一連線保存完整圖庫最多 100,000 筆，其他檢視合計最多 25,000 筆、五個檢視。大型圖庫超過兩分鐘再切回時先比對相簿清單、總數及首頁 ID。後頁若等量替換，首頁可能無法發現變化。 |
| 磁碟快取 | WebView 的 `tzk-photo-cache` 按帳號分隔。縮圖與基本清單 90 天，照片資訊 24 小時，歸屬 7 天。有效期限和升級規則見 [retention.ts](../src/retention.ts)。`localStorage` 另存空相簿草稿、快取代次和更新偏好。 |
| 每週重建 | 以本地週一為界，本週首次啟動並連線時執行，可從中斷處接續。沿用已完整讀取的圖庫或相簿。「無相簿媒體」只採用 getNotInSet 清單，另排除所有「自動上傳」成員。 |
| REST 用量 | `quota.rs` 在送出前預留，每小時滾動上限 3,000 次，相鄰預留至少 1,050 毫秒。每週工作達 2,800 次會讓出額度。這是本機計數，其他裝置的用量需另計。縮圖傳輸另行觀察。 |

## 不可由快取重建的資料

- 排列相簿使用 [getList](https://www.flickr.com/services/api/flickr.photosets.getList.html) 原始順序及 `date_create`。本機顯示偏好按帳號分開。寫入前檢查權限、帳號、載入的 ID 和標題，再讀取完整目錄。保留專用待刪除相簿的原始位置，只向 [orderSets](https://www.flickr.com/services/api/flickr.photosets.orderSets.html) 送出一次全量清單，最多讀回三次。純排序不重建照片索引。
- macOS 的 `~/Library/Application Support/tzKflickrmanager/`、Windows 的 `%LOCALAPPDATA%\tzKflickrmanager\` 含 `usage.json` 及 `trash/`。待刪除紀錄用帳號衍生檔名、鎖檔、移入時間、原相簿、版本、個別識別與清理批次。同一電腦的開發版和正式版可能共用這些資源。**清除建置快取時不得刪除這些狀態。**
- [Flickr 待刪除相簿](../flickr-core/src/trash/physical.rs) 以帳號、相簿 ID、標題及程式識別核對實體相簿。一般目錄排除專用相簿。移入後讀回歸屬，復原先補齊再解除。清單需讀完所有分頁，永久刪除再查歸屬、批次和版本。相簿說明只存程式識別、日期、批次識別。每日最多 50 筆，讀回其他批次就停止。Flickr 不提供此處所需的跨機交易鎖，請錯開清理時間。
- 本機 trash/flickr-v1 保存版本、移入或首次讀取時間、已核對的原相簿及當日選片。首次讀到的外部項目最快隔天才清理。舊版本機清單需明確確認才匯入。
- Frame Jury 從本機檔案建立清單，挑片進度在其本機資料目錄，依來源資料夾識別。付費流程先估價與確認，使用原檔。兩套程式不共用 Flickr 授權、付費金鑰或照片清單。交接僅需原始碼及測試資料，勿附帶任何一套程式的實際使用者資料。
