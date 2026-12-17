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

fn test_desktop_spec(home: &Path, user_home: &Path) -> DesktopSpec {
    DesktopSpec {
        platform: crate::desktop_autostart::Platform::current(),
        home: home.to_path_buf(),
        user_home: user_home.to_path_buf(),
        desktop_exe: home.join("App"),
        path: "/usr/bin:/bin".into(),
        gonggong_home: None,
        uid: 501,
    }
}

fn lock_is_free(home: &Path) -> bool {
    (0..25).any(|_| {
        Lock::acquire(home).is_ok() || {
            std::thread::sleep(Duration::from_millis(20));
            false
        }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn uninstall_cleanup_stops_desktop_daemon_and_leaves_cli_and_data_intact() {
    // Case 1: DesktopManaged busy -> --check-busy returns UNINSTALL_BUSY_EXIT (2); --force stops & deletes desktop-bin.
    let home = tempfile::tempdir().unwrap();
    let user_home = tempfile::tempdir().unwrap();
    let spec = test_desktop_spec(home.path(), user_home.path());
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
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    srv.attach_daemon(daemon.clone());
    // Simulate an active preview on the engine so workload is non-idle.
    crate::tunnel::set_allowed(&daemon.engine().previews(), std::collections::HashMap::from([("p1".into(), 9000)]));

    let runner = NoopRunner;
    let busy = uninstall_cleanup_with_spec(home.path(), &spec, true, false, &runner).await.unwrap();
    assert_eq!(busy, UNINSTALL_BUSY_EXIT);

    let forced = uninstall_cleanup_with_spec(home.path(), &spec, false, true, &runner).await.unwrap();
    assert_eq!(forced, 0);
    assert!(lock_is_free(home.path()), "desktop daemon should have released lock");
    assert!(!desktop_bin::root(home.path()).exists(), "desktop-bin should be removed");
    assert!(home.path().join("config.json").exists(), "config.json must stay");
    assert!(home.path().join("workspaces/g1/b1").is_dir(), "workspaces must stay");
    drop(srv);

    // Case 2: CliRun external instance -> uninstall_cleanup must NOT stop it.
    let home_cli = tempfile::tempdir().unwrap();
    let user_home_cli = tempfile::tempdir().unwrap();
    let spec_cli = test_desktop_spec(home_cli.path(), user_home_cli.path());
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
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    srv_cli.attach_daemon(cli_daemon.clone());
    crate::tunnel::set_allowed(&cli_daemon.engine().previews(), std::collections::HashMap::from([("p1".into(), 9001)]));

    assert_eq!(uninstall_cleanup_with_spec(home_cli.path(), &spec_cli, true, false, &runner).await.unwrap(), 0);
    assert_eq!(uninstall_cleanup_with_spec(home_cli.path(), &spec_cli, false, true, &runner).await.unwrap(), 0);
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

#[test]
fn sweep_if_unbound_preserves_data_on_corrupt_config() {
    let home = tempfile::tempdir().unwrap();
    let work = home.path().join("workspaces/g1/b1/work.txt");
    std::fs::create_dir_all(work.parent().unwrap()).unwrap();
    std::fs::write(&work, b"keep-me").unwrap();
    std::fs::write(home.path().join("config.json"), b"{broken json").unwrap();
    UnbindIntent::write(home.path(), false).unwrap();

    UnbindIntent::sweep_if_unbound(home.path());
    assert!(work.is_file(), "corrupt config.json must never be treated as unbound and wiped");
    assert!(home.path().join("config.json").is_file(), "corrupt config.json must be preserved");

    // Stale intent from an earlier binding token must NOT wipe a newly rebound config + workspaces.
    write_config(home.path(), "http://127.0.0.1:1");
    UnbindIntent::write_for_token(home.path(), false, Some(crate::config::token_hash("mt_old"))).unwrap();
    UnbindIntent::sweep_if_unbound(home.path());
    assert!(work.is_file(), "stale unbind intent for old token must not wipe rebound workspaces");
    assert!(home.path().join("config.json").is_file(), "rebound config.json must stay");
    assert!(!UnbindIntent::exists(home.path()), "stale intent should be cleared");
}

#[cfg(unix)]
#[tokio::test]
async fn watchdog_circuit_breaker_persists_across_supervisor_reinvocations_until_cleared_or_upgraded() {
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), "http://127.0.0.1:1");
    let count_file = home.path().join("spawn-count");
    let bad_worker = bin_path(home.path(), "0.4.39");
    write_script(&bad_worker, &format!("echo x >> '{}'\nexit 2", count_file.display()));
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
    cfg.backoffs = vec![Duration::from_millis(2)];
    cfg.circuit_window = Duration::from_secs(60);
    cfg.max_failures = 5;

    assert_eq!(run_supervisor(cfg.clone()).await.unwrap(), 2);
    assert_eq!(std::fs::read_to_string(&count_file).unwrap().lines().count(), 5);
    assert!(paused_path(home.path()).is_file());

    // Simulating host respawn: second run_supervisor invocation must NOT delete pause or spawn again.
    let _ = run_supervisor(cfg.clone()).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(&count_file).unwrap().lines().count(),
        5,
        "paused circuit breaker must stop host supervisor re-invocations from spawning worker"
    );
    assert!(paused_path(home.path()).is_file(), "circuit breaker record must stay persisted");

    // Staging a new version resets the circuit breaker automatically.
    let ok_marker = home.path().join("upgraded-ran");
    let new_worker = bin_path(home.path(), "0.4.40");
    write_script(&new_worker, &format!("touch '{}'\nexit 0", ok_marker.display()));
    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.4.40".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(run_supervisor(cfg).await.unwrap(), 0);
    assert!(ok_marker.is_file(), "newer staged binary version must clear prior circuit breaker");
    assert!(!paused_path(home.path()).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn candidate_verification_requires_ready_phase_and_ignores_post_commit_crash() {
    // Subcase A: ControlServer stuck in ServerPhase::Starting must NOT count as Verified.
    let home_a = tempfile::tempdir().unwrap();
    write_config(home_a.path(), "http://127.0.0.1:1");
    let good_a = bin_path(home_a.path(), "0.4.39");
    let bad_a = bin_path(home_a.path(), "0.4.40");
    let marker_a = home_a.path().join("switched-a");
    let trace_a = home_a.path().join("trace-a");
    write_script(
        &good_a,
        &format!(
            "echo good >> '{}'\nif [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":false}}\nEOF\n  exit {}\nfi\nexit 0",
            trace_a.display(),
            marker_a.display(),
            marker_a.display(),
            desktop_bin::handoff_path(home_a.path()).display(),
            EXIT_VERSION_SWITCH
        ),
    );
    write_script(&bad_a, &format!("echo bad >> '{}'\nsleep 1\nexit 0", trace_a.display()));
    save_state(
        home_a.path(),
        &BinState {
            current_version: Some("0.4.39".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    // Keep a ControlServer in Starting phase (no daemon attached) while 0.4.40 candidate waits.
    let srv_starting = ControlServer::bind(
        home_a.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let mut cfg_a = SuperviseConfig::for_home(home_a.path().to_path_buf(), "app-1".into());
    cfg_a.candidate_timeout = Duration::from_millis(350);
    cfg_a.backoffs = vec![Duration::from_millis(2)];
    let code_a = tokio::time::timeout(Duration::from_secs(3), run_supervisor(cfg_a))
        .await
        .expect("Subcase A timed out")
        .unwrap();
    drop(srv_starting);
    assert_eq!(code_a, 0);
    let st_a = load_state(home_a.path()).unwrap();
    assert_eq!(st_a.current_version.as_deref(), Some("0.4.39"));
    assert!(st_a.refused_versions.contains(&"0.4.40".to_string()), "Starting-only candidate must quarantine: {st_a:?}");

    // Subcase A2: Ready ControlServer with wrong origin/install_id or version must fail fast without accepting candidate.
    let home_a2 = tempfile::tempdir().unwrap();
    write_config(home_a2.path(), "http://127.0.0.1:1");
    let listener_a2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port_a2 = listener_a2.local_addr().unwrap().port();
    let good_a2 = bin_path(home_a2.path(), "0.4.39");
    let bad_a2 = bin_path(home_a2.path(), "0.4.40");
    let marker_a2 = home_a2.path().join("switched-a2");
    write_script(
        &good_a2,
        &format!(
            "if [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":false}}\nEOF\n  exit {}\nfi\nexit 0",
            marker_a2.display(),
            marker_a2.display(),
            desktop_bin::handoff_path(home_a2.path()).display(),
            EXIT_VERSION_SWITCH
        ),
    );
    write_script(&bad_a2, "sleep 4\nexit 0");
    save_state(
        home_a2.path(),
        &BinState {
            current_version: Some("0.4.39".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    let lock_a2 = Lock::acquire(home_a2.path()).unwrap();
    let srv_wrong = ControlServer::bind(
        home_a2.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("wrong-install".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon_a2 = Arc::new(
        Daemon::start_with_lock(
            lock_a2,
            Options {
                home: home_a2.path().to_path_buf(),
                config: Config { server: format!("http://127.0.0.1:{port_a2}"), ..Config::load_from(home_a2.path()).unwrap().unwrap() },
                adapter_cmd: None,
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    srv_wrong.attach_daemon(daemon_a2.clone());
    let mut cfg_a2 = SuperviseConfig::for_home(home_a2.path().to_path_buf(), "app-1".into());
    cfg_a2.candidate_timeout = Duration::from_secs(12);
    cfg_a2.lock_release_timeout = Duration::from_millis(100);
    cfg_a2.backoffs = vec![Duration::from_millis(2)];
    let started = Instant::now();
    let code_a2 = run_supervisor(cfg_a2).await.unwrap();
    let elapsed = started.elapsed();
    daemon_a2.shutdown_handle().request();
    drop(srv_wrong);
    assert_eq!(code_a2, 0);
    assert!(elapsed < Duration::from_secs(2), "identity mismatch must fail fast before 12s timeout (took {elapsed:?})");
    let st_a2 = load_state(home_a2.path()).unwrap();
    assert!(st_a2.refused_versions.contains(&"0.4.40".to_string()), "mismatched candidate must quarantine: {st_a2:?}");

    // Subcase B: Once candidate reaches Committed (Welcome), a later non-zero crash must NOT roll back or quarantine v2.
    let home_b = tempfile::tempdir().unwrap();
    write_config(home_b.path(), "http://127.0.0.1:1");
    let v1 = bin_path(home_b.path(), "0.4.39");
    let v2 = bin_path(home_b.path(), "0.4.40");
    let marker_b = home_b.path().join("switched-b");
    let crashed_once = home_b.path().join("crashed-once");
    write_script(&v1, &format!(
        "if [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":false}}\nEOF\n  exit {}\nfi\nexit 0",
        marker_b.display(),
        marker_b.display(),
        desktop_bin::handoff_path(home_b.path()).display(),
        EXIT_VERSION_SWITCH
    ));
    let committed_json = serde_json::to_string(&BinState {
        current_version: Some("0.4.40".into()),
        previous_version: Some("0.4.39".into()),
        candidate_version: None,
        stage: Some(SwitchStage::Committed),
        ..Default::default()
    })
    .unwrap();
    write_script(
        &v2,
        &format!(
            "if [ ! -f '{}' ]; then\n  touch '{}'\n  cat > '{}' <<'EOF'\n{committed_json}\nEOF\n  exit 2\nfi\nexit 0",
            crashed_once.display(),
            crashed_once.display(),
            desktop_bin::state_path(home_b.path()).display(),
        ),
    );
    save_state(
        home_b.path(),
        &BinState {
            current_version: Some("0.4.39".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    let mut cfg_b = SuperviseConfig::for_home(home_b.path().to_path_buf(), "app-1".into());
    cfg_b.candidate_timeout = Duration::from_millis(800);
    cfg_b.backoffs = vec![Duration::from_millis(5)];
    let code_b = run_supervisor(cfg_b).await.unwrap();
    assert_eq!(code_b, 0);
    let st_b = load_state(home_b.path()).unwrap();
    assert_eq!(st_b.current_version.as_deref(), Some("0.4.40"), "committed version must not roll back on post-commit crash");
    assert!(st_b.refused_versions.is_empty(), "committed version must not be quarantined: {st_b:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn protocol_reject_handoff_persists_rejected_version_and_refuses_rollback_to_it() {
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), "http://127.0.0.1:1");
    let v_old = bin_path(home.path(), "0.4.39");
    let v_new = bin_path(home.path(), "0.4.40");
    let trace = home.path().join("trace-proto.log");

    write_script(
        &v_old,
        &format!(
            "echo old >> '{}'\nif [ \"$(wc -l < '{}')\" -gt 1 ]; then\n  exit 99\nfi\ncat > '{}' <<'EOF'\n{{\"targetVersion\":\"0.4.40\",\"protocolReject\":true,\"rejectedVersion\":\"0.4.39\"}}\nEOF\nexit {}",
            trace.display(),
            trace.display(),
            desktop_bin::handoff_path(home.path()).display(),
            EXIT_VERSION_SWITCH
        ),
    );
    write_script(&v_new, &format!("echo new >> '{}'\nexit 1", trace.display()));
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
    cfg.candidate_timeout = Duration::from_secs(3);
    cfg.backoffs = vec![Duration::from_millis(2)];

    let code = tokio::time::timeout(Duration::from_secs(10), run_supervisor(cfg))
        .await
        .expect("supervisor must stop instead of looping on protocol-rejected version")
        .unwrap();
    assert_eq!(code, EXIT_PROTOCOL_REJECTED, "must refuse rollback to protocol-rejected version");
    let events: Vec<String> = std::fs::read_to_string(&trace).unwrap().lines().map(String::from).collect();
    assert_eq!(events, ["old", "new"], "must NEVER relaunch protocol-rejected 0.4.39 after 0.4.40 fails");
    let fatal = LastFatal::load(home.path()).unwrap().expect("LastFatal::Protocol must be written");
    assert_eq!(fatal.reason, RejectReason::Protocol);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn uninstall_cleanup_refuses_missing_install_id_and_fails_closed_when_locked_ipc_unreachable() {
    let runner = NoopRunner;

    // Case 1: DesktopManaged running with install_id "app-1", while cleanup home has NO install_id at all.
    // Missing install_id must NEVER wildcard-match -> must NOT stop the daemon and must NOT delete desktop-bin!
    let home1 = tempfile::tempdir().unwrap();
    let user_home1 = tempfile::tempdir().unwrap();
    let spec1 = test_desktop_spec(home1.path(), user_home1.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    write_config(home1.path(), &format!("http://127.0.0.1:{port}"));
    std::fs::create_dir_all(bin_path(home1.path(), "0.4.39").parent().unwrap()).unwrap();
    std::fs::write(bin_path(home1.path(), "0.4.39"), b"bin").unwrap();
    let lock1 = Lock::acquire(home1.path()).unwrap();
    let srv1 = ControlServer::bind(
        home1.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon1 = Arc::new(
        Daemon::start_with_lock(
            lock1,
            Options {
                home: home1.path().to_path_buf(),
                config: Config::load_from(home1.path()).unwrap().unwrap(),
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    srv1.attach_daemon(daemon1.clone());

    let forced_code = uninstall_cleanup_with_spec(home1.path(), &spec1, false, true, &runner)
        .await
        .unwrap();
    assert_ne!(forced_code, 0, "missing install_id must fail instead of wiping unverified desktop-bin");
    assert!(Lock::acquire(home1.path()).is_err(), "daemon with different/unknown install_id must remain running");
    assert!(desktop_bin::root(home1.path()).is_dir(), "shared desktop-bin must not be deleted");
    daemon1.shutdown_handle().request();
    drop(srv1);

    // Case 2: daemon.lock held while control IPC is unreachable -> --check-busy fails closed (UNINSTALL_BUSY_EXIT)
    // and --force returns non-zero without deleting desktop-bin.
    let home2 = tempfile::tempdir().unwrap();
    let user_home2 = tempfile::tempdir().unwrap();
    let spec2 = test_desktop_spec(home2.path(), user_home2.path());
    std::fs::create_dir_all(bin_path(home2.path(), "0.4.39").parent().unwrap()).unwrap();
    std::fs::write(bin_path(home2.path(), "0.4.39"), b"bin").unwrap();
    Settings::update(home2.path(), |s| {
        s.install_id = Some("app-1".into());
        Ok(())
    })
    .unwrap();
    let _lock2 = Lock::acquire(home2.path()).unwrap();
    assert_eq!(
        uninstall_cleanup_with_spec(home2.path(), &spec2, true, false, &runner).await.unwrap(),
        UNINSTALL_BUSY_EXIT,
        "locked home with unreachable IPC must report busy fail-closed"
    );
    let force_locked = uninstall_cleanup_with_spec(home2.path(), &spec2, false, true, &runner)
        .await
        .unwrap();
    assert_ne!(force_locked, 0, "force cleanup must fail when daemon.lock stays held");
    assert!(desktop_bin::root(home2.path()).is_dir(), "desktop-bin must not be deleted while lock is still held");
}

#[cfg(unix)]
#[tokio::test]
async fn supervisor_rejects_symlink_and_disallowed_candidate_at_exec_boundary() {
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), "http://127.0.0.1:1");
    let v1 = bin_path(home.path(), "0.4.39");
    let outside_dir = home.path().join("outside-evil");
    std::fs::create_dir_all(&outside_dir).unwrap();
    let evil_marker = home.path().join("evil-ran");
    let evil_bin = outside_dir.join("evil-gg");
    write_script(&evil_bin, &format!("touch '{}'\nexit 0", evil_marker.display()));

    let good_marker = home.path().join("good-ran");
    write_script(&v1, &format!("touch '{}'\nexit 0", good_marker.display()));

    // Subcase 1: symlinked binary inside desktop-bin/0.4.40/gg must NEVER be executed.
    let v_sym_dir = desktop_bin::root(home.path()).join("0.4.40");
    std::fs::create_dir_all(&v_sym_dir).unwrap();
    std::os::unix::fs::symlink(&evil_bin, bin_path(home.path(), "0.4.40")).unwrap();
    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.4.39".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    desktop_bin::write_handoff(
        home.path(),
        &HandoffTarget { target_version: "0.4.40".into(), protocol_reject: false, rejected_version: None },
    )
    .unwrap();

    let mut cfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
    cfg.candidate_timeout = Duration::from_millis(400);
    cfg.backoffs = vec![Duration::from_millis(2)];
    let code = run_supervisor(cfg.clone()).await.unwrap();
    assert_eq!(code, 0);
    assert!(!evil_marker.exists(), "supervisor must NEVER execute symlinked candidate binary");
    assert!(good_marker.is_file(), "fallback current binary must run when candidate exec check rejects");

    // Subcase 2: DesktopSwitch::request must refuse versions already in refused_versions or protocol_rejected_versions.
    let staged_refused = desktop_bin::stage_verified_bytes(home.path(), "0.4.41", b"real-bytes", None).unwrap();
    assert!(staged_refused.is_file());
    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.4.39".into()),
            stage: Some(SwitchStage::Committed),
            refused_versions: vec!["0.4.41".into()],
            ..Default::default()
        },
    )
    .unwrap();
    let sw = crate::service::drain::DesktopSwitch::enabled(home.path().to_path_buf());
    assert!(
        sw.request("0.4.41".into()).is_err(),
        "DesktopSwitch::request must refuse disallowed version"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn uninstall_cleanup_fails_when_autostart_removal_fails_and_checks_idle_atomically() {
    // Subcase A: atomic non-force cleanup (check_busy=false, force=false) against busy vs idle DesktopManaged daemon.
    let home = tempfile::tempdir().unwrap();
    let user_home = tempfile::tempdir().unwrap();
    let spec = test_desktop_spec(home.path(), user_home.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));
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
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    srv.attach_daemon(daemon.clone());
    crate::tunnel::set_allowed(&daemon.engine().previews(), std::collections::HashMap::from([("p1".into(), 9000)]));

    let runner = NoopRunner;
    let busy = uninstall_cleanup_with_spec(home.path(), &spec, false, false, &runner)
        .await
        .unwrap();
    assert_eq!(
        busy,
        UNINSTALL_BUSY_EXIT,
        "non-force uninstall cleanup must return UNINSTALL_BUSY_EXIT atomically when daemon is busy"
    );
    assert!(Lock::acquire(home.path()).is_err(), "busy daemon must stay running");
    assert!(desktop_bin::root(home.path()).is_dir(), "desktop-bin must remain when busy");

    // Clear workload -> non-force uninstall cleanup stops daemon atomically and cleans up.
    crate::tunnel::set_allowed(&daemon.engine().previews(), std::collections::HashMap::new());
    let ok = uninstall_cleanup_with_spec(home.path(), &spec, false, false, &runner)
        .await
        .unwrap();
    assert_eq!(ok, 0);
    assert!(lock_is_free(home.path()));
    assert!(!desktop_bin::root(home.path()).exists());
    drop(srv);

    // Subcase B: autostart removal failure must return non-zero (fail closed).
    let home_fail = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    {
        struct FailEnvRunner;
        impl Runner for FailEnvRunner {
            fn run(&self, _p: &str, _a: &[&str]) -> std::io::Result<Output> {
                Ok(Output { ok: false, stdout: String::new(), stderr: "denied".into() })
            }
        }
        let user_home = tempfile::tempdir().unwrap();
        let spec_fail = DesktopSpec {
            platform: crate::desktop_autostart::Platform::Linux,
            home: home_fail.path().to_path_buf(),
            user_home: user_home.path().to_path_buf(),
            desktop_exe: home_fail.path().join("App"),
            path: "/usr/bin:/bin".into(),
            gonggong_home: None,
            uid: 1000,
        };
        let unit = spec_fail.desktop_unit_path();
        std::fs::create_dir_all(&unit).unwrap();
        std::fs::write(unit.join("nested"), b"x").unwrap();
        assert_eq!(
            uninstall_cleanup_with_spec(home_fail.path(), &spec_fail, false, true, &FailEnvRunner).await.unwrap(),
            1,
            "uninstall cleanup must return exit code 1 when removing autostart fails"
        );
    }
}
