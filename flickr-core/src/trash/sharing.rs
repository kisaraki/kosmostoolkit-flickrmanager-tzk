//! The local journal owns the pointer. Never fall back to an old local queue
//! if the share goes away. Network shares serialize the whole transaction.
//! Replicated drives have one writer per file and no unattended deletion.
use super::*;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Link {
    folder: PathBuf,
    cloud: bool,
    id: String,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Draft {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub(super) clock: u64,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Shared {
    id: String,
    pub(super) drafts: Vec<Draft>,
    retired: HashSet<String>,
}
#[derive(Serialize)]
pub struct View {
    folder: PathBuf,
    cloud: bool,
    drafts: Vec<Draft>,
}
#[derive(Serialize)]
pub struct Snapshot {
    sharing: Option<View>,
    items: Vec<Item>,
}

fn check_drafts(drafts: &[Draft]) -> Result<()> {
    let mut seen = HashSet::new();
    for d in drafts {
        if !d.id.starts_with("@local-")
            || d.id.len() > 128
            || !seen.insert(&d.id)
            || d.title.trim().is_empty()
            || d.title.chars().count() > 255
            || d.title.chars().any(char::is_control)
        {
            return Err("空相簿名稱或識別碼不正確。".into());
        }
    }
    Ok(())
}
fn key(dir: &Path, owner: &str) -> PathBuf {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    dir.join("tzKflickrmanager")
        .join(URL_SAFE_NO_PAD.encode(Sha256::digest(owner.as_bytes())))
}
fn ensure_regular(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("共用紀錄格式異常，已停止。".into());
    }
    Ok(())
}
fn validate(data: &Ledger, owner: &str) -> Result<()> {
    if data.link.is_some() || data.owner != owner {
        return Err("共用紀錄帳號不符，已停止。".into());
    }
    let shared = data.shared.as_ref().ok_or("不是共用相簿紀錄。")?;
    Uuid::parse_str(&shared.id).map_err(io)?;
    check_drafts(&shared.drafts)?;
    let mut tokens = HashSet::new();
    let mut ids = HashSet::new();
    for p in &data.items {
        check_id(&p.id)?;
        if !ids.insert(&p.id)
            || !tokens.insert(&p.token)
            || Uuid::parse_str(&p.token).is_err()
            || p.revision.is_empty()
        {
            return Err("待刪除相簿資料不完整。".into());
        }
        for a in &p.originals {
            check_id(&a.id)?;
        }
    }
    for (old, new) in &data.replacements {
        check_id(old)?;
        if let Some(id) = new {
            check_id(id)?;
        }
    }
    Ok(())
}

impl Journal {
    pub(super) fn view(&self) -> Option<View> {
        Some(View {
            folder: self.folder.clone()?,
            cloud: self.cloud,
            drafts: self.data.shared.as_ref()?.drafts.clone(),
        })
    }
    fn snapshot(mut self) -> Snapshot {
        self.data.items.sort_by_key(|p| p.added);
        Snapshot {
            sharing: self.view(),
            items: self.data.items,
        }
    }
    pub(super) fn retire(&mut self, token: String) {
        if self.cloud {
            self.data.shared.as_mut().unwrap().retired.insert(token);
        }
    }
}

// A removal identifies an incarnation, not a photo. Re-queuing after a restore
// always produces a new token. A stale replica cannot resurrect that old token.
fn merge(data: &mut Ledger, peers: Vec<Ledger>) {
    let shared = data.shared.as_mut().unwrap();
    let mut items = std::collections::BTreeMap::<String, Item>::new();
    let mut drafts = std::collections::BTreeMap::<String, Draft>::new();
    let mut imported = vec![(
        std::mem::take(&mut data.items),
        std::mem::take(&mut shared.drafts),
    )];
    for peer in peers {
        let remote = peer.shared.unwrap();
        shared.retired.extend(remote.retired);
        imported.push((peer.items, remote.drafts));
        for (key, id) in peer.replacements {
            data.replacements
                .entry(key)
                .and_modify(|v| {
                    if *v != id {
                        *v = None
                    }
                })
                .or_insert(id);
        }
    }
    for (rows, empty) in imported {
        for mut p in rows {
            if shared.retired.contains(&p.token) {
                continue;
            }
            if let Some(orig) = items.get_mut(&p.id) {
                if orig.token == p.token {
                    orig.held |= p.held;
                    continue;
                }
                // Concurrent staging of one photo. Keep one consistent snapshot
                // and retire its duplicate, never authorize unattended deletion.
                if (orig.added, &orig.token) > (p.added, &p.token) {
                    std::mem::swap(orig, &mut p);
                }
                orig.held = true;
                shared.retired.insert(p.token);
            } else {
                items.insert(p.id.clone(), p);
            }
        }
        for d in empty {
            if !shared.retired.contains(&d.id)
                && drafts
                    .get(&d.id)
                    .is_none_or(|old| (old.clock, &old.title) < (d.clock, &d.title))
            {
                drafts.insert(d.id.clone(), d);
            }
        }
    }
    shared.drafts = drafts.into_values().collect();
    data.items = items.into_values().collect();
}
fn empty(owner: &str, id: String) -> Ledger {
    Ledger {
        owner: owner.to_owned(),
        shared: Some(Shared {
            id,
            drafts: vec![],
            retired: HashSet::new(),
        }),
        ..Default::default()
    }
}

fn remote(local: &Journal, link: &Link, create: bool) -> Result<Journal> {
    let owner = &local.data.owner;
    let root = key(&link.folder, owner);
    if !link.folder.is_dir() {
        return Err("找不到共用資料夾，請確認掛載或同步狀態。".into());
    }
    if create {
        fs::create_dir_all(&root).map_err(io)?;
    }
    if !fs::symlink_metadata(&root).map_err(io)?.is_dir() {
        return Err("共用路徑必須是資料夾。".into());
    }
    let replicas = root.join("replicas");
    let network = root.join("network");
    if (if link.cloud { &network } else { &replicas })
        .try_exists()
        .map_err(io)?
    {
        return Err("此帳號已在這個資料夾使用另一種共用模式。請讓兩台選用相同模式。".into());
    }
    let mut journal = if link.cloud {
        Uuid::parse_str(&link.id).map_err(io)?;
        if create {
            fs::create_dir_all(&replicas).map_err(io)?;
        }
        if !fs::symlink_metadata(&replicas).map_err(io)?.is_dir() {
            return Err("雲端相簿資料夾異常。".into());
        }
        let path = replicas.join(format!("{}.json", link.id));
        let mut data = None;
        let mut peers = vec![];
        for entry in fs::read_dir(&replicas).map_err(io)? {
            let file = entry.map_err(io)?.path();
            if file.extension().is_none_or(|e| e != "json")
                || file
                    .file_name()
                    .is_some_and(|s| s.to_string_lossy().starts_with('.'))
            {
                continue;
            }
            ensure_regular(&file)?;
            let peer: Ledger = serde_json::from_slice(&fs::read(&file).map_err(io)?).map_err(io)?;
            validate(&peer, owner)?;
            if file == path {
                data = Some(peer);
            } else {
                peers.push(peer);
            }
        }
        if !create && data.is_none() {
            return Err("找不到本機的共用紀錄，請等候雲端硬碟完成同步。".into());
        }
        let mut data = data.unwrap_or_else(|| empty(owner, link.id.clone()));
        merge(&mut data, peers);
        Journal {
            data,
            path,
            _lock: local._lock.try_clone().map_err(io)?,
            local_lock: None,
            folder: None,
            cloud: true,
        }
    } else {
        let new = create && !network.try_exists().map_err(io)?;
        let mut j = Journal::load(&network, owner, new)?;
        if new {
            j.data = empty(owner, link.id.clone());
        }
        j
    };
    validate(&journal.data, owner)?;
    if !create && journal.data.shared.as_ref().unwrap().id != link.id {
        return Err("共用紀錄已更換，請重新選擇資料夾。".into());
    }
    journal.folder = Some(link.folder.clone());
    Ok(journal)
}
pub(super) fn open(base: &Path, owner: &str) -> Result<Journal> {
    let local = Journal::in_dir(base, owner)?;
    if local.data.shared.is_some() {
        return Err("共用紀錄不能作為本機清單。".into());
    }
    if let Some(link) = local.data.link.as_ref() {
        let mut j = remote(&local, link, false)?;
        j.local_lock = Some(local._lock);
        Ok(j)
    } else {
        Ok(local)
    }
}
pub(super) fn configure(
    base: &Path,
    owner: &str,
    folder: Option<PathBuf>,
    cloud: bool,
    drafts: Vec<Draft>,
) -> Result<Snapshot> {
    let mut local = Journal::in_dir(base, owner)?;
    if local.data.shared.is_some() {
        return Err("本機清單格式錯誤。".into());
    }
    let Some(folder) = folder else {
        // Detaching never reactivates a pre-migration queue or copies an
        // automatic delete batch back to this computer.
        if local.data.link.take().is_some() {
            local.save()?;
        }
        return Ok(local.snapshot());
    };
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("請選擇可讀寫的共用資料夾。".into());
    }
    if local.data.link.is_some() {
        return Err("請先停止原本的共用。".into());
    }
    check_drafts(&drafts)?;
    let mut link = Link {
        folder,
        cloud,
        id: Uuid::new_v4().to_string(),
    };
    let mut j = remote(&local, &link, true)?;
    link.id.clone_from(&j.data.shared.as_ref().unwrap().id);
    let mut incoming = empty(owner, Uuid::new_v4().to_string());
    incoming.items = std::mem::take(&mut local.data.items);
    incoming.replacements = std::mem::take(&mut local.data.replacements);
    incoming.shared.as_mut().unwrap().drafts = drafts;
    merge(&mut j.data, vec![incoming]);
    let today = Local::now().date_naive().to_string();
    if j.data.day < today {
        j.data.day.clone_from(&today);
        j.data.batch.clear();
    }
    j.save()?;
    local.data.link = Some(link);
    local.data.batch.clear();
    local.data.day = today;
    local.save()?;
    Ok(j.snapshot())
}

pub fn set_folder(
    owner: &str,
    folder: Option<PathBuf>,
    cloud: bool,
    drafts: Vec<Draft>,
) -> Result<Snapshot> {
    configure(
        &quota::directory()?.join("trash"),
        owner,
        folder,
        cloud,
        drafts,
    )
}
pub fn current(owner: &str) -> Result<Snapshot> {
    Ok(Journal::open(owner)?.snapshot())
}

pub(super) fn edit(
    mut j: Journal,
    previous: Option<Draft>,
    next: Option<Draft>,
) -> Result<Snapshot> {
    let shared = j.data.shared.as_mut().ok_or("尚未啟用共用資料夾。")?;
    if let Some(ref old) = previous {
        let pos = shared
            .drafts
            .iter()
            .position(|d| d == old)
            .ok_or("其他電腦已變更此空相簿，請重新整理。")?;
        shared.drafts.remove(pos);
    }
    if let Some(mut d) = next {
        if previous.as_ref().is_some_and(|v| v.id != d.id) || shared.retired.contains(&d.id) {
            return Err("空相簿識別碼不符。".into());
        }
        d.clock = previous.map_or(Ok(1), |v| v.clock.checked_add(1).ok_or("相簿版本無效"))?;
        shared.drafts.push(d);
        check_drafts(&shared.drafts)?;
    } else if let Some(old) = previous {
        j.retire(old.id);
    }
    j.save()?;
    Ok(j.snapshot())
}
pub fn edit_draft(owner: &str, previous: Option<Draft>, next: Option<Draft>) -> Result<Snapshot> {
    edit(Journal::open(owner)?, previous, next)
}

// Keep the network lock until the create call returns. A second client with
// an old editor cannot create a second album after publication.
pub struct Publishing(Journal, Draft);
pub fn publishing(owner: &str, draft: Draft) -> Result<Publishing> {
    let j = Journal::open(owner)?;
    if !j
        .data
        .shared
        .as_ref()
        .is_some_and(|s| s.drafts.contains(&draft))
    {
        return Err("空相簿已變更，請重新整理後再試。".into());
    }
    Ok(Publishing(j, draft))
}
impl Publishing {
    pub fn complete(self) -> Result<()> {
        edit(self.0, Some(self.1), None).map(|_| ())
    }
}

pub fn configured(owner: &str) -> Result<Option<View>> {
    let local = Journal::in_dir(&quota::directory()?.join("trash"), owner)?;
    Ok(local.data.link.map(|l| View {
        folder: l.folder,
        cloud: l.cloud,
        drafts: vec![],
    }))
}
