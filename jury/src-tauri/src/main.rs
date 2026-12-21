#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use frame_jury::cloud::{self, Choice};
use frame_jury::progress::{Checkpoint, Restored, Snapshot};
use frame_jury::{Item, Pick, Res, Review};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
#[derive(Default)]
struct Catalog {
    items: Vec<Item>,
    generation: u64,
    checkpoint: Option<Checkpoint>,
}
type Store = Arc<Mutex<Catalog>>;
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "背景工作中斷".to_owned())?
}
fn folder(app: &tauri::AppHandle) -> Res<PathBuf> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .ok_or("已取消選擇")?
        .into_path()
        .map_err(|_| "無法讀取路徑".into())
}
fn item(s: &Store, id: usize) -> Res<Item> {
    s.lock()
        .map_err(|_| "清單讀取失敗")?
        .items
        .get(id)
        .cloned()
        .ok_or("請重新選取".into())
}
#[derive(serde::Serialize)]
struct Collection {
    items: Vec<Item>,
    skipped: usize,
    label: String,
    generation: u64,
    restored: Option<Restored>,
    warning: Option<String>,
}
#[tauri::command]
async fn choose(app: tauri::AppHandle, state: tauri::State<'_, Store>) -> Res<Collection> {
    let s = state.inner().clone();
    blocking(move || {
        let path = folder(&app)?;
        let (items, skipped) = frame_jury::scan(&path)?;
        let mut catalog = s.lock().map_err(|_| "清單讀取失敗")?;
        let progress = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())
            .and_then(|dir| Checkpoint::open(&dir, &path, &items));
        let (checkpoint, restored, warning) = match progress {
            Ok((checkpoint, saved)) => (Some(checkpoint), saved, None),
            Err(e) => (None, None, Some(e)),
        };
        catalog.generation += 1;
        catalog.checkpoint = checkpoint;
        catalog.items = items.clone();
        Ok(Collection {
            items,
            skipped,
            generation: catalog.generation,
            restored,
            warning,
            label: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        })
    })
    .await
}
async fn store_progress(state: Store, generation: u64, data: Option<Snapshot<usize>>) -> Res<()> {
    blocking(move || {
        let mut catalog = state.lock().map_err(|_| "清單讀取失敗")?;
        if generation != catalog.generation {
            return Err("資料夾已切換，停止儲存舊進度。".into());
        }
        catalog
            .checkpoint
            .as_mut()
            .ok_or("此資料夾的進度無法儲存。")?
            .write(data)
    })
    .await
}
#[tauri::command]
async fn save_progress(
    state: tauri::State<'_, Store>,
    generation: u64,
    data: Snapshot<usize>,
) -> Res<()> {
    store_progress(state.inner().clone(), generation, Some(data)).await
}
#[tauri::command]
async fn forget_progress(state: tauri::State<'_, Store>, generation: u64) -> Res<()> {
    store_progress(state.inner().clone(), generation, None).await
}
#[tauri::command]
async fn thumbnail(state: tauri::State<'_, Store>, id: usize) -> Res<String> {
    let it = item(&state, id)?;
    blocking(move || frame_jury::preview(&it, 320)).await
}
#[tauri::command]
async fn inspect_thumbnail(state: tauri::State<'_, Store>, id: usize) -> Res<String> {
    let it = item(&state, id)?;
    blocking(move || frame_jury::preview(&it, 1024)).await
}
#[tauri::command]
async fn judge(state: tauri::State<'_, Store>, id: usize) -> Res<Review> {
    let it = item(&state, id)?;
    blocking(move || frame_jury::judge(&it)).await
}
#[tauri::command]
async fn export_album(
    app: tauri::AppHandle,
    state: tauri::State<'_, Store>,
    album: String,
    picks: Vec<Pick>,
    top: usize,
    moving: bool,
) -> Res<String> {
    let s = state.inner().clone();
    blocking(move || {
        let dir = folder(&app)?;
        let items = s.lock().map_err(|_| "清單讀取失敗")?;
        frame_jury::export(&dir, &album, &items.items, &picks, top, moving)
    })
    .await
}

type Budget = Arc<Mutex<Option<frame_jury::PaidBatch>>>;
#[tauri::command]
fn model_catalog() -> Vec<Choice> {
    cloud::catalog()
}
#[tauri::command]
async fn list_models(key: String) -> Res<Vec<String>> {
    blocking(move || cloud::list(&key)).await
}
#[tauri::command]
async fn quote_paid(
    state: tauri::State<'_, Store>,
    ids: Vec<usize>,
    choice: Choice,
) -> Res<frame_jury::Quote> {
    let store = state.inner().clone();
    blocking(move || {
        let items = store.lock().map_err(|_| "清單讀取失敗")?;
        frame_jury::quote(&items.items, &ids, choice)
    })
    .await
}
#[tauri::command]
fn start_paid(
    state: tauri::State<'_, Budget>,
    key: String,
    ids: Vec<usize>,
    budget: f64,
    originals_confirmed: bool,
    choice: Choice,
) -> Res<()> {
    if !originals_confirmed {
        return Err("請確認同意傳送原檔與本批費用".into());
    }
    let mut slot = state.lock().map_err(|_| "請重新啟動")?;
    *slot = Some(frame_jury::PaidBatch::begin(key, ids, budget, choice)?);
    Ok(())
}
#[tauri::command]
fn end_paid(state: tauri::State<'_, Budget>) -> Res<()> {
    *state.lock().map_err(|_| "請重新啟動")? = None;
    Ok(())
}
#[tauri::command]
async fn paid_judge(
    state: tauri::State<'_, Store>,
    account: tauri::State<'_, Budget>,
    id: usize,
) -> Res<frame_jury::Billing> {
    let it = item(&state, id)?;
    let data = account.inner().clone();
    blocking(move || {
        let mut value = data.lock().map_err(|_| "計費狀態異常")?;
        value.as_mut().ok_or("請確認本次費用")?.run(&it)
    })
    .await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Store::default())
        .manage(Budget::default())
        .invoke_handler(tauri::generate_handler![
            choose,
            save_progress,
            forget_progress,
            thumbnail,
            inspect_thumbnail,
            judge,
            model_catalog,
            list_models,
            quote_paid,
            start_paid,
            paid_judge,
            end_paid,
            export_album
        ])
        .run(tauri::generate_context!())
        .expect("Tauri runtime");
}
