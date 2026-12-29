//! Originals for display only. EXIF, revision checks and writes never read this cache.
use crate::{check_id, edits::MAX_FILE, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
const TTL: Duration = Duration::from_secs(90 * 86400);
const IO: &str = "無法存取幻燈片原檔快取，請檢查磁碟空間及權限。";
pub struct CachedSlide(PathBuf);
fn root(base: &Path) -> PathBuf {
    base.join("slideshow-v1")
}
fn fresh(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.is_file()
            && (1..=MAX_FILE).contains(&m.len())
            && m.modified()
                .and_then(|ts| ts.elapsed().map_err(std::io::Error::other))
                .is_ok_and(|age| age < TTL)
    })
}
pub fn prune(base: &Path) {
    if let Ok(entries) = fs::read_dir(root(base)) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "slide") && !fresh(&path) {
                let _ = fs::remove_file(path);
            }
        }
    }
}
pub fn clear(base: &Path) -> Result<()> {
    match fs::remove_dir_all(root(base)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(IO.into()),
    }
}
impl CachedSlide {
    pub fn new(base: &Path, owner: &str, id: &str, thumb: &str) -> Result<Self> {
        check_id(id)?;
        if owner.is_empty() {
            return Err("請先連線。".into());
        }
        // Replacement changes the thumbnail secret. Never store the URL or
        // account in a filename, or allow input to choose a path.
        let key = Sha256::digest(serde_json::to_vec(&(owner, id, thumb)).map_err(|_| IO)?);
        Ok(Self(
            root(base).join(format!("{}.slide", URL_SAFE_NO_PAD.encode(key))),
        ))
    }
    pub fn present(&self) -> bool {
        fresh(&self.0)
    }
    pub fn store(&self, download: impl FnOnce(&mut fs::File) -> Result<()>) -> Result<()> {
        let dir = self.0.parent().ok_or(IO)?;
        fs::create_dir_all(dir).map_err(|_| IO)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| IO)?;
        download(tmp.as_file_mut())?;
        if !fresh(tmp.path()) {
            return Err(IO.into());
        }
        tmp.persist(&self.0).map_err(|_| IO)?;
        Ok(())
    }
    pub fn bytes(&self) -> Result<Vec<u8>> {
        if !self.present() {
            return Err(IO.into());
        }
        let mut data = Vec::new();
        fs::File::open(&self.0)
            .and_then(|file| file.take(MAX_FILE + 1).read_to_end(&mut data))
            .map_err(|_| IO)?;
        if data.is_empty() || data.len() as u64 > MAX_FILE {
            return Err(IO.into());
        }
        Ok(data)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn cache_is_private_versioned_and_cleared_separately() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let entry = |owner, id, thumb| CachedSlide::new(base, owner, id, thumb).unwrap();
        let item = entry("me", "1", "url");
        item.store(|f| {
            f.write_all(b"data").unwrap();
            Ok(())
        })
        .unwrap();
        assert_eq!(entry("me", "1", "url").bytes().unwrap(), b"data");
        for miss in [
            entry("you", "1", "url"),
            entry("me", "2", "url"),
            entry("me", "1", "changed"),
        ] {
            assert!(!miss.present());
        }
        assert!(CachedSlide::new(base, "me", "../1", "url").is_err());
        fs::write(base.join("other"), b"keep").unwrap();
        clear(base).unwrap();
        clear(base).unwrap();
        assert!(!item.present());
        assert!(base.join("other").exists());
    }
    #[test]
    fn aborted_and_stale_originals_are_not_reused() {
        let temp = tempfile::tempdir().unwrap();
        let item = CachedSlide::new(temp.path(), "user", "21", "url").unwrap();
        assert!(item
            .store(|f| {
                f.write_all(b"partial").unwrap();
                Err("cancel".into())
            })
            .is_err());
        assert!(!item.present());
        assert!(item.store(|_| Ok(())).is_err());
        item.store(|f| {
            f.write_all(b"image").unwrap();
            Ok(())
        })
        .unwrap();
        fs::File::options()
            .write(true)
            .open(&item.0)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - TTL)
            .unwrap();
        assert!(item.bytes().is_err());
        prune(temp.path());
        assert!(!item.0.exists());
    }
}
