//! Watchdog supervisor (`gg supervise`) and uninstall cleanup (`gg desktop-uninstall-cleanup`).

use crate::config::{Config, LastFatal, Settings, file_lock};
use crate::control::client::{ControlClient, RpcError};
use crate::control::{ControlErrorCode, DaemonOrigin, ServerPhase};
use crate::desktop_autostart::{DesktopSpec, apply_headless_autostart};
use crate::desktop_bin::{
    self, HandoffTarget, SwitchStage, active_binary, is_version_committed, is_version_disallowed, load_state,
    prepare_candidate_exec, quarantine_and_rollback, take_handoff,
};
use crate::lock::Lock;
use crate::protocol::RejectReason;
use crate::{revoke, t};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const EXIT_LOCK_HELD: i32 = 10;
pub const EXIT_VERSION_SWITCH: i32 = 75;
pub const EXIT_PROTOCOL_REJECTED: i32 = 12;
pub const EXIT_AUTH_REJECTED: i32 = 13;
pub const UNINSTALL_BUSY_EXIT: i32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnbindIntent {
    pub requested_at_ms: u64,
    pub allow_external: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_token_hash: Option<String>,
}

impl UnbindIntent {
    pub fn path(home: &Path) -> PathBuf {
        home.join("unbind-intent.json")
    }

    pub fn exists(home: &Path) -> bool {
        Self::path(home).exists()
    }

    pub fn load(home: &Path) -> Result<Option<Self>> {
        match std::fs::read_to_string(Self::path(home)) {
            Ok(s) => Ok(Some(serde_json::from_str(&s)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn write(home: &Path, allow_external: bool) -> Result<()> {
        Self::write_for_token(home, allow_external, None)
    }

    pub fn write_for_token(home: &Path, allow_external: bool, target_token_hash: Option<String>) -> Result<()> {
        std::fs::create_dir_all(home)?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let p = Self::path(home);
        let tmp = home.join(format!("unbind-intent.{}.tmp", std::process::id()));
        std::fs::write(
            &tmp,
            serde_json::to_vec_pretty(&Self { requested_at_ms: now, allow_external, target_token_hash })?,
        )?;
        std::fs::rename(&tmp, &p)?;
        Ok(())
    }

    pub fn clear(home: &Path) {
        let _ = std::fs::remove_file(Self::path(home));
    }

    /// Completes a deferred wipe only after acquiring `bind.lock` -> `daemon.lock`, confirming `unbind-intent.json`
    /// is present and the binding is either genuinely absent (`Ok(None)`) or matches `target_token_hash`.
    pub fn sweep_if_unbound(home: &Path) {
        if !Self::exists(home) {
            return;
        }
        let Ok(_bind) = crate::config::bind_lock(home) else {
            return;
        };
        let Ok(_lock) = Lock::acquire(home) else {
            return;
        };
        if !revoke::UncleanShutdown::settle_under_lock(home, &_lock) {
            tracing::info!("deferring unbind workspace sweep until previous unclean daemon process exits");
            return;
        }
        let Ok(Some(intent)) = Self::load(home) else {
            return;
        };
        match Config::load_from(home) {
            Ok(None) => {
                crate::hosted::Services::new(home).sweep_orphans(&_lock);
                revoke::wipe(home);
                let _ = LastFatal::clear(home);
                Self::clear(home);
            }
            Ok(Some(cfg)) => {
                let current_hash = crate::config::token_hash(&cfg.token);
                if intent.target_token_hash.as_deref() == Some(current_hash.as_str()) {
                    let _ = Config::remove_from(home);
                    crate::hosted::Services::new(home).sweep_orphans(&_lock);
                    revoke::wipe(home);
                    let _ = LastFatal::clear(home);
                } else {
                    tracing::info!("preserving bound home: ignoring stale unbind-intent for another binding");
                }
                Self::clear(home);
            }
            Err(e) => {
                tracing::warn!("preserving home despite unbind-intent because config.json could not be read: {e:#}");
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupervisorPaused {
    pub failures: usize,
    pub last_exit_code: i32,
    pub paused_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

impl SupervisorPaused {
    pub fn load(home: &Path) -> Option<Self> {
        let text = std::fs::read_to_string(paused_path(home)).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn clear(home: &Path) {
        let _ = std::fs::remove_file(paused_path(home));
    }

    pub fn is_active_for(&self, active_version: Option<&str>) -> bool {
        match (&self.version, active_version) {
            (Some(paused_v), Some(cur_v)) => paused_v == cur_v,
            _ => true,
        }
    }

    pub fn active(home: &Path) -> Option<Self> {
        let paused = Self::load(home)?;
        let active_ver = active_binary(home).map(|(v, _)| v).unwrap_or_else(|| crate::upgrade::CURRENT.into());
        paused.is_active_for(Some(&active_ver)).then_some(paused)
    }
}

pub fn paused_path(home: &Path) -> PathBuf {
    home.join("supervisor-paused.json")
}

#[derive(Debug, Clone)]
pub struct SuperviseConfig {
    pub home: PathBuf,
    pub install_id: String,
    pub desktop_exe: Option<PathBuf>,
    pub worker_bin_override: Option<(String, PathBuf)>,
    pub adapter_cmd: Option<String>,
    pub backoffs: Vec<Duration>,
    pub circuit_window: Duration,
    pub max_failures: usize,
    pub candidate_timeout: Duration,
    pub lock_release_timeout: Duration,
    pub no_agent_probe: bool,
}

impl SuperviseConfig {
    pub fn for_home(home: PathBuf, install_id: String) -> Self {
        Self {
            home,
            install_id,
            desktop_exe: None,
            worker_bin_override: None,
            adapter_cmd: std::env::var("GONGGONG_ADAPTER_CMD").ok(),
            backoffs: vec![Duration::from_secs(2), Duration::from_secs(5), Duration::from_secs(30)],
            circuit_window: Duration::from_secs(300),
            max_failures: 5,
            candidate_timeout: Duration::from_secs(15),
            lock_release_timeout: Duration::from_secs(6),
            no_agent_probe: crate::daemon::agent_probe_disabled(),
        }
    }
}

pub fn acquire_supervisor_lock(home: &Path) -> Result<Option<std::fs::File>> {
    std::fs::create_dir_all(home)?;
    let lock_file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(home.join("supervisor.lock"))?;
    if lock_file.try_lock().is_err() {
        return Ok(None);
    }
    Ok(Some(lock_file))
}

pub async fn run_supervisor(cfg: SuperviseConfig) -> Result<i32> {
    let Some(lock_file) = acquire_supervisor_lock(&cfg.home)? else {
        // Another supervisor is already managing this home.
        return Ok(0);
    };
    run_supervisor_with_lock(cfg, lock_file).await
}

pub async fn run_supervisor_with_lock(cfg: SuperviseConfig, _lock_file: std::fs::File) -> Result<i32> {
    let stop_flag = Arc::new(AtomicBool::new(false));
    #[cfg(unix)]
    {
        let f = Arc::clone(&stop_flag);
        tokio::spawn(async move {
            use tokio::signal::unix::{SignalKind, signal};
            if let Ok(mut term) = signal(SignalKind::terminate()) {
                tokio::select! {
                    _ = term.recv() => {},
                    _ = tokio::signal::ctrl_c() => {},
                }
                f.store(true, Ordering::Release);
            }
        });
    }

    let mut failure_times: Vec<Instant> = Vec::new();
    let mut pending_handoff: Option<HandoffTarget> = take_handoff(&cfg.home);
    if let Some(paused) = SupervisorPaused::load(&cfg.home) {
        let target_ver = pending_handoff
            .as_ref()
            .map(|h| h.target_version.clone())
            .or_else(|| resolve_worker_bin(&cfg).map(|(v, _)| v));
        if paused.is_active_for(target_ver.as_deref()) {
            tracing::warn!(
                failures = paused.failures,
                last_exit_code = paused.last_exit_code,
                version = ?paused.version,
                "supervisor circuit breaker active; refusing auto-restart"
            );
            return Ok(paused.last_exit_code);
        }
        SupervisorPaused::clear(&cfg.home);
    }

    loop {
        if stop_flag.load(Ordering::Acquire)
            || UnbindIntent::exists(&cfg.home)
            || Config::load_from(&cfg.home).ok().flatten().is_none()
        {
            return Ok(0);
        }
        if let Some(ref exe) = cfg.desktop_exe
            && !exe.exists()
        {
            tracing::warn!("desktop executable {} disappeared; supervisor stopping", exe.display());
            return Ok(0);
        }
        if let Ok(Some(fatal)) = LastFatal::load(&cfg.home) {
            tracing::info!(reason = ?fatal.reason, "last-fatal present; supervisor stopping");
            return Ok(0);
        }

        let (version, bin, is_candidate, candidate_protocol_reject) = if let Some(handoff) = pending_handoff.take() {
            match prepare_candidate_exec(&cfg.home, &handoff.target_version) {
                Ok(p) => (handoff.target_version, p, true, handoff.protocol_reject),
                Err(e) => {
                    tracing::warn!("candidate binary verification failed for {}: {e:#}", handoff.target_version);
                    let fallback = quarantine_and_rollback(&cfg.home, &handoff.target_version)?;
                    if fallback.is_none() && (handoff.protocol_reject || has_protocol_rejects(&cfg.home)) {
                        return Ok(write_protocol_reject_fatal(&cfg, &handoff.target_version));
                    }
                    continue;
                }
            }
        } else {
            let Some((v, p)) = resolve_worker_bin(&cfg) else {
                return Ok(finish_no_worker_bin(&cfg, false, crate::upgrade::CURRENT));
            };
            (v, p, false, false)
        };
        let mode = if Settings::load(&cfg.home).is_ok_and(|s| !s.keep_alive_on_quit) {
            "companion"
        } else {
            "persistent"
        };

        let mut cmd = Command::new(&bin);
        cmd.args(["run", "--origin", "desktop", "--install-id", &cfg.install_id, "--mode", mode]);
        if is_candidate {
            cmd.arg("--candidate-verify");
        }
        cmd.env("GONGGONG_HOME", &cfg.home)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(ref adapter) = cfg.adapter_cmd {
            cmd.env("GONGGONG_ADAPTER_CMD", adapter);
        }
        if cfg.no_agent_probe {
            cmd.env("GONGGONG_NO_AGENT_PROBE", "1");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                tracing::error!("failed to spawn worker {}: {e}", bin.display());
                if is_candidate {
                    let fallback = quarantine_and_rollback(&cfg.home, &version)?;
                    pending_handoff = None;
                    if fallback.is_none() && (candidate_protocol_reject || has_protocol_rejects(&cfg.home)) {
                        return Ok(write_protocol_reject_fatal(&cfg, &version));
                    }
                    continue;
                }
                return Ok(1);
            }
        };

        let early_exit = if is_candidate {
            match wait_candidate_ipc(&cfg.home, &cfg.install_id, &version, &mut child, cfg.candidate_timeout).await {
                CandidateWait::Verified => None,
                CandidateWait::Exited(code) => Some(code),
                CandidateWait::Mismatch(reason) => {
                    tracing::warn!("candidate verification rejected identity for {version}: {reason}");
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    if let Ok(Some(status)) = child.try_wait() {
                        Some(status.code().unwrap_or(1))
                    } else {
                        let _ = child.kill();
                        let _ = child.wait();
                        wait_lock_release(&cfg.home, cfg.lock_release_timeout).await;
                        let fallback = quarantine_and_rollback(&cfg.home, &version)?;
                        pending_handoff = None;
                        if fallback.is_none() && (candidate_protocol_reject || has_protocol_rejects(&cfg.home)) {
                            return Ok(write_protocol_reject_fatal(&cfg, &version));
                        }
                        continue;
                    }
                }
                CandidateWait::TimedOut => {
                    let _ = child.kill();
                    let _ = child.wait();
                    wait_lock_release(&cfg.home, cfg.lock_release_timeout).await;
                    let fallback = quarantine_and_rollback(&cfg.home, &version)?;
                    pending_handoff = None;
                    if fallback.is_none() && (candidate_protocol_reject || has_protocol_rejects(&cfg.home)) {
                        return Ok(write_protocol_reject_fatal(&cfg, &version));
                    }
                    continue;
                }
            }
        } else {
            None
        };

        let code = match early_exit {
            Some(c) => c,
            None => wait_child(&mut child).await?,
        };

        if code == EXIT_VERSION_SWITCH
            && let Some(handoff) = take_handoff(&cfg.home)
        {
            wait_lock_release(&cfg.home, cfg.lock_release_timeout).await;
            pending_handoff = Some(handoff);
            continue;
        }
        if is_candidate
            && !is_version_committed(&cfg.home, &version)
            && !matches!(code, 0 | EXIT_LOCK_HELD | EXIT_AUTH_REJECTED)
        {
            wait_lock_release(&cfg.home, cfg.lock_release_timeout).await;
            if code == EXIT_PROTOCOL_REJECTED {
                let _ = desktop_bin::record_protocol_rejected(&cfg.home, &version);
            }
            let fallback = quarantine_and_rollback(&cfg.home, &version)?;
            pending_handoff = None;
            if fallback.is_none()
                && (code == EXIT_PROTOCOL_REJECTED || candidate_protocol_reject || has_protocol_rejects(&cfg.home))
            {
                return Ok(write_protocol_reject_fatal(&cfg, &version));
            }
            let _ = LastFatal::clear(&cfg.home);
            continue;
        }
        pending_handoff = None;

        if matches!(code, 0 | EXIT_LOCK_HELD | EXIT_PROTOCOL_REJECTED | EXIT_AUTH_REJECTED) {
            return Ok(code);
        }

        // Non-zero crash before commit verification completed: roll back unverified candidate.
        if let Ok(state) = load_state(&cfg.home)
            && state.stage == Some(SwitchStage::Verifying)
            && let Some(cand) = state.candidate_version
        {
            let fallback = quarantine_and_rollback(&cfg.home, &cand)?;
            if fallback.is_none() && has_protocol_rejects(&cfg.home) {
                return Ok(write_protocol_reject_fatal(&cfg, &cand));
            }
            continue;
        }

        let now = Instant::now();
        failure_times.retain(|t| now.saturating_duration_since(*t) <= cfg.circuit_window);
        failure_times.push(now);
        if failure_times.len() >= cfg.max_failures {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            let _ = std::fs::write(
                paused_path(&cfg.home),
                serde_json::to_vec_pretty(&SupervisorPaused {
                    failures: failure_times.len(),
                    last_exit_code: code,
                    paused_at_ms: now_ms,
                    version: Some(version),
                })?,
            );
            return Ok(code);
        }

        let idx = (failure_times.len() - 1).min(cfg.backoffs.len().saturating_sub(1));
        let delay = cfg.backoffs[idx];
        tokio::time::sleep(delay).await;
    }
}

fn has_protocol_rejects(home: &Path) -> bool {
    load_state(home).is_ok_and(|s| !s.protocol_rejected_versions.is_empty())
}

fn write_protocol_reject_fatal(cfg: &SuperviseConfig, version: &str) -> i32 {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let server = Config::load_from(&cfg.home).ok().flatten().map(|c| c.server).unwrap_or_default();
    let _ = LastFatal {
        reason: RejectReason::Protocol,
        message: t!("协议不兼容，升级后的后台客户端启动失败且无可用兼容版本").to_string(),
        server,
        version: version.to_string(),
        at_ms: now_ms,
        wiped: vec![],
    }
    .save(&cfg.home);
    EXIT_PROTOCOL_REJECTED
}

fn finish_no_worker_bin(cfg: &SuperviseConfig, protocol_reject: bool, version: &str) -> i32 {
    if protocol_reject || has_protocol_rejects(&cfg.home) {
        return write_protocol_reject_fatal(cfg, version);
    }
    1
}

fn resolve_worker_bin(cfg: &SuperviseConfig) -> Option<(String, PathBuf)> {
    if let Some(pair) = active_binary(&cfg.home) {
        return Some(pair);
    }
    if let Some(pair) = &cfg.worker_bin_override {
        return (!is_version_disallowed(&cfg.home, &pair.0).unwrap_or(true)).then(|| pair.clone());
    }
    if let Some(p) = std::env::var_os("GONGGONG_GG_BIN").map(PathBuf::from)
        && p.is_file()
        && !desktop_bin::is_stub_binary(&p)
        && !is_version_disallowed(&cfg.home, crate::upgrade::CURRENT).unwrap_or(true)
    {
        return Some((crate::upgrade::CURRENT.into(), p));
    }
    if let Ok(exe) = std::env::current_exe()
        && !is_version_disallowed(&cfg.home, crate::upgrade::CURRENT).unwrap_or(true)
    {
        return Some((crate::upgrade::CURRENT.into(), exe));
    }
    None
}

enum CandidateWait {
    Verified,
    Exited(i32),
    Mismatch(String),
    TimedOut,
}

async fn wait_candidate_ipc(
    home: &Path,
    expected_install_id: &str,
    expected_version: &str,
    child: &mut std::process::Child,
    timeout: Duration,
) -> CandidateWait {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return CandidateWait::Exited(status.code().unwrap_or(1));
        }
        if let Ok(mut client) = ControlClient::connect(home).await
            && let Ok(state) = client.get_state().await
        {
            if state.origin != DaemonOrigin::DesktopManaged
                || state.install_id.as_deref() != Some(expected_install_id)
                || state.version != expected_version
            {
                return CandidateWait::Mismatch(format!(
                    "origin={:?}, install_id={:?}, version={}",
                    state.origin, state.install_id, state.version
                ));
            }
            if state.phase == ServerPhase::Ready {
                match client
                    .approve_candidate(expected_install_id.to_string(), expected_version.to_string())
                    .await
                {
                    Ok(()) => return CandidateWait::Verified,
                    Err(RpcError::Remote {
                        code: ControlErrorCode::WrongInstance | ControlErrorCode::UnauthorizedOrigin,
                        message,
                    }) => return CandidateWait::Mismatch(message),
                    Err(_) => {}
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    CandidateWait::TimedOut
}

async fn wait_child(child: &mut std::process::Child) -> Result<i32> {
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.code().unwrap_or(1));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn wait_lock_release(home: &Path, timeout: Duration) -> Option<Lock> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(lock) = Lock::acquire(home) {
            return Some(lock);
        }
        if Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

pub async fn uninstall_cleanup(home: &Path, desktop_exe: PathBuf, check_busy: bool, force: bool) -> Result<i32> {
    uninstall_cleanup_with_runner(home, desktop_exe, check_busy, force, &crate::autostart::System).await
}

pub async fn uninstall_cleanup_with_runner(
    home: &Path,
    desktop_exe: PathBuf,
    check_busy: bool,
    force: bool,
    runner: &dyn crate::autostart::Runner,
) -> Result<i32> {
    let mut spec = DesktopSpec::current(desktop_exe);
    spec.home = home.to_path_buf();
    uninstall_cleanup_with_spec(home, &spec, check_busy, force, runner).await
}

pub(crate) async fn uninstall_cleanup_with_spec(
    home: &Path,
    spec: &DesktopSpec,
    check_busy: bool,
    force: bool,
    runner: &dyn crate::autostart::Runner,
) -> Result<i32> {
    let _lock = file_lock(home, "settings.lock")?;
    let install_id = Settings::load(home)
        .ok()
        .and_then(|s| s.install_id)
        .or_else(|| std::fs::read_to_string(home.join("install-id")).ok().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .unwrap_or_default();

    let mut client = None;
    let mut held_lock = None;
    for attempt in 0..5 {
        match ControlClient::connect(home).await {
            Ok(c) => {
                client = Some(c);
                break;
            }
            Err(_) => {
                if let Ok(lock) = Lock::acquire(home) {
                    held_lock = Some(lock);
                    break;
                }
                if attempt < 4 {
                    tokio::time::sleep(Duration::from_millis(60)).await;
                }
            }
        }
    }

    if let Some(mut client) = client {
        let meta = client.server_meta().clone();
        if meta.origin == DaemonOrigin::DesktopManaged {
            if install_id.is_empty() || meta.install_id.as_deref() != Some(install_id.as_str()) {
                tracing::warn!(
                    expected = %install_id,
                    actual = ?meta.install_id,
                    "refusing to control desktop daemon with missing or mismatched install_id"
                );
                return Ok(if check_busy && !force { 0 } else { 1 });
            }
            let st = match client.get_state().await {
                Ok(st) => st,
                Err(_) => return Ok(if force && !check_busy { 1 } else { UNINSTALL_BUSY_EXIT }),
            };
            if check_busy && !force {
                return Ok(if st.workload.is_idle() { 0 } else { UNINSTALL_BUSY_EXIT });
            }
            match client
                .shutdown_for_unbind_checked(false, meta.install_id, !force, Some(st.instance_id))
                .await
            {
                Ok(()) => {}
                Err(RpcError::Remote { code: ControlErrorCode::WorkloadChanged, .. }) if !force => {
                    return Ok(UNINSTALL_BUSY_EXIT);
                }
                Err(_) => return Ok(1),
            }
            let Some(lock) = wait_lock_release(home, Duration::from_secs(6)).await else {
                tracing::warn!("desktop daemon failed to release daemon.lock before uninstall cleanup");
                return Ok(1);
            };
            held_lock = Some(lock);
        }
    } else if held_lock.is_none() {
        let Some(lock) = wait_lock_release(home, Duration::from_millis(300)).await else {
            return Ok(if check_busy && !force { UNINSTALL_BUSY_EXIT } else { 1 });
        };
        held_lock = Some(lock);
    }

    if check_busy && !force {
        drop(held_lock);
        return Ok(0);
    }
    if !std::env::var_os("GONGGONG_NO_OS_AUTOSTART").is_some_and(|v| v == "1")
        && let Err(e) = apply_headless_autostart(spec, false, runner)
    {
        tracing::error!("failed to remove desktop autostart during uninstall cleanup: {e:#}");
        return Ok(1);
    }
    let bin_root = desktop_bin::root(home);
    if bin_root.exists()
        && let Err(e) = std::fs::remove_dir_all(&bin_root)
    {
        tracing::error!("failed to remove desktop-bin {}: {e}", bin_root.display());
        return Ok(1);
    }
    drop(held_lock);
    Ok(0)
}

#[cfg(test)]
#[path = "supervisor/tests.rs"]
mod tests;
