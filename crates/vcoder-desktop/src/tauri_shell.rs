use crate::{start_desktop_host, Cli};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;
use vcoder_desktop::{serve_local_desktop_http, DesktopBotSupervisor};

// Also clean up if setup fails before the event loop can emit Exit.
struct DesktopHostLifetime(DesktopBotSupervisor);

impl Drop for DesktopHostLifetime {
    fn drop(&mut self) {
        self.0.stop();
    }
}

fn show_workbench(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open_external(app: &tauri::AppHandle, url: &tauri::Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

pub fn run(cli: Cli) -> anyhow::Result<()> {
    let app = tauri::Builder::default()
        // Initialize before host services: a second launch must not replace the Runner.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_workbench(app)
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let (listener, supervisor, local_url) =
                start_desktop_host(cli, Some(app.path().resource_dir()?))?;
            app.manage(DesktopHostLifetime(supervisor.clone()));
            std::thread::spawn(move || {
                if let Err(error) = serve_local_desktop_http(listener, supervisor) {
                    eprintln!("[vcoder-desktop] local host stopped: {error}");
                }
            });

            let url: tauri::Url = local_url.parse()?;
            let origin = url.origin();
            let navigation_app = app.handle().clone();
            let popup_app = app.handle().clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("VCoder")
                .inner_size(1360.0, 860.0)
                .min_inner_size(900.0, 600.0)
                .on_navigation(move |target| {
                    if target.origin() == origin {
                        true
                    } else {
                        open_external(&navigation_app, target);
                        false
                    }
                })
                .on_new_window(move |target, _| {
                    open_external(&popup_app, &target);
                    NewWindowResponse::Deny
                })
                .on_page_load(|_, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                        eprintln!("[vcoder-desktop] Tauri workbench loaded");
                    }
                })
                .build()?;

            let show = MenuItem::with_id(app, "show", "Show VCoder", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit VCoder", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let tray_menu = Menu::with_items(app, &[&show, &separator, &quit])?;
            #[cfg(target_os = "macos")]
            let tray_icon = include_bytes!("../icons/trayTemplate@2x.png").as_slice();
            #[cfg(not(target_os = "macos"))]
            let tray_icon = include_bytes!("../icons/tray.png").as_slice();
            let tray = TrayIconBuilder::new()
                .tooltip("VCoder — Agent Cloud")
                .icon(tauri::image::Image::from_bytes(tray_icon)?)
                .icon_as_template(cfg!(target_os = "macos"))
                .menu(&tray_menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_workbench(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app);

            // Do not hide the only window if this platform has no usable tray.
            let has_tray = match tray {
                Ok(_) => true,
                Err(error) => {
                    eprintln!("[vcoder-desktop] tray unavailable: {error}");
                    false
                }
            };
            let close_window = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if has_tray && close_window.hide().is_ok() {
                        api.prevent_close();
                    }
                }
            });
            // Native edit/window menu preserves copy/paste and standard keyboard shortcuts.
            let menu = Menu::default(app.handle())?;
            let reload = MenuItem::with_id(
                app, "reload-workbench", "Reload Workbench", true, Some("CmdOrCtrl+R"),
            )?;
            menu.append(&Submenu::with_items(app, "Workbench", true, &[&reload])?)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                if event.id.as_ref() == "reload-workbench" {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.eval("location.reload()");
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())?;

    app.run(|app, event| match event {
        RunEvent::Exit => {
            if let Some(supervisor) = app.try_state::<DesktopHostLifetime>() {
                supervisor.0.stop();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_workbench(app),
        _ => {}
    });
    Ok(())
}
