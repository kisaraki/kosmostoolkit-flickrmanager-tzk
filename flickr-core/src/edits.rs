//! Single-photo operations. The UI never supplies a download URL or an upload path.
use crate::{check_id, pace, txt, Access, Api, Result};
use reqwest::blocking::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{io::Read, time::Duration};

pub(crate) const MAX_FILE: u64 = 200 * 1024 * 1024;
const REPLACE: &str = "https://up.flickr.com/services/replace/";

#[derive(Serialize, Clone)]
pub struct Info {
    pub video: bool,
    pub id: String,
    pub title: String,
    pub format: String,
    pub date: String,
    pub uploaded: String,
    pub revision: String,
    pub thumb: String,
}

fn snapshot(v: &Value, id: &str, owner: &str) -> Result<Info> {
    if v["photo"]["media"] != "photo" {
        return Err("影片不支援照片更名、EXIF 或原檔替換。".into());
    }
    media_snapshot(v, id, owner)
}
fn media_snapshot(v: &Value, id: &str, owner: &str) -> Result<Info> {
    let p = &v["photo"];
    if p["id"] != id
        || p["owner"]["nsid"] != owner
        || !matches!(p["media"].as_str(), Some("photo" | "video"))
    {
        return Err("項目、類型或擁有者不符，已停止。".into());
    }
    let title = txt(&p["title"]);
    let format = txt(&p["originalformat"]).to_lowercase();
    let date = txt(&p["dates"]["taken"]);
    let updated = &p["dates"]["lastupdate"];
    if crate::num(updated).is_none() || !p["title"]["_content"].is_string() {
        return Err("Flickr 未提供完整的媒體版本資料。".into());
    }
    let version = serde_json::json!([
        id,
        owner,
        updated,
        p["media"],
        title,
        date,
        p["secret"],
        p["originalsecret"],
        format
    ]);
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let revision = URL_SAFE_NO_PAD.encode(Sha256::digest(version.to_string()));
    let thumb = crate::preview_url(p, id);
    Ok(Info {
        uploaded: crate::num(&p["dates"]["posted"])
            .and_then(|t| chrono::DateTime::from_timestamp(t as i64, 0))
            .map(|dt| {
                dt.with_timezone(&chrono::Local)
                    .format("%Y-%m-%d %H:%M:%S")
                    .to_string()
            })
            .unwrap_or_default(),
        video: p["media"] == "video",
        id: id.to_owned(),
        title,
        format,
        date,
        revision,
        thumb,
    })
}
pub(crate) fn delete_text(id: &str, video: bool) -> String {
    if video {
        format!("刪除影片 {id}")
    } else {
        format!("刪除 {id}")
    }
}
fn validate_deletion(current: &Info, revision: &str, video: bool) -> Result<()> {
    if current.video != video || current.revision != revision || revision.is_empty() {
        return Err("媒體類型或版本已變更，請重新核對。".into());
    }
    Ok(())
}
fn valid_title(raw: &str) -> Result<&str> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > 255 || title.chars().any(char::is_control) {
        return Err("請輸入 1 至 255 個字元的單行標題。".into());
    }
    Ok(title)
}
fn original_url(v: &Value, id: &str) -> Result<url::Url> {
    let src = v["sizes"]["size"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["label"] == "Original" && s["media"] == "photo")
        .and_then(|s| s["source"].as_str())
        .ok_or("無法取得 Flickr 原檔，已停止。")?;
    let url = url::Url::parse(src).map_err(|_| "原檔網址格式不正確。")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !url
            .host_str()
            .is_some_and(|h| h.ends_with(".staticflickr.com"))
        || !url
            .path()
            .rsplit('/')
            .next()
            .is_some_and(|s| s.starts_with(&format!("{id}_")))
    {
        return Err("無法核對原檔來源或照片 ID。".into());
    }
    Ok(url)
}

#[derive(Deserialize)]
struct Reply {
    #[serde(rename = "@stat")]
    stat: String,
    photoid: Option<Replacement>,
    err: Option<Failure>,
}
#[derive(Deserialize)]
struct Replacement {
    #[serde(rename = "$text")]
    id: String,
    #[serde(rename = "@originalsecret")]
    original: Option<String>,
}
#[derive(Deserialize)]
struct Failure {
    #[serde(rename = "@code")]
    code: u32,
}
fn replaced(body: &str, id: &str) -> Result<String> {
    let uncertain = "無法確認替換結果，請先到 Flickr 查看，勿重複上傳。";
    let reply: Reply = quick_xml::de::from_str(body).map_err(|_| uncertain)?;
    if reply.stat == "ok" {
        return reply
            .photoid
            .filter(|p| p.id == id)
            .and_then(|p| p.original)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| uncertain.into());
    }
    if let Some(failure) = reply.err {
        return Err(format!(
            "Flickr 拒絕替換，錯誤代碼 {}。已保留本機副本。",
            failure.code
        ));
    }
    Err(uncertain.into())
}

// Writes have already finished. Only the paced read may be repeated.
fn confirm<T>(id: &str, mut read: impl FnMut() -> Result<Option<T>>) -> Result<T> {
    let pending =
        format!("Flickr 已接受項目 {id} 的變更，尚未核實。請用「核對同步」查詢，勿重送。");
    for _ in 0..3 {
        match read() {
            Ok(Some(value)) => return Ok(value),
            Ok(None) => continue,
            Err(e) => return Err(format!("{pending} {e}")),
        }
    }
    Err(pending)
}

impl Api {
    pub fn info(&mut self, id: &str) -> Result<Info> {
        self.lookup(id)?
            .ok_or_else(|| "Flickr 找不到照片或無權讀取，請重新整理。".into())
    }
    // Metadata editing and replacement keep using photo-only snapshots.
    pub fn lookup_media(&mut self, id: &str) -> Result<Option<Info>> {
        check_id(id)?;
        self.request_optional("flickr.photos.getInfo", false, &[("photo_id", id)])?
            .map(|v| media_snapshot(&v, id, &self.user))
            .transpose()
    }
    pub fn lookup(&mut self, id: &str) -> Result<Option<Info>> {
        Ok(self.version(id)?.map(|(info, _)| info))
    }
    fn version(&mut self, id: &str) -> Result<Option<(Info, String)>> {
        check_id(id)?;
        self.request_optional("flickr.photos.getInfo", false, &[("photo_id", id)])?
            .map(|v| {
                let info = snapshot(&v, id, &self.user)?;
                Ok((info, txt(&v["photo"]["originalsecret"])))
            })
            .transpose()
    }
    pub(crate) fn current(&mut self, id: &str, revision: &str) -> Result<Info> {
        let info = self.info(id)?;
        if revision != info.revision {
            return Err("Flickr 照片已變更。請關閉視窗，重新整理後再試。".into());
        }
        Ok(info)
    }
    pub fn rename(&mut self, id: &str, revision: &str, raw: &str) -> Result<String> {
        if !self.access.can_write() {
            return Err("請先切換為編輯權限。".into());
        }
        let title = valid_title(raw)?;
        if self.current(id, revision)?.title == title {
            return Err("標題沒有變更。".into());
        }
        self.call(
            "flickr.photos.setMeta",
            true,
            &[("photo_id", id), ("title", title)],
        )?;
        confirm(id, || {
            Ok(self
                .lookup(id)?
                .filter(|info| info.title == title)
                .map(|info| info.title))
        })
    }
    pub fn delete_media(
        &mut self,
        id: &str,
        revision: &str,
        video: bool,
        confirmation: &str,
    ) -> Result<()> {
        if self.access != Access::Delete || confirmation != delete_text(id, video) {
            return Err("需要刪除權限與相符的媒體確認文字。".into());
        }
        let current = self
            .lookup_media(id)?
            .ok_or("查無項目或無權讀取，未刪除。")?;
        validate_deletion(&current, revision, video)?;
        self.call("flickr.photos.delete", true, &[("photo_id", id)])?;
        confirm(id, || Ok(self.lookup_media(id)?.is_none().then_some(())))
    }
    fn original_source(&mut self, id: &str) -> Result<url::Url> {
        check_id(id)?;
        let sizes = self.get("flickr.photos.getSizes", &[("photo_id", id)])?;
        original_url(&sizes, id)
    }
    pub fn check_photo_source(&mut self, id: &str) -> Result<Info> {
        let info = self.info(id)?;
        self.original_source(id)?;
        Ok(info)
    }
    pub(crate) fn download(&mut self, id: &str, file: &mut std::fs::File) -> Result<()> {
        self.original_download(id)?.save(file)
    }
    pub fn original_download(&mut self, id: &str) -> Result<OriginalDownload> {
        Ok(OriginalDownload {
            url: self.original_source(id)?,
            http: self.http.clone(),
        })
    }
}

// Only a signed getSizes response can create a download. The transfer can
// then run outside the library lock without copying any OAuth credentials.
pub struct OriginalDownload {
    url: url::Url,
    http: reqwest::blocking::Client,
}
impl OriginalDownload {
    pub fn save(self, file: &mut std::fs::File) -> Result<()> {
        let response = self
            .http
            .get(self.url)
            .timeout(Duration::from_secs(150))
            .send()
            .map_err(|_| "原檔下載失敗或逾時。")?;
        if !response.status().is_success() {
            return Err(format!(
                "原檔下載失敗，HTTP {}。",
                response.status().as_u16()
            ));
        }
        let length = response.content_length();
        if length.is_some_and(|n| n > MAX_FILE) {
            return Err("原檔超過 200 MiB。".into());
        }
        let n = std::io::copy(&mut response.take(MAX_FILE + 1), file)
            .map_err(|_| "無法完整儲存原檔。")?;
        if n == 0 || n > MAX_FILE || length.is_some_and(|v| v != n) {
            return Err("原檔大小異常或下載不完整。".into());
        }
        Ok(())
    }
}

impl Api {
    pub(crate) fn replace(
        &mut self,
        id: &str,
        revision: &str,
        data: Vec<u8>,
        ext: &str,
    ) -> Result<Info> {
        if !self.access.can_write() {
            return Err("請先切換為編輯權限。".into());
        }
        let (before, old_original) = self.version(id)?.ok_or("找不到原來的照片。")?;
        if before.revision != revision || old_original.is_empty() {
            return Err("無法核對原檔版本，未上傳。".into());
        }
        pace()?;
        self.calls += 1;
        let fields = self.c.signed(REPLACE, true, &[("photo_id", id)]);
        let mut form = Form::new();
        for (name, value) in fields {
            form = form.text(name, value);
        }
        let photo = Part::bytes(data)
            .file_name(format!("{id}.{ext}"))
            .mime_str(if ext == "png" {
                "image/png"
            } else {
                "image/jpeg"
            })
            .map_err(|_| "檔案類型錯誤。")?;
        let post = self
            .http
            .post(REPLACE)
            .timeout(Duration::from_secs(180))
            .multipart(form.part("photo", photo));
        let response = post
            .send()
            .map_err(|_| "連線中斷。可能已替換，請到 Flickr 核對，勿重複上傳。")?;
        if !response.status().is_success() {
            return Err(format!(
                "Flickr HTTP {}，請先核對照片。",
                response.status().as_u16()
            ));
        }
        let body = response
            .text()
            .map_err(|_| "無法讀取替換結果，請先到 Flickr 核對。")?;
        let target = replaced(&body, id)?;
        confirm(id, || {
            Ok(self
                .version(id)?
                .filter(|(_, original)| target != old_original && *original == target)
                .map(|(info, _)| info))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn verify_only_retries_stale_reads() {
        let mut tries = 0;
        assert_eq!(
            confirm("1", || {
                tries += 1;
                Ok((tries == 2).then_some(7))
            }),
            Ok(7)
        );
        assert_eq!(tries, 2);
        assert!(confirm::<()>("1", || Ok(None))
            .unwrap_err()
            .contains("尚未核實"));
        let mut errors = 0;
        assert!(confirm::<()>("1", || {
            errors += 1;
            Err("timeout".into())
        })
        .is_err());
        assert_eq!(errors, 1);
    }
    #[test]
    fn writes_require_correct_scope() {
        for access in [Access::Read, Access::Write, Access::Delete] {
            assert_eq!(
                access.allows("flickr.photos.delete"),
                access == Access::Delete
            );
            assert_eq!(
                access.allows("flickr.photos.setMeta"),
                access != Access::Read
            );
            assert!(!access.allows("unknown"));
        }
    }
    #[test]
    fn snapshot_checks_owner_identity_and_version() {
        let mut v = json!({"photo":{"id":"7","owner":{"nsid":"me"},"media":"photo","title":{"_content":""},"dates":{"lastupdate":"234"}}});
        let a = snapshot(&v, "7", "me").unwrap();
        assert!(snapshot(&v, "7", "other").is_err());
        assert!(snapshot(&v, "8", "me").is_err());
        v["photo"]["title"]["_content"] = json!("新標題");
        assert_ne!(a.revision, snapshot(&v, "7", "me").unwrap().revision);
        v["photo"]["media"] = json!("video");
        let video = media_snapshot(&v, "7", "me").unwrap();
        assert!(video.video);
        assert!(validate_deletion(&video, &video.revision, true).is_ok());
        assert!(validate_deletion(&video, &video.revision, false).is_err());
        assert!(validate_deletion(&video, &a.revision, true).is_err());
        assert_ne!(delete_text("7", true), delete_text("7", false));
        let mut same = v.clone();
        same["photo"]["media"] = json!("photo");
        assert_ne!(snapshot(&same, "7", "me").unwrap().revision, video.revision);
        assert!(media_snapshot(&v, "7", "other").is_err());
        assert!(snapshot(&v, "7", "me").is_err());
        assert_eq!(valid_title(" 新標題 ").unwrap(), "新標題");
        for s in [" ", "a\nb", &"x".repeat(256)] {
            assert!(valid_title(s).is_err());
        }
    }
    #[test]
    fn require_original_for_this_photo() {
        let mut v = json!({"sizes":{"size":[{"media":"photo","label":"Original","source":"https://live.staticflickr.com/10/23_ab_o.jpg"}]}});
        assert!(original_url(&v, "23").is_ok());
        assert!(original_url(&v, "2").is_err());
        v["sizes"]["size"][0]["source"] =
            json!("https://live.staticflickr.com.example.org/10/23_ab_o.jpg");
        assert!(original_url(&v, "23").is_err());
    }
    #[test]
    fn require_confirmed_replacement_id() {
        let ok = r#"<rsp stat="ok"><photoid secret="abc" originalsecret="def">42</photoid></rsp>"#;
        assert_eq!(replaced(ok, "42").unwrap(), "def");
        assert!(replaced(r#"<rsp stat="ok"><photoid>42</photoid></rsp>"#, "42").is_err());
        assert!(replaced(ok, "43").is_err());
        assert!(replaced(r#"<rsp stat="fail"><err code="4"/></rsp>"#, "42").is_err());
        assert!(replaced("", "42").is_err());
    }
}
