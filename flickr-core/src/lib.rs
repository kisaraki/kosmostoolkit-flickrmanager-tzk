pub mod album_admin;
pub mod auth;
pub mod edits;
pub mod metadata;
pub mod unfiled;
use auth::Credentials;
use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
mod quota;
use quota::pace;
pub use quota::used;
pub type Result<T> = std::result::Result<T, String>;
fn needed(mode: &str, count: usize) -> usize {
    let adds = if mode == "remove" { 0 } else { count };
    adds + if mode == "add" { 0 } else { count.div_ceil(50) }
}
pub struct Api {
    http: Client,
    c: Credentials,
    user: String,
    access: Access,
    pub calls: u32,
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
}
#[derive(Serialize, Clone)]
pub struct Photo {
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
    pub fn albums(&mut self) -> Result<Vec<Album>> {
        let mut out = vec![];
        let mut seen = HashSet::new();
        let mut page = 1;
        loop {
            let response = self.get(
                "flickr.photosets.getList",
                &[("page", &page.to_string()), ("per_page", "500")],
            )?;
            let root = &response["photosets"];
            let (n, pages) = page_count(root, page)?;
            for a in root["photoset"].as_array().into_iter().flatten() {
                let id = txt(&a["id"]);
                check_id(&id)?;
                if !seen.insert(id.clone()) {
                    return Err("相簿分頁重複，請重新整理".into());
                }
                out.push(Album {
                    id,
                    title: txt(&a["title"]),
                    videos: num(&a["count_videos"]).or_else(|| num(&a["videos"])),
                    count: num(&a["count_photos"])
                        .or_else(|| num(&a["photos"]))
                        .unwrap_or(0),
                });
            }
            if page >= pages {
                if out.len() as u64 != n {
                    return Err("相簿總數變動，請重新整理".into());
                }
                break;
            }
            page += 1;
        }
        Ok(out)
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
        // Fetch mixed media consistently. Verify the server's full page totals
        // before excluding video IDs from the virtual album.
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
        let v = self.get(method, &params)?;
        let root = &v[key];
        let (total, pages) = page_count(root, page)?;
        if !album.is_empty()
            && (txt(&root["owner"]) != self.user || (unfiled && txt(&root["id"]) != album))
        {
            return Err("無法驗證相簿擁有者".into());
        }
        self.decode_page(root, total, pages, unfiled || ids_only, None)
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
                ("media", "photos"),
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
        self.decode_page(root, total, pages, true, Some(day))
    }

    fn decode_page(
        &self,
        root: &Value,
        total: u64,
        pages: u64,
        strict: bool,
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
            if a["media"] == "video" {
                videos.push(id);
                continue;
            }
            if day.is_some_and(|d| a["owner"] != self.user || !txt(&a["datetaken"]).starts_with(d))
            {
                return Err("日期查詢回傳了其他帳號或日期的資料，已保留原索引。".into());
            }
            if strict && a["media"] != "photo" {
                return Err("Flickr 未提供可核對的媒體類型。".into());
            }
            let thumb = ["url_n", "url_s"]
                .iter()
                .map(|k| txt(&a[k]))
                .find(|v| {
                    url::Url::parse(v).is_ok_and(|u| {
                        u.scheme() == "https"
                            && u.host_str()
                                .is_some_and(|h| h.ends_with(".staticflickr.com"))
                    })
                })
                .unwrap_or_default();
            let uploaded = num(&a["dateupload"])
                .and_then(|t| chrono::DateTime::from_timestamp(t as i64, 0))
                .map(|dt| {
                    dt.with_timezone(&chrono::Local)
                        .format("%Y-%m-%d %H:%M:%S")
                        .to_string()
                })
                .unwrap_or_default();
            let link = format!("https://www.flickr.com/photos/{}/{id}/", self.user);
            out.push(Photo {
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
        before_cleanup: bool,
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
        let mode = if before_cleanup {
            "create-before-cleanup"
        } else {
            "create"
        };
        if let Err(first) = self.execute(mode, "", &id, ids, &[], report) {
            if !before_cleanup {
                return Err(format!("已建立「{title}」，請勿重複新增。{first}"));
            }
            // The album ID is authoritative even when getPhotos reports a stale
            // page total. Never repeat create/add. Stay inside the same operation
            // until every selected photo, including the cover, is accounted for.
            use unfiled::Reader;
            confirm_created_target(
                &id,
                ids,
                &first,
                report,
                |query| match query {
                    TargetCheck::Album => self
                        .check_members(&id, ids, true, &[], "正在重讀新相簿", report)
                        .map(|_| vec![id.clone()]),
                    TargetCheck::Photo(photo) => self.sets(photo),
                },
                std::thread::sleep,
            )?;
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
        self.execute(mode, from, to, ids, albums, report)
    }
    fn remove_chunk(&mut self, from: &str, chunk: &[String]) -> Result<()> {
        self.call(
            "flickr.photosets.removePhotos",
            true,
            &[("photoset_id", from), ("photo_ids", &chunk.join(","))],
        )?;
        Ok(())
    }

    // Only called after every target ID has been observed. A lost response
    // may leave the current chunk uncertain, but later chunks were never sent.
    pub fn detach_automatic(
        &mut self,
        album: &Album,
        cleanup: &mut AutoCleanup,
        report: &dyn Fn(AlbumProgress),
    ) -> Result<()> {
        let ids = &cleanup.matched;
        validate("remove", &album.id, "", ids)?;
        if !self.access.can_write() || !cleanup.target_confirmed || !unfiled::automatic(album) {
            return Err("尚未確認目標或自動上傳相簿，未解除來源。".into());
        }
        self.confirm_automatic(&album.id)?;
        let pages = album
            .count
            .saturating_add(album.videos.unwrap_or(0))
            .div_ceil(500);
        if used()? + ids.len().div_ceil(50) + ids.len().min(pages as usize).max(1) > 3000 {
            return Err("已加入目標，剩餘額度不足，未解除自動上傳。".into());
        }
        cleanup.send_chunks(|chunk, attempted, total| {
            report(AlbumProgress::write(format!(
                "目標已核實，正在解除自動上傳 · {attempted} / {total} 張"
            )));
            self.remove_chunk(&album.id, chunk)
        })?;
        report(AlbumProgress::step("解除已送出，等候 Flickr 更新來源清單…"));
        std::thread::sleep(std::time::Duration::from_millis(750));
        // A single full snapshot can resolve most of a large batch even
        // when some IDs are still visible on Flickr. Never replay writes.
        cleanup.pending = self.match_members(album, &cleanup.matched, &|text| {
            report(AlbumProgress::step(format!("確認解除結果 · {text}")))
        })?;
        if !cleanup.pending.is_empty() {
            return Err(format!("自動上傳仍列出 {} 張照片。", cleanup.pending.len()));
        }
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
                if sets.iter().any(|s| s == album) != present {
                    return Err(format!("照片 {id} 的相簿歸屬與預期不符。"));
                }
            }
            return Ok(());
        }
        let mut pages = albums
            .iter()
            .find(|a| a.id == album)
            .map(|a| a.count.saturating_add(a.videos.unwrap_or(0)).div_ceil(500))
            .unwrap_or(0);
        verify_members(ids, present, |page| {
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
        })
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
        confirm_read(|attempt| {
            if attempt > 0 {
                report(AlbumProgress {
                    retry: true,
                    ..AlbumProgress::step(format!(
                        "{stage} · 等候 Flickr 更新，讀回第 {} 次",
                        attempt + 1
                    ))
                });
                std::thread::sleep(std::time::Duration::from_millis(600 * u64::from(attempt)));
            }
            let result = self.check_members(album, ids, present, albums, stage, report);
            (result, self.calls - start)
        })
    }
    fn execute(
        &mut self,
        mode: &str,
        from: &str,
        to: &str,
        verify: &[String],
        albums: &[Album],
        report: &dyn Fn(AlbumProgress),
    ) -> Result<usize> {
        let creating = matches!(mode, "create" | "create-before-cleanup");
        let mut added = usize::from(creating);
        let ids = &verify[added..];
        let mut removed = 0;
        let total = verify.len();
        perform(if creating { "add" } else { mode }, ids, |step, chunk| {
            match step {
                Step::Target if mode == "create-before-cleanup" => {
                    return self.check_members(to, verify, true, albums, "正在核實新相簿", report)
                }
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
                    self.call(
                        "flickr.photosets.addPhoto",
                        true,
                        &[("photoset_id", to), ("photo_id", &joined)],
                    )?;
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

#[derive(Serialize, Debug, Default)]
pub struct AutoCleanup {
    pub matched: Vec<String>,
    pub target_confirmed: bool,
    pub attempted: usize,
    pub pending: Vec<String>,
}

impl AutoCleanup {
    fn send_chunks(
        &mut self,
        mut send: impl FnMut(&[String], usize, usize) -> Result<()>,
    ) -> Result<()> {
        if !self.target_confirmed || self.attempted != 0 {
            return Err("目標未確認或已送出解除，停止操作。".into());
        }
        for chunk in self.matched.chunks(50) {
            self.pending.extend_from_slice(chunk);
            self.attempted += chunk.len();
            send(chunk, self.attempted, self.matched.len())?;
        }
        Ok(())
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

enum TargetCheck<'a> {
    Album,
    Photo(&'a str),
}
// One initial read, two recovery passes at most, and one source check.
// Reads are scoped to the original immutable IDs, never the live selection.
fn confirm_created_target(
    target: &str,
    ids: &[String],
    first: &str,
    report: &dyn Fn(AlbumProgress),
    mut contexts: impl FnMut(TargetCheck) -> Result<Vec<String>>,
    mut wait: impl FnMut(std::time::Duration),
) -> Result<()> {
    check_id(target)?;
    if ids.is_empty() {
        return Err("沒有可核實的照片。".into());
    }
    let mut pending: Vec<_> = ids.iter().collect();
    let mut reason = first.to_owned();
    for (pass, ms) in [2500, 8000].into_iter().enumerate() {
        if [
            "HTTP 429",
            "HTTP 401",
            "HTTP 403",
            "限流",
            "額度不足",
            "每小時最多",
            "重新連線並確認授權",
        ]
        .iter()
        .any(|s| reason.contains(s))
        {
            break;
        }
        report(AlbumProgress {
            retry: true,
            ..AlbumProgress::step(format!(
                "新相簿已建立，等候 Flickr 更新。第 {} 輪將補查 {} 張，確認後自動處理自動上傳。",
                pass + 2,
                pending.len()
            ))
        });
        wait(std::time::Duration::from_millis(ms));
        // Prefer one more inexpensive album read for large selections.
        if pass == 0 && ids.len() > 20 {
            match contexts(TargetCheck::Album) {
                Ok(sets) if sets.iter().any(|id| id == target) => return Ok(()),
                Err(err) => reason = err,
                _ => (),
            }
            continue;
        }
        let mut next = Vec::new();
        let mut unread = pending.into_iter();
        while let Some(photo) = unread.next() {
            report(AlbumProgress::step(format!(
                "正在補查新相簿 · 第 {} 輪 · 已確認 {} / {} 張",
                pass + 2,
                ids.len() - unread.len() - next.len() - 1,
                ids.len()
            )));
            match contexts(TargetCheck::Photo(photo)) {
                Ok(sets) if sets.iter().any(|album| album == target) => (),
                Ok(_) => {
                    reason = format!("照片 {photo} 尚未列出目標相簿 {target}。");
                    next.push(photo);
                }
                Err(e) => {
                    reason = e;
                    next.push(photo);
                    next.extend(unread);
                    break;
                }
            }
        }
        if next.is_empty() {
            return Ok(());
        }
        pending = next;
    }
    Err(format!(
        "新相簿 {target} 尚有 {} / {} 張未確認。{reason}",
        pending.len(),
        ids.len()
    ))
}

// Short consistency delays are common. Bound foreground retries by both
// request count and attempts. A longer wait belongs to the background queue.
fn confirm_read(mut read: impl FnMut(u32) -> (Result<()>, u32)) -> Result<()> {
    for attempt in 0..3 {
        let (result, calls) = read(attempt);
        match result {
            Err(reason)
                if attempt < 2
                    && calls < 4
                    && (reason.starts_with("目標仍有")
                        || reason.starts_with("來源仍列出")
                        || reason.contains("相簿歸屬與預期不符")
                        || reason.contains("相簿分頁")) =>
            {
                continue
            }
            other => return other,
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
fn verify_members(
    ids: &[String],
    present: bool,
    mut read: impl FnMut(u64) -> Result<unfiled::Page>,
) -> Result<()> {
    let mut seen = HashSet::new();
    let mut expected = None;
    let mut pending: HashSet<_> = ids.iter().map(String::as_str).collect();
    for page in 1.. {
        let p = read(page)?;
        if expected
            .replace((p.total, p.pages))
            .is_some_and(|prev| prev != (p.total, p.pages))
            || p.videos.into_iter().any(|id| !seen.insert(id))
        {
            return Err("相簿分頁變動或重複。".into());
        }
        for item in p.photos {
            if present {
                pending.remove(item.id.as_str());
            } else if pending.contains(item.id.as_str()) {
                return Err(format!("來源仍列出照片 {}。", item.id));
            }
            if !seen.insert(item.id) {
                return Err("相簿分頁有重複項目。".into());
            }
        }
        if seen.len() as u64 > p.total || (page >= p.pages && seen.len() as u64 != p.total) {
            return Err("相簿分頁筆數不符。".into());
        }
        if present && pending.is_empty() {
            return Ok(());
        }
        if page >= p.pages {
            return if present {
                Err(format!("目標仍有 {} 張未查到。", pending.len()))
            } else {
                Ok(())
            };
        }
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
        for (i, part) in ids.chunks(50).enumerate() {
            send(Step::Remove, part).map_err(|e| format!("已收到 {} 張解除的回應。{e}", i * 50))?;
        }
        send(Step::Source, ids)
            .map_err(|e| format!("Flickr 已接受解除，尚未核實。{e} 未重送變更。"))?;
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
    fn small_changes_in_large_albums_only_check_touched_ids() {
        let a = Album {
            id: "1".into(),
            title: "a".into(),
            count: 9074,
            videos: Some(47),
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
    fn delayed_membership_only_retries_reads() {
        let mut actions = Vec::new();
        let ids = vec!["7".into()];
        perform("move", &ids, |step, _| {
            if step == Step::Target || step == Step::Source {
                return confirm_read(|n| {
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
            ("目標仍有 2 張未查到。", 5, 1),
            ("來源仍列出照片 1。", 1, 3),
        ] {
            let mut n = 0;
            assert!(confirm_read(|_| {
                n += 1;
                (Err(msg.into()), calls)
            })
            .is_err());
            assert_eq!(n, expected);
        }
    }
    #[test]
    fn auto_cleanup_tracks_only_sent_chunks_and_never_replays() {
        let mut state = AutoCleanup {
            matched: (1..=120).map(|n| n.to_string()).collect(),
            ..Default::default()
        };
        assert!(state.send_chunks(|_, _, _| panic!()).is_err());
        state.target_confirmed = true;
        let result = state.send_chunks(|chunk, attempted, total| {
            assert_eq!(total, 120);
            assert_eq!(chunk.len(), 50);
            if attempted == 100 {
                Err("lost reply".into())
            } else {
                Ok(())
            }
        });
        assert!(result.is_err());
        assert_eq!(state.attempted, 100);
        assert_eq!(state.pending, state.matched[..100]);
        assert!(state.send_chunks(|_, _, _| panic!()).is_err());
    }
    #[test]
    fn stale_new_album_pages_recover_by_id_including_cover() {
        let mut reads = vec![];
        let mut rounds = 0;
        let ids = ["1".into(), "2".into(), "3".into()];
        confirm_created_target(
            "33",
            &ids,
            "相簿分頁筆數不符。",
            &|_| {},
            |query| {
                let TargetCheck::Photo(photo) = query else {
                    panic!("unexpected bulk read")
                };
                reads.push(photo.to_owned());
                if photo == "1" && reads.len() == 1 {
                    Ok(vec!["11".into()])
                } else {
                    Ok(vec!["11".into(), "33".into()])
                }
            },
            |_| rounds += 1,
        )
        .unwrap();
        assert_eq!(reads, ["1", "2", "3", "1"]);
        assert_eq!(rounds, 2);
    }
    #[test]
    fn large_album_recovery_prefers_a_single_read_before_per_photo_checks() {
        let ids: Vec<_> = (1..=255).map(|i| i.to_string()).collect();
        let mut calls = 0;
        confirm_created_target(
            "33",
            &ids,
            "相簿分頁筆數不符。",
            &|_| {},
            |query| {
                calls += 1;
                assert!(matches!(query, TargetCheck::Album));
                Ok(vec!["33".into()])
            },
            |_| {},
        )
        .unwrap();
        assert_eq!(calls, 1);
    }
    #[test]
    fn missing_membership_and_limited_reads_do_not_unlock_cleanup() {
        let ids = ["1".into(), "2".into()];
        for reason in ["相簿分頁筆數不符。", "HTTP 429"] {
            let mut reads = 0;
            let err = confirm_created_target(
                "33",
                &ids,
                reason,
                &|_| {},
                |query| {
                    let TargetCheck::Photo(photo) = query else {
                        panic!("unexpected bulk read")
                    };
                    reads += 1;
                    if photo == "1" {
                        Ok(vec!["33".into()])
                    } else {
                        Ok(vec!["11".into()])
                    }
                },
                |_| {},
            )
            .unwrap_err();
            assert_eq!(reads, if reason == "HTTP 429" { 0 } else { 3 });
            assert!(err.contains("未確認"));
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
    fn verify_complete_membership() {
        let ids = vec!["7".into()];
        let read = |n: u64| {
            Ok(unfiled::Page {
                photos: vec![Photo {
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
        assert!(verify_members(&ids, true, read).is_ok());
        assert!(verify_members(&ids, false, read).is_err());
        assert!(verify_members(&["8".into()], false, read).is_ok());
        assert!(verify_members(&["8".into()], false, |_| read(1)).is_err());
        assert!(verify_members(&["8".into()], true, read).is_err());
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
    fn page_numbers() {
        let v = serde_json::json!({"total":"534","pages":2,"page":"2"});
        assert_eq!(page_count(&v, 2), Ok((534, 2)));
        assert!(page_count(&v, 1).is_err());
    }
}
