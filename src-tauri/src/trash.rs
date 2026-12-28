use super::{album_admin::Stop, work, Store};
use flickr_core::{
    album_admin::Progress,
    trash::{Action, Outcome, Startup, Target},
    Result,
};
use std::sync::atomic::Ordering;
use tauri::{ipc::Channel, State};

#[tauri::command]
pub async fn trash_action(
    state: State<'_, Store>,
    start: State<'_, Startup>,
    stop: State<'_, Stop>,
    action: Action,
    targets: Vec<Target>,
    confirmation: String,
    on_progress: Channel<String>,
) -> Result<Outcome> {
    let boot = start.inner().clone();
    let flag = stop.inner().clone();
    flag.store(false, Ordering::Relaxed);
    work(state, move |lib| {
        if matches!(action, Action::Stage) && !targets.iter().all(|t| lib.knows(&t.id)) {
            return Err("選片不在目前帳號的圖庫，請重新選取。".into());
        }
        let result = lib.api()?.trash_action(
            action,
            targets,
            &confirmation,
            &boot,
            &Progress {
                send: &|s| {
                    let _ = on_progress.send(s);
                },
                stopped: &|| flag.load(Ordering::Relaxed),
            },
        )?;
        for id in &result.deleted {
            lib.ids.remove(id);
            lib.basket.remove(id);
        }
        if !result.deleted.is_empty() || !result.affected.is_empty() {
            lib.scan = None;
            lib.removal = None;
            lib.draft = None;
        }
        Ok(result)
    })
    .await
}

use flickr_core::trash::sharing::{self, Draft, Snapshot};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn read_shared(state: State<'_, Store>) -> Result<Snapshot> {
    work(state, |lib| sharing::current(lib.api()?.account_id())).await
}
#[tauri::command]
pub async fn edit_shared(
    state: State<'_, Store>,
    previous: Option<Draft>,
    next: Option<Draft>,
) -> Result<Snapshot> {
    work(state, move |lib| {
        sharing::edit_draft(lib.api()?.account_id(), previous, next)
    })
    .await
}
#[tauri::command]
pub async fn share_folder(
    app: tauri::AppHandle,
    state: State<'_, Store>,
    owner: String,
    enable: bool,
    cloud: bool,
    drafts: Vec<Draft>,
) -> Result<Option<Snapshot>> {
    let folder = if enable {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("選擇兩台電腦都能存取的私人資料夾")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        Some(file.into_path().map_err(|_| "無法讀取共用資料夾路徑。")?)
    } else {
        None
    };
    work(state, move |lib| {
        if lib.api()?.account_id() != owner {
            return Err("Flickr 帳號已更換，請重新連線。".into());
        }
        sharing::set_folder(&owner, folder, cloud, drafts).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn share_hint(state: State<'_, Store>) -> Result<Option<sharing::View>> {
    work(state, |lib| sharing::configured(lib.api()?.account_id())).await
}
