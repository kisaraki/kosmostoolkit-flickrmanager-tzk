#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod updates;
use flickr_core::unfiled::{Reader, Report, Scan, SOURCE};
use flickr_core::{
    edits::Info,
    metadata::{Draft, Fields, Preview, Saved},
    Access, Album, AlbumProgress, Api, Photo, Result,
};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[derive(Default)]
struct Library {
    api: Option<Api>,
    source: String,
    ids: HashSet<String>,
    albums: HashSet<String>,
    index: Vec<Album>,
    scan: Option<Scan>,
    draft: Option<Draft>,
}
type Store = Arc<Mutex<Library>>;
async fn work<T: Send + 'static>(
    state: tauri::State<'_, Store>,
    f: impl FnOnce(&mut Library) -> Result<T> + Send + 'static,
) -> Result<T> {
    let data = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut lib = data.lock().map_err(|_| "請重啟程式")?;
        f(&mut lib)
    })
    .await
    .map_err(|_| "背景工作中斷".to_string())?
}
impl Library {
    fn loaded(&mut self, id: &str) -> Result<&mut Api> {
        if !self.ids.contains(id) {
            return Err("請在目前圖庫重新選擇照片。".into());
        }
        self.api()
    }
    fn check_draft(&self, id: &str, token: &str) -> Result<()> {
        if self.ids.contains(id)
            && self
                .draft
                .as_ref()
                .is_some_and(|draft| draft.matches(id, token))
        {
            Ok(())
        } else {
            Err("照片或 EXIF 編輯工作已變更，請重新開啟。".into())
        }
    }
    fn api(&mut self) -> Result<&mut Api> {
        self.api.as_mut().ok_or_else(|| "請先連線".into())
    }
    fn list(&mut self) -> Result<Vec<Album>> {
        let a = self.api()?.albums()?;
        self.albums = a.iter().map(|a| a.id.clone()).collect();
        self.index = a.clone();
        self.scan = None;
        Ok(a)
    }
}
#[tauri::command]
async fn key_saved() -> Result<bool> {
    tauri::async_runtime::spawn_blocking(flickr_core::auth::key_saved)
        .await
        .map_err(|_| "無法讀取憑證庫")?
}
#[tauri::command]
async fn forget_key(state: tauri::State<'_, Store>) -> Result<()> {
    work(state, |lib| {
        flickr_core::auth::forget_key()?;
        *lib = Library::default();
        Ok(())
    })
    .await
}
#[tauri::command]
async fn create_album(
    state: tauri::State<'_, Store>,
    title: String,
    description: String,
    ids: Vec<String>,
    on_progress: tauri::ipc::Channel<AlbumProgress>,
) -> Result<String> {
    work(state, move |lib| {
        if !ids.iter().all(|id| lib.ids.contains(id)) {
            return Err("請重新選取目前圖庫中的照片。".into());
        }
        let created = lib
            .api()?
            .create_album(&title, &description, &ids, &|event| {
                let _ = on_progress.send(event);
            })?;
        if lib.source == SOURCE && title.trim() != "自動上傳" {
            for id in ids {
                lib.ids.remove(&id);
            }
        }
        Ok(created)
    })
    .await
}
#[tauri::command]
async fn login(state: tauri::State<'_, Store>, access: Access, change: bool) -> Result<Vec<Album>> {
    work(state, move |lib| {
        let api = flickr_core::auth::desktop_login(access, change, lib.api.as_ref(), |url| {
            open::that(url).map_err(|_| "無法開啟預設瀏覽器".into())
        })?;
        if let Some(old) = &lib.api {
            if !old.same_account(&api) {
                return Err("切換權限必須使用同一帳號。請先中斷連線再切換帳號。".into());
            }
            lib.api = Some(api);
            return Ok(lib.index.clone());
        }
        let mut next = Library {
            api: Some(api),
            ..Default::default()
        };
        let albums = next.list()?;
        *lib = next;
        Ok(albums)
    })
    .await
}
#[tauri::command]
async fn logout(state: tauri::State<'_, Store>) -> Result<()> {
    work(state, |lib| {
        *lib = Library::default();
        Ok(())
    })
    .await
}
#[tauri::command]
async fn refresh(state: tauri::State<'_, Store>) -> Result<Vec<Album>> {
    work(state, |lib| lib.list()).await
}
#[tauri::command]
async fn photos(
    state: tauri::State<'_, Store>,
    album: String,
    page: u64,
) -> Result<(Vec<Photo>, u64, u64)> {
    work(state, move |lib| {
        if page == 0
            || (!album.is_empty() && !lib.albums.contains(&album))
            || (page != 1 && album != lib.source)
        {
            return Err("請重新載入相簿".into());
        }
        let result = lib.api()?.photos(&album, page)?;
        if page == 1 {
            lib.scan = None;
            lib.draft = None;
            lib.source = album;
            lib.ids.clear()
        }
        lib.ids.extend(result.0.iter().map(|p| p.id.clone()));
        Ok(result)
    })
    .await
}
// Date search cannot establish album membership. Only return IDs in the active
// server index, and never authorize a write solely because a date search found it.
#[tauri::command]
async fn reload_day(
    state: tauri::State<'_, Store>,
    album: String,
    day: String,
    page: u64,
) -> Result<(Vec<Photo>, u64, u64, u64)> {
    work(state, move |lib| {
        if album != lib.source {
            return Err("相簿已切換，停止讀取。".into());
        }
        let mut p = lib.api()?.taken_page(&day, page)?;
        let count = (p.photos.len() + p.videos.len()) as u64;
        p.photos.retain(|x| lib.ids.contains(&x.id));
        Ok((p.photos, p.total, p.pages, count))
    })
    .await
}
#[tauri::command]
async fn unfiled_step(state: tauri::State<'_, Store>, restart: bool) -> Result<Report> {
    work(state, move |lib| {
        if restart {
            lib.draft = None;
            lib.ids.clear();
            lib.source = SOURCE.into();
            lib.scan = Some(Scan::new(&lib.index));
        }
        let mut scan = lib.scan.take().ok_or("請重新核對無相簿照片。")?;
        let report = scan.advance(lib.api()?)?;
        if let Some(photos) = &report.photos {
            lib.ids.extend(photos.iter().map(|p| p.id.clone()));
        } else {
            lib.scan = Some(scan);
        }
        Ok(report)
    })
    .await
}
#[tauri::command]
async fn apply_batch(
    state: tauri::State<'_, Store>,
    mode: String,
    from: String,
    to: String,
    ids: Vec<String>,
    on_progress: tauri::ipc::Channel<AlbumProgress>,
) -> Result<usize> {
    work(state, move |lib| {
        if (lib.source == SOURCE && (mode != "add" || !from.is_empty()))
            || !ids.iter().all(|id| lib.ids.contains(id))
            || (!to.is_empty() && !lib.albums.contains(&to))
            || (!from.is_empty() && !lib.albums.contains(&from))
        {
            return Err("相片或相簿已變動，請重新整理".into());
        }
        let index = lib.index.clone();
        let report = |event| {
            let _ = on_progress.send(event);
        };
        if mode != "add" && from != lib.source {
            lib.api()?
                .check_members(&from, &ids, true, &index, "正在檢查來源相簿", &report)
                .map_err(|e| format!("來源未核實，尚未變更。{e}"))?;
        }
        let n = lib
            .api()?
            .change(&mode, &from, &to, &ids, &index, &report)?;
        let leaves = (mode != "add" && from == lib.source)
            || (lib.source == SOURCE
                && index
                    .iter()
                    .any(|a| a.id == to && !flickr_core::unfiled::automatic(a)));
        if leaves {
            for id in ids {
                lib.ids.remove(&id);
            }
        }
        Ok(n)
    })
    .await
}
#[derive(serde::Serialize)]
struct SyncStatus {
    account: String,
    info: Option<Info>,
    albums: Option<Vec<String>>,
    warning: Option<String>,
}
// Read-only check also works for IDs which no longer appear in the library.
// Do not grant write access by adding the queried ID to lib.ids.
#[tauri::command]
async fn check_sync(state: tauri::State<'_, Store>, id: String) -> Result<SyncStatus> {
    work(state, move |lib| {
        let api = lib.api()?;
        let info = api.lookup(&id)?;
        let (albums, warning) = if info.is_some() {
            match api.sets(&id) {
                Ok(sets) => (Some(sets), None),
                Err(e) => (None, Some(e)),
            }
        } else {
            (None, None)
        };
        Ok(SyncStatus {
            account: api.account_id().to_owned(),
            info,
            albums,
            warning,
        })
    })
    .await
}
#[tauri::command]
async fn photo_info(state: tauri::State<'_, Store>, id: String) -> Result<Info> {
    work(state, move |lib| lib.loaded(&id)?.info(&id)).await
}
#[tauri::command]
async fn rename_photo(
    state: tauri::State<'_, Store>,
    id: String,
    revision: String,
    title: String,
) -> Result<String> {
    work(state, move |lib| {
        lib.loaded(&id)?.rename(&id, &revision, &title)
    })
    .await
}
#[tauri::command]
async fn delete_photo(
    state: tauri::State<'_, Store>,
    id: String,
    revision: String,
    confirmation: String,
) -> Result<()> {
    work(state, move |lib| {
        lib.loaded(&id)?
            .delete_photo(&id, &revision, &confirmation)?;
        lib.ids.remove(&id);
        lib.draft = None;
        Ok(())
    })
    .await
}
#[tauri::command]
async fn download_exif(
    state: tauri::State<'_, Store>,
    id: String,
    revision: String,
) -> Result<Preview> {
    work(state, move |lib| {
        let draft = Draft::download(lib.loaded(&id)?, &id, &revision)?;
        let view = draft.preview();
        lib.draft = Some(draft);
        Ok(view)
    })
    .await
}
#[tauri::command]
async fn save_exif(
    app: tauri::AppHandle,
    state: tauri::State<'_, Store>,
    id: String,
    token: String,
    changes: Fields,
) -> Result<Saved> {
    let pictures = app
        .path()
        .picture_dir()
        .map_err(|_| "找不到系統圖片資料夾。")?;
    work(state, move |lib| {
        lib.check_draft(&id, &token)?;
        lib.draft
            .as_mut()
            .ok_or("請先下載原檔。")?
            .save(changes, &pictures)
    })
    .await
}
#[tauri::command]
async fn replace_photo(
    state: tauri::State<'_, Store>,
    id: String,
    token: String,
    confirmation: String,
) -> Result<Info> {
    work(state, move |lib| {
        lib.check_draft(&id, &token)?;
        let draft = lib.draft.take().ok_or("請先下載原檔。")?;
        let api = lib.loaded(&id)?;
        draft.upload(api, &confirmation)
    })
    .await
}
#[tauri::command]
async fn discard_exif(state: tauri::State<'_, Store>, id: String, token: String) -> Result<()> {
    work(state, move |lib| {
        if lib.check_draft(&id, &token).is_ok() {
            lib.draft = None;
        }
        Ok(())
    })
    .await
}
#[tauri::command]
fn view_photo(id: String) -> Result<()> {
    if id.len() > 31 || id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("識別碼無效".into());
    }
    open::that(format!("https://www.flickr.com/photo.gne?id={id}"))
        .map_err(|_| "無法開啟網址".into())
}
#[tauri::command]
async fn usage() -> Result<usize> {
    tauri::async_runtime::spawn_blocking(flickr_core::used)
        .await
        .map_err(|_| "查詢用量失敗".to_string())?
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Store::default())
        .invoke_handler(tauri::generate_handler![
            login,
            updates::check_update,
            updates::install_update,
            updates::open_download_page,
            key_saved,
            forget_key,
            create_album,
            logout,
            refresh,
            photos,
            unfiled_step,
            reload_day,
            apply_batch,
            check_sync,
            photo_info,
            rename_photo,
            delete_photo,
            download_exif,
            save_exif,
            replace_photo,
            discard_exif,
            view_photo,
            usage
        ])
        .run(tauri::generate_context!())
        .expect("Tauri runtime");
}
