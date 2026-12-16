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
