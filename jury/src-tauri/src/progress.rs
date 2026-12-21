//! Local opt-in checkpoints. Only the native folder picker establishes file identities.
use super::{err, Item, Res, Review};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

#[cfg(test)]
mod tests;

const LIMIT: u64 = 64 * 1024 * 1024;
const DAMAGED: &str = "進度格式不相容或已損壞，原進度檔已保留。";
const STALE: &str = "資料夾或進度已在其他視窗變更，請重新開啟資料夾。";

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Subset {
    #[default]
    All,
    Selected,
    Flagged,
    Unscored,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    subset: Subset,
    group: String,
    range: [String; 2],
    text: String,
    order: String,
    min: u8,
    top: u32,
    extra: u32,
    review_cloud: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mark<K> {
    id: K,
    star: u8,
    selected: bool,
    #[serde(default)]
    flagged: bool,
    local: Option<Review>,
    cloud: Option<Review>,
    pending: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot<K> {
    settings: Settings,
    marks: Vec<Mark<K>>,
}

impl<K: Eq + std::hash::Hash> Snapshot<K> {
    fn validate(&self) -> Res<()> {
        let s = &self.settings;
        if s.min > 5
            || !matches!(
                s.order.as_str(),
                "natural" | "name" | "old" | "new" | "stars" | "size"
            )
            || s.range.iter().any(|d| d.len() > 32)
            || s.group.len() > 32768
            || s.text.len() > 4096
        {
            return Err(DAMAGED.into());
        }
        let mut ids = HashSet::new();
        let mut cloud = false;
        let mut pending = false;
        for m in &self.marks {
            if m.star > 5 || !ids.insert(&m.id) || m.pending && m.local.is_some() {
                return Err(DAMAGED.into());
            }
            for r in m.local.iter().chain(m.cloud.iter()) {
                r.check()?;
            }
            cloud |= m.cloud.is_some();
            pending |= m.pending;
        }
        if cloud && pending {
            return Err(DAMAGED.into());
        }
        Ok(())
    }
}
impl<K> Snapshot<K> {
    fn remap<T>(self, key: impl Fn(K) -> Option<T>) -> Snapshot<T> {
        Snapshot {
            settings: self.settings,
            marks: self
                .marks
                .into_iter()
                .filter_map(|m| {
                    Some(Mark {
                        id: key(m.id)?,
                        star: m.star,
                        selected: m.selected,
                        flagged: m.flagged,
                        local: m.local,
                        cloud: m.cloud,
                        pending: m.pending,
                    })
                })
                .collect(),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Disk {
    version: u32,
    data: Snapshot<String>,
}
#[derive(Serialize)]
pub struct Restored {
    data: Snapshot<usize>,
    skipped: usize,
}

fn fingerprint(path: &Path, stamp: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(path.as_os_str().as_encoded_bytes());
    hash.update([0]);
    hash.update(stamp);
    use std::fmt::Write as _;
    let mut result = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(&mut result, "{byte:02x}").expect("write to string");
    }
    result
}
fn identity(item: &Item) -> Option<String> {
    let stamp = serde_json::to_vec(&(item.size, item.modified?)).ok()?;
    Some(fingerprint(&item.path, &stamp))
}
fn read(path: &Path) -> Res<Option<Vec<u8>>> {
    let f = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let mut bytes = Vec::new();
    f.take(LIMIT + 1).read_to_end(&mut bytes).map_err(err)?;
    if bytes.len() as u64 > LIMIT {
        return Err("進度檔大於 64 MB，已保留原檔。".into());
    }
    Ok(Some(bytes))
}
fn revision(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub struct Checkpoint {
    path: PathBuf,
    keys: Vec<Option<String>>,
    revision: Option<[u8; 32]>,
}
impl Checkpoint {
    pub fn open(dir: &Path, root: &Path, items: &[Item]) -> Res<(Self, Option<Restored>)> {
        let file = format!(
            "{}.json",
            fingerprint(&root.canonicalize().map_err(err)?, &[])
        );
        let path = dir.join("progress").join(file);
        let bytes = read(&path)?;
        let checkpoint = Self {
            keys: items.iter().map(identity).collect(),
            revision: bytes.as_deref().map(revision),
            path,
        };
        let restored = match bytes {
            None => None,
            Some(bytes) => {
                let disk: Disk = serde_json::from_slice(&bytes).map_err(|_| DAMAGED)?;
                if disk.version != 1 {
                    return Err(DAMAGED.into());
                }
                disk.data.validate()?;
                let by_key: HashMap<_, _> = checkpoint
                    .keys
                    .iter()
                    .enumerate()
                    .filter_map(|(id, key)| Some((key.as_deref()?, id)))
                    .collect();
                let count = disk.data.marks.len();
                let data = disk.data.remap(|key| by_key.get(key.as_str()).copied());
                Some(Restored {
                    skipped: count - data.marks.len(),
                    data,
                })
            }
        };
        Ok((checkpoint, restored))
    }

    pub fn write(&mut self, data: Option<Snapshot<usize>>) -> Res<()> {
        let dir = self.path.parent().ok_or("找不到進度資料夾")?;
        fs::create_dir_all(dir).map_err(err)?;
        // Serialise read/compare/replace across independent app instances.
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("writer.lock"))
            .map_err(err)?;
        lock.lock().map_err(err)?;
        if self.revision != read(&self.path)?.as_deref().map(revision) {
            return Err(STALE.into());
        }
        let Some(data) = data else {
            if self.revision.is_some() {
                fs::remove_file(&self.path).map_err(err)?;
            }
            self.revision = None;
            return Ok(());
        };
        data.validate()?;
        let count = data.marks.len();
        let data = data.remap(|id| self.keys.get(id)?.clone());
        if data.marks.len() != count {
            return Err("無法辨識照片，未儲存進度。".into());
        }
        let bytes = serde_json::to_vec(&Disk { version: 1, data }).map_err(err)?;
        if bytes.len() as u64 > LIMIT {
            return Err("進度大於 64 MB，請先匯出評審結果。".into());
        }
        let mut tmp = NamedTempFile::new_in(dir).map_err(err)?;
        tmp.write_all(&bytes).map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(&self.path).map_err(err)?;
        self.revision = Some(revision(&bytes));
        Ok(())
    }
}
