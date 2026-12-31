//! The Flickr photoset is authoritative. Local records bind restoration and
//! permanent deletion to the signed-in owner, enrollment and media version.
mod physical;
use crate::{
    check_id,
    edits::{delete_text, Info},
    quota,
    unfiled::Reader,
    Access, Album, Api, Result,
};
use chrono::Local;
pub(crate) use physical::Bin;
use physical::Physical;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Original {
    id: String,
    title: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Item {
    pub id: String,
    pub video: bool,
    title: String,
    date: String,
    thumb: String,
    uploaded: String,
    originals: Vec<Original>,
    added: i64,
    token: String,
    revision: String,
    held: bool,
    #[serde(default)]
    first_seen: Option<String>,
}
#[derive(Serialize, Deserialize, Default)]
struct Ledger {
    owner: String,
    #[serde(default)]
    bin: Option<Bin>,
    #[serde(default)]
    ticket: String,
    #[serde(default)]
    legacy: Vec<Item>,
    items: Vec<Item>,
    day: String,
    batch: Vec<String>,
    // The same deleted album can belong to multiple restores across restarts.
    replacements: HashMap<String, Option<String>>,
}
#[derive(Deserialize)]
pub struct Target {
    pub id: String,
    video: bool,
    token: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Open,
    List,
    Stage,
    Import,
    Restore,
    Purge,
    Empty,
}

#[derive(Serialize, Default)]
pub struct Outcome {
    pub items: Vec<Item>,
    legacy: Vec<Item>,
    album: Option<String>,
    pub deleted: Vec<String>,
    pub affected: HashSet<String>,
    pub restored: HashMap<String, Vec<String>>,
    staged: Vec<String>,
    deferred: usize,
    error: Option<String>,
}
#[derive(Clone)]
pub struct Startup {
    at: i64,
    day: String,
}
impl Default for Startup {
    fn default() -> Self {
        let now = Local::now();
        Self {
            at: now.timestamp_millis(),
            day: now.date_naive().to_string(),
        }
    }
}

struct Journal {
    data: Ledger,
    path: PathBuf,
    _lock: File,
}
fn io(e: impl std::fmt::Display) -> String {
    format!("待刪除相簿紀錄無法存取，已停止。{e}")
}
impl Journal {
    fn open(owner: &str) -> Result<Self> {
        let base = quota::directory()?.join("trash");
        let mut j = Self::in_dir(&base.join("flickr-v1"), owner)?;
        if !j.path.try_exists().map_err(io)? {
            // A local mark predates Flickr writes. Never upload or delete it
            // implicitly. Leave the old file intact for recovery.
            j.data.legacy = Self::in_dir(&base, owner)?.data.items;
            j.save()?;
        }
        Ok(j)
    }
    fn in_dir(dir: &Path, owner: &str) -> Result<Self> {
        if owner.is_empty() {
            return Err("尚未確認 Flickr 帳號".into());
        }
        fs::create_dir_all(dir).map_err(io)?;
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let name = URL_SAFE_NO_PAD.encode(Sha256::digest(owner.as_bytes()));
        let path = dir.join(format!("{name}.json"));
        let lock = File::options()
            .write(true)
            .read(true)
            .create(true)
            .truncate(false)
            .open(dir.join(format!("{name}.lock")))
            .map_err(io)?;
        lock.try_lock()
            .map_err(|_| "另一個視窗正在處理待刪除相簿，請稍後再試。")?;
        let data: Ledger = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ledger {
                owner: owner.to_string(),
                ..Default::default()
            },
            Err(e) => return Err(io(e)),
        };
        if data.owner != owner {
            return Err("待刪除相簿帳號不符，未執行操作。".into());
        }
        let mut ids = HashSet::new();
        let mut tokens = HashSet::new();
        for item in &data.items {
            check_id(&item.id)?;
            if !ids.insert(&item.id)
                || item.token.is_empty()
                || !tokens.insert(&item.token)
                || item.revision.is_empty()
            {
                return Err("待刪除相簿資料不完整，已停止。".into());
            }
        }
        Ok(Self {
            data,
            path,
            _lock: lock,
        })
    }
    fn save(&self) -> Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap()).map_err(io)?;
        serde_json::to_writer(&mut tmp, &self.data).map_err(io)?;
        tmp.as_file().sync_all().map_err(io)?;
        tmp.persist(&self.path).map_err(io)?;
        Ok(())
    }
}
impl Ledger {
    fn daily(&mut self, boot: &Startup) -> Vec<String> {
        // A day is reserved even if empty or connected in read-only mode.
        // Never refill the batch with later entries on reconnect or retry.
        if self.day < boot.day {
            self.ticket.clear();
            let mut items: Vec<_> = self
                .items
                .iter()
                .filter(|i| {
                    !i.held
                        && i.added < boot.at
                        && i.first_seen.as_ref().is_none_or(|day| day < &boot.day)
                })
                .collect();
            items.sort_by_key(|i| i.added);
            self.batch = items.iter().take(50).map(|i| i.token.clone()).collect();
            self.day.clone_from(&boot.day);
        }
        if self.day != boot.day {
            return vec![];
        }
        self.batch
            .iter()
            .take(50)
            .filter_map(|token| {
                self.items
                    .iter()
                    .find(|i| i.token == *token && !i.held && i.added < boot.at)
                    .map(|i| i.id.clone())
            })
            .collect()
    }
    fn selected(
        &self,
        action: &Action,
        targets: &[Target],
        confirmation: &str,
    ) -> Result<Vec<String>> {
        let error = "選取清單已變更，請重新開啟待刪除相簿。";
        let mut ids = HashSet::new();
        if targets.is_empty()
            || (matches!(action, Action::Empty) && targets.len() != self.items.len())
        {
            return Err(error.into());
        }
        let rows: HashMap<_, _> = self.items.iter().map(|i| (&i.id, i)).collect();
        for t in targets {
            check_id(&t.id)?;
            if !ids.insert(&t.id) {
                return Err(error.into());
            }
            if matches!(action, Action::Stage) {
                if rows.contains_key(&t.id) {
                    return Err(error.into());
                }
            } else {
                let row = rows.get(&t.id).ok_or(error)?;
                if row.video != t.video || t.token.as_ref() != Some(&row.token) {
                    return Err(error.into());
                }
            }
        }
        if matches!(action, Action::Purge | Action::Empty) {
            let verb = if matches!(action, Action::Empty) {
                "清空"
            } else {
                "永久刪除"
            };
            if confirmation != format!("{verb} {} 筆", targets.len()) {
                return Err("永久刪除確認文字不符。".into());
            }
        }
        Ok(targets.iter().map(|t| t.id.clone()).collect())
    }
}
// Validate membership snapshots against the signed-in catalogue, never
// reconstruct a missing title or match a replacement by title alone.
fn snapshot(info: Info, ids: Vec<String>, albums: &[Album]) -> Result<Item> {
    let originals = ids
        .into_iter()
        .map(|id| {
            let album = albums
                .iter()
                .find(|a| a.id == id)
                .ok_or("找不到原相簿名稱，請同步相簿後重試。")?;
            Ok(Original {
                id,
                title: album.title.clone(),
            })
        })
        .collect::<Result<_>>()?;
    Ok(Item {
        id: info.id,
        video: info.video,
        title: info.title,
        date: info.date,
        thumb: info.thumb,
        uploaded: info.uploaded,
        originals,
        added: Local::now().timestamp_millis(),
        token: uuid::Uuid::new_v4().to_string(),
        revision: info.revision,
        held: false,
        first_seen: None,
    })
}

// Keep the journal and the actual Flickr operations separate so that the
// full recovery and startup paths can be exercised without live media.
trait Cloud {
    fn access(&self) -> Access;
    fn quota(&self) -> Result<usize>;
    fn albums(&mut self) -> Result<Vec<Album>>;
    fn lookup_media(&mut self, id: &str) -> Result<Option<Info>>;
    fn sets(&mut self, id: &str) -> Result<Vec<String>>;
    fn exists(&mut self, id: &str) -> Result<bool>;
    fn add(&mut self, id: &str, photo: &str, albums: &[Album]) -> Result<()>;
    fn create(
        &mut self,
        title: &str,
        photo: &str,
        report: &dyn Fn(crate::AlbumProgress),
    ) -> Result<String>;
    fn delete(&mut self, row: &Item, revision: &str) -> Result<()>;
}
impl Cloud for Api {
    fn access(&self) -> Access {
        Api::access(self)
    }
    fn quota(&self) -> Result<usize> {
        crate::used()
    }
    fn albums(&mut self) -> Result<Vec<Album>> {
        Api::albums(self)
    }
    fn lookup_media(&mut self, id: &str) -> Result<Option<Info>> {
        Api::lookup_media(self, id)
    }
    fn sets(&mut self, id: &str) -> Result<Vec<String>> {
        Reader::sets(self, id)
    }
    fn exists(&mut self, id: &str) -> Result<bool> {
        self.album_exists(id)
    }
    fn add(&mut self, id: &str, photo: &str, albums: &[Album]) -> Result<()> {
        self.change("add", "", id, &[photo.to_owned()], albums, &|_| {})
            .map(|_| ())
    }
    fn create(
        &mut self,
        title: &str,
        photo: &str,
        report: &dyn Fn(crate::AlbumProgress),
    ) -> Result<String> {
        self.create_album(title, "", &[photo.to_owned()], report)
    }
    fn delete(&mut self, row: &Item, revision: &str) -> Result<()> {
        self.delete_media(
            &row.id,
            revision,
            row.video,
            &delete_text(&row.id, row.video),
        )
    }
}
fn restore(
    api: &mut impl Cloud,
    journal: &mut Journal,
    row: &Item,
    catalog: &mut Option<Vec<Album>>,
    affected: &mut HashSet<String>,
) -> Result<Vec<String>> {
    let info = api
        .lookup_media(&row.id)?
        .ok_or("Flickr 查無此項目，無法復原。")?;
    if info.video != row.video {
        return Err("媒體類型已變更，請核對原檔。".into());
    }
    let mut current = api.sets(&row.id)?;
    let bin = journal.data.bin.as_ref().ok_or("待刪除相簿已變更。")?;
    if !current.contains(&bin.id) {
        return Err("選片已不在待刪除相簿，未變更。".into());
    }
    current.retain(|id| id != &bin.id);
    // A local restore normally has no Flickr writes. Only fetch the catalogue
    // on the first missing original in the whole batch.
    let original_ids: HashSet<_> = row.originals.iter().map(|o| &o.id).collect();
    affected.extend(
        current
            .iter()
            .filter(|a| !original_ids.contains(a))
            .cloned(),
    );
    for original in &row.originals {
        if current.contains(&original.id) {
            continue;
        }
        affected.insert(original.id.clone());
        let id = match journal.data.replacements.get(&original.id) {
            Some(None) => {
                return Err(format!(
                    "建立「{}」結果未確認，已停止以免重複建立。",
                    original.title
                ))
            }
            Some(Some(id)) => id.clone(),
            None => original.id.clone(),
        };
        if current.contains(&id) {
            continue;
        }
        if !api.access().can_write() {
            return Err("需要編輯相簿權限才能補回原相簿。".into());
        }
        if catalog.is_none() {
            *catalog = Some(api.albums()?);
        }
        let albums = catalog.as_mut().ok_or("無法確認原相簿清單。")?;
        affected.insert(id.clone());
        if albums.iter().any(|a| a.id == id) || api.exists(&id)? {
            api.add(&id, &row.id, albums)?;
            current.push(id);
        } else {
            if original.title.trim().is_empty()
                || original.title.chars().count() > 255
                || original.title.chars().any(char::is_control)
            {
                return Err("原相簿名稱無效，無法重建。".into());
            }
            journal.data.replacements.insert(original.id.clone(), None);
            journal.save()?;
            let created = std::cell::RefCell::new(None);
            let sent = std::cell::Cell::new(false);
            let result = api.create(&original.title, &row.id, &|event| {
                if event.writing {
                    sent.set(true);
                }
                if event.created.is_some() {
                    created.replace(event.created);
                }
            });
            if let Some(new_id) = created.into_inner() {
                journal
                    .data
                    .replacements
                    .insert(original.id.clone(), Some(new_id));
                journal.save()?;
            } else if !sent.get() {
                journal.data.replacements.remove(&original.id);
                journal.save()?;
            }
            let new_id = result?;
            affected.insert(new_id.clone());
            albums.push(Album {
                id: new_id.clone(),
                title: original.title.clone(),
                count: u64::from(!row.video),
                videos: Some(u64::from(row.video)),
                created: None,
                cover: String::new(),
                updated: None,
            });
            current.push(new_id);
        }
    }
    Ok(current)
}
impl Api {
    pub fn trash_contains_any(&mut self, ids: &HashSet<String>) -> Result<bool> {
        let j = Journal::open(self.account_id())?;
        // Check live membership, including additions made on another device.
        let Some(bin) = self.locate(true, j.data.bin.as_ref())? else {
            return Ok(false);
        };
        if ids.len() == 1 {
            return Ok(Reader::sets(self, ids.iter().next().unwrap())?.contains(&bin.id));
        }
        Ok(self.members(&bin)?.iter().any(|p| ids.contains(&p.id)))
    }
    fn album_exists(&mut self, id: &str) -> Result<bool> {
        check_id(id)?;
        let user = self.account_id().to_owned();
        let Some(v) = self.request_optional(
            "flickr.photosets.getInfo",
            false,
            &[("photoset_id", id), ("user_id", &user)],
        )?
        else {
            return Ok(false);
        };
        if crate::txt(&v["photoset"]["owner"]) != user || crate::txt(&v["photoset"]["id"]) != id {
            return Err("原相簿擁有者不符，已停止復原。".into());
        }
        Ok(true)
    }
}

impl Api {
    pub fn trash_action(
        &mut self,
        action: Action,
        targets: Vec<Target>,
        confirmation: &str,
        boot: &Startup,
        progress: &crate::album_admin::Progress,
    ) -> Result<Outcome> {
        let journal = Journal::open(self.account_id())?;
        process(self, journal, action, targets, confirmation, boot, progress)
    }
}
// Read all pages before replacing the last complete result. A foreign album
// member is visible, but a listing alone is never authority to delete it.
fn reconcile(
    api: &mut (impl Cloud + Physical),
    j: &mut Journal,
    bin: Option<Bin>,
    progress: &crate::album_admin::Progress,
) -> Result<()> {
    let all = if let Some(ref b) = bin {
        api.members(b)?
    } else {
        vec![]
    };
    let same = j
        .data
        .bin
        .as_ref()
        .zip(bin.as_ref())
        .is_some_and(|(old, new)| old.same(new));
    let mut known = HashMap::new();
    if same {
        for item in &j.data.items {
            known.insert(item.id.clone(), item.clone());
        }
    }
    let mut next = Vec::with_capacity(all.len());
    let mut catalogue = None;
    let mut imported = Vec::new();
    let total = all.len();
    for p in all {
        if let Some(row) = known.remove(&p.id) {
            if row.video != p.video {
                return Err("待刪除相簿媒體類型已變更。".into());
            }
            next.push(row);
            continue;
        }
        let b = bin.as_ref().ok_or("相簿已變更。")?;
        if catalogue.is_none() {
            catalogue = Some(api.albums()?);
        }
        if (progress.stopped)() {
            return Err("已暫停核對待刪除相簿。".into());
        }
        if api.quota()? + 3 > 3000 {
            return Err("Flickr API 可用次數不足。已暫停待刪除相簿核對，請稍後重讀清單。".into());
        }
        (progress.send)(format!(
            "記錄首次讀取的版本與歸屬 · {} / {total}",
            next.len() + 1
        ));
        let info = api
            .lookup_media(&p.id)?
            .ok_or("無法讀取待刪除相簿的照片或影片。")?;
        let mut sets = api.sets(&p.id)?;
        if !sets.contains(&b.id) || info.video != p.video {
            return Err("待刪除相簿歸屬仍在更新，請重讀清單。".into());
        }
        sets.retain(|a| a != &b.id);
        let mut item = snapshot(info, sets, catalogue.as_deref().unwrap_or_default())?;
        item.first_seen = Some(Local::now().date_naive().to_string());
        imported.push(item.clone());
        next.push(item);
        // A large first read can exceed one quota window. Persist verified
        // snapshots periodically, but never run daily() on a partial read.
        if imported.len() == 20 {
            if !j.data.bin.as_ref().is_some_and(|old| old.same(b)) {
                j.data.items.clear();
                j.data.bin = bin.clone();
                j.data.replacements.clear();
                j.data.ticket.clear();
                j.data.batch.clear();
            }
            j.data.items.append(&mut imported);
            j.save()?;
        }
    }
    let live: HashSet<_> = next.iter().map(|p| &p.id).collect();
    j.data.legacy.retain(|p| !live.contains(&p.id));
    if !same {
        j.data.batch.clear();
        j.data.ticket.clear();
        j.data.replacements.clear();
    }
    j.data.items = next;
    j.data.bin = bin;
    j.save()
}
fn daily_batch(
    api: &mut (impl Cloud + Physical),
    j: &mut Journal,
    boot: &Startup,
    out: &mut Outcome,
) -> Result<Vec<String>> {
    let due = j.data.daily(boot);
    j.save()?;
    if due.is_empty() {
        return Ok(vec![]);
    }
    let b = j.data.bin.as_ref().ok_or("未找到待刪除相簿。")?;
    if b.day > boot.day || (b.day == boot.day && b.ticket != j.data.ticket) {
        return Ok(vec![]);
    }
    if api.access() != Access::Delete {
        out.deferred = due.len();
        return Ok(vec![]);
    }
    if b.day < boot.day {
        let next = b.reserve(&boot.day);
        j.data.ticket.clone_from(&next.ticket);
        j.save()?;
        api.reserve(b, &next)?;
        j.data.bin = Some(next);
        j.save()?;
    }
    Ok(due)
}
fn process(
    api: &mut (impl Cloud + Physical),
    mut journal: Journal,
    action: Action,
    targets: Vec<Target>,
    confirmation: &str,
    boot: &Startup,
    progress: &crate::album_admin::Progress,
) -> Result<Outcome> {
    let mut result = Outcome::default();
    let stage = matches!(action, Action::Stage | Action::Import);
    if (stage || matches!(action, Action::Restore)) && !api.access().can_write() {
        return Err("需要編輯相簿權限。".into());
    }
    let mut albums = if stage { Some(api.albums()?) } else { None };
    let bin = api.locate(
        !stage && !matches!(action, Action::Open),
        journal.data.bin.as_ref(),
    )?;
    reconcile(api, &mut journal, bin, progress)?;
    let ids = match action {
        Action::List => vec![],
        Action::Open => daily_batch(api, &mut journal, boot, &mut result)?,
        Action::Import => {
            if targets.len() != journal.data.legacy.len()
                || !targets.iter().zip(&journal.data.legacy).all(|(t, row)| {
                    t.id == row.id && t.video == row.video && t.token.as_ref() == Some(&row.token)
                })
                || confirmation != format!("移入 {} 筆", targets.len())
            {
                return Err("舊清單已變更，請重新確認。".into());
            }
            journal
                .data
                .selected(&Action::Stage, &targets, confirmation)?
        }
        _ => journal.data.selected(&action, &targets, confirmation)?,
    };
    if matches!(action, Action::Purge | Action::Empty) && api.access() != Access::Delete {
        return Err("永久刪除需要管理與刪除權限。".into());
    }
    // Protect the whole requested restore, including entries not yet visited
    // if a network or quota failure interrupts it.
    if matches!(action, Action::Restore) {
        let selected: HashSet<_> = ids.iter().collect();
        for row in &mut journal.data.items {
            if selected.contains(&row.id) {
                row.held = true;
            }
        }
        journal.save()?;
    }
    let verb = match action {
        Action::Stage | Action::Import => "移入 Flickr 待刪除相簿",
        Action::Restore => "復原",
        Action::Open => "每日清理",
        _ => "永久刪除",
    };
    for (pos, id) in ids.iter().enumerate() {
        if (progress.stopped)() {
            result.error = Some("已停止後續處理。".into());
            break;
        }
        (progress.send)(format!("{verb} · 第 {} / {} 筆", pos + 1, ids.len()));
        let step = (|| -> Result<()> {
            if api.quota()? + 5 > 3000 {
                return Err("本機 API 額度不足，保留未完成項目。".into());
            }
            if stage {
                let info = api.lookup_media(id)?.ok_or("無法確認 Flickr 項目。")?;
                if info.video != targets[pos].video {
                    return Err("媒體類型已變更。".into());
                }
                let sets = api.sets(id)?;
                if journal
                    .data
                    .bin
                    .as_ref()
                    .is_some_and(|b| sets.contains(&b.id))
                {
                    return Err("選片已在待刪除相簿，請重讀清單。".into());
                }
                let mut item = snapshot(info, sets, albums.as_deref().unwrap_or_default())?;
                if matches!(action, Action::Import) {
                    let old = journal
                        .data
                        .legacy
                        .iter()
                        .find(|p| p.id == *id)
                        .ok_or("舊清單已變更。")?;
                    if old.revision != item.revision {
                        return Err("舊清單中的原檔版本已變更，未移入。".into());
                    }
                    item.originals = old.originals.clone();
                    item.held = old.held;
                }
                let b = api.enqueue(journal.data.bin.as_ref(), id)?;
                if journal.data.bin.is_none() {
                    journal.data.bin = Some(b.clone());
                    journal.save()?;
                }
                // Confirm by photo ID, never by the possibly stale album total.
                let mut confirmed = false;
                for attempt in 0..3 {
                    if attempt > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(attempt * 450));
                    }
                    if api.sets(id)?.contains(&b.id) {
                        confirmed = true;
                        break;
                    }
                }
                if !confirmed {
                    return Err("Flickr 尚未確認移入，請重讀清單，勿重送。".into());
                }
                journal.data.items.push(item);
                journal.data.legacy.retain(|p| p.id != *id);
                journal.save()?;
                result.staged.push(id.clone());
                return Ok(());
            }
            let i = journal
                .data
                .items
                .iter()
                .position(|row| row.id == *id)
                .ok_or("選片已變更。")?;
            let row = journal.data.items[i].clone();
            // A crash after a write must not cause an unattended retry.
            if !journal.data.items[i].held {
                journal.data.items[i].held = true;
                journal.save()?;
            }
            let bin = journal.data.bin.clone().ok_or("未核對待刪除相簿。")?;
            if matches!(action, Action::Restore) {
                let current = restore(api, &mut journal, &row, &mut albums, &mut result.affected)?;
                api.detach(&bin, id)?;
                result.restored.insert(id.clone(), current);
            } else {
                // The saved revision is the authorization boundary. delete_media
                // already reads the current owner, media type and revision once,
                // immediately before the write, then verifies disappearance.
                if !api.sets(id)?.contains(&bin.id) {
                    return Err("選片已從待刪除相簿移出，未刪除。".into());
                }
                api.check(&bin)?;
                api.delete(&row, &row.revision).map_err(|e| {
                    if e.contains("版本已變更") {
                        format!("{e} 如仍要刪除，請先復原，核對原檔後重新移入待刪除相簿。")
                    } else {
                        e
                    }
                })?;
                result.deleted.push(id.clone());
            }
            journal.data.items.remove(i);
            journal.save()
        })();
        if let Err(e) = step {
            result.error = Some(format!(
                "{verb}在項目 {id} 停止。{e} 請核對結果，未確認項目不會自動重送。"
            ));
            break;
        }
    }
    result.album = journal.data.bin.map(|b| b.id);
    result.legacy = journal.data.legacy;
    result.items = journal.data.items;
    result.items.sort_by_key(|i| i.added);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn another_machine_lists_and_restores_live_video_without_copying_local_state() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let mut remote = Fake::default();
        run(
            a.path(),
            &mut remote,
            Action::Stage,
            vec![target(&row(2))],
            "",
            "A",
        );
        let other = run(b.path(), &mut remote, Action::List, vec![], "", "A");
        assert_eq!(other.items.len(), 1);
        assert!(other.items[0].video);
        let restored = run(
            b.path(),
            &mut remote,
            Action::Restore,
            vec![target(&other.items[0])],
            "",
            "A",
        );
        assert_eq!(restored.restored["2"], ["10", "20", "30"]);
        let next = run(a.path(), &mut remote, Action::Open, vec![], "", "B");
        assert!(next.items.is_empty() && remote.deleted.is_empty());
    }
    use crate::{album_admin::Progress, AlbumProgress};
    fn album(id: &str) -> Album {
        Album {
            id: id.into(),
            title: format!("相簿{id}"),
            count: 1,
            videos: Some(0),
            created: None,
            cover: String::new(),
            updated: None,
        }
    }
    fn info(id: &str) -> Info {
        Info {
            id: id.into(),
            date: String::new(),
            uploaded: String::new(),
            thumb: String::new(),
            title: "測試".into(),
            revision: format!("rev{id}"),
            video: id == "2",
            format: String::new(),
        }
    }
    fn row(n: usize) -> Item {
        let mut row = snapshot(info(&n.to_string()), vec![], &[]).unwrap();
        row.added = n as i64;
        row
    }
    fn target(p: &Item) -> Target {
        Target {
            id: p.id.clone(),
            video: p.video,
            token: Some(p.token.clone()),
        }
    }
    fn boot(day: &str) -> Startup {
        Startup {
            day: day.into(),
            at: i64::MAX,
        }
    }
    #[derive(Default)]
    struct Fake {
        bin: Option<Bin>,
        queued: Vec<String>,
        detach_error: bool,
        read_only: bool,
        restoring: bool,
        list_calls: usize,
        info_calls: usize,
        fail: bool,
        deleted: Vec<String>,
        creates: Vec<String>,
        adds: Vec<(String, String)>,
    }
    impl Physical for Fake {
        fn locate(&mut self, _: bool, _: Option<&Bin>) -> Result<Option<Bin>> {
            Ok(self.bin.clone())
        }
        fn members(&mut self, _: &Bin) -> Result<Vec<crate::Photo>> {
            Ok(self
                .queued
                .iter()
                .map(|id| crate::Photo {
                    id: id.clone(),
                    title: "測試".into(),
                    video: id == "2",
                    album: None,
                    thumb: String::new(),
                    date: String::new(),
                    uploaded: String::new(),
                    link: String::new(),
                })
                .collect())
        }
        fn enqueue(&mut self, _: Option<&Bin>, id: &str) -> Result<Bin> {
            self.queued.push(id.to_string());
            Ok(self
                .bin
                .get_or_insert_with(|| Bin::new("999".to_string()))
                .clone())
        }
        fn detach(&mut self, b: &Bin, id: &str) -> Result<()> {
            self.check(b)?;
            if self.detach_error {
                return Err("timeout".into());
            }
            self.queued.retain(|p| p != id);
            Ok(())
        }
        fn reserve(&mut self, b: &Bin, next: &Bin) -> Result<()> {
            self.check(b)?;
            self.bin = Some(next.clone());
            Ok(())
        }
        fn check(&mut self, b: &Bin) -> Result<()> {
            if self.bin.as_ref() != Some(b) {
                return Err("lost reservation".into());
            }
            Ok(())
        }
    }
    impl Cloud for Fake {
        fn access(&self) -> Access {
            if self.read_only {
                Access::Read
            } else {
                Access::Delete
            }
        }
        fn quota(&self) -> Result<usize> {
            Ok(0)
        }
        fn albums(&mut self) -> Result<Vec<Album>> {
            self.list_calls += 1;
            Ok(vec![
                album("10"),
                album("20"),
                if self.restoring {
                    Album {
                        title: "相簿30".into(),
                        ..album("99")
                    }
                } else {
                    album("30")
                },
            ])
        }
        fn lookup_media(&mut self, id: &str) -> Result<Option<Info>> {
            self.info_calls += 1;
            Ok(Some(info(id)))
        }
        fn sets(&mut self, id: &str) -> Result<Vec<String>> {
            let mut result = if self.restoring {
                vec!["10".into(), "40".into()]
            } else {
                vec!["10".into(), "20".into(), "30".into()]
            };
            if self.queued.iter().any(|p| p == id) {
                result.push("999".into());
            }
            Ok(result)
        }
        fn exists(&mut self, id: &str) -> Result<bool> {
            Ok(id == "88")
        }
        fn add(&mut self, id: &str, photo: &str, _: &[Album]) -> Result<()> {
            self.adds.push((id.into(), photo.into()));
            Ok(())
        }
        fn create(
            &mut self,
            title: &str,
            _: &str,
            report: &dyn Fn(AlbumProgress),
        ) -> Result<String> {
            self.creates.push(title.into());
            report(AlbumProgress::write("mock"));
            if self.fail {
                return Err("timeout".into());
            }
            let mut event = AlbumProgress::step("mock");
            event.created = Some("88".into());
            report(event);
            Ok("88".into())
        }
        fn delete(&mut self, row: &Item, revision: &str) -> Result<()> {
            assert_eq!(revision, format!("rev{}", row.id));
            self.deleted.push(row.id.clone());
            if !self.fail {
                self.queued.retain(|id| id != &row.id);
            }
            if self.fail {
                Err("timeout".into())
            } else {
                Ok(())
            }
        }
    }
    fn run(
        dir: &Path,
        cloud: &mut Fake,
        action: Action,
        targets: Vec<Target>,
        confirm: &str,
        day: &str,
    ) -> Outcome {
        process(
            cloud,
            Journal::in_dir(dir, "user").unwrap(),
            action,
            targets,
            confirm,
            &boot(day),
            &Progress {
                send: &|_| {},
                stopped: &|| false,
            },
        )
        .unwrap()
    }
    #[test]
    fn unchanged_restore_uses_no_catalog_and_manual_purge_has_one_version_gate() {
        let tmp = tempfile::tempdir().unwrap();
        let mut api = Fake::default();
        let staged = run(
            tmp.path(),
            &mut api,
            Action::Stage,
            vec![target(&row(1)), target(&row(2))],
            "",
            "A",
        );
        assert_eq!((api.list_calls, api.info_calls), (1, 2));
        let recovered = run(
            tmp.path(),
            &mut api,
            Action::Restore,
            vec![target(&staged.items[0])],
            "",
            "A",
        );
        assert_eq!(recovered.restored.len(), 1);
        assert!(recovered.affected.is_empty());
        assert_eq!((api.list_calls, api.info_calls), (1, 3));
        let purged = run(
            tmp.path(),
            &mut api,
            Action::Purge,
            vec![target(&staged.items[1])],
            "永久刪除 1 筆",
            "A",
        );
        assert_eq!(purged.deleted, ["2"]);
        // The cloud delete method does the mandatory live revision check.
        assert_eq!((api.list_calls, api.info_calls), (1, 3));
        assert_eq!(api.deleted, ["2"]);
    }
    #[test]
    fn external_first_seen_waits_for_tomorrow_and_both_computers_share_one_batch() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let mut remote = Fake {
            bin: Some(Bin::new("999".into())),
            queued: (1..=67).map(|n| n.to_string()).collect(),
            ..Default::default()
        };
        let now = Local::now().date_naive();
        let today = now.to_string();
        let tomorrow = now.succ_opt().unwrap().to_string();
        for dir in [a.path(), b.path()] {
            let read = run(dir, &mut remote, Action::List, vec![], "", &today);
            assert_eq!(read.items.len(), 67);
            assert_eq!(read.items[0].first_seen.as_deref(), Some(today.as_str()));
            assert!(run(dir, &mut remote, Action::Open, vec![], "", &today)
                .deleted
                .is_empty());
        }
        let first = run(a.path(), &mut remote, Action::Open, vec![], "", &tomorrow);
        assert_eq!(first.deleted.len(), 50);
        let second = run(b.path(), &mut remote, Action::Open, vec![], "", &tomorrow);
        assert_eq!(second.items.len(), 17);
        assert!(second.deleted.is_empty());
        assert_eq!(remote.deleted.len(), 50);
    }
    #[test]
    fn a_timed_out_restore_protects_the_item_and_a_stale_empty_prompt_is_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut remote = Fake {
            detach_error: true,
            ..Default::default()
        };
        let p = run(
            dir,
            &mut remote,
            Action::Stage,
            vec![target(&row(1))],
            "",
            "A",
        )
        .items
        .remove(0);
        let failed = run(dir, &mut remote, Action::Restore, vec![target(&p)], "", "A");
        assert!(failed.error.is_some() && failed.items[0].held && failed.restored.is_empty());
        assert_eq!(remote.queued, ["1"]);
        remote.queued.push("2".into());
        assert!(process(
            &mut remote,
            Journal::in_dir(dir, "user").unwrap(),
            Action::Empty,
            vec![target(&p)],
            "清空 1 筆",
            &boot("A"),
            &Progress {
                send: &|_| {},
                stopped: &|| false
            }
        )
        .is_err());
        assert!(remote.deleted.is_empty());
    }
    #[test]
    fn legacy_marks_only_move_after_explicit_confirmation() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut api = Fake::default();
        let mut j = Journal::in_dir(dir, "user").unwrap();
        j.data.legacy = vec![row(1)];
        j.save().unwrap();
        drop(j);
        let old = run(dir, &mut api, Action::Open, vec![], "", "A");
        assert!(old.items.is_empty() && api.queued.is_empty() && api.deleted.is_empty());
        let migrated = run(
            dir,
            &mut api,
            Action::Import,
            vec![target(&old.legacy[0])],
            "移入 1 筆",
            "A",
        );
        assert_eq!(migrated.staged, ["1"]);
        assert!(migrated.legacy.is_empty());
        assert_eq!(api.queued, ["1"]);
    }
    #[test]
    fn daily_limit_survives_restarts_and_permission_changes() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut cloud = Fake {
            read_only: true,
            ..Default::default()
        };
        let mut j = Journal::in_dir(dir, "user").unwrap();
        cloud.bin = Some(Bin::new("999".into()));
        j.data.bin = cloud.bin.clone();
        cloud.queued = (1..=53).map(|n| n.to_string()).collect();
        j.data.items = (1..=53).rev().map(row).collect();
        j.save().unwrap();
        drop(j);
        assert_eq!(
            run(dir, &mut cloud, Action::Open, vec![], "", "A").deferred,
            50
        );
        assert!(cloud.deleted.is_empty());
        cloud.read_only = false;
        let first = run(dir, &mut cloud, Action::Open, vec![], "", "A");
        assert_eq!(
            first.deleted,
            (1..=50).map(|n| n.to_string()).collect::<Vec<_>>()
        );
        assert!(run(dir, &mut cloud, Action::Open, vec![], "", "A")
            .deleted
            .is_empty());
        assert_eq!(
            run(dir, &mut cloud, Action::Open, vec![], "", "B").deleted,
            ["51", "52", "53"]
        );
        assert_eq!(cloud.deleted.len(), 53);
    }
    #[test]
    fn same_day_requeue_does_not_inherit_a_daily_slot() {
        let mut l = Ledger {
            items: vec![row(1), row(2)],
            ..Default::default()
        };
        assert_eq!(
            l.daily(&Startup {
                day: "A".into(),
                at: 2
            }),
            ["1"]
        );
        l.items[0] = row(1);
        assert!(l.daily(&boot("A")).is_empty());
        assert_eq!(l.daily(&boot("B")), ["1", "2"]);
    }
    #[test]
    fn interrupted_delete_never_replays_uncertain_writes() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut cloud = Fake {
            fail: true,
            ..Default::default()
        };
        run(
            dir,
            &mut cloud,
            Action::Stage,
            vec![target(&row(1)), target(&row(2))],
            "",
            "A",
        );
        let failed = run(dir, &mut cloud, Action::Open, vec![], "", "B");
        assert!(failed.error.is_some() && failed.items[0].held);
        cloud.fail = false;
        assert_eq!(
            run(dir, &mut cloud, Action::Open, vec![], "", "B").deleted,
            ["2"]
        );
        assert!(run(dir, &mut cloud, Action::Open, vec![], "", "C")
            .deleted
            .is_empty());
        assert_eq!(cloud.deleted, ["1", "2"]);
    }
    #[test]
    fn restore_multiple_albums_and_reuse_one_replacement_even_after_restart() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut cloud = Fake::default();
        let staged = run(
            dir,
            &mut cloud,
            Action::Stage,
            vec![target(&row(1)), target(&row(2))],
            "",
            "A",
        );
        assert_eq!(staged.items.len(), 2);
        assert!(staged.items[1].video);
        assert!(cloud.deleted.is_empty() && cloud.adds.is_empty());
        cloud.restoring = true;
        for item in &staged.items {
            let out = run(
                dir,
                &mut cloud,
                Action::Restore,
                vec![target(item)],
                "",
                "A",
            );
            assert_eq!(out.restored[&item.id], ["10", "40", "20", "88"]);
        }
        assert_eq!(cloud.creates, ["相簿30"]);
        assert_eq!(
            cloud.adds,
            [
                ("20".into(), "1".into()),
                ("20".into(), "2".into()),
                ("88".into(), "2".into())
            ]
        );
        assert!(run(dir, &mut cloud, Action::List, vec![], "", "A")
            .items
            .is_empty());
    }
    #[test]
    fn failed_restore_protects_unvisited_items_and_avoids_duplicate_creation() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut cloud = Fake::default();
        let staged = run(
            dir,
            &mut cloud,
            Action::Stage,
            vec![target(&row(1)), target(&row(2))],
            "",
            "A",
        );
        cloud.restoring = true;
        cloud.fail = true;
        for _ in 0..2 {
            let result = run(
                dir,
                &mut cloud,
                Action::Restore,
                staged.items.iter().map(target).collect(),
                "",
                "A",
            );
            assert!(result.error.is_some() && result.items.iter().all(|x| x.held));
        }
        assert_eq!(cloud.creates.len(), 1);
        assert!(run(dir, &mut cloud, Action::Open, vec![], "", "B")
            .deleted
            .is_empty());
    }
    #[test]
    fn confirmation_covers_exact_snapshot_and_scope() {
        let l = Ledger {
            items: vec![row(1), row(2)],
            ..Default::default()
        };
        let first = &l.items[0];
        assert!(l
            .selected(&Action::Empty, &[target(first)], "清空 1 筆")
            .is_err());
        assert!(l.selected(&Action::Purge, &[target(first)], "").is_err());
        assert!(l
            .selected(&Action::Purge, &[target(&row(1))], "永久刪除 1 筆")
            .is_err());
        assert!(l
            .selected(&Action::Empty, &[target(first), target(first)], "清空 2 筆")
            .is_err());
        assert_eq!(
            l.selected(&Action::Purge, &[target(first)], "永久刪除 1 筆")
                .unwrap(),
            ["1"]
        );
        assert_eq!(
            l.selected(
                &Action::Empty,
                &l.items.iter().map(target).collect::<Vec<_>>(),
                "清空 2 筆"
            )
            .unwrap(),
            ["1", "2"]
        );
        assert!(snapshot(info("1"), vec!["20".into()], &[album("10")]).is_err());
    }
    #[test]
    fn journal_isolated_locked_and_corruption_fails_closed() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let j = Journal::in_dir(dir, "one").unwrap();
        assert!(Journal::in_dir(dir, "one").is_err());
        let k = Journal::in_dir(dir, "two").unwrap();
        assert_ne!(j.path, k.path);
        fs::write(&j.path, b"{").unwrap();
        drop(j);
        assert!(Journal::in_dir(dir, "one").is_err());
    }
}
