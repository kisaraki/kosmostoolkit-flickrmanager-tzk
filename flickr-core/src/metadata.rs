//! Edit copies only. A Flickr replacement is a separate, confirmed operation.
use crate::{
    edits::{Info, MAX_FILE},
    Api, Result,
};
use chrono::NaiveDateTime;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tempfile::TempDir;
use uuid::Uuid;

pub type Fields = BTreeMap<String, String>;
const TAGS: &[&str] = &[
    "DateTimeOriginal",
    "Artist",
    "Copyright",
    "ImageDescription",
    "Make",
    "Model",
    "LensModel",
    "ISO",
    "FNumber",
    "ExposureTime",
    "FocalLength",
];
const IO_ERR: &str = "無法讀寫本機檔案。請檢查圖片資料夾的權限與磁碟空間。";
const EXIF_ERR: &str =
    "找不到 ExifTool。macOS 請使用 brew install exiftool，Windows 請將 exiftool.exe 加入 PATH。";

fn executable() -> Result<PathBuf> {
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let name = if cfg!(windows) {
        "exiftool.exe"
    } else {
        "exiftool"
    };
    [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(std::env::split_paths(&paths))
    .filter(|d| d.is_absolute())
    .map(|d| d.join(name))
    .find(|p| p.is_file())
    .ok_or_else(|| EXIF_ERR.to_owned())
}
fn run(dir: &Path, args: &[String]) -> Result<Vec<u8>> {
    let mut command = Command::new(executable()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    // Only fixed flags are on the command line. User fields are validated,
    // passed as one assignment per line over stdin and never evaluated by a shell.
    let mut child = command
        .current_dir(dir)
        .args(["-config", "", "-charset", "EXIF=UTF8", "-@", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| EXIF_ERR)?;
    let written = child
        .stdin
        .take()
        .ok_or(EXIF_ERR)?
        .write_all(format!("{}\n", args.join("\n")).as_bytes());
    let output = child
        .wait_with_output()
        .map_err(|_| "無法取得 ExifTool 執行結果。")?;
    if written.is_err() || !output.status.success() {
        return Err("ExifTool 處理失敗。請檢查原檔和 EXIF 欄位格式。".into());
    }
    Ok(output.stdout)
}
struct Inspection {
    fields: Fields,
    pixels: String,
    bytes: u64,
}
fn inspect(dir: &Path, file: &str, ext: &str) -> Result<Inspection> {
    let mut args = vec![
        "-j",
        "-s",
        "-n",
        "-api",
        "ImageHashType=SHA256",
        "-ImageDataHash",
        "-FileType",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();
    args.extend(TAGS.iter().map(|t| format!("-EXIF:{t}")));
    args.push(file.into());
    let parsed: Vec<Value> =
        serde_json::from_slice(&run(dir, &args)?).map_err(|_| "無法解析 EXIF 資料。")?;
    let v = parsed.first().ok_or("無法讀取原檔。")?;
    let pixels = crate::txt(&v["ImageDataHash"]);
    let expected = if ext == "jpg" { "JPEG" } else { "PNG" };
    if v["FileType"] != expected || pixels.len() != 64 || v.get("Error").is_some() {
        return Err("檔案格式不符或無法驗證影像資料，已停止。".into());
    }
    let mut fields = Fields::new();
    for &tag in TAGS {
        let value = &v[tag];
        if !value.is_null() {
            fields.insert(
                tag.into(),
                value
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| value.to_string()),
            );
        }
    }
    let bytes = fs::metadata(dir.join(file)).map_err(|_| IO_ERR)?.len();
    if bytes == 0 || bytes > MAX_FILE {
        return Err("檔案大小須在 200 MiB 以內。".into());
    }
    Ok(Inspection {
        fields,
        pixels,
        bytes,
    })
}
fn number(value: &str) -> Option<f64> {
    let n = if let Some((a, b)) = value.split_once('/') {
        a.parse::<f64>().ok()? / b.parse::<f64>().ok()?
    } else {
        value.parse().ok()?
    };
    (n.is_finite() && n > 0.0 && n <= 1_000_000.).then_some(n)
}
fn validate(changes: &Fields) -> Result<()> {
    if changes.is_empty() {
        return Err("請先變更 EXIF 欄位。".into());
    }
    for (key, value) in changes {
        if !TAGS.contains(&key.as_str())
            || value.len() > 2048
            || value.chars().any(char::is_control)
        {
            return Err("包含不支援的欄位、控制字元或超長內容。".into());
        }
        if value.is_empty() {
            continue;
        }
        let valid = match key.as_str() {
            "DateTimeOriginal" => {
                NaiveDateTime::parse_from_str(value, "%Y:%m:%d %H:%M:%S").is_ok()
                    && value.len() == 19
            }
            "ISO" => value.parse::<u16>().is_ok_and(|n| n > 0),
            "FNumber" | "FocalLength" | "ExposureTime" => number(value).is_some(),
            _ => true,
        };
        if !valid {
            return Err(format!("請檢查 {key} 的格式與數值。"));
        }
    }
    Ok(())
}
fn verify(before: &Inspection, after: &Inspection, changes: &Fields) -> Result<()> {
    if before.pixels != after.pixels {
        return Err("影像資料有變化，已停止儲存。".into());
    }
    for (key, wanted) in changes {
        let actual = after
            .fields
            .get(key)
            .map(String::as_str)
            .unwrap_or_default();
        let numeric = matches!(
            key.as_str(),
            "ISO" | "FNumber" | "FocalLength" | "ExposureTime"
        );
        if wanted != actual
            && !(numeric
                && number(wanted)
                    .zip(number(actual))
                    .is_some_and(|(x, y)| (x - y).abs() <= x * 0.000001))
        {
            return Err(format!("寫入後無法核對 {key}。請調整欄位值。"));
        }
    }
    for (key, old) in &before.fields {
        if !changes.contains_key(key) && after.fields.get(key) != Some(old) {
            return Err(format!("未選取的 {key} 資料有變化，已停止。"));
        }
    }
    Ok(())
}
fn digest(path: &Path) -> Result<Vec<u8>> {
    let mut hash = Sha256::new();
    let mut file = File::open(path).map_err(|_| IO_ERR)?.take(MAX_FILE + 1);
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|_| IO_ERR)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash.finalize().to_vec())
}

#[derive(Serialize)]
pub struct Preview {
    token: String,
    fields: Fields,
    bytes: u64,
}
#[derive(Serialize)]
pub struct Saved {
    pub path: String,
    pub bytes: u64,
    pub fields: Fields,
}
struct Archive {
    dir: PathBuf,
    edited_hash: Vec<u8>,
}
pub struct Draft {
    info: Info,
    ext: &'static str,
    temp: TempDir,
    before: Inspection,
    original_hash: Vec<u8>,
    token: String,
    saved: Option<Archive>,
}
impl Draft {
    pub fn download(api: &mut Api, id: &str, revision: &str) -> Result<Self> {
        executable()?;
        let info = api.current(id, revision)?;
        let ext = match info.format.as_str() {
            "jpeg" | "jpg" => "jpg",
            "png" => "png",
            _ => return Err("支援 JPEG 或 PNG 原檔。".into()),
        };
        let temp = tempfile::tempdir().map_err(|_| IO_ERR)?;
        let mut file =
            File::create_new(temp.path().join(format!("original.{ext}"))).map_err(|_| IO_ERR)?;
        api.download(id, &mut file)?;
        drop(file);
        Self::open(info, temp, ext)
    }
    fn open(info: Info, temp: TempDir, ext: &'static str) -> Result<Self> {
        let original = format!("original.{ext}");
        let before = inspect(temp.path(), &original, ext)?;
        let original_hash = digest(&temp.path().join(original))?;
        Ok(Self {
            info,
            ext,
            temp,
            before,
            original_hash,
            token: Uuid::new_v4().to_string(),
            saved: None,
        })
    }
    pub fn preview(&self) -> Preview {
        Preview {
            token: self.token.clone(),
            fields: self.before.fields.clone(),
            bytes: self.before.bytes,
        }
    }
    pub fn matches(&self, id: &str, token: &str) -> bool {
        self.info.id == id && self.token == token
    }
    pub fn save(&mut self, changes: Fields, pictures: &Path) -> Result<Saved> {
        if self.saved.is_some() {
            return Err("本次修改已儲存，請重新開啟照片。".into());
        }
        validate(&changes)?;
        let original = format!("original.{}", self.ext);
        let edited = format!("edited.{}", self.ext);
        let source = self.temp.path().join(&original);
        if digest(&source)? != self.original_hash {
            return Err("原檔已變更，請重新下載。".into());
        }
        let work = tempfile::tempdir().map_err(|_| IO_ERR)?;
        fs::copy(&source, work.path().join(&original)).map_err(|_| IO_ERR)?;
        let mut args = changes
            .iter()
            .map(|(tag, value)| format!("-EXIF:{tag}={value}"))
            .collect::<Vec<_>>();
        args.extend(["-o".to_owned(), edited.clone(), original.clone()]);
        run(work.path(), &args)?;
        let after = inspect(work.path(), &edited, self.ext)?;
        verify(&self.before, &after, &changes)?;
        let edited_hash = digest(&work.path().join(&edited))?;
        let root = pictures.join("FlickrManager");
        fs::create_dir_all(&root).map_err(|_| IO_ERR)?;
        let out = tempfile::Builder::new()
            .prefix(&format!(
                "{}-{}-",
                self.info.id,
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            ))
            .tempdir_in(root)
            .map_err(|_| IO_ERR)?;
        for (file, expected) in [(&original, &self.original_hash), (&edited, &edited_hash)] {
            let dest = out.path().join(file);
            let mut f = File::create_new(&dest).map_err(|_| IO_ERR)?;
            std::io::copy(
                &mut File::open(work.path().join(file)).map_err(|_| IO_ERR)?,
                &mut f,
            )
            .map_err(|_| IO_ERR)?;
            f.sync_all().map_err(|_| IO_ERR)?;
            if digest(&dest)? != *expected {
                return Err("儲存後驗證失敗。".into());
            }
        }
        let dir = out.keep();
        let path = dir.to_string_lossy().into_owned();
        self.saved = Some(Archive { dir, edited_hash });
        Ok(Saved {
            path,
            bytes: after.bytes,
            fields: after.fields,
        })
    }
    fn verified_bytes(&self) -> Result<Vec<u8>> {
        let archive = self.saved.as_ref().ok_or("請先儲存本機備份與修改版。")?;
        let mut bytes = Vec::new();
        File::open(archive.dir.join(format!("edited.{}", self.ext)))
            .map_err(|_| IO_ERR)?
            .take(MAX_FILE + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| IO_ERR)?;
        if Sha256::digest(&bytes).as_slice() != archive.edited_hash
            || digest(&archive.dir.join(format!("original.{}", self.ext)))? != self.original_hash
        {
            return Err("本機副本已變更，已取消替換。".into());
        }
        Ok(bytes)
    }
    pub fn upload(self, api: &mut Api, confirmation: &str) -> Result<Info> {
        if confirmation != format!("替換 {}", self.info.id) {
            return Err("尚未確認替換這張照片。".into());
        }
        api.replace(
            &self.info.id,
            &self.info.revision,
            self.verified_bytes()?,
            self.ext,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unsafe_or_invalid_assignments() {
        for (tag, value) in [
            ("DateTimeOriginal", "2026:02:29 00:00:00"),
            ("ISO", "0"),
            ("FNumber", "NaN"),
            ("ExposureTime", "1/0"),
            ("Artist", "a\n-overwrite_original"),
            ("GPS:all", ""),
            ("Artist<filename", "1"),
        ] {
            assert!(validate(&Fields::from([(tag.into(), value.into())])).is_err());
        }
    }
    #[test]
    #[ignore = "requires the ExifTool executable"]
    fn round_trip_images() {
        use image::{Rgb, RgbImage};
        for ext in ["jpg", "png"] {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join(format!("original.{ext}"));
            let image = RgbImage::from_fn(23, 21, |x, y| Rgb([x as u8, 120, y as u8]));
            image.save(&path).unwrap();
            let initial = fs::read(&path).unwrap();
            let info = Info {
                uploaded: String::new(),
                video: false,
                id: "42".into(),
                format: ext.into(),
                title: "test".into(),
                revision: "test".into(),
                date: String::new(),
                thumb: String::new(),
            };
            let mut d = Draft::open(info.clone(), temp, ext).unwrap();
            let dest = tempfile::tempdir().unwrap();
            assert!(d.verified_bytes().is_err());
            let changes = Fields::from(
                [
                    ("Artist", "田中 林"),
                    ("Model", "Z 8"),
                    ("Make", "NIKON"),
                    ("LensModel", "35 mm"),
                    ("FNumber", "2.8"),
                    ("ExposureTime", "1/125"),
                    ("ISO", "200"),
                    ("FocalLength", "35"),
                    ("ImageDescription", "秋色。"),
                    ("Copyright", "© 測試"),
                    ("DateTimeOriginal", "2024:02:29 12:32:45"),
                ]
                .map(|(k, v)| (k.into(), v.into())),
            );
            let saved = d.save(changes, dest.path()).unwrap();
            assert_eq!(saved.fields["Artist"], "田中 林");
            assert_eq!(fs::read(&path).unwrap(), initial);
            let output = Path::new(&saved.path);
            let backup = output.join(format!("original.{ext}"));
            assert_eq!(fs::read(&backup).unwrap(), initial);
            let new = tempfile::tempdir().unwrap();
            let edited = new.path().join(format!("original.{ext}"));
            fs::write(&edited, d.verified_bytes().unwrap()).unwrap();
            assert_eq!(
                image::open(&path).unwrap().to_rgb8(),
                image::open(&edited).unwrap().to_rgb8()
            );
            let mut d2 = Draft::open(info, new, ext).unwrap();
            let saved2 = d2
                .save(
                    Fields::from([("Artist".into(), "".into()), ("Model".into(), "Z 6".into())]),
                    dest.path(),
                )
                .unwrap();
            assert!(!saved2.fields.contains_key("Artist"));
            assert_eq!(saved2.fields["Copyright"], "© 測試");
            assert_ne!(saved2.path, saved.path);
            fs::write(backup, b"changed").unwrap();
            assert!(d.verified_bytes().is_err());
        }
    }
}
