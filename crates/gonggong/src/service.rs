use crate::config::Config;
use crate::protocol::{
    AgentState, DaemonToServer, MachineInfo, PROTOCOL_VERSION, RejectReason, RunEvent, ServerToDaemon, ServiceInfo,
};
use crate::status::Monitor;
use crate::tls::Ws;
use crate::upgrade::{self, Upgrader};
use futures_util::{SinkExt, StreamExt};
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant as Clock;
use tokio_tungstenite::tungstenite::Message;

/// Byte budget of each of the two places a message waits before it is written: the outbox channel and the backlog.
/// Past it `run.event`s are shed (see [`over_budget`]); every other message is kept.
const MAX_QUEUED_BYTES: usize = 16 << 20;
/// A merged text/thought delta stops growing here; the next delta starts a new one.
pub(crate) const MAX_MERGED_DELTA: usize = 64 << 10;
/// How long streamed deltas wait for more of their stream before they are written: an adapter sends a reply in many
/// tiny chunks, and a fast link would otherwise carry each as its own message.
const DELTA_WINDOW: Duration = Duration::from_millis(80);
/// Fixed weight of any message, so a flood of tiny events is bounded as well.
const MESSAGE_OVERHEAD: usize = 256;
/// Messages taken from the outbox per wakeup, so a busy producer cannot hold the heartbeat back.
const MAX_BATCH: usize = 1024;
/// Hello → welcome; a server that upgrades the socket but never answers must not hang the daemon.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Approximate memory a waiting message holds. Only streamed payloads are measured; the rest is small.
fn weight(msg: &DaemonToServer) -> usize {
    MESSAGE_OVERHEAD
        + match msg {
            DaemonToServer::RunEvent {
                event: RunEvent::Text { delta, .. } | RunEvent::Thought { delta, .. }, ..
            } => delta.len(),
            DaemonToServer::RunEvent { event: RunEvent::Tool { detail, mcp, web, .. }, .. } => {
                let mcp = mcp
                    .as_ref()
                    .map_or(0, |m| m.input.as_deref().map_or(0, str::len) + m.output.as_deref().map_or(0, str::len));
                let web = web.as_ref().map_or(0, |w| w.hits.iter().map(|h| h.title.len() + h.url.len()).sum());
                detail.as_deref().map_or(0, str::len) + mcp + web
            }
            _ => 0,
        }
}

/// What of a run event still goes out once the budget is spent: streamed text and status/usage reports (superseded
/// by later ones) are dropped; a tool call keeps its state without its payloads; delegation changes are kept whole,
/// since nothing later repeats them.
fn over_budget(mut msg: DaemonToServer) -> Option<DaemonToServer> {
    match &mut msg {
        DaemonToServer::RunEvent {
            event: RunEvent::Text { .. } | RunEvent::Thought { .. } | RunEvent::Status { .. } | RunEvent::Usage { .. },
            ..
        } => return None,
        DaemonToServer::RunEvent { event: RunEvent::Tool { detail, mcp, web, .. }, .. } => {
            *detail = None;
            if let Some(m) = mcp {
                m.input = None;
                m.output = None;
            }
            if let Some(w) = web {
                w.hits.clear();
            }
        }
        _ => {}
    }
    Some(msg)
}

#[derive(Default)]
struct Queued {
    bytes: AtomicUsize,
    dropping: AtomicBool,
}

/// Sender for daemon → server messages. Survives reconnects: messages queued while offline are flushed after the next welcome.
#[derive(Clone)]
pub struct Outbox {
    tx: mpsc::UnboundedSender<(DaemonToServer, usize)>,
    queued: Arc<Queued>,
}

/// Receiving end of an [`Outbox`]; taking a message out releases its bytes from the channel budget.
pub struct OutboxRx {
    rx: mpsc::UnboundedReceiver<(DaemonToServer, usize)>,
    queued: Arc<Queued>,
}

impl Outbox {
    pub fn channel() -> (Outbox, OutboxRx) {
        let (tx, rx) = mpsc::unbounded_channel();
        let queued = Arc::new(Queued::default());
        (Outbox { tx, queued: queued.clone() }, OutboxRx { rx, queued })
    }

    pub fn send(&self, mut msg: DaemonToServer) {
        if let DaemonToServer::RunEvent { run_id, .. } = &msg {
            if self.queued.bytes.load(Ordering::Relaxed) < MAX_QUEUED_BYTES {
                self.queued.dropping.store(false, Ordering::Relaxed);
            } else {
                if !self.queued.dropping.swap(true, Ordering::Relaxed) {
                    tracing::warn!(run_id, "outbox full, shedding run events");
                }
                let Some(kept) = over_budget(msg) else { return };
                msg = kept;
            }
        }
        let bytes = weight(&msg);
        self.queued.bytes.fetch_add(bytes, Ordering::Relaxed);
        let _ = self.tx.send((msg, bytes));
    }
}

impl OutboxRx {
    pub async fn recv(&mut self) -> Option<DaemonToServer> {
        let (msg, bytes) = self.rx.recv().await?;
        self.queued.bytes.fetch_sub(bytes, Ordering::Relaxed);
        Some(msg)
    }

    pub fn try_recv(&mut self) -> Result<DaemonToServer, mpsc::error::TryRecvError> {
        let (msg, bytes) = self.rx.try_recv()?;
        self.queued.bytes.fetch_sub(bytes, Ordering::Relaxed);
        Ok(msg)
    }

    pub fn is_empty(&self) -> bool {
        self.rx.is_empty()
    }
}

pub trait Handler: Send + Sync + 'static {
    /// Called for every server message after the handshake. Must not block; spawn long work.
    fn handle(&self, msg: ServerToDaemon, out: &Outbox);

    /// Runs still executing locally, reported in hello so the server can reconcile lost ones (M5).
    fn active_runs(&self) -> Vec<String> {
        Vec::new()
    }

    /// Welcomed by the server; `tunnel`: it serves previews over `/ws/daemon/tunnel` (older servers do not).
    fn connected(&self, _tunnel: bool) {}

    /// Hosted services still running, reported in hello so the server can mark the lost ones exited.
    fn services(&self) -> Vec<ServiceInfo> {
        Vec::new()
    }

    /// Web terminal shells still running, reported in hello so the server can adopt or forget its sessions.
    fn terminals(&self) -> Vec<crate::protocol::TerminalLive> {
        Vec::new()
    }

    /// Optional capabilities announced in hello (`protocol::FEATURE_*`).
    fn features(&self) -> Vec<String> {
        Vec::new()
    }

    /// Sends state the server keeps in memory only; called after each welcome and each run.done.
    fn report(&self, _out: &Outbox) {}
}

/// The server's `message` is internal English (`unknown machine token`, …); the reason alone says what to do.
fn format_rejected(reason: RejectReason, server: &str) -> String {
    let rebind = crate::config::bind_hint(Some(server));
    let hint = match reason {
        RejectReason::Protocol => crate::t!("客户端版本过旧，与服务器不兼容；请安装新版 gg 后重新运行 gg run").into(),
        RejectReason::Revoked => crate::t!("这台电脑已被解绑或账号已停用；如需继续使用，请{hint}", hint = rebind),
        RejectReason::Unauthorized => {
            crate::t!("服务器已不认识这台电脑（可能已在 Web 端移除）；请{hint}", hint = rebind)
        }
    };
    crate::t!("服务器拒绝连接：{hint}", hint = hint)
}

#[derive(Debug, thiserror::Error)]
pub enum Fatal {
    #[error("{}", format_rejected(*reason, server))]
    Rejected { reason: RejectReason, message: String, server: String },
}

/// Unsent daemon → server messages, kept across reconnects and flushed in order after the next welcome (spec §14).
/// Only `run.event`s are shed, once the byte budget is spent; streamed deltas are merged while they wait.
#[derive(Default)]
struct Backlog {
    msgs: VecDeque<DaemonToServer>,
    bytes: usize,
    dropping: bool,
    /// run.done written but not yet confirmed by a pong: a half-open link swallows writes silently. Only run.done is
    /// kept for a resend, since the server applies a repeated one idempotently (run events and asks it does not).
    unconfirmed: Vec<DaemonToServer>,
    /// How many of `unconfirmed` were written before the outstanding ping, i.e. what its pong confirms.
    pinged: usize,
    /// When the deltas at the back started waiting (see [`DELTA_WINDOW`]); None once anything else follows them.
    since: Option<Clock>,
}

fn is_delta(msg: &DaemonToServer) -> bool {
    matches!(msg, DaemonToServer::RunEvent { event: RunEvent::Text { .. } | RunEvent::Thought { .. }, .. })
}

impl Backlog {
    fn push(&mut self, mut msg: DaemonToServer) {
        if let DaemonToServer::RunEvent { run_id, .. } = &msg
            && self.bytes >= MAX_QUEUED_BYTES
        {
            if !std::mem::replace(&mut self.dropping, true) {
                tracing::warn!(run_id, "backlog full, shedding run events");
            }
            let Some(kept) = over_budget(msg) else { return };
            msg = kept;
        } else if let DaemonToServer::RunEvent { run_id, event } = &msg {
            self.dropping = false;
            // The waiting deltas are one per stream: another run's in between may be passed, its order is its own.
            let same_run = self.msgs.iter_mut().rev().take_while(|m| is_delta(m)).find(|m| match m {
                DaemonToServer::RunEvent { run_id: r, .. } => r == run_id,
                _ => false,
            });
            if is_delta(&msg)
                && let Some(DaemonToServer::RunEvent { event: last, .. }) = same_run
            {
                match (last, event) {
                    (RunEvent::Text { delta: a, agent_id: x }, RunEvent::Text { delta: b, agent_id: y })
                    | (RunEvent::Thought { delta: a, agent_id: x }, RunEvent::Thought { delta: b, agent_id: y })
                        if x == y && a.len() + b.len() <= MAX_MERGED_DELTA =>
                    {
                        self.bytes += b.len();
                        return a.push_str(b);
                    }
                    _ => {}
                }
            }
        }
        self.since = if is_delta(&msg) { Some(self.since.unwrap_or_else(Clock::now)) } else { None };
        self.bytes += weight(&msg);
        self.msgs.push_back(msg);
    }

    /// When the deltas at the back are due; None when nothing waits for its window.
    fn hold(&self) -> Option<Clock> {
        self.since.filter(|_| !self.msgs.is_empty()).map(|t| t + DELTA_WINDOW)
    }

    /// How many messages from the front go out at `now`: all, except deltas still within their window.
    fn ready(&self, now: Clock) -> usize {
        match self.hold() {
            Some(due) if now < due => self.msgs.len() - self.msgs.iter().rev().take_while(|m| is_delta(m)).count(),
            _ => self.msgs.len(),
        }
    }

    fn front(&self) -> Option<&DaemonToServer> {
        self.msgs.front()
    }

    fn pop_front(&mut self) -> Option<DaemonToServer> {
        let msg = self.msgs.pop_front()?;
        self.bytes -= weight(&msg);
        if self.msgs.is_empty() {
            self.since = None;
        }
        Some(msg)
    }

    /// The front message was written to the socket.
    fn written(&mut self) {
        if let Some(msg) = self.pop_front()
            && matches!(msg, DaemonToServer::RunDone(_))
        {
            self.unconfirmed.push(msg);
        }
    }

    fn pinged(&mut self) {
        self.pinged = self.unconfirmed.len();
    }

    fn ponged(&mut self) {
        self.unconfirmed.drain(..std::mem::take(&mut self.pinged));
    }

    /// A new connection: what the last one never confirmed goes out first again.
    fn resend_unconfirmed(&mut self) {
        self.pinged = 0;
        for msg in self.unconfirmed.drain(..).rev() {
            self.bytes += weight(&msg);
            self.msgs.push_front(msg);
        }
    }

    /// Runs whose run.done is still waiting here: they ended locally and must not be reconciled as lost.
    fn finished_runs(&self) -> impl Iterator<Item = String> + '_ {
        self.msgs.iter().filter_map(|m| match m {
            DaemonToServer::RunDone(d) => Some(d.run_id.clone()),
            _ => None,
        })
    }
}

pub struct Service<H: Handler> {
    pub config: Config,
    pub machine: MachineInfo,
    /// Local agent detection; changes after hello are reported as agents.update.
    pub agents: watch::Receiver<Vec<AgentState>>,
    pub handler: H,
    pub max_backoff: Duration,
    /// Self-upgrade when the server offers a newer build; `None` disables it.
    pub upgrader: Option<Upgrader>,
    pub monitor: Monitor,
}

impl<H: Handler> Service<H> {
    /// Runs until the server rejects us for good (protocol / revoked / unauthorized).
    pub async fn run(self) -> Fatal {
        let (outbox, mut rx) = Outbox::channel();
        let mut backlog = Backlog::default();
        let mut backoff = Duration::from_secs(1);
        self.monitor.agents(self.agents.borrow().clone());
        loop {
            let error = match self.session(&outbox, &mut rx, &mut backlog).await {
                Ok(Some(fatal)) => return fatal,
                Ok(None) => {
                    backoff = Duration::from_secs(1);
                    crate::t!("连接已断开").to_string()
                }
                Err(e) => {
                    tracing::warn!("connection failed: {e:#}");
                    format!("{e:#}")
                }
            };
            let delay = jitter(backoff);
            tracing::info!("reconnecting in {delay:?}");
            self.monitor.offline(delay, error);
            let wait = tokio::time::sleep(delay);
            tokio::pin!(wait);
            loop {
                tokio::select! {
                    _ = &mut wait => break,
                    Some(msg) = rx.recv() => self.queue(&mut backlog, msg),
                }
            }
            backoff = (backoff * 2).min(self.max_backoff);
        }
    }

    /// The handler's, plus `upgrade` for a Linux CLI daemon that upgrades itself (not the desktop app, a container or
    /// one with auto upgrade off).
    fn features(&self) -> Vec<String> {
        let mut features = self.handler.features();
        if cfg!(target_os = "linux") && self.upgrader.is_some() {
            features.push(crate::protocol::FEATURE_UPGRADE.into());
        }
        features
    }

    fn queue(&self, backlog: &mut Backlog, msg: DaemonToServer) {
        self.monitor.outbound(&msg);
        backlog.push(msg);
    }

    /// One connection lifetime. `Ok(None)` = was connected then dropped; `Ok(Some)` = fatal reject.
    async fn session(
        &self,
        outbox: &Outbox,
        rx: &mut OutboxRx,
        backlog: &mut Backlog,
    ) -> anyhow::Result<Option<Fatal>> {
        let mut ws = crate::tls::connect_ws(&self.config).await?;
        backlog.resend_unconfirmed();
        while let Ok(msg) = rx.try_recv() {
            self.queue(backlog, msg);
        }
        // Each connection reports what it saw at hello, then only later changes.
        let mut agents = self.agents.clone();
        let mut active_runs = self.handler.active_runs();
        active_runs.extend(backlog.finished_runs());
        // Ensure git worktree capability is probed asynchronously before building Hello.features.
        let _ = crate::git::supports_worktree().await;
        let hello = DaemonToServer::Hello {
            protocol: PROTOCOL_VERSION,
            token: self.config.token.clone(),
            daemon_version: upgrade::CURRENT.into(),
            machine: self.machine.clone(),
            agents: agents.borrow_and_update().clone(),
            active_runs,
            services: self.handler.services(),
            features: self.features(),
            terminals: self.handler.terminals(),
        };
        let welcome = async {
            send(&mut ws, &hello).await?;
            next_msg(&mut ws).await
        };
        let Ok(welcome) = tokio::time::timeout(HANDSHAKE_TIMEOUT, welcome).await else {
            anyhow::bail!("{}", crate::t!("服务器无响应"));
        };
        let heartbeat_sec = match welcome? {
            ServerToDaemon::Welcome { heartbeat_sec, machine_id, upgrade, tunnel, release } => {
                tracing::info!(machine_id, "connected");
                self.monitor.online(heartbeat_sec);
                self.handler.connected(tunnel);
                self.handler.report(outbox);
                if let Some(up) = &self.upgrader {
                    up.server_release(release);
                    if let Some(info) = upgrade {
                        up.offer(info);
                    }
                }
                heartbeat_sec
            }
            ServerToDaemon::Reject { reason, message, upgrade, .. } => {
                if let (Some(up), Some(info), RejectReason::Protocol) = (&self.upgrader, upgrade, reason) {
                    up.apply_now(info).await;
                }
                return Ok(Some(Fatal::Rejected { reason, message, server: self.config.server.clone() }));
            }
            other => {
                tracing::warn!("unexpected first message {other:?}");
                anyhow::bail!("{}", crate::t!("服务器返回了意外的握手消息"));
            }
        };
        let every = Duration::from_secs(heartbeat_sec.max(1));
        // A socket whose peer stopped reading blocks writes once its buffer is full, and then no heartbeat would
        // notice: each write must make progress within a few heartbeats.
        let stall = every * 3;
        let mut beat = tokio::time::interval(every);
        beat.tick().await;
        let mut idle = tokio::time::interval(Duration::from_secs(1));
        // Latency = round trip of a WebSocket ping sent with each heartbeat (and right after welcome).
        // Doubles as liveness: a ping still unanswered at the next heartbeat means a dead link.
        let mut ping_at = Some(Instant::now());
        backlog.pinged();
        within(stall, ws.send(Message::Ping(Default::default()))).await?;
        loop {
            // A message leaves the backlog once handed to the socket, then all go out with one flush. A failed write
            // keeps the rest for the next connection; a run.done lost with the link is resent (see `unconfirmed`).
            let ready = backlog.ready(Clock::now());
            if ready > 0 {
                for _ in 0..ready {
                    let msg = backlog.front().expect("counted");
                    within(stall, ws.feed(Message::text(serde_json::to_string(msg)?))).await?;
                    backlog.written();
                }
                within(stall, ws.flush()).await?;
            }
            let hold = backlog.hold();
            // Biased: a pong already waiting (say after a long flush) is read before the heartbeat checks for it, and
            // a busy outbox cannot hold the heartbeat back.
            tokio::select! {
                biased;
                incoming = ws.next() => match incoming {
                    Some(Ok(Message::Text(t))) => match serde_json::from_str::<ServerToDaemon>(&t) {
                        Ok(msg) => {
                            self.monitor.inbound(&msg);
                            match msg {
                                ServerToDaemon::UpgradeStart { request_id, upgrade } => {
                                    if let Some(up) = &self.upgrader {
                                        outbox.send(DaemonToServer::UpgradeResult { request_id, state: up.start(upgrade) });
                                    }
                                }
                                msg => self.handler.handle(msg, outbox),
                            }
                        }
                        Err(e) => tracing::warn!("ignoring unknown server message: {e}"),
                    },
                    Some(Ok(Message::Pong(_))) => {
                        if let Some(at) = ping_at.take() {
                            self.monitor.latency(at.elapsed());
                            backlog.ponged();
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => return Ok(None),
                    Some(Ok(_)) => {}
                    Some(Err(e)) => return Err(e.into()),
                },
                _ = beat.tick() => {
                    if ping_at.is_some() {
                        anyhow::bail!("{}", crate::t!("服务器无响应"));
                    }
                    within(stall, ws.feed(Message::text(serde_json::to_string(&DaemonToServer::Heartbeat)?))).await?;
                    within(stall, ws.send(Message::Ping(Default::default()))).await?;
                    self.monitor.heartbeat();
                    ping_at = Some(Instant::now());
                    backlog.pinged();
                }
                Some(out) = rx.recv() => {
                    // Whatever else is already waiting joins the same write, its deltas merged in the backlog.
                    let mut done = false;
                    for out in std::iter::once(out).chain(std::iter::from_fn(|| rx.try_recv().ok()).take(MAX_BATCH)) {
                        done |= matches!(out, DaemonToServer::RunDone(_));
                        self.queue(backlog, out);
                    }
                    if done {
                        self.handler.report(outbox);
                    }
                }
                _ = tokio::time::sleep_until(hold.unwrap_or_else(Clock::now)), if hold.is_some() => {}
                Ok(()) = agents.changed() => {
                    let list = agents.borrow_and_update().clone();
                    self.monitor.agents(list.clone());
                    let update = Message::text(serde_json::to_string(&DaemonToServer::AgentsUpdate { agents: list })?);
                    within(stall, ws.send(update)).await?;
                }
                _ = idle.tick() => {
                    // Restart into a staged build only when nothing runs or waits to be reported.
                    if let Some(up) = &self.upgrader
                        && up.staged().is_some()
                        && rx.is_empty()
                        && self.handler.active_runs().is_empty()
                    {
                        up.apply_staged();
                    }
                }
            }
        }
    }
}

/// Reconnect delays spread over 0.5–1.5× so daemons dropped together (a server restart) do not return in lockstep.
pub(crate) fn jitter(delay: Duration) -> Duration {
    let unit = (uuid::Uuid::new_v4().as_u128() % 1_000_000) as f64 / 1_000_000.0;
    delay.mul_f64(0.5 + unit)
}

async fn within<F>(limit: Duration, write: F) -> anyhow::Result<()>
where
    F: Future<Output = Result<(), tokio_tungstenite::tungstenite::Error>>,
{
    match tokio::time::timeout(limit, write).await {
        Ok(written) => Ok(written?),
        Err(_) => anyhow::bail!("{}", crate::t!("服务器无响应")),
    }
}

async fn send(ws: &mut Ws, msg: &DaemonToServer) -> anyhow::Result<()> {
    ws.send(Message::text(serde_json::to_string(msg)?)).await?;
    Ok(())
}

async fn next_msg(ws: &mut Ws) -> anyhow::Result<ServerToDaemon> {
    while let Some(msg) = ws.next().await {
        if let Message::Text(t) = msg? {
            return Ok(serde_json::from_str(&t)?);
        }
    }
    anyhow::bail!("{}", crate::t!("握手时服务器断开了连接"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::failed;
    use crate::protocol::{RunStatus, ToolStatus};

    fn event(run_id: &str, event: RunEvent) -> DaemonToServer {
        DaemonToServer::RunEvent { run_id: run_id.into(), event }
    }

    fn text(run_id: &str, delta: &str) -> DaemonToServer {
        event(run_id, RunEvent::Text { delta: delta.into(), agent_id: None })
    }

    #[test]
    fn fatal_rejected_display_explains_the_next_step_without_server_jargon() {
        // The server's messages are internal English (gateway.ts); the user sees what to do instead.
        let rebind = "打开 https://gg.example，在「电脑与 Bot → 绑定新电脑」复制接入链接，再执行 gg login '<接入链接>'";
        let cases = [
            (RejectReason::Protocol, "daemon protocol 3 < required 4, please upgrade", "新版 gg"),
            (RejectReason::Revoked, "machine token revoked", rebind),
            (RejectReason::Unauthorized, "unknown machine token", rebind),
        ];
        for (reason, message, next) in cases {
            let server = "https://gg.example".into();
            let msg = Fatal::Rejected { reason, message: message.into(), server }.to_string();
            for jargon in ["daemon", "token", "protocol", "Revoked", "Unauthorized"] {
                assert!(!msg.contains(jargon), "leaks {jargon}: {msg}");
            }
            assert!(msg.contains(next), "{msg}");
        }
    }

    /// A run.event that alone weighs about `bytes`.
    fn heavy(run_id: &str, bytes: usize) -> DaemonToServer {
        event(
            run_id,
            RunEvent::Tool {
                agent_id: None,
                tool_call_id: "t".into(),
                title: "t".into(),
                tool_kind: "execute".into(),
                status: ToolStatus::Completed,
                detail: Some("x".repeat(bytes)),
                mcp: None,
                web: None,
            },
        )
    }

    fn critical() -> Vec<DaemonToServer> {
        vec![
            failed("r1", "x".into()),
            DaemonToServer::ApprovalRequest(crate::protocol::ApprovalRequest {
                run_id: "r1".into(),
                request_id: "a1".into(),
                title: "t".into(),
                tool_kind: "execute".into(),
                detail: String::new(),
                reason: Default::default(),
                options: Vec::new(),
                remember: Vec::new(),
                remember_session: Vec::new(),
                mcp: None,
            }),
            DaemonToServer::QuestionWithdraw { run_id: "r1".into(), request_id: "q1".into() },
        ]
    }

    #[test]
    fn merges_same_stream_deltas_only() {
        let mut b = Backlog::default();
        b.push(text("r1", "a"));
        b.push(text("r1", "b"));
        b.push(text("r2", "c"));
        assert_eq!(b.msgs.len(), 2);
        assert_eq!(b.msgs[0], text("r1", "ab"));
        b.push(event("r2", RunEvent::Text { delta: "d".into(), agent_id: Some("sub".into()) }));
        assert_eq!(b.msgs.len(), 3, "a subagent's text never merges into the main agent's");
    }

    #[test]
    fn deltas_wait_out_their_window_merging_per_stream() {
        let mut b = Backlog::default();
        let start = Clock::now();
        for (run, delta) in [("r1", "a"), ("r2", "x"), ("r1", "b"), ("r2", "y"), ("r1", "c")] {
            b.push(text(run, delta));
        }
        assert_eq!(b.msgs, [text("r1", "abc"), text("r2", "xy")], "another run's delta in between is passed");
        assert_eq!(b.ready(start), 0);
        assert_eq!(b.hold(), Some(b.since.unwrap() + DELTA_WINDOW));
        assert_eq!(b.ready(b.hold().unwrap()), 2, "due at the end of the window");
        b.written();
        b.written();
        assert_eq!((b.hold(), b.ready(Clock::now())), (None, 0));
    }

    #[test]
    fn anything_but_a_delta_sends_the_waiting_ones_first() {
        let status = || event("r1", RunEvent::Status { status: RunStatus::Running, step: "s".into() });
        let mut b = Backlog::default();
        b.push(status());
        b.push(text("r1", "a"));
        b.push(text("r1", "b"));
        let now = b.since.unwrap();
        assert_eq!(b.ready(now), 1, "what came before the deltas does not wait");
        b.push(heavy("r1", 1));
        b.push(event("r1", RunEvent::Thought { delta: "t".into(), agent_id: None }));
        b.push(text("r1", "c"));
        assert_eq!(b.msgs.len(), 5, "no delta merges across the tool call or into another kind");
        assert_eq!(b.msgs[1], text("r1", "ab"));
        assert_eq!(b.ready(now), 3);
        b.push(failed("r1", "x".into()));
        assert_eq!((b.hold(), b.ready(now)), (None, 6), "the run's end flushes, in order");
        assert!(matches!(b.msgs[5], DaemonToServer::RunDone(_)));
    }

    #[test]
    fn a_merged_delta_stops_growing_at_its_cap() {
        let mut b = Backlog::default();
        let piece = "y".repeat(1000);
        let pieces = 3 * MAX_MERGED_DELTA / piece.len();
        for _ in 0..pieces {
            b.push(text("r1", &piece));
        }
        let deltas: Vec<_> = b
            .msgs
            .iter()
            .map(|m| match m {
                DaemonToServer::RunEvent { event: RunEvent::Text { delta, .. }, .. } => delta.len(),
                other => panic!("unexpected {other:?}"),
            })
            .collect();
        assert!(deltas.len() >= 3, "{deltas:?}");
        assert!(deltas.iter().all(|n| *n <= MAX_MERGED_DELTA), "{deltas:?}");
        assert_eq!(deltas.iter().sum::<usize>(), pieces * piece.len(), "nothing lost, order kept");
    }

    fn delegation(run_id: &str) -> DaemonToServer {
        event(
            run_id,
            RunEvent::Subagent {
                agent_id: "a1".into(),
                parent_id: None,
                name: "n".into(),
                task: "t".into(),
                state: crate::protocol::SubagentState::Completed,
            },
        )
    }

    fn detail(msg: &DaemonToServer) -> Option<&str> {
        match msg {
            DaemonToServer::RunEvent { event: RunEvent::Tool { detail, .. }, .. } => detail.as_deref(),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn over_budget_sheds_only_streamed_and_superseded_events_and_keeps_order() {
        let mut b = Backlog::default();
        let mut pushed = 0;
        while b.bytes < MAX_QUEUED_BYTES {
            b.push(heavy("r1", 1 << 20));
            pushed += 1;
        }
        let before = b.msgs.len();
        b.push(text("r1", "late"));
        b.push(event("r1", RunEvent::Status { status: RunStatus::Running, step: "s".into() }));
        assert_eq!(b.msgs.len(), before, "streamed text and status reports are dropped once the budget is spent");
        b.push(heavy("r1", 10));
        b.push(delegation("r1"));
        assert_eq!(b.msgs.len(), before + 2, "state changes are kept");
        assert_eq!(detail(&b.msgs[before]), None, "a tool call keeps its state without its detail");
        for msg in critical() {
            b.push(msg);
        }
        assert_eq!(b.msgs.len(), pushed + 5, "critical messages are never dropped");
        assert!(matches!(b.msgs[pushed + 2], DaemonToServer::RunDone(_)));
        assert!(matches!(b.msgs[pushed + 3], DaemonToServer::ApprovalRequest(_)));
        assert!(matches!(b.msgs[pushed + 4], DaemonToServer::QuestionWithdraw { .. }));
        assert_eq!(b.finished_runs().collect::<Vec<_>>(), vec!["r1".to_string()]);

        while b.pop_front().is_some() {}
        assert_eq!(b.bytes, 0, "bytes are released as messages are sent");
        b.push(text("r1", "again"));
        assert_eq!(b.msgs.len(), 1, "run events are accepted again once there is room");
    }

    #[test]
    fn a_pong_confirms_only_the_run_done_written_before_its_ping() {
        let mut b = Backlog::default();
        b.push(failed("r1", "x".into()));
        b.push(text("r1", "a"));
        b.written();
        b.written();
        b.pinged();
        b.push(failed("r2", "x".into()));
        b.written();
        b.ponged();
        b.push(text("r3", "b"));
        b.resend_unconfirmed();
        assert_eq!(b.finished_runs().collect::<Vec<_>>(), vec!["r2".to_string()], "run events are never resent");
        assert!(matches!(b.front(), Some(DaemonToServer::RunDone(_))), "the resend goes out first");
        assert_eq!(b.msgs.len(), 2);
    }

    #[test]
    fn reconnect_delays_are_spread_around_the_backoff() {
        let delays: Vec<_> = (0..200).map(|_| jitter(Duration::from_secs(10))).collect();
        assert!(delays.iter().all(|d| (Duration::from_secs(5)..Duration::from_secs(15)).contains(d)), "{delays:?}");
        assert!(
            delays.iter().any(|d| *d < Duration::from_secs(9)) && delays.iter().any(|d| *d > Duration::from_secs(11))
        );
    }

    #[test]
    fn many_tiny_events_are_bounded_too() {
        let mut b = Backlog::default();
        let step = |i: usize| RunEvent::Status { status: RunStatus::Running, step: i.to_string() };
        for i in 0..2 * MAX_QUEUED_BYTES / MESSAGE_OVERHEAD {
            b.push(event("r1", step(i)));
        }
        assert!(b.msgs.len() <= MAX_QUEUED_BYTES / MESSAGE_OVERHEAD + 1, "each message weighs at least its overhead");
    }

    #[tokio::test]
    async fn the_channel_is_bounded_by_the_same_budget() {
        let (out, mut rx) = Outbox::channel();
        let mut sent = 0;
        while sent < 2 * MAX_QUEUED_BYTES / (1 << 20) {
            out.send(heavy("r1", 1 << 20));
            out.send(text("r1", "x"));
            sent += 1;
        }
        for msg in critical() {
            out.send(msg);
        }
        let mut got = Vec::new();
        while let Ok(msg) = rx.try_recv() {
            got.push(msg);
        }
        let tools: Vec<_> =
            got.iter().filter(|m| matches!(m, DaemonToServer::RunEvent { event: RunEvent::Tool { .. }, .. })).collect();
        assert_eq!(tools.len(), sent, "every tool call's state arrives");
        let full = tools.iter().filter(|m| detail(m).is_some()).count();
        assert!(full <= MAX_QUEUED_BYTES / (1 << 20) + 1, "kept {full} details of {sent}");
        let texts =
            got.iter().filter(|m| matches!(m, DaemonToServer::RunEvent { event: RunEvent::Text { .. }, .. })).count();
        assert!(texts < sent, "streamed text is dropped past the budget");
        let events = tools.len() + texts;
        assert!(matches!(got[events], DaemonToServer::RunDone(_)));
        assert_eq!(got.len(), events + 3, "critical messages follow in order");

        out.send(text("r1", "after"));
        assert!(rx.try_recv().is_ok(), "receiving released the budget");
    }
}
