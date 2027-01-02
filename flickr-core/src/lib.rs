pub mod album_admin;
mod album_order;
pub mod auth;
pub mod cover;
pub mod download;
pub mod edits;
pub mod locale;
pub mod metadata;
pub mod slides;
pub mod trash;
pub mod unfiled;
pub mod upload;
use auth::Credentials;
use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
mod quota;
use quota::pace;
pub use quota::used;
pub type Result<T> = std::result::Result<T, String>;
pub const REMOVE_BATCH: usize = 50;
const ALBUM_UNAVAILABLE: &str = "[flickr.photosets.getPhotos:1]";
fn needed(mode: &str, count: usize) -> usize {
    let adds = if mode == "remove" { 0 } else { count };
    adds + if mode == "add" {
        0
    } else {
        count.div_ceil(REMOVE_BATCH)
    }
}
struct Selection<'a> {
    write: &'a [String],
    verify: &'a [String],
    existing: Option<&'a mut HashSet<String>>,
}

// The estimate is only a cost hint. Only a fresh signed album read can
// suppress addPhoto, and every requested ID remains in the final gate.
fn missing_additions(
    ids: &[String],
    hint: usize,
    pages: u64,
    read: impl FnMut(u64) -> Result<unfiled::Page>,
) -> Result<Vec<String>> {
    if pages.max(1) >= hint.min(ids.len()) as u64 {
        return Ok(ids.to_vec());
    }
    scan_members(ids, Check::Overlap, read)
}
pub struct Api {
    http: Client,
    c: Credentials,
    user: String,
    access: Access,
    pub calls: u32,
    bins: Option<Vec<trash::Bin>>,
}
#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Read,
    Write,
    Delete,
}
impl Access {
    pub fn can_write(self) -> bool {
        self != Self::Read
    }
    fn allows(self, name: &str) -> bool {
        match name {
            "flickr.photos.delete" => self == Self::Delete,
            "flickr.photosets.addPhoto"
            | "flickr.photosets.removePhotos"
            | "flickr.photosets.create"
            | "flickr.photosets.setPrimaryPhoto"
            | "flickr.photosets.orderSets"
            | "flickr.photosets.editMeta"
            | "flickr.photosets.delete"
            | "flickr.photos.setMeta" => self.can_write(),
            _ => false,
        }
    }
}
#[derive(Serialize, Clone, Debug)]
pub struct Album {
    pub id: String,
    pub title: String,
    pub count: u64,
    pub videos: Option<u64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub cover: String,
    pub created: Option<u64>,
    pub updated: Option<u64>,
}
#[derive(Serialize, Clone)]
pub struct Photo {
    pub video: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<&'static str>,
    pub id: String,
    pub title: String,
    pub date: String,
    pub uploaded: String,
    pub thumb: String,
    pub link: String,
}
fn txt(x: &Value) -> String {
    x.as_str()
        .or_else(|| x["_content"].as_str())
        .unwrap_or("")
        .to_owned()
}
fn num(x: &Value) -> Option<u64> {
    x.as_u64().or_else(|| x.as_str()?.parse().ok())
}
fn okid(s: &str) -> bool {
    !s.is_empty() && s.len() < 32 && s.bytes().all(|v| v.is_ascii_digit())
}
fn check_id(s: &str) -> Result<()> {
    if okid(s) {
        Ok(())
    } else {
        Err("識別碼無效".into())
    }
}
// Some Flickr listings omit size URLs even when the standard server and
// photo secret are present. Use the same small rendition as getInfo.
fn preview_url(photo: &Value, id: &str) -> String {
    for key in ["url_n", "url_s"] {
        let value = txt(&photo[key]);
        if let Ok(mut url) = url::Url::parse(&value) {
            if matches!(url.scheme(), "https" | "http")
                && url
                    .host_str()
                    .is_some_and(|h| h.ends_with(".staticflickr.com"))
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && ["_n.jpg", "_m.jpg", "_s.jpg"]
                    .iter()
                    .any(|suffix| url.path().ends_with(suffix))
                && url.set_scheme("https").is_ok()
            {
                return url.to_string();
            }
        }
    }
    static_thumbnail(photo, id)
}

// getList includes the primary photo's server and secret. Use the same
// validated URL and cache key as the photo wall, without an extra API call.
fn static_thumbnail(photo: &Value, id: &str) -> String {
    let server = num(&photo["server"]);
    let secret = txt(&photo["secret"]);
    if let Some(server) = server {
        if okid(id) && !secret.is_empty() && secret.bytes().all(|b| b.is_ascii_hexdigit()) {
            return format!("https://live.staticflickr.com/{server}/{id}_{secret}_n.jpg");
        }
    }
    String::new()
}
fn page_count(v: &Value, page: u64) -> Result<(u64, u64)> {
    let total = num(&v["total"]).ok_or("Flickr 未提供總數")?;
    let pages = num(&v["pages"]).ok_or("分頁格式錯誤")?;
    if pages > 3000
        || total > 1_500_000
        || (total > 0 && (num(&v["page"]) != Some(page) || page > pages))
    {
        return Err("分頁不完整或超過單次上限".into());
    }
    Ok((total, pages))
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct CatalogGap {
    pub reported: u64,
    pub received: u64,
}
#[derive(Debug)]
struct CatalogRead {
    // Includes managed trash albums at their exact website positions.
    raw_ids: Vec<String>,
    albums: Vec<Album>,
    bins: Vec<trash::Bin>,
    gap: Option<CatalogGap>,
}
impl CatalogRead {
    fn complete(self) -> Result<(Vec<Album>, Vec<trash::Bin>)> {
        if let Some(CatalogGap { reported, received }) = self.gap {
            return Err(format!(
                "相簿總數變動，Flickr 回報 {reported} 本，實收 {received} 本。"
            ));
        }
        Ok((self.albums, self.bins))
    }
}

// Retry only a changing getList snapshot. Use a different page boundary
// so a cached page cannot be combined with pages from the first attempt.
fn read_catalog(mut fetch: impl FnMut(u64, u64) -> Result<Value>) -> Result<CatalogRead> {
    let mut previous = None;
    let mut drift = String::new();
    'attempt: for limit in [500, 499] {
        let mut out = vec![];
        let mut bins = vec![];
        let mut raw_ids = vec![];
        let mut seen = HashSet::new();
        let mut page = 1;
        let mut expected = None;
        loop {
            let response = fetch(page, limit)?;
            let root = &response["photosets"];
            let (n, pages) = page_count(root, page)?;
            if expected.is_some_and(|v| v != (n, pages)) {
                drift = format!("相簿總數變動，第 {page} 頁的總數或頁數與首頁不同。");
                break;
            }
            expected = Some((n, pages));
            let rows = root["photoset"].as_array().ok_or("相簿清單格式錯誤")?;
            for a in rows {
                let id = txt(&a["id"]);
                check_id(&id)?;
                if !seen.insert(id.clone()) {
                    drift = format!("相簿分頁重複，第 {page} 頁含重複的相簿。");
                    continue 'attempt;
                }
                raw_ids.push(id.clone());
                if let Some(bin) =
                    trash::Bin::parse(&id, &txt(&a["title"]), &txt(&a["description"]))
                {
                    bins.push(bin);
                    continue;
                }
                out.push(Album {
                    id,
                    title: txt(&a["title"]),
                    cover: static_thumbnail(a, &txt(&a["primary"])),
                    created: num(&a["date_create"]).filter(|&v| v > 0),
                    updated: num(&a["date_update"]).filter(|&v| v > 0),
                    videos: num(&a["count_videos"]).or_else(|| num(&a["videos"])),
                    count: num(&a["count_photos"])
                        .or_else(|| num(&a["photos"]))
                        .unwrap_or(0),
                });
            }
            if page >= pages {
                if seen.len() as u64 != n {
                    let received = seen.len() as u64;
                    // Positive evidence only. Both independent reads must finish
                    // with the same raw IDs (including the managed trash album)
                    // and total. Never merge attempts or infer a missing album.
                    if received > 0
                        && previous
                            .as_ref()
                            .is_some_and(|(total, ids)| *total == n && *ids == seen)
                    {
                        return Ok(CatalogRead {
                            raw_ids,
                            albums: out,
                            bins,
                            gap: Some(CatalogGap {
                                reported: n,
                                received,
                            }),
                        });
                    }
                    previous = Some((n, seen));
                    drift = format!("相簿總數變動，Flickr 回報 {n} 本，實收 {received} 本。");
                    break;
                }
                return Ok(CatalogRead {
                    raw_ids,
                    albums: out,
                    bins,
                    gap: None,
                });
            }
            page += 1;
        }
    }
    Err(drift)
}

impl Api {
    pub fn account_id(&self) -> &str {
        &self.user
    }
    pub fn access(&self) -> Access {
        self.access
    }
    pub fn same_account(&self, other: &Api) -> bool {
        self.user == other.user
    }
    fn call(&mut self, m: &str, post: bool, params: &[(&str, &str)]) -> Result<Value> {
        self.request_optional(m, post, params)?
            .ok_or_else(|| "Flickr 找不到照片或無權讀取，請重新整理。".into())
    }
    fn request_optional(
        &mut self,
        m: &str,
        post: bool,
        params: &[(&str, &str)],
    ) -> Result<Option<Value>> {
        match (post, m) {
            (
                false,
                "flickr.auth.oauth.checkToken"
                | "flickr.photosets.getList"
                | "flickr.photosets.getInfo"
                | "flickr.photosets.getPhotos"
                | "flickr.photos.getNotInSet"
                | "flickr.photos.search"
                | "flickr.photos.getAllContexts"
                | "flickr.photos.getInfo"
                | "flickr.photos.getSizes"
                | "flickr.people.getPhotos",
            ) => {}
            (true, method) if self.access.allows(method) => {}
            _ => return Err("目前的連線權限不允許此操作。".into()),
        }
        pace()?;
        self.calls += 1;
        let mut args = vec![("method", m), ("format", "json"), ("nojsoncallback", "1")];
        args.extend_from_slice(params);
        let response = self.c.request(
            &self.http,
            "https://www.flickr.com/services/rest",
            post,
            &args,
        )?;
        let v: Value = serde_json::from_str(&response).map_err(|_| "Flickr 回應格式有誤")?;
        Self::parse_reply(m, v)
    }
    fn parse_reply(m: &str, v: Value) -> Result<Option<Value>> {
        match (v["stat"].as_str(), m, num(&v["code"])) {
            (Some("fail"), "flickr.photos.getInfo" | "flickr.photosets.getInfo", Some(1)) => {
                Ok(None)
            }
            (Some("ok"), _, _) | (Some("fail"), "flickr.photosets.addPhoto", Some(3)) => {
                Ok(Some(v))
            }
            // A failed read must never be decoded as an empty member list.
            (Some("fail"), "flickr.photosets.getPhotos", Some(1)) => Err(format!(
                "{ALBUM_UNAVAILABLE} Flickr 找不到相簿或目前無法讀取。"
            )),
            (_, _, Some(98 | 99)) => Err("請重新連線並確認授權範圍。".into()),
            (_, _, code) => Err(format!(
                "Flickr {m} 回應錯誤 {}，已暫停。請重新整理確認結果。",
                code.unwrap_or_default()
            )),
        }
    }
    fn get(&mut self, m: &str, p: &[(&str, &str)]) -> Result<Value> {
        self.call(m, false, p)
    }
    fn fetch_catalog(&mut self) -> Result<CatalogRead> {
        read_catalog(|page, limit| {
            self.get(
                "flickr.photosets.getList",
                &[
                    ("page", &page.to_string()),
                    ("per_page", &limit.to_string()),
                ],
            )
        })
    }
    // Only initial desktop login may expose an incomplete list. All existing
    // consumers (including trash and album updates) require a full catalogue.
    pub fn login_catalog(&mut self) -> Result<(Vec<Album>, Option<CatalogGap>)> {
        let snapshot = self.fetch_catalog()?;
        self.bins = if snapshot.gap.is_none() {
            Some(snapshot.bins)
        } else {
            None
        };
        Ok((snapshot.albums, snapshot.gap))
    }
    pub fn albums(&mut self) -> Result<Vec<Album>> {
        let (albums, bins) = self.fetch_catalog()?.complete()?;
        self.bins = Some(bins);
        Ok(albums)
    }
    pub fn photos(&mut self, album: &str, page: u64) -> Result<(Vec<Photo>, u64, u64)> {
        let p = self.index_page(album, page)?;
        Ok((p.photos, p.total, p.pages))
    }
    pub fn index_page(&mut self, album: &str, page: u64) -> Result<unfiled::Page> {
        self.read_page(album, page, false, false)
    }
    pub fn inventory_page(&mut self, page: u64) -> Result<unfiled::Page> {
        self.read_page("", page, false, true)
    }
    fn read_page(
        &mut self,
        album: &str,
        page: u64,
        unfiled: bool,
        ids_only: bool,
    ) -> Result<unfiled::Page> {
        let page_str = page.to_string();
        let mut params = vec![
            ("page", page_str.as_str()),
            ("per_page", "500"),
            (
                "extras",
                if ids_only {
                    "media"
                } else {
                    "date_taken,date_upload,url_n,url_s,media"
                },
            ),
        ];
        // Browsing preserves the exact mixed-media order. ID-only reads
        // distinguish video IDs for album deletion previews.
        let owner = self.user.clone();
        let (method, key) = if album.is_empty() && unfiled {
            ("flickr.photos.getNotInSet", "photos")
        } else if album.is_empty() {
            params.push(("user_id", "me"));
            ("flickr.people.getPhotos", "photos")
        } else {
            check_id(album)?;
            params.push(("user_id", &owner));
            params.push(("photoset_id", album));
            ("flickr.photosets.getPhotos", "photoset")
        };
        let v = self.get(method, &params).map_err(|error| {
            if !album.is_empty() {
                format!("{error} 相簿 ID {album}，第 {page} 頁。")
            } else {
                error
            }
        })?;
        let root = &v[key];
        let (total, pages) = page_count(root, page)?;
        if !album.is_empty()
            && (txt(&root["owner"]) != self.user || (unfiled && txt(&root["id"]) != album))
        {
            return Err("無法驗證相簿擁有者".into());
        }
        Self::decode_page(
            &self.user,
            root,
            total,
            pages,
            unfiled || ids_only,
            ids_only,
            None,
        )
    }

    /// Read only the owner's camera-day metadata, without retrieving image bytes.
    pub fn taken_page(&mut self, day: &str, page: u64) -> Result<unfiled::Page> {
        let (start, end) = day_limits(day)?;
        if !(1..=3000).contains(&page) {
            return Err("頁碼無效".into());
        }
        let v = self.get(
            "flickr.photos.search",
            &[
                ("user_id", "me"),
                ("media", "all"),
                ("min_taken_date", &start),
                ("max_taken_date", &end),
                ("sort", "date-taken-desc"),
                ("per_page", "500"),
                ("page", &page.to_string()),
                ("extras", "date_taken,date_upload,url_n,url_s,media"),
            ],
        )?;
        let root = &v["photos"];
        let (total, pages) = page_count(root, page)?;
        Self::decode_page(&self.user, root, total, pages, true, false, Some(day))
    }

    fn decode_page(
        owner: &str,
        root: &Value,
        total: u64,
        pages: u64,
        strict: bool,
        ids_only: bool,
        day: Option<&str>,
    ) -> Result<unfiled::Page> {
        let mut out = vec![];
        let mut videos = vec![];
        let records = root["photo"].as_array();
        if total > 0 && records.is_none_or(Vec::is_empty) {
            return Err("照片分頁不完整，請重新整理。".into());
        }
        for a in records.into_iter().flatten() {
            let id = txt(&a["id"]);
            check_id(&id)?;
            let video = a["media"] == "video";
            if video && ids_only {
                videos.push(id);
                continue;
            }
            if day.is_some_and(|d| a["owner"] != owner || !txt(&a["datetaken"]).starts_with(d)) {
                return Err("日期查詢回傳了其他帳號或日期的資料，已保留原索引。".into());
            }
            if strict && !video && a["media"] != "photo" {
                return Err("Flickr 未提供可核對的媒體類型。".into());
            }
            let thumb = if ids_only {
                String::new()
            } else {
                preview_url(a, &id)
            };
            let uploaded = num(&a["dateupload"])
                .and_then(|t| chrono::DateTime::from_timestamp(t as i64, 0))
                .map(|dt| {
                    dt.with_timezone(&chrono::Local)
                        .format("%Y-%m-%d %H:%M:%S")
                        .to_string()
                })
                .unwrap_or_default();
            let link = format!("https://www.flickr.com/photos/{owner}/{id}/");
            out.push(Photo {
                video,
                album: None,
                id,
                title: txt(&a["title"]),
                date: txt(&a["datetaken"]),
                uploaded,
                thumb,
                link,
            });
        }
        Ok(unfiled::Page {
            photos: out,
            videos,
            total,
            pages,
        })
    }
    pub fn create_album(
        &mut self,
        title: &str,
        description: &str,
        ids: &[String],
        report: &dyn Fn(AlbumProgress),
    ) -> Result<String> {
        let title = title.trim();
        if !self.access.can_write()
            || title.is_empty()
            || title.chars().any(char::is_control)
            || title.chars().count() > 255
            || description.chars().count() > 2000
            || ids.is_empty()
            || ids.len() > 2900
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err("請確認編輯權限、相簿名稱及所選照片。".into());
        }
        for id in ids {
            check_id(id)?;
        }
        if used()? + ids.len() + ids.len().div_ceil(500) > 3000 {
            return Err("剩餘請求額度不足，尚未新增相簿。".into());
        }
        report(AlbumProgress::write("正在建立相簿並設定封面…"));
        let v = self
            .call(
                "flickr.photosets.create",
                true,
                &[
                    ("title", title),
                    ("description", description),
                    ("primary_photo_id", &ids[0]),
                ],
            )
            .map_err(|e| format!("{e} 將自動同步相簿清單，請勿重複新增。"))?;
        let id = txt(&v["photoset"]["id"]);
        check_id(&id).map_err(|_| "已建立相簿但無法核對 ID，將自動同步相簿清單。")?;
        report(AlbumProgress {
            text: "已建立相簿，正在核對封面及相片…".into(),
            created: Some(id.clone()),
            writing: false,
            retry: false,
        });
        if let Err(first) = self.execute(
            "add",
            "",
            &id,
            Selection {
                write: &ids[1..],
                verify: ids,
                existing: None,
            },
            &[],
            report,
        ) {
            return Err(format!("已建立「{title}」，請勿重複新增。{first}"));
        }
        Ok(id)
    }
    pub fn change(
        &mut self,
        mode: &str,
        from: &str,
        to: &str,
        ids: &[String],
        albums: &[Album],
        report: &dyn Fn(AlbumProgress),
    ) -> Result<usize> {
        if !self.access.can_write() {
            return Err("目前為唯讀權限".into());
        }
        validate(mode, from, to, ids)?;
        let calls = needed(mode, ids.len());
        let left = 3000usize.saturating_sub(used()?);
        if calls + minimum_checks(mode, ids.len()) > left {
            return Err(format!("本批需要 {calls} 次寫入及額外讀回核對，程式本小時剩餘 {left} 次。尚未更動相簿，請減少張數或稍後再試。"));
        }
        self.execute(
            mode,
            from,
            to,
            Selection {
                write: ids,
                verify: ids,
                existing: None,
            },
            albums,
            report,
        )
    }
    pub fn add_selection(
        &mut self,
        to: &str,
        ids: &[String],
        albums: &[Album],
        hint: usize,
        existing: &mut HashSet<String>,
        report: &dyn Fn(AlbumProgress),
    ) -> Result<usize> {
        if !self.access.can_write() {
            return Err("目前為唯讀權限".into());
        }
        validate("add", "", to, ids)?;
        let album = albums
            .iter()
            .find(|a| a.id == to)
            .ok_or("請重新核對目標相簿。")?;
        let pages = album
            .count
            .saturating_add(album.videos.unwrap_or(0))
            .div_ceil(500)
            .max(1);
        let pending = missing_additions(
            ids,
            hint,
            pages,
            self.member_reader(to, albums, "正在比對目標，略過已加入的項目", report),
        )?;
        let skipped = ids.len() - pending.len();
        if skipped > 0 {
            let sending: HashSet<_> = pending.iter().collect();
            existing.extend(ids.iter().filter(|id| !sending.contains(id)).cloned());
        }
        // When the live read found every ID there is no intervening write
        // to verify. For partial overlap check the entire selection after adding.
        if !pending.is_empty() {
            if used()? + pending.len() + minimum_checks("add", ids.len()) > 3000 {
                return Err("本小時剩餘額度不足，尚未變更。".into());
            }
            self.execute(
                "add",
                "",
                to,
                Selection {
                    write: &pending,
                    verify: ids,
                    existing: Some(existing),
                },
                albums,
                report,
            )?;
        }
        Ok(skipped)
    }
    fn remove_chunk(&mut self, from: &str, chunk: &[String]) -> Result<()> {
        self.call(
            "flickr.photosets.removePhotos",
            true,
            &[("photoset_id", from), ("photo_ids", &chunk.join(","))],
        )?;
        Ok(())
    }

    pub fn check_members(
        &mut self,
        album: &str,
        ids: &[String],
        present: bool,
        albums: &[Album],
        stage: &str,
        report: &dyn Fn(AlbumProgress),
    ) -> Result<()> {
        self.read_members(
            album,
            ids,
            if present {
                Check::Present
            } else {
                Check::Absent
            },
            albums,
            stage,
            report,
        )
    }
    fn read_members(
        &mut self,
        album: &str,
        ids: &[String],
        check: Check,
        albums: &[Album],
        stage: &str,
        report: &dyn Fn(AlbumProgress),
    ) -> Result<()> {
        use unfiled::Reader;
        check_id(album)?;
        if albums
            .iter()
            .find(|a| a.id == album)
            .is_some_and(|a| prefer_contexts(a, ids.len()))
        {
            for (i, id) in ids.iter().enumerate() {
                report(AlbumProgress::step(format!(
                    "{stage} · 第 {} / {} 張",
                    i + 1,
                    ids.len()
                )));
                let sets = self.sets(id)?;
                if sets.iter().any(|s| s == album) != (check != Check::Absent) {
                    return Err(format!("照片 {id} 的相簿歸屬與預期不符。"));
                }
            }
            return Ok(());
        }
        verify_members(ids, check, self.member_reader(album, albums, stage, report))
    }

    // A move must prove every selected ID, including any missing from a
    // stale tail. Only an explicit detach can narrow the approved batch.
    pub fn source_exclusions(
        &mut self,
        moving: bool,
        album: &str,
        ids: &[String],
        albums: &[Album],
        report: &dyn Fn(AlbumProgress),
    ) -> Result<HashSet<String>> {
        use unfiled::Reader;
        check_id(album)?;
        let stage = "正在檢查來源相簿";
        let source = albums.iter().find(|a| a.id == album);
        let unresolved = if source.is_some_and(|a| prefer_contexts(a, ids.len())) {
            ids.to_vec()
        } else {
            let pages = scan_members(
                ids,
                Check::Source,
                self.member_reader(album, albums, stage, report),
            );
            resolve_auto_source(pages, source, ids, || {
                report(AlbumProgress::step(
                    "自動上傳清單暫時無法讀取，正在核對原相簿 ID…",
                ));
                self.albums()
            })?
        };
        if moving && unresolved.len() > 100 {
            return Err(format!("來源清單仍有 {} 筆缺少歸屬證明，超過自動補查上限 100 筆。請先同步來源或縮小選片範圍。",unresolved.len()));
        }
        if !unresolved.is_empty() && used()? + unresolved.len() > 3000 {
            return Err(format!(
                "本小時請求額度不足，仍需核對 {} 筆來源。",
                unresolved.len()
            ));
        }
        excluded_from_source(album, &unresolved, |i, id| {
            report(AlbumProgress::step(format!(
                "逐筆核對來源歸屬 · 第 {} / {} 筆",
                i + 1,
                unresolved.len()
            )));
            self.sets(id)
        })
    }

    fn member_reader<'a>(
        &'a mut self,
        album: &'a str,
        albums: &[Album],
        stage: &'a str,
        report: &'a dyn Fn(AlbumProgress),
    ) -> impl FnMut(u64) -> Result<unfiled::Page> + 'a {
        let mut pages = albums
            .iter()
            .find(|a| a.id == album)
            .map(|a| a.count.saturating_add(a.videos.unwrap_or(0)).div_ceil(500))
            .unwrap_or(0);
        move |page| {
            let suffix = if pages >= page {
                format!(" / {pages}")
            } else {
                String::new()
            };
            report(AlbumProgress::step(format!(
                "{stage} · 第 {page}{suffix} 頁"
            )));
            let result = self.read_page(album, page, true, true)?;
            pages = result.pages;
            Ok(result)
        }
    }
    // Re-read only the membership gate. In a move the source must remain
    // untouched until the target has been observed, even after a slow write.
    fn confirm_members(
        &mut self,
        album: &str,
        ids: &[String],
        present: bool,
        albums: &[Album],
        stage: &str,
        report: &dyn Fn(AlbumProgress),
    ) -> Result<()> {
        let start = self.calls;
        let target_pages = present
            && !albums
                .iter()
                .find(|a| a.id == album)
                .is_some_and(|a| prefer_contexts(a, ids.len()));
        let mut supplemented = false;
        confirm_read(present, |delay| {
            if delay > 0 {
                match used() {
                    Ok(n) if n < 2899 => (),
                    Ok(_) => return (Err("已保留操作額度，暫停核實。".into()), self.calls - start),
                    Err(e) => return (Err(e), self.calls - start),
                }
                report(AlbumProgress {
                    retry: true,
                    ..AlbumProgress::step(format!(
                        "{stage} · 等候 Flickr 更新，{} 秒後自動重查，不重送變更",
                        f64::from(delay) / 1000.0
                    ))
                });
                std::thread::sleep(std::time::Duration::from_millis(u64::from(delay)));
            }
            let result = if target_pages {
                // A slow page may lag behind getAllContexts. Only supplement
                // unresolved IDs, once, inside the original write gate.
                let before = self.calls;
                let scan = scan_members(
                    ids,
                    Check::Target,
                    self.member_reader(album, albums, stage, report),
                );
                scan.and_then(|missing| {
                    use unfiled::Reader;
                    let cost = self.calls - before;
                    let spent = self.calls - start;
                    let can_probe = !supplemented
                        && (delay > 0
                            || cost.saturating_add(spent) > TARGET_READ_LIMIT
                            || missing.len() <= cost as usize);
                    let budget = TARGET_READ_LIMIT.saturating_sub(spent) as usize;
                    let limit = if can_probe && !missing.is_empty() && missing.len() <= budget {
                        supplemented = true;
                        budget.min(2899usize.saturating_sub(used()?))
                    } else {
                        0
                    };
                    verify_target_remainder(album, &missing, limit, |i, id| {
                        report(AlbumProgress::step(format!(
                            "正在補查目標歸屬 · 第 {} / {} 筆，不重送加入",
                            i + 1,
                            missing.len()
                        )));
                        self.sets(id)
                    })
                })
            } else {
                self.check_members(album, ids, present, albums, stage, report)
            };
            (result, self.calls - start)
        })
    }
    fn execute(
        &mut self,
        mode: &str,
        from: &str,
        to: &str,
        selection: Selection<'_>,
        albums: &[Album],
        report: &dyn Fn(AlbumProgress),
    ) -> Result<usize> {
        let Selection {
            write: ids,
            verify,
            mut existing,
        } = selection;
        let mut added = verify.len() - ids.len();
        let mut removed = 0;
        let total = verify.len();
        perform(mode, ids, |step, chunk| {
            match step {
                Step::Target => {
                    return self.confirm_members(
                        to,
                        verify,
                        true,
                        albums,
                        "正在核實目標相簿",
                        report,
                    )
                }
                Step::Source => {
                    return self.confirm_members(
                        from,
                        verify,
                        false,
                        albums,
                        "正在核實來源已解除",
                        report,
                    )
                }
                Step::Add => {
                    added += 1;
                    report(AlbumProgress::write(format!(
                        "正在加入目標相簿 · 第 {added} / {total} 張"
                    )));
                    let joined = chunk.join(",");
                    let reply = self.call(
                        "flickr.photosets.addPhoto",
                        true,
                        &[("photoset_id", to), ("photo_id", &joined)],
                    )?;
                    if let Some(known) = existing.as_deref_mut() {
                        record_duplicate(known, &joined, &reply);
                    }
                }
                Step::Remove => {
                    let start = removed + 1;
                    removed += chunk.len();
                    let prefix = if mode == "move" {
                        "目標已核實，"
                    } else {
                        ""
                    };
                    report(AlbumProgress::write(format!(
                        "{prefix}正在解除來源 · 第 {start}–{removed} / {total} 張"
                    )));
                    self.remove_chunk(from, chunk)?;
                }
            }
            Ok(())
        })
    }
}

#[derive(Serialize)]
pub struct AlbumProgress {
    pub text: String,
    pub created: Option<String>,
    pub writing: bool,
    #[serde(skip)]
    pub retry: bool,
}
impl AlbumProgress {
    fn step(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            created: None,
            writing: false,
            retry: false,
        }
    }
    fn write(text: impl Into<String>) -> Self {
        Self {
            writing: true,
            ..Self::step(text)
        }
    }
}

// Both skipped entries and Flickr's already-in-album reply are no-ops for counts.
fn record_duplicate(known: &mut HashSet<String>, id: &str, reply: &Value) {
    if reply["stat"] == "fail" && num(&reply["code"]) == Some(3) {
        known.insert(id.into());
    }
}

const TARGET_READ_LIMIT: u32 = 20;

fn verify_target_remainder(
    album: &str,
    missing: &[String],
    budget: usize,
    mut read: impl FnMut(usize, &str) -> Result<Vec<String>>,
) -> Result<()> {
    if missing.len() > budget {
        return Err(format!("目標仍有 {} 筆未查到。", missing.len()));
    }
    for (i, id) in missing.iter().enumerate() {
        if !read(i, id)?.iter().any(|a| a == album) {
            return Err(format!("目標仍有選片未查到，項目 {id} 尚未列在目標相簿。"));
        }
    }
    Ok(())
}

// Keep the destination gate inside the original operation. Only repeat reads:
// after this function returns an error the background queue cannot remove a source.
fn confirm_read(target: bool, mut read: impl FnMut(u32) -> (Result<()>, u32)) -> Result<()> {
    let delays: &[u32] = if target {
        &[0, 2000, 6000, 15000, 30000]
    } else {
        &[0, 600]
    };
    let mut previous = 0;
    for (attempt, &delay) in delays.iter().enumerate() {
        let (result, calls) = read(delay);
        let Err(reason) = result else { return Ok(()) };
        let cost = calls.saturating_sub(previous);
        previous = calls;
        let transient = reason.contains("相簿歸屬與預期不符")
            || reason.starts_with("相簿分頁變動")
            || reason.starts_with("照片分頁不完整")
            || if target {
                reason.starts_with("目標仍有")
                    || reason.starts_with("相簿分頁筆數不符")
                    || reason.starts_with(ALBUM_UNAVAILABLE)
            } else {
                reason.starts_with("來源仍列出")
            };
        let affordable = if target {
            calls.saturating_add(cost) <= TARGET_READ_LIMIT
        } else {
            calls < 4
        };
        if !transient || !affordable || attempt + 1 == delays.len() {
            return Err(reason);
        }
    }
    unreachable!()
}
fn prefer_contexts(album: &Album, n: usize) -> bool {
    album
        .count
        .saturating_add(album.videos.unwrap_or(0))
        .div_ceil(500)
        > n as u64
}
fn day_limits(day: &str) -> Result<(String, String)> {
    if day.len() != 10
        || !day.is_ascii()
        || chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_err()
        || day.starts_with("0000")
    {
        return Err("拍攝日期無效。".into());
    }
    Ok((format!("{day} 00:00:00"), format!("{day} 23:59:59")))
}
fn minimum_checks(mode: &str, n: usize) -> usize {
    if mode == "remove" {
        1
    } else {
        n.div_ceil(500) + usize::from(mode == "move")
    }
}
// A failed getPhotos is not proof that the album disappeared. A fresh
// owner catalogue must still contain the exact source before falling back
// to per-item checks. Never substitute a different same-named album.
fn resolve_auto_source(
    pages: Result<Vec<String>>,
    source: Option<&Album>,
    ids: &[String],
    refresh: impl FnOnce() -> Result<Vec<Album>>,
) -> Result<Vec<String>> {
    match (pages, source) {
        (Err(reason), Some(original))
            if unfiled::automatic(original) && reason.starts_with(ALBUM_UNAVAILABLE) =>
        {
            if refresh()?
                .iter()
                .any(|a| a.id == original.id && unfiled::automatic(a))
            {
                Ok(ids.to_vec())
            } else {
                Err(format!(
                    "{reason} 原自動上傳相簿已不在目前帳號的自動上傳清單，未改用其他同名相簿。"
                ))
            }
        }
        (other, _) => other,
    }
}

fn excluded_from_source(
    album: &str,
    unresolved: &[String],
    mut read: impl FnMut(usize, &str) -> Result<Vec<String>>,
) -> Result<HashSet<String>> {
    let mut excluded = HashSet::new();
    for (i, id) in unresolved.iter().enumerate() {
        let sets = read(i, id)?;
        if !sets.iter().any(|a| a == album) {
            excluded.insert(id.clone());
        }
    }
    Ok(excluded)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Check {
    Present,
    Overlap,
    Target,
    Absent,
    Source,
}

fn verify_members(
    ids: &[String],
    check: Check,
    read: impl FnMut(u64) -> Result<unfiled::Page>,
) -> Result<()> {
    let missing = scan_members(ids, check, read)?;
    if !missing.is_empty() {
        return Err(format!("目標仍有 {} 張未查到。", missing.len()));
    }
    Ok(())
}

fn scan_members(
    ids: &[String],
    check: Check,
    mut read: impl FnMut(u64) -> Result<unfiled::Page>,
) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    let mut expected = None;
    let present = check != Check::Absent;
    let mut pending: HashSet<_> = ids.iter().map(String::as_str).collect();
    let mut full_prefix = true;
    for page in 1.. {
        let p = read(page)?;
        let length = p.photos.len() + p.videos.len();
        if !present && p.total > p.pages.saturating_mul(500) {
            return Err(format!(
                "相簿分頁筆數不符。Flickr 回報 {} 筆，但 {} 頁最多容納 {} 筆。",
                p.total,
                p.pages,
                p.pages.saturating_mul(500)
            ));
        }
        if expected
            .replace((p.total, p.pages))
            .is_some_and(|prev| prev != (p.total, p.pages))
        {
            return Err("相簿分頁變動或重複。".into());
        }
        for id in p.photos.into_iter().map(|item| item.id).chain(p.videos) {
            if present {
                pending.remove(id.as_str());
            } else if pending.contains(id.as_str()) {
                return Err(format!("來源仍列出項目 {id}。"));
            }
            if !seen.insert(id) {
                return Err("相簿分頁有重複項目。".into());
            }
        }
        // Stable pages can prove the presence of an ID even while Flickr's
        // total lags. Missing IDs must still pass an independent check.
        let drift =
            seen.len() as u64 > p.total || (page >= p.pages && seen.len() as u64 != p.total);
        let usable = full_prefix
            && page == p.pages
            && (1..=500).contains(&length)
            && p.total > 0
            && match check {
                Check::Source | Check::Target => true,
                // Overlap must never turn a partial page into a list of writes.
                Check::Overlap => pending.is_empty(),
                Check::Absent | Check::Present => false,
            };
        if length > 500 || (drift && !usable) {
            return Err(format!(
                "相簿分頁筆數不符。第 {page} 頁累計 {} 筆，Flickr 回報共 {} 筆。",
                seen.len(),
                p.total
            ));
        }
        if present && (pending.is_empty() || page >= p.pages) {
            return Ok(ids
                .iter()
                .filter(|id| pending.contains(id.as_str()))
                .cloned()
                .collect());
        }
        if page >= p.pages {
            return Ok(Vec::new());
        }
        full_prefix &= length == 500;
    }
    unreachable!()
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Step {
    Add,
    Target,
    Remove,
    Source,
}
fn validate(mode: &str, from: &str, to: &str, ids: &[String]) -> Result<()> {
    if !matches!(mode, "add" | "remove" | "move")
        || ids.is_empty()
        || ids.len() > 2900
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err("操作無效，單批請選 1 至 2900 張不重複的照片。".into());
    }
    if mode != "remove" {
        check_id(to)?;
    }
    if mode != "add" {
        check_id(from)?;
    }
    if mode != "remove" && from == to {
        return Err("請選擇不同的相簿".into());
    }
    for id in ids {
        check_id(id)?;
    }
    Ok(())
}
// Only the post-acknowledgement read can produce this marker. A timeout,
// quota failure, authentication error or failed write must stop dispatch.
const ACCEPTED_DETACH: &str = "Flickr 已接受解除，尚未核實。";
pub fn awaiting_source_read(error: &str) -> bool {
    error.strip_prefix(ACCEPTED_DETACH).is_some_and(|reason| {
        reason.starts_with("來源仍列出")
            || reason.starts_with("相簿分頁筆數不符")
            || reason.starts_with("照片分頁不完整")
            || reason.starts_with(ALBUM_UNAVAILABLE)
            || (reason.starts_with("照片 ") && reason.contains("的相簿歸屬與預期不符。"))
    })
}
fn perform(
    mode: &str,
    ids: &[String],
    mut send: impl FnMut(Step, &[String]) -> Result<()>,
) -> Result<usize> {
    if mode != "remove" {
        for (i, id) in ids.iter().enumerate() {
            send(Step::Add, std::slice::from_ref(id))
                .map_err(|e| format!("已收到 {i} 張加入目標的回應，尚未解除來源。{e}"))?;
        }
        send(Step::Target, ids)
            .map_err(|e| format!("目標尚未核實，未解除來源。{e} 未重送變更。"))?;
    }
    if mode != "add" {
        for (i, part) in ids.chunks(REMOVE_BATCH).enumerate() {
            send(Step::Remove, part)
                .map_err(|e| format!("已收到 {} 張解除的回應。{e}", i * REMOVE_BATCH))?;
        }
        send(Step::Source, ids).map_err(|e| format!("{ACCEPTED_DETACH}{e} 未重送變更。"))?;
    }
    Ok(ids.len())
}
/// Only small Flickr JPEG thumbnails may pass through this loader.
pub fn thumbnail(url: &str) -> Result<String> {
    use base64::Engine;
    use std::io::Read;
    static CLIENT: std::sync::OnceLock<Result<Client>> = std::sync::OnceLock::new();
    let parsed = url::Url::parse(url).map_err(|_| "縮圖網址錯誤")?;
    if parsed.scheme() != "https"
        || !parsed
            .host_str()
            .is_some_and(|h| h.ends_with(".staticflickr.com"))
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !["_n.jpg", "_m.jpg", "_s.jpg"]
            .iter()
            .any(|s| parsed.path().ends_with(s))
    {
        return Err("非 Flickr 縮圖".into());
    }
    let client = CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(std::time::Duration::from_secs(12))
                .build()
                .map_err(|_| "縮圖連線失敗".into())
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let response = client.get(parsed).send().map_err(|_| "縮圖下載失敗")?;
    if !response.status().is_success() {
        return Err("縮圖暫時無法讀取".into());
    }
    let mut data = vec![];
    response
        .take(512001)
        .read_to_end(&mut data)
        .map_err(|_| "縮圖讀取錯誤")?;
    if data.len() > 512000 || !data.starts_with(&[255, 216, 255]) {
        return Err("縮圖格式或大小不符".into());
    }
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(data)
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_recovers_missing_size_urls_without_downloading_originals() {
        use serde_json::json;
        for server in [json!(123), json!("123")] {
            let p = json!({"server":server,"secret":"ab0099","url_n":"https://live.staticflickr.com/123/45_ab0099_o.jpg"});
            assert_eq!(
                preview_url(&p, "45"),
                "https://live.staticflickr.com/123/45_ab0099_n.jpg"
            );
        }
        assert_eq!(
            preview_url(
                &json!({"url_s":"http://live.staticflickr.com/123/45_ab0099_m.jpg"}),
                "45"
            ),
            "https://live.staticflickr.com/123/45_ab0099_m.jpg"
        );
        for p in [
            json!({"server":"123","secret":"../foo"}),
            json!({"url_n":"https://live.staticflickr.com.example.org/x_n.jpg"}),
            json!({"server":"123","originalsecret":"ab0099"}),
        ] {
            assert_eq!(preview_url(&p, "45"), "");
        }
    }
    #[test]
    fn thumbnail_rejects_untrusted_or_full_size_urls() {
        for url in [
            "http://live.staticflickr.com/test_n.jpg",
            "https://staticflickr.com.invalid/test_n.jpg",
            "https://live.staticflickr.com/photo_o.jpg",
            "file:///photo_n.jpg",
        ] {
            assert!(thumbnail(url).is_err());
        }
    }
    #[test]
    fn auto_source_fallback_requires_same_live_album_then_positive_per_item_proof() {
        let album = |id: &str, title: &str| Album {
            id: id.into(),
            title: title.into(),
            count: 5322,
            videos: Some(47),
            created: None,
            cover: String::new(),
            updated: None,
        };
        let auto = album("11", "自動上傳");
        let ids = vec!["1".to_string(), "2".to_string()];
        let failed = || Err(ALBUM_UNAVAILABLE.to_string());
        let check = resolve_auto_source(failed(), Some(&auto), &ids, || {
            Ok(vec![album("22", "自動上傳"), album("11", " 自動上傳 ")])
        })
        .unwrap();
        assert_eq!(check, ids);
        let skipped = excluded_from_source("11", &check, |_, id| {
            Ok(vec![if id == "1" { "11".into() } else { "22".into() }])
        })
        .unwrap();
        assert_eq!(skipped, HashSet::from(["2".to_string()]));
        for list in [
            vec![],
            vec![album("22", "自動上傳")],
            vec![album("11", "其他")],
        ] {
            assert!(resolve_auto_source(failed(), Some(&auto), &ids, || Ok(list)).is_err());
        }
        assert!(
            resolve_auto_source(failed(), Some(&auto), &ids, || Err("offline".into())).is_err()
        );
        assert!(
            resolve_auto_source(failed(), Some(&album("11", "其他")), &ids, || panic!()).is_err()
        );
        for error in ["HTTP 429", "相簿分頁有重複項目。", "無法驗證相簿擁有者"] {
            assert!(
                resolve_auto_source(Err(error.into()), Some(&auto), &ids, || panic!()).is_err()
            );
        }
        assert!(
            resolve_auto_source(Ok(vec![]), Some(&auto), &ids, || panic!())
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn small_changes_in_large_albums_only_check_touched_ids() {
        let a = Album {
            id: "1".into(),
            title: "a".into(),
            count: 9074,
            videos: Some(47),
            created: None,
            cover: String::new(),
            updated: None,
        };
        assert!(prefer_contexts(&a, 1));
        assert!(prefer_contexts(&a, 18));
        assert!(!prefer_contexts(&a, 19));
    }
    #[test]
    fn camera_day_keeps_local_boundaries() {
        assert_eq!(
            day_limits("2024-02-29").unwrap(),
            ("2024-02-29 00:00:00".into(), "2024-02-29 23:59:59".into())
        );
        for day in ["2026-02-29", "0000-00-00", "", "2023-04-30T00:00:00"] {
            assert!(day_limits(day).is_err())
        }
    }
    #[test]
    fn duplicate_add_replies_preserve_the_exact_media_ids() {
        let mut known = HashSet::from(["8".to_owned()]);
        for (id, reply) in [
            ("7", serde_json::json!({"stat":"ok"})),
            ("8", serde_json::json!({"stat":"fail","code":3})),
            ("9", serde_json::json!({"stat":"fail","code":"3"})),
        ] {
            let body = Api::parse_reply("flickr.photosets.addPhoto", reply)
                .unwrap()
                .unwrap();
            record_duplicate(&mut known, id, &body);
        }
        assert_eq!(known, HashSet::from(["8".to_owned(), "9".to_owned()]));
    }
    #[test]
    fn add_overlap_is_only_a_hint_and_live_target_controls_writes() {
        let ids: Vec<_> = (1..=100).map(|n| n.to_string()).collect();
        let page = |count: usize| unfiled::Page {
            photos: vec![],
            videos: ids[..count].to_vec(),
            total: count as u64,
            pages: 1,
        };
        let mut reads = 0;
        let missing = missing_additions(&ids, 100, 1, |_| {
            reads += 1;
            Ok(page(80))
        })
        .unwrap();
        assert_eq!(missing, ids[80..]);
        let mut writes = 0;
        perform("add", &missing, |step, _| {
            if step == Step::Add {
                writes += 1;
            }
            if step == Step::Target {
                verify_members(&ids, Check::Present, |_| {
                    reads += 1;
                    Ok(page(100))
                })?;
            }
            Ok(())
        })
        .unwrap();
        assert_eq!((reads, writes), (2, 20));
        assert!(missing_additions(&ids, 80, 1, |_| Ok(page(100)))
            .unwrap()
            .is_empty());
        assert_eq!(
            missing_additions(&ids, 1, 1, |_| panic!("unprofitable read")).unwrap(),
            ids
        );
        assert_eq!(
            missing_additions(&ids, 10, 1, |_| Ok(page(0))).unwrap(),
            ids
        );
        assert!(missing_additions(&ids, 3, 1, |_| Err("offline".into())).is_err());
        assert!(missing_additions(&ids, 3, 1, |_| Ok(unfiled::Page {
            total: 100,
            ..page(20)
        }))
        .is_err());
        assert!(verify_members(&ids, Check::Present, |_| Ok(page(99))).is_err());
    }
    #[test]
    fn batch_limit() {
        assert_eq!(needed("move", 51), 53);
        assert_eq!(needed("remove", 100), 2);
        assert_eq!(needed("add", 79), 79);
        assert_eq!(needed("move", 2900), 2958);
    }
    #[test]
    fn validation() {
        let ids = vec!["7".into()];
        assert!(validate("move", "11", "11", &ids).is_err());
        assert!(validate("remove", "", "", &ids).is_err());
        assert!(validate("add", "", "12", &ids).is_ok());
        assert!(validate("move", "11", "12", &["7".into(), "7".into()]).is_err());
    }
    #[test]
    fn copy_before_detach() {
        let mut actions = vec![];
        let ids = vec!["1".into(), "2".into()];
        perform("move", &ids, |a, _| {
            actions.push(a);
            Ok(())
        })
        .unwrap();
        assert_eq!(
            actions,
            [
                Step::Add,
                Step::Add,
                Step::Target,
                Step::Remove,
                Step::Source
            ]
        );
    }
    #[test]
    fn partial_fail_keeps_source() {
        let mut actions = vec![];
        let ids = vec!["1".into(), "2".into()];
        assert!(perform("move", &ids, |a, v| {
            actions.push(a);
            if v[0] == "2" {
                Err("failure".into())
            } else {
                Ok(())
            }
        })
        .is_err());
        assert_eq!(actions, [Step::Add, Step::Add]);
    }
    #[test]
    fn transfer_waits_for_live_ids_then_removes_once_even_if_total_lags() {
        let ids: Vec<_> = (99..=132).map(|n| n.to_string()).collect();
        let page = |n| unfiled::Page {
            photos: vec![],
            videos: (1..=n).map(|i| i.to_string()).collect(),
            pages: 1,
            total: 98,
        };
        // Preflight and absence checks stay strict.
        assert!(verify_members(&ids, Check::Present, |_| Ok(page(132))).is_err());
        assert!(verify_members(&["133".into()], Check::Absent, |_| Ok(page(132))).is_err());
        assert!(verify_members(&ids, Check::Target, |_| Ok(unfiled::Page {
            videos: (1..=132).chain([132]).map(|n| n.to_string()).collect(),
            ..page(132)
        }))
        .is_err());
        for new_album in [true, false] {
            let mut waits = vec![];
            let mut added = 0;
            let mut removed = 0;
            let writes = &ids[usize::from(new_album)..];
            perform("move", writes, |step, _| {
                match step {
                    Step::Add => added += 1,
                    Step::Remove => removed += 1,
                    Step::Target => {
                        return confirm_read(true, |delay| {
                            waits.push(delay);
                            let size = match waits.len() {
                                1 => 98,
                                2 => 131,
                                _ => 132,
                            };
                            (
                                verify_members(&ids, Check::Target, |_| Ok(page(size))),
                                waits.len() as u32,
                            )
                        })
                    }
                    Step::Source => (),
                }
                Ok(())
            })
            .unwrap();
            assert_eq!(waits, [0, 2000, 6000]);
            assert_eq!((added, removed), (writes.len(), 1));
        }
    }
    #[test]
    fn unresolved_target_stops_before_removal_without_replaying_writes() {
        for (msg, cost, expected) in [
            ("Flickr HTTP 429", 1, 1),
            ("無權存取", 1, 1),
            ("相簿分頁筆數不符。", 1, 5),
            ("目標仍有 1 張未查到。", 12, 1),
            (ALBUM_UNAVAILABLE, 1, 5),
        ] {
            let mut calls = 0;
            let mut writes = 0;
            assert!(perform("move", &["7".into()], |step, _| {
                match step {
                    Step::Add => {
                        writes += 1;
                        Ok(())
                    }
                    Step::Target => confirm_read(true, |_| {
                        calls += 1;
                        (Err(msg.into()), cost * calls)
                    }),
                    _ => panic!("source must be untouched"),
                }
            })
            .is_err());
            assert_eq!((writes, calls), (1, expected));
        }
    }
    #[test]
    fn delayed_membership_only_retries_reads() {
        let mut actions = Vec::new();
        let ids = vec!["7".into()];
        perform("move", &ids, |step, _| {
            if step == Step::Target || step == Step::Source {
                return confirm_read(step == Step::Target, |n| {
                    actions.push(step);
                    (
                        if n == 0 {
                            Err("相簿分頁變動或重複。".into())
                        } else {
                            Ok(())
                        },
                        n + 1,
                    )
                });
            }
            actions.push(step);
            Ok(())
        })
        .unwrap();
        assert_eq!(
            actions,
            [
                Step::Add,
                Step::Target,
                Step::Target,
                Step::Remove,
                Step::Source,
                Step::Source
            ]
        );
    }
    #[test]
    fn bounded_checks_stop_on_quota_or_long_scans() {
        for (msg, calls, expected) in [
            ("Flickr HTTP 429", 1, 1),
            ("相簿分頁筆數不符。", 1, 1),
            ("目標仍有 2 張未查到。", 5, 1),
            ("來源仍列出照片 1。", 1, 2),
        ] {
            let mut n = 0;
            assert!(confirm_read(false, |_| {
                n += 1;
                (Err(msg.into()), calls)
            })
            .is_err());
            assert_eq!(n, expected);
        }
    }
    #[test]
    fn move_drift_keeps_positive_ids_but_never_proves_absence() {
        let ids: Vec<_> = (501..=534).map(|n| n.to_string()).collect();
        let read = |page: u64| {
            Ok(unfiled::Page {
                photos: vec![],
                videos: ((page - 1) * 500 + 1..=(page * 500).min(534))
                    .map(|i| i.to_string())
                    .collect(),
                pages: 2,
                total: 568,
            })
        };
        assert!(verify_members(&ids, Check::Target, read).is_ok());
        assert!(verify_members(&["535".into()], Check::Absent, read).is_err());
        assert!(verify_members(&["535".into()], Check::Target, read).is_err());
        assert!(missing_additions(&ids, ids.len(), 2, read)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn supplement_only_the_missing_ids_before_any_detach() {
        let ids = vec!["1".to_owned(), "2".to_owned(), "3".to_owned()];
        let missing = scan_members(&ids, Check::Target, |_| {
            Ok(unfiled::Page {
                photos: vec![],
                videos: vec!["1".into(), "3".into()],
                pages: 1,
                total: 3,
            })
        })
        .unwrap();
        assert_eq!(missing, ["2"]);
        for result in [
            Ok(vec!["22".to_string()]),
            Ok(vec!["11".to_string()]),
            Err("HTTP 429".into()),
        ] {
            let mut actions = vec![];
            let ok = perform("move", &ids, |step, _| {
                actions.push(step);
                if step == Step::Target {
                    return verify_target_remainder("22", &missing, 1, |_, id| {
                        assert_eq!(id, "2");
                        result.clone()
                    });
                }
                Ok(())
            });
            let expected = matches!(result,Ok(ref sets) if sets[0]=="22");
            assert_eq!(ok.is_ok(), expected);
            assert_eq!(actions.contains(&Step::Remove), expected);
            assert_eq!(actions.iter().filter(|s| **s == Step::Add).count(), 3);
        }
        assert!(verify_target_remainder("22", &missing, 0, |_, _| panic!("no quota")).is_err());
        assert!(verify_target_remainder("22", &[], 0, |_, _| panic!("nothing missing")).is_ok());
    }
    #[test]
    fn move_source_and_target_can_have_stale_totals_in_either_direction() {
        for total in [1, 5] {
            let read = |_| {
                Ok(unfiled::Page {
                    photos: vec![],
                    videos: vec!["7".into(), "8".into()],
                    pages: 1,
                    total,
                })
            };
            for check in [Check::Source, Check::Target] {
                assert!(verify_members(&["7".into(), "8".into()], check, read).is_ok());
                assert!(verify_members(&["7".into(), "9".into()], check, read).is_err());
            }
            assert!(verify_members(&["9".into()], Check::Absent, read).is_err());
        }
    }
    #[test]
    fn only_pending_reads_after_accepted_detaches_can_defer() {
        for (failure, reason, expected) in [
            (Step::Source, "來源仍列出項目 7。", true),
            (Step::Source, "相簿分頁筆數不符。", true),
            (Step::Source, ALBUM_UNAVAILABLE, true),
            (Step::Source, "HTTP 429", false),
            (Step::Source, "請重新連線並確認授權範圍。", false),
            (Step::Source, "相簿分頁有重複項目。", false),
            (Step::Remove, "相簿分頁筆數不符。", false),
            (Step::Remove, "timeout", false),
        ] {
            let err = perform("remove", &["7".into()], |step, _| {
                if step == failure {
                    Err(reason.into())
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
            assert_eq!(awaiting_source_read(&err), expected, "{err}");
        }
    }
    #[test]
    fn stale_target_stops_move() {
        let mut actions = vec![];
        assert!(perform("move", &["7".into()], |a, _| {
            actions.push(a);
            if a == Step::Target {
                Err("stale".into())
            } else {
                Ok(())
            }
        })
        .is_err());
        assert_eq!(actions, [Step::Add, Step::Target]);
    }
    #[test]
    fn source_short_tail_proves_presence_not_absence() {
        let read = |page: u64| {
            Ok(unfiled::Page {
                photos: vec![],
                videos: ((page - 1) * 500 + 1..=(page * 500).min(5209))
                    .map(|n| n.to_string())
                    .collect(),
                pages: 11,
                total: 5322,
            })
        };
        let ids: Vec<_> = (5110..=5209).map(|n| n.to_string()).collect();
        let mut calls = 0;
        let pending = scan_members(&ids, Check::Source, |page| {
            calls += 1;
            read(page)
        })
        .unwrap();
        assert!(pending.is_empty());
        assert_eq!(calls, 11);
        assert!(verify_members(&["5210".into()], Check::Absent, read).is_err());
        assert!(verify_members(&ids, Check::Present, read).is_err());
        assert!(verify_members(&ids, Check::Target, read).is_ok());
        let mut ids = ids;
        ids.extend(["5210".into(), "5211".into()]);
        let pending = scan_members(&ids, Check::Source, read).unwrap();
        assert_eq!(pending, ["5210", "5211"]);
        let skipped = excluded_from_source("11", &pending, |_, id| {
            Ok(if id == "5210" {
                vec!["11".into()]
            } else {
                vec!["22".into()]
            })
        })
        .unwrap();
        assert_eq!(skipped, HashSet::from(["5211".into()]));
        assert!(excluded_from_source("11", &pending, |_, _| Err("offline".into())).is_err());
    }
    #[test]
    fn short_source_rejects_duplicate_unstable_or_incomplete_prefix() {
        for failure in ["duplicate", "drift", "prefix", "oversize"] {
            let result = scan_members(&["501".into()], Check::Source, |page| {
                let mut videos: Vec<_> = if page == 1 {
                    (1..=500).map(|n| n.to_string()).collect()
                } else {
                    vec!["501".to_string()]
                };
                if failure == "duplicate" && page == 2 {
                    videos.push("1".into());
                }
                if failure == "prefix" && page == 1 {
                    videos.pop();
                }
                if failure == "oversize" && page == 1 {
                    videos.push("502".into());
                }
                Ok(unfiled::Page {
                    photos: vec![],
                    videos,
                    pages: 2,
                    total: if failure == "drift" && page == 2 {
                        850
                    } else {
                        900
                    },
                })
            });
            assert!(result.is_err(), "{failure}");
        }
    }
    #[test]
    fn stale_total_cannot_verify_removal_even_when_every_requested_id_is_missing() {
        let mut calls = 0;
        let error = verify_members(&["330".into()], Check::Absent, |_| {
            calls += 1;
            Ok(unfiled::Page {
                photos: vec![],
                videos: vec![],
                total: 6287,
                pages: 12,
            })
        })
        .unwrap_err();
        assert!(error.contains("相簿分頁筆數不符") && error.contains("6287"));
        assert_eq!(calls, 1);
    }
    #[test]
    fn video_covers_preserve_order_and_membership_checks_include_videos() {
        let root = serde_json::json!({"photo":[{"media":"photo","id":"6"},{"media":"video","id":"7","url_n":"https://live.staticflickr.com/1/7_x_n.jpg"},{"media":"photo","id":"8"}]});
        let page = Api::decode_page("me", &root, 3, 1, true, false, None).unwrap();
        assert!(page.videos.is_empty());
        assert_eq!(
            page.photos
                .iter()
                .map(|p| (p.id.as_str(), p.video))
                .collect::<Vec<_>>(),
            [("6", false), ("7", true), ("8", false)]
        );
        assert_eq!(
            page.photos[1].thumb,
            "https://live.staticflickr.com/1/7_x_n.jpg"
        );
        let read = |_| Api::decode_page("me", &root, 3, 1, true, true, None);
        let ids = vec!["7".to_string()];
        assert!(verify_members(&ids, Check::Present, read).is_ok());
        assert!(verify_members(&ids, Check::Absent, read).is_err());
        assert!(verify_members(&ids, Check::Present, |_| {
            let mut p = read(1)?;
            p.videos.push("6".into());
            Ok(p)
        })
        .is_err());
    }
    #[test]
    fn verify_complete_membership() {
        let ids = vec!["7".into()];
        let read = |n: u64| {
            Ok(unfiled::Page {
                photos: vec![Photo {
                    video: false,
                    id: (n + 5).to_string(),
                    album: None,
                    title: String::new(),
                    date: String::new(),
                    uploaded: String::new(),
                    thumb: String::new(),
                    link: String::new(),
                }],
                videos: vec![],
                total: 2,
                pages: 2,
            })
        };
        assert!(verify_members(&ids, Check::Present, read).is_ok());
        assert!(verify_members(&ids, Check::Absent, read).is_err());
        assert!(verify_members(&["8".into()], Check::Absent, read).is_ok());
        assert!(verify_members(&["8".into()], Check::Absent, |_| read(1)).is_err());
        assert!(verify_members(&["8".into()], Check::Present, read).is_err());
    }
    #[test]
    fn album_lookup_failure_is_not_an_empty_success_or_a_failed_write() {
        for code in [serde_json::json!(1), serde_json::json!("1")] {
            let err = serde_json::json!({"stat":"fail","code":code});
            for method in [
                "flickr.photosets.getPhotos",
                "flickr.photosets.removePhotos",
                "flickr.photosets.addPhoto",
            ] {
                let error = Api::parse_reply(method, err.clone()).unwrap_err();
                assert_eq!(
                    error.contains("[flickr.photosets.getPhotos:1]"),
                    method == "flickr.photosets.getPhotos"
                );
            }
        }
        for err in [
            serde_json::json!({"code":1}),
            serde_json::json!({"stat":"fail","code":100}),
        ] {
            assert!(!Api::parse_reply("flickr.photosets.getPhotos", err)
                .unwrap_err()
                .contains("[flickr.photosets.getPhotos:1]"));
        }
    }
    #[test]
    fn only_explicit_photo_not_found_means_missing() {
        let missing = serde_json::json!({"stat":"fail","code":1});
        assert_eq!(
            Api::parse_reply("flickr.photos.getInfo", missing.clone()),
            Ok(None)
        );
        assert!(Api::parse_reply("flickr.photos.delete", missing).is_err());
        for reply in [
            serde_json::json!({"stat":"fail","code":98}),
            serde_json::json!({"code":1}),
            serde_json::json!({}),
        ] {
            assert!(Api::parse_reply("flickr.photos.getInfo", reply).is_err());
        }
    }
    #[test]
    fn login_can_browse_742_of_743_but_the_same_snapshot_cannot_authorize_writes() {
        use serde_json::json;
        let mut calls = vec![];
        let catalog = read_catalog(|page, limit| {
            calls.push((page, limit));
            let start = (page - 1) * limit + 1;
            let rows: Vec<_> = (start..=(page * limit).min(742))
                .map(|id| json!({"id":id.to_string()}))
                .collect();
            Ok(json!({"photosets":{"page":page,"pages":"2","total":"743","photoset":rows}}))
        })
        .unwrap();
        assert_eq!(calls, [(1, 500), (2, 500), (1, 499), (2, 499)]);
        assert_eq!(catalog.albums.len(), 742);
        assert_eq!(catalog.albums.last().unwrap().id, "742");
        assert_eq!(
            catalog.gap,
            Some(CatalogGap {
                reported: 743,
                received: 742
            })
        );
        assert!(catalog.complete().unwrap_err().contains("實收 742 本"));
    }
    #[test]
    fn login_never_combines_conflicting_ids_or_accepts_an_empty_or_duplicate_read() {
        use serde_json::json;
        for sample in ["conflict", "empty", "duplicate", "invalid"] {
            let r = read_catalog(|_, limit| {
                let rows = match sample {
                    "conflict" => json!([{"id":limit.to_string()}]),
                    "empty" => json!([]),
                    "duplicate" => json!([{"id":"1"},{"id":"1"}]),
                    _ => json!([{"id":"x"}]),
                };
                Ok(json!({"photosets":{"page":1,"pages":1,"total":2,"photoset":rows}}))
            });
            assert!(r.is_err(), "{sample}");
        }
    }
    #[test]
    fn album_cover_uses_primary_not_album_id_and_requires_valid_metadata() {
        use serde_json::json;
        let snapshot = read_catalog(|page, _| {
            assert_eq!(page, 1);
            Ok(
                json!({"photosets":{"page":1,"pages":1,"total":4,"photoset":[
                    {"id":"11","primary":"555","server":"123","secret":"aa00bc"},
                    {"id":"12","primary":"../wrong","server":"123","secret":"aa00bc"},
                    {"id":"13","primary":"123","server":5,"secret":"no/path"},
                    {"id":"14"}
                ]}}),
            )
        })
        .unwrap();
        let rows = serde_json::to_value(snapshot.albums).unwrap();
        assert_eq!(
            rows[0]["cover"],
            "https://live.staticflickr.com/123/555_aa00bc_n.jpg"
        );
        for row in &rows.as_array().unwrap()[1..] {
            assert!(row.get("cover").is_none());
        }
    }
    #[test]
    fn catalog_uses_raw_ids_including_the_managed_bin() {
        use serde_json::json;
        let (list,bins)=read_catalog(|page,limit|{
           assert_eq!((page,limit),(1,500));
           Ok(json!({"photosets":{"page":1,"pages":1,"total":2,"photoset":[
             {"id":"11","title":"旅行"},
             {"id":"22","title":"待刪除相簿","description":{"_content":"tzKflickrmanager-trash-v1 a6ecb874-f354-4615-953a-8f071b863aca 2026-12-20 cb22fc47-425e-4944-962d-f66b9e9562db"}}
           ]}}))
        }).and_then(CatalogRead::complete).unwrap();
        assert_eq!((list.len(), bins.len()), (1, 1));
        assert_eq!(list[0].id, "11");
    }
    #[test]
    fn catalog_drift_restarts_at_page_one_without_mixing_results() {
        use serde_json::json;
        let mut calls = vec![];
        let (list,_)=read_catalog(|page,limit|{
            calls.push((page, limit));
            let (id,total,pages)=match (limit,page) {
               (500,1)=>("11",3,2),
               (500,2)=>("22",2,2),
               (499,1)=>("33",1,1),
               _=>panic!("unexpected read")
            };
            Ok(json!({"photosets":{"page":page,"pages":pages,"total":total,"photoset":[{"id":id}]}}))
        }).and_then(CatalogRead::complete).unwrap();
        assert_eq!(calls, [(1, 500), (2, 500), (1, 499)]);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "33");
    }
    #[test]
    fn catalog_aborts_on_persistent_drift_duplicates_or_service_errors() {
        use serde_json::json;
        for rows in [json!([{"id":"11"}]), json!([{"id":"11"},{"id":"11"}])] {
            let mut calls = 0;
            let err = read_catalog(|_, _| {
                calls += 1;
                Ok(json!({"photosets":{"page":1,"pages":1,"total":2,"photoset":rows}}))
            })
            .and_then(CatalogRead::complete)
            .unwrap_err();
            assert!(err.contains("相簿總數變動") || err.contains("相簿分頁重複"));
            assert_eq!(calls, 2);
        }
        let mut calls = 0;
        let err = read_catalog(|_, _| {
            calls += 1;
            Err("HTTP 429".into())
        })
        .unwrap_err();
        assert_eq!(err, "HTTP 429");
        assert_eq!(calls, 1);
    }
    #[test]
    fn page_numbers() {
        let v = serde_json::json!({"total":"534","pages":2,"page":"2"});
        assert_eq!(page_count(&v, 2), Ok((534, 2)));
        assert!(page_count(&v, 1).is_err());
    }
}
