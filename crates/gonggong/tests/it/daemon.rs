use futures_util::{SinkExt, StreamExt};
use gonggong::config::Config;
use gonggong::daemon::{Daemon, Options};
use gonggong::lock::{Lock, LockError};
use gonggong::protocol::RejectReason;
use gonggong::service::Fatal;
use gonggong::status::{Conn, Status};
use std::path::Path;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;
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
        attach_gate: None,
        candidate_verify: false,
        skip_agent_probe: true,
    }
}

async fn until(rx: &mut watch::Receiver<Status>, what: &str, f: impl Fn(&Status) -> bool) -> Status {
    let got = tokio::time::timeout(Duration::from_secs(5), rx.wait_for(|s| f(s))).await.map(|s| s.unwrap().clone());
    got.unwrap_or_else(|_| panic!("timed out waiting for {what}: {:?}", rx.borrow()))
}

async fn text(
    ws: &mut (impl StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin),
) -> serde_json::Value {
    loop {
        if let Message::Text(t) = ws.next().await.unwrap().unwrap() {
            return serde_json::from_str(&t).unwrap();
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

#[test]
fn the_lock_admits_one_daemon_per_home_until_released() {
    gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
    let home = tempfile::tempdir().unwrap();
    let lock = Lock::acquire(home.path()).unwrap();
    assert_eq!(std::fs::read_to_string(home.path().join("daemon.lock")).unwrap(), std::process::id().to_string());
    let err = Lock::acquire(home.path()).err().expect("second acquire must fail");
    assert!(matches!(err, LockError::Held { pid: Some(p) } if p == std::process::id()));
    assert!(err.to_string().contains("已有共工客户端在运行"), "{err}");
    drop(lock);
    // A child forked by a concurrent test may briefly share the descriptor until it execs.
    let reacquired = (0..50).any(|_| {
        Lock::acquire(home.path()).is_ok() || {
            std::thread::sleep(Duration::from_millis(20));
            false
        }
    });
    assert!(reacquired);
}

#[tokio::test]
async fn reports_connection_heartbeat_latency_reconnects_and_wipes_on_revoke() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("workspaces/g1/b1/_empty")).unwrap();
    std::fs::create_dir_all(home.path().join("backups/g1")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let opts = options(home.path(), port);
    opts.config.save_to(home.path()).unwrap();

    let daemon = Daemon::start(opts).unwrap();
    let mut rx = daemon.subscribe();
    assert!(matches!(daemon.status().conn, Conn::Connecting | Conn::Offline { .. }));
    let again = Daemon::start(options(home.path(), port)).err().expect("a second daemon on the same home must refuse");
    assert!(again.to_string().contains("已有共工客户端在运行"), "{again}");

    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    assert_eq!(text(&mut ws).await["t"], "hello");
    ws.send(Message::text(r#"{"t":"welcome","machineId":"m1","heartbeatSec":1,"upgrade":null}"#)).await.unwrap();
    let online = until(&mut rx, "online", |s| matches!(s.conn, Conn::Online { .. })).await;
    assert_eq!(online.heartbeat_sec, Some(1));
    assert_eq!(text(&mut ws).await["t"], "heartbeat"); // reading also answers the daemon's ping
    let beat =
        until(&mut rx, "heartbeat and latency", |s| s.last_heartbeat_ms.is_some() && s.latency_ms.is_some()).await;
    assert!(beat.last_heartbeat_ms.unwrap() <= now_ms());

    drop(ws);
    let offline = until(&mut rx, "offline", |s| matches!(s.conn, Conn::Offline { .. })).await;
    let Conn::Offline { retry_at_ms, .. } = offline.conn else { unreachable!() };
    assert!(retry_at_ms > now_ms() - 100, "next retry lies ahead");

    let (s, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    assert_eq!(text(&mut ws).await["t"], "hello");
    ws.send(Message::text(r#"{"t":"reject","reason":"revoked","message":"machine token revoked"}"#)).await.unwrap();
    let stopped = tokio::time::timeout(Duration::from_secs(5), daemon.wait()).await.unwrap();
    assert!(matches!(stopped.fatal, Fatal::Rejected { reason: RejectReason::Revoked, .. }));
    assert!(stopped.wiped.contains(&home.path().join("workspaces/g1")));
    assert!(!home.path().join("config.json").exists());
    assert!(home.path().join("backups/g1").exists());
    let Conn::Rejected { reason, wiped, .. } = rx.borrow().conn.clone() else { panic!("not rejected") };
    assert_eq!(reason, RejectReason::Revoked);
    assert_eq!(wiped.len(), 2);

    // The lock is released once the daemon stopped; a concurrent test's fork may briefly share it until it execs.
    let restarted = (0..50).find_map(|_| {
        Daemon::start(options(home.path(), port)).ok().or_else(|| {
            std::thread::sleep(Duration::from_millis(20));
            None
        })
    });
    restarted.expect("the lock is released once the daemon stopped").stop();
}

#[tokio::test]
async fn a_protocol_reject_stops_without_wiping() {
    let home = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let opts = options(home.path(), port);
    opts.config.save_to(home.path()).unwrap();
    let daemon = Daemon::start(opts).unwrap();
    let (out, _) = gonggong::service::Outbox::channel();
    std::fs::write(root.path().join("index.html"), "ok").unwrap();
    let site_port = daemon
        .engine()
        .services()
        .start_static(
            gonggong::hosted::Scope {
                group_id: "g1".into(),
                bot_id: "b1".into(),
                run_id: None,
                root: root.path().to_path_buf(),
                out,
            },
            "site",
            ".",
        )
        .await
        .unwrap();
    assert!(std::net::TcpStream::connect(("127.0.0.1", site_port)).is_ok());

    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    text(&mut ws).await;
    ws.send(Message::text(r#"{"t":"reject","reason":"protocol","message":"需要协议 v2"}"#)).await.unwrap();
    let mut rx = daemon.subscribe();
    let s = until(&mut rx, "rejected", |s| matches!(s.conn, Conn::Rejected { .. })).await;
    assert!(
        matches!(s.conn, Conn::Rejected { reason: RejectReason::Protocol, ref message, ref wiped } if message == "需要协议 v2" && wiped.is_empty())
    );
    let stopped = tokio::time::timeout(Duration::from_secs(5), daemon.wait()).await.unwrap();
    assert!(matches!(stopped.fatal, Fatal::Rejected { reason: RejectReason::Protocol, .. }));
    assert!(home.path().join("config.json").exists());
    assert!(std::net::TcpStream::connect(("127.0.0.1", site_port)).is_err(), "hosted service must stop on fatal reject");
    let fatal = gonggong::config::LastFatal::load(home.path()).unwrap().expect("last-fatal.json recorded");
    assert_eq!(fatal.reason, RejectReason::Protocol);
}

#[tokio::test]
async fn revoked_reject_stops_hosted_services_and_terminals_before_wiping() {
    let home = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("workspaces/g1/b1/_empty")).unwrap();
    std::fs::write(root.path().join("index.html"), "hi").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let opts = options(home.path(), port);
    opts.config.save_to(home.path()).unwrap();
    let daemon = Daemon::start(opts).unwrap();
    let (out, _) = gonggong::service::Outbox::channel();
    let site_port = daemon
        .engine()
        .services()
        .start_static(
            gonggong::hosted::Scope {
                group_id: "g1".into(),
                bot_id: "b1".into(),
                run_id: None,
                root: root.path().to_path_buf(),
                out,
            },
            "site",
            ".",
        )
        .await
        .unwrap();
    #[cfg(unix)]
    let term_id = {
        let id = "term-revoke-1".to_string();
        let _att = daemon
            .engine()
            .terminals()
            .open(gonggong::protocol::TerminalOpen {
                action: gonggong::protocol::TerminalOpenAction::Create,
                session_id: id.clone(),
                group_id: "g1".into(),
                bot_id: "b1".into(),
                workspace: gonggong::protocol::WorkspaceSpec {
                    repo: None,
                    cd_path: Some(root.path().to_string_lossy().into_owned()),
                    protect_base: false,
                    extra_dirs: vec![],
                    extra_repos: vec![],
                    allow_worktree: None,
                    ..Default::default()
                },
                cols: 80,
                rows: 24,
                after: 0,
                cwd: None,
            })
            .await
            .unwrap();
        id
    };
    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    text(&mut ws).await;
    ws.send(Message::text(r#"{"t":"reject","reason":"revoked","message":"machine token revoked"}"#)).await.unwrap();
    let engine = daemon.engine();
    let stopped = tokio::time::timeout(Duration::from_secs(5), daemon.wait()).await.unwrap();
    assert!(matches!(stopped.fatal, Fatal::Rejected { reason: RejectReason::Revoked, .. }));
    assert!(std::net::TcpStream::connect(("127.0.0.1", site_port)).is_err(), "hosted service must stop on revoke");
    assert!(!home.path().join("workspaces/g1").exists());
    #[cfg(unix)]
    assert_ne!(
        engine.terminals().head(&term_id).await.unwrap().status,
        gonggong::protocol::TerminalStatus::Running,
        "terminal must stop on revoke"
    );
    let fatal = gonggong::config::LastFatal::load(home.path()).unwrap().expect("last-fatal.json recorded");
    assert_eq!(fatal.reason, RejectReason::Revoked);
}

#[cfg(unix)]
#[tokio::test]
async fn shutdown_waits_for_active_agent_process_exit_before_releasing_lock() {
    use gonggong::protocol::*;
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let pid_file = home.path().join("agent.pid");
    let wrap = home.path().join("agent-wrap.sh");
    let mock = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/mock-agent/agent.js");
    std::fs::write(
        &wrap,
        format!("#!/bin/sh\necho $$ > '{}'\nexec node '{}' \"$@\"\n", pid_file.display(), mock.display()),
    )
    .unwrap();
    std::fs::set_permissions(&wrap, std::fs::Permissions::from_mode(0o755)).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut opts = options(home.path(), port);
    opts.adapter_cmd = Some(format!("sh {}", wrap.display()));
    let daemon = Daemon::start(opts).unwrap();

    let (s, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    text(&mut ws).await;
    ws.send(Message::text(r#"{"t":"welcome","machineId":"m1","heartbeatSec":10,"tunnel":false,"release":true}"#))
        .await
        .unwrap();

    let run_start = ServerToDaemon::RunStart(Box::new(RunStart {
        run_id: "r-hang".into(),
        group_id: "g1".into(),
        group_name: "Group".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "Bot".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
            model: None,
            effort: None,
            approval: Approval::Ask,
            allowlist: vec![],
            always_allow: vec![],
            ai_review: false,
            git: None,
            agent_settings: Default::default(),
        },
        workspace: WorkspaceSpec {
            repo: None,
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: None,
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
        prompt: RunPrompt {
            text: "mock:hang".into(),
            triggered_by: "王磊".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
    }));
    ws.send(Message::text(serde_json::to_string(&run_start).unwrap())).await.unwrap();

    // Wait until mock:hang has actually started streaming ("working "), proving the agent child is mid-turn.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let msg = text(&mut ws).await;
            match serde_json::from_value::<DaemonToServer>(msg.clone()) {
                Ok(DaemonToServer::RunEvent { event: RunEvent::Text { .. }, .. }) => break,
                Ok(DaemonToServer::RunDone(done)) => panic!("run finished unexpectedly before shutdown: {done:?}"),
                _ => {}
            }
        }
    })
    .await
    .expect("mock agent did not start streaming");

    let pid: u32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();

    let engine = daemon.engine();
    assert_eq!(engine.workload_summary().runs, 1);

    daemon.shutdown_handle().request();
    assert!(tokio::time::timeout(Duration::from_secs(12), daemon.wait_shared()).await.is_ok());

    assert_eq!(engine.workload_summary().runs, 0, "active/cancelling runs must finish before daemon lock releases");
    // AcpAgent's kill_on_drop sends SIGKILL synchronously on drop; macOS may briefly report `E` (P_WEXIT, exiting)
    // in `ps` for a few milliseconds while kernel exit teardown completes before entering `Z` or disappearing.
    let mut stat = String::new();
    let mut alive = true;
    for _ in 0..50 {
        let ps = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "stat="])
            .output()
            .unwrap();
        stat = String::from_utf8_lossy(&ps.stdout).into_owned();
        alive = !stat.trim().is_empty() && !stat.trim().starts_with('Z');
        if !alive {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    if alive {
        let _ = std::process::Command::new("kill").args(["-KILL", &pid.to_string()]).status();
    }
    assert!(!alive, "agent process {pid} was still running (stat={stat:?}) after Daemon shutdown returned");
}

#[tokio::test]
async fn skip_agent_probe_omits_host_cli_detection_and_background_probes() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let opts = options(home.path(), port);
    assert!(opts.skip_agent_probe);
    let daemon = Daemon::start(opts).unwrap();
    let (s, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
    let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
    let hello = text(&mut ws).await;
    assert_eq!(hello["t"], "hello");
    assert_eq!(hello["agents"].as_array().unwrap().len(), 0);
    assert!(!home.path().join("adapters").exists());
    daemon.stop();
}
