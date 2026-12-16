use futures_util::{SinkExt, StreamExt};
use gonggong::config::{Config, LastFatal};
use gonggong::control::client::ControlClient;
use gonggong::control::ControlErrorCode;
use gonggong::desktop_bin::{self, BinState, SwitchStage, load_state, save_state};
use gonggong::lock::Lock;
use gonggong::protocol::{
    AgentKind, Approval, ContextMessage, DaemonToServer, PreviewPort, RejectReason, RunBot, RunPrompt, RunStart,
    ServerToDaemon, Tier, UpgradeInfo, WorkspaceSpec,
};
use gonggong::status::{Conn, WorkloadSummary};
use gonggong::supervisor::{EXIT_LOCK_HELD, EXIT_VERSION_SWITCH, UNINSTALL_BUSY_EXIT, UnbindIntent};
use gonggong::tunnel::{Frame, FrameType};
use gonggong::protocol::{TunnelOpen, TunnelTarget};
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, mpsc};
use tokio_tungstenite::tungstenite::Message;

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn gg_bin() -> &'static str {
    env!("CARGO_BIN_EXE_gg")
}

fn mock_agent_cmd() -> String {
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/mock-agent/agent.js");
    format!("node {}", agent.display())
}

fn write_config(home: &Path, server: &str) {
    let cfg = Config {
        server: server.into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "王磊".into(),
        tls_trust: None,
    };
    std::fs::write(home.join("config.json"), serde_json::to_vec(&cfg).unwrap()).unwrap();
}

fn sample_run(run_id: &str, text: &str) -> RunStart {
    RunStart {
        run_id: run_id.into(),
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
            text: text.into(),
            triggered_by: "王磊".into(),
            context: vec![ContextMessage {
                seq: 1,
                author: "王磊".into(),
                kind: "user".into(),
                body: text.into(),
                at: "2026-12-16T00:00:00Z".into(),
                attachments: vec![],
            }],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
    }
}

fn spawn_gg(home: &Path, args: &[&str]) -> Child {
    let mut cmd = Command::new(gg_bin());
    cmd.args(args)
        .env("GONGGONG_HOME", home)
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    cmd.spawn().unwrap()
}

async fn connect_control(home: &Path) -> ControlClient {
    for _ in 0..80 {
        if let Ok(c) = ControlClient::connect(home).await {
            return c;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out connecting to ControlClient at {}", home.display());
}

async fn wait_exit(mut child: Child) -> i32 {
    tokio::time::timeout(Duration::from_secs(10), async move {
        loop {
            if let Some(st) = child.try_wait().unwrap() {
                return st.code().unwrap_or(1);
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("child process did not exit in time")
}

async fn start_preview_http_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((s, _)) = listener.accept().await else { break };
            tokio::spawn(async move {
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(
                        TokioIo::new(s),
                        service_fn(|_req: Request<Incoming>| async {
                            Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from("preview-ok"))))
                        }),
                    )
                    .await;
            });
        }
    });
    port
}

#[derive(Clone, Default)]
struct MockWsState {
    ws_connects: Arc<AtomicUsize>,
    tunnel_connects: Arc<AtomicUsize>,
    run_done: Arc<Mutex<HashMap<String, String>>>,
    run_notify: Arc<Notify>,
    ws_outbound: Arc<Mutex<Option<mpsc::UnboundedSender<Message>>>>,
    tunnel_ws: Arc<Mutex<Option<mpsc::UnboundedSender<Message>>>>,
    tunnel_in: Arc<Mutex<Vec<Frame>>>,
    tunnel_notify: Arc<Notify>,
    inject_on_close: Arc<Mutex<Option<ServerToDaemon>>>,
    drop_raw_on_close: Arc<AtomicBool>,
    reject_first_protocol: Arc<Mutex<Option<UpgradeInfo>>>,
    download_bytes: Arc<Mutex<Vec<u8>>>,
}

/// Delays delivering a client WebSocket Close frame (`0x88`) until any injected `ServerToDaemon`
/// message has been pushed through `tungstenite`'s write half before `tungstenite` queues its Close echo.
struct CloseInterceptStream {
    inner: TcpStream,
    armed: Arc<AtomicBool>,
    inject_pending: Arc<Mutex<Option<ServerToDaemon>>>,
    client_close_seen: Arc<Notify>,
    hold_until: Option<tokio::time::Instant>,
    deferred: Vec<u8>,
}

impl AsyncRead for CloseInterceptStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        if let Some(until) = self.hold_until {
            if tokio::time::Instant::now() < until {
                let waker = cx.waker().clone();
                tokio::spawn(async move {
                    tokio::time::sleep_until(until).await;
                    waker.wake();
                });
                return Poll::Pending;
            }
            self.hold_until = None;
        }
        if !self.deferred.is_empty() {
            let take = self.deferred.len().min(buf.remaining());
            buf.put_slice(&self.deferred[..take]);
            self.deferred.drain(..take);
            return Poll::Ready(Ok(()));
        }
        if self.armed.load(Ordering::Acquire) && self.inject_pending.lock().unwrap().is_some() {
            let mut tmp = [0u8; 4096];
            let max = tmp.len().min(buf.remaining());
            let mut tbuf = ReadBuf::new(&mut tmp[..max]);
            match Pin::new(&mut self.inner).poll_read(cx, &mut tbuf) {
                Poll::Ready(Ok(())) => {
                    let got = tbuf.filled();
                    if !got.is_empty() && got[0] == 0x88 {
                        self.deferred.extend_from_slice(got);
                        self.client_close_seen.notify_waiters();
                        let until = tokio::time::Instant::now() + Duration::from_millis(60);
                        self.hold_until = Some(until);
                        let waker = cx.waker().clone();
                        tokio::spawn(async move {
                            tokio::time::sleep_until(until).await;
                            waker.wake();
                        });
                        return Poll::Pending;
                    }
                    buf.put_slice(got);
                    return Poll::Ready(Ok(()));
                }
                other => return other,
            }
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for CloseInterceptStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

async fn peek_request_path(stream: &TcpStream) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    let mut peek = [0u8; 512];
    loop {
        let n = stream.peek(&mut peek).await.unwrap_or(0);
        if n == 0 || n == peek.len() || peek[..n].contains(&b'\n') || tokio::time::Instant::now() >= deadline {
            let head = String::from_utf8_lossy(&peek[..n]);
            return head.split_whitespace().nth(1).unwrap_or("/").to_string();
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn start_mock_server(state: MockWsState) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { break };
            let st = state.clone();
            tokio::spawn(async move {
                // Peek the full request line to dispatch WebSocket vs HTTP download without dropping unread request bytes.
                let path = peek_request_path(&stream).await;
                if path == "/downloads/gg-next" {
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(
                            TokioIo::new(stream),
                            service_fn(move |_req: Request<Incoming>| {
                                let body = st.download_bytes.lock().unwrap().clone();
                                async move { Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from(body)))) }
                            }),
                        )
                        .await;
                    return;
                }
                if path.starts_with("/ws/daemon/tunnel") {
                    st.tunnel_connects.fetch_add(1, Ordering::SeqCst);
                    let Ok(ws) = tokio_tungstenite::accept_async(stream).await else { return };
                    let (mut sink, mut rx) = ws.split();
                    let (tx, mut out_rx) = mpsc::unbounded_channel();
                    *st.tunnel_ws.lock().unwrap() = Some(tx);
                    st.tunnel_notify.notify_waiters();
                    loop {
                        tokio::select! {
                            Some(m) = out_rx.recv() => {
                                if sink.send(m).await.is_err() { break; }
                            }
                            msg = rx.next() => match msg {
                                Some(Ok(Message::Binary(b))) => {
                                    if let Ok(f) = Frame::decode(b) {
                                        st.tunnel_in.lock().unwrap().push(f);
                                        st.tunnel_notify.notify_waiters();
                                    }
                                }
                                Some(Ok(Message::Ping(p))) => {
                                    let _ = sink.send(Message::Pong(p)).await;
                                }
                                Some(Ok(Message::Close(_))) | None => break,
                                _ => {}
                            }
                        }
                    }
                    return;
                }

                st.ws_connects.fetch_add(1, Ordering::SeqCst);
                let armed = Arc::new(AtomicBool::new(false));
                let close_seen = Arc::new(Notify::new());
                let wrapped = CloseInterceptStream {
                    inner: stream,
                    armed: Arc::clone(&armed),
                    inject_pending: Arc::clone(&st.inject_on_close),
                    client_close_seen: Arc::clone(&close_seen),
                    hold_until: None,
                    deferred: Vec::new(),
                };
                let Ok(mut ws) = tokio_tungstenite::accept_async(wrapped).await else { return };
                let Some(Ok(Message::Text(hello_txt))) = ws.next().await else { return };
                let _hello: serde_json::Value = serde_json::from_str(&hello_txt).unwrap();

                let reject = st.reject_first_protocol.lock().unwrap().take();
                if let Some(info) = reject {
                    let rej = serde_json::json!({
                        "t": "reject",
                        "reason": "protocol",
                        "message": "upgrade required",
                        "upgrade": info,
                    });
                    let _ = ws.send(Message::text(rej.to_string())).await;
                    let _ = ws.close(None).await;
                    return;
                }

                let welcome = serde_json::json!({
                    "t": "welcome",
                    "machineId": "m1",
                    "heartbeatSec": 10,
                    "tunnel": true,
                    "release": true,
                });
                ws.send(Message::text(welcome.to_string())).await.unwrap();
                armed.store(true, Ordering::Release);

                let (tx, mut out_rx) = mpsc::unbounded_channel();
                *st.ws_outbound.lock().unwrap() = Some(tx);
                st.run_notify.notify_waiters();

                let (mut sink, mut rx) = ws.split();
                loop {
                    tokio::select! {
                        Some(m) = out_rx.recv() => {
                            if sink.send(m).await.is_err() { break; }
                        }
                        _ = close_seen.notified() => {
                            let injected = st.inject_on_close.lock().unwrap().take();
                            if let Some(msg) = injected {
                                let _ = sink.send(Message::text(serde_json::to_string(&msg).unwrap())).await;
                            }
                        }
                        incoming = rx.next() => match incoming {
                            Some(Ok(Message::Text(t))) => {
                                if let Ok(DaemonToServer::RunDone(done)) = serde_json::from_str::<DaemonToServer>(&t) {
                                    let outcome = format!("{:?}", done.outcome);
                                    st.run_done.lock().unwrap().insert(done.run_id, outcome);
                                    st.run_notify.notify_waiters();
                                }
                            }
                            Some(Ok(Message::Close(_))) => {
                                if st.drop_raw_on_close.swap(false, Ordering::SeqCst) {
                                    drop(sink);
                                    drop(rx);
                                    return;
                                }
                                let _ = sink.flush().await;
                                let _ = sink.close().await;
                                break;
                            }
                            Some(Ok(Message::Ping(p))) => {
                                let _ = sink.send(Message::Pong(p)).await;
                            }
                            Some(Ok(_)) => {}
                            Some(Err(_)) | None => break,
                        }
                    }
                }
            });
        }
    });
    port
}

async fn send_ws(state: &MockWsState, msg: &ServerToDaemon) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(tx) = state.ws_outbound.lock().unwrap().as_ref().cloned() {
            tx.send(Message::text(serde_json::to_string(msg).unwrap())).unwrap();
            return;
        }
        tokio::time::timeout_at(deadline, state.run_notify.notified())
            .await
            .expect("timed out waiting for daemon WS");
    }
}

async fn wait_run_done(state: &MockWsState, run_id: &str) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(res) = state.run_done.lock().unwrap().get(run_id).cloned() {
            return res;
        }
        tokio::time::timeout_at(deadline, state.run_notify.notified())
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for RunDone {run_id}"));
    }
}

async fn open_preview_and_check(state: &MockWsState, stream_id: u32, preview_port: u16) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let tx = loop {
        if let Some(tx) = state.tunnel_ws.lock().unwrap().as_ref().cloned() {
            break tx;
        }
        tokio::time::timeout_at(deadline, state.tunnel_notify.notified())
            .await
            .expect("timed out waiting for tunnel WS");
    };
    let open = TunnelOpen {
        target: TunnelTarget::Preview { preview_id: "pv-1".into(), port: preview_port },
        method: "GET".into(),
        path: "/".into(),
        headers: vec![("host".into(), format!("127.0.0.1:{preview_port}"))],
        upgrade: false,
    };
    tx.send(Message::Binary(
        Frame { stream_id, kind: FrameType::Open, payload: Bytes::from(serde_json::to_vec(&open).unwrap()) }.encode(),
    ))
    .unwrap();
    tx.send(Message::Binary(Frame { stream_id, kind: FrameType::End, payload: Bytes::new() }.encode())).unwrap();

    let mut body = Vec::new();
    let mut got_end = false;
    while !got_end {
        assert!(tokio::time::Instant::now() < deadline, "timed out waiting preview response");
        let drained: Vec<Frame> = {
            let mut frames = state.tunnel_in.lock().unwrap();
            let mut rest = Vec::new();
            let mut mine = Vec::new();
            for f in frames.drain(..) {
                if f.stream_id == stream_id {
                    mine.push(f);
                } else {
                    rest.push(f);
                }
            }
            *frames = rest;
            mine
        };
        for f in drained {
            match f.kind {
                FrameType::Data => body.extend_from_slice(&f.payload),
                FrameType::End => {
                    got_end = true;
                    break;
                }
                _ => {}
            }
        }
        if !got_end {
            tokio::time::timeout_at(deadline, state.tunnel_notify.notified())
                .await
                .expect("timed out waiting preview response");
        }
    }
    String::from_utf8(body).unwrap()
}

#[tokio::test]
async fn keep_alive_quit_preserves_ws_active_run_and_hosted_preview() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    let preview_port = start_preview_http_server().await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let agent_cmd = mock_agent_cmd();
    let child = spawn_gg(
        home.path(),
        &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent", "--adapter-cmd", &agent_cmd],
    );

    let mut client = connect_control(home.path()).await;
    let mut sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(Some("app-1".into()), true, None).await.unwrap();
    while !matches!(sub.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    // Sync allowed HTTP preview & dispatch active run.
    send_ws(&ws_state, &ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "pv-1".into(), port: preview_port }] }).await;
    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(sample_run("r-keep", "mock:delay 600 mock:say kept")))).await;

    // Wait until daemon reports 1 active run.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let st = client.get_state().await.unwrap();
            if st.workload.runs >= 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();

    // Simulate desktop GUI quit in KeepAlive mode by dropping all IPC connections.
    drop(sub);
    drop(client);
    tokio::time::sleep(Duration::from_millis(120)).await;

    // WS never reconnected, preview tunnel still serves HTTP 200, and active run finishes cleanly.
    assert_eq!(ws_state.ws_connects.load(Ordering::SeqCst), 1);
    assert_eq!(open_preview_and_check(&ws_state, 10, preview_port).await, "preview-ok");
    let outcome = wait_run_done(&ws_state, "r-keep").await;
    assert_eq!(outcome, "Completed");
    assert_eq!(ws_state.ws_connects.load(Ordering::SeqCst), 1);

    let mut client = connect_control(home.path()).await;
    client.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child).await, 0);
}

#[tokio::test]
async fn companion_quit_handshake_rechecks_workload_and_respects_upgrade_lease() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let agent_cmd = mock_agent_cmd();
    let mut cmd = Command::new(gg_bin());
    cmd.args(["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion", "--adapter-cmd", &agent_cmd])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_COMPANION_GRACE_MS", "150")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let child = cmd.spawn().unwrap();
    let mut client = connect_control(home.path()).await;
    let sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(Some("app-1".into()), true, Some("gui-1".into())).await.unwrap();

    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(sample_run("r-comp", "mock:delay 700 mock:say hi")))).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while client.get_state().await.unwrap().workload.runs == 0 {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();

    let prep = client.prepare_companion_quit("app-1".into()).await.unwrap();
    assert_eq!(prep.workload.runs, 1);

    // Non-force confirm while busy must fail with WorkloadChanged (while keeping token & paused state).
    let err = client
        .confirm_companion_quit(
            "app-1".into(),
            prep.instance_id.clone(),
            Some(prep.prepare_token.clone()),
            false,
            Some(WorkloadSummary::default()),
        )
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ControlErrorCode::WorkloadChanged));
    client.cancel_companion_quit("app-1".into()).await.unwrap();
    let post_cancel = client
        .confirm_companion_quit("app-1".into(), prep.instance_id.clone(), Some(prep.prepare_token), true, None)
        .await
        .unwrap_err();
    assert_eq!(post_cancel.code(), Some(ControlErrorCode::InvalidState));

    // Acquire 60s upgrade lease and drop controller -> daemon stays alive well beyond 150ms grace.
    client.acquire_upgrade_lease("app-1".into(), 60_000, Some("gui-1".into()), false).await.unwrap();
    drop(sub);
    tokio::time::sleep(Duration::from_millis(450)).await;
    assert!(ControlClient::connect(home.path()).await.is_ok(), "upgrade lease must block 150ms companion grace");

    // Cancel lease, prepare fresh quit token, and force quit -> daemon exits cleanly (0).
    let mut client = connect_control(home.path()).await;
    client.cancel_upgrade_lease("app-1".into()).await.unwrap();
    let prep2 = client.prepare_companion_quit("app-1".into()).await.unwrap();
    client
        .confirm_companion_quit("app-1".into(), prep2.instance_id, Some(prep2.prepare_token), true, None)
        .await
        .unwrap();
    assert_eq!(wait_exit(child).await, 0);
}

#[tokio::test]
async fn lossless_version_switch_aborts_on_incoming_run_and_switches_when_idle() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    // Stage a real copy of gg binary at desktop-bin/9.9.9/gg.
    let target_bin = desktop_bin::bin_path(home.path(), "9.9.9");
    std::fs::create_dir_all(target_bin.parent().unwrap()).unwrap();
    std::fs::copy(gg_bin(), &target_bin).unwrap();
    save_state(
        home.path(),
        &BinState { current_version: Some(gonggong::upgrade::CURRENT.into()), stage: Some(SwitchStage::Committed), ..Default::default() },
    )
    .unwrap();

    let agent_cmd = mock_agent_cmd();
    let child = spawn_gg(
        home.path(),
        &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent", "--adapter-cmd", &agent_cmd],
    );
    let mut client = connect_control(home.path()).await;
    // Wait until WS online.
    let mut sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(Some("app-1".into()), true, None).await.unwrap();
    while !matches!(sub.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }
    drop(sub);

    // Inject RunStart during Close handshake: switch MUST abort and complete the run on current binary,
    // then complete the deferred version switch cleanly once idle + pong-confirmed.
    *ws_state.inject_on_close.lock().unwrap() = Some(ServerToDaemon::RunStart(Box::new(sample_run("r-race", "mock:say safe"))));
    client.request_version_switch("app-1".into(), "9.9.9".into()).await.unwrap();

    assert_eq!(wait_run_done(&ws_state, "r-race").await, "Completed");
    assert!(ws_state.ws_connects.load(Ordering::SeqCst) >= 2, "must reconnect after aborted switch");

    assert_eq!(wait_exit(child).await, EXIT_VERSION_SWITCH);
    let handoff = desktop_bin::take_handoff(home.path()).expect("handoff.json written on switch");
    assert_eq!(handoff.target_version, "9.9.9");
    assert!(!handoff.protocol_reject);
}

#[tokio::test]
async fn candidate_welcome_commits_and_protocol_reject_triggers_desktop_bin_handoff() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let payload = b"#!/bin/sh\necho mock-gg-99.0.0\n".to_vec();
    let digest = sha(&payload);
    *ws_state.download_bytes.lock().unwrap() = payload;
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    // Simulate verifying candidate boot clearing stale LastFatal upon Welcome.
    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.0.1".into()),
            candidate_version: Some(gonggong::upgrade::CURRENT.into()),
            stage: Some(SwitchStage::Verifying),
            ..Default::default()
        },
    )
    .unwrap();
    LastFatal {
        reason: RejectReason::Protocol,
        message: "old".into(),
        server: format!("http://127.0.0.1:{port}"),
        version: "0.0.1".into(),
        at_ms: 1,
        wiped: vec![],
    }
    .save(home.path())
    .unwrap();

    let child1 = spawn_gg(
        home.path(),
        &["run", "--origin", "desktop", "--install-id", "app-2", "--mode", "persistent", "--candidate-verify"],
    );
    let mut client = connect_control(home.path()).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if load_state(home.path()).unwrap().stage == Some(SwitchStage::Committed) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .await
    .unwrap();
    let committed = load_state(home.path()).unwrap();
    assert_eq!(committed.current_version.as_deref(), Some(gonggong::upgrade::CURRENT));
    assert_eq!(committed.previous_version.as_deref(), Some("0.0.1"));
    assert!(LastFatal::load(home.path()).unwrap().is_none());
    client.shutdown_for_unbind(false, Some("app-2".into())).await.unwrap();
    assert_eq!(wait_exit(child1).await, 0);

    // Now simulate server RejectReason::Protocol with newer UpgradeInfo -> downloads, verifies, writes handoff, exits 75.
    *ws_state.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.0.0".into(),
        url: "/downloads/gg-next".into(),
        sha256: digest,
        release_notes: None,
    });
    let mut child2 = Command::new(gg_bin());
    child2
        .args(["run", "--origin", "desktop", "--install-id", "app-2", "--mode", "persistent"])
        .env("GONGGONG_HOME", home.path())
        .env_remove("GONGGONG_NO_AUTO_UPGRADE")
        .env_remove("HTTP_PROXY")
        .env_remove("HTTPS_PROXY")
        .env_remove("ALL_PROXY")
        .env_remove("http_proxy")
        .env_remove("https_proxy")
        .env_remove("all_proxy")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child2 = child2.spawn().unwrap();
    let mut err_pipe = child2.stderr.take().unwrap();
    let err_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = std::io::Read::read_to_string(&mut err_pipe, &mut buf);
        buf
    });
    let code = wait_exit(child2).await;
    let stderr = err_reader.join().unwrap_or_default();
    assert_eq!(code, EXIT_VERSION_SWITCH, "child2 exited with {code}; stderr:\n{stderr}");
    assert!(desktop_bin::bin_path(home.path(), "99.0.0").is_file());
    let handoff = desktop_bin::take_handoff(home.path()).expect("handoff.json written on protocol reject");
    assert_eq!(handoff.target_version, "99.0.0");
    assert!(handoff.protocol_reject);
}

#[tokio::test]
async fn unbind_intent_defers_wipe_until_lock_free_and_uninstall_cli_handles_busy_and_force() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    let preview_port = start_preview_http_server().await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));
    std::fs::write(home.path().join("install-id"), "app-1").unwrap();
    std::fs::create_dir_all(home.path().join("workspaces/g1/b1")).unwrap();

    let child = spawn_gg(home.path(), &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent"]);
    let mut client = connect_control(home.path()).await;
    send_ws(&ws_state, &ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "pv-1".into(), port: preview_port }] }).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while client.get_state().await.unwrap().workload.previews == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    // CLI check-busy returns UNINSTALL_BUSY_EXIT (2) while preview is active.
    let status_busy = Command::new(gg_bin())
        .args(["desktop-uninstall-cleanup", "--check-busy"])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_OS_AUTOSTART", "1")
        .status()
        .unwrap();
    assert_eq!(status_busy.code(), Some(UNINSTALL_BUSY_EXIT));

    // CLI --force shuts down DesktopManaged daemon cleanly without wiping user workspaces.
    let status_force = Command::new(gg_bin())
        .args(["desktop-uninstall-cleanup", "--force"])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_OS_AUTOSTART", "1")
        .status()
        .unwrap();
    assert_eq!(status_force.code(), Some(0));
    assert_eq!(wait_exit(child).await, 0);
    assert!(home.path().join("workspaces/g1/b1").is_dir());

    // While Lock is held elsewhere, UnbindIntent::sweep_if_unbound must NOT wipe; once lock is freed + unbound, it wipes.
    let lock = Lock::acquire(home.path()).unwrap();
    UnbindIntent::write(home.path(), false).unwrap();
    std::fs::remove_file(home.path().join("config.json")).unwrap();
    UnbindIntent::sweep_if_unbound(home.path());
    assert!(home.path().join("workspaces/g1").exists(), "must not wipe while daemon.lock is held");
    drop(lock);
    UnbindIntent::sweep_if_unbound(home.path());
    assert!(!home.path().join("workspaces/g1").exists());
    assert!(!UnbindIntent::exists(home.path()));
}

#[tokio::test]
async fn second_desktop_worker_exits_lock_held_without_creating_logs_dir() {
    let home = tempfile::tempdir().unwrap();
    write_config(home.path(), "http://127.0.0.1:1");
    let _lock = Lock::acquire(home.path()).unwrap();
    assert!(!home.path().join("logs").exists());

    let child = spawn_gg(home.path(), &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent"]);
    assert_eq!(wait_exit(child).await, EXIT_LOCK_HELD);
    assert!(!home.path().join("logs").exists(), "logs dir must not be created before daemon.lock is acquired");
}

#[tokio::test]
async fn cancel_companion_quit_immediately_resumes_deferred_run_and_preserves_cancel_order() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let agent_cmd = mock_agent_cmd();
    let child = spawn_gg(
        home.path(),
        &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion", "--adapter-cmd", &agent_cmd],
    );
    let mut client = connect_control(home.path()).await;
    let _sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(Some("app-1".into()), true, None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_state.ws_connects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    // Case 1: RunStart sent while paused MUST execute immediately upon cancel_companion_quit without any further IPC/WS messages.
    let _ = client.prepare_companion_quit("app-1".into()).await.unwrap();
    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(sample_run("r-paused", "mock:say resumed")))).await;
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(ws_state.run_done.lock().unwrap().get("r-paused").is_none());

    client.cancel_companion_quit("app-1".into()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if ws_state.run_done.lock().unwrap().contains_key("r-paused") {
                break;
            }
            ws_state.run_notify.notified().await;
        }
    })
    .await
    .expect("deferred run must execute promptly after cancel_companion_quit");

    // Case 2: RunStart followed by RunCancel while still paused MUST preserve FIFO ordering (Interrupted).
    let _ = client.prepare_companion_quit("app-1".into()).await.unwrap();
    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(sample_run("r-cancel-fifo", "mock:delay 1500 mock:say oops")))).await;
    send_ws(&ws_state, &ServerToDaemon::RunCancel { run_id: "r-cancel-fifo".into() }).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    client.cancel_companion_quit("app-1".into()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if ws_state.run_done.lock().unwrap().contains_key("r-cancel-fifo") {
                break;
            }
            ws_state.run_notify.notified().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(ws_state.run_done.lock().unwrap().get("r-cancel-fifo").map(String::as_str), Some("Interrupted"));

    client.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child).await, 0);
}

#[tokio::test]
async fn drop_raw_on_close_aborts_version_switch_until_welcome_reconciles() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    ws_state.drop_raw_on_close.store(true, Ordering::SeqCst);
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let target_bin = desktop_bin::bin_path(home.path(), "9.9.9");
    std::fs::create_dir_all(target_bin.parent().unwrap()).unwrap();
    std::fs::copy(gg_bin(), &target_bin).unwrap();
    save_state(
        home.path(),
        &BinState { current_version: Some(gonggong::upgrade::CURRENT.into()), stage: Some(SwitchStage::Committed), ..Default::default() },
    )
    .unwrap();

    let child = spawn_gg(home.path(), &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent"]);
    let mut client = connect_control(home.path()).await;
    let mut sub = ControlClient::connect(home.path()).await.unwrap().subscribe_status(Some("app-1".into()), true, None).await.unwrap();
    while !matches!(sub.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }
    drop(sub);

    client.request_version_switch("app-1".into(), "9.9.9".into()).await.unwrap();
    assert_eq!(wait_exit(child).await, EXIT_VERSION_SWITCH);
    assert!(
        ws_state.ws_connects.load(Ordering::SeqCst) >= 2,
        "raw TCP EOF without WebSocket Close echo must abort switch and reconnect with Welcome reconciliation before switching (connects={})",
        ws_state.ws_connects.load(Ordering::SeqCst)
    );
}
