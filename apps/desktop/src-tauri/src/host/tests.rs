use super::*;
use gonggong::desktop_bin::{BinState, SwitchStage, bin_path, save_state};
use gonggong::supervisor::{SuperviseConfig, run_supervisor};

#[cfg(unix)]
#[tokio::test]
async fn host_blocks_respawn_while_supervisor_circuit_breaker_paused() {
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    std::fs::write(home.path().join("config.json"), serde_json::to_vec(&cfg).unwrap()).unwrap();

    let count_file = home.path().join("spawns");
    let cur = gonggong::upgrade::CURRENT;
    let worker = bin_path(home.path(), cur);
    std::fs::create_dir_all(worker.parent().unwrap()).unwrap();
    std::fs::write(&worker, format!("#!/bin/sh\necho x >> '{}'\nexit 2\n", count_file.display())).unwrap();
    std::fs::set_permissions(&worker, std::fs::Permissions::from_mode(0o755)).unwrap();
    save_state(
        home.path(),
        &BinState {
            current_version: Some(cur.into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();

    let mut scfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
    scfg.backoffs = vec![Duration::from_millis(2)];
    scfg.circuit_window = Duration::from_secs(60);
    scfg.max_failures = 5;
    assert_eq!(run_supervisor(scfg).await.unwrap(), 2);
    assert_eq!(std::fs::read_to_string(&count_file).unwrap().lines().count(), 5);

    let snaps = Arc::new(Mutex::new(Vec::new()));
    let snaps_cb = Arc::clone(&snaps);
    let host = Host::new(
        home.path().to_path_buf(),
        Arc::new(move |s| snaps_cb.lock().unwrap().push(s)),
    );
    let loop_handle = tokio::spawn(driver_loop(Arc::clone(&host.0)));

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if matches!(host.snapshot(), Snapshot::Blocked { .. }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("host must publish Snapshot::Blocked when supervisor pause is active");

    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(
        std::fs::read_to_string(&count_file).unwrap().lines().count(),
        5,
        "host driver_loop must NOT spawn gg while circuit breaker is paused"
    );
    host.start().unwrap();
    assert!(
        !gonggong::supervisor::paused_path(home.path()).exists(),
        "manual Host::start retry must clear persistent circuit breaker pause"
    );
    loop_handle.abort();
}

#[tokio::test]
async fn acquire_upgrade_lease_fails_closed_when_bound_daemon_not_running() {
    let home = tempfile::tempdir().unwrap();
    let cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(home.path()).unwrap();

    let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
    let err = host
        .acquire_upgrade_lease(60_000, true)
        .await
        .expect_err("bound host must fail closed when require_idle=true and daemon is NotRunning");
    assert!(!err.is_empty());

    // Forced manual restart when daemon is genuinely down still succeeds.
    host.acquire_upgrade_lease(60_000, false).await.unwrap();
}

#[tokio::test]
async fn inspect_daemon_for_unbind_distinguishes_stopped_starting_unsafe_and_ready() {
    use gonggong::control::server::{ControlServer, ControlServerConfig};

    let home = tempfile::tempdir().unwrap();
    let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));

    // Case 1: genuinely stopped & unlocked -> Ok(None).
    assert!(host.inspect_daemon_for_unbind().await.unwrap().is_none());

    // Case 2: daemon.lock held with no discovery file -> Err (StartingOrUnreachable).
    // A concurrent test thread inside the same test process may briefly inherit the FD between fork() and execve().
    let lock = (0..25)
        .find_map(|_| {
            Lock::acquire(home.path()).ok().or_else(|| {
                std::thread::sleep(Duration::from_millis(20));
                None
            })
        })
        .expect("acquire daemon.lock for Case 2");
    assert!(host.inspect_daemon_for_unbind().await.is_err());

    // Case 3: ControlServer bound but still in ServerPhase::Starting -> Err.
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            initial_mode: RuntimeMode::KeepAlive,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(host.inspect_daemon_for_unbind().await.is_err());

    // Case 4: Attached Ready daemon -> Ok(Some(state)).
    let cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(home.path()).unwrap();
    let daemon = Arc::new(
        gonggong::daemon::Daemon::start_with_lock(
            lock,
            gonggong::daemon::Options {
                home: home.path().to_path_buf(),
                config: cfg,
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: Some(server.attach_gate()),
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    server.attach_daemon(daemon.clone());
    let state = host.inspect_daemon_for_unbind().await.unwrap().expect("Ready state");
    assert_eq!(state.origin, DaemonOrigin::DesktopManaged);

    // Case 5 (Unix): unsafe 0o644 permissions on control.json -> Err (must NOT collapse to Ok(None)).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let disc_path = gonggong::control::discovery_path(home.path());
        std::fs::set_permissions(&disc_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(host.inspect_daemon_for_unbind().await.is_err());
        std::fs::set_permissions(&disc_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    daemon.shutdown_handle().request();
    let _ = daemon.wait_shared().await;
    drop(server);
    // A child forked by a sibling test thread may briefly share daemon.lock until it execs.
    let mut stopped_state = None;
    for attempt in 0..20 {
        match host.inspect_daemon_for_unbind().await {
            Ok(state) => {
                stopped_state = Some(state);
                break;
            }
            Err(_) if attempt < 19 => tokio::time::sleep(Duration::from_millis(20)).await,
            Err(e) => panic!("expected Ok(None) after daemon shutdown, got Err: {e}"),
        }
    }
    assert!(stopped_state.unwrap().is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn explicit_unbind_defers_workspace_wipe_while_unclean_pid_alive_then_sweeps() {
    use gonggong::revoke::UncleanShutdown;
    use gonggong::supervisor::UnbindIntent;

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws_file = h.join("workspaces/g1/b1/keep.txt");
    std::fs::create_dir_all(ws_file.parent().unwrap()).unwrap();
    std::fs::write(&ws_file, "work").unwrap();
    let cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_unbind".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(h).unwrap();

    // Simulate an unclean worker PID that already timed out shutdown and released daemon.lock,
    // leaving a lingering OS process recorded in unclean-shutdown.json.
    let mut child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    UncleanShutdown::record_for_pid(h, child.id(), vec![]).unwrap();

    let host = Host::new(h.to_path_buf(), Arc::new(|_| {}));
    let target_hash = host.prepare_unbind(false).unwrap();
    assert!(host.inspect_daemon_for_unbind().await.is_err(), "live unclean PID must also block idle preview");

    // Override finalize_unbind wait? Instead verify via check_settled + short finalize test:
    // Actually finalize_unbind polls 5s when unsettled; let's kill child ONLY after verifying sweep_if_unbound!
    // First test sweep_if_unbound directly with live child (fast, 0ms) & after finalize_unbind waits 5s?
    // Even better: let's spawn finalize_unbind, assert it rejects with Deferred error while child lives!
    let err = host.finalize_unbind(false, target_hash).await.unwrap_err();
    assert!(err.contains("后台进程尚未退出") || err.contains("has not exited"), "{err}");
    assert!(Config::load_from(h).unwrap().is_none(), "credentials must be removed even on deferred cleanup");
    assert!(ws_file.is_file(), "workspaces MUST NOT be wiped while unclean worker PID is alive");
    assert!(UnbindIntent::exists(h), "unbind-intent must remain for deferred sweep");
    assert!(UncleanShutdown::path(h).is_file(), "unclean-shutdown marker must remain");

    UnbindIntent::sweep_if_unbound(h);
    assert!(ws_file.is_file(), "sweep_if_unbound must NOT wipe while unclean worker PID is alive");

    let _ = child.kill();
    let _ = child.wait();
    UnbindIntent::sweep_if_unbound(h);
    assert!(!ws_file.exists(), "sweep_if_unbound must wipe once unclean worker PID has exited");
    assert!(!UnbindIntent::exists(h));
    assert!(!UncleanShutdown::path(h).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn finalize_unbind_rechecks_unclean_marker_under_daemon_lock_and_blocks_poisoned_wipe() {
    use gonggong::revoke::UncleanShutdown;
    use gonggong::supervisor::UnbindIntent;
    use std::process::Stdio;
    use std::sync::{Arc, Mutex as StdMutex};

    struct KillChild(std::process::Child);
    impl Drop for KillChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    // Case A: At poll time no unclean-shutdown marker exists, while worker still holds daemon.lock.
    // Worker writes unclean-shutdown.json (referencing a live child PID) before releasing daemon.lock.
    // finalize_unbind acquires daemon.lock AFTER marker creation, settles under lock, sees live PID, and aborts wipe.
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws_file = h.join("workspaces/g1/b1/keep.txt");
    std::fs::create_dir_all(ws_file.parent().unwrap()).unwrap();
    std::fs::write(&ws_file, "keep-me").unwrap();
    let cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_race".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(h).unwrap();

    let live_child = KillChild(
        std::process::Command::new("sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let worker_lock = Arc::new(StdMutex::new(Some(Lock::acquire(h).unwrap())));
    let host = Host::new(h.to_path_buf(), Arc::new(|_| {}));
    let target_hash = host.prepare_unbind(false).unwrap();
    assert!(!UncleanShutdown::path(h).exists(), "no unclean marker exists before worker shuts down");

    let hook_lock = Arc::clone(&worker_lock);
    let child_pid = live_child.0.id();
    let h_buf = h.to_path_buf();
    let err = host
        .finalize_unbind_with_hook(false, target_hash.clone(), 1, move || {
            // Simulate worker finishing unclean shutdown and releasing daemon.lock right before finalize_unbind locks.
            UncleanShutdown::record_for_pid(&h_buf, child_pid, vec![]).unwrap();
            *hook_lock.lock().unwrap() = None;
        })
        .await
        .unwrap_err();
    assert!(err.contains("后台进程尚未退出") || err.contains("has not exited"), "{err}");
    assert!(ws_file.is_file(), "workspaces MUST NOT be wiped when unclean marker appears before daemon.lock");
    assert!(Config::load_from(h).unwrap().is_none(), "credentials must still be removed");
    assert!(UnbindIntent::exists(h));

    // Case B: Persistence failure creates poison sentinel and blocks finalize_unbind even with no live PID/lock.
    let home2 = tempfile::tempdir().unwrap();
    let h2 = home2.path();
    let ws2 = h2.join("workspaces/g1/b1/keep.txt");
    std::fs::create_dir_all(ws2.parent().unwrap()).unwrap();
    std::fs::write(&ws2, "keep-poison").unwrap();
    cfg.save_to(h2).unwrap();
    UncleanShutdown::set_fail_next_record_for_test(h2);
    assert!(UncleanShutdown::record_current_process(h2, vec![]).is_err());

    let host2 = Host::new(h2.to_path_buf(), Arc::new(|_| {}));
    let target_hash2 = host2.prepare_unbind(false).unwrap();
    let err2 = host2.finalize_unbind_with_hook(false, target_hash2, 1, || {}).await.unwrap_err();
    assert!(err2.contains("后台进程尚未退出") || err2.contains("has not exited"), "{err2}");
    assert!(ws2.is_file(), "workspaces MUST NOT be wiped when unclean marker is poisoned");
    assert!(UncleanShutdown::poison_path(h2).is_file());
}
