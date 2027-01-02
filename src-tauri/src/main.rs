#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod album_admin;
mod download;
mod slideshow;
mod trash;
mod tray;
mod updates;
mod upload;
use flickr_core::unfiled::{Reader, Report, Scan, SOURCE};
use flickr_core::{
    edits::Info,
    metadata::{Draft, Fields, Preview, Saved},
    Access, Album, AlbumProgress, Api, CatalogGap, Photo, Result,
};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[derive(serde::Serialize)]
struct Login {
    albums: Vec<Album>,
    gap: Option<CatalogGap>,
}

#[derive(Default)]
struct Library {
    uploads: upload::Queue,
    api: Option<Api>,
    source: String,
    ids: HashSet<String>,
    basket: HashSet<String>,
    trash_slides: HashSet<String>,
    albums: HashSet<String>,
    index: Vec<Album>,
    gap: Option<CatalogGap>,
    scan: Option<Scan>,
    draft: Option<Draft>,
    removal: Option<flickr_core::album_admin::RemovalPlan>,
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
    fn knows(&self, id: &str) -> bool {
        self.ids.contains(id) || self.basket.contains(id)
    }
    // Only carry forward IDs issued by this signed-in library. No photo
    // obtained solely through manual sync checks can enter the basket or cache.
    fn remember(&mut self, ids: &[String]) {
        self.basket = ids.iter().filter(|id| self.knows(id)).cloned().collect();
    }
    fn loaded(&mut self, id: &str) -> Result<&mut Api> {
        self.require_complete()?;
        self.read_loaded(id)
    }
    fn read_loaded(&mut self, id: &str) -> Result<&mut Api> {
        if !self.knows(id) {
            return Err("請在目前圖庫重新選擇照片。".into());
        }
        self.reader()
    }
    fn check_draft(&self, id: &str, token: &str) -> Result<()> {
        if self.knows(id)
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
    // Fail closed for all management commands, even if invoked outside
    // the UI or after changing the OAuth permission on this session.
    fn require_complete(&self) -> Result<()> {
        if self.gap.is_some() {
            return Err("相簿清單尚未完整，請先按「更新清單」。目前可瀏覽及選片。".into());
        }
        Ok(())
    }
    fn api(&mut self) -> Result<&mut Api> {
        self.require_complete()?;
        self.reader()
    }
    fn reader(&mut self) -> Result<&mut Api> {
        self.api.as_mut().ok_or_else(|| "請先連線".into())
    }
    fn accept_catalog(&mut self, albums: Vec<Album>, gap: Option<CatalogGap>) -> Login {
        self.albums = albums.iter().map(|a| a.id.clone()).collect();
        self.index = albums.clone();
        self.gap = gap;
        self.scan = None;
        Login { albums, gap }
    }
    fn list(&mut self) -> Result<Vec<Album>> {
        self.removal = None;
        let albums = self.reader()?.albums()?;
        Ok(self.accept_catalog(albums, None).albums)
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
// Progress events may arrive after invoke resolves. Return the operation
// state with the result so that a delayed event cannot suppress verification.
#[derive(serde::Serialize, Debug)]
struct AlbumReceipt {
    #[serde(skip_serializing_if = "HashSet::is_empty")]
    skipped: HashSet<String>,
    existing: usize,
    #[serde(rename = "existingIds")]
    existing_ids: HashSet<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removal: Option<RemovalProgress>,
    created: Option<String>,
    error: Option<String>,
}
fn record_album(
    send: impl Fn(AlbumProgress),
    run: impl FnOnce(&dyn Fn(AlbumProgress)) -> Result<()>,
) -> Result<AlbumReceipt> {
    let writing = std::cell::Cell::new(false);
    let created = std::cell::RefCell::new(None);
    let outcome = run(&|event| {
        if event.writing {
            writing.set(true);
        }
        if let Some(id) = &event.created {
            *created.borrow_mut() = Some(id.clone());
        }
        send(event);
    });
    // A successful live preflight may prove every requested ID is already
    // present. Preflight failures still must never trigger write recovery.
    let error = match outcome {
        Ok(()) => None,
        Err(e) if !writing.get() => return Err(e),
        Err(e) => Some(e),
    };
    Ok(AlbumReceipt {
        skipped: HashSet::new(),
        removal: None,
        created: created.into_inner(),
        existing: 0,
        existing_ids: HashSet::new(),
        error,
    })
}
#[tauri::command]
async fn login(state: tauri::State<'_, Store>, access: Access, change: bool) -> Result<Login> {
    work(state, move |lib| {
        let api = flickr_core::auth::desktop_login(access, change, lib.api.as_ref(), |url| {
            open::that(url).map_err(|_| "無法開啟預設瀏覽器".into())
        })?;
        if let Some(old) = &lib.api {
            if !old.same_account(&api) {
                return Err("切換權限必須使用同一帳號。請先中斷連線再切換帳號。".into());
            }
            lib.removal = None;
            if !api.access().can_write() {
                lib.uploads.clear();
            }
            lib.api = Some(api);
            return Ok(Login {
                albums: lib.index.clone(),
                gap: lib.gap,
            });
        }
        let mut next = Library {
            api: Some(api),
            ..Default::default()
        };
        let (albums, gap) = next.reader()?.login_catalog()?;
        let result = next.accept_catalog(albums, gap);
        *lib = next;
        Ok(result)
    })
    .await
}
#[tauri::command]
async fn account_id(state: tauri::State<'_, Store>) -> Result<String> {
    work(state, |lib| Ok(lib.reader()?.account_id().to_owned())).await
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
// A small comparison of the account's first page detects new uploads
// without replacing the active view or authorizing new IDs for edits.
#[tauri::command]
async fn index_head(state: tauri::State<'_, Store>) -> Result<(u64, Vec<String>)> {
    work(state, |lib| {
        let head = lib.reader()?.index_page("", 1)?;
        Ok((head.total, head.photos.into_iter().map(|p| p.id).collect()))
    })
    .await
}
// Read-only weekly inventory. Never change the active view, scan or edit IDs.
#[tauri::command]
async fn cache_page(
    state: tauri::State<'_, Store>,
    page: u64,
) -> Result<(Vec<Photo>, u64, u64, Vec<String>)> {
    if !(1..=3000).contains(&page) {
        return Err("快取頁碼無效".into());
    }
    work(state, move |lib| {
        let result = lib.reader()?.index_page("", page)?;
        Ok((result.photos, result.total, result.pages, result.videos))
    })
    .await
}
#[tauri::command]
async fn photos(
    state: tauri::State<'_, Store>,
    album: String,
    page: u64,
    kept: Vec<String>,
) -> Result<(Vec<Photo>, u64, u64, Vec<String>)> {
    work(state, move |lib| {
        if page == 0
            || (!album.is_empty() && !lib.albums.contains(&album))
            || (page != 1 && album != lib.source)
        {
            return Err("請重新載入相簿".into());
        }
        let result = lib.reader()?.index_page(&album, page)?;
        if page == 1 {
            lib.remember(&kept);
            lib.scan = None;
            lib.source = album;
            lib.ids.clear()
        }
        lib.ids.extend(result.photos.iter().map(|p| p.id.clone()));
        Ok((result.photos, result.total, result.pages, result.videos))
    })
    .await
}
// Date search cannot establish album membership. Only return IDs in the active
// server index, and never authorize a write solely because a date search found it.
#[tauri::command]
async fn reload_day(
    state: tauri::State<'_, Store>,
    scope: HashSet<String>,
    day: String,
    page: u64,
) -> Result<(Vec<Photo>, u64, u64, u64)> {
    work(state, move |lib| {
        // Cached albums may be reopened without another page-one request.
        // Intersect the requested date group with IDs issued in this session.
        if scope.is_empty() || !scope.iter().all(|id| lib.knows(id)) {
            return Err("日期索引已變動，請重新載入相簿。".into());
        }
        let mut p = lib.reader()?.taken_page(&day, page)?;
        let count = (p.photos.len() + p.videos.len()) as u64;
        p.photos.retain(|x| scope.contains(&x.id));
        Ok((p.photos, p.total, p.pages, count))
    })
    .await
}
#[tauri::command]
async fn unfiled_step(
    state: tauri::State<'_, Store>,
    restart: bool,
    kept: Vec<String>,
) -> Result<Report> {
    work(state, move |lib| {
        lib.require_complete()?;
        if restart {
            lib.remember(&kept);
            lib.ids.clear();
            lib.source = SOURCE.into();
            lib.scan = Some(Scan::new(&lib.index));
        }
        let mut scan = lib.scan.take().ok_or("請重新核對無相簿媒體。")?;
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
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Destination {
    Existing {
        id: String,
        #[serde(default)]
        overlap: usize,
    },
    Create {
        title: String,
        description: String,
    },
}

// Each photo has exactly one explicit removal source. The complete set of
// targets is verified before the first source is detached.
fn validate_sources(
    mode: &str,
    target: Option<&Destination>,
    ids: &[String],
    groups: &[(String, Vec<String>)],
    albums: &HashSet<String>,
) -> Result<()> {
    let to = match (mode, target) {
        ("remove", None) | ("add" | "move", Some(Destination::Create { .. })) => None,
        ("add" | "move", Some(Destination::Existing { id, .. })) if albums.contains(id) => Some(id),
        _ => return Err("請確認目標相簿。".into()),
    };
    let unique: HashSet<_> = ids.iter().collect();
    let mut assigned = HashSet::new();
    let mut sources = HashSet::new();
    if ids.is_empty() || unique.len() != ids.len() || ids.len() > 2900 {
        return Err("請確認目標相簿與作業區照片。".into());
    }
    for (from, part) in groups {
        if Some(from) == to
            || !albums.contains(from)
            || !sources.insert(from)
            || part.is_empty()
            || part.iter().any(|id| !assigned.insert(id))
        {
            return Err("請檢查來源相簿及重複照片。".into());
        }
    }
    if (mode == "add" && !groups.is_empty()) || (mode != "add" && assigned != unique) {
        return Err("來源與作業區不一致。".into());
    }
    Ok(())
}
// Keep a server-side receipt even if the UI progress channel is closed.
// A lost response leaves only the dispatched chunk uncertain.
#[derive(Default, Debug, serde::Serialize)]
struct RemovalProgress {
    confirmed: Vec<String>,
    attempted: Vec<String>,
    #[serde(skip)]
    pending_read: Option<String>,
}
impl RemovalProgress {
    fn run(
        &mut self,
        ids: &[String],
        report: &dyn Fn(AlbumProgress),
        send: impl FnOnce(&dyn Fn(AlbumProgress)) -> Result<usize>,
    ) -> Result<()> {
        let sent = std::cell::Cell::new(0usize);
        let result = send(&|event| {
            if event.writing {
                sent.set((sent.get() + flickr_core::REMOVE_BATCH).min(ids.len()));
            }
            report(event);
        });
        if let Err(error) = result {
            self.attempted.extend_from_slice(&ids[..sent.get()]);
            return Err(error);
        }
        self.confirmed.extend_from_slice(ids);
        Ok(())
    }

    // A delayed read on one source must not strand the other approved
    // groups after a successful target gate. Never replay a dispatched ID.
    fn move_group(&mut self, result: Result<()>) -> Result<bool> {
        match result {
            Ok(()) => Ok(true),
            Err(error) if flickr_core::awaiting_source_read(&error) => {
                self.pending_read.get_or_insert(error);
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }
}

fn check_source_selection(
    mode: &str,
    excluded: HashSet<String>,
    skipped: &mut HashSet<String>,
) -> Result<()> {
    if mode == "move" && !excluded.is_empty() {
        return Err(format!(
            "有 {} 筆選片不在指定來源，整批尚未轉移。請檢查來源相簿及作業區選片。",
            excluded.len()
        ));
    }
    skipped.extend(excluded);
    Ok(())
}

fn narrow_removal(
    groups: &mut Vec<(String, Vec<String>)>,
    skipped: &HashSet<String>,
) -> Result<()> {
    for (_, part) in groups.iter_mut() {
        part.retain(|id| !skipped.contains(id));
    }
    groups.retain(|(_, part)| !part.is_empty());
    if groups.is_empty() {
        return Err(format!(
            "來源已無符合項目。Flickr 逐筆確認 {} 筆皆不在指定來源，未送出解除。",
            skipped.len()
        ));
    }
    Ok(())
}

#[tauri::command]
async fn apply_batch(
    state: tauri::State<'_, Store>,
    mode: String,
    origins: Vec<(String, Vec<String>)>,
    target: Option<Destination>,
    ids: Vec<String>,
    on_progress: tauri::ipc::Channel<AlbumProgress>,
) -> Result<AlbumReceipt> {
    work(state, move |lib| {
        validate_sources(&mode, target.as_ref(), &ids, &origins, &lib.albums)?;
        if !ids.iter().all(|id| lib.knows(id)) || !lib.api()?.access().can_write() {
            return Err("請核對相片來源及編輯權限。".into());
        }
        lib.basket.extend(ids.iter().cloned());
        let index = lib.index.clone();
        let mut origins = origins;
        let mut skipped = HashSet::new();
        let mut removal = RemovalProgress::default();
        let mut existing = 0;
        let mut existing_ids = HashSet::new();
        let mut receipt = record_album(
            |event| {
                let _ = on_progress.send(event);
            },
            |report| {
                let adds = if mode == "remove" {
                    0
                } else {
                    ids.len() + ids.len().div_ceil(500)
                };
                for (from, part) in &origins {
                    let api = lib.api()?;
                    let result = api
                        .source_exclusions(mode == "move", from, part, &index, report)
                        .and_then(|excluded| check_source_selection(&mode, excluded, &mut skipped));
                    result.map_err(|e| {
                        format!(
                            "來源未核實，尚未變更。來源相簿 {from} · {}",
                            e.replace("目標仍有", "來源仍有")
                        )
                    })?;
                }
                if mode == "remove" {
                    narrow_removal(&mut origins, &skipped)?;
                }
                let removes: usize = origins
                    .iter()
                    .map(|(_, part)| part.len().div_ceil(flickr_core::REMOVE_BATCH) + 1)
                    .sum();
                if flickr_core::used()? + adds + removes > 3000 {
                    return Err("本小時剩餘額度不足，尚未變更。".into());
                }
                // Both paths read back every selected ID (including the cover)
                // before any source membership can be removed.
                if let Some(destination) = target {
                    let to = match destination {
                        Destination::Create { title, description } => {
                            lib.api()?
                                .create_album(&title, &description, &ids, report)?
                        }
                        Destination::Existing { id, overlap } => {
                            existing = lib.api()?.add_selection(
                                &id,
                                &ids,
                                &index,
                                overlap,
                                &mut existing_ids,
                                report,
                            )?;
                            id
                        }
                    };
                    if lib.source == SOURCE {
                        for id in &ids {
                            lib.ids.remove(id);
                        }
                    }
                    if lib.source == to {
                        lib.ids.extend(ids.iter().cloned());
                    }
                }
                for (i, (from, part)) in origins.iter().enumerate() {
                    report(AlbumProgress {
                        retry: false,
                        text: format!("正在解除來源相簿 {} / {}", i + 1, origins.len()),
                        created: None,
                        writing: false,
                    });
                    let result = removal.run(part, report, |progress| {
                        lib.api()?
                            .change("remove", from, "", part, &index, progress)
                    });
                    if mode == "move" {
                        if !removal.move_group(result)? {
                            continue;
                        }
                    } else {
                        result?;
                    }
                    if *from == lib.source {
                        for id in part {
                            lib.ids.remove(id);
                        }
                    }
                }
                removal.pending_read.take().map_or(Ok(()), Err)
            },
        )?;
        receipt.existing = existing;
        receipt.existing_ids = existing_ids;
        receipt.skipped = skipped;
        if receipt.error.is_some() && !origins.is_empty() {
            receipt.removal = Some(removal);
        }
        Ok(receipt)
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
#[derive(serde::Serialize)]
struct MemberPage {
    ids: Vec<String>,
    videos: Vec<String>,
    total: u64,
    pages: u64,
}

// One read per command so foreground edits can run between background pages.
// Reader::page also checks the signed-in owner and the returned album ID.
#[tauri::command]
async fn member_page(
    state: tauri::State<'_, Store>,
    album: String,
    page: u64,
) -> Result<MemberPage> {
    if album.is_empty() || !(1..=3000).contains(&page) {
        return Err("相簿或頁碼無效。".into());
    }
    work(state, move |lib| {
        let row = lib.reader()?.page(&album, page, true)?;
        Ok(MemberPage {
            ids: row.photos.into_iter().map(|p| p.id).collect(),
            videos: row.videos,
            total: row.total,
            pages: row.pages,
        })
    })
    .await
}
#[tauri::command]
async fn photo_albums(state: tauri::State<'_, Store>, id: String) -> Result<Vec<String>> {
    work(state, move |lib| {
        lib.read_loaded(&id)?
            .sets(&id)
            .map_err(|e| format!("flickr.photos.getAllContexts · 項目 {id} · {e}"))
    })
    .await
}
#[tauri::command]
async fn check_sync(state: tauri::State<'_, Store>, id: String) -> Result<SyncStatus> {
    work(state, move |lib| {
        let api = lib.reader()?;
        let info = api.lookup_media(&id)?;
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
    work(state, move |lib| lib.read_loaded(&id)?.info(&id)).await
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
async fn delete_media(
    state: tauri::State<'_, Store>,
    id: String,
    revision: String,
    confirmation: String,
    video: bool,
) -> Result<()> {
    work(state, move |lib| {
        if lib
            .api()?
            .trash_contains_any(&HashSet::from([id.clone()]))?
        {
            return Err("請從待刪除相簿永久刪除該項目。".into());
        }
        lib.loaded(&id)?
            .delete_media(&id, &revision, video, &confirmation)?;
        lib.ids.remove(&id);
        lib.basket.remove(&id);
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
fn album_url(owner: &str, id: &str) -> Result<String> {
    let numeric = |s: &str| !s.is_empty() && s.len() <= 31 && s.bytes().all(|c| c.is_ascii_digit());
    if !numeric(id)
        || !owner
            .split_once("@N")
            .is_some_and(|(user, suffix)| numeric(user) && numeric(suffix))
    {
        return Err("識別碼無效".into());
    }
    Ok(format!(
        "https://www.flickr.com/photos/{owner}/albums/{id}/"
    ))
}
#[tauri::command]
async fn view_album(state: tauri::State<'_, Store>, id: String) -> Result<()> {
    let url = work(state, move |lib| {
        if !lib.albums.contains(&id) {
            return Err("識別碼無效".into());
        }
        album_url(lib.reader()?.account_id(), &id)
    })
    .await?;
    open::that(url).map_err(|_| "無法開啟網址".into())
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
async fn cached_thumbnail(url: String) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || flickr_core::thumbnail(&url))
        .await
        .map_err(|_| "縮圖載入中斷")?
}
#[tauri::command]
async fn usage() -> Result<usize> {
    tauri::async_runtime::spawn_blocking(flickr_core::used)
        .await
        .map_err(|_| "查詢用量失敗".to_string())?
}
#[cfg(target_os = "macos")]
fn prefers_english() -> bool {
    objc2_foundation::NSLocale::preferredLanguages()
        .firstObject()
        .is_some_and(|v| !v.to_string().to_ascii_lowercase().starts_with("zh"))
}

#[cfg(target_os = "windows")]
fn prefers_english() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    // SAFETY: This Win32 query takes no arguments and returns a LANGID by value.
    let language = unsafe { GetUserDefaultUILanguage() };
    language & 0x03ff != 0x04
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn prefers_english() -> bool {
    !std::env::var("LANG").unwrap_or_default().starts_with("zh")
}

#[tauri::command]
fn display_language() -> &'static str {
    flickr_core::locale::language()
}

fn main() {
    flickr_core::locale::initialize(prefers_english());
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Err(err) = tray::install(app) {
                eprintln!("無法啟用狀態列圖示，保留系統最小化功能。{err}");
            }
            Ok(())
        })
        .manage(download::Destination::default())
        .manage(upload::Drops::default())
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
            {
                upload::dropped(&webview.window(), paths, position.x, position.y);
            }
        })
        .manage(Store::default())
        .manage(slideshow::Shows::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
            {
                upload::dropped(window, paths, position.x, position.y);
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                for label in ["slideshow", tray::QUICK] {
                    if let Some(child) = window.get_webview_window(label) {
                        let _ = child.destroy();
                    }
                }
            }
        })
        .manage(flickr_core::trash::Startup::default())
        .manage(album_admin::Stop::default())
        .invoke_handler(tauri::generate_handler![
            display_language,
            upload::select_uploads,
            upload::forget_uploads,
            download::download_folder,
            download::download_media,
            upload::upload_media,
            trash::trash_action,
            login,
            account_id,
            cached_thumbnail,
            slideshow::open_slideshow,
            slideshow::slideshow_data,
            slideshow::slide_original,
            slideshow::move_slideshow,
            slideshow::close_slideshow,
            slideshow::clear_originals,
            updates::check_update,
            updates::install_update,
            updates::open_download_page,
            key_saved,
            forget_key,
            album_admin::preview_album_removal,
            album_admin::manage_album,
            album_admin::order_albums,
            album_admin::cover_page,
            album_admin::set_album_cover,
            album_admin::stop_album_work,
            album_admin::discard_album_preview,
            logout,
            refresh,
            photos,
            index_head,
            cache_page,
            unfiled_step,
            reload_day,
            apply_batch,
            member_page,
            photo_albums,
            check_sync,
            photo_info,
            rename_photo,
            delete_media,
            download_exif,
            save_exif,
            replace_photo,
            discard_exif,
            view_photo,
            view_album,
            usage
        ])
        .run(tauri::generate_context!())
        .expect("Tauri runtime");
}

#[cfg(test)]
mod basket_tests {
    use super::*;
    #[test]
    fn album_page_uses_exact_flickr_ids() {
        assert_eq!(
            album_url("123@N00", "72177722233344455").unwrap(),
            "https://www.flickr.com/photos/123@N00/albums/72177722233344455/"
        );
        for id in ["", "local:1", "1/../2", "123?x", "123#x"] {
            assert!(album_url("123@N00", id).is_err());
        }
        assert!(album_url("../123@N00", "1").is_err());
    }
    #[test]
    fn provisional_login_has_only_loaded_album_ids_and_no_management_until_full_refresh() {
        let mut lib = Library::default();
        let row = Album {
            id: "11".into(),
            title: "旅行".into(),
            count: 1,
            videos: None,
            created: None,
            cover: String::new(),
            updated: None,
        };
        let result = lib.accept_catalog(
            vec![row.clone()],
            Some(CatalogGap {
                reported: 2,
                received: 1,
            }),
        );
        assert!(lib.albums.contains("11") && !lib.albums.contains("22"));
        assert!(lib.require_complete().is_err());
        assert!(lib.api().err().unwrap().contains("更新清單"));
        let wire = serde_json::to_value(result).unwrap();
        assert_eq!(wire["gap"]["reported"], 2);
        assert_eq!(wire["albums"][0]["id"], "11");
        let ready = lib.accept_catalog(
            vec![Album {
                id: "22".into(),
                ..row
            }],
            None,
        );
        assert!(lib.require_complete().is_ok());
        assert!(ready.gap.is_none());
        assert!(!lib.albums.contains("11") && lib.albums.contains("22"));
    }
    #[test]
    fn receipt_distinguishes_preflight_and_write_failures_without_progress_delivery() {
        let before = record_album(|_| {}, |_| Err("preflight".into()));
        assert_eq!(before.unwrap_err(), "preflight");
        let after = record_album(
            |_| {},
            |report| {
                report(AlbumProgress {
                    retry: false,
                    text: "send".into(),
                    created: None,
                    writing: true,
                });
                report(AlbumProgress {
                    retry: true,
                    text: "read".into(),
                    created: Some("33".into()),
                    writing: false,
                });
                Err("delayed".into())
            },
        )
        .unwrap();
        assert_eq!(after.created.as_deref(), Some("33"));
        assert_eq!(after.error.as_deref(), Some("delayed"));
    }
    #[test]
    fn move_never_silently_narrows_a_mixed_selection() {
        let excluded = HashSet::from(["1".to_string()]);
        let mut skipped = HashSet::new();
        assert!(check_source_selection("move", excluded.clone(), &mut skipped).is_err());
        assert!(skipped.is_empty());
        check_source_selection("move", HashSet::new(), &mut skipped).unwrap();
        check_source_selection("remove", excluded.clone(), &mut skipped).unwrap();
        assert_eq!(skipped, excluded);
    }
    #[test]
    fn removal_only_dispatches_live_sources_and_never_an_empty_batch() {
        let mut groups = vec![
            ("a".into(), vec!["1".into(), "2".into()]),
            ("b".into(), vec!["3".into()]),
        ];
        narrow_removal(&mut groups, &HashSet::from(["1".into(), "3".into()])).unwrap();
        assert_eq!(groups, vec![("a".to_string(), vec!["2".to_string()])]);
        assert!(narrow_removal(&mut groups, &HashSet::from(["2".into()])).is_err());
    }
    #[test]
    fn a_slow_first_source_keeps_its_receipt_while_the_second_completes() {
        let mut progress = RemovalProgress::default();
        let mut sent = vec![];
        for id in ["1", "2"] {
            let result = progress.run(&[id.to_owned()], &|_| {}, |report| {
                sent.push(id);
                report(AlbumProgress {
                    text: "remove".into(),
                    created: None,
                    writing: true,
                    retry: false,
                });
                if id == "1" {
                    Err("Flickr 已接受解除，尚未核實。相簿分頁筆數不符。".into())
                } else {
                    Ok(1)
                }
            });
            assert_eq!(progress.move_group(result).unwrap(), id == "2");
        }
        assert_eq!(sent, ["1", "2"]);
        assert_eq!(progress.confirmed, ["2"]);
        assert_eq!(progress.attempted, ["1"]);
        assert!(progress.pending_read.is_some());
        assert!(progress.move_group(Err("timeout".into())).is_err());
    }
    #[test]
    fn failed_removal_records_only_dispatched_ids() {
        let mut progress = RemovalProgress::default();
        let ids: Vec<String> = (1..=120).map(|i| i.to_string()).collect();
        progress.run(&["121".into()], &|_| {}, |_| Ok(1)).unwrap();
        assert!(progress
            .run(&ids, &|_| {}, |report| {
                for writing in [true, false, true] {
                    report(AlbumProgress {
                        writing,
                        retry: false,
                        created: None,
                        text: String::new(),
                    });
                }
                Err("lost response".into())
            })
            .is_err());
        assert_eq!(progress.confirmed, ["121"]);
        assert_eq!(progress.attempted, ids[..100]);
    }
    #[test]
    fn adding_to_existing_or_new_album_forbids_removing_any_source() {
        let albums = HashSet::from(["11".into(), "22".into()]);
        let ids = vec!["1".into()];
        for target in [
            Destination::Existing {
                overlap: 0,
                id: "22".into(),
            },
            Destination::Create {
                title: "旅行".into(),
                description: String::new(),
            },
        ] {
            assert!(validate_sources("add", Some(&target), &ids, &[], &albums).is_ok());
            assert!(validate_sources(
                "add",
                Some(&target),
                &ids,
                &[("11".into(), ids.clone())],
                &albums
            )
            .is_err());
        }
    }
    #[test]
    fn selection_cannot_import_unloaded_ids() {
        let mut lib = Library::default();
        lib.ids.insert("1".into());
        lib.remember(&["1".into(), "99".into()]);
        lib.ids.clear();
        assert!(lib.knows("1"));
        assert!(!lib.knows("99"));
        lib.remember(&[]);
        assert!(!lib.knows("1"));
    }
    #[test]
    fn draft_move_checks_sources_before_creating_the_destination() {
        let albums = HashSet::from(["11".into(), "22".into()]);
        let target = Destination::Create {
            title: "新相簿".into(),
            description: String::new(),
        };
        let ids = ["2".into(), "1".into()]; // second photo chosen as cover
        let groups = [
            ("11".into(), vec!["1".into()]),
            ("22".into(), vec!["2".into()]),
        ];
        let validate =
            |mode, dest, sources: &[_]| validate_sources(mode, dest, &ids, sources, &albums);
        assert!(validate("move", Some(&target), &groups).is_ok());
        assert!(validate("move", Some(&target), &groups[..1]).is_err());
        assert!(validate("move", None, &groups).is_err());
        assert!(validate("remove", Some(&target), &groups).is_err());
        assert!(validate("remove", None, &groups).is_ok());
        assert!(validate("add", Some(&target), &[]).is_ok());
        assert!(validate("add", Some(&target), &groups).is_err());
        let local = Destination::Existing {
            overlap: 0,
            id: "@local-3".into(),
        };
        assert!(validate("move", Some(&local), &groups).is_err());
    }
    #[test]
    fn move_requires_an_exact_partition_of_known_sources() {
        let albums = HashSet::from(["11".into(), "22".into(), "33".into()]);
        let ids = ["1".into(), "2".into()];
        let part = |a: &str, p: &str| (a.to_owned(), vec![p.to_owned()]);
        let existing = Some(Destination::Existing {
            overlap: 0,
            id: "33".into(),
        });
        let check =
            |groups: &[_]| validate_sources("move", existing.as_ref(), &ids, groups, &albums);
        assert!(check(&[part("11", "1"), part("22", "2")]).is_ok());
        assert!(check(&[part("11", "1")]).is_err());
        for (a, p) in [
            ("22", "1"),
            ("11", "2"),
            ("33", "2"),
            ("99", "2"),
            ("22", "9"),
        ] {
            assert!(check(&[part("11", "1"), part(a, p)]).is_err());
        }
        assert!(validate_sources("add", existing.as_ref(), &ids, &[], &albums).is_ok());
        assert!(validate_sources(
            "add",
            existing.as_ref(),
            &["1".into(), "1".into()],
            &[],
            &albums
        )
        .is_err());
    }
}
