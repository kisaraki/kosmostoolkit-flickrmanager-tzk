// The webview can request only a version, never a URL, executable or signing key.
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

const RELEASES: &str =
    "https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/download";
fn valid_asset(version: &str, url: &str, os: &str) -> bool {
    let file = match os {
        "macos" => "tzKflickrmanager-macOS-arm64.app.tar.gz",
        "windows" => "tzKflickrmanager-Windows-x64-setup.exe",
        _ => return false,
    };
    url == format!("{RELEASES}/v{version}/{file}")
}
async fn latest(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "更新服務設定無效。")?;
    let update = updater
        .check()
        .await
        .map_err(|_| "無法取得版本資訊。請檢查網路或稍後重試。")?;
    if let Some(u) = &update {
        if !valid_asset(&u.version, u.download_url.as_str(), std::env::consts::OS) {
            return Err("更新來源與發行版本不符，已停止。".into());
        }
    }
    Ok(update)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    Ok(latest(&app).await?.map(|u| u.version))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("開發版僅能檢查版本，請使用發行版安裝更新。".into());
    }
    let mut update = latest(&app)
        .await?
        .filter(|u| u.version == version)
        .ok_or("版本已變動，請重新檢查。")?;
    update.timeout = Some(Duration::from_secs(180));
    // Tauri verifies the signature and signed version before extracting or executing.
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| {
            "下載、驗證簽章或安裝失敗。請檢查網路與安裝目錄權限，或改用下載頁的安裝包。"
        })?;
    #[cfg(target_os = "macos")]
    app.restart();
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[tauri::command]
pub fn open_download_page() -> Result<(), String> {
    open::that("https://kisaraki.github.io/kosmostoolkit-flickrmanager-tzk/")
        .map_err(|_| "無法開啟下載頁".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_our_platform_and_exact_tag_are_accepted() {
        let url = format!("{RELEASES}/v0.2.0/tzKflickrmanager-Windows-x64-setup.exe");
        assert!(valid_asset("0.2.0", &url, "windows"));
        assert!(!valid_asset("0.2.0", &url, "macos"));
        assert!(!valid_asset("0.3.0", &url, "windows"));
        assert!(!valid_asset(
            "0.2.0",
            &url.replace("github.com", "example.org"),
            "windows"
        ));
    }
}
