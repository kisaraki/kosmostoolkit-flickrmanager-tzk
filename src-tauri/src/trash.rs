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
        // The recycle bin grants display access only, never management access.
        lib.trash_slides = result
            .items
            .iter()
            .filter(|p| !p.video)
            .map(|p| p.id.clone())
            .collect();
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
