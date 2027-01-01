//! User exports always use a fresh signed getSizes response. Cache only exact originals.
mod validate;
use crate::{check_id, num, slides::CachedSlide, Api, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
    path::Path,
    time::Duration,
};
use url::Url;

pub struct Download {
    http: reqwest::blocking::Client,
    url: Url,
    name: String,
    crop: Option<(u32, u32)>,
    source_size: (u32, u32),
    source_ext: String,
    video: bool,
    original: bool,
}
#[derive(serde::Serialize)]
pub struct Saved {
    name: String,
    skipped: bool,
    warning: bool,
}
fn trusted(u: &Url, video: bool) -> bool {
    u.scheme() == "https"
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
        && u.host_str().is_some_and(|h| {
            h.ends_with(".staticflickr.com")
                || video
                    && (h == "flickr.com"
                        || h.ends_with(".flickr.com")
                        || h.ends_with(".flickrusercontent.com"))
        })
}
fn dimensions(s: &Value) -> Option<(u32, u32)> {
    let w = u32::try_from(num(&s["width"])?).ok()?;
    let h = u32::try_from(num(&s["height"])?).ok()?;
    (w > 0 && h > 0).then_some((w, h))
}
fn ratio(mut a: u32, mut b: u32) -> String {
    let (w, h) = (a, b);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    format!("{}-{}", w / a, h / a)
}
fn choose(
    v: &Value,
    id: &str,
    video: bool,
    size: &str,
    aspect: &str,
    http: reqwest::blocking::Client,
) -> Result<Download> {
    check_id(id)?;
    let sizes = v["sizes"]["size"]
        .as_array()
        .ok_or("Flickr 未提供尺寸清單。")?;
    let original = !video && size == "original";
    let s = if video {
        sizes
            .iter()
            .filter(|s| {
                s["media"] == "video"
                    && s["source"].as_str().is_some()
                    && !s["source"].as_str().unwrap_or("").contains(".m3u8")
            })
            .max_by_key(|s| {
                let (w, h) = dimensions(s).unwrap_or_default();
                (
                    w > 0,
                    s["label"] == "Video Original",
                    u64::from(w) * u64::from(h),
                )
            })
            .ok_or("Flickr 未提供影片下載，請在 Flickr 查看帳號下載權限。")?
    } else {
        sizes
            .iter()
            .find(|s| {
                if s["media"] != "photo" {
                    return false;
                }
                if original {
                    return s["label"] == "Original";
                }
                if s["label"] == "Original" {
                    return false;
                }
                let Some((w, h)) = dimensions(s) else {
                    return false;
                };
                let square = matches!(s["label"].as_str(), Some("Square" | "Large Square"));
                match size {
                    "sq75" => square && w == 75 && h == 75,
                    "sq150" => square && w == 150 && h == 150,
                    _ => !square && size.parse::<u32>() == Ok(w.max(h)),
                }
            })
            .ok_or("Flickr 未提供所選尺寸，請改選其他尺寸或檢查權限。")?
    };
    let mut url = Url::parse(s["source"].as_str().ok_or("缺少 Flickr 檔案來源。")?)
        .map_err(|_| "來源網址無效。")?;
    if url.scheme() == "http" {
        url.set_scheme("https").map_err(|_| "無法使用 HTTPS")?;
    }
    let leaf = url.path().rsplit('/').next().unwrap_or("");
    if !trusted(&url, video) || (!video && !leaf.starts_with(&format!("{id}_"))) {
        return Err("無法核對 Flickr 檔案來源。".into());
    }
    let ext = leaf.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mut ext = if video {
        "mp4"
    } else {
        match ext.as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "heif" | "tif" | "tiff" | "avif" => {
                &ext
            }
            _ => return Err("不支援此圖片格式。".into()),
        }
    };
    let source_ext = ext.to_owned();
    let source_size = dimensions(s).ok_or("Flickr 未提供可核對的媒體尺寸，已略過。")?;
    let mut crop = None;
    let dim = {
        let (mut w, mut h) = source_size;
        if !video && aspect != "native" {
            if original || size.starts_with("sq") {
                return Err("原圖及方形縮圖不能再裁切。".into());
            }
            let (x, y) = match aspect {
                "1:1" => (1, 1),
                "4:3" => (4, 3),
                "3:2" => (3, 2),
                "16:9" => (16, 9),
                _ => return Err("不支援此比例。".into()),
            };
            let scale = (w / x).min(h / y);
            if scale == 0 {
                return Err("尺寸過小。".into());
            }
            w = scale * x;
            h = scale * y;
            crop = Some((w, h));
            ext = "jpg";
        }
        format!("{w}x{h}_{}", ratio(w, h))
    };
    let version = Sha256::digest(url.path().as_bytes());
    let kind = if video {
        "Video"
    } else if original {
        "Original"
    } else if crop.is_some() {
        "Crop"
    } else {
        "Flickr"
    };
    let name = format!(
        "{id}_{kind}_{dim}_{:.12}.{ext}",
        URL_SAFE_NO_PAD.encode(version)
    );
    Ok(Download {
        url,
        name,
        source_size,
        source_ext,
        video,
        original,
        http,
        crop,
    })
}
impl Api {
    pub fn prepare_download(
        &mut self,
        id: &str,
        video: bool,
        size: &str,
        aspect: &str,
    ) -> Result<Download> {
        check_id(id)?;
        let reply = self.get("flickr.photos.getSizes", &[("photo_id", id)])?;
        choose(&reply, id, video, size, aspect, self.http.clone())
    }
}
fn disk(e: io::Error) -> String {
    format!("無法讀寫下載檔案，請檢查權限及剩餘空間。{e}")
}
fn digest(file: &mut File) -> Result<String> {
    let mut hash = Sha256::new();
    file.rewind().map_err(disk)?;
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer).map_err(disk)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(URL_SAFE_NO_PAD.encode(hash.finalize()))
}
fn duplicate(path: &Path, receipt: &Path) -> Result<Option<File>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(disk(e)),
        Ok(meta) => {
            if meta.is_file() && meta.len() > 0 {
                if let Ok(expected) = fs::read_to_string(receipt) {
                    let mut file = File::open(path).map_err(disk)?;
                    if digest(&mut file)? == expected {
                        return Ok(Some(file));
                    }
                }
            }
            Err("同名檔案已存在且無法確認內容一致，未覆寫。請更換資料夾或移開同名檔。".into())
        }
    }
}
impl Download {
    pub(crate) fn fetch(&self, file: &mut File) -> Result<()> {
        let mut url = self.url.clone();
        for _ in 0..5 {
            let r = self
                .http
                .get(url.clone())
                .timeout(Duration::from_secs(if self.video { 1800 } else { 180 }))
                .send()
                .map_err(|_| "下載連線失敗或逾時。")?;
            if r.status().is_redirection() {
                url = r
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| url.join(v).ok())
                    .filter(|u| trusted(u, self.video))
                    .ok_or("無法核對轉址來源。")?;
                continue;
            }
            if r.status() != reqwest::StatusCode::OK {
                return Err(format!("Flickr 下載失敗，HTTP {}。", r.status().as_u16()));
            }
            let mime = r
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .split(';')
                .next()
                .unwrap_or("");
            if mime != "application/octet-stream"
                && !(if self.video {
                    mime == "video/mp4"
                } else {
                    mime.starts_with("image/")
                })
            {
                return Err("Flickr 回傳的檔案類型不符。".into());
            }
            let len = r.content_length();
            let max = if self.video {
                4_294_967_296
            } else {
                crate::edits::MAX_FILE
            };
            if len.is_some_and(|n| n > max) {
                return Err("檔案超出下載限制。".into());
            }
            let n = io::copy(&mut r.take(max + 1), file).map_err(disk)?;
            if n == 0 || n > max || len.is_some_and(|v| v != n) {
                return Err("檔案不完整。".into());
            }
            return validate::check(file, &self.source_ext, self.source_size, self.original);
        }
        Err("Flickr 轉址次數過多。".into())
    }
    pub fn save(self, dir: &Path, base: &Path, cache: Option<CachedSlide>) -> Result<Saved> {
        let path = dir.join(&self.name);
        let receipts = base.join("download-receipts");
        let receipt = receipts.join(format!("{}.sha256", self.name));
        let (mut saved, skipped, mut warning) =
            if let Some(mut existing) = duplicate(&path, &receipt)? {
                // Recheck receipts written by older releases before sharing their files.
                let ext = if self.crop.is_some() {
                    "jpg"
                } else {
                    &self.source_ext
                };
                validate::check(
                    &mut existing,
                    ext,
                    self.crop.unwrap_or(self.source_size),
                    self.original,
                )?;
                (existing, true, false)
            } else {
                let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(disk)?;
                self.fetch(tmp.as_file_mut())?;
                if let Some((w, h)) = self.crop {
                    crop_jpeg(tmp.as_file_mut(), w, h)?;
                }
                tmp.as_file().sync_all().map_err(disk)?;
                let hash = digest(tmp.as_file_mut())?;
                let saved = tmp.persist_noclobber(&path).map_err(|e| disk(e.error))?;
                let warning = fs::create_dir_all(&receipts)
                    .and_then(|_| fs::write(receipt, hash))
                    .is_err();
                (saved, false, warning)
            };
        if let Some(cache) = cache.filter(|c| self.original && (!skipped || !c.present())) {
            warning |= cache
                .store(|dest| {
                    saved.rewind().map_err(disk)?;
                    io::copy(&mut saved, dest).map_err(disk)?;
                    Ok(())
                })
                .is_err();
        }
        Ok(Saved {
            name: self.name,
            skipped,
            warning,
        })
    }
}
fn crop_jpeg(file: &mut File, w: u32, h: u32) -> Result<()> {
    use image::{codecs::jpeg::JpegEncoder, ImageReader};
    let img = ImageReader::new(io::BufReader::new(&mut *file))
        .with_guessed_format()
        .map_err(disk)?
        .decode()
        .map_err(|_| "無法解碼此影像。")?;
    if w > img.width() || h > img.height() {
        return Err("下載尺寸與 Flickr 回報不符。".into());
    }
    let img = img.crop_imm((img.width() - w) / 2, (img.height() - h) / 2, w, h);
    file.rewind().map_err(disk)?;
    file.set_len(0).map_err(disk)?;
    JpegEncoder::new_with_quality(file, 95)
        .encode_image(&img)
        .map_err(|_| "無法儲存裁切檔。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    fn plan(size: &str, aspect: &str) -> Result<Download> {
        let reply = json!({"sizes":{"size":[
        {"label":"Original","media":"photo","width":"640","height":"480","source":"https://live.staticflickr.com/11/42_secret_o.jpg?token=private"},
        {"label":"Medium 640","media":"photo","width":640,"height":480,"source":"https://live.staticflickr.com/11/42_secret_z.jpg"},
        {"label":"Large Square","media":"photo","width":150,"height":150,"source":"https://live.staticflickr.com/11/42_secret_q.jpg"}
        ]}});
        choose(
            &reply,
            "42",
            false,
            size,
            aspect,
            reqwest::blocking::Client::new(),
        )
    }
    #[test]
    fn exact_size_and_safe_names() {
        let d = plan("original", "native").unwrap();
        assert!(d.name.starts_with("42_Original_640x480_4-3_"));
        assert!(!d.name.contains("secret") && !d.name.contains("private"));
        assert!(plan("sq150", "native")
            .unwrap()
            .name
            .contains("150x150_1-1"));
        assert!(plan("1024", "native").is_err());
        assert!(plan("original", "16:9").is_err());
        assert_eq!(plan("640", "16:9").unwrap().crop, Some((640, 360)));
        assert_eq!(plan("640", "3:2").unwrap().crop, Some((639, 426)));
        assert_eq!(plan("640", "1:1").unwrap().crop, Some((480, 480)));
    }
    #[test]
    fn no_poster_or_untrusted_source() {
        for src in [
            "https://example.org/42_x.jpg",
            "https://live.staticflickr.com/11/420_x.jpg",
            "https://live.staticflickr.com/11/42_x.exe",
        ] {
            let reply = json!({"sizes":{"size":[{"label":"Original","media":"photo","width":8,"height":6,"source":src}]}});
            for video in [true, false] {
                assert!(choose(
                    &reply,
                    "42",
                    video,
                    "original",
                    "native",
                    reqwest::blocking::Client::new()
                )
                .is_err());
            }
        }
    }
    #[test]
    fn movie_uses_video_dimensions_and_never_crops() {
        let reply = json!({"sizes":{"size":[
          {"media":"photo","label":"Original","width":120,"height":80,"source":"https://live.staticflickr.com/11/42_x.jpg"},
          {"media":"video","label":"HD","width":1280,"height":720,"source":"https://www.flickr.com/photos/owner/42/play/720p/"},
          {"media":"video","label":"Video Original","width":1920,"height":1080,"source":"https://www.flickr.com/photos/owner/42/play/orig/"}
        ]}});
        let d = choose(
            &reply,
            "42",
            true,
            "640",
            "1:1",
            reqwest::blocking::Client::new(),
        )
        .unwrap();
        assert!(d.name.starts_with("42_Video_1920x1080_16-9_"));
        assert!(d.crop.is_none());
        assert!(!d.original);
    }
    fn mock(mut plan: Download, bytes: Vec<u8>) -> Download {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        plan.url = Url::parse(&format!("http://{}/42.jpg", server.server_addr())).unwrap();
        std::thread::spawn(move || {
            let req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            req.respond(
                tiny_http::Response::from_data(bytes).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "image/jpeg").unwrap(),
                ),
            )
            .unwrap();
        });
        plan
    }
    fn jpg() -> Vec<u8> {
        let mut out = io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(640, 480)
            .write_to(&mut out, image::ImageFormat::Jpeg)
            .unwrap();
        out.into_inner()
    }
    #[test]
    fn exact_bytes_cached_duplicates_skipped_and_conflicts_preserved() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let cache = || CachedSlide::new(root, "me", "42", "thumb").unwrap();
        let bytes = jpg();
        let save = mock(plan("original", "native").unwrap(), bytes.clone())
            .save(root, root, Some(cache()))
            .unwrap();
        assert!(!save.warning && !save.skipped);
        let path = root.join(save.name);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(cache().bytes().unwrap(), bytes);
        let mut d = plan("original", "native").unwrap();
        d.url = Url::parse("http://127.0.0.1:1").unwrap();
        assert!(d.save(root, root, None).unwrap().skipped);
        File::create(&path).unwrap().write_all(b"mine").unwrap();
        assert!(plan("original", "native")
            .unwrap()
            .save(root, root, None)
            .is_err());
        assert_eq!(fs::read(path).unwrap(), b"mine");
    }
    #[test]
    fn truncated_original_and_wrong_dimensions_are_not_successful_exports() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut truncated = jpg();
        truncated.truncate(truncated.len() / 2);
        let mut small = io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(100, 75)
            .write_to(&mut small, image::ImageFormat::Jpeg)
            .unwrap();
        for bad in [truncated, small.into_inner(), b"1234ftypisom".to_vec()] {
            let d = mock(plan("original", "native").unwrap(), bad);
            let path = root.join(&d.name);
            let cache = || CachedSlide::new(root, "me", "42", "thumb").unwrap();
            assert!(d.save(root, root, Some(cache())).is_err());
            assert!(!path.exists());
            assert!(!cache().present());
        }
    }
    #[test]
    fn duplicate_can_restore_cleared_cache_without_network() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let bytes = jpg();
        mock(plan("original", "native").unwrap(), bytes.clone())
            .save(root, root, None)
            .unwrap();
        let cache = || CachedSlide::new(root, "me", "42", "thumb").unwrap();
        let mut d = plan("original", "native").unwrap();
        d.url = Url::parse("http://127.0.0.1:1").unwrap();
        assert!(d.save(root, root, Some(cache())).unwrap().skipped);
        assert_eq!(cache().bytes().unwrap(), bytes);
    }
    #[test]
    fn failed_and_cropped_transfers_do_not_pollute_cache() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let cache = || CachedSlide::new(root, "me", "42", "thumb").unwrap();
        let download = || plan("640", "16:9").unwrap();
        assert!(mock(download(), vec![1, 2, 3])
            .save(root, root, Some(cache()))
            .is_err());
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
        let save = mock(download(), jpg())
            .save(root, root, Some(cache()))
            .unwrap();
        assert_eq!(
            image::image_dimensions(root.join(save.name)).unwrap(),
            (640, 360)
        );
        assert!(!cache().present());
    }
}
