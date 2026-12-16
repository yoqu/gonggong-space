//! Watchdog supervisor (`gg supervise`) and uninstall cleanup (`gg desktop-uninstall-cleanup`).

use crate::config::{Config, LastFatal, Settings, file_lock};
use crate::control::client::ControlClient;
use crate::control::{DaemonOrigin, ServerPhase};
use crate::desktop_autostart::{DesktopSpec, apply_headless_autostart};
use crate::desktop_bin::{
    self, SwitchStage, active_binary, bin_path, load_state, mark_verifying, quarantine_and_rollback, take_handoff,
};
use crate::lock::Lock;
use crate::revoke;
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
}

impl UnbindIntent {
    pub fn path(home: &Path) -> PathBuf {
        home.join("unbind-intent.json")
    }

    pub fn exists(home: &Path) -> bool {
        Self::path(home).exists()
    }

    pub fn write(home: &Path, allow_external: bool) -> Result<()> {
        std::fs::create_dir_all(home)?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let p = Self::path(home);
        let tmp = home.join(format!("unbind-intent.{}.tmp", std::process::id()));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&Self { requested_at_ms: now, allow_external })?)?;
        std::fs::rename(&tmp, &p)?;
        Ok(())
    }

    pub fn clear(home: &Path) {
        let _ = std::fs::remove_file(Self::path(home));
    }

    /// If a prior `unbind` left `unbind-intent.json` behind while an unreachable daemon held `daemon.lock`,
    /// complete the wipe safely now that we can acquire `daemon.lock` while unbound.
    pub fn sweep_if_unbound(home: &Path) {
        if Self::exists(home)
            && Config::load_from(home).ok().flatten().is_none()
            && let Ok(_lock) = Lock::acquire(home)
        {
            revoke::wipe(home);
            let _ = LastFatal::clear(home);
            Self::clear(home);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupervisorPaused {
    pub failures: usize,
    pub last_exit_code: i32,
    pub paused_at_ms: u64,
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
            candidate_timeout: Duration::from_secs(5),
        }
    }
}

pub async fn run_supervisor(cfg: SuperviseConfig) -> Result<i32> {
    std::fs::create_dir_all(&cfg.home)?;
    let lock_file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(cfg.home.join("supervisor.lock"))?;
    if lock_file.try_lock().is_err() {
        // Another supervisor is already managing this home.
        return Ok(0);
    }
    let _ = std::fs::remove_file(paused_path(&cfg.home));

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
    let mut pending_candidate: Option<String> = take_handoff(&cfg.home).map(|h| h.target_version);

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

        let (version, bin) = if let Some(ref target) = pending_candidate {
            let p = bin_path(&cfg.home, target);
            if p.is_file() {
                let _ = mark_verifying(&cfg.home, target);
                (target.clone(), p)
            } else {
                let Some((v, p)) = resolve_worker_bin(&cfg) else {
                    return Ok(1);
                };
                (v, p)
            }
        } else {
            let Some((v, p)) = resolve_worker_bin(&cfg) else {
                return Ok(1);
            };
            (v, p)
        };

        let is_candidate = pending_candidate.as_deref() == Some(version.as_str());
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
                    let _ = quarantine_and_rollback(&cfg.home, &version);
                    pending_candidate = None;
                    continue;
                }
                return Ok(1);
            }
        };

        let early_exit = if is_candidate {
            match wait_candidate_ipc(&cfg.home, &mut child, cfg.candidate_timeout).await {
                CandidateWait::IpcReady => None,
                CandidateWait::Exited(code) => Some(code),
                CandidateWait::TimedOut => {
                    let _ = child.kill();
                    let _ = child.wait();
                    wait_lock_release(&cfg.home).await;
                    let _ = quarantine_and_rollback(&cfg.home, &version);
                    pending_candidate = None;
                    continue;
                }
            }
        } else {
            None
        };

        let code = match early_exit {
            Some(c) => c,
            None => tokio::task::spawn_blocking(move || child.wait()).await??.code().unwrap_or(1),
        };

        if let Some(handoff) = take_handoff(&cfg.home)
            && code == EXIT_VERSION_SWITCH
        {
            wait_lock_release(&cfg.home).await;
            pending_candidate = Some(handoff.target_version);
            continue;
        }
        if is_candidate && !matches!(code, 0 | EXIT_LOCK_HELD | EXIT_AUTH_REJECTED) {
            wait_lock_release(&cfg.home).await;
            let _ = quarantine_and_rollback(&cfg.home, &version);
            pending_candidate = None;
            continue;
        }
        pending_candidate = None;

        if matches!(code, 0 | EXIT_LOCK_HELD | EXIT_PROTOCOL_REJECTED | EXIT_AUTH_REJECTED) {
            return Ok(code);
        }

        // Non-zero crash: check circuit breaker.
        if let Ok(state) = load_state(&cfg.home)
            && state.stage == Some(SwitchStage::Verifying)
            && let Some(cand) = state.candidate_version
        {
            let _ = quarantine_and_rollback(&cfg.home, &cand);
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
                })?,
            );
            return Ok(code);
        }

        let idx = (failure_times.len() - 1).min(cfg.backoffs.len().saturating_sub(1));
        let delay = cfg.backoffs[idx];
        tokio::time::sleep(delay).await;
    }
}

fn resolve_worker_bin(cfg: &SuperviseConfig) -> Option<(String, PathBuf)> {
    if let Some(pair) = active_binary(&cfg.home) {
        return Some(pair);
    }
    if let Some(pair) = &cfg.worker_bin_override {
        return Some(pair.clone());
    }
    if let Some(p) = std::env::var_os("GONGGONG_GG_BIN").map(PathBuf::from)
        && p.is_file()
        && !desktop_bin::is_stub_binary(&p)
    {
        return Some((crate::upgrade::CURRENT.into(), p));
    }
    if let Ok(exe) = std::env::current_exe() {
        return Some((crate::upgrade::CURRENT.into(), exe));
    }
    None
}

enum CandidateWait {
    IpcReady,
    Exited(i32),
    TimedOut,
}

async fn wait_candidate_ipc(home: &Path, child: &mut std::process::Child, timeout: Duration) -> CandidateWait {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return CandidateWait::Exited(status.code().unwrap_or(1));
        }
        if let Ok(mut client) = ControlClient::connect(home).await
            && let Ok(state) = client.get_state().await
            && matches!(state.phase, ServerPhase::Ready | ServerPhase::Starting)
        {
            return CandidateWait::IpcReady;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    CandidateWait::TimedOut
}

async fn wait_lock_release(home: &Path) {
    for _ in 0..50 {
        if Lock::acquire(home).is_ok() {
            return;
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
    let _lock = file_lock(home, "settings.lock")?;
    let install_id = Settings::load(home)
        .ok()
        .and_then(|s| s.install_id)
        .or_else(|| std::fs::read_to_string(home.join("install-id")).ok().map(|s| s.trim().to_string()))
        .unwrap_or_default();

    if let Ok(mut client) = ControlClient::connect(home).await {
        let meta = client.server_meta().clone();
        if meta.origin == DaemonOrigin::DesktopManaged
            && (install_id.is_empty() || meta.install_id.as_deref() == Some(install_id.as_str()))
        {
            if check_busy
                && let Ok(st) = client.get_state().await
                && !st.workload.is_idle()
            {
                return Ok(UNINSTALL_BUSY_EXIT);
            }
            if force {
                let _ = client.shutdown_for_unbind(false, meta.install_id).await;
                wait_lock_release(home).await;
            }
        }
    }
    if check_busy && !force {
        return Ok(0);
    }
    let spec = DesktopSpec::current(desktop_exe);
    if !std::env::var_os("GONGGONG_NO_OS_AUTOSTART").is_some_and(|v| v == "1") {
        let _ = apply_headless_autostart(&spec, false, runner);
    }
    let _ = std::fs::remove_dir_all(desktop_bin::root(home));
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::autostart::{Output, Runner};
    use crate::control::server::{ControlServer, ControlServerConfig};
    use crate::daemon::{Daemon, Options};
    use crate::desktop_bin::{BinState, bin_path, save_state};
    use crate::protocol::RejectReason;

    struct NoopRunner;
    impl Runner for NoopRunner {
        fn run(&self, _program: &str, _args: &[&str]) -> std::io::Result<Output> {
            Ok(Output { ok: true, stdout: String::new(), stderr: String::new() })
        }
    }

    fn write_config(home: &Path, server: &str) {
        let cfg = Config {
            server: server.into(),
            token: "mt_1".into(),
            machine_id: "m1".into(),
            owner_name: "Tester".into(),
            tls_trust: None,
        };
        std::fs::write(home.join("config.json"), serde_json::to_vec(&cfg).unwrap()).unwrap();
    }

    #[tokio::test]
    async fn supervisor_lock_deduplicates_concurrent_supervisors() {
        let home = tempfile::tempdir().unwrap();
        let lock_file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(home.path().join("supervisor.lock"))
            .unwrap();
        lock_file.try_lock().unwrap();
        let code = run_supervisor(SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into())).await.unwrap();
        assert_eq!(code, 0);
    }

    #[tokio::test]
    async fn stops_cleanly_on_unbind_unbound_last_fatal_or_missing_desktop_exe() {
        let home = tempfile::tempdir().unwrap();
        let base = || SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());

        // Unbound
        assert_eq!(run_supervisor(base()).await.unwrap(), 0);

        // Bound + UnbindIntent
        write_config(home.path(), "http://127.0.0.1:1");
        UnbindIntent::write(home.path(), false).unwrap();
        assert_eq!(run_supervisor(base()).await.unwrap(), 0);
        UnbindIntent::clear(home.path());

        // Bound + missing desktop_exe
        let mut missing = base();
        missing.desktop_exe = Some(home.path().join("gone-app"));
        assert_eq!(run_supervisor(missing).await.unwrap(), 0);

        // Bound + LastFatal
        LastFatal {
            reason: RejectReason::Revoked,
            message: "revoked".into(),
            server: "http://127.0.0.1:1".into(),
            version: "0.4.39".into(),
            at_ms: 1,
            wiped: vec![],
        }
        .save(home.path())
        .unwrap();
        assert_eq!(run_supervisor(base()).await.unwrap(), 0);
    }

    #[cfg(unix)]
    fn write_script(path: &Path, body: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn circuit_breaker_pauses_after_five_crashes() {
        let home = tempfile::tempdir().unwrap();
        write_config(home.path(), "http://127.0.0.1:1");
        let count_file = home.path().join("spawn-count");
        let worker = home.path().join("fake-gg.sh");
        write_script(&worker, &format!("echo x >> '{}'\nexit 2", count_file.display()));

        let mut cfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
        cfg.worker_bin_override = Some(("0.4.39".into(), worker));
        cfg.backoffs = vec![Duration::from_millis(5)];
        cfg.circuit_window = Duration::from_secs(60);
        cfg.max_failures = 5;

        let code = run_supervisor(cfg).await.unwrap();
        assert_eq!(code, 2);
        let spawns = std::fs::read_to_string(&count_file).unwrap().lines().count();
        assert_eq!(spawns, 5);
        let paused: SupervisorPaused = serde_json::from_str(&std::fs::read_to_string(paused_path(home.path())).unwrap()).unwrap();
        assert_eq!(paused.failures, 5);
        assert_eq!(paused.last_exit_code, 2);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn version_switch_rolls_back_and_quarantines_corrupt_candidate_without_ipc() {
        let home = tempfile::tempdir().unwrap();
        write_config(home.path(), "http://127.0.0.1:1");
        let trace = home.path().join("trace.log");
        let good = bin_path(home.path(), "0.4.39");
        let bad = bin_path(home.path(), "0.4.40");

        // Good v0.4.39 runs once, switches (exit 75) on first launch, and exits 0 cleanly on fallback launch.
        let marker = home.path().join("switched-once");
        write_script(
            &good,
            &format!(
                "echo good:$1 >> '{}'\nif [ ! -f '{}' ]; then\n  touch '{}'\n  exit {}\nfi\nexit 0",
                trace.display(),
                marker.display(),
                marker.display(),
                EXIT_VERSION_SWITCH
            ),
        );
        // Bad v0.4.40 sleeps without binding IPC so candidate verification times out and triggers rollback.
        write_script(&bad, &format!("echo bad >> '{}'\nsleep 10", trace.display()));

        save_state(
            home.path(),
            &BinState {
                current_version: Some("0.4.39".into()),
                stage: Some(SwitchStage::Committed),
                ..Default::default()
            },
        )
        .unwrap();

        let mut cfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
        cfg.candidate_timeout = Duration::from_millis(800);
        cfg.backoffs = vec![Duration::from_millis(5)];
        write_script(
            &good,
            &format!(
                "echo good >> '{}'\nif [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":false}}\nEOF\n  exit {}\nfi\nexit 0",
                trace.display(),
                marker.display(),
                marker.display(),
                desktop_bin::handoff_path(home.path()).display(),
                EXIT_VERSION_SWITCH
            ),
        );

        let code = run_supervisor(cfg).await.unwrap();
        assert_eq!(code, 0);
        let st = load_state(home.path()).unwrap();
        assert_eq!(st.current_version.as_deref(), Some("0.4.39"));
        assert!(st.refused_versions.contains(&"0.4.40".to_string()), "got {st:?}");
        assert!(!bad.exists());
        let events = std::fs::read_to_string(&trace).unwrap();
        assert_eq!(events.lines().collect::<Vec<_>>(), ["good", "bad", "good"]);
    }

    #[tokio::test]
    async fn uninstall_cleanup_stops_desktop_daemon_and_leaves_cli_and_data_intact() {
        // Case 1: DesktopManaged busy -> --check-busy returns UNINSTALL_BUSY_EXIT (2); --force stops & deletes desktop-bin.
        let home = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        write_config(home.path(), &format!("http://127.0.0.1:{port}"));
        std::fs::create_dir_all(home.path().join("workspaces/g1/b1")).unwrap();
        std::fs::create_dir_all(bin_path(home.path(), "0.4.39").parent().unwrap()).unwrap();
        std::fs::write(bin_path(home.path(), "0.4.39"), b"bin").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let srv = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::DesktopManaged,
                install_id: Some("app-1".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: Config::load_from(home.path()).unwrap().unwrap(),
                    adapter_cmd: None,
                    self_upgrade: false,
                },
            )
            .unwrap(),
        );
        srv.attach_daemon(daemon.clone());
        // Simulate an active preview on the engine so workload is non-idle.
        crate::tunnel::set_allowed(&daemon.engine().previews(), std::collections::HashMap::from([("p1".into(), 9000)]));

        let runner = NoopRunner;
        let busy = uninstall_cleanup_with_runner(home.path(), home.path().join("App"), true, false, &runner).await.unwrap();
        assert_eq!(busy, UNINSTALL_BUSY_EXIT);

        let forced = uninstall_cleanup_with_runner(home.path(), home.path().join("App"), false, true, &runner).await.unwrap();
        assert_eq!(forced, 0);
        assert!(Lock::acquire(home.path()).is_ok(), "desktop daemon should have released lock");
        assert!(!desktop_bin::root(home.path()).exists(), "desktop-bin should be removed");
        assert!(home.path().join("config.json").exists(), "config.json must stay");
        assert!(home.path().join("workspaces/g1/b1").is_dir(), "workspaces must stay");
        drop(srv);

        // Case 2: CliRun external instance -> uninstall_cleanup must NOT stop it.
        let home_cli = tempfile::tempdir().unwrap();
        write_config(home_cli.path(), &format!("http://127.0.0.1:{port}"));
        let lock_cli = Lock::acquire(home_cli.path()).unwrap();
        let srv_cli = ControlServer::bind(
            home_cli.path(),
            ControlServerConfig { origin: DaemonOrigin::CliRun, ..Default::default() },
        )
        .await
        .unwrap();
        let cli_daemon = Arc::new(
            Daemon::start_with_lock(
                lock_cli,
                Options {
                    home: home_cli.path().to_path_buf(),
                    config: Config::load_from(home_cli.path()).unwrap().unwrap(),
                    adapter_cmd: None,
                    self_upgrade: false,
                },
            )
            .unwrap(),
        );
        srv_cli.attach_daemon(cli_daemon.clone());
        crate::tunnel::set_allowed(&cli_daemon.engine().previews(), std::collections::HashMap::from([("p1".into(), 9001)]));

        assert_eq!(uninstall_cleanup_with_runner(home_cli.path(), home_cli.path().join("App"), true, false, &runner).await.unwrap(), 0);
        assert_eq!(uninstall_cleanup_with_runner(home_cli.path(), home_cli.path().join("App"), false, true, &runner).await.unwrap(), 0);
        assert!(Lock::acquire(home_cli.path()).is_err(), "external CLI daemon must remain untouched");
        cli_daemon.shutdown_handle().request();
        drop(srv_cli);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn candidate_auth_rejection_exits_without_quarantine_or_rollback() {
        let home = tempfile::tempdir().unwrap();
        write_config(home.path(), "http://127.0.0.1:1");
        let good = bin_path(home.path(), "0.4.39");
        let cand = bin_path(home.path(), "0.4.40");

        let marker = home.path().join("switched-once");
        write_script(
            &good,
            &format!(
                "if [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":false}}\nEOF\n  exit {}\nfi\nexit 0",
                marker.display(),
                marker.display(),
                desktop_bin::handoff_path(home.path()).display(),
                EXIT_VERSION_SWITCH
            ),
        );
        write_script(&cand, &format!("exit {EXIT_AUTH_REJECTED}"));
        save_state(
            home.path(),
            &BinState {
                current_version: Some("0.4.39".into()),
                stage: Some(SwitchStage::Committed),
                ..Default::default()
            },
        )
        .unwrap();

        let mut cfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
        cfg.candidate_timeout = Duration::from_millis(800);
        cfg.backoffs = vec![Duration::from_millis(5)];

        let code = run_supervisor(cfg).await.unwrap();
        assert_eq!(code, EXIT_AUTH_REJECTED);
        assert!(cand.is_file(), "candidate binary must not be quarantined on auth rejection");
        let st = load_state(home.path()).unwrap();
        assert!(st.refused_versions.is_empty(), "auth rejection must not refuse version: {st:?}");
    }
}
