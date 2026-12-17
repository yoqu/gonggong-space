//! Local control IPC client of the desktop app, replacing the former in-process Daemon.

pub(crate) mod unbind;

use crate::i18n::tr;
use gonggong::config::{Config, LastFatal};
use gonggong::control::client::{ConnectError, ControlClient, RpcError};
use gonggong::control::{ControlErrorCode, DaemonOrigin, RuntimeMode};
use gonggong::lock::Lock;
use gonggong::logs::{LogLevel, RingLine, read_recent_ring_fallback};
use gonggong::protocol::{AgentKind, AgentState, ContextUsage};
use gonggong::status::{Conn, ProcessPatch, Status, WorkloadSummary};
use gonggong::workspace::worktree::{self, CacheEntry};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use gonggong::async_rt as tokio;
use gonggong::async_rt::sync::Notify;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum Snapshot {
    /// Not running: no binding yet (or unbound).
    Unbound,
    /// Another daemon holds `daemon.lock` or control endpoint is unreachable / incompatible.
    Blocked {
        message: String,
    },
    #[serde(rename_all = "camelCase")]
    Running {
        status: Status,
        #[serde(skip_serializing_if = "Option::is_none")]
        origin: Option<DaemonOrigin>,
        #[serde(skip_serializing_if = "Option::is_none")]
        daemon_version: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        instance_id: Option<String>,
        workload: WorkloadSummary,
    },
}

pub type NotifyCb = Arc<dyn Fn(Snapshot) + Send + Sync>;

pub struct HostInner {
    pub home: PathBuf,
    pub controller_id: String,
    pub mode_lock: tokio::sync::Mutex<()>,
    pub workspaces: gonggong::workspace::ListingCache,
    snapshot: Mutex<Snapshot>,
    notify: NotifyCb,
    wake: Arc<Notify>,
    started: AtomicBool,
    agent_login: gonggong::agent_login::AgentLoginManager,
    fallback_store: Arc<gonggong::workspace::worktree::RepoStore>,
}

#[derive(Clone)]
pub struct Host(Arc<HostInner>);

impl std::ops::Deref for Host {
    type Target = HostInner;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Host {
    /// Upgrades a v1 `providers.json` before any page reads it (idempotent).
    pub fn new(home: PathBuf, notify: NotifyCb) -> Self {
        if let Err(e) = gonggong::providers::Store::migrate_file(&home) {
            tracing::warn!("providers.json migration failed: {e:#}");
        }
        Host(Arc::new(HostInner {
            home,
            controller_id: gonggong::agent_login::new_op_id(),
            mode_lock: tokio::sync::Mutex::new(()),
            workspaces: gonggong::workspace::ListingCache::default(),
            snapshot: Mutex::new(Snapshot::Unbound),
            notify,
            wake: Arc::new(Notify::new()),
            started: AtomicBool::new(false),
            agent_login: gonggong::agent_login::AgentLoginManager::new(),
            fallback_store: Arc::new(gonggong::workspace::worktree::RepoStore::default()),
        }))
    }

    pub fn agent_login(&self) -> gonggong::agent_login::AgentLoginManager {
        self.agent_login.clone()
    }

    pub fn install_id(&self) -> String {
        resolve_or_create_install_id(&self.home)
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snapshot.lock().unwrap().clone()
    }

    /// Starts (or wakes) the background IPC connection loop once bound, or starts watching state at app launch.
    pub fn ensure_started(&self) {
        if !self.started.swap(true, Ordering::AcqRel) {
            let inner = Arc::clone(&self.0);
            tauri::async_runtime::spawn(async move {
                driver_loop(inner).await;
            });
        }
        self.wake.notify_one();
    }

    /// Ensures the daemon is attached/started for the saved binding.
    pub fn start(&self) -> Result<(), String> {
        Config::load_from(&self.home).map_err(|e| e.to_string())?.ok_or_else(|| tr!("尚未绑定").to_string())?;
        gonggong::supervisor::SupervisorPaused::clear(&self.home);
        self.ensure_started();
        Ok(())
    }

    pub async fn process_since(&self, run_id: &str, after: Option<u64>, rev: Option<u64>) -> Option<ProcessPatch> {
        let mut client = ControlClient::connect(&self.home).await.ok()?;
        client.process_since(run_id, after, rev).await.ok().flatten()
    }

    pub async fn context(&self, group_id: &str, bot_id: &str) -> Option<ContextUsage> {
        let mut client = ControlClient::connect(&self.home).await.ok()?;
        client.context(group_id, bot_id).await.ok().flatten()
    }

    pub async fn report_agents(&self, agents: Vec<AgentState>) {
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && let Err(e) = client.report_agents(agents).await
        {
            tracing::warn!("report_agents IPC failed: {e}");
        }
    }

    pub async fn reprobe_agent(&self, kind: AgentKind) {
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && let Err(e) = client.reprobe_agent(kind).await
        {
            tracing::warn!("reprobe_agent IPC failed: {e}");
        }
    }

    pub async fn reload_providers(&self) {
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && let Err(e) = client.reload_providers().await
        {
            tracing::warn!("reload_providers IPC failed: {e}");
        }
    }

    pub async fn providers_cmd(
        &self,
        cmd: gonggong::protocol::ProvidersCmd,
    ) -> Option<Result<gonggong::protocol::ProvidersResult, String>> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.providers_cmd(cmd).await {
                Ok(res) => Some(Ok(res)),
                Err(e) => Some(Err(e.to_string())),
            },
            Err(ConnectError::NotRunning) => None,
            Err(_) => None,
        }
    }

    pub async fn ccswitch_preview(&self) -> Option<Result<Vec<gonggong::ccswitch::CandidateView>, String>> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.ccswitch_preview().await {
                Ok(c) => Some(Ok(c)),
                Err(e) => Some(Err(e.to_string())),
            },
            Err(_) => None,
        }
    }

    pub async fn ccswitch_apply(
        &self,
        keys: Vec<String>,
    ) -> Option<Result<(Vec<String>, Option<gonggong::providers::StoreView>), String>> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.ccswitch_apply(keys).await {
                Ok(r) => Some(Ok(r)),
                Err(e) => Some(Err(e.to_string())),
            },
            Err(_) => None,
        }
    }

    pub async fn set_agent_path(&self, kind: AgentKind, path: Option<PathBuf>) -> Option<Result<(), String>> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.set_agent_path(kind, path).await {
                Ok(()) => Some(Ok(())),
                Err(e) => Some(Err(e.to_string())),
            },
            Err(_) => None,
        }
    }

    pub async fn set_runtime_mode(&self, mode: RuntimeMode) -> Result<(), String> {
        let install_id = self.install_id();
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => {
                if client.server_meta().origin == DaemonOrigin::DesktopManaged {
                    client.set_runtime_mode(install_id, mode).await.map_err(|e| e.to_string())?;
                }
                Ok(())
            }
            Err(ConnectError::NotRunning) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }

    pub async fn acquire_upgrade_lease(&self, ttl_ms: u64, require_idle: bool) -> Result<(), String> {
        let install_id = self.install_id();
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => {
                if client.server_meta().origin == DaemonOrigin::DesktopManaged {
                    client
                        .acquire_upgrade_lease(install_id, ttl_ms, Some(self.controller_id.clone()), require_idle)
                        .await
                        .map_err(|e| e.to_string())?;
                } else if require_idle {
                    let st = client.get_state().await.map_err(|e| e.to_string())?;
                    if !st.workload.is_idle() {
                        return Err(tr!("后台仍有任务或终端运行中，暂不自动更新").to_string());
                    }
                }
                Ok(())
            }
            Err(ConnectError::NotRunning) => {
                if !require_idle {
                    return Ok(());
                }
                let bound = Config::load_from(&self.home).map_or(true, |c| c.is_some());
                let lock_held = unbind::acquire_lock_briefly(&self.home).is_none();
                if bound || lock_held {
                    return Err(tr!("后台客户端未就绪，暂无法确认空闲状态").to_string());
                }
                Ok(())
            }
            Err(e) => Err(e.to_string()),
        }
    }

    pub async fn cancel_upgrade_lease(&self) -> Result<(), String> {
        let install_id = self.install_id();
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && client.server_meta().origin == DaemonOrigin::DesktopManaged
        {
            client.cancel_upgrade_lease(install_id).await.map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub async fn prepare_companion_quit(&self) -> Result<gonggong::control::client::PreparedQuit, String> {
        let install_id = self.install_id();
        let mut client = ControlClient::connect(&self.home).await.map_err(|e| e.to_string())?;
        client.prepare_companion_quit(install_id).await.map_err(|e| e.to_string())
    }

    pub async fn cancel_companion_quit(&self) {
        let install_id = self.install_id();
        if let Ok(mut client) = ControlClient::connect(&self.home).await {
            let _ = client.cancel_companion_quit(install_id).await;
        }
    }

    pub async fn confirm_companion_quit_with_recheck(
        &self,
        instance_id: &str,
        prepare_token: Option<String>,
        force_if_busy: bool,
        seen_workload: Option<WorkloadSummary>,
    ) -> Result<(), crate::quit::QuitConfirmPayload> {
        let install_id = self.install_id();
        let Ok(mut client) = ControlClient::connect(&self.home).await else {
            return Err(crate::quit::QuitConfirmPayload {
                instance_id: None,
                unknown: true,
                workload: None,
                prepare_token: None,
            });
        };
        match client
            .confirm_companion_quit(
                install_id,
                instance_id.to_string(),
                prepare_token.clone(),
                force_if_busy,
                seen_workload,
            )
            .await
        {
            Ok(()) => Ok(()),
            Err(RpcError::Remote { code: ControlErrorCode::WorkloadChanged, message }) => {
                let workload = serde_json::from_str::<WorkloadSummary>(&message).ok();
                Err(crate::quit::QuitConfirmPayload {
                    instance_id: Some(instance_id.to_string()),
                    unknown: workload.is_none(),
                    workload,
                    prepare_token,
                })
            }
            Err(_) => Err(crate::quit::QuitConfirmPayload {
                instance_id: None,
                unknown: true,
                workload: None,
                prepare_token: None,
            }),
        }
    }

    pub async fn recent_logs(&self, level: LogLevel, limit: usize, after: Option<u64>) -> (Vec<RingLine>, &'static str) {
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && let Ok(lines) = client.recent_logs(level, limit, after).await
        {
            return (lines, "live");
        }
        let home = self.home.clone();
        let disk = tauri::async_runtime::spawn_blocking(move || read_recent_ring_fallback(&home, level, limit, after))
            .await
            .unwrap_or_default();
        (disk, "disk")
    }

    pub async fn inspect_repo_cache(&self, path: PathBuf) -> Result<CacheEntry, String> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.inspect_repo_cache(path.clone()).await {
                Ok(entry) => Ok(entry),
                Err(RpcError::Remote { message, .. }) => Err(message),
                Err(e) => Err(format!("{e}")),
            },
            Err(ConnectError::NotRunning) => worktree::inspect_cache(&self.home, &path).await,
            Err(e) => Err(tr!("后台客户端启动中或暂不可达，无法检查仓库缓存：{e}", e = e)),
        }
    }

    pub async fn gc_repo_cache(&self, path: PathBuf) -> Result<(), String> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.gc_repo_cache(path).await {
                Ok(()) => Ok(()),
                Err(RpcError::Remote { message, .. }) => Err(message),
                Err(e) => Err(format!("{e}")),
            },
            Err(ConnectError::NotRunning) => {
                let _lock = Lock::acquire(&self.home).map_err(|e| e.to_string())?;
                worktree::gc_cache(&self.home, &self.fallback_store, &path).await
            }
            Err(e) => Err(tr!("后台客户端正在启动或忙碌中，为保护共享仓库缓存暂不可清理，请稍后重试：{e}", e = e)),
        }
    }

    pub async fn delete_repo_cache(
        &self,
        path: PathBuf,
        seen_unpushed: Vec<String>,
        seen_stashes: bool,
    ) -> Result<(), String> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.delete_repo_cache(path, seen_unpushed, seen_stashes).await {
                Ok(()) => Ok(()),
                Err(RpcError::Remote { message, .. }) => Err(message),
                Err(e) => Err(format!("{e}")),
            },
            Err(ConnectError::NotRunning) => {
                let _lock = Lock::acquire(&self.home).map_err(|e| e.to_string())?;
                let fresh = worktree::inspect_cache(&self.home, &path).await?;
                let new_branch = fresh.unpushed_branches.iter().any(|b| !seen_unpushed.contains(b));
                if new_branch || (fresh.has_stashes && !seen_stashes) {
                    return Err(tr!("缓存中新增了未推送分支或暂存记录，请重新确认").into());
                }
                worktree::delete_cache(&self.home, &self.fallback_store, &path).await
            }
            Err(e) => Err(tr!("后台客户端正在启动或忙碌中，为保护共享仓库缓存暂不可清理，请稍后重试：{e}", e = e)),
        }
    }
}

impl HostInner {
    fn publish(&self, next: Snapshot) {
        *self.snapshot.lock().unwrap() = next.clone();
        (self.notify)(next);
    }
}

async fn driver_loop(host: Arc<HostInner>) {
    gonggong::supervisor::UnbindIntent::sweep_if_unbound(&host.home);
    let _ = stage_bundled_sidecar(&host.home);
    let install_id = resolve_or_create_install_id(&host.home);
    let mut blocked_since: Option<Instant> = None;
    let mut backoff_ms = 100u64;

    loop {
        if let Ok(Some(fatal)) = LastFatal::load(&host.home)
            && let Ok(lock) = Lock::acquire(&host.home)
        {
            drop(lock);
            let status = Status {
                conn: Conn::Rejected {
                    reason: fatal.reason,
                    message: fatal.message.clone(),
                    wiped: fatal.wiped.clone(),
                },
                ..Status::default()
            };
            host.publish(Snapshot::Running {
                status,
                origin: None,
                daemon_version: Some(fatal.version.clone()),
                instance_id: None,
                workload: WorkloadSummary::default(),
            });
            host.wake.notified().await;
            continue;
        }

        let bound = Config::load_from(&host.home).ok().flatten().is_some();
        if !bound {
            blocked_since = None;
            backoff_ms = 100;
            host.publish(Snapshot::Unbound);
            host.wake.notified().await;
            continue;
        }

        match ControlClient::connect(&host.home).await {
            Ok(mut client) => {
                blocked_since = None;
                backoff_ms = 100;
                let state = match client.get_state().await {
                    Ok(s) => s,
                    Err(e) => {
                        tracing::debug!("control get_state failed: {e}");
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    }
                };
                let claim =
                    state.origin == DaemonOrigin::DesktopManaged && state.install_id.as_deref() == Some(&install_id);
                let _ = client.reload_providers().await;
                if claim {
                    let _mode_guard = host.mode_lock.lock().await;
                    let mode = if gonggong::config::Settings::load(&host.home).is_ok_and(|s| !s.keep_alive_on_quit) {
                        RuntimeMode::Companion
                    } else {
                        RuntimeMode::KeepAlive
                    };
                    let _ = client.set_runtime_mode(install_id.clone(), mode).await;
                    drop(_mode_guard);
                    if let Ok((_, true)) = stage_bundled_sidecar(&host.home)
                        && gonggong::upgrade::is_newer(gonggong::upgrade::CURRENT, &state.version)
                    {
                        let target = gonggong::upgrade::CURRENT.to_string();
                        tracing::info!(running = state.version, target, "requesting bundled sidecar version switch");
                        let _ = client.request_version_switch(install_id.clone(), target).await;
                    } else if let Ok(bin_state) = gonggong::desktop_bin::load_state(&host.home)
                        && let Some(cur) = bin_state.current_version
                        && gonggong::upgrade::is_newer(&cur, &state.version)
                        && !gonggong::desktop_bin::is_version_disallowed(&host.home, &cur).unwrap_or(true)
                        && gonggong::desktop_bin::checked_bin_path(&host.home, &cur)
                            .is_ok_and(|p| p.is_file() && !gonggong::desktop_bin::is_stub_binary(&p))
                    {
                        let _ = client.request_version_switch(install_id.clone(), cur).await;
                    }
                }
                match client
                    .subscribe_status(Some(install_id.clone()), claim, Some(host.controller_id.clone()))
                    .await
                {
                    Ok(mut sub) => {
                        let (_, initial) = sub.initial();
                        let initial_workload = sub.initial_workload();
                        let status = initial.unwrap_or_default();
                        host.publish(Snapshot::Running {
                            status,
                            origin: Some(state.origin),
                            daemon_version: Some(state.version.clone()),
                            instance_id: Some(state.instance_id.clone()),
                            workload: initial_workload,
                        });
                        loop {
                            tokio::select! {
                                _ = host.wake.notified() => break,
                                ev = sub.next_with_workload() => match ev {
                                    Some(Ok((_seq, next_status, next_workload))) => {
                                        host.publish(Snapshot::Running {
                                            status: next_status,
                                            origin: Some(state.origin),
                                            daemon_version: Some(state.version.clone()),
                                            instance_id: Some(state.instance_id.clone()),
                                            workload: next_workload,
                                        });
                                    }
                                    Some(Err(e)) => {
                                        tracing::debug!("status subscription error: {e}");
                                        break;
                                    }
                                    None => break,
                                }
                            }
                        }
                    }
                    Err(e) => {
                        tracing::debug!("subscribe_status failed: {e}");
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                }
            }
            Err(ConnectError::NotRunning) => {
                if let Ok((_, true)) = stage_bundled_sidecar(&host.home)
                    && let Some(paused) = gonggong::supervisor::SupervisorPaused::active(&host.home)
                    && paused.version.as_deref() != Some(gonggong::upgrade::CURRENT)
                {
                    let _ = gonggong::desktop_bin::write_handoff(
                        &host.home,
                        &gonggong::desktop_bin::HandoffTarget {
                            target_version: gonggong::upgrade::CURRENT.into(),
                            protocol_reject: false,
                            rejected_version: None,
                        },
                    );
                    gonggong::supervisor::SupervisorPaused::clear(&host.home);
                }
                if let Some(msg) = paused_circuit_breaker_message(&host.home) {
                    host.publish(Snapshot::Blocked { message: msg });
                    tokio::select! {
                        _ = host.wake.notified() => {}
                        _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                    }
                    continue;
                }
                if let Err(e) = spawn_detached_gg(&host.home, &install_id) {
                    host.publish(Snapshot::Blocked { message: e });
                    tokio::select! {
                        _ = host.wake.notified() => {}
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                    }
                    continue;
                }
                // Wait briefly for the spawned worker to publish control.json.
                let mut connected = false;
                for _ in 0..30 {
                    tokio::select! {
                        _ = host.wake.notified() => break,
                        _ = tokio::time::sleep(Duration::from_millis(150)) => {}
                    }
                    if ControlClient::connect(&host.home).await.is_ok() {
                        connected = true;
                        break;
                    }
                }
                if !connected {
                    backoff_ms = 250;
                }
            }
            Err(ConnectError::StartingOrUnreachable(msg)) => {
                let first = *blocked_since.get_or_insert_with(Instant::now);
                if first.elapsed() >= Duration::from_secs(3) {
                    host.publish(Snapshot::Blocked {
                        message: tr!("后台客户端启动中或暂不可达：{msg}", msg = msg),
                    });
                }
                tokio::select! {
                    _ = host.wake.notified() => {
                        backoff_ms = 100;
                    }
                    _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {
                        backoff_ms = (backoff_ms * 2).min(2000);
                    }
                }
            }
            Err(ConnectError::IncompatibleProtocol { client, server }) => {
                host.publish(Snapshot::Blocked {
                    message: tr!(
                        "后台客户端协议版本（v{server}）与界面（v{client}）不兼容，请升级后重试",
                        server = server,
                        client = client
                    ),
                });
                tokio::select! {
                    _ = host.wake.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                }
            }
            Err(ConnectError::PermissionUnsafe(msg)) => {
                host.publish(Snapshot::Blocked {
                    message: tr!("本机控制通道权限异常：{msg}", msg = msg),
                });
                tokio::select! {
                    _ = host.wake.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                }
            }
        }
    }
}

pub fn resolve_or_create_install_id(home: &Path) -> String {
    if let Ok(settings) = gonggong::config::Settings::load(home)
        && let Some(id) = settings.install_id
    {
        return id;
    }
    let path = home.join("install-id");
    if let Ok(id) = std::fs::read_to_string(&path) {
        let trimmed = id.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let _ = std::fs::create_dir_all(home);
    let id = gonggong::agent_login::new_op_id();
    let _ = std::fs::write(&path, &id);
    id
}

fn bundled_sidecar_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let sibling = dir.join(format!("gg{}", std::env::consts::EXE_SUFFIX));
    (sibling.is_file() && !gonggong::desktop_bin::is_stub_binary(&sibling)).then_some(sibling)
}

pub fn stage_bundled_sidecar(home: &Path) -> Result<(PathBuf, bool), String> {
    let Some(sidecar) = bundled_sidecar_path() else {
        return Err(tr!("找不到内置后台客户端可执行文件 gg").into());
    };
    gonggong::desktop_bin::stage_bundled(home, &sidecar, gonggong::upgrade::CURRENT).map_err(|e| format!("{e:#}"))
}

pub fn find_gg_binary(home: &Path) -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("GONGGONG_GG_BIN").map(PathBuf::from)
        && p.is_file()
        && !gonggong::desktop_bin::is_stub_binary(&p)
    {
        return Ok(p);
    }
    if let Some((_ver, p)) = gonggong::desktop_bin::active_binary(home) {
        return Ok(p);
    }
    if let Some(sibling) = bundled_sidecar_path() {
        return Ok(sibling);
    }
    if cfg!(debug_assertions)
        && let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let bin_name = format!("gg{}", std::env::consts::EXE_SUFFIX);
        let candidates = [
            dir.join("..").join(&bin_name),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../target/debug").join(&bin_name),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../target/release").join(&bin_name),
        ];
        for cand in candidates {
            if cand.is_file() && !gonggong::desktop_bin::is_stub_binary(&cand) {
                return Ok(cand);
            }
        }
    }
    Err(tr!("找不到后台客户端可执行文件 gg").into())
}

pub fn spawn_detached_gg_with_mode(home: &Path, install_id: &str, _mode: RuntimeMode) -> Result<(), String> {
    let gg = find_gg_binary(home)?;
    let mut cmd = Command::new(&gg);
    cmd.args(["supervise", "--install-id", install_id]);
    if let Ok(exe) = std::env::current_exe() {
        cmd.arg("--desktop-exe").arg(exe);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.env("GONGGONG_HOME", home);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
    }
    cmd.spawn().map(|_| ()).map_err(|e| tr!("启动后台客户端失败：{e}", e = e))
}

fn spawn_detached_gg(home: &Path, install_id: &str) -> Result<(), String> {
    let mode = if gonggong::config::Settings::load(home).is_ok_and(|s| !s.keep_alive_on_quit) {
        RuntimeMode::Companion
    } else {
        RuntimeMode::KeepAlive
    };
    spawn_detached_gg_with_mode(home, install_id, mode)
}

fn paused_circuit_breaker_message(home: &Path) -> Option<String> {
    let paused = gonggong::supervisor::SupervisorPaused::active(home)?;
    Some(tr!(
        "后台客户端连续异常退出 {failures} 次（退出码 {code}），已暂停自动重启，请排查后点击重试",
        failures = paused.failures,
        code = paused.last_exit_code
    ))
}

#[cfg(test)]
#[path = "host/tests.rs"]
mod tests;
