//! Read-only virtual album. No synthetic identifier ever reaches Flickr.
use super::{check_id, txt, Album, Api, Photo, Result};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::OnceLock;
#[cfg(test)]
mod tests;

// The virtual album can contain tens of thousands of rows. Limit the pool
// locally so unrelated Tauri tasks and the process-wide Rayon defaults are
// untouched. All network reads finish before this CPU-only sort starts.
fn sort_by_upload(photos: &mut [Photo]) {
    static POOL: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    let order = |a: &Photo, b: &Photo| b.uploaded.cmp(&a.uploaded).then_with(|| a.id.cmp(&b.id));
    if photos.len() >= 8192 {
        if let Some(pool) = POOL.get_or_init(|| {
            let cores = std::thread::available_parallelism().ok()?.get();
            if cores < 3 {
                return None;
            }
            rayon::ThreadPoolBuilder::new()
                .num_threads((cores - 1).min(4))
                .thread_name(|i| format!("flickr-upload-order-{i}"))
                .build()
                .ok()
        }) {
            return pool.install(|| photos.par_sort_unstable_by(order));
        }
    }
    photos.sort_unstable_by(order);
}

pub const SOURCE: &str = "@unfiled";
pub fn automatic(a: &Album) -> bool {
    a.title.trim() == "自動上傳"
}
pub struct Page {
    pub photos: Vec<Photo>,
    pub videos: Vec<String>,
    pub total: u64,
    pub pages: u64,
}
pub trait Reader {
    fn page(&mut self, album: &str, page: u64, ids_only: bool) -> Result<Page>;
    fn sets(&mut self, photo: &str) -> Result<Vec<String>>;
}
fn parse_sets(data: &Value) -> Result<Vec<String>> {
    let sets = data["set"]
        .as_array()
        .ok_or("無法核對照片所屬的相簿。請重新整理。")?;
    sets.iter()
        .map(|s| {
            let id = txt(&s["id"]);
            check_id(&id)?;
            Ok(id)
        })
        .collect()
}
impl Reader for Api {
    fn page(&mut self, album: &str, page: u64, ids_only: bool) -> Result<Page> {
        self.read_page(album, page, true, ids_only)
    }
    fn sets(&mut self, photo: &str) -> Result<Vec<String>> {
        check_id(photo)?;
        parse_sets(&self.get("flickr.photos.getAllContexts", &[("photo_id", photo)])?)
    }
}

// Only for the read-only display scan. A checkpoint may exclude a live
// Auto Upload candidate, never introduce a new photo ID or authorize a write.
#[derive(serde::Deserialize)]
pub struct Checkpoint {
    updated: u64,
    videos: u64,
    ids: Vec<String>,
}
impl Checkpoint {
    fn validated(self, album: &Album) -> Option<HashSet<String>> {
        if self.updated == 0
            || Some(self.updated) != album.updated
            || Some(self.videos) != album.videos
            || album.count.checked_add(self.videos) != Some(self.ids.len() as u64)
            || self.ids.iter().any(|id| check_id(id).is_err())
        {
            return None;
        }
        let count = self.ids.len();
        let unique: HashSet<_> = self.ids.into_iter().collect();
        (unique.len() == count).then_some(unique)
    }
}

#[derive(Serialize)]
pub struct Report {
    pub step: usize,
    pub completed: Option<(String, HashSet<String>, u64)>,
    pub status: String,
    pub photos: Option<Vec<Photo>>,
    pub plain: usize,
    pub automatic: usize,
}
pub struct Scan {
    auto: HashSet<String>,
    sources: VecDeque<String>,
    ordinary: Vec<String>,
    check_cost: u64,
    known: HashSet<String>,
    video_count: u64,
    checking: bool,
    contexts: VecDeque<String>,
    number: u64,
    expected: Option<(u64, u64)>,
    seen: HashSet<String>,
    plain: Vec<Photo>,
    candidates: HashMap<String, Photo>,
    step: usize,
}
impl Scan {
    pub fn new(albums: &[Album]) -> Self {
        Self::with_checkpoints(albums, HashMap::new())
    }
    pub fn with_checkpoints(albums: &[Album], mut saved: HashMap<String, Checkpoint>) -> Self {
        let mut known = HashSet::new();
        let mut auto = HashSet::new();
        let mut sources = VecDeque::from([String::new()]);
        let mut ordinary = vec![];
        let mut check_cost = 0u64;
        for album in albums {
            if automatic(album) {
                auto.insert(album.id.clone());
                sources.push_back(album.id.clone());
            } else if let Some(ids) = saved.remove(&album.id).and_then(|s| s.validated(album)) {
                known.extend(ids);
            } else {
                ordinary.push(album.id.clone());
                check_cost = check_cost.saturating_add(
                    album
                        .count
                        .saturating_add(album.videos.unwrap_or(0))
                        .div_ceil(500)
                        .max(1),
                );
            }
        }
        Self {
            auto,
            known,
            video_count: 0,
            sources,
            ordinary,
            check_cost,
            checking: false,
            contexts: VecDeque::new(),
            number: 1,
            expected: None,
            seen: HashSet::new(),
            plain: vec![],
            candidates: HashMap::new(),
            step: 0,
        }
    }
    // A step reads a single API page or context so the caller can pause between requests.
    pub fn advance(&mut self, reader: &mut impl Reader) -> Result<Report> {
        const CHANGED: &str = "核對期間照片或分頁已變更，請重新整理。";
        let mut completed = None;
        if let Some(photo) = self.contexts.front() {
            let sets = reader.sets(photo)?;
            if !sets.iter().any(|id| self.auto.contains(id)) {
                return Err(CHANGED.into());
            }
            if sets.iter().any(|id| !self.auto.contains(id)) {
                self.candidates.remove(photo);
            }
            self.contexts.pop_front();
        } else if let Some(album) = self.sources.front() {
            let Page {
                photos,
                videos,
                total,
                pages,
            } = reader.page(album, self.number, self.checking)?;
            if self.expected.is_some_and(|p| p != (total, pages)) {
                return Err(CHANGED.into());
            }
            self.expected = Some((total, pages));
            self.video_count +=
                videos.len() as u64 + photos.iter().filter(|p| p.video).count() as u64;
            for id in videos {
                if self.checking {
                    self.candidates.remove(&id);
                }
                if !self.seen.insert(id) {
                    return Err(CHANGED.into());
                }
            }
            for mut p in photos {
                if !self.seen.insert(p.id.clone()) {
                    return Err(CHANGED.into());
                }
                if album.is_empty() {
                    p.album = Some("完全無相簿");
                    self.plain.push(p);
                } else if self.checking {
                    self.candidates.remove(&p.id);
                } else {
                    p.album = Some("僅自動上傳");
                    self.candidates.insert(p.id.clone(), p);
                }
            }
            if self.number >= pages {
                if self.seen.len() as u64 != total {
                    return Err(format!(
                        "相簿分頁共收到 {} 筆相異資料，Flickr 回報 {total} 筆。請重新核對。",
                        self.seen.len()
                    ));
                }
                if !album.is_empty() {
                    completed = Some((
                        album.clone(),
                        std::mem::take(&mut self.seen),
                        self.video_count,
                    ));
                } else {
                    self.seen.clear();
                }
                self.video_count = 0;
                self.expected = None;
                self.number = 1;
                self.sources.pop_front();
            } else {
                self.number += 1;
            }
            if self.checking && self.candidates.is_empty() {
                self.sources.clear();
            }
            if !self.checking && self.sources.is_empty() {
                self.checking = true;
                // Flickr can include Auto Upload members in getNotInSet.
                // Explicit membership takes precedence, even for a photo
                // that turns out to be in an ordinary album as well.
                self.plain.retain(|p| !self.candidates.contains_key(&p.id));
                self.candidates.retain(|id, _| !self.known.contains(id));
                self.known = HashSet::new();
                // Pick the cheaper check: contexts of a few candidates or pages of other albums.
                if (self.candidates.len() as u64) < self.check_cost {
                    self.contexts.extend(self.candidates.keys().cloned());
                } else {
                    self.sources.extend(self.ordinary.drain(..));
                }
            }
        } else {
            return Err("這次核對已完成。".into());
        }
        self.step += 1;
        let plain = self.plain.len();
        let automatic = self.candidates.len();
        let mut photos = None;
        let status = if !self.contexts.is_empty() {
            format!("核對自動上傳，剩 {} 筆", self.contexts.len())
        } else if let Some(album) = self.sources.front() {
            if self.checking {
                format!("排除其他相簿，剩 {} 本", self.sources.len())
            } else if album.is_empty() {
                format!("讀取待處理照片，第 {} 頁", self.number)
            } else {
                format!("讀取自動上傳，第 {} 頁", self.number)
            }
        } else {
            let mut all = std::mem::take(&mut self.plain);
            all.extend(self.candidates.drain().map(|(_, p)| p));
            sort_by_upload(&mut all);
            photos = Some(all);
            "核對完成".into()
        };
        Ok(Report {
            step: self.step,
            completed,
            status,
            photos,
            plain,
            automatic,
        })
    }
}
