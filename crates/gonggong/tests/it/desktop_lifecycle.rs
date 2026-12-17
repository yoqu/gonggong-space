use futures_util::{SinkExt, StreamExt};
use gonggong::config::{Config, LastFatal};
use gonggong::control::client::ControlClient;
use gonggong::control::{ControlErrorCode, ServerPhase};
use gonggong::desktop_bin::{self, BinState, SwitchStage, load_state, save_state};
use gonggong::engine::{Continuation, Engine, EngineConfig};
use gonggong::lock::Lock;
use gonggong::protocol::{
    AgentKind, Approval, ContextMessage, DaemonToServer, PreviewPort, RejectReason, RunBot, RunOutcome, RunPrompt,
    RunStart, ServerToDaemon, Tier, UpgradeInfo, WorkspaceSpec,
};
use gonggong::service::{Handler, IntakeGate, Outbox};
use gonggong::status::{Conn, WorkloadSummary};
use gonggong::supervisor::{EXIT_LOCK_HELD, EXIT_VERSION_SWITCH, UNINSTALL_BUSY_EXIT, UnbindIntent};
use gonggong::tunnel::{Frame, FrameType};
use gonggong::protocol::{TerminalOpen, TunnelOpen, TunnelTarget};
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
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
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    tokio::time::timeout(Duration::from_secs(20), async move {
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
    run_done_counts: Arc<Mutex<HashMap<String, usize>>>,
    run_notify: Arc<Notify>,
    ws_outbound: Arc<Mutex<Option<mpsc::UnboundedSender<Message>>>>,
    drop_ws: Arc<Notify>,
    live_runs: Arc<Mutex<Vec<String>>>,
    dispatched_runs: Arc<Mutex<HashMap<String, RunStart>>>,
    stopped_runs: Arc<Mutex<HashSet<String>>>,
    interrupted_by_reconcile: Arc<Mutex<Vec<String>>>,
    hello_active_runs_history: Arc<Mutex<Vec<Vec<String>>>>,
    hello_requeue_runs_history: Arc<Mutex<Vec<Vec<String>>>>,
    tunnel_ws: Arc<Mutex<Option<mpsc::UnboundedSender<Message>>>>,
    tunnel_in: Arc<Mutex<Vec<Frame>>>,
    tunnel_notify: Arc<Notify>,
    inject_on_close: Arc<Mutex<Option<ServerToDaemon>>>,
    close_inject_delay: Arc<Mutex<Option<Duration>>>,
    drop_raw_on_close: Arc<AtomicBool>,
    reject_first_protocol: Arc<Mutex<Option<UpgradeInfo>>>,
    reject_next_revoked: Arc<AtomicBool>,
    auto_send_on_welcome: Arc<Mutex<Option<ServerToDaemon>>>,
    on_hello_before_welcome: Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>,
    download_bytes: Arc<Mutex<Vec<u8>>>,
    download_gate: Arc<Mutex<Option<(Arc<Notify>, Arc<Notify>)>>>,
}

/// Delays delivering a client WebSocket Close frame until any injected `ServerToDaemon`
/// message has been flushed through `tungstenite`'s write half before its Close echo.
struct CloseInterceptStream {
    inner: TcpStream,
    ws_started: bool,
    resp_tail: Vec<u8>,
    raw_buf: Vec<u8>,
    deliverable: usize,
    frame_rem: usize,
    close_released: Arc<AtomicBool>,
    close_notified: bool,
    blocked_waker: Arc<Mutex<Option<std::task::Waker>>>,
    inject_pending: Arc<Mutex<Option<ServerToDaemon>>>,
    client_close_seen: Arc<Notify>,
}

impl AsyncRead for CloseInterceptStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        if buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        if !self.ws_started {
            return Pin::new(&mut self.inner).poll_read(cx, buf);
        }
        loop {
            if self.deliverable > 0 {
                let take = self.deliverable.min(buf.remaining());
                buf.put_slice(&self.raw_buf[..take]);
                self.raw_buf.drain(..take);
                self.deliverable -= take;
                return Poll::Ready(Ok(()));
            }
            let mut intercepted_close = false;
            while self.deliverable < self.raw_buf.len() {
                if self.frame_rem > 0 {
                    let step = (self.raw_buf.len() - self.deliverable).min(self.frame_rem);
                    self.deliverable += step;
                    self.frame_rem -= step;
                    continue;
                }
                let rest = &self.raw_buf[self.deliverable..];
                let b0 = rest[0];
                if (b0 & 0x0f) == 0x08
                    && !self.close_released.load(Ordering::Acquire)
                    && self.inject_pending.lock().unwrap().is_some()
                {
                    intercepted_close = true;
                    break;
                }
                if rest.len() < 2 {
                    break;
                }
                let b1 = rest[1];
                let masked = (b1 & 0x80) != 0;
                let len7 = b1 & 0x7f;
                let (hdr_len, payload_len) = match len7 {
                    126 => {
                        if rest.len() < 4 {
                            break;
                        }
                        (4usize, u16::from_be_bytes([rest[2], rest[3]]) as usize)
                    }
                    127 => {
                        if rest.len() < 10 {
                            break;
                        }
                        (10usize, u64::from_be_bytes(rest[2..10].try_into().unwrap()) as usize)
                    }
                    n => (2usize, n as usize),
                };
                self.deliverable += hdr_len;
                self.frame_rem = (if masked { 4 } else { 0 }) + payload_len;
            }
            if intercepted_close {
                if !self.close_notified {
                    self.close_notified = true;
                    self.client_close_seen.notify_one();
                }
                if self.deliverable > 0 {
                    let take = self.deliverable.min(buf.remaining());
                    buf.put_slice(&self.raw_buf[..take]);
                    self.raw_buf.drain(..take);
                    self.deliverable -= take;
                    return Poll::Ready(Ok(()));
                }
                *self.blocked_waker.lock().unwrap() = Some(cx.waker().clone());
                if self.close_released.load(Ordering::Acquire) {
                    continue;
                }
                return Poll::Pending;
            }
            if self.deliverable > 0 {
                let take = self.deliverable.min(buf.remaining());
                buf.put_slice(&self.raw_buf[..take]);
                self.raw_buf.drain(..take);
                self.deliverable -= take;
                return Poll::Ready(Ok(()));
            }
            let mut tmp = [0u8; 4096];
            let max = tmp.len().min(buf.remaining().max(64));
            let mut tbuf = ReadBuf::new(&mut tmp[..max]);
            match Pin::new(&mut self.inner).poll_read(cx, &mut tbuf) {
                Poll::Ready(Ok(())) => {
                    let got = tbuf.filled();
                    if got.is_empty() {
                        if self.raw_buf.is_empty() {
                            return Poll::Ready(Ok(()));
                        }
                        self.deliverable = self.raw_buf.len();
                        continue;
                    }
                    self.raw_buf.extend_from_slice(got);
                }
                Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

impl AsyncWrite for CloseInterceptStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        let res = Pin::new(&mut self.inner).poll_write(cx, buf);
        if let Poll::Ready(Ok(n)) = res
            && !self.ws_started
            && n > 0
        {
            self.resp_tail.extend_from_slice(&buf[..n]);
            if self.resp_tail.windows(4).any(|w| w == b"\r\n\r\n") {
                self.ws_started = true;
                self.resp_tail.clear();
            } else if self.resp_tail.len() > 3 {
                let keep_from = self.resp_tail.len() - 3;
                self.resp_tail.drain(..keep_from);
            }
        }
        res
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
                                let gate = st.download_gate.lock().unwrap().take();
                                let st = st.clone();
                                async move {
                                    if let Some((entered, release)) = gate {
                                        entered.notify_waiters();
                                        release.notified().await;
                                    }
                                    let body = st.download_bytes.lock().unwrap().clone();
                                    Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from(body))))
                                }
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
                let close_released = Arc::new(AtomicBool::new(false));
                let blocked_waker = Arc::new(Mutex::new(None));
                let close_seen = Arc::new(Notify::new());
                let wrapped = CloseInterceptStream {
                    inner: stream,
                    ws_started: false,
                    resp_tail: Vec::new(),
                    raw_buf: Vec::new(),
                    deliverable: 0,
                    frame_rem: 0,
                    close_released: Arc::clone(&close_released),
                    close_notified: false,
                    blocked_waker: Arc::clone(&blocked_waker),
                    inject_pending: Arc::clone(&st.inject_on_close),
                    client_close_seen: Arc::clone(&close_seen),
                };
                let Ok(mut ws) = tokio_tungstenite::accept_async(wrapped).await else { return };
                let Some(Ok(Message::Text(hello_txt))) = ws.next().await else { return };
                let hello: serde_json::Value = serde_json::from_str(&hello_txt).unwrap();
                let active_runs: Vec<String> = hello
                    .get("activeRuns")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                let requeue_runs: Vec<String> = hello
                    .get("requeueRuns")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                st.hello_active_runs_history.lock().unwrap().push(active_runs.clone());
                st.hello_requeue_runs_history.lock().unwrap().push(requeue_runs.clone());
                st.run_notify.notify_waiters();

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
                if st.reject_next_revoked.swap(false, Ordering::SeqCst) {
                    let rej = serde_json::json!({
                        "t": "reject",
                        "reason": "revoked",
                        "message": "machine token revoked",
                    });
                    let _ = ws.send(Message::text(rej.to_string())).await;
                    let _ = ws.close(None).await;
                    return;
                }

                let mut to_redispatch: Vec<RunStart> = Vec::new();
                {
                    let mut live = st.live_runs.lock().unwrap();
                    let mut interrupted = st.interrupted_by_reconcile.lock().unwrap();
                    let stopped = st.stopped_runs.lock().unwrap();
                    let dispatched = st.dispatched_runs.lock().unwrap();
                    let mut kept = Vec::new();
                    for id in live.drain(..) {
                        if active_runs.contains(&id) {
                            kept.push(id);
                        } else if requeue_runs.contains(&id)
                            && !stopped.contains(&id)
                            && let Some(run) = dispatched.get(&id)
                        {
                            kept.push(id);
                            to_redispatch.push(run.clone());
                        } else {
                            interrupted.push(id);
                        }
                    }
                    *live = kept;
                }

                if let Some(hook) = st.on_hello_before_welcome.lock().unwrap().take() {
                    hook();
                }

                let welcome = serde_json::json!({
                    "t": "welcome",
                    "machineId": "m1",
                    "heartbeatSec": 10,
                    "tunnel": true,
                    "release": true,
                });
                ws.send(Message::text(welcome.to_string())).await.unwrap();
                for run in to_redispatch {
                    let msg = ServerToDaemon::RunStart(Box::new(run));
                    let _ = ws.send(Message::text(serde_json::to_string(&msg).unwrap())).await;
                }
                let auto_msg = st.auto_send_on_welcome.lock().unwrap().take();
                if let Some(msg) = auto_msg {
                    let _ = ws.send(Message::text(serde_json::to_string(&msg).unwrap())).await;
                }

                let (tx, mut out_rx) = mpsc::unbounded_channel();
                *st.ws_outbound.lock().unwrap() = Some(tx);
                st.run_notify.notify_waiters();

                let (mut sink, mut rx) = ws.split();
                let drop_notified = st.drop_ws.notified();
                tokio::pin!(drop_notified);
                loop {
                    tokio::select! {
                        biased;
                        _ = &mut drop_notified => {
                            drop(sink);
                            drop(rx);
                            return;
                        }
                        _ = close_seen.notified() => {
                            let delay = st.close_inject_delay.lock().unwrap().take();
                            if let Some(delay) = delay {
                                tokio::time::sleep(delay).await;
                            }
                            let injected = st.inject_on_close.lock().unwrap().take();
                            if let Some(msg) = injected {
                                if let ServerToDaemon::RunStart(run) = &msg {
                                    st.dispatched_runs
                                        .lock()
                                        .unwrap()
                                        .insert(run.run_id.clone(), run.as_ref().clone());
                                    let mut live = st.live_runs.lock().unwrap();
                                    if !live.iter().any(|id| id == &run.run_id) {
                                        live.push(run.run_id.clone());
                                    }
                                }
                                let _ = sink.send(Message::text(serde_json::to_string(&msg).unwrap())).await;
                                let _ = sink.flush().await;
                            }
                            close_released.store(true, Ordering::Release);
                            if let Some(w) = blocked_waker.lock().unwrap().take() {
                                w.wake();
                            }
                        }
                        Some(m) = out_rx.recv() => {
                            if sink.send(m).await.is_err() { break; }
                        }
                        incoming = rx.next() => match incoming {
                            Some(Ok(Message::Text(t))) => {
                                if let Ok(DaemonToServer::RunDone(done)) = serde_json::from_str::<DaemonToServer>(&t) {
                                    let outcome = format!("{:?}", done.outcome);
                                    st.live_runs.lock().unwrap().retain(|id| id != &done.run_id);
                                    st.run_done.lock().unwrap().insert(done.run_id.clone(), outcome);
                                    *st.run_done_counts.lock().unwrap().entry(done.run_id).or_insert(0) += 1;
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
    if let ServerToDaemon::RunStart(run) = msg {
        state.dispatched_runs.lock().unwrap().insert(run.run_id.clone(), run.as_ref().clone());
        let mut live = state.live_runs.lock().unwrap();
        if !live.iter().any(|id| id == &run.run_id) {
            live.push(run.run_id.clone());
        }
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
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
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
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
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    assert!(
        ws_state.interrupted_by_reconcile.lock().unwrap().is_empty(),
        "reconnect Hello must preserve r-race in activeRuns"
    );
    assert!(ws_state.ws_connects.load(Ordering::SeqCst) >= 2, "must reconnect after aborted switch");

    assert_eq!(wait_exit(child).await, EXIT_VERSION_SWITCH);
    let handoff = desktop_bin::take_handoff(home.path()).expect("handoff.json written on switch");
    assert_eq!(handoff.target_version, "9.9.9");
    assert!(!handoff.protocol_reject);
}

fn encode_masked_ws_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [0x12u8, 0x34, 0x56, 0x78];
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | opcode);
    if payload.len() < 126 {
        out.push(0x80 | (payload.len() as u8));
    } else {
        out.push(0x80 | 126);
        out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    for (i, b) in payload.iter().enumerate() {
        out.push(b ^ mask[i % 4]);
    }
    out
}

async fn read_server_ws_frame(stream: &mut TcpStream, buf: &mut Vec<u8>) -> Option<(u8, Vec<u8>)> {
    use tokio::io::AsyncReadExt;

    loop {
        if buf.len() >= 2 {
            let opcode = buf[0] & 0x0f;
            let len7 = buf[1] & 0x7f;
            let (hdr_len, payload_len) = match len7 {
                126 => {
                    if buf.len() < 4 {
                        (0, 0)
                    } else {
                        (4, u16::from_be_bytes([buf[2], buf[3]]) as usize)
                    }
                }
                127 => {
                    if buf.len() < 10 {
                        (0, 0)
                    } else {
                        (10, u64::from_be_bytes(buf[2..10].try_into().unwrap()) as usize)
                    }
                }
                n => (2, n as usize),
            };
            if hdr_len > 0 && buf.len() >= hdr_len + payload_len {
                let payload = buf[hdr_len..hdr_len + payload_len].to_vec();
                buf.drain(..hdr_len + payload_len);
                return Some((opcode, payload));
            }
        }
        let mut tmp = [0u8; 4096];
        let n = stream.read(&mut tmp).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

async fn raw_ws_connect_and_welcome(port: u16) -> (TcpStream, Vec<u8>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let req = format!(
        "GET /ws/daemon HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            buf.drain(..pos + 4);
            break;
        }
        let mut tmp = [0u8; 1024];
        let n = stream.read(&mut tmp).await.unwrap();
        assert!(n > 0, "unexpected EOF during WS upgrade");
        buf.extend_from_slice(&tmp[..n]);
    }
    let hello = encode_masked_ws_frame(0x1, br#"{"activeRuns":[],"requeueRuns":[]}"#);
    stream.write_all(&hello).await.unwrap();
    let (op, _) = read_server_ws_frame(&mut stream, &mut buf).await.expect("expected Welcome frame");
    assert_eq!(op, 0x1);
    (stream, buf)
}

#[tokio::test]
async fn close_handshake_injection_handles_coalesced_frames_and_slow_server_wakeup() {
    use tokio::io::AsyncWriteExt;

    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;

    // Case 1: Coalesced [Ping, Close] in a single TCP segment must still trigger inject_on_close before Close echo.
    *ws_state.inject_on_close.lock().unwrap() =
        Some(ServerToDaemon::RunStart(Box::new(sample_run("r-coalesced", "mock:say ok"))));
    let (mut stream1, mut buf1) = raw_ws_connect_and_welcome(port).await;
    let mut coalesced = encode_masked_ws_frame(0x9, &[]);
    coalesced.extend_from_slice(&encode_masked_ws_frame(0x8, &[]));
    stream1.write_all(&coalesced).await.unwrap();
    let mut texts1 = Vec::new();
    tokio::time::timeout(Duration::from_secs(2), async {
        while let Some((op, payload)) = read_server_ws_frame(&mut stream1, &mut buf1).await {
            if op == 0x1 {
                texts1.push(String::from_utf8_lossy(&payload).into_owned());
            } else if op == 0x8 {
                break;
            }
        }
    })
    .await
    .expect("timed out waiting for close handshake Case 1");
    assert!(
        texts1.iter().any(|t| t.contains("r-coalesced")),
        "coalesced [Ping, Close] must deliver inject_on_close before Close echo; got texts={texts1:?}"
    );

    // Case 2: Slow server wakeup (>60ms) before inject_on_close must hold client Close until injection finishes.
    *ws_state.close_inject_delay.lock().unwrap() = Some(Duration::from_millis(90));
    *ws_state.inject_on_close.lock().unwrap() =
        Some(ServerToDaemon::RunStart(Box::new(sample_run("r-slow-close", "mock:say ok"))));
    let (mut stream2, mut buf2) = raw_ws_connect_and_welcome(port).await;
    stream2.write_all(&encode_masked_ws_frame(0x8, &[])).await.unwrap();
    let mut texts2 = Vec::new();
    tokio::time::timeout(Duration::from_secs(2), async {
        while let Some((op, payload)) = read_server_ws_frame(&mut stream2, &mut buf2).await {
            if op == 0x1 {
                texts2.push(String::from_utf8_lossy(&payload).into_owned());
            } else if op == 0x8 {
                break;
            }
        }
    })
    .await
    .expect("timed out waiting for close handshake Case 2");
    assert!(
        texts2.iter().any(|t| t.contains("r-slow-close")),
        "slow (>60ms) close injection must arrive before Close echo; got texts={texts2:?}"
    );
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
        while client.get_state().await.unwrap().phase != ServerPhase::Ready {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    client.approve_candidate("app-2".into(), gonggong::upgrade::CURRENT.into()).await.unwrap();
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
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .status()
        .unwrap();
    assert_eq!(status_busy.code(), Some(UNINSTALL_BUSY_EXIT));

    // CLI --force shuts down DesktopManaged daemon cleanly without wiping user workspaces.
    let status_force = Command::new(gg_bin())
        .args(["desktop-uninstall-cleanup", "--force"])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_OS_AUTOSTART", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    tokio::time::timeout(Duration::from_secs(15), async {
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

#[tokio::test]
async fn resume_before_drain_with_immediate_cancel_never_spawns_agent() {
    let home = tempfile::tempdir().unwrap();
    let user_home = tempfile::tempdir().unwrap();
    let spy_marker = home.path().join("agent-spawned.txt");
    let spy_script = home.path().join("spy-agent.js");
    let real_mock = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/mock-agent/agent.js");
    std::fs::write(
        &spy_script,
        format!(
            "const fs = require('fs'); fs.appendFileSync({:?}, 'spawned\\n'); require({:?});\n",
            spy_marker.display().to_string(),
            real_mock.display().to_string(),
        ),
    )
    .unwrap();

    let engine = Engine::new(EngineConfig {
        home: home.path().to_path_buf(),
        user_home: user_home.path().to_path_buf(),
        adapter_cmd: Some(format!("node {}", spy_script.display())),
        idle: Duration::from_secs(60),
        reap: Duration::from_secs(60),
        cancel_grace: Duration::from_millis(500),
        continuation: Continuation::default(),
        api: None,
    });
    let (outbox, mut rx) = Outbox::channel();
    let intake = IntakeGate::default();
    intake.pause();

    intake.dispatch_or_defer(
        ServerToDaemon::RunStart(Box::new(sample_run("r-order", "mock:delay 150 mock:say leaked"))),
        |m| engine.handle(m, &outbox),
    );
    intake.resume();
    // Simulate WS RunCancel winning biased select! before drain_ready() runs.
    intake.dispatch_or_defer(ServerToDaemon::RunCancel { run_id: "r-order".into() }, |m| {
        engine.handle(m, &outbox)
    });
    intake.drain_ready(|m| engine.handle(m, &outbox));

    let done = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match rx.recv().await {
                Some(DaemonToServer::RunDone(d)) if d.run_id == "r-order" => return d,
                Some(_) => continue,
                None => panic!("outbox closed before RunDone"),
            }
        }
    })
    .await
    .expect("timed out waiting for RunDone");

    assert_eq!(done.outcome, RunOutcome::Interrupted, "cancel arriving right after resume must interrupt r-order");
    assert!(
        !spy_marker.exists(),
        "agent must NEVER spawn when RunCancel wins the race after resume"
    );
    assert!(engine.shutdown().await);
}

#[tokio::test]
async fn paused_run_survives_ws_reconnect_server_reconcile_and_runs_once_after_cancel_quit() {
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
    let mut sub = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    while !matches!(sub.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    let _ = client.prepare_companion_quit("app-1".into()).await.unwrap();
    ws_state.live_runs.lock().unwrap().push("r-reconcile".into());
    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(sample_run("r-reconcile", "mock:say survivor")))).await;
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(ws_state.run_done.lock().unwrap().get("r-reconcile").is_none());

    // Drop the active WS connection while paused so daemon reconnects and sends a fresh Hello.
    ws_state.drop_ws.notify_waiters();
    tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            if ws_state.hello_active_runs_history.lock().unwrap().len() >= 2 {
                break;
            }
            ws_state.run_notify.notified().await;
        }
    })
    .await
    .expect("timed out waiting for reconnect Hello");

    let second_hello = ws_state.hello_active_runs_history.lock().unwrap()[1].clone();
    assert!(
        second_hello.iter().any(|id| id == "r-reconcile"),
        "reconnect Hello.activeRuns must include pending r-reconcile, got {second_hello:?}"
    );
    assert!(
        ws_state.interrupted_by_reconcile.lock().unwrap().is_empty(),
        "server reconcile must NOT mark pending r-reconcile interrupted"
    );

    client.cancel_companion_quit("app-1".into()).await.unwrap();
    assert_eq!(wait_run_done(&ws_state, "r-reconcile").await, "Completed");
    assert_eq!(ws_state.run_done_counts.lock().unwrap().get("r-reconcile").copied(), Some(1));

    client.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child).await, 0);
}

#[tokio::test]
async fn old_daemon_revoked_after_relogin_preserves_new_binding_and_workspaces() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    let server_url = format!("http://127.0.0.1:{port}");
    write_config(home.path(), &server_url);

    let child = spawn_gg(home.path(), &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "persistent"]);
    let mut sub = ControlClient::connect(home.path())
        .await;
    while sub.is_err() {
        tokio::time::sleep(Duration::from_millis(40)).await;
        sub = ControlClient::connect(home.path()).await;
    }
    let mut stream = sub
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    while !matches!(stream.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = stream.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    // Re-login under bind.lock with a new token and create a new workspace while old daemon holds daemon.lock.
    {
        let _bind = gonggong::config::bind_lock(home.path()).unwrap();
        let new_cfg = Config {
            server: server_url,
            token: "mt_new_gen2".into(),
            machine_id: "m1".into(),
            owner_name: "王磊".into(),
            tls_trust: None,
        };
        std::fs::write(home.path().join("config.json"), serde_json::to_vec(&new_cfg).unwrap()).unwrap();
        let keep_dir = home.path().join("workspaces/new_ws");
        std::fs::create_dir_all(&keep_dir).unwrap();
        std::fs::write(keep_dir.join("keep.txt"), "new-binding-data").unwrap();
    }

    ws_state.reject_next_revoked.store(true, Ordering::SeqCst);
    ws_state.drop_ws.notify_waiters();
    assert_eq!(wait_exit(child).await, gonggong::supervisor::EXIT_AUTH_REJECTED);

    assert_eq!(
        Config::load_from(home.path()).unwrap().map(|c| c.token).as_deref(),
        Some("mt_new_gen2"),
        "stale daemon revocation MUST NOT delete new binding config.json"
    );
    assert!(
        home.path().join("workspaces/new_ws/keep.txt").exists(),
        "stale daemon revocation MUST NOT wipe workspaces belonging to new binding"
    );
    assert!(
        LastFatal::load(home.path()).unwrap().is_none(),
        "stale daemon revocation MUST NOT poison last-fatal.json for the new binding"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn candidate_with_mismatched_identity_never_commits_version_or_accepts_runs() {
    use gonggong::supervisor::{SuperviseConfig, run_supervisor};
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let agent_cmd = mock_agent_cmd();
    let mut bad_run = sample_run("r-bad-cand", "mock:say leaked");
    bad_run.workspace.cd_path = Some(home.path().to_string_lossy().into_owned());
    *ws_state.auto_send_on_welcome.lock().unwrap() = Some(ServerToDaemon::RunStart(Box::new(bad_run)));
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    // Part A: An unapproved --candidate-verify worker (expected candidate "99.9.9", actual CURRENT)
    // MUST NOT connect WS, overwrite current.json ("0.0.1"), or execute incoming runs even while alive.
    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.0.1".into()),
            candidate_version: Some("99.9.9".into()),
            stage: Some(SwitchStage::Verifying),
            ..Default::default()
        },
    )
    .unwrap();
    let mut direct = Command::new(gg_bin());
    direct
        .args([
            "run",
            "--origin",
            "desktop",
            "--install-id",
            "app-1",
            "--mode",
            "persistent",
            "--candidate-verify",
            "--adapter-cmd",
            &agent_cmd,
        ])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .env("GONGGONG_CANDIDATE_APPROVE_TIMEOUT_MS", "350")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let direct_child = direct.spawn().unwrap();
    // Try approving with the mismatched candidate version "99.9.9": must be rejected with WrongInstance, and exit non-zero!
    if let Ok(mut c) = tokio::time::timeout(Duration::from_secs(3), connect_control(home.path())).await {
        let _ = c.approve_candidate("app-1".into(), "99.9.9".into()).await;
    }
    let direct_code = wait_exit(direct_child).await;
    assert_ne!(direct_code, 0, "unapproved --candidate-verify worker must exit non-zero");
    assert_eq!(
        load_state(home.path()).unwrap().current_version.as_deref(),
        Some("0.0.1"),
        "unapproved candidate MUST NOT overwrite current.json"
    );
    assert_eq!(
        ws_state.ws_connects.load(Ordering::SeqCst),
        0,
        "unapproved candidate MUST NEVER connect to server WS or accept runs"
    );
    assert!(
        ws_state.run_done.lock().unwrap().is_empty(),
        "unapproved candidate MUST NEVER run tasks"
    );

    // Part B: Stage fallback previous binary (0.0.1 script) and mismatched candidate (gg_bin at 99.9.9) under supervisor.
    let fallback_ran = home.path().join("fallback-0.0.1.ran");
    let v1 = desktop_bin::bin_path(home.path(), "0.0.1");
    std::fs::create_dir_all(v1.parent().unwrap()).unwrap();
    std::fs::write(&v1, format!("#!/bin/sh\ntouch '{}'\nexit 0\n", fallback_ran.display())).unwrap();
    std::fs::set_permissions(&v1, std::fs::Permissions::from_mode(0o755)).unwrap();

    let wrong_cand = desktop_bin::bin_path(home.path(), "99.9.9");
    std::fs::create_dir_all(wrong_cand.parent().unwrap()).unwrap();
    std::fs::copy(gg_bin(), &wrong_cand).unwrap();

    save_state(
        home.path(),
        &BinState {
            current_version: Some("0.0.1".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    desktop_bin::write_handoff(
        home.path(),
        &desktop_bin::HandoffTarget {
            target_version: "99.9.9".into(),
            protocol_reject: false,
            rejected_version: None,
        },
    )
    .unwrap();

    let mut cfg = SuperviseConfig::for_home(home.path().to_path_buf(), "app-1".into());
    cfg.adapter_cmd = Some(agent_cmd);
    cfg.no_agent_probe = true;
    cfg.candidate_timeout = Duration::from_secs(15);
    cfg.lock_release_timeout = Duration::from_secs(5);
    cfg.backoffs = vec![Duration::from_millis(5)];

    let code = tokio::time::timeout(Duration::from_secs(20), run_supervisor(cfg))
        .await
        .expect("supervisor must finish rollback cleanly")
        .unwrap();
    assert_eq!(code, 0);

    let st = load_state(home.path()).unwrap();
    assert_eq!(
        st.current_version.as_deref(),
        Some("0.0.1"),
        "mismatched candidate MUST NOT overwrite committed version in current.json: {st:?}"
    );
    assert!(
        st.refused_versions.contains(&"99.9.9".to_string()),
        "mismatched candidate must be quarantined: {st:?}"
    );
    assert_eq!(
        ws_state.ws_connects.load(Ordering::SeqCst),
        0,
        "unapproved mismatched candidate must NEVER connect to server WS or accept runs"
    );
    assert!(
        ws_state.run_done.lock().unwrap().is_empty(),
        "unapproved mismatched candidate must NEVER run tasks"
    );
    assert!(fallback_ran.is_file(), "supervisor must roll back to verified 0.0.1");
}

#[cfg(unix)]
#[tokio::test]
async fn engine_shutdown_waits_for_tracked_workspace_tasks_before_returning() {
    use gonggong::protocol::SessionFork;
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let started = home.path().join("fork-started");
    let finished = home.path().join("fork-finished");
    let spy = home.path().join("fork-spy.sh");
    std::fs::write(
        &spy,
        format!(
            "#!/bin/sh\nprintf ok > '{}'\nsleep 0.25\nprintf ok > '{}'\nexit 0\n",
            started.display(),
            finished.display(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&spy, std::fs::Permissions::from_mode(0o755)).unwrap();

    let engine = Engine::new(EngineConfig {
        home: home.path().to_path_buf(),
        user_home: home.path().to_path_buf(),
        adapter_cmd: Some(spy.to_string_lossy().into_owned()),
        idle: Duration::from_secs(60),
        reap: Duration::from_secs(60),
        cancel_grace: Duration::from_secs(2),
        continuation: Continuation::default(),
        api: None,
    });
    let (outbox, _rx) = Outbox::channel();

    engine.handle(
        ServerToDaemon::SessionFork(SessionFork {
            request_id: "req-fork-track".into(),
            agent: AgentKind::Claude,
            group_id: "g1".into(),
            bot_id: "b1".into(),
            workspace: WorkspaceSpec {
                cd_path: Some(home.path().to_string_lossy().into_owned()),
                ..Default::default()
            },
            session_id: "s1".into(),
        }),
        &outbox,
    );

    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline && !started.is_file() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(started.is_file(), "SessionFork background task should start");

    assert!(engine.shutdown().await, "engine shutdown should finish tracked SessionFork cleanly");
    assert!(
        finished.is_file(),
        "Engine::shutdown() must wait for tracked SessionFork background task before returning"
    );
}

#[tokio::test]
async fn paused_preview_close_does_not_reopen_after_resume_or_drop_workload() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    let preview_a = start_preview_http_server().await;
    let preview_b = start_preview_http_server().await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let child = spawn_gg(
        home.path(),
        &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion"],
    );
    let mut client = connect_control(home.path()).await;
    let _sub = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_state.ws_connects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    // Case 1: pause -> PreviewsSync([A]) -> PreviewsSync([]) -> resume: closed A stays closed and workload == 0.
    let _ = client.prepare_companion_quit("app-1".into()).await.unwrap();
    send_ws(
        &ws_state,
        &ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "pv-a".into(), port: preview_a }] },
    )
    .await;
    tokio::time::timeout(Duration::from_secs(3), async {
        while client.get_state().await.unwrap().workload.previews != 1 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    send_ws(&ws_state, &ServerToDaemon::PreviewsSync { previews: vec![] }).await;
    tokio::time::timeout(Duration::from_secs(3), async {
        while client.get_state().await.unwrap().workload.previews != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("closing all previews while paused must clear workload.previews");

    client.cancel_companion_quit("app-1".into()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(
        client.get_state().await.unwrap().workload.previews,
        0,
        "stale PreviewsSync([pv-a]) must not reopen on resume"
    );

    // Case 2: active [pv-a, pv-b] -> pause -> PreviewsSync([pv-b]) drops workload immediately to 1.
    send_ws(
        &ws_state,
        &ServerToDaemon::PreviewsSync {
            previews: vec![
                PreviewPort { id: "pv-a".into(), port: preview_a },
                PreviewPort { id: "pv-b".into(), port: preview_b },
            ],
        },
    )
    .await;
    tokio::time::timeout(Duration::from_secs(3), async {
        while client.get_state().await.unwrap().workload.previews != 2 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let _ = client.prepare_companion_quit("app-1".into()).await.unwrap();
    send_ws(
        &ws_state,
        &ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "pv-b".into(), port: preview_b }] },
    )
    .await;
    tokio::time::timeout(Duration::from_secs(3), async {
        while client.get_state().await.unwrap().workload.previews != 1 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("closing pv-a while paused must shrink live+pending preview count to 1");

    client.cancel_companion_quit("app-1".into()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(client.get_state().await.unwrap().workload.previews, 1);

    client.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child).await, 0);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
async fn in_flight_terminal_spawn_blocks_idle_checks_and_is_reaped_on_shutdown_and_revoke() {
    use gonggong::control::DaemonOrigin;
    use gonggong::control::RuntimeMode;
    use gonggong::control::server::{ControlServer, ControlServerConfig};
    use gonggong::daemon::{Daemon, Options};
    use gonggong::protocol::TerminalOpenAction;
    use gonggong::terminal::TerminalError;

    let work = tempfile::tempdir().unwrap();
    let sample_open = |sid: &str| TerminalOpen {
        action: TerminalOpenAction::Create,
        session_id: sid.into(),
        group_id: "g1".into(),
        bot_id: "b1".into(),
        workspace: WorkspaceSpec { cd_path: Some(work.path().to_string_lossy().into_owned()), ..Default::default() },
        cols: 80,
        rows: 24,
        after: 0,
        cwd: None,
    };

    // Part A: In-flight PTY after Session::spawn() (before sessions.insert) blocks upgrade lease & quit,
    // rejects new paused terminal creates, waits inside shutdown until terminated, and reaps the OS PTY tree.
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));
    let cfg = Config::load_from(home.path()).unwrap().unwrap();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some("app-1".into()),
            initial_mode: RuntimeMode::Companion,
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
                config: cfg,
                adapter_cmd: None,
                self_upgrade: false,
                attach_gate: Some(server.attach_gate()),
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    server.attach_daemon(daemon.clone());
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_state.ws_connects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let manager = daemon.engine().terminals();
    let spawned_pid = Arc::new(AtomicUsize::new(0));
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    {
        let spawned_pid = Arc::clone(&spawned_pid);
        let entered = Arc::clone(&entered);
        let release = Arc::clone(&release);
        manager.set_post_spawn_hook(move |pid| async move {
            spawned_pid.store(pid as usize, Ordering::SeqCst);
            entered.notify_waiters();
            release.notified().await;
        });
    }
    let m1 = manager.clone();
    let o1 = sample_open("s-flight-1");
    let open_task = tokio::spawn(async move { m1.open(o1).await });
    tokio::time::timeout(Duration::from_secs(5), entered.notified()).await.unwrap();
    let pid = spawned_pid.load(Ordering::SeqCst) as u32;
    assert_ne!(pid, 0);

    let mut client = connect_control(home.path()).await;
    let err_lease = client
        .acquire_upgrade_lease("app-1".into(), 15_000, Some("ctrl-1".into()), true)
        .await
        .unwrap_err();
    assert_eq!(err_lease.code(), Some(ControlErrorCode::WorkloadChanged));

    let prep = client.prepare_companion_quit("app-1".into()).await.unwrap();
    assert_eq!(prep.workload.terminals, 1, "in-flight PTY spawn must count in workload.terminals");
    let err_quit = client
        .confirm_companion_quit(
            "app-1".into(),
            prep.instance_id.clone(),
            Some(prep.prepare_token.clone()),
            false,
            Some(prep.workload.clone()),
        )
        .await
        .unwrap_err();
    assert_eq!(err_quit.code(), Some(ControlErrorCode::WorkloadChanged));

    // Paused IntakeGate must immediately refuse new TerminalOpenAction::Create without blocking on open_lock.
    let paused_res = manager.open(sample_open("s-paused-reject")).await;
    assert!(matches!(paused_res, Err(TerminalError::ShuttingDown)));

    // Forced shutdown must wait for the in-flight PTY termination before daemon exits.
    client
        .confirm_companion_quit(
            "app-1".into(),
            prep.instance_id,
            Some(prep.prepare_token),
            true,
            Some(prep.workload),
        )
        .await
        .unwrap();
    let mut exited = daemon.subscribe_exit();
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(!*exited.borrow(), "daemon must not finish shutdown before in-flight PTY is killed");

    release.notify_waiters();
    assert!(matches!(open_task.await.unwrap(), Err(TerminalError::ShuttingDown)));
    let _ = tokio::time::timeout(Duration::from_secs(5), exited.wait_for(|done| *done)).await.unwrap();
    daemon.wait_shared().await;
    assert!(manager.live().is_empty());

    let reaped = tokio::time::timeout(Duration::from_millis(600), async {
        loop {
            if unsafe { libc::kill(pid as i32, 0) } != 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(reaped.is_ok(), "spawned PTY root pid {pid} must be killed and reaped");
    drop(server);

    // Part B: Server RejectReason::Revoked during in-flight PTY spawn must kill PTY BEFORE wiping workspaces.
    let home2 = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home2.path().join("workspaces/g1/b1")).unwrap();
    std::fs::write(home2.path().join("workspaces/g1/b1/keep.txt"), "ok").unwrap();
    let ws2 = MockWsState::default();
    let port2 = start_mock_server(ws2.clone()).await;
    write_config(home2.path(), &format!("http://127.0.0.1:{port2}"));
    let cfg2 = Config::load_from(home2.path()).unwrap().unwrap();
    let daemon2 = Arc::new(
        Daemon::start(Options {
            home: home2.path().to_path_buf(),
            config: cfg2,
            adapter_cmd: None,
            self_upgrade: false,
            attach_gate: None,
            candidate_verify: false,
            skip_agent_probe: true,
        })
        .unwrap(),
    );
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws2.ws_connects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let manager2 = daemon2.engine().terminals();
    let spawned_pid2 = Arc::new(AtomicUsize::new(0));
    let entered2 = Arc::new(Notify::new());
    let release2 = Arc::new(Notify::new());
    {
        let spawned_pid2 = Arc::clone(&spawned_pid2);
        let entered2 = Arc::clone(&entered2);
        let release2 = Arc::clone(&release2);
        manager2.set_post_spawn_hook(move |pid| async move {
            spawned_pid2.store(pid as usize, Ordering::SeqCst);
            entered2.notify_waiters();
            release2.notified().await;
        });
    }
    let m2 = manager2.clone();
    let o2 = sample_open("s-flight-rev");
    let open_task2 = tokio::spawn(async move { m2.open(o2).await });
    tokio::time::timeout(Duration::from_secs(5), entered2.notified()).await.unwrap();
    let pid2 = spawned_pid2.load(Ordering::SeqCst) as u32;

    ws2.reject_next_revoked.store(true, Ordering::SeqCst);
    ws2.drop_ws.notify_waiters();
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws2.ws_connects.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert!(
        home2.path().join("workspaces/g1/b1/keep.txt").exists(),
        "workspaces MUST NOT be wiped while in-flight PTY spawn is still un-killed"
    );

    release2.notify_waiters();
    assert!(matches!(open_task2.await.unwrap(), Err(TerminalError::ShuttingDown)));
    let stopped = daemon2.wait_shared().await.expect("revoked exit");
    assert!(!stopped.wiped.is_empty());
    assert!(!home2.path().join("workspaces/g1/b1/keep.txt").exists());
    let reaped2 = tokio::time::timeout(Duration::from_millis(600), async {
        loop {
            if unsafe { libc::kill(pid2 as i32, 0) } != 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(reaped2.is_ok(), "revoked in-flight PTY pid {pid2} must be killed and reaped");
}

#[cfg(unix)]
#[tokio::test]
async fn clean_daemon_exit_preserves_prior_generation_lingering_sid_until_session_exits() {
    use gonggong::daemon::{Daemon, Options};
    use gonggong::revoke::UncleanShutdown;
    use std::os::unix::process::CommandExt;

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = h.join("workspaces/g1/b1");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("keep.txt"), "work").unwrap();
    write_config(h, "http://127.0.0.1:1");

    let mut dead_proc = std::process::Command::new("true").spawn().unwrap();
    let _ = dead_proc.wait();
    let mut sid_cmd = std::process::Command::new("sleep");
    sid_cmd
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe and isolates this helper in its own session ID.
    unsafe {
        sid_cmd.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut sid_child = sid_cmd.spawn().unwrap();
    UncleanShutdown::record_for_pid(h, dead_proc.id(), vec![sid_child.id()]).unwrap();

    // Generation 2 starts and exits cleanly while Generation 1's lingering SID is still alive.
    let daemon = Arc::new(
        Daemon::start(Options {
            home: h.to_path_buf(),
            config: Config::load_from(h).unwrap().unwrap(),
            adapter_cmd: Some("true".into()),
            self_upgrade: false,
            attach_gate: None,
            candidate_verify: false,
            skip_agent_probe: true,
        })
        .unwrap(),
    );
    daemon.shutdown_handle().request();
    assert!(daemon.wait_shared().await.is_none());

    assert!(
        UncleanShutdown::path(h).is_file(),
        "clean exit of generation 2 MUST preserve generation 1's live lingering SID record"
    );
    std::fs::remove_file(h.join("config.json")).unwrap();
    UnbindIntent::write(h, true).unwrap();
    UnbindIntent::sweep_if_unbound(h);
    assert!(ws.join("keep.txt").is_file(), "workspaces must NOT be wiped while gen-1 lingering SID lives");

    let _ = sid_child.kill();
    let _ = sid_child.wait();
    UnbindIntent::sweep_if_unbound(h);
    assert!(!ws.join("keep.txt").exists(), "workspaces must wipe once gen-1 lingering SID exits");
    assert!(!UncleanShutdown::path(h).exists());
}

#[tokio::test]
async fn version_switch_and_control_leases_are_mutually_exclusive_in_both_orders() {
    use gonggong::control::DaemonOrigin;
    use gonggong::control::RuntimeMode;
    use gonggong::control::server::{ControlServer, ControlServerConfig};
    use gonggong::daemon::{Daemon, Options};

    // Order A: Upgrade lease or PrepareCompanionQuit wins first -> version switch cannot commit until cancelled.
    {
        let home = tempfile::tempdir().unwrap();
        let ws_state = MockWsState::default();
        let port = start_mock_server(ws_state).await;
        write_config(home.path(), &format!("http://127.0.0.1:{port}"));

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::DesktopManaged,
                install_id: Some("app-1".into()),
                initial_mode: RuntimeMode::Companion,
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
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let mut client = connect_control(home.path()).await;
        let _prep = client.prepare_companion_quit("app-1".into()).await.unwrap();
        assert!(
            !daemon.intake_gate().try_commit_switch(|| true),
            "version switch must NOT commit while companion prepare-quit holds gate"
        );
        client.cancel_companion_quit("app-1".into()).await.unwrap();

        client.acquire_upgrade_lease("app-1".into(), 60_000, Some("ctrl-1".into()), true).await.unwrap();
        assert!(
            !daemon.intake_gate().try_commit_switch(|| true),
            "version switch must NOT commit while upgrade lease holds gate"
        );
        client.cancel_upgrade_lease("app-1".into()).await.unwrap();
        assert!(daemon.intake_gate().try_commit_switch(|| true));

        // Cleanup: daemon intake now shutting_down; confirm shutdown works cleanly.
        daemon.shutdown_handle().request();
        assert!(daemon.wait_shared().await.is_none());
        drop(server);
    }

    // Order B: Version switch commits first -> PrepareCompanionQuit and AcquireUpgradeLease (both require_idle
    // values) MUST reject with InvalidState and never clear shutting_down/paused.
    {
        let home = tempfile::tempdir().unwrap();
        let ws_state = MockWsState::default();
        let port = start_mock_server(ws_state).await;
        write_config(home.path(), &format!("http://127.0.0.1:{port}"));

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::DesktopManaged,
                install_id: Some("app-1".into()),
                initial_mode: RuntimeMode::Companion,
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
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let mut client = connect_control(home.path()).await;
        assert!(daemon.intake_gate().try_commit_switch(|| true));

        let err_prep = client.prepare_companion_quit("app-1".into()).await.unwrap_err();
        assert_eq!(
            err_prep.code(),
            Some(ControlErrorCode::InvalidState),
            "prepare_companion_quit must reject with InvalidState once version switch committed: {err_prep:?}"
        );
        let err_lease_idle = client
            .acquire_upgrade_lease("app-1".into(), 60_000, Some("ctrl-1".into()), true)
            .await
            .unwrap_err();
        assert_eq!(
            err_lease_idle.code(),
            Some(ControlErrorCode::InvalidState),
            "acquire_upgrade_lease(require_idle=true) must reject after switch commit: {err_lease_idle:?}"
        );
        let err_lease_force = client
            .acquire_upgrade_lease("app-1".into(), 60_000, Some("ctrl-1".into()), false)
            .await
            .unwrap_err();
        assert_eq!(
            err_lease_force.code(),
            Some(ControlErrorCode::InvalidState),
            "acquire_upgrade_lease(require_idle=false) must reject after switch commit: {err_lease_force:?}"
        );

        let _ = client.cancel_companion_quit("app-1".into()).await;
        let _ = client.cancel_upgrade_lease("app-1".into()).await;
        assert!(daemon.intake_gate().is_shutting_down());
        assert!(daemon.intake_gate().is_paused());

        daemon.shutdown_handle().request();
        assert!(daemon.wait_shared().await.is_none());
        drop(server);
    }
}

#[cfg(unix)]
struct RestoreDirMode {
    dir: std::path::PathBuf,
    mode: u32,
}

#[cfg(unix)]
impl Drop for RestoreDirMode {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(self.mode));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn pre_persisted_pty_sid_protects_workspaces_after_double_write_failure_and_daemon_exit() {
    use gonggong::protocol::TerminalOpenAction;
    use gonggong::revoke::UncleanShutdown;
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = h.join("workspaces/g1/b1");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("keep.txt"), "precious-work").unwrap();
    let pty_pid_file = h.join("pty.pid");
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(h, &format!("http://127.0.0.1:{port}"));

    let mut child = spawn_gg(
        h,
        &["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion"],
    );
    let _client = connect_control(h).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let tunnel_tx = loop {
        if let Some(tx) = ws_state.tunnel_ws.lock().unwrap().as_ref().cloned() {
            break tx;
        }
        tokio::time::timeout_at(deadline, ws_state.tunnel_notify.notified()).await.unwrap();
    };

    let open = TunnelOpen {
        target: TunnelTarget::Terminal {
            terminal: Box::new(TerminalOpen {
                action: TerminalOpenAction::Create,
                session_id: "pty-prepersist-1".into(),
                group_id: "g1".into(),
                bot_id: "b1".into(),
                workspace: WorkspaceSpec {
                    cd_path: Some(ws.to_string_lossy().into_owned()),
                    ..Default::default()
                },
                cols: 80,
                rows: 24,
                after: 0,
                cwd: None,
            }),
        },
        method: String::new(),
        path: String::new(),
        headers: vec![],
        upgrade: false,
    };
    tunnel_tx
        .send(Message::Binary(
            Frame { stream_id: 77, kind: FrameType::Open, payload: Bytes::from(serde_json::to_vec(&open).unwrap()) }
                .encode(),
        ))
        .unwrap();

    // Wait for Head frame confirming the PTY is open, then instruct shell to trap HUP and record its root PID (= SID).
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let found = ws_state
                .tunnel_in
                .lock()
                .unwrap()
                .iter()
                .any(|f| f.stream_id == 77 && f.kind == FrameType::Head);
            if found {
                break;
            }
            ws_state.tunnel_notify.notified().await;
        }
    })
    .await
    .expect("timed out waiting for PTY Head");

    let cmd = format!("exec sh -c 'trap \"\" HUP TERM; echo $$ > \"{}\"; exec sleep 30'\r", pty_pid_file.display());
    tunnel_tx
        .send(Message::Binary(Frame { stream_id: 77, kind: FrameType::Data, payload: Bytes::from(cmd) }.encode()))
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !pty_pid_file.is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("timed out waiting for PTY shell pid file");
    let pty_pid: u32 = std::fs::read_to_string(&pty_pid_file).unwrap().trim().parse().unwrap();

    // Simulate an un-writable home at shutdown (blocking both unclean-shutdown.json updates and .poison creation)
    // followed by the worker process exiting and releasing daemon.lock while the PTY session process remains alive.
    let mode_guard = RestoreDirMode { dir: h.to_path_buf(), mode: 0o755 };
    std::fs::set_permissions(h, std::fs::Permissions::from_mode(0o555)).unwrap();
    let _ = child.kill();
    let _ = child.wait();
    drop(mode_guard);

    assert!(Lock::acquire(h).is_ok(), "daemon.lock must be released once worker process exits");
    assert!(!UncleanShutdown::poison_path(h).exists(), "poison sentinel could not be written on 0o555 home");

    std::fs::remove_file(h.join("config.json")).unwrap();
    UnbindIntent::write(h, true).unwrap();
    UnbindIntent::sweep_if_unbound(h);

    assert!(
        ws.join("keep.txt").is_file(),
        "pre-persisted active PTY SID MUST block workspace wipe even after double write failure and daemon exit"
    );

    unsafe {
        libc::kill(pty_pid as i32, libc::SIGKILL);
    }
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if unsafe { libc::kill(pty_pid as i32, 0) } != 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    UnbindIntent::sweep_if_unbound(h);
    assert!(!ws.join("keep.txt").exists(), "workspaces must wipe once lingering PTY SID actually exits");
}

#[cfg(unix)]
#[tokio::test]
async fn terminal_open_fails_closed_and_reaps_pty_when_pre_work_marker_write_fails() {
    use gonggong::daemon::{Daemon, Options};
    use gonggong::protocol::TerminalOpenAction;
    use gonggong::terminal::TerminalError;
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));
    let cfg = Config::load_from(home.path()).unwrap().unwrap();
    let daemon = Daemon::start(Options {
        home: home.path().to_path_buf(),
        config: cfg,
        adapter_cmd: Some("true".into()),
        self_upgrade: false,
        attach_gate: None,
        candidate_verify: false,
        skip_agent_probe: true,
    })
    .unwrap();

    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_state.ws_connects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let mode_guard = RestoreDirMode { dir: home.path().to_path_buf(), mode: 0o755 };
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o555)).unwrap();

    let res = daemon
        .engine()
        .terminals()
        .open(TerminalOpen {
            action: TerminalOpenAction::Create,
            session_id: "pty-fail-closed".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            workspace: WorkspaceSpec { cd_path: Some(work.path().to_string_lossy().into_owned()), ..Default::default() },
            cols: 80,
            rows: 24,
            after: 0,
            cwd: None,
        })
        .await;
    drop(mode_guard);

    assert!(
        matches!(res, Err(TerminalError::Io(_))),
        "TerminalManager::open MUST fail closed when active SID marker cannot be persisted"
    );
    assert_eq!(daemon.engine().terminals().active_count(), 0);
    daemon.shutdown_handle().request();
    assert!(daemon.wait_shared().await.is_none());
}

#[tokio::test]
async fn protocol_reject_upgrade_respects_lease_and_prepare_during_download() {
    let home = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let payload = b"#!/bin/sh\necho mock-gg-99.9.9\n".to_vec();
    let digest = sha(&payload);
    *ws_state.download_bytes.lock().unwrap() = payload;
    let download_entered = Arc::new(Notify::new());
    let download_release = Arc::new(Notify::new());
    *ws_state.download_gate.lock().unwrap() = Some((Arc::clone(&download_entered), Arc::clone(&download_release)));
    *ws_state.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.9.9".into(),
        url: "/downloads/gg-next".into(),
        sha256: digest,
        release_notes: None,
    });
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let mut cmd = Command::new(gg_bin());
    cmd.args(["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion"])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    let mut child = cmd.spawn().unwrap();

    // Pause mid-download inside stage_protocol_upgrade / try_protocol_upgrade.
    tokio::time::timeout(Duration::from_secs(5), download_entered.notified())
        .await
        .expect("timed out waiting for protocol upgrade download to start");

    // Acquire an upgrade lease while the protocol upgrade binary download is in flight.
    let mut client = connect_control(home.path()).await;
    client
        .acquire_upgrade_lease("app-1".into(), 60_000, Some("gui-1".into()), true)
        .await
        .expect("upgrade lease during download must succeed");

    // Allow the download & verification to finish: the active upgrade lease MUST block committing handoff.json / exiting.
    download_release.notify_waiters();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !desktop_bin::bin_path(home.path(), "99.9.9").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("staged protocol binary 99.9.9 must land on disk");
    tokio::time::sleep(Duration::from_millis(180)).await;

    assert!(
        !desktop_bin::handoff_path(home.path()).exists(),
        "protocol switch MUST NOT write handoff.json while an upgrade lease holds IntakeGate"
    );
    assert!(
        child.try_wait().unwrap().is_none(),
        "worker MUST NOT exit for protocol switch while an upgrade lease is active"
    );
    let st = client.get_state().await.unwrap();
    assert_eq!(st.phase, ServerPhase::Ready, "worker control IPC must remain Ready while lease blocks protocol switch");

    // Also acquire PrepareCompanionQuit before releasing the lease -> cancelling the lease still stays paused.
    let _prep = client.prepare_companion_quit("app-1".into()).await.unwrap();
    client.cancel_upgrade_lease("app-1".into()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(
        !desktop_bin::handoff_path(home.path()).exists(),
        "PrepareCompanionQuit must continue blocking protocol handoff after lease is cancelled"
    );
    assert!(child.try_wait().unwrap().is_none());

    // Cancelling PrepareCompanionQuit releases IntakeGate -> staged protocol upgrade immediately commits & exits 75.
    client.cancel_companion_quit("app-1".into()).await.unwrap();
    let code = wait_exit(child).await;
    assert_eq!(code, EXIT_VERSION_SWITCH, "worker must exit cleanly into staged protocol upgrade after gates clear");
    let handoff = desktop_bin::take_handoff(home.path()).expect("handoff.json written once gates clear");
    assert_eq!(handoff.target_version, "99.9.9");
    assert!(handoff.protocol_reject);
    assert_eq!(handoff.rejected_version.as_deref(), Some(gonggong::upgrade::CURRENT));
}

#[tokio::test]
async fn deferred_protocol_switch_with_pending_run_completes_after_unlock_without_running_on_old_binary() {
    let home = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let ws_state = MockWsState::default();
    let payload = b"#!/bin/sh\necho mock-gg-99.9.9\n".to_vec();
    let digest = sha(&payload);
    *ws_state.download_bytes.lock().unwrap() = payload;
    let port = start_mock_server(ws_state.clone()).await;
    write_config(home.path(), &format!("http://127.0.0.1:{port}"));

    let agent_cmd = mock_agent_cmd();
    let mut cmd = Command::new(gg_bin());
    cmd.args(["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion", "--adapter-cmd", &agent_cmd])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    let mut child = cmd.spawn().unwrap();

    let mut client = connect_control(home.path()).await;
    let mut sub = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    while !matches!(sub.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    // Pause intake via PrepareCompanionQuit and buffer an incoming RunStart in IntakeGate.pending.
    let _prep = client.prepare_companion_quit("app-1".into()).await.unwrap();
    let mut run = sample_run("r-pending-proto", "mock:say must-not-run-on-old-bin");
    run.workspace.cd_path = Some(work.path().to_string_lossy().into_owned());
    ws_state.live_runs.lock().unwrap().push("r-pending-proto".into());
    send_ws(&ws_state, &ServerToDaemon::RunStart(Box::new(run))).await;
    tokio::time::timeout(Duration::from_secs(3), async {
        while client.get_state().await.unwrap().workload.runs != 1 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("pending RunStart must appear in workload.runs");

    // Reconnect hits RejectReason::Protocol with upgrade target while PrepareCompanionQuit + pending RunStart exist.
    *ws_state.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.9.9".into(),
        url: "/downloads/gg-next".into(),
        sha256: digest,
        release_notes: None,
    });
    ws_state.drop_ws.notify_waiters();

    tokio::time::timeout(Duration::from_secs(5), async {
        while !desktop_bin::bin_path(home.path(), "99.9.9").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("protocol upgrade binary 99.9.9 must download during deferred pause");
    tokio::time::sleep(Duration::from_millis(120)).await;

    assert!(
        !desktop_bin::handoff_path(home.path()).exists(),
        "deferred protocol switch must wait while PrepareCompanionQuit is still held"
    );
    assert!(child.try_wait().unwrap().is_none());
    assert_eq!(client.get_state().await.unwrap().workload.runs, 1);

    // Releasing PrepareCompanionQuit must commit the protocol switch without deadlocking on non-empty `pending`
    // and without executing `r-pending-proto` on the rejected old binary.
    client.cancel_companion_quit("app-1".into()).await.unwrap();
    let code = tokio::time::timeout(Duration::from_secs(6), wait_exit(child))
        .await
        .expect("worker must not deadlock in ProtocolSwitchDeferred after PrepareCompanionQuit is cancelled");
    assert_eq!(code, EXIT_VERSION_SWITCH);
    assert!(
        ws_state.run_done.lock().unwrap().is_empty(),
        "deferred RunStart must NOT execute on the protocol-rejected old binary"
    );
    let handoff = desktop_bin::take_handoff(home.path()).expect("handoff.json written after unlock");
    assert_eq!(handoff.target_version, "99.9.9");
    assert!(handoff.protocol_reject);
    assert_eq!(handoff.rejected_version.as_deref(), Some(gonggong::upgrade::CURRENT));

    // Pending unstarted run must be persisted for the replacement binary's Hello.requeueRuns.
    assert_eq!(desktop_bin::load_requeue_runs(home.path()).unwrap(), vec!["r-pending-proto".to_string()]);
    assert!(desktop_bin::requeue_runs_path(home.path()).is_file());

    // Launch upgraded worker B (--candidate-verify) on the same home & mock server; B must hand back
    // `r-pending-proto` via Hello.requeueRuns so reconcile does NOT mark it interrupted, execute it ONCE, and clear the handoff file.
    let hellos_before = ws_state.hello_requeue_runs_history.lock().unwrap().len();
    let mut cmd_b = Command::new(gg_bin());
    cmd_b
        .args([
            "run",
            "--origin",
            "desktop",
            "--install-id",
            "app-1",
            "--mode",
            "companion",
            "--candidate-verify",
            "--adapter-cmd",
            &agent_cmd,
        ])
        .env("GONGGONG_HOME", home.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let child_b = cmd_b.spawn().unwrap();
    let mut client_b = connect_control(home.path()).await;
    let mut sub_b = ControlClient::connect(home.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while client_b.get_state().await.unwrap().phase != ServerPhase::Ready {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    client_b.approve_candidate("app-1".into(), gonggong::upgrade::CURRENT.into()).await.unwrap();
    while !matches!(sub_b.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub_b.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    assert_eq!(wait_run_done(&ws_state, "r-pending-proto").await, "Completed");
    assert_eq!(ws_state.run_done_counts.lock().unwrap().get("r-pending-proto").copied(), Some(1));
    assert!(
        ws_state.interrupted_by_reconcile.lock().unwrap().is_empty(),
        "server reconcile must NOT mark handed-off pending r-pending-proto interrupted"
    );
    let b_requeue_hello = ws_state.hello_requeue_runs_history.lock().unwrap()[hellos_before].clone();
    assert_eq!(b_requeue_hello, vec!["r-pending-proto".to_string()]);
    assert!(
        !desktop_bin::requeue_runs_path(home.path()).exists(),
        "requeue-runs.json must be removed after Welcome + commit_verified"
    );

    // Next WS reconnect on B must send empty requeueRuns.
    ws_state.drop_ws.notify_waiters();
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_state.hello_requeue_runs_history.lock().unwrap().len() <= hellos_before + 1 {
            ws_state.run_notify.notified().await;
        }
    })
    .await
    .unwrap();
    assert!(ws_state.hello_requeue_runs_history.lock().unwrap()[hellos_before + 1].is_empty());

    client_b.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child_b).await, 0);
}

#[cfg(unix)]
#[tokio::test]
async fn protocol_switch_excludes_cancelled_pending_run_and_preserves_requeue_across_candidate_chain() {
    use gonggong::supervisor::{SuperviseConfig, run_supervisor};
    use std::os::unix::fs::PermissionsExt;

    assert_ne!(
        std::env::var("GONGGONG_NO_AUTO_UPGRADE").ok().as_deref(),
        Some("1"),
        "test requires auto-upgrade enabled for real gg candidate binary B"
    );

    // Part A: If a paused worker receives [RunStart, RunCancel] before committing a protocol switch,
    // that run must NOT be requeued in requeue-runs.json, and B must let server reconcile interrupt it without running.
    let home_a = tempfile::tempdir().unwrap();
    let work_a = tempfile::tempdir().unwrap();
    let ws_a = MockWsState::default();
    let payload_a = b"#!/bin/sh\necho mock-gg-99.9.9\n".to_vec();
    *ws_a.download_bytes.lock().unwrap() = payload_a.clone();
    let digest_a = sha(&payload_a);
    let port_a = start_mock_server(ws_a.clone()).await;
    write_config(home_a.path(), &format!("http://127.0.0.1:{port_a}"));

    let agent_cmd = mock_agent_cmd();
    let mut cmd_a = Command::new(gg_bin());
    cmd_a
        .args(["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion", "--adapter-cmd", &agent_cmd])
        .env("GONGGONG_HOME", home_a.path())
        .env("GONGGONG_NO_AGENT_PROBE", "1")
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
    let child_a = cmd_a.spawn().unwrap();
    let mut client_a = connect_control(home_a.path()).await;
    let mut sub_a = ControlClient::connect(home_a.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    while !matches!(sub_a.initial().1.as_ref().map(|s| &s.conn), Some(Conn::Online { .. })) {
        let Ok((_, st)) = sub_a.next().await.unwrap() else { break };
        if matches!(st.conn, Conn::Online { .. }) {
            break;
        }
    }

    let _prep = client_a.prepare_companion_quit("app-1".into()).await.unwrap();
    let mut cancelled_run = sample_run("r-cancelled-before-switch", "mock:say must-never-run");
    cancelled_run.workspace.cd_path = Some(work_a.path().to_string_lossy().into_owned());
    send_ws(&ws_a, &ServerToDaemon::RunStart(Box::new(cancelled_run))).await;
    send_ws(&ws_a, &ServerToDaemon::RunCancel { run_id: "r-cancelled-before-switch".into() }).await;
    tokio::time::sleep(Duration::from_millis(120)).await;

    *ws_a.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.9.9".into(),
        url: "/downloads/gg-next".into(),
        sha256: digest_a,
        release_notes: None,
    });
    ws_a.drop_ws.notify_waiters();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !desktop_bin::bin_path(home_a.path(), "99.9.9").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    client_a.cancel_companion_quit("app-1".into()).await.unwrap();
    assert_eq!(wait_exit(child_a).await, EXIT_VERSION_SWITCH);
    assert!(
        desktop_bin::load_requeue_runs(home_a.path()).unwrap().is_empty(),
        "cancelled pending run must NOT be saved into requeue-runs.json"
    );
    let _ = desktop_bin::take_handoff(home_a.path());

    // Start replacement worker B on home_a -> reconcile interrupts r-cancelled-before-switch, agent never runs.
    let child_a2 = Command::new(gg_bin())
        .args(["run", "--origin", "desktop", "--install-id", "app-1", "--mode", "companion", "--adapter-cmd", &agent_cmd])
        .env("GONGGONG_HOME", home_a.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut client_a2 = connect_control(home_a.path()).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws_a.interrupted_by_reconcile.lock().unwrap().is_empty() {
            ws_a.run_notify.notified().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(ws_a.interrupted_by_reconcile.lock().unwrap().as_slice(), ["r-cancelled-before-switch"]);
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(ws_a.run_done.lock().unwrap().is_empty(), "cancelled pending run must never run on replacement worker");
    client_a2.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(child_a2).await, 0);

    // Part B: A -> B (--candidate-verify hits RejectReason::Protocol) -> C preserves requeue-runs.json across the chain.
    let home_b = tempfile::tempdir().unwrap();
    let h = home_b.path();
    let ws_b = MockWsState::default();
    let seen_requeue = h.join("c-saw-requeue.json");
    let current = gonggong::upgrade::CURRENT;
    let c_state = serde_json::to_string(&BinState {
        current_version: Some("99.9.9".into()),
        previous_version: None,
        candidate_version: None,
        stage: Some(SwitchStage::Committed),
        refused_versions: vec![],
        protocol_rejected_versions: vec!["0.0.1".into(), current.into()],
    })
    .unwrap();
    let c_script = format!(
        "#!/bin/sh\ncp '{}' '{}'\ncat > '{}' <<'EOF'\n{c_state}\nEOF\nexit 0\n",
        desktop_bin::requeue_runs_path(h).display(),
        seen_requeue.display(),
        desktop_bin::state_path(h).display(),
    )
    .into_bytes();
    let c_digest = sha(&c_script);
    *ws_b.download_bytes.lock().unwrap() = c_script;
    *ws_b.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.9.9".into(),
        url: "/downloads/gg-next".into(),
        sha256: c_digest,
        release_notes: None,
    });
    let port_b = start_mock_server(ws_b.clone()).await;
    write_config(h, &format!("http://127.0.0.1:{port_b}"));

    let a_bin = desktop_bin::bin_path(h, "0.0.1");
    std::fs::create_dir_all(a_bin.parent().unwrap()).unwrap();
    std::fs::write(
        &a_bin,
        format!(
            "#!/bin/sh\ncat > '{}' <<'REQ'\n{{\"runIds\":[\"r-chained\"]}}\nREQ\ncat > '{}' <<'EOF'\n{{\"targetVersion\":\"{current}\",\"protocolReject\":true,\"rejectedVersion\":\"0.0.1\"}}\nEOF\nexit {EXIT_VERSION_SWITCH}\n",
            desktop_bin::requeue_runs_path(h).display(),
            desktop_bin::handoff_path(h).display(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&a_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

    let b_bin = desktop_bin::bin_path(h, current);
    std::fs::create_dir_all(b_bin.parent().unwrap()).unwrap();
    std::fs::copy(gg_bin(), &b_bin).unwrap();
    save_state(
        h,
        &BinState {
            current_version: Some("0.0.1".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();

    let mut cfg = SuperviseConfig::for_home(h.to_path_buf(), "app-1".into());
    cfg.adapter_cmd = Some(agent_cmd);
    cfg.no_agent_probe = true;
    cfg.candidate_timeout = Duration::from_secs(15);
    cfg.lock_release_timeout = Duration::from_secs(5);
    cfg.backoffs = vec![Duration::from_millis(5)];

    let code = tokio::time::timeout(Duration::from_secs(20), run_supervisor(cfg))
        .await
        .expect("supervisor A -> B -> C chain with requeue-runs must not hang")
        .unwrap();
    assert_eq!(code, 0);

    let saw_val: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&seen_requeue).unwrap()).unwrap();
    assert_eq!(saw_val["runIds"], serde_json::json!(["r-chained"]));
    assert!(
        ws_b.hello_requeue_runs_history.lock().unwrap().iter().any(|ids| ids == &["r-chained"]),
        "B must include r-chained in its Hello.requeueRuns even on initial protocol-reject handshake"
    );
}

#[tokio::test]
async fn requeue_file_read_and_cleanup_errors_fail_closed_without_losing_or_duplicating_runs() {
    let agent_cmd = mock_agent_cmd();

    // Case 1: Unreadable / corrupt requeue-runs.json must block WS Hello until fixed and retry without losing r-read-recover.
    let home1 = tempfile::tempdir().unwrap();
    let work1 = tempfile::tempdir().unwrap();
    let ws1 = MockWsState::default();
    let mut r1 = sample_run("r-read-recover", "mock:say recovered-after-read");
    r1.workspace.cd_path = Some(work1.path().to_string_lossy().into_owned());
    ws1.dispatched_runs.lock().unwrap().insert("r-read-recover".into(), r1);
    ws1.live_runs.lock().unwrap().push("r-read-recover".into());
    let port1 = start_mock_server(ws1.clone()).await;
    write_config(home1.path(), &format!("http://127.0.0.1:{port1}"));
    save_state(
        home1.path(),
        &BinState {
            current_version: Some(gonggong::upgrade::CURRENT.into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();
    std::fs::write(desktop_bin::requeue_runs_path(home1.path()), b"{corrupt-json").unwrap();

    let c1 = Command::new(gg_bin())
        .args([
            "run",
            "--origin",
            "desktop",
            "--install-id",
            "app-1",
            "--mode",
            "companion",
            "--adapter-cmd",
            &agent_cmd,
        ])
        .env("GONGGONG_HOME", home1.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ctrl1 = connect_control(home1.path()).await;
    let _sub1 = ControlClient::connect(home1.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(
        ws1.hello_active_runs_history.lock().unwrap().is_empty(),
        "corrupt requeue-runs.json must block sending Hello instead of wiping pending runs"
    );
    assert!(ws1.interrupted_by_reconcile.lock().unwrap().is_empty());

    // Repair requeue-runs.json while worker retries -> next attempt sends Hello.requeueRuns and runs r-read-recover once.
    std::fs::write(
        desktop_bin::requeue_runs_path(home1.path()),
        serde_json::to_vec(&serde_json::json!({ "runIds": ["r-read-recover"] })).unwrap(),
    )
    .unwrap();
    assert_eq!(wait_run_done(&ws1, "r-read-recover").await, "Completed");
    assert_eq!(ws1.run_done_counts.lock().unwrap().get("r-read-recover").copied(), Some(1));
    assert!(ws1.interrupted_by_reconcile.lock().unwrap().is_empty());
    assert!(!desktop_bin::requeue_runs_path(home1.path()).exists());
    ctrl1.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(c1).await, 0);

    // Case 2: If removing requeue-runs.json fails on Welcome, worker must close WS before opening intake/executing runs;
    // restarting once the obstruction clears executes r-unlink-recover once without duplicating it.
    let home2 = tempfile::tempdir().unwrap();
    let work2 = tempfile::tempdir().unwrap();
    let ws2 = MockWsState::default();
    let mut r2 = sample_run("r-unlink-recover", "mock:say clean-once");
    r2.workspace.cd_path = Some(work2.path().to_string_lossy().into_owned());
    ws2.dispatched_runs.lock().unwrap().insert("r-unlink-recover".into(), r2);
    ws2.live_runs.lock().unwrap().push("r-unlink-recover".into());
    let rq_path2 = desktop_bin::requeue_runs_path(home2.path());
    std::fs::create_dir_all(rq_path2.parent().unwrap()).unwrap();
    std::fs::write(&rq_path2, serde_json::to_vec(&serde_json::json!({ "runIds": ["r-unlink-recover"] })).unwrap())
        .unwrap();
    let rq_hook = rq_path2.clone();
    *ws2.on_hello_before_welcome.lock().unwrap() = Some(Box::new(move || {
        // Obstruct requeue-runs.json as a directory before Welcome arrives so clear_requeue_runs deterministically fails.
        std::fs::remove_file(&rq_hook).unwrap();
        std::fs::create_dir_all(&rq_hook).unwrap();
    }));
    let port2 = start_mock_server(ws2.clone()).await;
    write_config(home2.path(), &format!("http://127.0.0.1:{port2}"));
    save_state(
        home2.path(),
        &BinState {
            current_version: Some(gonggong::upgrade::CURRENT.into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();

    let c2a = Command::new(gg_bin())
        .args([
            "run",
            "--origin",
            "desktop",
            "--install-id",
            "app-1",
            "--mode",
            "companion",
            "--adapter-cmd",
            &agent_cmd,
        ])
        .env("GONGGONG_HOME", home2.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ctrl2a = connect_control(home2.path()).await;
    let _sub2a = ControlClient::connect(home2.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while ws2.hello_requeue_runs_history.lock().unwrap().is_empty() {
            ws2.run_notify.notified().await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(350)).await;
    assert!(
        ws2.run_done.lock().unwrap().is_empty(),
        "clear_requeue_runs failure on Welcome must refuse to open intake / execute RunStart"
    );
    ctrl2a.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(c2a).await, 0);

    // Replace directory with the preserved requeue ID and restart -> succeeds once with zero duplication.
    std::fs::remove_dir_all(&rq_path2).unwrap();
    std::fs::write(&rq_path2, serde_json::to_vec(&serde_json::json!({ "runIds": ["r-unlink-recover"] })).unwrap())
        .unwrap();
    let c2b = Command::new(gg_bin())
        .args([
            "run",
            "--origin",
            "desktop",
            "--install-id",
            "app-1",
            "--mode",
            "companion",
            "--adapter-cmd",
            &agent_cmd,
        ])
        .env("GONGGONG_HOME", home2.path())
        .env("GONGGONG_NO_AUTO_UPGRADE", "1")
        .env("GONGGONG_NO_AGENT_PROBE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ctrl2b = connect_control(home2.path()).await;
    let _sub2b = ControlClient::connect(home2.path())
        .await
        .unwrap()
        .subscribe_status(Some("app-1".into()), true, None)
        .await
        .unwrap();
    assert_eq!(wait_run_done(&ws2, "r-unlink-recover").await, "Completed");
    assert_eq!(ws2.run_done_counts.lock().unwrap().get("r-unlink-recover").copied(), Some(1));
    assert!(ws2.interrupted_by_reconcile.lock().unwrap().is_empty());
    assert!(!rq_path2.exists());
    ctrl2b.shutdown_for_unbind(false, Some("app-1".into())).await.unwrap();
    assert_eq!(wait_exit(c2b).await, 0);
}

#[cfg(unix)]
#[tokio::test]
async fn candidate_rejected_for_protocol_on_first_handshake_chains_upgrade_to_newer_version() {
    use gonggong::supervisor::{SuperviseConfig, run_supervisor};
    use std::os::unix::fs::PermissionsExt;

    assert_ne!(
        std::env::var("GONGGONG_NO_AUTO_UPGRADE").ok().as_deref(),
        Some("1"),
        "test requires auto-upgrade enabled for real gg candidate binary B"
    );

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws_state = MockWsState::default();
    let trace = h.join("chain-trace.log");
    let current = gonggong::upgrade::CURRENT;

    // Candidate C ("99.9.9"): marks itself Committed in current.json, records execution in trace, and exits 0.
    let c_state = serde_json::to_string(&BinState {
        current_version: Some("99.9.9".into()),
        previous_version: None,
        candidate_version: None,
        stage: Some(SwitchStage::Committed),
        refused_versions: vec![],
        protocol_rejected_versions: vec!["0.0.1".into(), current.into()],
    })
    .unwrap();
    let c_script = format!(
        "#!/bin/sh\necho 'C:99.9.9' >> '{}'\ncat > '{}' <<'EOF'\n{c_state}\nEOF\nexit 0\n",
        trace.display(),
        desktop_bin::state_path(h).display()
    )
    .into_bytes();
    let c_digest = sha(&c_script);
    *ws_state.download_bytes.lock().unwrap() = c_script;
    *ws_state.reject_first_protocol.lock().unwrap() = Some(UpgradeInfo {
        version: "99.9.9".into(),
        url: "/downloads/gg-next".into(),
        sha256: c_digest,
        release_notes: None,
    });
    let mut never_run = sample_run("r-never-on-b", "mock:say leaked");
    never_run.workspace.cd_path = Some(h.to_string_lossy().into_owned());
    *ws_state.auto_send_on_welcome.lock().unwrap() = Some(ServerToDaemon::RunStart(Box::new(never_run)));

    let port = start_mock_server(ws_state.clone()).await;
    write_config(h, &format!("http://127.0.0.1:{port}"));

    // Binary A ("0.0.1") immediately issues a protocol-reject handoff to real candidate B (`CURRENT`).
    let a_bin = desktop_bin::bin_path(h, "0.0.1");
    std::fs::create_dir_all(a_bin.parent().unwrap()).unwrap();
    std::fs::write(
        &a_bin,
        format!(
            "#!/bin/sh\necho 'A:0.0.1' >> '{}'\ncat > '{}' <<'EOF'\n{{\"targetVersion\":\"{current}\",\"protocolReject\":true,\"rejectedVersion\":\"0.0.1\"}}\nEOF\nexit {EXIT_VERSION_SWITCH}\n",
            trace.display(),
            desktop_bin::handoff_path(h).display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&a_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

    // Candidate B (`CURRENT`) is the real compiled `gg` binary launched with `--candidate-verify`.
    let b_bin = desktop_bin::bin_path(h, current);
    std::fs::create_dir_all(b_bin.parent().unwrap()).unwrap();
    std::fs::copy(gg_bin(), &b_bin).unwrap();

    save_state(
        h,
        &BinState {
            current_version: Some("0.0.1".into()),
            stage: Some(SwitchStage::Committed),
            ..Default::default()
        },
    )
    .unwrap();

    let mut cfg = SuperviseConfig::for_home(h.to_path_buf(), "app-1".into());
    cfg.adapter_cmd = Some(mock_agent_cmd());
    cfg.no_agent_probe = true;
    cfg.candidate_timeout = Duration::from_secs(15);
    cfg.lock_release_timeout = Duration::from_secs(5);
    cfg.backoffs = vec![Duration::from_millis(5)];

    let code = match tokio::time::timeout(Duration::from_secs(20), run_supervisor(cfg)).await {
        Ok(res) => res.unwrap(),
        Err(_) => {
            if let Ok(mut c) = ControlClient::connect(h).await {
                let _ = c.shutdown_for_unbind(false, Some("app-1".into())).await;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            panic!("supervisor A -> B (candidate protocol reject) -> C chain upgrade must not hang");
        }
    };
    assert_eq!(code, 0);

    let trace_lines: Vec<String> = std::fs::read_to_string(&trace).unwrap().lines().map(String::from).collect();
    assert_eq!(trace_lines, ["A:0.0.1", "C:99.9.9"]);
    let st = load_state(h).unwrap();
    assert_eq!(st.current_version.as_deref(), Some("99.9.9"));
    assert!(st.protocol_rejected_versions.iter().any(|v| v == "0.0.1"), "{st:?}");
    assert!(st.protocol_rejected_versions.iter().any(|v| v == current), "{st:?}");
    assert!(ws_state.run_done.lock().unwrap().is_empty(), "rejected candidate B must not execute runs");
}
