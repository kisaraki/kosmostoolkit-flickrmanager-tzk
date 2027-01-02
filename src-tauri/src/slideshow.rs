use super::{work, Store};
use flickr_core::{
    slides::{self, CachedSlide},
    Result,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    async_runtime::{channel, spawn_blocking},
    ipc::Response,
    Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
const CLOSED: &str = "幻燈片已結束。";
const WINDOW: &str = "無法開啟播放視窗，請檢查尺寸後再試。";
const PLAYER: &str = "slideshow";

#[derive(Serialize, Deserialize, Clone)]
struct Item {
    id: String,
    title: String,
    thumb: String,
    #[serde(default)]
    video: bool,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Show {
    items: Vec<Item>,
    width: u32,
    height: u32,
    interval: u32,
    fullscreen: bool,
    original: bool,
    fit: bool,
    rounds: u32,
}
impl Show {
    fn validate(&self) -> Result<()> {
        if self.items.len() < 2
            || self.interval < 100
            || self.interval > 2147483000
            || !self.interval.is_multiple_of(100)
            || (!self.fullscreen
                && [self.width, self.height]
                    .iter()
                    .any(|v| !(1..=32768).contains(v)))
        {
            return Err("請選取至少 2 筆，並檢查切換秒數與視窗尺寸。".into());
        }
        Ok(())
    }
}
struct Session {
    show: Show,
    owner: String,
    photos: HashMap<String, usize>,
    closed: AtomicBool,
}
#[derive(Default)]
pub struct Shows(Mutex<Option<Arc<Session>>>);
impl Shows {
    fn current(&self, window: &WebviewWindow) -> Result<Arc<Session>> {
        if window.label() != PLAYER {
            return Err(CLOSED.into());
        }
        self.0
            .lock()
            .map_err(|_| CLOSED)?
            .clone()
            .ok_or_else(|| CLOSED.into())
    }
}
#[tauri::command]
pub async fn open_slideshow(
    window: WebviewWindow,
    state: State<'_, Store>,
    shows: State<'_, Shows>,
    show: Show,
) -> Result<()> {
    if window.label() != "main" {
        return Err(WINDOW.into());
    }
    show.validate()?;
    // Authorize the snapshot once so disk hits and active playback never
    // queue behind a later prefetch waiting for Flickr's rate limiter.
    let (owner, photos, show) = work(state, move |lib| {
        let owner = lib.reader()?.account_id().to_owned();
        let photos = show
            .items
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.video && (lib.knows(&p.id) || lib.trash_slides.contains(&p.id)))
            .map(|(n, p)| (p.id.clone(), n))
            .collect::<HashMap<_, _>>();
        Ok((owner, photos, show))
    })
    .await?;
    let session = Arc::new(Session {
        owner,
        show,
        photos,
        closed: AtomicBool::new(false),
    });
    {
        let mut slot = shows.0.lock().map_err(|_| CLOSED)?;
        if slot.is_some() {
            return Err("請先結束目前的展示。".into());
        }
        *slot = Some(session.clone());
    }
    let result = play(&window, &session.show).await;
    session.closed.store(true, Ordering::Release);
    *shows.0.lock().map_err(|_| CLOSED)? = None;
    result
}
async fn play(window: &WebviewWindow, show: &Show) -> Result<()> {
    let scale = window.scale_factor().map_err(|_| WINDOW)?;
    let mut builder = WebviewWindowBuilder::new(
        window.app_handle(),
        PLAYER,
        WebviewUrl::App("index.html#slideshow".into()),
    )
    .title(flickr_core::locale::label("slideTitle"))
    .decorations(false)
    .visible(false)
    .resizable(false);
    if !show.fullscreen {
        builder = builder
            .inner_size(show.width as f64 / scale, show.height as f64 / scale)
            .center();
    }
    let player = builder.build().map_err(|_| WINDOW)?;
    let (tx, mut rx) = channel(1);
    player.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = tx.try_send(());
        }
    });
    if player
        .show()
        .and_then(|_| {
            if show.fullscreen {
                player.set_simple_fullscreen(true)?;
            } else {
                // Window creation can round the content area on HiDPI displays.
                player.set_size(tauri::PhysicalSize::new(show.width, show.height))?;
            }
            player.set_focus()
        })
        .is_err()
    {
        let _ = player.destroy();
        return Err(WINDOW.into());
    }
    if show.original {
        if let Ok(base) = window.path().app_cache_dir() {
            spawn_blocking(move || slides::prune(&base));
        }
    }
    rx.recv().await;
    let _ = window.set_focus();
    Ok(())
}
#[tauri::command]
pub fn slideshow_data(window: WebviewWindow, shows: State<'_, Shows>) -> Result<(Show, String)> {
    let session = shows.current(&window)?;
    Ok((session.show.clone(), session.owner.clone()))
}
#[tauri::command]
pub fn move_slideshow(window: WebviewWindow) -> Result<()> {
    if window.label() != PLAYER {
        return Err(CLOSED.into());
    }
    window
        .start_dragging()
        .map_err(|_| "請重新拖曳播放視窗。".into())
}
#[tauri::command]
pub async fn close_slideshow(window: WebviewWindow) -> Result<()> {
    if let Some(player) = window.get_webview_window(PLAYER) {
        player
            .destroy()
            .map_err(|_| "無法結束播放，請關閉播放視窗。")?
    }
    Ok(())
}
#[tauri::command]
pub async fn slide_original(
    window: WebviewWindow,
    state: State<'_, Store>,
    shows: State<'_, Shows>,
    id: String,
    read: bool,
) -> Result<Response> {
    let session = shows.current(&window)?;
    let base = window
        .path()
        .app_cache_dir()
        .map_err(|_| "無法存取本機快取。")?;
    let data = state.inner().clone();
    spawn_blocking(move || {
        let index = session.photos.get(&id).ok_or("僅支援本次選取的照片。")?;
        if !session.show.original || session.closed.load(Ordering::Acquire) {
            return Err(CLOSED.into());
        }
        let file = CachedSlide::new(
            &base,
            &session.owner,
            &id,
            &session.show.items[*index].thumb,
        )?;
        if read {
            return Ok(Response::new(file.bytes()?));
        }
        if file.present() {
            return Ok(Response::new(Vec::<u8>::new()));
        }
        let download = {
            let mut lib = data.lock().map_err(|_| CLOSED)?;
            if session.closed.load(Ordering::Acquire)
                || (!lib.knows(&id) && !lib.trash_slides.contains(&id))
                || lib.reader()?.account_id() != session.owner
            {
                return Err("請重新載入這張照片。".into());
            }
            lib.reader()?.original_download(&id)?
        };
        file.store(|f| {
            if session.closed.load(Ordering::Acquire) {
                return Err(CLOSED.into());
            }
            download.save(f)?;
            if session.closed.load(Ordering::Acquire) {
                return Err(CLOSED.into());
            }
            Ok(())
        })?;
        Ok(Response::new(Vec::<u8>::new()))
    })
    .await
    .map_err(|_| "原檔下載工作中斷。")?
}
#[tauri::command]
pub async fn clear_originals(window: WebviewWindow, shows: State<'_, Shows>) -> Result<()> {
    if window.label() != "main" || shows.0.lock().map_err(|_| CLOSED)?.is_some() {
        return Err("請先結束幻燈片展示。".into());
    }
    let base = window
        .path()
        .app_cache_dir()
        .map_err(|_| "無法存取本機快取。")?;
    spawn_blocking(move || slides::clear(&base))
        .await
        .map_err(|_| "清除原檔快取時中斷。")?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(rounds: serde_json::Value) -> serde_json::Result<Show> {
        serde_json::from_value(serde_json::json!({
          "items":[{"id":"1","title":"a","thumb":""},{"id":"2","title":"b","thumb":"","video":true}],
          "interval":3100,"width":1024,"height":768,"original":true,"fullscreen":false,"fit":true,"rounds":rounds
        }))
    }
    #[test]
    fn playback_rounds_round_trip_and_reject_malformed_input() {
        for n in [0u32, 1, 3, u32::MAX] {
            let show = fixture(n.into()).unwrap();
            assert_eq!(serde_json::to_value(show).unwrap()["rounds"], n);
        }
        for invalid in [
            (-1).into(),
            1.5.into(),
            true.into(),
            "".into(),
            (u32::MAX as u64 + 1).into(),
        ] {
            assert!(fixture(invalid).is_err());
        }
    }
    #[test]
    fn invalid_sizes_and_inexact_intervals_are_rejected() {
        let mut show = fixture(1.into()).unwrap();
        assert!(show.validate().is_ok());
        show.interval = 101;
        assert!(show.validate().is_err());
        show.interval = 100;
        show.width = 0;
        assert!(show.validate().is_err());
        show.fullscreen = true;
        assert!(show.validate().is_ok());
        show.items.pop();
        assert!(show.validate().is_err());
    }
}
