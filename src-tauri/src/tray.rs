use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Manager, WebviewWindow, WindowEvent, Wry,
};

pub const QUICK: &str = "quick-upload";
const RESTORE: &str = "restore-workspace";
const EXIT: &str = "quit-application";

pub fn install(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let main = app.get_webview_window("main").ok_or("找不到工作視窗")?;
    let panel = app.get_webview_window(QUICK).ok_or("找不到隨手上傳區")?;
    let icon = app.default_window_icon().ok_or("找不到程式圖示")?;
    let quick = CheckMenuItem::with_id(app, QUICK, "隨手上傳區", true, false, None::<&str>)?;
    let restore = MenuItem::with_id(app, RESTORE, "恢復工作視窗", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, EXIT, "離開", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&quick, &restore, &quit])?;
    let item = quick.clone();
    TrayIconBuilder::with_id("workspace")
        .icon(icon.clone())
        .tooltip("tzKflickrmanager")
        .menu(&menu)
        .show_menu_on_right_click(true)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| {
            if let Err(err) = handle_menu(app, event.id.as_ref(), &item) {
                eprintln!("無法執行狀態列操作。{err}");
            }
        })
        .build(app)?;

    let window = panel.clone();
    panel.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if window.hide().is_ok() {
                let _ = quick.set_checked(false);
            }
        }
    });

    // Only hide the workspace once the user has a way to bring it back.
    watch_minimize(main)?;
    Ok(())
}

fn handle_menu(app: &AppHandle, id: &str, quick: &CheckMenuItem<Wry>) -> tauri::Result<()> {
    match id {
        QUICK => {
            if let Some(panel) = app.get_webview_window(QUICK) {
                // Native menus may toggle the checkmark before dispatching the click.
                let result = if panel.is_visible()? {
                    panel.hide()
                } else {
                    panel.show().and_then(|_| panel.set_focus())
                };
                quick.set_checked(panel.is_visible()?)?;
                result?;
            } else {
                quick.set_checked(false)?;
            }
        }
        RESTORE => {
            if let Some(main) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Regular)?;
                if main.is_minimized()? {
                    main.unminimize()?;
                }
                main.show()?;
                main.set_focus()?;
            }
        }
        EXIT => app.exit(0),
        _ => (),
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn watch_minimize(main: WebviewWindow) -> tauri::Result<()> {
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2_app_kit::NSWindowDidMiniaturizeNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter};

    // macOS miniaturization does not reliably generate a resize or a focus change.
    let native = main.ns_window()?;
    let callback = RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
        if main.hide().is_ok() {
            let _ = main
                .app_handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory);
        }
    });
    // SAFETY: setup runs on the AppKit thread. Tauri owns this NSWindow for the
    // workspace lifetime. The center copies the block and retains its observer
    // until exit. Only this window's synchronous AppKit notifications match.
    unsafe {
        let _observer = NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidMiniaturizeNotification),
                Some(&*native.cast::<AnyObject>()),
                None,
                &callback,
            );
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn watch_minimize(main: WebviewWindow) -> tauri::Result<()> {
    let window = main.clone();
    main.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_))
            && matches!(window.is_minimized(), Ok(true))
            && matches!(window.is_visible(), Ok(true))
        {
            let _ = window.hide();
        }
    });
    Ok(())
}
