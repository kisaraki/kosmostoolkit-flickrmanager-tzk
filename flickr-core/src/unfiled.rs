//! Read-only virtual album. No synthetic identifier ever reaches Flickr.
use super::{check_id, txt, Album, Api, Photo, Result};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashSet, VecDeque};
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
    const INVALID: &str = "無法核對照片所屬的相簿。請重新整理。";
    if data["stat"] != "ok" {
        return Err(INVALID.into());
    }
    // Empty XML collections may be omitted in Flickr JSON. Only a successful
    // contexts envelope (possibly groups alone) can prove absence of albums.
    let Some(sets) = data.get("set") else {
        let fields = data.as_object().ok_or(INVALID)?;
        if fields
            .keys()
            .any(|k| !matches!(k.as_str(), "stat" | "pool"))
            || fields.get("pool").is_some_and(|v| !v.is_array())
        {
            return Err(INVALID.into());
        }
        return Ok(Vec::new());
    };
    let sets = sets.as_array().ok_or(INVALID)?;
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

#[derive(Serialize)]
pub struct Report {
    pub step: usize,
    pub completed: Option<(String, HashSet<String>, u64)>,
    pub status: String,
    pub photos: Option<Vec<Photo>>,
}
pub struct Scan {
    sources: VecDeque<String>,
    number: u64,
    expected: Option<(u64, u64)>,
    seen: HashSet<String>,
    video_count: u64,
    candidates: Vec<Photo>,
    step: usize,
}
impl Scan {
    pub fn new(albums: &[Album]) -> Self {
        // getNotInSet may also return Auto Upload members. Use these albums
        // only as exclusions. Never add a row from an album or an old checkpoint.
        let mut sources = VecDeque::from([String::new()]);
        sources.extend(albums.iter().filter(|a| automatic(a)).map(|a| a.id.clone()));
        Self {
            sources,
            number: 1,
            expected: None,
            seen: HashSet::new(),
            video_count: 0,
            candidates: vec![],
            step: 0,
        }
    }
    pub fn advance(&mut self, reader: &mut impl Reader) -> Result<Report> {
        const CHANGED: &str = "核對期間媒體或分頁已變更，請重新整理。";
        let album = self.sources.front().ok_or("這次核對已完成。")?;
        let excluding = !album.is_empty();
        let Page {
            photos,
            videos,
            total,
            pages,
        } = reader.page(album, self.number, excluding)?;
        if self.expected.is_some_and(|p| p != (total, pages)) || (!excluding && !videos.is_empty())
        {
            return Err(CHANGED.into());
        }
        self.expected = Some((total, pages));
        self.video_count += videos.len() as u64 + photos.iter().filter(|p| p.video).count() as u64;
        for id in videos
            .into_iter()
            .chain(photos.iter().map(|p| p.id.clone()))
        {
            if !self.seen.insert(id) {
                return Err(CHANGED.into());
            }
        }
        if !excluding {
            self.candidates.extend(photos.into_iter().map(|mut p| {
                p.album = Some("完全無相簿");
                p
            }));
        }
        let mut completed = None;
        if self.number >= pages {
            if self.seen.len() as u64 != total {
                return Err(format!(
                    "相簿分頁共收到 {} 筆相異資料，Flickr 回報 {total} 筆。請重新核對。",
                    self.seen.len()
                ));
            }
            if excluding {
                self.candidates.retain(|p| !self.seen.contains(&p.id));
                completed = Some((
                    album.clone(),
                    std::mem::take(&mut self.seen),
                    self.video_count,
                ));
            } else {
                self.seen.clear();
            }
            self.sources.pop_front();
            if self.candidates.is_empty() {
                self.sources.clear();
            }
            self.video_count = 0;
            self.expected = None;
            self.number = 1;
        } else {
            self.number += 1;
        }
        self.step += 1;
        let mut photos = None;
        let status = match self.sources.front() {
            Some(id) if id.is_empty() => format!("讀取無相簿媒體，第 {} 頁", self.number),
            Some(_) => format!("排除自動上傳，第 {} 頁", self.number),
            None => {
                sort_by_upload(&mut self.candidates);
                photos = Some(std::mem::take(&mut self.candidates));
                "核對完成".into()
            }
        };
        Ok(Report {
            step: self.step,
            completed,
            status,
            photos,
        })
    }
}
