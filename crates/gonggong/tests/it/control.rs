use futures_util::SinkExt;
use gonggong::config::Config;
use gonggong::control::client::{ConnectError, ControlClient};
use gonggong::control::server::{ControlServer, ControlServerConfig};
use gonggong::control::{CONTROL_PROTOCOL_VERSION, ControlErrorCode, DaemonOrigin, DiscoveryFile, RuntimeMode, ServerPhase};
use gonggong::daemon::{Daemon, Options};
use gonggong::lock::Lock;
use gonggong::status::Conn;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

fn options(home: &Path, port: u16) -> Options {
    gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
    Options {
        home: home.to_path_buf(),
        config: Config {
            server: format!("http://127.0.0.1:{port}"),
            token: "mt_1".into(),
            machine_id: "m1".into(),
            owner_name: "王磊".into(),
            tls_trust: None,
        },
        adapter_cmd: Some("true".into()),
        self_upgrade: false,
        attach_gate: None,
        candidate_verify: false,
        skip_agent_probe: true,
    }
}

#[tokio::test]
async fn discovery_file_enforces_private_permissions_and_rotates_on_restart() {
    let home = tempfile::tempdir().unwrap();
    let srv1 = ControlServer::bind(
        home.path(),
        ControlServerConfig { origin: DaemonOrigin::DesktopManaged, install_id: Some("inst-app".into()), ..Default::default() },
    )
    .await
    .unwrap();
    let disc1: DiscoveryFile =
        serde_json::from_str(&std::fs::read_to_string(home.path().join("control.json")).unwrap()).unwrap();
    assert_eq!(disc1.protocol, CONTROL_PROTOCOL_VERSION);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(home.path().join("control.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        // World-readable discovery file must be rejected by client.
        std::fs::set_permissions(home.path().join("control.json"), std::fs::Permissions::from_mode(0o644)).unwrap();
        let err = ControlClient::connect(home.path()).await.unwrap_err();
        assert!(matches!(err, ConnectError::PermissionUnsafe(_)), "got {err:?}");
        std::fs::set_permissions(home.path().join("control.json"), std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    drop(srv1);
    let srv2 = ControlServer::bind(
        home.path(),
        ControlServerConfig { origin: DaemonOrigin::DesktopManaged, install_id: Some("inst-app".into()), ..Default::default() },
    )
    .await
    .unwrap();
    let disc2: DiscoveryFile =
        serde_json::from_str(&std::fs::read_to_string(home.path().join("control.json")).unwrap()).unwrap();
    assert_ne!(disc1.instance_id, disc2.instance_id);
    assert_ne!(disc1.secret_hex, disc2.secret_hex);
    drop(srv2);
}

#[tokio::test]
async fn control_server_answers_starting_immediately_then_transitions_to_ready() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();

    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig { origin: DaemonOrigin::DesktopManaged, install_id: Some("app-1".into()), ..Default::default() },
    )
    .await
    .unwrap();

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    let starting = client.get_state().await.unwrap();
    assert_eq!(starting.phase, ServerPhase::Starting);

    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let ready = client.get_state().await.unwrap();
    assert_eq!(ready.phase, ServerPhase::Ready);

    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn concurrent_worker_startup_picks_single_lock_winner_and_clients_attach() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();

    let mut handles = Vec::new();
    for _ in 0..3 {
        let h = home.path().to_path_buf();
        handles.push(tokio::spawn(async move {
            let lock = Lock::acquire(&h)?;
            let srv = ControlServer::bind(&h, ControlServerConfig::default()).await?;
            let d = Arc::new(Daemon::start_with_lock(lock, options(&h, port))?);
            srv.attach_daemon(d.clone());
            Ok::<_, anyhow::Error>((srv, d))
        }));
    }
    let mut winners = Vec::new();
    let mut losers = 0usize;
    for h in handles {
        match h.await.unwrap() {
            Ok(pair) => winners.push(pair),
            Err(_) => losers += 1,
        }
    }
    assert_eq!(winners.len(), 1);
    assert_eq!(losers, 2);

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    assert_eq!(client.get_state().await.unwrap().phase, ServerPhase::Ready);

    let (_srv, daemon) = winners.pop().unwrap();
    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn status_subscription_pushes_snapshot_monotonic_seqs_and_resyncs() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(home.path(), ControlServerConfig::default()).await.unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(None, false, None).await.unwrap();
    let (seq0, _initial) = sub.initial();

    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    ws.send(Message::text(r#"{"t":"welcome","machineId":"m1","heartbeatSec":1,"upgrade":null}"#)).await.unwrap();

    let (seq1, st1) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let (seq, st) = sub.next().await.unwrap().unwrap();
            if matches!(st.conn, Conn::Online { .. }) {
                break (seq, st);
            }
        }
    })
    .await
    .unwrap();
    assert!(seq1 > seq0);
    assert!(matches!(st1.conn, Conn::Online { .. }));

    // Reconnect a fresh subscriber and confirm it gets an authoritative online snapshot immediately.
    drop(sub);
    let sub2 = ControlClient::connect(home.path()).await.unwrap().subscribe_status(None, false, None).await.unwrap();
    assert!(matches!(sub2.initial().1.unwrap().conn, Conn::Online { .. }));

    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn cli_origin_rejects_desktop_lifecycle_rpcs_until_explicit_allow_external_unbind() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server =
        ControlServer::bind(home.path(), ControlServerConfig { origin: DaemonOrigin::CliRun, ..Default::default() })
            .await
            .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    assert_eq!(
        client.set_runtime_mode("any".into(), RuntimeMode::Companion).await.unwrap_err().code(),
        Some(ControlErrorCode::UnauthorizedOrigin)
    );
    assert_eq!(
        client.shutdown_for_unbind(false, Some("any".into())).await.unwrap_err().code(),
        Some(ControlErrorCode::UnauthorizedOrigin)
    );
    client.shutdown_for_unbind(true, None).await.unwrap();
}

#[tokio::test]
async fn companion_disconnect_grace_shuts_down_or_cancels_on_reattach_and_respects_upgrade_lease() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(120),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    client.set_runtime_mode("app-1".into(), RuntimeMode::Companion).await.unwrap();
    let sub1 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-1".into()))
        .await
        .unwrap();

    // Acquire upgrade lease -> dropping controller must keep daemon alive!
    client.acquire_upgrade_lease("app-1".into(), 2_000, Some("gui-1".into()), false).await.unwrap();
    drop(sub1);
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(ControlClient::connect(home.path()).await.is_ok(), "upgrade lease must keep companion alive");

    // Reattach controller & cancel lease, then drop controller -> should shut down after 120ms grace.
    let sub2 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-1".into()))
        .await
        .unwrap();
    client.cancel_upgrade_lease("app-1".into()).await.unwrap();
    drop(sub2);
    drop(client);
    let mut unlocked = false;
    for _ in 0..40 {
        if Lock::acquire(home.path()).is_ok() {
            unlocked = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(unlocked, "companion daemon must shut down once grace expires");
}

#[test]
fn diag_bundle_excludes_control_json_and_redacts_control_secret() {
    let home = tempfile::tempdir().unwrap();
    let secret = "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    let disc = DiscoveryFile {
        port: 12345,
        instance_id: "i1".into(),
        protocol: CONTROL_PROTOCOL_VERSION,
        version: "0.4.39".into(),
        origin: DaemonOrigin::DesktopManaged,
        install_id: None,
        pid: 1,
        started_ms: 1,
        secret_hex: secret.into(),
    };
    std::fs::write(home.path().join("control.json"), serde_json::to_vec(&disc).unwrap()).unwrap();
    std::fs::create_dir_all(gonggong::logs::dir(home.path())).unwrap();
    std::fs::write(
        gonggong::logs::dir(home.path()).join("daemon.2026-12-16.log"),
        format!("2026-12-16 10:00:00 INFO  control secret leaked: {secret}\n"),
    )
    .unwrap();
    let dest = home.path().join("bundle.zip");
    let entries = gonggong::diag::bundle(home.path(), None, &[], &dest).unwrap();
    assert!(!entries.iter().any(|e| e.contains("control.json")), "entries: {entries:?}");

    let mut zip = zip::ZipArchive::new(std::fs::File::open(&dest).unwrap()).unwrap();
    let mut log_txt = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("logs/daemon.2026-12-16.log").unwrap(), &mut log_txt).unwrap();
    assert!(!log_txt.contains(secret), "secret leaked into diag bundle: {log_txt}");
}

#[tokio::test]
async fn set_runtime_mode_keep_alive_resumes_paused_intake() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    client.set_runtime_mode("app-1".into(), RuntimeMode::Companion).await.unwrap();
    client.prepare_companion_quit("app-1".into()).await.unwrap();
    assert!(daemon.intake_gate().is_paused(), "prepare_companion_quit must pause intake");

    client.set_runtime_mode("app-1".into(), RuntimeMode::KeepAlive).await.unwrap();
    assert!(!daemon.intake_gate().is_paused(), "switching back to KeepAlive must resume intake");
    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn confirm_companion_quit_requires_active_unexpired_prepare_state() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            initial_mode: RuntimeMode::Companion,
            prepare_timeout: Duration::from_millis(120),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    let inst = server.instance_id().to_string();

    // Confirm without PrepareCompanionQuit must fail.
    let err = client
        .confirm_companion_quit("app-1".into(), inst.clone(), Some("fake-token".into()), false, None)
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::InvalidState), "confirm without prepare must fail");

    // Prepare -> wrong token -> fail; Prepare -> Cancel -> valid token invalidated.
    let prep1 = client.prepare_companion_quit("app-1".into()).await.unwrap();
    let wrong_err = client
        .confirm_companion_quit("app-1".into(), inst.clone(), Some("wrong".into()), false, None)
        .await
        .unwrap_err();
    assert_eq!(wrong_err.code(), Some(ControlErrorCode::InvalidState), "confirm with wrong token must fail");
    client.cancel_companion_quit("app-1".into()).await.unwrap();
    let err = client
        .confirm_companion_quit("app-1".into(), inst.clone(), Some(prep1.prepare_token), false, None)
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::InvalidState), "confirm after cancel must fail");

    // Prepare -> prepare_timeout expiry -> stale token invalidated and intake resumed.
    let prep_timeout = client.prepare_companion_quit("app-1".into()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(!daemon.intake_gate().is_paused(), "prepare timeout must resume intake");
    let err = client
        .confirm_companion_quit("app-1".into(), inst.clone(), Some(prep_timeout.prepare_token), false, None)
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::InvalidState), "confirm after prepare timeout must fail");

    // Prepare -> SetRuntimeMode(KeepAlive) -> token invalidated.
    client.set_runtime_mode("app-1".into(), RuntimeMode::Companion).await.unwrap();
    let prep_mode = client.prepare_companion_quit("app-1".into()).await.unwrap();
    client.set_runtime_mode("app-1".into(), RuntimeMode::KeepAlive).await.unwrap();
    let err = client
        .confirm_companion_quit("app-1".into(), inst, Some(prep_mode.prepare_token), false, None)
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::InvalidState), "confirm after mode switch must fail");

    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn initial_companion_without_any_controller_shuts_down_after_grace() {
    // Case A: daemon attached immediately, zero controllers ever connect.
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(80),
            initial_mode: RuntimeMode::Companion,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut exited = false;
    for _ in 0..20 {
        if Lock::acquire(home.path()).is_ok() {
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(exited, "initial companion mode must shut down when zero controllers ever connect");

    // Case B: grace expires BEFORE attach_daemon is called; shutdown triggers immediately upon attach_daemon.
    let home2 = tempfile::tempdir().unwrap();
    let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port2 = listener2.local_addr().unwrap().port();
    let lock2 = Lock::acquire(home2.path()).unwrap();
    let server2 = ControlServer::bind(
        home2.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(60),
            initial_mode: RuntimeMode::Companion,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;
    let daemon2 = Arc::new(Daemon::start_with_lock(lock2, options(home2.path(), port2)).unwrap());
    server2.attach_daemon(daemon2.clone());
    let mut exited2 = false;
    for _ in 0..20 {
        if Lock::acquire(home2.path()).is_ok() {
            exited2 = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(exited2, "expired pre-attach companion grace must shut down as soon as daemon attaches");
}

#[tokio::test]
async fn unique_controller_ownership_preserves_same_owner_lease_and_supersedes_old_owner() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(100),
            initial_mode: RuntimeMode::Companion,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    let mut sub_a1 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-a".into()))
        .await
        .unwrap();
    client
        .acquire_upgrade_lease("app-1".into(), 5_000, Some("gui-a".into()), false)
        .await
        .unwrap();

    // Same controller reconnecting preserves the active upgrade lease and supersedes old socket cleanly.
    let sub_a2 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-a".into()))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_millis(600), async {
        while let Some(Ok(_)) = sub_a1.next().await {}
    })
    .await
    .expect("older socket must close promptly when superseded");
    drop(sub_a1);
    drop(sub_a2);

    // Wait longer than 100ms companion_grace: same-owner reconnect must NOT have cleared the 5s lease!
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(
        ControlClient::connect(home.path()).await.is_ok(),
        "same-owner controller reconnect must preserve active upgrade lease"
    );

    // Different controller owner takes over -> supersedes and clears old owner's upgrade lease.
    let sub_b = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-b".into()))
        .await
        .unwrap();
    drop(sub_b);
    drop(client);

    let mut exited = false;
    for _ in 0..30 {
        if Lock::acquire(home.path()).is_ok() {
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(exited, "new controller takeover must clear old owner's lease and allow grace shutdown on drop");
}

#[tokio::test]
async fn acquire_upgrade_lease_with_require_idle_rejects_active_service_or_preview() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(120),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    ws.send(Message::text(r#"{"t":"welcome","machineId":"m1","heartbeatSec":1,"tunnel":true,"upgrade":null}"#))
        .await
        .unwrap();
    ws.send(Message::text(r#"{"t":"previews.sync","previews":[{"id":"pv-1","port":18080}]}"#))
        .await
        .unwrap();

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while client.get_state().await.unwrap().workload.previews == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(client.get_state().await.unwrap().workload.runs, 0);

    let err = client
        .acquire_upgrade_lease("app-1".into(), 5_000, Some("gui-1".into()), true)
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::WorkloadChanged));
    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn same_owner_reconnect_and_disconnect_preserves_upgrade_lease_natural_expiry() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();

    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            companion_grace: Duration::from_millis(60),
            initial_mode: RuntimeMode::Companion,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let _sub1 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-1".into()))
        .await
        .unwrap();
    let mut client = ControlClient::connect(home.path()).await.unwrap();
    client
        .acquire_upgrade_lease("app-1".into(), 260, Some("gui-1".into()), true)
        .await
        .unwrap();

    // Same controller owner reconnects before natural lease expiry, then disconnects cleanly.
    let sub2 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, Some("gui-1".into()))
        .await
        .unwrap();
    drop(_sub1);
    drop(sub2);
    drop(client);

    // At +120ms (> 60ms grace, < 260ms lease): worker must STILL be alive.
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(
        ControlClient::connect(home.path()).await.is_ok(),
        "upgrade lease must keep worker alive past companion grace after same-owner reconnect"
    );

    // After natural 260ms lease expires, worker MUST shut down automatically and release daemon.lock.
    let mut exited = false;
    for _ in 0..40 {
        if Lock::acquire(home.path()).is_ok() {
            exited = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(exited, "upgrade lease natural expiry must shut down worker even after same-owner reconnect");
}

#[tokio::test]
async fn shutdown_for_unbind_during_starting_prevents_ws_connect_and_releases_lock() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    for mode in [RuntimeMode::KeepAlive, RuntimeMode::Companion] {
        let home = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let ws_accepts = Arc::new(AtomicUsize::new(0));
        let ws_accepts_bg = Arc::clone(&ws_accepts);
        let accept_task = tokio::spawn(async move {
            while let Ok((s, _)) = listener.accept().await {
                ws_accepts_bg.fetch_add(1, Ordering::SeqCst);
                drop(s);
            }
        });

        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::DesktopManaged,
                install_id: Some("app-1".into()),
                initial_mode: mode,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let mut opts = options(home.path(), port);
        opts.attach_gate = Some(server.attach_gate());
        let lock = Lock::acquire(home.path()).unwrap();
        let daemon = Arc::new(Daemon::start_with_lock(lock, opts).unwrap());

        // Request shutdown while server is still in Starting (before attach_daemon).
        let mut client = ControlClient::connect(home.path()).await.unwrap();
        assert_eq!(client.get_state().await.unwrap().phase, ServerPhase::Starting);
        client.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
        // A concurrent controller claim or mode switch must NOT cancel unbind shutdown.
        let sub = ControlClient::connect(home.path())
            .await
            .unwrap()
            .subscribe_status(Some("app-1".into()), true, Some("gui-1".into()))
            .await
            .unwrap();

        server.attach_daemon(daemon.clone());
        let stopped = tokio::time::timeout(Duration::from_secs(5), daemon.wait_shared())
            .await
            .expect("daemon must exit promptly after pre-attach ShutdownForUnbind");
        assert!(stopped.is_none());
        assert_eq!(
            ws_accepts.load(Ordering::SeqCst),
            0,
            "daemon must NEVER connect to WS after ShutdownForUnbind during Starting (mode={mode:?})"
        );
        // A concurrent test's fork may briefly hold an inherited fd until exec closes O_CLOEXEC.
        let mut lock_released = false;
        for _ in 0..50 {
            if Lock::acquire(home.path()).is_ok() {
                lock_released = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            lock_released,
            "daemon.lock must be released after pre-attach ShutdownForUnbind (mode={mode:?})"
        );
        drop(sub);
        tokio::time::timeout(Duration::from_secs(2), async {
            while home.path().join("control.json").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("discovery file must be removed once exited");
        accept_task.abort();
    }
}

#[tokio::test]
async fn concurrent_prepare_companion_quit_always_keeps_recovery_timer_for_latest_token() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();

    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            initial_mode: RuntimeMode::Companion,
            companion_grace: Duration::from_secs(30),
            prepare_timeout: Duration::from_millis(180),
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut clients = Vec::new();
    for _ in 0..8 {
        clients.push(ControlClient::connect(home.path()).await.unwrap());
    }
    let results = futures_util::future::join_all(
        clients.iter_mut().map(|c| c.prepare_companion_quit("app-1".into())),
    )
    .await;
    assert!(results.iter().all(|r| r.is_ok()));
    assert!(daemon.intake_gate().is_paused());

    // Without confirming, the latest prepare timer MUST resume intake after 180ms.
    tokio::time::timeout(Duration::from_secs(2), async {
        while daemon.intake_gate().is_paused() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("latest concurrent PrepareCompanionQuit timer must resume intake after prepare_timeout");
    daemon.shutdown_handle().request();
}

#[tokio::test]
async fn acquire_upgrade_lease_require_idle_pauses_intake_atomically_until_cleared() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let lock = Lock::acquire(home.path()).unwrap();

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
    let daemon = Arc::new(Daemon::start_with_lock(lock, options(home.path(), port)).unwrap());
    server.attach_daemon(daemon.clone());

    let mut client = ControlClient::connect(home.path()).await.unwrap();
    client
        .acquire_upgrade_lease("app-1".into(), 5_000, Some("gui-1".into()), true)
        .await
        .unwrap();
    assert!(
        daemon.intake_gate().is_paused(),
        "acquire_upgrade_lease must hold intake paused so concurrent RunStart defers until install decision"
    );

    client.cancel_upgrade_lease("app-1".into()).await.unwrap();
    assert!(
        !daemon.intake_gate().is_paused(),
        "cancel_upgrade_lease must resume paused intake"
    );
    daemon.shutdown_handle().request();
}
