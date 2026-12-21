# tzKflickrmanager

[下載 macOS 與 Windows 安裝包](https://kisaraki.github.io/kosmostoolkit-flickrmanager-tzk/) · [GitHub Releases](https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/latest)

以 Rust、Tauri 2 與 React 開發的 Flickr 相片管理程式。可依日期篩選、跨相簿選片、批次管理照片及核對雲端狀態。請使用自己的 Flickr API 金鑰，先用唯讀功能確認帳號。

## 安裝與升級

請先退出舊版，並將照片與工作進度另行備份。首版支援以下平台。

| 平台 | 安裝檔 | 安裝位置 |
|---|---|---|
| macOS 11 以上，Apple Silicon | [下載 PKG](https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/latest/download/tzKflickrmanager-macOS-arm64.pkg) | `~/Applications/FlickrManager` |
| Windows 10 或 11，x64 | [下載 EXE](https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/latest/download/tzKflickrmanager-Windows-x64-setup.exe) | `%LOCALAPPDATA%\tzKflickrmanager` |

- macOS 的安裝包限目前使用者。安裝後會辨識「~/Applications/FlickrManager」或「~/Applications」內的 Personal Album Index 0.1.x，核對識別碼與執行檔後將舊程式移至 `~/Library/Application Support/tzKflickrmanager/Previous` 停用備存。
- Windows 使用 NSIS 安裝程式與 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)。舊可攜版請把安裝包放在 Personal Album Index.exe 旁邊再執行。也會檢查安裝包旁的 Windows-x64 子目錄、安裝目錄及本機 AppData 的 FlickrManager 和 Personal Album Index 目錄。只移除符合舊產品資訊的 0.1.x 執行檔，保留共用 DLL 和其他檔案。
- 其他自訂路徑不會掃描。既有 tzKflickrmanager 由平台安裝程式原地升級。保留系統憑證庫的 Flickr 金鑰。OAuth 授權仍需在瀏覽器完成。
- macOS 程式採本機 ad-hoc 簽章，PKG 沒有 Developer ID 簽章或 Apple 公證。Windows EXE 沒有 Authenticode 簽章。系統可能阻擋安裝。請核對 GitHub Releases 的 SHA256SUMS.txt 和下載來源，勿停用系統安全防護。
- 按上方「更新」可查詢版本或手動安裝。預設啟動時通知，另可選僅手動或下次啟動自動下載、安裝及重新啟動。連線中請先記下選取內容並登出。更新從 GitHub Releases 取得，須通過 Tauri 簽章、平台、版本與來源檢查。
- 倉庫另含獨立的 Frame Jury 本機評審原始碼。上述安裝包只安裝 tzKflickrmanager。Frame Jury 獨立建置與使用，兩個程式不交換相片或帳號資料。

## 瀏覽與選片

兩個程式共用深色工作區。左欄可依相簿、資料夾和日期縮小範圍，中央可選縮圖、清單或單張，右欄顯示目前照片的資料，Flickr 的底部是膠片批次作業區，Frame Jury 的底部膠卷列可快速換圖。右上角可獨立收合面板與膠卷列。縮圖大小用瀏覽區下方的滑桿調整。

| 操作 | 效果 |
| --- | --- |
| 單擊、雙擊 | Flickr 單擊加入或移出作業區，Frame Jury 單選。雙擊切換單張檢視 |
| ⌘／Ctrl 點擊、縮圖勾選框 | 個別加入或取消選取 |
| Shift 點擊、Shift 加方向鍵 | 連續選取，支援跨頁 |
| ⌘／Ctrl + A、⌘／Ctrl + I | 全選篩選結果、反向選取 |
| 方向鍵、Home、End、Page Up、Page Down | 移動焦點和翻頁。單張檢視換圖保留既有選取 |
| Enter、Esc、空白鍵 | 切換單張、返回或清除選取、切換目前照片的選取 |
| G、E、F | 格狀瀏覽、單張預覽、專注檢視 |
| C、X | 進出雙張比較、交換左右照片 |
| ＋、－ | 放大或縮小預覽，雙張比較時同步調整 |
| 1 至 5、0 | 指定或清除星等，Flickr 套用至整個作業區 |
| ⌘／Ctrl + S | 在 Frame Jury 開啟挑片進度設定，啟用後可立即儲存 |
| 右鍵、問號鍵 | 目前照片的快捷選單、鍵盤說明 |

手動星等用於排序與篩選，不會寫回照片或 Flickr，也不計入 AI 評分。tzKflickrmanager 重新連線或退出後會清除星等。Frame Jury 可依資料夾選擇儲存。調整搜尋、排序或篩選後，請重新核對選取張數。沒有個別選取時，Frame Jury 會評審符合條件的所有照片。單張檢視仍使用縮圖，本機最高長邊 1,024 px，Flickr 使用既有小圖。右欄的 RGB 直方圖來自本機縮圖，只供參考。

### 快速篩選與待複核

- 在縮圖上點旗標，或按 `P` 標記待複核，Flickr 套用至整個作業區，Frame Jury 套用至目前照片，再按一次取消。這和勾選、星等是三個獨立的狀態。Flickr 的旗標只在這次連線有效。Frame Jury 開啟自動儲存後會保留旗標及選片時的快速篩選條件。
- 點上方「已選」或「待複核」縮小範圍。再次點選或在格狀瀏覽按 Esc 即可回到原範圍。只看已選時，單擊瀏覽，按空白鍵或取消勾選可移出。Flickr 切換快速篩選時保留作業區。Frame Jury 僅保留仍在範圍內的勾選，請核對底部送評張數。
- Frame Jury 的「未評分」只列出兩輪都沒有分數的照片。只有本機評語時，選「開始本機評審」後可追加尚未評分的照片，再一起排名。選「取代」則會重做這批評審。已經有付費評語時不提供追加。
- 評審結果可以依精選、潛力、未入選、最低分數和待複核旗標篩選，也能搜尋檔名、暫題、評語和建議。名次與類別沿用完整排名。按「回完整排名以匯出或複評」再操作，送出的範圍依精選、潛力名額決定。

### 儲存挑片進度與繼續本機評審

1. 在 Frame Jury 開啟本機相片資料夾，按 `⌘S`（Windows 為 `Ctrl+S`）或點左側「挑片進度」，再選「儲存並開啟自動儲存」。新資料夾預設關閉。啟用後每次更改勾選、星等、排序、篩選條件或名額，以及取得每一張有效評分時，程式都會更新進度。請等左欄顯示綠色「已儲存」再退出。
2. 本機評審時點「本張完成後停止」。下次用同一台電腦開啟**相同路徑的根資料夾**即可復原。從「評審結果」查看已存的暫題、分項分數及評語。若使用過付費複評，可切換初選和複評。
3. 點「繼續本機評審…」核對待評檔名及來源。清單只含上批尚未取得有效分數的照片，包含失敗項目。更改目前選取或新增照片不會改變這份清單。續評完成後會將新舊結果一起排名。**付費評審不會自動續傳或重試**，重新開啟資料夾後一律回到本機模式，來源和付費授權都需重新確認。
4. 每個根資料夾只保留最新進度。若另選「取代」或由選片畫面開始新一批付費評審，在取得首筆有效結果後會取代舊評語及待評清單。從本機結果啟動付費複評時保留初選評語。要長期保留入選作品，請先匯出。若要停止保存，可在「挑片進度」點「關閉並清除…」並確認。只會刪除該資料夾的進度，當前畫面與原檔都保留。

進度檔採本機明文 JSON，包含條件、子資料夾名稱、搜尋字詞與評語，沒有相片內容、縮圖、API Key、預算或送評授權。macOS 位置為 `~/Library/Application Support/local.framejury.studio/progress/`，Windows 在 `%LOCALAPPDATA%\local.framejury.studio\progress\`。開發版另用 `.dev` 目錄。資料夾與各檔案的路徑以雜湊識別，照片同時核對檔案大小及修改時間。這不會逐位元比對原檔。移動、重新命名、變更或無法讀取的照片會略過並提示。若原先選取全數失效，請先確認目前範圍再開始新一批評審。

若進度損壞、超過 64 MiB 或其他視窗已更新，程式會顯示警告並保留磁碟上的版本。請先匯出目前視窗的重要結果，再重新開啟資料夾核對。

### 雙張比較

1. 選兩張後按 C 或點「比較」。可跨頁選取，A 為畫面順序較前的照片，B 為候選照。若只選一張，程式會配對目前焦點或相鄰照片。沒有勾選也能從目前照片開始比較。
2. 左側固定參考 A。按左右方向鍵、按候選照上方的箭頭，可更換 B，Frame Jury 也可以點膠卷列換圖。按 X 交換 A 和 B。按 F 可收起兩側面板，放大後在任一照片上拖曳可同步移動畫面。按重設回到符合視窗。
3. 「保留 A」只會勾選 A 並取消 B 的勾選，「保留 B」則相反。其餘照片的勾選不變。此操作不會刪檔、寫回 Flickr 或開始評審。在評審結果中可對照兩張分數，但不能在比較畫面改動評審排名。
4. 點「比較」或按 C 返回瀏覽。若啟用專注檢視，Esc 會先離開專注檢視，再按一次可回到瀏覽。比較只使用縮圖，精細對焦仍需另行查閱原檔。

## 拍攝日期分群與局部同步

相簿超過 500 張照片就會依 Flickr 記錄的拍攝日分群，適用於實體相簿和「待處理照片」。500 張以下維持原本的瀏覽方式。相簿門檻按照片張數計算，影片另計。缺少有效日期者歸入「日期不詳」。使用分群選單或前後箭頭換日。要一次選取多天，請選「全部日期 · 跨日選取」。

- 「所有照片」和實體相簿首次讀完第一頁即可選片，其餘分頁自動在背景讀取。重建時保留現有清單，讀取完整後才更新。可暫停、繼續，或直接切換相簿。虛擬相簿首次須完成歸屬核對才顯示。
- 同一次連線內，最近五個檢視合計最多快取 25,000 張的索引。兩分鐘內切回有效快取可直接使用。快取只存於記憶體，登出時清除。相簿歸屬變動及刪除會使快取失效。
- 短時間內的變更合併讀回，完成寫入核實即顯示結果。開啟編輯或確認視窗時，背景工作會在目前的讀取結束後讓出。最近一小時用量達 2,900 次時，背景工作每分鐘重新檢查可用額度。遇到 Flickr HTTP 429 會停止並提示。
- 新增相簿、加入、解除、轉移、更名、刪除和替換原檔後，自動讀回相簿清單及相關資料。原相簿仍存在時保留當前瀏覽位置。跨日操作核對涉及的各日。拍攝日期變動時核對原日期及新日期。每次變更後都不會自動重送寫入。
- 「同步此群」使用 [Flickr 拍攝日期查詢](https://www.flickr.com/services/api/flickr.photos.search.html) 重新載入該日已建立索引的相片資料。跨日檢視下預設核對當前頁包含的日期。日期不詳的實體相簿群組會透過相簿清單確認。同步不下載原檔，原檔編輯另計。
- 視窗回到前景且資料超過兩分鐘，或視窗可見時每五分鐘，程式會檢查同步狀態。偵測到相簿張數不符、分頁重複或查詢缺漏時會自動重建。若其他裝置更換相同張數的照片，局部查詢可能未立即發現，可按「完整重建索引」。日期查詢不會把其他相簿的相片加進來，也不會因搜尋暫時找不到就刪掉本機紀錄。重建後請核對作業區內容，完整虛擬相簿核對可能需要大量 API 請求。
- 若批次中斷，程式優先查詢受影響的照片，最多自動逐張核對 20 張，未核實會提示。手動星等、旗標、篩選和只儲存本機的 EXIF 副本都不會寫回 Flickr。

## 膠片批次作業區

- 單擊照片加入，再次點選即可移出。選取項目以 Flickr 桃紅色標示。同一張照片跨相簿只收一次，記錄第一次選取時的來源。切換相簿、日期、分頁和篩選會保留其他選片。全選和反選只影響目前篩選範圍。
- 下方按加入順序顯示縮圖。點縮圖預覽來源與照片 ID，按 × 移出一張，按「清空」移出全部。這兩種操作都保留 Flickr 照片。作業區只保留至登出或結束程式。
- 照片更名、刪除、EXIF、星等、旗標及相簿歸屬操作都以作業區為範圍，包含目前畫面以外的選片。需要單張操作時只保留該張。轉移會先核實目標，再依各張的來源解除，保留其他相簿歸屬。來自「所有照片」或「待處理照片」的選片，若無法判定來源，請指定共同來源。來源核對失敗時停止寫入。

## 在「我的相簿」按右鍵

對「我的相簿」標題或實體相簿按右鍵，選擇「新增空相簿」。[Flickr 要求相簿至少有一張照片](https://www.flickrhelp.com/hc/en-us/articles/4404058555028-Create-delete-or-edit-an-album-on-Flickr)，因此空相簿的名稱先依帳號儲存在這台電腦，標示為「本機 · 0 張」。可在本機更名或移除。選好照片後，開啟空相簿，加入作業區照片、選擇封面並確認，才會在 Flickr 建立相簿。

對左側的實體相簿按右鍵，或在 Mac 上按住 Control 點選。操作對象以選單中的名稱與相簿 ID 為準，不受目前開啟的相簿、拍攝日或勾選範圍影響。「所有照片」及「待處理照片」沒有這個選單。

- **相簿更名** 需要「編輯與管理」或「管理與刪除」權限。程式會核對擁有者及舊名稱，保留原說明，並在[更名](https://www.flickr.com/services/api/flickr.photosets.editMeta.html)後讀回核對。
- **僅移除相簿** 是預設選項。這會[移除相簿](https://www.flickr.com/services/api/flickr.photosets.delete.html)，保留 Flickr 圖庫和其他相簿中的照片及影片。
- **同時刪除照片** 需要「管理與刪除」權限。先按「核對照片清單」查看本批照片、ID 和其他受影響的相簿。依提示輸入確認文字，再按永久刪除。[永久刪除照片](https://www.flickr.com/services/api/flickr.photos.delete.html)會一併移除圖庫與其他相簿中的同一張照片，無法復原。影片會保留在 Flickr 圖庫。
- 只讀取清單、歸屬與版本資料。每張預覽約 2 次 API 查詢，確認後約 4 次請求，另計相簿分頁、核實重讀及同步。依本機每小時 3,000 次限制計算當批張數，若需分批會先顯示實際範圍。最後一批完成前保留相簿，之後需重新核對並確認剩餘照片。
- 相簿或照片的核對資料有變動、連線中斷或按「停止後續處理」時，程式會停止後續作業。已完成的刪除無法復原，未核實的操作不會自動重送。刪除正在瀏覽的相簿後會回到「所有照片」。

## 轉移與核實提示

- 轉移時先加入目標並核實，再解除來源並核實。「收合進度」會保留簡短的作業狀態，按「顯示進度」可展開，不會中斷操作。
- 成功提示會在 5 秒後關閉。若 Flickr 回應不明確，程式會依相簿 ID 查詢目前歸屬。仍有差異時會顯示核實張數與原因，可按「再次核對」或關閉提示。關閉前若要查看個別照片，可用「核對同步」查詢，關閉視窗後會套用該張的結果。
- 每輪最多查詢 20 張待確認照片，每張使用 1 至 2 次 Flickr API 請求，另計相簿與畫面重新載入。再次核對只讀取資料。關閉提示或切換相簿後，若要再查，請用「核對同步」輸入照片 ID。

## 核對手機與桌面的 Flickr 顯示

- 連線後，選取一張照片，按上方「核對同步」。照片已從桌面消失時，可以直接輸入 Flickr 數字 ID、完整網址，或貼上手機分享的 [flic.kr/p/ 短網址](https://www.flickr.com/services/api/misc.urls.html)。程式只解析照片 ID，並用目前的 Flickr 帳號查詢 1 至 2 次。每次查詢都只讀取資料，不會重新執行先前的操作。
- 請核對同一個 Flickr 帳號和照片 ID。對照查詢時間、桌面標題與拍攝時間、Flickr 的[照片資料](https://www.flickr.com/services/api/flickr.photos.getInfo.html)及相簿 ID。相簿名稱使用目前清單。若清單過舊，請先記下選取內容再重新整理。Flickr 單獨回覆查無照片，不足以證明刪除成功。
- 刪除前核對擁有者及版本，Flickr 接受後再查照片 ID。更名核對新標題，替換核對 Flickr 回傳的原檔版本。每次寫入後最多讀回三次。原檔版本核對不代表手機已更新縮圖或每個 EXIF 欄位。出現「尚未核實」或連線中斷時，請先查詢，避免重送。
- 相簿變更會比較逐張歸屬查詢及分頁核對成員 ID 的成本，優先採用請求較少的方式。轉移先核實所有目標照片，再解除來源並查驗來源。若解除最後一張後相簿消失，可能無法讀回原相簿，請核對個別照片歸屬。從相簿解除的照片仍在圖庫中。[Flickr 刪除說明](https://www.flickrhelp.com/hc/en-us/articles/4404058338708-How-to-delete-photos-or-videos)
- 左欄顯示照片張數。相簿摘要在資料齊全時分列照片及影片。分頁載入的照片數會受已讀頁數影響。「待處理照片」是桌面版自行彙整的清單，不會在手機建立實體相簿。

## 管理 Flickr

1. 先選「唯讀連線」。首次使用時在預設瀏覽器的 127.0.0.1 臨時頁面輸入 [自己的應用程式 Key 與 Secret](https://www.flickr.com/services/apps/by/me)，接著到 Flickr 官方網站授權。帳號密碼只在 Flickr 官方網站輸入。此流程限時 7 分鐘，不要把憑證貼到聊天或存進專案。
2. 連線後在左側搜尋相簿名稱，或選「所有照片」。拍攝時間使用 Flickr 記錄的相機時間，上傳時間換算為本機時間。起訖都包含所選分鐘。日期條件只作用到已載入的相片。若需跨完整圖庫，先按「全部載入」。每個 API 分頁最多 500 筆，影片跳過不選，畫面每頁 40 張，僅請求小尺寸縮圖。
3. 寫入前請先用「編輯照片與相簿」連線，或從上方權限選單改為「編輯與管理」。同一帳號切換權限時保留選取。切換相簿或日期條件會保留作業區。可逐張選、全選已載入範圍或依日期縮小範圍，再指定現有相簿。若從「所有照片」解除或轉移，程式會先核對來源，發現有照片不在指定相簿時停止。
4. 預覽來源、目標與請求估計，確認後才寫入。每批最多 2,900 張。轉移會先加入所有相片，再解除來源。解除只更動歸屬，保留 Flickr 上的照片。多次 API 呼叫可能部分成功，遇錯請先重新整理再決定是否重做。
5. 桌面版首次驗證成功後，API Key 與 Secret 一起存入 macOS 鑰匙圈或 Windows 認證管理員。重新連線不需重填金鑰，仍會前往 Flickr 授權。OAuth 權杖只存在本次連線。上方「金鑰管理」可設定、變更或移除金鑰。新金鑰驗證成功後才會覆蓋舊金鑰。移除會中斷連線，並清除未儲存的選取和星等。只要中斷連線可按左下角登出按鈕。
6. 選取至少一張照片，在右欄按「新增相簿」，輸入名稱、選填說明並指定封面。預覽確認後，會先用封面[建立相簿](https://www.flickr.com/services/api/flickr.photosets.create.html)，再加入其餘已選照片，保留原有歸屬。遇錯請先檢查是否已建立相簿或加入部分照片。

### 右鍵管理照片

縮圖、清單、單張與比較支援右鍵選單。也可以使用右側導覽或膠片批次作業區的按鈕。執行前請核對整個作業區的張數與照片 ID。

- 「照片更名」或 F2 會[變更 Flickr 標題](https://www.flickr.com/services/api/flickr.photos.setMeta.html)，保留檔名與說明。多張時依作業區順序在名稱後加流水號。
- 「刪除照片」、Delete 或 macOS 的 ⌘ 退格會開啟確認視窗。[永久刪除](https://www.flickr.com/services/api/flickr.photos.delete.html)需要「管理與刪除」權限，並須依畫面輸入確認文字。若只想變更相簿歸屬，請使用「解除相簿」。
- 「修改 EXIF」依作業區順序逐張開啟，可略過照片，替換前逐張確認。供 JPEG 和 PNG 原檔使用，單檔最多 200 MiB。macOS 可用 `brew install exiftool`，Windows 請將 [ExifTool](https://exiftool.org/) 的 exiftool.exe 連同配套檔案安裝在 PATH 內。程式包不含 ExifTool。
- 按「下載原檔以編輯」才下載檔案，可修改拍攝時間、作者、版權、影像說明、廠牌、機型、鏡頭、ISO、光圈、曝光時間和焦距。清空欄位會移除對應的 EXIF 標籤，其他嵌入資料如 XMP 和 GPS 可能仍存在。
- 唯讀模式可將原檔和修改版存至系統圖片資料夾下的 FlickrManager 獨立子目錄，檔名分別為 original 和 edited，副檔名沿用格式。每次檢查修改後的影像資料和已寫入欄位。要[替換 Flickr 原檔](https://www.flickr.com/services/api/replace.api.html)，須持有編輯權限並另外輸入確認文字。替換會上傳整張照片，可能改變直接圖片網址。Flickr 顯示的拍攝時間可能不同於 EXIF。若連線中斷，請先檢查 Flickr 狀態再操作。

依 [Flickr 開發指南](https://www.flickr.com/services/developer/api/)，每把金鑰全部使用者合計宜低於每小時 3,600 次。程式以本次啟動起最近 60 分鐘最多 3,000 次 REST 請求、相隔至少 1.05 秒限制，遇到 HTTP 429 停止，批次寫入前再檢查額度。計數不含其他程式、重啟前的請求、OAuth 交換及圖片傳輸。[申請金鑰需 Pro](https://www.flickrhelp.com/hc/en-us/articles/4404070036884-Flickr-API)。[API 條款第 6 節](https://www.flickr.com/help/terms/api)保留對特定商用及高用量收費的權利。目前未見公開的逐 token 或逐 GB 價目表。

### 待處理照片

連線後點左欄「所有照片」下的「待處理照片」。這是本機彙整的虛擬相簿，開啟時只讀取 Flickr，不會建立相簿或更改歸屬。相簿名稱會去除前後空白，按「自動上傳」完整名稱比對。同名相簿都視作自動上傳來源，不做部分字串比對。若找不到此名稱，仍會顯示完全沒有相簿的照片。

| 原有相簿 | 是否顯示 |
| --- | --- |
| 沒有相簿 | 顯示 |
| 僅「自動上傳」 | 顯示 |
| 「自動上傳」和任一其他相簿 | 不顯示 |
| 只有其他相簿 | 不顯示 |

Flickr 的 [getNotInSet](https://www.flickr.com/services/api/flickr.photos.getNotInSet.html) 清單可能包含「自動上傳」的照片。程式會用 [getPhotos](https://www.flickr.com/services/api/flickr.photosets.getPhotos.html) 讀取「自動上傳」的實際成員，從第一份清單扣除相同 ID，才計為「完全無相簿」。接著依候選張數和其他相簿頁數，選擇用 [getAllContexts](https://www.flickr.com/services/api/flickr.photos.getAllContexts.html) 核對每張候選照片所屬的相簿，或讀取其他相簿的成員 ID，排除另有相簿的照片。影片只用來驗證分頁完整性，兩類張數均只計照片。群組不計入相簿。兩類照片依 Flickr ID 去重，預設按上傳時間由新到舊顯示。

核對需要額外 API 請求，會沿用本機限流。可在讀取時暫停，保留目前視窗繼續核對。重新開啟可沿用近期快取。背景完整重建時會繼續顯示舊清單，若分頁變動會自動重試一次。上方分列兩類張數，右欄顯示單張相簿歸屬。管理模式能將照片加入實體相簿。解除或轉移時需指定實體來源相簿。

## Frame Jury 評審與匯出

[Flickr 申請金鑰頁](https://www.flickr.com/services/apps/create/apply/) 對 AI 與機器學習應用設有限制，未列明個人純推論例外。請使用獨立保存的相機檔案，勿匯入透過 Flickr 取得的圖片或縮圖。程式無法自動判定檔案來源，須自行確認來源與權利。結果只會匯出至本機相簿。

1. 選取資料夾，支援 JPEG、PNG、WebP。每個子資料夾可用相簿名稱搜尋，沒有 EXIF 拍攝時間的照片會採修改時間並標示星號。建議使用已下載完成的本機檔案，雲端同步磁碟可能為產生縮圖而下載原檔。
2. 依拍攝日期、相簿或手動點選縮圖決定範圍。沒有勾選照片時，整個篩選範圍都會送評。選擇新資料夾時需重新確認來源。清單以 320 px 內的縮圖瀏覽，本機模型接收長邊最多 640 px 的 JPEG，已套用方向並移除原 EXIF。付費模型使用完整原檔。製作縮圖仍須在本機讀取檔案。
3. 預設使用本機 Ollama 的 qwen3-vl:2b-instruct，僅呼叫 127.0.0.1。無模型服務時會提示，沒有自動切到付費模式。可在一張完成後停止。未啟用「挑片進度」時，結果只留在目前視窗，換資料夾、重新送評或離開前請先匯出。
4. 預設精選 20 張、潛力 10 張，可以分別調整。八項滿分依序為創意 20、構圖 15、光影 10、技術 10、主題 15、敘事 10、衝擊 10、情感 10。這是本工具的初選權重。點作品可看暫題、分項分數、理由與建議。縮圖難以判斷細部對焦、噪點與修圖痕跡，投稿前請再檢視原檔及該屆比賽規則。
5. 指定相簿名稱和目的資料夾。程式建立帶時間戳的資料夾，將入選檔案分至「01 精選」「02 潛力」，以名次、分數、暫題、原檔名排序，另存「評審說明.txt」及「frame-jury.json」。JSON 含原本機路徑，分享前請檢查。預設複製，只有勾選「移動入選原檔」才會在全部副本與報告建立後，再逐檔核對內容並移除通過核對的來源。此時操作原檔以保留畫質。

### 付費評審與原檔檢核

可以在選片頁切換「付費原檔 · OpenAI」，直接評審目前範圍。也可以先在本機初選，回到完整排名後按「原檔付費複評」，僅複評精選和潛力作品（預設最多 30 張）。初選和複評分別排序，可切換及匯出。直接送評的費用依實際送評總數計算，精選名額只影響匯出。

1. 每批選一個模型。選片頁和複評頁都可先選內建費率的模型。預設為 `gpt-5.4-mini`。在費用視窗仍可變更模型。只切換模型或看估價不會傳送照片。
2. 在程式的費用視窗輸入 OpenAI API Key 並按「載入帳號全部模型」，即可查詢 [OpenAI 模型清單](https://developers.openai.com/api/reference/resources/models/methods/list/)。這一步僅向 OpenAI 查詢模型 ID。清單包含未必支援照片評審的模型，帳號權限依專案而異。也可直接輸入模型 ID。每批需重新輸入 Key，不會寫入進度檔。
3. 其他模型必須支援 Responses API、圖片輸入和 JSON Schema 結構化輸出。請依 [OpenAI 計價](https://developers.openai.com/api/docs/pricing/) 確認每百萬輸入與輸出 tokens 的美元單價，選擇模型支援的影像細節模式。費率未填或預算不足時無法送出。選擇其他模型、修改金鑰、費率或預算後須重新同意。模型不相容、遇到限流或回應不完整時會停止，不會自動重試或切換模型。
4. 確認原檔清單、可能的傳輸量、模型和費用，勾選授權再按「確認付費傳送」。本機依模型估算影像區塊、指示和輸出 tokens，另外保留預算餘額。未確認影像計價細節的模型使用粗估，特別留意推理用量。實際費用依供應商帳單，失敗的請求也可能收費。本機預算不保證服務端費用上限。

所有付費模型逐張以 Base64 傳輸完整 JPEG、PNG 或 WebP 原檔，不重新壓縮或改送縮圖。API 的 `original` 或 `high` 控制服務端影像處理，仍可能縮小，請參考 [OpenAI 影像規格](https://developers.openai.com/api/docs/guides/images-vision/)。原檔可能包含人物、GPS 或相機序號。程式設定 store=false，請先確認有權傳送並接受供應商處理條款。編碼後每次請求上限 512 MB，Base64 約增加三分之一體積。檔案無法讀取、已變動或超過限制時會停止。尚不支援 NEF、CR3、ARW 等 RAW 檔案。

## 啟動 macOS 開發版

在 Finder 打開專案的 scripts 資料夾，雙擊「啟動開發.command」。已安裝相依套件的這台 Mac 可以直接使用。也可以在專案目錄執行 `./scripts/啟動開發.command`。兩扇視窗的標題會標示「開發版」。相簿管理與本機評審的 Vite 服務只在本機 1420 與 1421 埠提供，使用不同快取。介面變動會自動更新，Rust 程式碼變動會重新編譯。

啟動器沿用已在 127.0.0.1:11434 運行的 Ollama，或暫時啟動僅限本機的服務。啟動本身不登入 Flickr、不送出相片。開發版仍會連接真實服務，請在測試時留意寫入與付費確認。按 Control+C 可關閉這次啟動的程序。若從新目錄執行，先依下節安裝相依套件。

## 開發與重新打包

已使用 Homebrew 安裝 Rustup、MinGW-w64 與 Ollama。網頁介面使用 npm，Rust 相依版本由 Cargo.lock 固定。Mac 終端機請在專案根目錄執行以下指令。

```zsh
source scripts/dev-env.zsh
npm ci
npm test
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
npm run app:mac
zsh scripts/package-local.zsh
```

Mac 是主要開發平台。上方指令不依賴 Windows 工具鏈，將產生本機 ad-hoc 簽章的程式並更新 ~/Applications/FlickrManager。Rust 快取放在 ~/Library/Caches/FlickrManager。若要額外交叉編譯 Windows 可攜版，接著在同一個終端機執行以下指令。

```zsh
rustup target add x86_64-pc-windows-gnu
cargo build --release --locked --target x86_64-pc-windows-gnu -p album-index -p frame-jury --features tauri/custom-protocol
zsh scripts/package-local.zsh --with-windows
```

在已安裝 Rust MSVC、C++ Build Tools、WebView2 和 Node.js 的 Windows 主機上，解壓 FlickrManager-source.zip 後在專案根目錄執行 `pwsh -File scripts/build-windows.ps1` 可測試並建置 NSIS 安裝程式。Windows 使用原生 x86_64-pc-windows-msvc 工具鏈，不需 Homebrew 或 MinGW。公開安裝包由 scripts/release.zsh 建置。Mac 本機測試可用 ad-hoc 簽章。對外發行如需 Developer ID 簽章與公證或上架 App Store，請參考 [Apple Developer Program](https://developer.apple.com/programs/whats-included/) 和 [Tauri 簽署說明](https://v2.tauri.app/distribute/sign/macos/)。

本機連線檢查可用 `cargo run -p flickr-core --bin probe`，依終端機列印的臨時網址在瀏覽器完成唯讀授權，只會讀取相簿及第一頁媒體。不要對外分享網址或金鑰。

使用 `cargo run -p flickr-core --bin probe -- --unfiled` 可唯讀實測「待處理照片」。程式用與桌面版相同的分類流程，另外依照片 ID 核對兩類結果。當核對涵蓋所有實體相簿時，測試還會逐頁讀取全圖庫的媒體 ID，以「全圖庫照片減去所有實體相簿的照片」驗算完全無相簿的清單。大型圖庫可能需要數百次以上的 API 請求。請等到 `verified=true` 再採用結果。測試不下載照片或影片檔案。

## 維護者發行流程

在 Apple Silicon Mac 安裝 Rust stable、Node.js、Homebrew 的 mingw-w64 與 makensis，並加入 x86_64-pc-windows-gnu target。維護者須備妥和應用程式公鑰相符的私鑰，存放在 `~/.tauri/tzKflickrmanager.key`，對應公鑰檔使用 .key.pub。私鑰只留在受控的本機並另作加密備份，切勿提交。一般從原始碼建置不需要此金鑰。

1. 同步提升 src-tauri/tauri.conf.json、src-tauri/Cargo.toml 和 npm 專案版本，更新鎖定檔、下載頁及版本說明。
2. 執行 `npm ci`、`npm test` 和 `zsh scripts/release.zsh`。輸出位於 release/v版本。兩個更新檔的簽章都綁定版本號碼。
3. 建立相符的 v 版本 GitHub Release 草稿，附上該目錄全部七個檔案。以 SHA256SUMS.txt 本身的 SHA-256 和版本標籤執行 Test packaged installers 工作流程。確認安裝測試後再發佈為最新版本。固定檔名供下載頁與更新端點使用。
4. GitHub Pages 使用 main 分支的 docs 目錄。公開後核對最新下載連結、版本清單及校驗碼。
