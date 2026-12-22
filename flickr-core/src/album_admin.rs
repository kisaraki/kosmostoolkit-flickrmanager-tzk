//! Album administration. A destructive preview is bound to one account, one
//! real album and the exact members read from Flickr, never IDs from the UI.
use super::{check_id, num, txt, unfiled::Reader, used, Access, Album, Api, Result};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Meta {
    title: String,
    description: String,
    updated: Option<u64>,
}
fn metadata(v: &Value, id: &str, owner: &str) -> Result<Meta> {
    let a = &v["photoset"];
    if txt(&a["id"]) != id
        || txt(&a["owner"]) != owner
        || !a["title"]["_content"].is_string()
        || !a["description"]["_content"].is_string()
    {
        return Err("無法驗證相簿、擁有者或原始說明。".into());
    }
    Ok(Meta {
        title: txt(&a["title"]),
        description: txt(&a["description"]),
        updated: num(&a["date_update"]),
    })
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
struct Members {
    photos: BTreeSet<String>,
    videos: BTreeSet<String>,
}
impl Members {
    fn insert(&mut self, id: String, video: bool) -> Result<()> {
        check_id(&id)?;
        if self.photos.contains(&id) || self.videos.contains(&id) {
            return Err("相簿分頁有重複項目，請重新核對。".into());
        }
        if video {
            self.videos.insert(id);
        } else {
            self.photos.insert(id);
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct Entry {
    id: String,
    title: String,
    others: BTreeSet<String>,
    #[serde(skip)]
    revision: String,
}
#[derive(Serialize)]
pub struct RemovalPlan {
    token: String,
    total: usize,
    videos: usize,
    photos: Vec<Entry>,
    #[serde(skip)]
    id: String,
    #[serde(skip)]
    owner: String,
    #[serde(skip)]
    meta: Meta,
    #[serde(skip)]
    members: Members,
}
#[derive(Default, Serialize)]
pub struct Outcome {
    pub deleted: Vec<String>,
    pub removed: bool,
    pub renamed: Option<String>,
    pub error: Option<String>,
}

pub struct Progress<'a> {
    pub send: &'a dyn Fn(String),
    pub stopped: &'a dyn Fn() -> bool,
}
impl Progress<'_> {
    fn step(&self, text: impl Into<String>) -> Result<()> {
        if (self.stopped)() {
            return Err("已停止後續處理。".into());
        }
        (self.send)(text.into());
        Ok(())
    }
}

fn title(raw: &str) -> Result<&str> {
    let value = raw.trim();
    if value.is_empty() || value.chars().count() > 255 || value.chars().any(char::is_control) {
        return Err("相簿名稱需為 1 至 255 個字元的單行文字。".into());
    }
    Ok(value)
}
fn other_sets(sets: Vec<String>, album: &str) -> Result<BTreeSet<String>> {
    let mut ids: BTreeSet<_> = sets.into_iter().collect();
    if !ids.remove(album) {
        return Err("照片已不在此相簿中，請重新核對。".into());
    }
    Ok(ids)
}
// Per item: two preview reads, two checks, one delete, one confirmation.
// Reserve capacity for another album listing, album removal and UI reload.
fn batch_size(count: usize, pages: usize, remaining: usize) -> Result<usize> {
    if count == 0 {
        return Err("此相簿沒有可刪除的照片，請選「僅移除相簿」。".into());
    }
    let n = count.min(remaining.saturating_sub(12 + 2 * pages) / 6);
    if n == 0 {
        return Err("Flickr 請求額度不足，請稍後再試。".into());
    }
    Ok(n)
}

impl RemovalPlan {
    fn validate(
        &self,
        access: Access,
        owner: &str,
        id: &str,
        token: &str,
        confirmation: &str,
    ) -> Result<()> {
        if access != Access::Delete
            || owner != self.owner
            || id != self.id
            || token != self.token
            || self.photos.is_empty()
            || confirmation != format!("刪除 {} 張照片", self.photos.len())
        {
            return Err("刪除權限、核對清單或確認文字不符。".into());
        }
        Ok(())
    }
    fn run(
        &self,
        api: &mut impl AlbumService,
        progress: &Progress,
        out: &mut Outcome,
    ) -> Result<()> {
        progress.step("正在重新核對相簿與照片清單…")?;
        if api.meta(&self.id)?.as_ref() != Some(&self.meta)
            || api.members(&self.id, progress)? != self.members
        {
            return Err("相簿內容已變更，請重新核對。".into());
        }
        for (i, entry) in self.photos.iter().enumerate() {
            progress.step(format!(
                "核對照片歸屬 · 第 {} / {} 張",
                i + 1,
                self.photos.len()
            ))?;
            if other_sets(api.contexts(&entry.id)?, &self.id)? != entry.others {
                return Err(format!("照片 {} 的相簿歸屬已變更，已停止。", entry.id));
            }
            progress.step(format!(
                "永久刪除並核實 · 第 {} / {} 張",
                i + 1,
                self.photos.len()
            ))?;
            api.delete_entry(entry)
                .map_err(|e| format!("照片 {} 處理中斷。{e} 請先核對，勿重送。", entry.id))?;
            out.deleted.push(entry.id.clone());
        }
        if self.photos.len() < self.total {
            return Ok(());
        }
        progress.step("正在確認相簿是否已移除…")?;
        // Flickr may have removed the set together with its final photo.
        if let Some(meta) = api.meta(&self.id)? {
            if meta.title != self.meta.title || meta.description != self.meta.description {
                return Err("相簿資料已改變，保留相簿。".into());
            }
            let rest = api.members(&self.id, progress)?;
            if !rest.photos.is_empty() || rest.videos != self.members.videos {
                return Err("相簿仍有照片或影片清單已變更，已停止移除相簿。".into());
            }
            progress.step("正在移除相簿並核實…")?;
            remove_verified(api, &self.id)?;
        }
        out.removed = true;
        Ok(())
    }
}

trait AlbumService {
    fn meta(&mut self, id: &str) -> Result<Option<Meta>>;
    fn members(&mut self, id: &str, progress: &Progress) -> Result<Members>;
    fn contexts(&mut self, id: &str) -> Result<Vec<String>>;
    fn delete_entry(&mut self, entry: &Entry) -> Result<()>;
    fn remove(&mut self, id: &str) -> Result<()>;
    fn rename_album(&mut self, id: &str, name: &str, description: &str) -> Result<()>;
}
fn remove_verified(api: &mut impl AlbumService, id: &str) -> Result<()> {
    api.remove(id)?;
    for _ in 0..3 {
        if api.meta(id)?.is_none() {
            return Ok(());
        }
    }
    Err("Flickr 已接受移除相簿，但尚未核實。將自動同步清單，勿重送。".into())
}
fn edit(
    api: &mut impl AlbumService,
    album: &Album,
    new_title: Option<&str>,
    out: &mut Outcome,
) -> Result<()> {
    let meta = api.meta(&album.id)?.ok_or("找不到此相簿，請重新整理。")?;
    if meta.title != album.title {
        return Err("相簿名稱已變更，請重新整理。".into());
    }
    if let Some(value) = new_title {
        let name = title(value)?;
        if name == meta.title {
            return Err("相簿名稱未變更。".into());
        }
        api.rename_album(&album.id, name, &meta.description)?;
        for _ in 0..3 {
            if api
                .meta(&album.id)?
                .is_some_and(|m| m.title == name && m.description == meta.description)
            {
                out.renamed = Some(name.to_owned());
                return Ok(());
            }
        }
        return Err("Flickr 已接受更名，但尚未核實名稱與說明。將自動同步清單，勿重送。".into());
    }
    remove_verified(api, &album.id)?;
    out.removed = true;
    Ok(())
}
impl AlbumService for Api {
    fn meta(&mut self, id: &str) -> Result<Option<Meta>> {
        check_id(id)?;
        let owner = self.user.clone();
        self.request_optional(
            "flickr.photosets.getInfo",
            false,
            &[("photoset_id", id), ("user_id", &owner)],
        )?
        .map(|v| metadata(&v, id, &owner))
        .transpose()
    }
    fn members(&mut self, id: &str, progress: &Progress) -> Result<Members> {
        let mut result = Members::default();
        let mut expected = None;
        for page in 1.. {
            progress.step(format!("核對相簿成員 · 第 {page} 頁"))?;
            let p = self.page(id, page, true)?;
            if *expected.get_or_insert((p.total, p.pages)) != (p.total, p.pages) {
                return Err("相簿分頁已變更。".into());
            }
            for photo in p.photos {
                result.insert(photo.id, false)?;
            }
            for video in p.videos {
                result.insert(video, true)?;
            }
            if page >= p.pages {
                if (result.photos.len() + result.videos.len()) as u64 != p.total {
                    return Err("相簿成員清單不完整。".into());
                }
                break;
            }
        }
        Ok(result)
    }
    fn contexts(&mut self, id: &str) -> Result<Vec<String>> {
        self.sets(id)
    }
    fn delete_entry(&mut self, entry: &Entry) -> Result<()> {
        self.delete_photo(&entry.id, &entry.revision, &format!("刪除 {}", entry.id))
    }
    fn remove(&mut self, id: &str) -> Result<()> {
        self.call("flickr.photosets.delete", true, &[("photoset_id", id)])?;
        Ok(())
    }
    fn rename_album(&mut self, id: &str, name: &str, description: &str) -> Result<()> {
        self.call(
            "flickr.photosets.editMeta",
            true,
            &[
                ("photoset_id", id),
                ("title", name),
                ("description", description),
            ],
        )?;
        Ok(())
    }
}
impl Api {
    pub fn confirm_automatic(&mut self, id: &str) -> Result<()> {
        if self.meta(id)?.is_some_and(|m| m.title.trim() == "自動上傳") {
            Ok(())
        } else {
            Err("「自動上傳」已更名或不存在，已停止解除。".into())
        }
    }
    pub fn automatic_matches(
        &mut self,
        album: &Album,
        ids: &[String],
        send: &dyn Fn(String),
    ) -> Result<Vec<String>> {
        self.confirm_automatic(&album.id)?;
        self.match_members(album, ids, send)
    }
    pub(crate) fn match_members(
        &mut self,
        album: &Album,
        ids: &[String],
        send: &dyn Fn(String),
    ) -> Result<Vec<String>> {
        if super::prefer_contexts(album, ids.len()) {
            let mut found = Vec::new();
            for (n, id) in ids.iter().enumerate() {
                send(format!("核對自動上傳 · {} / {}", n + 1, ids.len()));
                if self.sets(id)?.contains(&album.id) {
                    found.push(id.clone());
                }
            }
            Ok(found)
        } else {
            let members = self.members(
                &album.id,
                &Progress {
                    send,
                    stopped: &|| false,
                },
            )?;
            Ok(ids
                .iter()
                .filter(|id| members.photos.contains(*id))
                .cloned()
                .collect())
        }
    }
    pub fn preview_removal(&mut self, album: &Album, progress: &Progress) -> Result<RemovalPlan> {
        if self.access != Access::Delete {
            return Err("請先切換為「管理與刪除」權限。".into());
        }
        let id = &album.id;
        let meta = self.meta(id)?.ok_or("找不到相簿，請重新整理。")?;
        if meta.title != album.title {
            return Err("相簿名稱已變更，請重新整理。".into());
        }
        let members = self.members(id, progress)?;
        let total = members.photos.len();
        let videos = members.videos.len();
        let n = batch_size(
            total,
            (total + videos).div_ceil(500),
            3000usize.saturating_sub(used()?),
        )?;
        let mut photos = Vec::with_capacity(n);
        for (i, key) in members.photos.iter().take(n).enumerate() {
            progress.step(format!("核對照片與其他相簿 · 第 {} / {n} 張", i + 1))?;
            let others = other_sets(self.sets(key)?, id)?;
            let info = self.info(key)?;
            photos.push(Entry {
                id: key.clone(),
                title: info.title,
                revision: info.revision,
                others,
            });
        }
        progress.step("照片清單核對完成。")?;
        Ok(RemovalPlan {
            token: uuid::Uuid::new_v4().to_string(),
            id: id.clone(),
            owner: self.user.clone(),
            meta,
            members,
            total,
            videos,
            photos,
        })
    }
    pub fn apply_removal(
        &mut self,
        plan: RemovalPlan,
        id: &str,
        token: &str,
        confirmation: &str,
        progress: &Progress,
    ) -> Result<Outcome> {
        plan.validate(self.access(), self.account_id(), id, token, confirmation)?;
        if used()? + 4 * plan.photos.len() + 2 * (plan.total + plan.videos).div_ceil(500) + 10
            > 3000
        {
            return Err("剩餘額度不足，請稍後重新核對。".into());
        }
        let mut out = Outcome::default();
        out.error = plan.run(self, progress, &mut out).err();
        Ok(out)
    }
    pub fn edit_album(&mut self, album: &Album, new_title: Option<&str>) -> Result<Outcome> {
        if !self.access.can_write() {
            return Err("需要編輯相簿權限。".into());
        }
        if used()? + 6 > 3000 {
            return Err("請求額度不足，請稍後再試。".into());
        }
        let mut out = Outcome::default();
        out.error = edit(self, album, new_title, &mut out).err();
        Ok(out)
    }
}

#[cfg(test)]
mod tests;
