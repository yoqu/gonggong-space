// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_nap;
mod commands;
mod host;
mod i18n;
mod quit;

use host::Host;
use i18n::tr;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_deep_link::DeepLinkExt;

/// Event carrying every `host::Snapshot` change to the UI (`onSnapshot` in `src/ipc.ts`).
const SNAPSHOT_EVENT: &str = "daemon://snapshot";

pub fn show_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn tray_menu<R: Runtime>(app: &impl Manager<R>, quit_label: &str) -> tauri::Result<Menu<R>> {
    let open = MenuItem::with_id(app, "open", tr!("打开"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    Menu::with_items(app, &[&open, &quit])
}

/// Menu-bar icon: background `gg` keeps running with the window closed; quit obeys `keepAliveOnQuit`.
fn tray(app: &tauri::App) -> tauri::Result<()> {
    // The black template icon is recolored by the macOS menu bar only; a dark Windows taskbar would swallow it.
    let icon = match app.default_window_icon() {
        Some(icon) if !cfg!(target_os = "macos") => icon.clone(),
        _ => tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?,
    };
    let quit_label = quit::tray_quit_label(app.handle());
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(true)
        .tooltip(tr!("共工空间"))
        .menu(&tray_menu(app, quit_label)?)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_window(app),
            "quit" => quit::request_quit(app),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

/// Re-labels the tray and the window title once the frontend has reported its locale or mode changed.
pub fn localize(app: &AppHandle) -> tauri::Result<()> {
    let quit_label = quit::tray_quit_label(app);
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_menu(Some(tray_menu(app, quit_label)?))?;
        tray.set_tooltip(Some(tr!("共工空间")))?;
    }
    if let Some(window) = app.get_webview_window("main") {
        window.set_title(tr!("共工空间"))?;
    }
    Ok(())
}

fn handle_early_cli_modes(home: &std::path::Path) {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--autostart") {
        gonggong::supervisor::UnbindIntent::sweep_if_unbound(home);
        let bound = gonggong::config::Config::load().ok().flatten().is_some();
        let unbinding = home.join("unbind-intent.json").exists();
        let settings = gonggong::config::Settings::load(home).unwrap_or_default();
        let exe = std::env::current_exe().unwrap_or_default();
        let spec = gonggong::desktop_autostart::DesktopSpec::current(exe);
        let ext = gonggong::desktop_autostart::external_service_installed(&spec);
        if bound && !unbinding && settings.effective_auto_connect() && !ext {
            let install_id = settings.install_id.unwrap_or_else(|| host::resolve_or_create_install_id(home));
            let _ = host::spawn_detached_gg_with_mode(home, &install_id, gonggong::control::RuntimeMode::KeepAlive);
        }
        std::process::exit(0);
    }
    if args.iter().any(|a| a == "--uninstall-cleanup") {
        let exe = std::env::current_exe().unwrap_or_default();
        let check_busy = args.iter().any(|a| a == "--check-busy");
        let force = args.iter().any(|a| a == "--force") || !check_busy;
        let code = gonggong::async_rt::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()
            .and_then(|rt| rt.block_on(gonggong::supervisor::uninstall_cleanup(home, exe, check_busy, force)).ok())
            .unwrap_or(1);
        std::process::exit(code);
    }
}

fn main() {
    let home = gonggong::config::home();
    handle_early_cli_modes(&home);
    let nofile = gonggong::proc::raise_nofile_limit();
    #[cfg(unix)]
    if let Some(path) = gonggong::agents::login_shell_path() {
        // SAFETY: first thing in main, before any other thread exists.
        unsafe { std::env::set_var("PATH", path) };
    }
    let (_logs, _log_guard) =
        gonggong::logs::init_with_prefix(&home, "desktop").expect("cannot set up logging");
    if let Err(e) = nofile {
        tracing::warn!("failed to raise open-file limit: {e}");
    }
    tauri::Builder::default()
        // First, so a second launch (a 接入链接 on Windows / Linux) is handed to this instance's deep-link plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_window(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        // App updates from the bound server, else GitHub Releases (`commands/updates.rs`), driven by `src/updater.ts`.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(quit::QuitState::default())
        .invoke_handler(commands::handler())
        .setup(move |app| {
            let handle = app.handle().clone();
            let notify = Arc::new(move |snapshot| {
                let _ = handle.emit(SNAPSHOT_EVENT, snapshot);
                quit::refresh_tray_quit(&handle);
            });
            app.manage(Host::new(home.clone(), notify));
            tray(app)?;
            // The frontend reads the 接入链接 itself (`onBindLinks` in `src/ipc.ts`); here it only comes to the front.
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |_| show_window(&handle));
            // Installers register the scheme; unbundled Linux / Windows dev builds register it here.
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            if let Err(e) = app.deep_link().register_all() {
                tracing::warn!("cannot register the gonggong:// scheme: {e}");
            }
            let bound = gonggong::config::Config::load().ok().flatten().is_some();
            if let Ok(spec) = commands::settings::desktop_spec() {
                let legacy = commands::settings::TauriLegacyAutostart(app.handle());
                match gonggong::desktop_autostart::migrate_or_apply_on_startup(
                    &spec,
                    bound,
                    &legacy,
                    &gonggong::autostart::System,
                ) {
                    Ok(outcome) => {
                        commands::settings::set_last_reg_error(outcome.registration_error);
                    }
                    Err(e) => tracing::warn!("autostart startup migration failed: {e:#}"),
                }
            }
            quit::refresh_tray_quit(app.handle());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                handle.state::<Host>().ensure_started();
            });
            Ok(())
        })
        .on_window_event(|window, event| quit::handle_window_event(window, event))
        .build(tauri::generate_context!())
        .expect("error while building the Gonggong desktop app")
        .run(|app, event| quit::handle_run_event(app, event));
}
