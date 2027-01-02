use super::{Result, Store};
use flickr_core::{download::Saved, slides::CachedSlide};
use std::{path::PathBuf, sync::Mutex};
use tauri::{async_runtime::spawn_blocking, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Destination(Mutex<(u64, PathBuf)>);
#[tauri::command]
pub async fn download_folder(
    window: WebviewWindow,
    dest: State<'_, Destination>,
) -> Result<Option<(u64, String)>> {
    if window.label() != "main" {
        return Err("請從主視窗下載。".into());
    }
    let selected = spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_title(flickr_core::locale::label("downloadFolder"))
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| "無法開啟選擇資料夾視窗。")?;
    let Some(path) = selected else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|_| "請選取本機可存取的資料夾。")?;
    let mut d = dest.0.lock().map_err(|_| "請重新選擇資料夾。")?;
    d.0 += 1;
    d.1 = path;
    Ok(Some((d.0, d.1.to_string_lossy().into_owned())))
}

#[derive(serde::Deserialize)]
pub struct Export {
    folder: u64,
    account: String,
    id: String,
    video: bool,
    thumb: String,
    size: String,
    aspect: String,
    cache: bool,
}
#[tauri::command]
pub async fn download_media(
    window: WebviewWindow,
    state: State<'_, Store>,
    dest: State<'_, Destination>,
    item: Export,
) -> Result<Saved> {
    if window.label() != "main" {
        return Err("請從主視窗下載。".into());
    }
    let base = window
        .path()
        .app_cache_dir()
        .map_err(|_| "無法存取快取位置。")?;
    let dir = {
        let d = dest.0.lock().map_err(|_| "請重新選擇資料夾。")?;
        if d.0 == 0 || d.0 != item.folder {
            return Err("下載位置已變更，請重新選擇。".into());
        }
        d.1.clone()
    };
    let data = state.inner().clone();
    spawn_blocking(move || {
        if !dir.is_dir() {
            return Err("下載資料夾不存在或無法存取。".into());
        }
        let plan = {
            let mut lib = data.lock().map_err(|_| "請重新啟動程式。")?;
            if (!lib.knows(&item.id) && !lib.trash_slides.contains(&item.id))
                || lib.reader()?.account_id() != item.account
            {
                return Err("連線或選片已變更，請重新選取。".into());
            }
            lib.reader()?
                .prepare_download(&item.id, item.video, &item.size, &item.aspect)?
        };
        let cache = if item.cache && !item.video && item.size == "original" {
            Some(CachedSlide::new(
                &base,
                &item.account,
                &item.id,
                &item.thumb,
            )?)
        } else {
            None
        };
        plan.save(&dir, &base, cache)
    })
    .await
    .map_err(|_| "下載工作中斷。".to_owned())?
}
