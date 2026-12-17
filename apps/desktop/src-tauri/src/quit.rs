//! Unified quit handling (tray, Cmd+Q, Dock Quit) and 4-state localized tray quit label.

use crate::host::{Host, Snapshot};
use crate::i18n::tr;
use gonggong::control::{DaemonOrigin, RuntimeMode};
use gonggong::desktop_autostart::{DesktopSpec, external_service_installed};
use gonggong::status::WorkloadSummary;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};

pub const QUIT_CONFIRM_EVENT: &str = "daemon://quit-confirm";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuitConfirmPayload {
    pub instance_id: Option<String>,
    pub unknown: bool,
    pub workload: Option<WorkloadSummary>,
    pub prepare_token: Option<String>,
}

pub struct QuitState {
    exit_approved: AtomicBool,
    in_flight: AtomicBool,
}

impl Default for QuitState {
    fn default() -> Self {
        Self { exit_approved: AtomicBool::new(false), in_flight: AtomicBool::new(false) }
    }
}

impl QuitState {
    pub fn is_approved(&self) -> bool {
        self.exit_approved.load(Ordering::Acquire)
    }

    pub fn approve_and_exit(&self, app: &AppHandle) {
        self.in_flight.store(false, Ordering::Release);
        self.exit_approved.store(true, Ordering::Release);
        app.exit(0);
    }

    pub fn clear_in_flight(&self) {
        self.in_flight.store(false, Ordering::Release);
    }
}

pub fn tray_quit_label(app: &AppHandle) -> &'static str {
    let host = app.state::<Host>();
    if gonggong::config::Config::load().ok().flatten().is_none() {
        return tr!("退出");
    }
    if let Snapshot::Running { origin: Some(orig), .. } = host.snapshot()
        && !matches!(orig, DaemonOrigin::DesktopManaged)
    {
        return tr!("退出客户端（外部服务保持运行）");
    }
    if let Ok(exe) = std::env::current_exe()
        && external_service_installed(&DesktopSpec::current(exe))
        && !matches!(host.snapshot(), Snapshot::Running { origin: Some(DaemonOrigin::DesktopManaged), .. })
    {
        return tr!("退出客户端（外部服务保持运行）");
    }
    if gonggong::config::Settings::load(&host.home).is_ok_and(|s| !s.keep_alive_on_quit) {
        return tr!("退出并断开连接");
    }
    tr!("退出客户端（后台保持连接）")
}

pub fn refresh_tray_quit(app: &AppHandle) {
    let _ = crate::localize(app);
}

pub fn handle_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => crate::show_window(app),
        RunEvent::ExitRequested { api, .. } => {
            if !app.state::<QuitState>().is_approved() {
                api.prevent_exit();
                request_quit(app);
            }
        }
        _ => {}
    }
}

pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
        #[cfg(target_os = "macos")]
        if gonggong::config::Settings::load(&window.state::<Host>().home)
            .is_ok_and(|settings| settings.hide_dock_on_close)
        {
            let _ = window.app_handle().set_activation_policy(tauri::ActivationPolicy::Accessory);
        }
    }
}

pub fn request_quit(app: &AppHandle) {
    let q = app.state::<QuitState>();
    if q.is_approved() {
        app.exit(0);
        return;
    }
    if q.in_flight.swap(true, Ordering::AcqRel) {
        crate::show_window(app);
        return;
    }
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let host = app_handle.state::<Host>().inner().clone();
        let bound = gonggong::config::Config::load().ok().flatten().is_some();
        if !bound {
            app_handle.state::<QuitState>().approve_and_exit(&app_handle);
            return;
        }
        let settings = gonggong::config::Settings::load(&host.home).unwrap_or_default();
        let snapshot = host.snapshot();
        let is_external = matches!(
            snapshot,
            Snapshot::Running {
                origin: Some(DaemonOrigin::CliRun | DaemonOrigin::CliService | DaemonOrigin::Unknown),
                ..
            }
        );
        if is_external || settings.keep_alive_on_quit {
            app_handle.state::<QuitState>().approve_and_exit(&app_handle);
            return;
        }
        match host.prepare_companion_quit().await {
            Ok(prep) if prep.workload.is_idle() => {
                if let Err(payload) = host
                    .confirm_companion_quit_with_recheck(
                        &prep.instance_id,
                        Some(prep.prepare_token),
                        false,
                        Some(prep.workload),
                    )
                    .await
                {
                    crate::show_window(&app_handle);
                    let _ = app_handle.emit(QUIT_CONFIRM_EVENT, payload);
                    return;
                }
                let _ = wait_daemon_unlocked(&host.home, 30).await;
                app_handle.state::<QuitState>().approve_and_exit(&app_handle);
            }
            Ok(prep) => {
                crate::show_window(&app_handle);
                let _ = app_handle.emit(
                    QUIT_CONFIRM_EVENT,
                    QuitConfirmPayload {
                        instance_id: Some(prep.instance_id),
                        unknown: false,
                        workload: Some(prep.workload),
                        prepare_token: Some(prep.prepare_token),
                    },
                );
            }
            Err(_) => {
                if wait_daemon_unlocked(&host.home, 4).await {
                    app_handle.state::<QuitState>().approve_and_exit(&app_handle);
                    return;
                }
                crate::show_window(&app_handle);
                let _ = app_handle.emit(
                    QUIT_CONFIRM_EVENT,
                    QuitConfirmPayload {
                        instance_id: None,
                        unknown: true,
                        workload: None,
                        prepare_token: None,
                    },
                );
            }
        }
    });
}

fn is_daemon_unlocked(home: &std::path::Path) -> bool {
    gonggong::lock::Lock::acquire(home).is_ok()
}

async fn wait_daemon_unlocked(home: &std::path::Path, attempts: usize) -> bool {
    for attempt in 0..attempts {
        if is_daemon_unlocked(home) {
            return true;
        }
        if attempt + 1 < attempts {
            gonggong::async_rt::time::sleep(Duration::from_millis(100)).await;
        }
    }
    false
}

#[tauri::command]
pub async fn cancel_companion_quit(app: AppHandle, host: State<'_, Host>) -> crate::commands::Result<()> {
    host.cancel_companion_quit().await;
    app.state::<QuitState>().clear_in_flight();
    Ok(())
}

#[tauri::command]
pub async fn confirm_companion_quit(
    app: AppHandle,
    host: State<'_, Host>,
    instance_id: String,
    prepare_token: Option<String>,
    force_if_busy: bool,
    seen_workload: Option<WorkloadSummary>,
) -> crate::commands::Result<Option<QuitConfirmPayload>> {
    if instance_id.is_empty() {
        app.state::<QuitState>().approve_and_exit(&app);
        return Ok(None);
    }
    match host
        .confirm_companion_quit_with_recheck(&instance_id, prepare_token, force_if_busy, seen_workload)
        .await
    {
        Ok(()) => {
            let _ = wait_daemon_unlocked(&host.home, 30).await;
            app.state::<QuitState>().approve_and_exit(&app);
            Ok(None)
        }
        Err(payload) => Ok(Some(payload)),
    }
}

#[allow(dead_code)]
fn _ensure_runtime_mode_import(_: RuntimeMode) {}

#[cfg(test)]
mod tests {
    use super::is_daemon_unlocked;
    use gonggong::lock::Lock;

    #[test]
    fn is_daemon_unlocked_reflects_daemon_lock_state() {
        let dir = tempfile::tempdir().unwrap();
        let fresh = dir.path().join("fresh");
        assert!(is_daemon_unlocked(&fresh));

        let active = dir.path().join("active");
        let guard = Lock::acquire(&active).unwrap();
        assert!(!is_daemon_unlocked(&active));
        drop(guard);
        assert!(
            (0..200).any(|_| {
                is_daemon_unlocked(&active) || {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    false
                }
            }),
            "daemon.lock should release promptly once guard drops"
        );
    }
}
