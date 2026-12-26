// Reserve before sending, including failed requests. Use a separate lock file
// because the ledger is replaced atomically and can be shared by two windows.
use crate::Result;
use std::{
    fs::{self, OpenOptions},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(crate) fn directory() -> Result<PathBuf> {
    let base = if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "HOME"
    };
    let mut path = PathBuf::from(std::env::var_os(base).ok_or("無法取得用量資料夾")?);
    if cfg!(target_os = "macos") {
        path.push("Library/Application Support");
    } else if !cfg!(windows) {
        path.push(".local/share");
    }
    Ok(path.join("tzKflickrmanager"))
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn ledger(dir: &Path, reserve: bool, clock: impl Fn() -> u64) -> Result<usize> {
    let err = |e: std::io::Error| format!("無法存取本機 API 用量紀錄，已停止請求。{e}");
    fs::create_dir_all(dir).map_err(err)?;
    let guard = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("usage.lock"))
        .map_err(err)?;
    guard.lock().map_err(err)?;
    let file = dir.join("usage.json");
    let mut times: Vec<u64> = match fs::read(&file) {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|e| format!("API 用量紀錄異常，請檢查 usage.json。{e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(err(e)),
    };
    let mut t = clock();
    times.retain(|&stamp| t.saturating_sub(stamp) < 3_600_000);
    if reserve {
        if times.len() >= 3000 {
            return Err("本機每小時最多 3000 次請求，請稍後再試。".into());
        }
        if let Some(&last) = times.last() {
            let wait = 1050u64.saturating_sub(t.saturating_sub(last));
            if wait > 0 {
                std::thread::sleep(Duration::from_millis(wait));
                t = clock();
            }
        }
        times.push(t);
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
        serde_json::to_writer(&mut tmp, &times).map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(file).map_err(|e| err(e.error))?;
    }
    Ok(times.len())
}
pub fn used() -> Result<usize> {
    ledger(&directory()?, false, now)
}
pub(crate) fn pace() -> Result<()> {
    ledger(&directory()?, true, now).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn survives_restart_and_expires_individually() {
        let dir = tempfile::tempdir().unwrap();
        let run = |t, r| ledger(dir.path(), r, || t).unwrap();
        assert_eq!(run(10000, true), 1);
        assert_eq!(run(15000, true), 2);
        assert_eq!(run(3609999, false), 2);
        assert_eq!(run(3610000, false), 1);
        assert_eq!(run(3615000, false), 0);
    }
    #[test]
    fn corrupt_or_full_ledger_never_resets_on_write() {
        let dir = tempfile::tempdir().unwrap();
        for data in [
            b"broken".to_vec(),
            serde_json::to_vec(&vec![1000; 3000]).unwrap(),
        ] {
            let path = dir.path().join("usage.json");
            fs::write(&path, &data).unwrap();
            assert!(ledger(dir.path(), true, || 2000).is_err());
            assert_eq!(fs::read(path).unwrap(), data);
        }
    }
}
