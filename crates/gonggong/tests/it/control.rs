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
        adapter_cmd: None,
        self_upgrade: false,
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

    let mut sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(None, false).await.unwrap();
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
    let sub2 = ControlClient::connect(home.path()).await.unwrap().subscribe_status(None, false).await.unwrap();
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
        .subscribe_status(Some("app-1".into()), true)
        .await
        .unwrap();

    // Acquire upgrade lease -> dropping controller must keep daemon alive!
    client.acquire_upgrade_lease("app-1".into(), 2_000).await.unwrap();
    drop(sub1);
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(ControlClient::connect(home.path()).await.is_ok(), "upgrade lease must keep companion alive");

    // Reattach controller & cancel lease, then drop controller -> should shut down after 120ms grace.
    let sub2 = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true)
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
