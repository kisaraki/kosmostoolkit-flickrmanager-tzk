//! Account-scoped recycle bin. Never enqueue from a cache entry or tag on Flickr.
//! The journal is separate from all disposable caches. No cloud write before
//! the deletion/restore intent and the frozen daily selection are on disk.
pub mod sharing;
use crate::{
    check_id,
    edits::{delete_text, Info},
    quota,
    unfiled::Reader,
    Access, Album, Api, Result,
};
use chrono::Local;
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
}
#[derive(Serialize, Deserialize, Default)]
struct Ledger {
    owner: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    link: Option<sharing::Link>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shared: Option<sharing::Shared>,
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
    Restore,
    Purge,
    Empty,
}

#[derive(Serialize, Default)]
pub struct Outcome {
    pub sharing: Option<sharing::View>,
    pub items: Vec<Item>,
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
    local_lock: Option<File>,
    folder: Option<PathBuf>,
    cloud: bool,
}
fn io(e: impl std::fmt::Display) -> String {
    format!("待刪除相簿紀錄無法存取，已停止。{e}")
}
impl Journal {
    fn open(owner: &str) -> Result<Self> {
        sharing::open(&quota::directory()?.join("trash"), owner)
    }
    fn in_dir(dir: &Path, owner: &str) -> Result<Self> {
        Self::load(dir, owner, true)
    }
    fn load(dir: &Path, owner: &str, create: bool) -> Result<Self> {
        if owner.is_empty() {
            return Err("尚未確認 Flickr 帳號".into());
        }
        if create {
            fs::create_dir_all(dir).map_err(io)?;
        }
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let name = URL_SAFE_NO_PAD.encode(Sha256::digest(owner.as_bytes()));
        let path = dir.join(format!("{name}.json"));
        let lock = File::options()
            .write(true)
            .read(true)
            .create(create)
            .truncate(false)
            .open(dir.join(format!("{name}.lock")))
            .map_err(io)?;
        lock.try_lock()
            .map_err(|_| "另一個視窗正在處理待刪除相簿，請稍後再試。")?;
        if fs::symlink_metadata(&path).is_ok_and(|m| {
            m.file_type().is_symlink() || !m.is_file() || m.len() > 128 * 1024 * 1024
        }) {
            return Err("待刪除紀錄的大小或檔案類型異常。".into());
        }
        let data: Ledger = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io)?,
            Err(e) if create && e.kind() == std::io::ErrorKind::NotFound => Ledger {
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
            local_lock: None,
            folder: None,
            cloud: false,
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
            let mut items: Vec<_> = self
                .items
                .iter()
                .filter(|i| !i.held && i.added < boot.at)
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
                updated: None,
            });
            current.push(new_id);
        }
    }
    Ok(current)
}
impl Api {
    pub fn trash_contains_any(&self, ids: &HashSet<String>) -> Result<bool> {
        Ok(Journal::open(self.account_id())?
            .data
            .items
            .iter()
            .any(|i| ids.contains(&i.id)))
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
fn process(
    api: &mut impl Cloud,
    mut journal: Journal,
    action: Action,
    targets: Vec<Target>,
    confirmation: &str,
    boot: &Startup,
    progress: &crate::album_admin::Progress,
) -> Result<Outcome> {
    let mut result = Outcome::default();
    let ids = match action {
        Action::Open if journal.cloud => vec![],
        Action::List => vec![],
        Action::Open => {
            let due = journal.data.daily(boot);
            journal.save()?;
            if api.access() != Access::Delete {
                result.deferred = due.len();
                vec![]
            } else {
                due
            }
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
    let mut albums = if !ids.is_empty() && matches!(action, Action::Stage) {
        Some(api.albums()?)
    } else {
        None
    };
    let verb = match action {
        Action::Stage => "記錄原相簿",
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
            if api.quota()?
                + if matches!(action, Action::Stage | Action::Restore) {
                    2
                } else {
                    3
                }
                > 3000
            {
                return Err("本機 API 額度不足，保留未完成項目。".into());
            }
            if matches!(action, Action::Stage) {
                let info = api.lookup_media(id)?.ok_or("無法確認 Flickr 項目。")?;
                if info.video != targets[pos].video {
                    return Err("媒體類型已變更。".into());
                }
                let item = snapshot(info, api.sets(id)?, albums.as_deref().unwrap_or_default())?;
                journal.data.items.push(item);
                if let Err(e) = journal.save() {
                    journal.data.items.pop();
                    return Err(e);
                }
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
            if matches!(action, Action::Restore) {
                let current = restore(api, &mut journal, &row, &mut albums, &mut result.affected)?;
                result.restored.insert(id.clone(), current);
            } else {
                // The saved revision is the authorization boundary. delete_media
                // already reads the current owner, media type and revision once,
                // immediately before the write, then verifies disappearance.
                api.delete(&row, &row.revision).map_err(|e| {
                    if e.contains("版本已變更") {
                        format!("{e} 如仍要刪除，請先復原，核對原檔後重新移入待刪除相簿。")
                    } else {
                        e
                    }
                })?;
                result.deleted.push(id.clone());
            }
            let removed = journal.data.items.remove(i);
            journal.retire(removed.token);
            journal.save()
        })();
        if let Err(e) = step {
            result.error = Some(format!(
                "{verb}在項目 {id} 停止。{e} 請核對結果，未確認項目不會自動重送。"
            ));
            break;
        }
    }
    result.sharing = journal.view();
    result.items = journal.data.items;
    result.items.sort_by_key(|i| i.added);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{album_admin::Progress, AlbumProgress};
    fn album(id: &str) -> Album {
        Album {
            id: id.into(),
            title: format!("相簿{id}"),
            count: 1,
            videos: Some(0),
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
        read_only: bool,
        restoring: bool,
        list_calls: usize,
        info_calls: usize,
        fail: bool,
        deleted: Vec<String>,
        creates: Vec<String>,
        adds: Vec<(String, String)>,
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
        fn sets(&mut self, _: &str) -> Result<Vec<String>> {
            Ok(if self.restoring {
                vec!["10".into(), "40".into()]
            } else {
                vec!["10".into(), "20".into(), "30".into()]
            })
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
            if self.fail {
                Err("timeout".into())
            } else {
                Ok(())
            }
        }
    }
    fn shared_action(
        dir: &Path,
        api: &mut Fake,
        action: Action,
        targets: Vec<Target>,
        confirm: &str,
    ) -> Result<Outcome> {
        process(
            api,
            sharing::open(dir, "user")?,
            action,
            targets,
            confirm,
            &boot("2099-01-01"),
            &Progress {
                send: &|_| {},
                stopped: &|| false,
            },
        )
    }
    fn draft(key: &str, title: &str) -> sharing::Draft {
        sharing::Draft {
            id: format!("@local-{key}"),
            title: title.into(),
            clock: 0,
        }
    }
    fn attach(dir: &Path, remote: &Path, cloud: bool, empty: Vec<sharing::Draft>) {
        sharing::configure(dir, "user", Some(remote.to_owned()), cloud, empty).unwrap();
    }
    #[test]
    fn network_two_clients_share_the_daily_limit_and_lock() {
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("A");
        let b = root.path().join("B");
        let mut api = Fake::default();
        let mut j = Journal::in_dir(&a, "user").unwrap();
        j.data.items = (1..=67).map(row).collect();
        j.save().unwrap();
        drop(j);
        attach(&a, root.path(), false, vec![draft("a", "旅行")]);
        attach(&b, root.path(), false, vec![draft("b", "登山")]);
        let j = sharing::open(&a, "user").unwrap();
        assert_eq!(j.data.shared.as_ref().unwrap().drafts.len(), 2);
        assert!(sharing::open(&b, "user").is_err());
        drop(j);
        let snapshot = shared_action(&b, &mut api, Action::Open, vec![], "").unwrap();
        assert_eq!(snapshot.items.len(), 17);
        shared_action(&a, &mut api, Action::Open, vec![], "").unwrap();
        assert_eq!(api.deleted.len(), 50);
        assert_eq!(api.deleted.first().unwrap(), "1");
        assert!(!fs::read_to_string(sharing::open(&a, "user").unwrap().path)
            .unwrap()
            .contains(&a.to_string_lossy().to_string()));
    }
    #[test]
    fn network_rejects_stale_photo_and_draft_and_recovers_from_disconnect() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        let a = r.join("A");
        let b = r.join("B");
        let nas = r.join("nas");
        fs::create_dir(&nas).unwrap();
        let old = draft("one", "原名");
        attach(&a, &nas, false, vec![old.clone()]);
        attach(&b, &nas, false, vec![]);
        sharing::edit(
            sharing::open(&a, "user").unwrap(),
            Some(old.clone()),
            Some(draft("one", "後來")),
        )
        .unwrap();
        assert!(sharing::edit(sharing::open(&b, "user").unwrap(), Some(old), None).is_err());
        let mut api = Fake::default();
        let first = shared_action(&a, &mut api, Action::Stage, vec![target(&row(2))], "")
            .unwrap()
            .items
            .remove(0);
        shared_action(&b, &mut api, Action::Restore, vec![target(&first)], "").unwrap();
        assert!(sharing::open(&a, "user").unwrap().data.items.is_empty());
        assert!(shared_action(
            &a,
            &mut api,
            Action::Purge,
            vec![target(&first)],
            "永久刪除 1 筆"
        )
        .is_err());
        fs::rename(&nas, r.join("gone")).unwrap();
        assert!(shared_action(&b, &mut api, Action::Open, vec![], "").is_err());
        assert!(!nas.exists());
        assert!(api.deleted.is_empty());
        sharing::configure(&b, "user", None, false, vec![]).unwrap();
        assert!(sharing::open(&b, "user").unwrap().data.items.is_empty());
        fs::rename(r.join("gone"), &nas).unwrap();
        let j = sharing::open(&a, "user").unwrap();
        assert_eq!(j.data.shared.unwrap().drafts[0].title, "後來");
    }
    fn copy_replica(from: &Path, to: &Path) {
        let files = from.join("tzKflickrmanager");
        for acc in fs::read_dir(files).unwrap() {
            let acc = acc.unwrap().path().join("replicas");
            for p in fs::read_dir(acc).unwrap() {
                let p = p.unwrap().path();
                fs::copy(&p, to.join(p.strip_prefix(from).unwrap())).unwrap();
            }
        }
    }
    #[test]
    fn cloud_merges_separate_offline_edits_restores_tombstones_and_requeue() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = root.join("a");
        let b = root.join("b");
        let f = root.join("A cloud");
        let g = root.join("B cloud");
        fs::create_dir(&f).unwrap();
        fs::create_dir(&g).unwrap();
        let initial = draft("one", "海邊");
        attach(&a, &f, true, vec![initial.clone()]);
        attach(&b, &g, true, vec![draft("two", "山上")]);
        let mut api = Fake::default();
        let p = shared_action(&a, &mut api, Action::Stage, vec![target(&row(2))], "")
            .unwrap()
            .items
            .remove(0);
        shared_action(&b, &mut api, Action::Stage, vec![target(&row(3))], "").unwrap();
        copy_replica(&f, &g);
        copy_replica(&g, &f);
        let old = shared_action(&b, &mut api, Action::Open, vec![], "").unwrap();
        assert_eq!(old.items.len(), 2);
        assert!(api.deleted.is_empty());
        sharing::edit(
            sharing::open(&b, "user").unwrap(),
            Some(initial.clone()),
            None,
        )
        .unwrap();
        sharing::edit(
            sharing::open(&a, "user").unwrap(),
            Some(initial),
            Some(draft("one", "改名")),
        )
        .unwrap();
        shared_action(&b, &mut api, Action::Restore, vec![target(&p)], "").unwrap();
        copy_replica(&g, &f);
        let j = sharing::open(&a, "user").unwrap();
        assert_eq!(j.data.items.len(), 1);
        assert_eq!(j.data.items[0].id, "3");
        assert_eq!(j.data.shared.unwrap().drafts, vec![draft("two", "山上")]);
        drop(j._lock);
        drop(j.local_lock);
        let current =
            shared_action(&a, &mut api, Action::Stage, vec![target(&row(2))], "").unwrap();
        assert_eq!(current.items.len(), 2);
        copy_replica(&f, &g);
        assert!(shared_action(
            &b,
            &mut api,
            Action::Purge,
            vec![target(&p)],
            "永久刪除 1 筆"
        )
        .is_err());
        assert!(api.deleted.is_empty());
        shared_action(
            &b,
            &mut api,
            Action::Purge,
            current.items.iter().map(target).collect(),
            "永久刪除 2 筆",
        )
        .unwrap();
        copy_replica(&g, &f);
        assert!(sharing::open(&a, "user").unwrap().data.items.is_empty());
    }
    #[test]
    fn shared_folder_isolates_accounts_refuses_corruption_and_mixed_storage() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        let a = r.join("a");
        attach(&a, r, true, vec![draft("first", "test")]);
        assert!(
            sharing::configure(&r.join("b"), "user", Some(r.to_owned()), false, vec![]).is_err()
        );
        sharing::configure(&a, "other", Some(r.to_owned()), true, vec![]).unwrap();
        assert!(sharing::open(&a, "other")
            .unwrap()
            .data
            .shared
            .unwrap()
            .drafts
            .is_empty());
        let j = sharing::open(&a, "user").unwrap();
        fs::write(&j.path, b"{").unwrap();
        drop(j);
        assert!(sharing::open(&a, "user").is_err());
        assert!(sharing::open(&a, "other").is_ok());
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
    fn daily_limit_survives_restarts_and_permission_changes() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path();
        let mut cloud = Fake {
            read_only: true,
            ..Default::default()
        };
        let mut j = Journal::in_dir(dir, "user").unwrap();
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
