use super::Result;
use crate::host::Host;
use crate::i18n::tr;
use crate::quit::refresh_tray_quit;
use gonggong::autostart::System;
use gonggong::config::{Mirror, Settings};
use gonggong::control::RuntimeMode;
use gonggong::desktop_autostart::{
    DesktopSpec, LegacyAutostart, LegacyProbe, autostart_available, commit_mode_switch,
    complete_external_service_adoption, external_service_installed, migrate_or_apply_on_startup,
    prepare_external_service_adoption, prepare_mode_switch_fields, restore_prepared_external_service,
    rollback_mode_switch, try_uninstall_external_os_service,
};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, State};
use tauri_plugin_autostart::ManagerExt;

static LAST_REG_ERROR: Mutex<Option<String>> = Mutex::new(None);

pub struct TauriLegacyAutostart<'a>(pub &'a AppHandle);

impl LegacyAutostart for TauriLegacyAutostart<'_> {
    fn probe(&self) -> LegacyProbe {
        match self.0.autolaunch().is_enabled() {
            Ok(true) => LegacyProbe::Enabled,
            Ok(false) => LegacyProbe::Disabled,
            Err(_) => LegacyProbe::ReadFailed,
        }
    }

    fn backup(&self, dir: &Path) -> anyhow::Result<Option<PathBuf>> {
        std::fs::create_dir_all(dir)?;
        let marker = dir.join("legacy-autolaunch.txt");
        let enabled = self.0.autolaunch().is_enabled().unwrap_or(false);
        std::fs::write(&marker, if enabled { "enabled" } else { "disabled" })?;
        Ok(Some(marker))
    }

    fn disable(&self) -> anyhow::Result<()> {
        self.0.autolaunch().disable().map_err(|e| anyhow::anyhow!("{e}"))
    }

    fn restore(&self, backup: Option<&Path>) -> anyhow::Result<()> {
        if let Some(p) = backup
            && std::fs::read_to_string(p).is_ok_and(|s| s.trim() == "enabled")
        {
            self.0.autolaunch().enable().map_err(|e| anyhow::anyhow!("{e}"))?;
        }
        Ok(())
    }
}

pub fn set_last_reg_error(err: Option<String>) {
    *LAST_REG_ERROR.lock().unwrap() = err;
}

#[cfg(test)]
pub fn last_reg_error() -> Option<String> {
    LAST_REG_ERROR.lock().unwrap().clone()
}

pub fn desktop_spec() -> Result<DesktopSpec> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(DesktopSpec::current(exe.canonicalize().unwrap_or(exe)))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDto {
    auto_upgrade: bool,
    launch_at_login: bool,
    keep_alive_on_quit: bool,
    auto_connect_at_login: bool,
    autostart_available: bool,
    autostart_pending_verify: bool,
    registration_error: Option<String>,
    external_service_detected: bool,
    hide_dock_on_close: bool,
    mirror: Mirror,
    env: BTreeMap<String, String>,
}

#[tauri::command]
pub fn get_settings(host: State<'_, Host>) -> Result<SettingsDto> {
    let settings = Settings::load(&host.home).map_err(|e| e.to_string())?;
    let spec = desktop_spec().unwrap_or_else(|_| DesktopSpec::current(PathBuf::from("gonggong")));
    let ext = external_service_installed(&spec);
    let available = autostart_available(&spec, &System);
    let reg_err = LAST_REG_ERROR.lock().unwrap().clone();
    Ok(SettingsDto {
        auto_upgrade: settings.auto_upgrade,
        launch_at_login: settings.effective_auto_connect(),
        keep_alive_on_quit: settings.keep_alive_on_quit,
        auto_connect_at_login: settings.auto_connect_at_login.unwrap_or(false),
        autostart_available: available,
        autostart_pending_verify: settings.autostart_pending_verify,
        registration_error: reg_err,
        external_service_detected: ext,
        hide_dock_on_close: settings.hide_dock_on_close,
        mirror: settings.mirror,
        env: settings.env,
    })
}

#[tauri::command]
pub fn set_auto_upgrade(on: bool, host: State<'_, Host>) -> Result<()> {
    let mut settings = Settings::load(&host.home).map_err(|e| e.to_string())?;
    settings.auto_upgrade = on;
    settings.save(&host.home).map_err(|e| e.to_string())
}

pub fn save_hide_dock_on_close(home: &Path, on: bool) -> Result<()> {
    Settings::update(home, |s| {
        s.hide_dock_on_close = on;
        Ok(())
    })
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_hide_dock_on_close(on: bool, host: State<'_, Host>) -> Result<()> {
    save_hide_dock_on_close(&host.home, on)
}

fn http_url(s: &str) -> Result<String> {
    let s = s.trim();
    match tauri::Url::parse(s) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.has_host() => Ok(s.to_string()),
        _ => Err(tr!("不是有效的 http(s) 地址：{url}", url = s)),
    }
}

fn save_mirror(home: &Path, mirror: Mirror) -> Result<()> {
    let mirror = match mirror {
        Mirror::Custom { registry, node } => Mirror::Custom { registry: http_url(&registry)?, node: http_url(&node)? },
        other => other,
    };
    Settings::update(home, |s| {
        s.mirror = mirror.clone();
        Ok(())
    })
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// 镜像源: where Node.js and the agent CLIs are installed from.
#[tauri::command]
pub fn set_mirror(mirror: Mirror, host: State<'_, Host>) -> Result<()> {
    save_mirror(&host.home, mirror)
}

fn save_env(home: &Path, env: BTreeMap<String, String>) -> Result<()> {
    if let Some(k) = env.keys().find(|k| !gonggong::providers::env_name(k)) {
        return Err(tr!("环境变量名不合法：{name}", name = k));
    }
    Settings::update(home, |s| {
        s.env = env.clone();
        Ok(())
    })
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// 环境变量 of the agent processes, from their next start.
#[tauri::command]
pub fn set_env(env: BTreeMap<String, String>, host: State<'_, Host>) -> Result<()> {
    save_env(&host.home, env)
}

#[tauri::command]
pub async fn set_launch_at_login(on: bool, app: AppHandle, host: State<'_, Host>) -> Result<()> {
    set_auto_connect_at_login(on, app, host).await
}

pub async fn switch_mode_with_commit<R, F>(
    host: &Host,
    spec: &DesktopSpec,
    keep_alive: Option<bool>,
    auto_connect: Option<bool>,
    runner: &R,
    commit_fn: F,
) -> Result<Option<String>>
where
    R: gonggong::autostart::Runner + Sync,
    F: FnOnce(&DesktopSpec, &gonggong::desktop_autostart::PreparedModeSwitch) -> anyhow::Result<gonggong::desktop_autostart::MigrationOutcome> + Send,
{
    let _mode_guard = host.mode_lock.lock().await;
    let prep = prepare_mode_switch_fields(spec, keep_alive, auto_connect, runner).map_err(|e| e.to_string())?;
    if auto_connect.is_some()
        && let Some(err) = prep.registration_error
    {
        if let Err(rb_err) = rollback_mode_switch(spec, &prep.tx, runner) {
            set_last_reg_error(Some(rb_err.to_string()));
        } else {
            set_last_reg_error(Some(err.clone()));
        }
        return Err(err);
    }
    let prev_mode = if prep.tx.prev_keep_alive { RuntimeMode::KeepAlive } else { RuntimeMode::Companion };
    if !prep.external_service_detected
        && let Some(ka) = keep_alive
    {
        let target_mode = if ka { RuntimeMode::KeepAlive } else { RuntimeMode::Companion };
        if let Err(e) = host.set_runtime_mode(target_mode).await {
            if let Err(rb_err) = rollback_mode_switch(spec, &prep.tx, runner) {
                set_last_reg_error(Some(rb_err.to_string()));
            }
            return Err(e);
        }
    }
    match commit_fn(spec, &prep) {
        Ok(outcome) => {
            set_last_reg_error(outcome.registration_error.clone());
            Ok(outcome.registration_error)
        }
        Err(commit_err) => {
            let mut rb_errs = Vec::new();
            if !prep.external_service_detected
                && keep_alive.is_some_and(|ka| ka != prep.tx.prev_keep_alive)
                && let Err(ipc_err) = host.set_runtime_mode(prev_mode).await
            {
                rb_errs.push(ipc_err);
            }
            if let Err(os_err) = rollback_mode_switch(spec, &prep.tx, runner) {
                rb_errs.push(os_err.to_string());
            }
            let err_msg = commit_err.to_string();
            if rb_errs.is_empty() {
                Err(err_msg)
            } else {
                let joined = format!("{err_msg}; {}", rb_errs.join("; "));
                set_last_reg_error(Some(tr!("写入配置失败且回滚未完成（{err}）", err = joined)));
                Err(joined)
            }
        }
    }
}

#[tauri::command]
pub async fn set_keep_alive_on_quit(on: bool, app: AppHandle, host: State<'_, Host>) -> Result<()> {
    let spec = desktop_spec()?;
    let res = switch_mode_with_commit(&host, &spec, Some(on), None, &System, commit_mode_switch).await;
    refresh_tray_quit(&app);
    res.map(|_| ())
}

#[tauri::command]
pub async fn set_auto_connect_at_login(on: bool, app: AppHandle, host: State<'_, Host>) -> Result<()> {
    let spec = desktop_spec()?;
    let res = switch_mode_with_commit(&host, &spec, None, Some(on), &System, commit_mode_switch).await;
    refresh_tray_quit(&app);
    res.map(|_| ())
}

#[tauri::command]
pub async fn retry_autostart_registration(app: AppHandle, host: State<'_, Host>) -> Result<()> {
    let _mode_guard = host.mode_lock.lock().await;
    let spec = desktop_spec()?;
    let bound = gonggong::config::Config::load().ok().flatten().is_some();
    let legacy = TauriLegacyAutostart(&app);
    let outcome = migrate_or_apply_on_startup(&spec, bound, &legacy, &System).map_err(|e| e.to_string())?;
    set_last_reg_error(outcome.registration_error.clone());
    refresh_tray_quit(&app);
    if let Some(err) = outcome.registration_error {
        return Err(err);
    }
    Ok(())
}

pub async fn adopt_external_service_with_hook<R, H, Fut>(
    host: &Host,
    spec: &DesktopSpec,
    runner: &R,
    after_probe: H,
) -> Result<Option<String>>
where
    R: gonggong::autostart::Runner + Sync,
    H: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    use gonggong::control::client::{ConnectError, ControlClient, RpcError};
    use gonggong::control::{ControlErrorCode, DaemonOrigin, ServerPhase};

    let _mode_guard = host.mode_lock.lock().await;
    let prepared = prepare_external_service_adoption(spec, runner).map_err(|e| e.to_string())?;

    let (was_daemon_running, mut held_lock) = match ControlClient::connect(&host.home).await {
        Ok(mut client) => {
            let st = client.get_state().await.map_err(|e| e.to_string())?;
            if st.phase != ServerPhase::Ready {
                return Err(tr!("后台客户端未就绪，暂无法确认空闲状态").to_string());
            }
            if st.origin != DaemonOrigin::CliService {
                return Err(tr!("当前运行的后台进程并非系统服务（gg service），请先手动停止后再接管").to_string());
            }
            if !st.workload.is_idle() {
                return Err(tr!("后台仍有任务或终端运行中，请空闲后再接管外部服务").to_string());
            }
            drop(client);
            after_probe().await;
            let mut verify = ControlClient::connect(&host.home)
                .await
                .map_err(|_| tr!("后台进程状态已变化，请确认后重试").to_string())?;
            verify
                .shutdown_for_unbind_expected(
                    true,
                    Some(host.install_id()),
                    true,
                    Some(st.instance_id),
                    Some(DaemonOrigin::CliService),
                )
                .await
                .map_err(|e| match e {
                    RpcError::Remote { code: ControlErrorCode::WorkloadChanged, .. } => {
                        tr!("后台仍有任务或终端运行中，请空闲后再接管外部服务").to_string()
                    }
                    RpcError::Remote { code: ControlErrorCode::UnauthorizedOrigin, .. } => {
                        tr!("当前运行的后台进程并非系统服务（gg service），请先手动停止后再接管").to_string()
                    }
                    RpcError::Remote { code: ControlErrorCode::WrongInstance, .. } => {
                        tr!("后台进程状态已变化，请确认后重试").to_string()
                    }
                    other => other.to_string(),
                })?;
            (true, None)
        }
        Err(ConnectError::NotRunning) => {
            after_probe().await;
            let lock = gonggong::lock::Lock::acquire(&host.home)
                .map_err(|_| tr!("后台进程正在运行且暂不可达，请稍后重试接管").to_string())?;
            if gonggong::control::discovery_path(&host.home).exists()
                && ControlClient::connect(&host.home).await.is_ok()
            {
                return Err(tr!("后台进程状态已变化，请确认后重试").to_string());
            }
            (false, Some(lock))
        }
        Err(e) => return Err(e.to_string()),
    };

    match try_uninstall_external_os_service(spec, runner) {
        Ok(()) => {}
        Err((false, e)) => return Err(e.to_string()),
        Err((true, e)) => {
            drop(held_lock);
            return match restore_prepared_external_service(spec, &prepared, was_daemon_running, runner) {
                Ok(()) => Err(format!("{e:#}")),
                Err(re) => {
                    let msg = tr!(
                        "接管外部服务失败（{err}），且恢复原服务失败：{rollback}",
                        err = e,
                        rollback = re
                    );
                    set_last_reg_error(Some(msg.clone()));
                    Err(msg)
                }
            };
        }
    }

    if held_lock.is_none() {
        for _ in 0..60 {
            if let Ok(lock) = gonggong::lock::Lock::acquire(&host.home) {
                held_lock = Some(lock);
                break;
            }
            gonggong::async_rt::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if held_lock.is_none() {
            return match restore_prepared_external_service(spec, &prepared, true, runner) {
                Ok(()) => Err(tr!("原外部后台进程尚未退出，已恢复原服务，请稍后重试").to_string()),
                Err(re) => {
                    let msg = tr!("原外部后台进程尚未退出，且恢复原服务失败：{err}", err = re);
                    set_last_reg_error(Some(msg.clone()));
                    Err(msg)
                }
            };
        }
    }

    match gonggong::desktop_autostart::commit_desktop_side_of_adoption(spec, &prepared, runner) {
        Ok(outcome) => {
            drop(held_lock);
            Ok(outcome.registration_error)
        }
        Err(commit_err) => {
            // Release daemon.lock BEFORE restarting the external OS service so the restored daemon can acquire it.
            drop(held_lock);
            match restore_prepared_external_service(spec, &prepared, was_daemon_running, runner) {
                Ok(()) => Err(format!("{commit_err:#}")),
                Err(re) => {
                    let msg = tr!(
                        "接管外部服务失败（{err}），且恢复原服务失败：{rollback}",
                        err = commit_err,
                        rollback = re
                    );
                    set_last_reg_error(Some(msg.clone()));
                    Err(msg)
                }
            }
        }
    }
}

#[tauri::command]
pub async fn adopt_external_service(app: AppHandle, host: State<'_, Host>) -> Result<()> {
    let spec = desktop_spec()?;
    let reg_err = adopt_external_service_with_hook(&host, &spec, &System, || async {}).await?;
    set_last_reg_error(reg_err);
    host.ensure_started();
    refresh_tray_quit(&app);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnbindPreviewDto {
    daemon_state: &'static str,
    running_origin: Option<gonggong::control::DaemonOrigin>,
    external_service_installed: bool,
    workload: Option<gonggong::status::WorkloadSummary>,
    managed_workspaces_count: usize,
}

#[tauri::command]
pub async fn unbind_preview(host: State<'_, Host>) -> Result<UnbindPreviewDto> {
    let state = host.inspect_daemon_for_unbind().await?;
    let spec = desktop_spec().ok();
    let ext = spec.as_ref().is_some_and(external_service_installed);
    let count = host.count_managed_workspaces()?;
    Ok(UnbindPreviewDto {
        daemon_state: if state.is_some() { "running" } else { "notRunning" },
        running_origin: state.as_ref().map(|s| s.origin),
        external_service_installed: ext,
        workload: state.map(|s| s.workload),
        managed_workspaces_count: count,
    })
}

/// Right before the app relaunches into a downloaded update.
#[tauri::command]
pub async fn stop_daemon(host: State<'_, Host>) -> Result<()> {
    host.stop_desktop_managed().await;
    Ok(())
}

#[tauri::command]
pub async fn acquire_upgrade_lease(host: State<'_, Host>, ttl_ms: u64, require_idle: Option<bool>) -> Result<()> {
    host.acquire_upgrade_lease(ttl_ms, require_idle.unwrap_or(true)).await
}

#[tauri::command]
pub async fn cancel_upgrade_lease(host: State<'_, Host>) -> Result<()> {
    host.cancel_upgrade_lease().await
}

#[tauri::command]
pub async fn uninstall_cleanup(app: AppHandle, host: State<'_, Host>, force: bool) -> Result<()> {
    let install_id = host.install_id();
    let spec = desktop_spec()?;
    host.stop_matching_desktop(&install_id, force).await?;
    gonggong::desktop_autostart::apply_headless_autostart(&spec, false, &System).map_err(|e| e.to_string())?;
    let bin_root = host.home.join("desktop-bin");
    if bin_root.exists() {
        std::fs::remove_dir_all(&bin_root).map_err(|e| e.to_string())?;
    }
    refresh_tray_quit(&app);
    Ok(())
}

/// Best effort: the local unbind proceeds even when the server can't be told.
#[tauri::command]
pub async fn unbind(app: AppHandle, host: State<'_, Host>, allow_external: Option<bool>) -> Result<()> {
    let allow_ext = allow_external.unwrap_or(false);
    let target_hash = host.prepare_unbind(allow_ext)?;
    if let Err(e) = host.unbind_stop_only(allow_ext).await {
        host.abort_unbind(&target_hash);
        return Err(e);
    }
    let spec = desktop_spec().ok();
    if let Some(ref s) = spec {
        let _ = gonggong::desktop_autostart::apply_headless_autostart(s, false, &System);
        if allow_ext && external_service_installed(s) {
            let cli_spec = gonggong::autostart::Spec {
                os: match s.platform {
                    gonggong::desktop_autostart::Platform::Macos => gonggong::autostart::Os::Macos,
                    gonggong::desktop_autostart::Platform::Linux => gonggong::autostart::Os::Linux,
                    _ => gonggong::autostart::Os::Other,
                },
                user_home: s.user_home.clone(),
                home: s.home.clone(),
                exe: s.desktop_exe.clone(),
                path: s.path.clone(),
                gonggong_home: s.gonggong_home.clone(),
                uid: s.uid,
            };
            let _ = gonggong::autostart::uninstall(&cli_spec, &System);
        }
    }
    if let Ok(Some(config)) = gonggong::config::Config::load_from(&host.home)
        && gonggong::config::token_hash(&config.token) == target_hash.as_deref().unwrap_or("")
        && let Err(e) = gonggong::bind::logout(&config).await
    {
        tracing::warn!("logout not reported to the server: {e:#}");
    }
    let res = host.finalize_unbind(allow_ext, target_hash).await;
    refresh_tray_quit(&app);
    res
}

#[cfg(test)]
#[path = "settings/tests.rs"]
mod tests;
