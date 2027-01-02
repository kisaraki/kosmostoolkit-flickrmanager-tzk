use super::{work, Library, Result, Store};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime},
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

const IMAGES: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "heic", "heif", "tif", "tiff", "webp",
];
const VIDEOS: &[&str] = &[
    "mp4", "mov", "m4v", "avi", "mpg", "mpeg", "wmv", "m2ts", "mts", "3gp", "ogv", "webm", "mkv",
];
static NEXT: AtomicU64 = AtomicU64::new(1);
fn token() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

// Only paths from a native drop or the native picker may enter the queue.
// A webview can claim a drop once and cannot supply its own filesystem path.
struct PendingDrop {
    id: u64,
    at: Instant,
    paths: Vec<PathBuf>,
}
#[derive(Default)]
pub struct Drops(Mutex<VecDeque<PendingDrop>>);
impl Drops {
    // A new drop must not overwrite the previous one while its permission
    // check waits behind another job. Unclaimed tokens are bounded and expire.
    fn add(&self, paths: &[PathBuf]) -> Option<u64> {
        let mut pending = self.0.lock().ok()?;
        pending.retain(|d| d.at.elapsed() < Duration::from_secs(60));
        if pending.len() >= 16 {
            pending.pop_front();
        }
        let id = token();
        pending.push_back(PendingDrop {
            id,
            at: Instant::now(),
            paths: paths.to_vec(),
        });
        Some(id)
    }
    fn take(&self, id: u64) -> Option<Vec<PathBuf>> {
        let mut pending = self.0.lock().ok()?;
        let i = pending.iter().position(|d| d.id == id)?;
        let d = pending.remove(i)?;
        (d.at.elapsed() < Duration::from_secs(60)).then_some(d.paths)
    }
}
pub fn dropped(window: &tauri::Window, paths: &[PathBuf], x: f64, y: f64) {
    let event = match window.label() {
        "main" => "upload-drop",
        super::tray::QUICK => "quick-drop",
        _ => return,
    };
    if let Some(id) = window.state::<Drops>().add(paths) {
        let _ = window.emit_to("main", event, (id, x, y));
    }
}

pub struct Source {
    path: PathBuf,
    claimed: bool,
    modified: SystemTime,
    size: u64,
}
#[derive(serde::Serialize)]
pub struct Item {
    id: u64,
    name: String,
    size: u64,
    video: bool,
}
#[derive(serde::Serialize, Default)]
pub struct Selection {
    items: Vec<Item>,
    skipped: usize,
}
pub type Queue = HashMap<u64, Source>;

fn kind(path: &Path) -> Option<bool> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if IMAGES.contains(&ext.as_str()) {
        Some(false)
    } else if VIDEOS.contains(&ext.as_str()) {
        Some(true)
    } else {
        None
    }
}
fn prepare(path: PathBuf) -> Option<(Source, Item)> {
    let video = kind(&path)?;
    let name = path.file_name()?.to_str()?.to_owned();
    if name.contains(['\r', '\n', '"', '\\']) {
        return None;
    }
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    let size = meta.len();
    Some((
        Source {
            path,
            claimed: false,
            modified: meta.modified().ok()?,
            size,
        },
        Item {
            id: token(),
            name,
            size,
            video,
        },
    ))
}
fn allowed(lib: &mut Library, account: &str) -> Result<()> {
    let api = lib.api()?;
    if api.account_id() != account || !api.access().can_write() {
        return Err("上傳需要同一帳號的編輯權限。".into());
    }
    Ok(())
}
// The quick panel only requests edits through the main window. It never
// receives native file paths or takes ownership of an upload.
fn require_main(window: &tauri::WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("請由工作視窗管理上傳清單。".into())
    }
}
#[tauri::command]
pub async fn select_uploads(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, Store>,
    account: String,
    drop_id: Option<u64>,
) -> Result<Selection> {
    require_main(&window)?;
    let check = account.clone();
    work(state.clone(), move |lib| allowed(lib, &check)).await?;
    let paths = if let Some(id) = drop_id {
        app.state::<Drops>()
            .take(id)
            .ok_or("拖曳已過期，請重新拖曳。")?
    } else {
        tauri::async_runtime::spawn_blocking(move || {
            let extensions = [IMAGES, VIDEOS].concat();
            app.dialog()
                .file()
                .set_title(flickr_core::locale::label("openFiles"))
                .add_filter(flickr_core::locale::label("photosVideos"), &extensions)
                .blocking_pick_files()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|f| f.into_path().ok())
                .collect()
        })
        .await
        .map_err(|_| "無法開啟選檔視窗。")?
    };
    work(state, move |lib| {
        allowed(lib, &account)?;
        Ok(stage(&mut lib.uploads, paths))
    })
    .await
}
#[tauri::command]
pub async fn forget_uploads(
    window: tauri::WebviewWindow,
    state: State<'_, Store>,
    ids: Vec<u64>,
) -> Result<()> {
    require_main(&window)?;
    work(state, move |lib| {
        for id in ids {
            lib.uploads.remove(&id);
        }
        Ok(())
    })
    .await
}
fn stage(queue: &mut Queue, paths: Vec<PathBuf>) -> Selection {
    let mut result = Selection::default();
    let mut seen: std::collections::HashSet<_> = queue.values().map(|s| s.path.clone()).collect();
    for path in paths {
        if seen.insert(path.clone()) {
            if let Some((source, item)) = prepare(path) {
                queue.insert(item.id, source);
                result.items.push(item);
                continue;
            }
        }
        result.skipped += 1;
    }
    result
}
// Keep a reservation even when the receipt is missing. Only explicit
// removal, clearing the list, or closing the session releases this path.
fn claim(queue: &mut Queue, id: u64) -> Result<&Source> {
    let source = queue
        .get_mut(&id)
        .filter(|s| !s.claimed)
        .ok_or("選取已失效或已送出，請勿重複上傳。")?;
    source.claimed = true;
    Ok(source)
}
fn reopen(s: &Source) -> Result<File> {
    const CHANGED: &str = "檔案已改變或無法讀取，請重新選擇。";
    if !fs::symlink_metadata(&s.path)
        .map_err(|_| CHANGED)?
        .is_file()
    {
        return Err(CHANGED.into());
    }
    let file = File::open(&s.path).map_err(|_| CHANGED)?;
    let meta = file.metadata().map_err(|_| CHANGED)?;
    if !meta.is_file() || meta.len() != s.size || meta.modified().ok() != Some(s.modified) {
        return Err(CHANGED.into());
    }
    Ok(file)
}
#[tauri::command]
pub async fn upload_media(
    window: tauri::WebviewWindow,
    state: State<'_, Store>,
    account: String,
    id: u64,
) -> Result<String> {
    require_main(&window)?;
    let data = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut lib = data.lock().map_err(|_| "請重啟程式")?;
        allowed(&mut lib, &account)?;
        let source = claim(&mut lib.uploads, id)?;
        let file = reopen(source)?;
        let size = source.size;
        let name = source
            .path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("檔名無效")?
            .to_owned();
        lib.scan = None;
        let send = lib.api()?.prepare_upload(file, name, size)?;
        // Only admission, quota and signing need the session lock.
        drop(lib);
        send()
    })
    .await
    .map_err(|_| "上傳執行緒中斷，請先到 Flickr 核對。".to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drops_from_both_windows_are_independent_and_single_use() {
        let drops = Drops::default();
        let first = drops.add(&["first.jpg".into()]).unwrap();
        let second = drops.add(&["next.mov".into()]).unwrap();
        assert_eq!(drops.take(second).unwrap(), [PathBuf::from("next.mov")]);
        assert_eq!(drops.take(first).unwrap(), [PathBuf::from("first.jpg")]);
        assert!(drops.take(first).is_none());
        let expired = drops.add(&[]).unwrap();
        drops.0.lock().unwrap()[0].at -= Duration::from_secs(61);
        assert!(drops.take(expired).is_none());
        for _ in 0..30 {
            drops.add(&[]);
        }
        assert_eq!(drops.0.lock().unwrap().len(), 16);
    }
    #[test]
    fn mix_media_only() {
        assert_eq!(kind(Path::new("旅遊.JpG")), Some(false));
        assert_eq!(kind(Path::new("影片.MOV")), Some(true));
        assert_eq!(kind(Path::new("video.mp4.txt")), None);
        assert!(prepare(PathBuf::from("absent.png")).is_none());
    }
    #[test]
    fn a_claimed_file_stays_reserved_until_removed_from_the_list() {
        let path =
            std::env::temp_dir().join(format!("tzk-test-{}-{}.jpg", std::process::id(), token()));
        let mut f = File::create_new(&path).unwrap();
        use std::io::Write;
        f.write_all(b"file").unwrap();
        drop(f);
        let mut queue = Queue::default();
        let select = |q: &mut Queue| stage(q, vec![path.clone()]);
        let id = select(&mut queue).items[0].id;
        assert_eq!(select(&mut queue).skipped, 1);
        assert!(claim(&mut queue, id).is_ok());
        assert!(claim(&mut queue, id).is_err());
        let repeat = select(&mut queue);
        queue.remove(&id);
        let fresh = select(&mut queue);
        fs::remove_file(path).unwrap();
        assert_eq!(repeat.skipped, 1);
        assert_eq!(fresh.items.len(), 1);
        assert_ne!(fresh.items[0].id, id);
    }
    #[test]
    fn changed_file_never_uploads() {
        let path =
            std::env::temp_dir().join(format!("tzk-test-{}-{}.jpg", std::process::id(), token()));
        let mut f = File::create_new(&path).unwrap();
        use std::io::Write;
        f.write_all(b"one").unwrap();
        drop(f);
        let (s, _) = prepare(path.clone()).unwrap();
        assert!(reopen(&s).is_ok());
        fs::write(&path, b"changed").unwrap();
        assert!(reopen(&s).is_err());
        fs::remove_file(path).unwrap();
    }
}
