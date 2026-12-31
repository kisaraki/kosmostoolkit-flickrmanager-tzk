use super::{work, Album, Library, Result, Store};
use flickr_core::album_admin::{Outcome, Progress};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{ipc::Channel, State};

// The networking worker holds the library mutex. Cancellation must not need it.
pub type Stop = Arc<AtomicBool>;

#[tauri::command]
pub fn stop_album_work(stop: State<'_, Stop>) {
    stop.store(true, Ordering::Relaxed)
}

#[tauri::command]
pub async fn discard_album_preview(state: State<'_, Store>) -> Result<()> {
    work(state, |lib| {
        lib.removal = None;
        Ok(())
    })
    .await
}
fn target(lib: &Library, id: &str, expected: &str) -> Result<Album> {
    lib.index
        .iter()
        .find(|a| a.id == id && a.title == expected)
        .cloned()
        .ok_or_else(|| "相簿已變更，請從「我的相簿」重新選擇。".into())
}

#[tauri::command]
pub async fn preview_album_removal(
    state: State<'_, Store>,
    stop: State<'_, Stop>,
    id: String,
    expected: String,
    include_videos: bool,
    on_progress: Channel<String>,
) -> Result<serde_json::Value> {
    let flag = stop.inner().clone();
    flag.store(false, Ordering::Relaxed);
    work(state, move |lib| {
        lib.removal = None;
        let album = target(lib, &id, &expected)?;
        let plan = lib.api()?.preview_removal(
            &album,
            include_videos,
            &Progress {
                send: &|text| {
                    let _ = on_progress.send(text);
                },
                stopped: &|| flag.load(Ordering::Relaxed),
            },
        )?;
        let view = serde_json::to_value(&plan).map_err(|_| "無法建立核對清單。")?;
        lib.removal = Some(plan);
        Ok(view)
    })
    .await
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    Rename { title: String },
    Remove,
    Purge { token: String, confirmation: String },
}

#[tauri::command]
pub async fn order_albums(
    state: State<'_, Store>,
    account: String,
    expected: Vec<(String, String)>,
    order: Vec<String>,
) -> Result<Vec<Album>> {
    work(state, move |lib| {
        if lib.api()?.account_id() != account
            || !lib
                .index
                .iter()
                .map(|a| (&a.id, &a.title))
                .eq(expected.iter().map(|(id, name)| (id, name)))
        {
            return Err("帳號或相簿清單已變更，未送出排序。請重新讀取網站順序。".into());
        }
        let albums = lib.api()?.order_albums(&expected, &order)?;
        lib.removal = None;
        Ok(lib.accept_catalog(albums, None).albums)
    })
    .await
}

#[tauri::command]
pub async fn manage_album(
    state: State<'_, Store>,
    stop: State<'_, Stop>,
    id: String,
    expected: String,
    action: Action,
    on_progress: Channel<String>,
) -> Result<Outcome> {
    let flag = stop.inner().clone();
    flag.store(false, Ordering::Relaxed);
    work(state, move |lib| {
        let album = target(lib, &id, &expected)?;
        let preview = lib.removal.take();
        let outcome = match action {
            Action::Rename { title } => lib.api()?.edit_album(&album, Some(&title))?,
            Action::Remove => lib.api()?.edit_album(&album, None)?,
            Action::Purge {
                token,
                confirmation,
            } => lib.api()?.apply_removal(
                preview.ok_or("請先核對相簿清單。")?,
                &id,
                &token,
                &confirmation,
                &Progress {
                    send: &|text| {
                        let _ = on_progress.send(text);
                    },
                    stopped: &|| flag.load(Ordering::Relaxed),
                },
            )?,
        };
        for key in &outcome.deleted {
            lib.ids.remove(key);
            lib.basket.remove(key);
        }
        if outcome.removed {
            lib.albums.remove(&id);
            lib.index.retain(|a| a.id != id);
            if lib.source == id {
                lib.basket.extend(lib.ids.drain());
            }
        }
        if let Some(name) = &outcome.renamed {
            if let Some(row) = lib.index.iter_mut().find(|a| a.id == id) {
                row.title.clone_from(name);
            }
        }
        lib.scan = None;
        Ok(outcome)
    })
    .await
}

use flickr_core::{cover::Cover, unfiled::Reader, Photo};
#[derive(serde::Serialize)]
pub struct CoverPage {
    photos: Vec<Photo>,
    pages: u64,
    current: Option<Cover>,
}

fn cover_target(lib: &mut Library, id: &str, expected: &str, account: &str) -> Result<Album> {
    if lib.api()?.account_id() != account {
        return Err("帳號已變更，請重新開啟相簿。".into());
    }
    target(lib, id, expected)
}
#[tauri::command]
pub async fn cover_page(
    state: State<'_, Store>,
    id: String,
    expected: String,
    account: String,
    page: u64,
    read_cover: bool,
) -> Result<CoverPage> {
    work(state, move |lib| {
        if !(1..=3000).contains(&page) {
            return Err("頁碼無效。".into());
        }
        let album = cover_target(lib, &id, &expected, &account)?;
        let api = lib.api()?;
        let current = if read_cover {
            Some(api.current_cover(&album)?)
        } else {
            None
        };
        let mut row = api.page(&id, page, false)?;
        row.photos.retain(|p| !p.video);
        Ok(CoverPage {
            photos: row.photos,
            pages: row.pages.max(1),
            current,
        })
    })
    .await
}

#[tauri::command]
pub async fn set_album_cover(
    state: State<'_, Store>,
    id: String,
    expected: String,
    account: String,
    page: u64,
    previous: String,
    photo: String,
) -> Result<Cover> {
    work(state, move |lib| {
        let album = cover_target(lib, &id, &expected, &account)?;
        let result = lib.api()?.set_cover(&album, page, &previous, &photo)?;
        if let Some(row) = lib.index.iter_mut().find(|a| a.id == id) {
            row.cover.clone_from(&result.url);
        }
        lib.removal = None;
        Ok(result)
    })
    .await
}
