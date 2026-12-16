//! Loopback control IPC server owned by the locked worker process.

use crate::control::auth::{ServerHelloMeta, read_json, server_handshake, write_json};
use crate::control::{
    CONTROL_PROTOCOL_VERSION, ControlErrorCode, ControlRequest, ControlResponse, DEFAULT_COMPANION_GRACE, DaemonOrigin,
    DaemonState, DiscoveryFile, MAX_UPGRADE_LEASE_MS, RuntimeMode, ServerPhase, auth, remove_discovery_if_instance,
    write_discovery,
};
use crate::daemon::Daemon;
use crate::logs::{Logs, read_recent_ring_fallback};
use crate::status::{Status, WorkloadSummary};
use crate::t;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::AbortHandle;
use tokio::time::Instant;

#[derive(Debug, Clone)]
pub struct ControlServerConfig {
    pub origin: DaemonOrigin,
    pub install_id: Option<String>,
    pub companion_grace: Duration,
    pub initial_mode: RuntimeMode,
}

impl Default for ControlServerConfig {
    fn default() -> Self {
        Self {
            origin: DaemonOrigin::Unknown,
            install_id: None,
            companion_grace: DEFAULT_COMPANION_GRACE,
            initial_mode: RuntimeMode::KeepAlive,
        }
    }
}

pub type SwitchHandler = Arc<dyn Fn(String) -> Result<(), String> + Send + Sync>;

struct RuntimeControl {
    mode: RuntimeMode,
    active_controllers: usize,
    next_gen: u64,
    grace_task: Option<AbortHandle>,
    upgrade_lease_until: Option<Instant>,
    lease_task: Option<AbortHandle>,
    quit_prepare_task: Option<AbortHandle>,
}

struct ServerState {
    home: PathBuf,
    instance_id: String,
    secret: [u8; 32],
    config: ControlServerConfig,
    daemon: watch::Sender<Option<Arc<Daemon>>>,
    logs: Mutex<Option<Logs>>,
    switch_handler: Mutex<Option<SwitchHandler>>,
    runtime: Mutex<RuntimeControl>,
}

impl ServerState {
    fn daemon(&self) -> Option<Arc<Daemon>> {
        self.daemon.borrow().clone()
    }

    fn authorize_desktop(&self, install_id: &str) -> Result<(), (ControlErrorCode, String)> {
        if self.config.origin != DaemonOrigin::DesktopManaged {
            return Err((ControlErrorCode::UnauthorizedOrigin, "daemon is not desktop-managed".into()));
        }
        if self.config.install_id.as_deref() != Some(install_id) {
            return Err((ControlErrorCode::UnauthorizedOrigin, "install_id does not match running instance".into()));
        }
        Ok(())
    }

    fn authorize_unbind(
        &self,
        allow_external: bool,
        install_id: Option<&str>,
    ) -> Result<(), (ControlErrorCode, String)> {
        match self.config.origin {
            DaemonOrigin::DesktopManaged => {
                if allow_external || self.config.install_id.as_deref() == install_id {
                    Ok(())
                } else {
                    Err((ControlErrorCode::UnauthorizedOrigin, "install_id does not match desktop-managed daemon".into()))
                }
            }
            DaemonOrigin::CliRun | DaemonOrigin::CliService | DaemonOrigin::Unknown => {
                if allow_external {
                    Ok(())
                } else {
                    Err((ControlErrorCode::UnauthorizedOrigin, "external daemon requires explicit unbind confirmation".into()))
                }
            }
        }
    }

    fn state_snapshot(&self) -> DaemonState {
        let daemon = self.daemon();
        let (phase, status, workload) = match &daemon {
            Some(d) => (ServerPhase::Ready, Some(d.status()), d.workload_summary()),
            None => (ServerPhase::Starting, None, WorkloadSummary::default()),
        };
        let mode = self.runtime.lock().unwrap().mode;
        DaemonState {
            phase,
            instance_id: self.instance_id.clone(),
            protocol: CONTROL_PROTOCOL_VERSION,
            version: crate::upgrade::CURRENT.into(),
            origin: self.config.origin,
            install_id: self.config.install_id.clone(),
            runtime_mode: mode,
            status,
            workload,
        }
    }

    fn cancel_timers(rt: &mut RuntimeControl) {
        rt.next_gen += 1;
        if let Some(h) = rt.grace_task.take() {
            h.abort();
        }
        if let Some(h) = rt.lease_task.take() {
            h.abort();
        }
        if let Some(h) = rt.quit_prepare_task.take() {
            h.abort();
        }
        rt.upgrade_lease_until = None;
    }

    fn schedule_grace_locked(self: &Arc<Self>, rt: &mut RuntimeControl) {
        if rt.mode != RuntimeMode::Companion || rt.active_controllers > 0 {
            return;
        }
        let now = Instant::now();
        if let Some(until) = rt.upgrade_lease_until
            && until > now
        {
            return;
        }
        rt.next_gen += 1;
        let my_gen = rt.next_gen;
        if let Some(prev) = rt.grace_task.take() {
            prev.abort();
        }
        let delay = self.config.companion_grace;
        let state = Arc::clone(self);
        let handle = tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            let should_shutdown = {
                let rt = state.runtime.lock().unwrap();
                rt.next_gen == my_gen
                    && rt.mode == RuntimeMode::Companion
                    && rt.active_controllers == 0
                    && rt.upgrade_lease_until.is_none_or(|u| Instant::now() >= u)
            };
            if should_shutdown && let Some(daemon) = state.daemon() {
                tracing::info!("companion mode controller grace expired; shutting down worker");
                daemon.shutdown_handle().request();
            }
        });
        rt.grace_task = Some(handle.abort_handle());
    }
}

pub struct ControlServer {
    state: Arc<ServerState>,
    accept_task: AbortHandle,
}

impl ControlServer {
    pub async fn bind(home: &Path, config: ControlServerConfig) -> anyhow::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let secret = auth::random_bytes_32()?;
        let instance_id = uuid::Uuid::new_v4().to_string();
        let started_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        let disc = DiscoveryFile {
            port,
            instance_id: instance_id.clone(),
            protocol: CONTROL_PROTOCOL_VERSION,
            version: crate::upgrade::CURRENT.into(),
            origin: config.origin,
            install_id: config.install_id.clone(),
            pid: std::process::id(),
            started_ms,
            secret_hex: auth::encode_hex(&secret),
        };
        write_discovery(home, &disc)?;

        let (daemon_tx, _rx) = watch::channel(None);
        let initial_mode = config.initial_mode;
        let state = Arc::new(ServerState {
            home: home.to_path_buf(),
            instance_id,
            secret,
            config,
            daemon: daemon_tx,
            logs: Mutex::new(None),
            switch_handler: Mutex::new(None),
            runtime: Mutex::new(RuntimeControl {
                mode: initial_mode,
                active_controllers: 0,
                next_gen: 0,
                grace_task: None,
                upgrade_lease_until: None,
                lease_task: None,
                quit_prepare_task: None,
            }),
        });

        let task_state = Arc::clone(&state);
        let accept_task = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _peer)) => {
                        let conn_state = Arc::clone(&task_state);
                        tokio::spawn(async move {
                            if let Err(e) = handle_connection(conn_state, stream).await {
                                tracing::debug!("control connection closed: {e:#}");
                            }
                        });
                    }
                    Err(e) => {
                        tracing::warn!("control listener accept error: {e:#}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        })
        .abort_handle();

        Ok(Self { state, accept_task })
    }

    pub fn instance_id(&self) -> &str {
        &self.state.instance_id
    }

    pub fn set_logs(&self, logs: Logs) {
        *self.state.logs.lock().unwrap() = Some(logs);
    }

    pub fn set_switch_handler(&self, handler: SwitchHandler) {
        *self.state.switch_handler.lock().unwrap() = Some(handler);
    }

    pub fn attach_daemon(&self, daemon: Arc<Daemon>) {
        let mut exited = daemon.subscribe_exit();
        self.state.daemon.send_replace(Some(daemon));
        let state = Arc::clone(&self.state);
        tokio::spawn(async move {
            let _ = exited.wait_for(|done| *done).await;
            remove_discovery_if_instance(&state.home, &state.instance_id);
            state.daemon.send_replace(None);
        });
    }
}

impl Drop for ControlServer {
    fn drop(&mut self) {
        self.accept_task.abort();
        let mut rt = self.state.runtime.lock().unwrap();
        ServerState::cancel_timers(&mut rt);
        remove_discovery_if_instance(&self.state.home, &self.state.instance_id);
    }
}

struct ControllerClaim {
    state: Arc<ServerState>,
}

impl Drop for ControllerClaim {
    fn drop(&mut self) {
        let mut rt = self.state.runtime.lock().unwrap();
        rt.active_controllers = rt.active_controllers.saturating_sub(1);
        self.state.schedule_grace_locked(&mut rt);
    }
}

async fn handle_connection(state: Arc<ServerState>, mut stream: TcpStream) -> anyhow::Result<()> {
    let meta = ServerHelloMeta {
        protocol: CONTROL_PROTOCOL_VERSION,
        version: crate::upgrade::CURRENT.into(),
        instance_id: state.instance_id.clone(),
        origin: state.config.origin,
        install_id: state.config.install_id.clone(),
    };
    let mut keys = tokio::time::timeout(Duration::from_secs(3), server_handshake(&mut stream, &state.secret, &meta))
        .await
        .map_err(|_| anyhow::anyhow!("control server handshake timed out"))??;
    loop {
        let req: ControlRequest = match read_json(&mut stream, &mut keys).await {
            Ok(req) => req,
            Err(crate::control::auth::AuthError::Io(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(());
            }
            Err(e) => return Err(e.into()),
        };
        if let ControlRequest::SubscribeStatus { install_id, claim_controller } = req {
            return handle_subscription(state, stream, keys, install_id, claim_controller).await;
        }
        let resp = dispatch(&state, req).await;
        write_json(&mut stream, &mut keys, &resp).await?;
    }
}

async fn handle_subscription(
    state: Arc<ServerState>,
    stream: TcpStream,
    mut keys: auth::SessionKeys,
    install_id: Option<String>,
    claim_controller: bool,
) -> anyhow::Result<()> {
    let (mut rd, mut wr) = stream.into_split();
    let _claim = if claim_controller {
        let Some(ref id) = install_id else {
            let err = ControlResponse::Error {
                code: ControlErrorCode::UnauthorizedOrigin,
                message: "install_id required to claim controller".into(),
            };
            let _ = write_json(&mut wr, &mut keys, &err).await;
            return Ok(());
        };
        if let Err((code, message)) = state.authorize_desktop(id) {
            let _ = write_json(&mut wr, &mut keys, &ControlResponse::Error { code, message }).await;
            return Ok(());
        }
        let mut rt = state.runtime.lock().unwrap();
        rt.active_controllers += 1;
        rt.next_gen += 1;
        if let Some(h) = rt.grace_task.take() {
            h.abort();
        }
        rt.upgrade_lease_until = None;
        if let Some(h) = rt.lease_task.take() {
            h.abort();
        }
        Some(ControllerClaim { state: Arc::clone(&state) })
    } else {
        None
    };

    let mut seq = 1u64;
    let mut daemon_rx = state.daemon.subscribe();
    let initial_daemon = daemon_rx.borrow_and_update().clone();
    let (initial_status, mut status_rx) = match initial_daemon {
        Some(d) => (Some(d.status()), Some(d.subscribe())),
        None => (None, None),
    };
    write_json(&mut wr, &mut keys, &ControlResponse::Subscribed { seq, status: initial_status }).await?;

    let mut eof_buf = [0u8; 16];
    loop {
        if let Some(rx) = status_rx.as_mut() {
            tokio::select! {
                eof = rd.read(&mut eof_buf) => match eof {
                    Ok(0) | Err(_) => return Ok(()),
                    Ok(_) => return Ok(()),
                },
                changed = rx.changed() => {
                    if changed.is_err() {
                        status_rx = None;
                        continue;
                    }
                    let next: Status = rx.borrow_and_update().clone();
                    seq += 1;
                    write_json(&mut wr, &mut keys, &ControlResponse::StatusEvent { seq, status: next }).await?;
                }
                changed = daemon_rx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                    let maybe = daemon_rx.borrow_and_update().clone();
                    match maybe {
                        Some(d) => {
                            let snap = d.status();
                            status_rx = Some(d.subscribe());
                            seq += 1;
                            write_json(&mut wr, &mut keys, &ControlResponse::StatusEvent { seq, status: snap }).await?;
                        }
                        None => {
                            status_rx = None;
                        }
                    }
                }
            }
        } else {
            tokio::select! {
                eof = rd.read(&mut eof_buf) => match eof {
                    Ok(0) | Err(_) => return Ok(()),
                    Ok(_) => return Ok(()),
                },
                changed = daemon_rx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                    let maybe = daemon_rx.borrow_and_update().clone();
                    if let Some(d) = maybe {
                        let snap = d.status();
                        status_rx = Some(d.subscribe());
                        seq += 1;
                        write_json(&mut wr, &mut keys, &ControlResponse::StatusEvent { seq, status: snap }).await?;
                    }
                }
            }
        }
    }
}

fn err(code: ControlErrorCode, message: impl Into<String>) -> ControlResponse {
    ControlResponse::Error { code, message: message.into() }
}

async fn dispatch(state: &Arc<ServerState>, req: ControlRequest) -> ControlResponse {
    match req {
        ControlRequest::Ping => ControlResponse::Pong,
        ControlRequest::GetState => ControlResponse::State(state.state_snapshot()),
        ControlRequest::SubscribeStatus { .. } => err(ControlErrorCode::InvalidState, "unreachable"),
        ControlRequest::ProcessSince { run_id, after, rev } => {
            let patch = state.daemon().and_then(|d| d.process_since(&run_id, after, rev));
            ControlResponse::ProcessSince { patch }
        }
        ControlRequest::Context { group_id, bot_id } => {
            let usage = state.daemon().and_then(|d| d.context(&group_id, &bot_id));
            ControlResponse::Context { usage }
        }
        ControlRequest::ReportAgents { agents } => {
            if let Some(d) = state.daemon() {
                d.set_agents(agents);
                ControlResponse::Ok
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::ReprobeAgent { kind } => {
            if let Some(d) = state.daemon() {
                d.reprobe(kind);
                ControlResponse::Ok
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::ReloadProviders => {
            if let Some(d) = state.daemon() {
                d.reload_providers().await;
                ControlResponse::Ok
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::ProvidersCmd { cmd } => {
            if let Some(d) = state.daemon() {
                ControlResponse::ProvidersResult(d.run_providers_cmd(cmd).await)
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::CcSwitchPreview => {
            if let Some(d) = state.daemon() {
                match tokio::task::spawn_blocking(move || d.ccswitch_preview()).await {
                    Ok(Ok(candidates)) => ControlResponse::CcSwitchPreview { candidates },
                    Ok(Err(e)) => err(ControlErrorCode::Failed, e),
                    Err(e) => err(ControlErrorCode::Failed, e.to_string()),
                }
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::CcSwitchApply { keys } => {
            if let Some(d) = state.daemon() {
                let d_bg = Arc::clone(&d);
                match tokio::task::spawn_blocking(move || d_bg.ccswitch_apply_local(keys)).await {
                    Ok(Ok((imported, view))) => {
                        d.reload_providers().await;
                        ControlResponse::CcSwitchApply { imported, view: Some(view) }
                    }
                    Ok(Err(e)) => err(ControlErrorCode::Failed, e),
                    Err(e) => err(ControlErrorCode::Failed, e.to_string()),
                }
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::SetAgentPath { kind, path } => {
            if let Some(d) = state.daemon() {
                match d.set_agent_path(kind, path).await {
                    Ok(()) => ControlResponse::Ok,
                    Err(e) => err(ControlErrorCode::Failed, e),
                }
            } else {
                err(ControlErrorCode::InvalidState, "daemon is still starting")
            }
        }
        ControlRequest::RecentLogs { level, limit, after } => {
            let live = state.logs.lock().unwrap().clone();
            let lines = match live {
                Some(logs) => logs.recent(level, limit, after),
                None => read_recent_ring_fallback(&state.home, level, limit, after),
            };
            ControlResponse::RecentLogs { lines }
        }
        ControlRequest::InspectRepoCache { path } => {
            match crate::workspace::worktree::inspect_cache(&state.home, &path).await {
                Ok(entry) => ControlResponse::RepoCacheEntry(entry),
                Err(e) => err(ControlErrorCode::Failed, e),
            }
        }
        ControlRequest::GcRepoCache { path } => {
            let Some(d) = state.daemon() else {
                return err(ControlErrorCode::InvalidState, "daemon is still starting");
            };
            let store = d.engine().store();
            match crate::workspace::worktree::gc_cache(&state.home, &store, &path).await {
                Ok(()) => ControlResponse::Ok,
                Err(e) => err(ControlErrorCode::Failed, e),
            }
        }
        ControlRequest::DeleteRepoCache { path, seen_unpushed, seen_stashes } => {
            let Some(d) = state.daemon() else {
                return err(ControlErrorCode::InvalidState, "daemon is still starting");
            };
            let fresh = match crate::workspace::worktree::inspect_cache(&state.home, &path).await {
                Ok(f) => f,
                Err(e) => return err(ControlErrorCode::Failed, e),
            };
            let new_branch = fresh.unpushed_branches.iter().any(|b| !seen_unpushed.contains(b));
            if new_branch || (fresh.has_stashes && !seen_stashes) {
                return err(ControlErrorCode::WorkloadChanged, t!("缓存中新增了未推送分支或暂存记录，请重新确认").to_string());
            }
            let store = d.engine().store();
            match crate::workspace::worktree::delete_cache(&state.home, &store, &path).await {
                Ok(()) => ControlResponse::Ok,
                Err(e) => err(ControlErrorCode::Failed, e),
            }
        }
        ControlRequest::SetRuntimeMode { install_id, mode } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            {
                let mut rt = state.runtime.lock().unwrap();
                rt.mode = mode;
                match mode {
                    RuntimeMode::KeepAlive => ServerState::cancel_timers(&mut rt),
                    RuntimeMode::Companion => state.schedule_grace_locked(&mut rt),
                }
            }
            if mode == RuntimeMode::KeepAlive
                && let Some(d) = state.daemon()
            {
                d.intake_gate().resume();
            }
            ControlResponse::Ok
        }
        ControlRequest::AcquireUpgradeLease { install_id, ttl_ms } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            let bounded = ttl_ms.min(MAX_UPGRADE_LEASE_MS);
            let mut rt = state.runtime.lock().unwrap();
            rt.next_gen += 1;
            let my_gen = rt.next_gen;
            if let Some(h) = rt.grace_task.take() {
                h.abort();
            }
            if let Some(h) = rt.lease_task.take() {
                h.abort();
            }
            let dur = Duration::from_millis(bounded);
            rt.upgrade_lease_until = Some(Instant::now() + dur);
            let lease_state = Arc::clone(state);
            let handle = tokio::spawn(async move {
                tokio::time::sleep(dur).await;
                let should_shutdown = {
                    let rt = lease_state.runtime.lock().unwrap();
                    rt.next_gen == my_gen
                        && rt.mode == RuntimeMode::Companion
                        && rt.active_controllers == 0
                };
                if should_shutdown && let Some(d) = lease_state.daemon() {
                    tracing::info!("companion upgrade lease expired without controller reattach; shutting down");
                    d.shutdown_handle().request();
                }
            });
            rt.lease_task = Some(handle.abort_handle());
            ControlResponse::Ok
        }
        ControlRequest::CancelUpgradeLease { install_id } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            let mut rt = state.runtime.lock().unwrap();
            rt.upgrade_lease_until = None;
            if let Some(h) = rt.lease_task.take() {
                h.abort();
            }
            state.schedule_grace_locked(&mut rt);
            ControlResponse::Ok
        }
        ControlRequest::PrepareCompanionQuit { install_id } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            let Some(d) = state.daemon() else {
                return err(ControlErrorCode::InvalidState, "daemon is still starting");
            };
            d.intake_gate().pause();
            {
                let mut rt = state.runtime.lock().unwrap();
                if let Some(h) = rt.quit_prepare_task.take() {
                    h.abort();
                }
                let timeout_state = Arc::clone(state);
                let handle = tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    if let Some(daemon) = timeout_state.daemon() {
                        tracing::info!("companion prepare-quit timed out; resuming run intake");
                        daemon.intake_gate().resume();
                    }
                });
                rt.quit_prepare_task = Some(handle.abort_handle());
            }
            ControlResponse::PreparedQuit {
                instance_id: state.instance_id.clone(),
                workload: d.workload_summary(),
            }
        }
        ControlRequest::CancelCompanionQuit { install_id } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            {
                let mut rt = state.runtime.lock().unwrap();
                if let Some(h) = rt.quit_prepare_task.take() {
                    h.abort();
                }
            }
            if let Some(d) = state.daemon() {
                d.intake_gate().resume();
            }
            ControlResponse::Ok
        }
        ControlRequest::ConfirmCompanionQuit { install_id, instance_id, force_if_busy, seen_workload } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            if instance_id != state.instance_id {
                return err(ControlErrorCode::WrongInstance, "daemon instance changed");
            }
            let Some(d) = state.daemon() else {
                return err(ControlErrorCode::InvalidState, "daemon already exited");
            };
            let w = d.workload_summary();
            if !force_if_busy && !w.is_idle() {
                d.intake_gate().resume();
                return err(ControlErrorCode::WorkloadChanged, serde_json::to_string(&w).unwrap_or_default());
            }
            if let Some(seen) = seen_workload
                && (w.runs > seen.runs
                    || w.terminals > seen.terminals
                    || w.services > seen.services
                    || w.previews > seen.previews)
            {
                return err(ControlErrorCode::WorkloadChanged, serde_json::to_string(&w).unwrap_or_default());
            }
            {
                let mut rt = state.runtime.lock().unwrap();
                ServerState::cancel_timers(&mut rt);
            }
            d.shutdown_handle().request();
            ControlResponse::Ok
        }
        ControlRequest::RequestVersionSwitch { install_id, target_version } => {
            if let Err((code, msg)) = state.authorize_desktop(&install_id) {
                return err(code, msg);
            }
            let handler = state.switch_handler.lock().unwrap().clone();
            match handler {
                Some(h) => match h(target_version) {
                    Ok(()) => ControlResponse::Ok,
                    Err(e) => err(ControlErrorCode::Failed, e),
                },
                None => err(ControlErrorCode::InvalidState, "version switching not supported by this daemon"),
            }
        }
        ControlRequest::ShutdownForUnbind { allow_external, install_id } => {
            if let Err((code, msg)) = state.authorize_unbind(allow_external, install_id.as_deref()) {
                return err(code, msg);
            }
            {
                let mut rt = state.runtime.lock().unwrap();
                ServerState::cancel_timers(&mut rt);
            }
            if let Some(d) = state.daemon() {
                d.intake_gate().pause();
                d.shutdown_handle().request();
            } else {
                remove_discovery_if_instance(&state.home, &state.instance_id);
            }
            ControlResponse::Ok
        }
    }
}
