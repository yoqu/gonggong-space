//! Authenticated loopback control IPC client used by the desktop app, supervisor, and CLI.

use crate::ccswitch::CandidateView;
use crate::control::auth::{
    AuthError, ServerHelloMeta, SessionKeys, client_handshake, default_client_protocol, decode_hex_32, read_json,
    write_json,
};
use crate::control::{
    ControlErrorCode, ControlRequest, ControlResponse, DaemonState, DiscoveryError, RuntimeMode, read_discovery,
};
use crate::lock::Lock;
use crate::logs::{LogLevel, RingLine};
use crate::protocol::{AgentKind, AgentState, ContextUsage, ProvidersCmd, ProvidersResult};
use crate::providers::StoreView;
use crate::status::{ProcessPatch, Status, WorkloadSummary};
use crate::workspace::worktree::CacheEntry;
use std::fmt;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::net::TcpStream;

const IO_TIMEOUT: Duration = Duration::from_secs(3);
const LONG_IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error)]
pub enum ConnectError {
    #[error("control server is not running")]
    NotRunning,
    #[error("daemon lock is held while control server is starting or unreachable: {0}")]
    StartingOrUnreachable(String),
    #[error("incompatible control protocol: client={client}, server={server}")]
    IncompatibleProtocol { client: u32, server: u32 },
    #[error("unsafe control discovery permissions: {0}")]
    PermissionUnsafe(String),
}

#[derive(Debug, thiserror::Error)]
pub enum RpcError {
    #[error("{message}")]
    Remote { code: ControlErrorCode, message: String },
    #[error("control IPC transport error: {0}")]
    Transport(String),
    #[error("control connection closed")]
    Disconnected,
}

impl RpcError {
    pub fn code(&self) -> Option<ControlErrorCode> {
        match self {
            RpcError::Remote { code, .. } => Some(*code),
            _ => None,
        }
    }
}

pub struct ControlClient {
    stream: TcpStream,
    keys: SessionKeys,
    meta: ServerHelloMeta,
}

impl fmt::Debug for ControlClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ControlClient").field("meta", &self.meta).finish_non_exhaustive()
    }
}

pub struct StatusSubscription {
    stream: TcpStream,
    keys: SessionKeys,
    initial_seq: u64,
    initial_status: Option<Status>,
    initial_workload: WorkloadSummary,
}

impl fmt::Debug for StatusSubscription {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StatusSubscription").field("initial_seq", &self.initial_seq).finish_non_exhaustive()
    }
}

impl StatusSubscription {
    pub fn initial(&self) -> (u64, Option<Status>) {
        (self.initial_seq, self.initial_status.clone())
    }

    pub fn initial_workload(&self) -> WorkloadSummary {
        self.initial_workload.clone()
    }

    pub async fn next(&mut self) -> Option<Result<(u64, Status), RpcError>> {
        self.next_with_workload().await.map(|r| r.map(|(seq, status, _)| (seq, status)))
    }

    pub async fn next_with_workload(&mut self) -> Option<Result<(u64, Status, WorkloadSummary), RpcError>> {
        match read_json::<_, ControlResponse>(&mut self.stream, &mut self.keys).await {
            Ok(ControlResponse::StatusEvent { seq, status, workload }) => Some(Ok((seq, status, workload))),
            Ok(ControlResponse::Error { code, message }) => Some(Err(RpcError::Remote { code, message })),
            Ok(other) => Some(Err(RpcError::Transport(format!("unexpected subscription frame: {other:?}")))),
            Err(AuthError::Io(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => None,
            Err(e) => Some(Err(RpcError::Transport(e.to_string()))),
        }
    }
}

fn lock_is_held(home: &Path) -> bool {
    if !home.join("daemon.lock").exists() {
        return false;
    }
    for attempt in 0..8 {
        if Lock::acquire(home).is_ok() {
            return false;
        }
        if attempt < 7 {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    true
}

#[derive(Debug, Clone)]
pub struct PreparedQuit {
    pub instance_id: String,
    pub workload: WorkloadSummary,
    pub prepare_token: String,
}

impl ControlClient {
    pub async fn connect(home: &Path) -> Result<Self, ConnectError> {
        let disc = match read_discovery(home) {
            Ok(d) => d,
            Err(DiscoveryError::NotFound) => {
                return if lock_is_held(home) {
                    Err(ConnectError::StartingOrUnreachable("discovery file not written yet".into()))
                } else {
                    Err(ConnectError::NotRunning)
                };
            }
            Err(DiscoveryError::PermissionUnsafe(msg)) => return Err(ConnectError::PermissionUnsafe(msg)),
            Err(DiscoveryError::Invalid(msg)) => {
                return if lock_is_held(home) {
                    Err(ConnectError::StartingOrUnreachable(msg))
                } else {
                    Err(ConnectError::NotRunning)
                };
            }
            Err(DiscoveryError::Io(e)) => {
                return if lock_is_held(home) {
                    Err(ConnectError::StartingOrUnreachable(e.to_string()))
                } else {
                    Err(ConnectError::NotRunning)
                };
            }
        };

        let secret = decode_hex_32(&disc.secret_hex).map_err(|e| {
            if lock_is_held(home) {
                ConnectError::StartingOrUnreachable(e.to_string())
            } else {
                ConnectError::NotRunning
            }
        })?;
        let addr = SocketAddr::from(([127, 0, 0, 1], disc.port));
        let fut = async {
            let mut stream = TcpStream::connect(addr).await.map_err(|e| {
                if lock_is_held(home) {
                    ConnectError::StartingOrUnreachable(e.to_string())
                } else {
                    ConnectError::NotRunning
                }
            })?;
            let (keys, meta) =
                client_handshake(&mut stream, &secret, Some(&disc.instance_id), default_client_protocol())
                    .await
                    .map_err(|e| match e {
                        AuthError::IncompatibleProtocol { client, server } => {
                            ConnectError::IncompatibleProtocol { client, server }
                        }
                        other => {
                            if lock_is_held(home) {
                                ConnectError::StartingOrUnreachable(other.to_string())
                            } else {
                                ConnectError::NotRunning
                            }
                        }
                    })?;
            Ok(ControlClient { stream, keys, meta })
        };
        match tokio::time::timeout(IO_TIMEOUT, fut).await {
            Ok(res) => res,
            Err(_) => {
                if lock_is_held(home) {
                    Err(ConnectError::StartingOrUnreachable("control handshake timed out".into()))
                } else {
                    Err(ConnectError::NotRunning)
                }
            }
        }
    }

    pub fn server_meta(&self) -> &ServerHelloMeta {
        &self.meta
    }

    async fn call_with_timeout(&mut self, req: ControlRequest, timeout: Duration) -> Result<ControlResponse, RpcError> {
        tokio::time::timeout(timeout, async {
            write_json(&mut self.stream, &mut self.keys, &req)
                .await
                .map_err(|e| RpcError::Transport(e.to_string()))?;
            read_json::<_, ControlResponse>(&mut self.stream, &mut self.keys)
                .await
                .map_err(|e| RpcError::Transport(e.to_string()))
        })
        .await
        .map_err(|_| RpcError::Transport("control request timed out".into()))?
    }

    async fn call(&mut self, req: ControlRequest) -> Result<ControlResponse, RpcError> {
        self.call_with_timeout(req, IO_TIMEOUT).await
    }

    async fn expect_ok(&mut self, req: ControlRequest) -> Result<(), RpcError> {
        match self.call(req).await? {
            ControlResponse::Ok => Ok(()),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn ping(&mut self) -> Result<(), RpcError> {
        match self.call(ControlRequest::Ping).await? {
            ControlResponse::Pong => Ok(()),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn get_state(&mut self) -> Result<DaemonState, RpcError> {
        match self.call(ControlRequest::GetState).await? {
            ControlResponse::State(s) => Ok(s),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn subscribe_status(
        mut self,
        install_id: Option<String>,
        claim_controller: bool,
        controller_id: Option<String>,
    ) -> Result<StatusSubscription, RpcError> {
        let req = ControlRequest::SubscribeStatus { install_id, claim_controller, controller_id };
        let resp = self.call(req).await?;
        match resp {
            ControlResponse::Subscribed { seq, status, workload } => Ok(StatusSubscription {
                stream: self.stream,
                keys: self.keys,
                initial_seq: seq,
                initial_status: status,
                initial_workload: workload,
            }),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn process_since(
        &mut self,
        run_id: &str,
        after: Option<u64>,
        rev: Option<u64>,
    ) -> Result<Option<ProcessPatch>, RpcError> {
        match self.call(ControlRequest::ProcessSince { run_id: run_id.to_string(), after, rev }).await? {
            ControlResponse::ProcessSince { patch } => Ok(patch),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn context(&mut self, group_id: &str, bot_id: &str) -> Result<Option<ContextUsage>, RpcError> {
        match self
            .call(ControlRequest::Context { group_id: group_id.to_string(), bot_id: bot_id.to_string() })
            .await?
        {
            ControlResponse::Context { usage } => Ok(usage),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn report_agents(&mut self, agents: Vec<AgentState>) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ReportAgents { agents }).await
    }

    pub async fn reprobe_agent(&mut self, kind: AgentKind) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ReprobeAgent { kind }).await
    }

    pub async fn reload_providers(&mut self) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ReloadProviders).await
    }

    pub async fn providers_cmd(&mut self, cmd: ProvidersCmd) -> Result<ProvidersResult, RpcError> {
        match self.call_with_timeout(ControlRequest::ProvidersCmd { cmd }, LONG_IO_TIMEOUT).await? {
            ControlResponse::ProvidersResult(r) => Ok(r),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn ccswitch_preview(&mut self) -> Result<Vec<CandidateView>, RpcError> {
        match self.call_with_timeout(ControlRequest::CcSwitchPreview, LONG_IO_TIMEOUT).await? {
            ControlResponse::CcSwitchPreview { candidates } => Ok(candidates),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn ccswitch_apply(&mut self, keys: Vec<String>) -> Result<(Vec<String>, Option<StoreView>), RpcError> {
        match self.call_with_timeout(ControlRequest::CcSwitchApply { keys }, LONG_IO_TIMEOUT).await? {
            ControlResponse::CcSwitchApply { imported, view } => Ok((imported, view)),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn set_agent_path(&mut self, kind: AgentKind, path: Option<PathBuf>) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::SetAgentPath { kind, path }).await
    }

    pub async fn recent_logs(
        &mut self,
        level: LogLevel,
        limit: usize,
        after: Option<u64>,
    ) -> Result<Vec<RingLine>, RpcError> {
        match self.call(ControlRequest::RecentLogs { level, limit, after }).await? {
            ControlResponse::RecentLogs { lines } => Ok(lines),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn inspect_repo_cache(&mut self, path: PathBuf) -> Result<CacheEntry, RpcError> {
        match self.call_with_timeout(ControlRequest::InspectRepoCache { path }, LONG_IO_TIMEOUT).await? {
            ControlResponse::RepoCacheEntry(entry) => Ok(entry),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn gc_repo_cache(&mut self, path: PathBuf) -> Result<(), RpcError> {
        match self.call_with_timeout(ControlRequest::GcRepoCache { path }, LONG_IO_TIMEOUT).await? {
            ControlResponse::Ok => Ok(()),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn delete_repo_cache(
        &mut self,
        path: PathBuf,
        seen_unpushed: Vec<String>,
        seen_stashes: bool,
    ) -> Result<(), RpcError> {
        match self
            .call_with_timeout(ControlRequest::DeleteRepoCache { path, seen_unpushed, seen_stashes }, LONG_IO_TIMEOUT)
            .await?
        {
            ControlResponse::Ok => Ok(()),
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn set_runtime_mode(&mut self, install_id: String, mode: RuntimeMode) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::SetRuntimeMode { install_id, mode }).await
    }

    pub async fn acquire_upgrade_lease(
        &mut self,
        install_id: String,
        ttl_ms: u64,
        controller_id: Option<String>,
        require_idle: bool,
    ) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::AcquireUpgradeLease { install_id, ttl_ms, controller_id, require_idle }).await
    }

    pub async fn cancel_upgrade_lease(&mut self, install_id: String) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::CancelUpgradeLease { install_id }).await
    }

    pub async fn prepare_companion_quit(&mut self, install_id: String) -> Result<PreparedQuit, RpcError> {
        match self.call(ControlRequest::PrepareCompanionQuit { install_id }).await? {
            ControlResponse::PreparedQuit { instance_id, workload, prepare_token } => {
                Ok(PreparedQuit { instance_id, workload, prepare_token })
            }
            ControlResponse::Error { code, message } => Err(RpcError::Remote { code, message }),
            other => Err(RpcError::Transport(format!("unexpected response: {other:?}"))),
        }
    }

    pub async fn cancel_companion_quit(&mut self, install_id: String) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::CancelCompanionQuit { install_id }).await
    }

    pub async fn confirm_companion_quit(
        &mut self,
        install_id: String,
        instance_id: String,
        prepare_token: Option<String>,
        force_if_busy: bool,
        seen_workload: Option<WorkloadSummary>,
    ) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ConfirmCompanionQuit {
            install_id,
            instance_id,
            prepare_token,
            force_if_busy,
            seen_workload,
        })
        .await
    }

    pub async fn request_version_switch(&mut self, install_id: String, target_version: String) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::RequestVersionSwitch { install_id, target_version }).await
    }

    pub async fn approve_candidate(
        &mut self,
        install_id: String,
        expected_version: String,
    ) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ApproveCandidate { install_id, expected_version }).await
    }

    pub async fn shutdown_for_unbind(
        &mut self,
        allow_external: bool,
        install_id: Option<String>,
    ) -> Result<(), RpcError> {
        self.shutdown_for_unbind_checked(allow_external, install_id, false, None).await
    }

    pub async fn shutdown_for_unbind_checked(
        &mut self,
        allow_external: bool,
        install_id: Option<String>,
        require_idle: bool,
        expected_instance_id: Option<String>,
    ) -> Result<(), RpcError> {
        self.shutdown_for_unbind_expected(allow_external, install_id, require_idle, expected_instance_id, None)
            .await
    }

    pub async fn shutdown_for_unbind_expected(
        &mut self,
        allow_external: bool,
        install_id: Option<String>,
        require_idle: bool,
        expected_instance_id: Option<String>,
        expected_origin: Option<crate::control::DaemonOrigin>,
    ) -> Result<(), RpcError> {
        self.expect_ok(ControlRequest::ShutdownForUnbind {
            allow_external,
            install_id,
            require_idle,
            expected_instance_id,
            expected_origin,
        })
        .await
    }
}
