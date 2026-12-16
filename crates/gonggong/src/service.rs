#[path = "service/drain.rs"]
pub mod drain;

use crate::config::Config;
use crate::protocol::{
    AgentState, DaemonToServer, MachineInfo, PROTOCOL_VERSION, RejectReason, RunEvent, ServerToDaemon, ServiceInfo,
};
use crate::status::Monitor;
use crate::tls::Ws;
use crate::upgrade::{self, Upgrader};
use futures_util::{SinkExt, StreamExt};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, mpsc, watch};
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

    /// True only when no runs, terminals, hosted services, or live previews remain active.
    fn is_completely_idle(&self) -> bool {
        self.active_runs().is_empty()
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

    fn is_idle_for_switch(&self) -> bool {
        self.msgs.is_empty() && self.unconfirmed.is_empty()
    }

    fn has_unconfirmed(&self) -> bool {
        !self.unconfirmed.is_empty()
    }

    /// Runs whose run.done is still waiting here: they ended locally and must not be reconciled as lost.
    fn finished_runs(&self) -> impl Iterator<Item = String> + '_ {
        self.msgs.iter().filter_map(|m| match m {
            DaemonToServer::RunDone(d) => Some(d.run_id.clone()),
            _ => None,
        })
    }
}

/// Suspends accepting new server-dispatched workload while keeping heartbeats and cancellations responsive.
#[derive(Default)]
struct IntakeState {
    paused: bool,
    shutting_down: bool,
    prepare_seq: u64,
    active_prepare_token: Option<String>,
    pending: VecDeque<ServerToDaemon>,
}

#[derive(Clone, Default)]
pub struct IntakeGate {
    state: Arc<Mutex<IntakeState>>,
    notify: Arc<Notify>,
}

impl IntakeGate {
    pub fn pause(&self) {
        self.state.lock().unwrap().paused = true;
    }

    pub fn resume(&self) {
        {
            let mut s = self.state.lock().unwrap();
            s.paused = false;
            s.active_prepare_token = None;
        }
        self.notify.notify_one();
    }

    pub fn resume_if_token(&self, token: &str) -> bool {
        let resumed = {
            let mut s = self.state.lock().unwrap();
            if s.active_prepare_token.as_deref() == Some(token) {
                s.paused = false;
                s.active_prepare_token = None;
                true
            } else {
                false
            }
        };
        if resumed {
            self.notify.notify_one();
        }
        resumed
    }

    pub fn is_paused(&self) -> bool {
        self.state.lock().unwrap().paused
    }

    pub fn is_shutting_down(&self) -> bool {
        self.state.lock().unwrap().shutting_down
    }

    pub fn has_pending(&self) -> bool {
        !self.state.lock().unwrap().pending.is_empty()
    }

    pub fn notified(&self) -> tokio::sync::futures::Notified<'_> {
        self.notify.notified()
    }

    pub fn add_pending_counts(&self, w: &mut crate::status::WorkloadSummary) {
        let s = self.state.lock().unwrap();
        Self::add_pending_counts_locked(&s, w);
    }

    fn add_pending_counts_locked(s: &IntakeState, w: &mut crate::status::WorkloadSummary) {
        for m in &s.pending {
            match m {
                ServerToDaemon::RunStart(_) => w.runs += 1,
                ServerToDaemon::ServiceRestart { .. } | ServerToDaemon::SiteHost(_) => w.services += 1,
                ServerToDaemon::PreviewsSync { previews } => w.previews += previews.len(),
                _ => {}
            }
        }
    }

    /// Atomically pauses intake, issues a single-use prepare token, and samples full engine + pending workload.
    pub fn prepare_quit(
        &self,
        instance_id: &str,
        engine_workload: impl FnOnce() -> crate::status::WorkloadSummary,
    ) -> (String, crate::status::WorkloadSummary) {
        let mut s = self.state.lock().unwrap();
        s.paused = true;
        s.prepare_seq += 1;
        let token = format!("{instance_id}:{}", s.prepare_seq);
        s.active_prepare_token = Some(token.clone());
        let mut w = engine_workload();
        Self::add_pending_counts_locked(&s, &mut w);
        (token, w)
    }

    /// Atomically validates the prepare token, rechecks workload against `seen`, and arms shutdown under lock.
    pub fn confirm_quit(
        &self,
        prepare_token: Option<&str>,
        force_if_busy: bool,
        seen: Option<&crate::status::WorkloadSummary>,
        engine_workload: impl FnOnce() -> crate::status::WorkloadSummary,
        on_approve: impl FnOnce(),
    ) -> Result<(), (crate::control::ControlErrorCode, crate::status::WorkloadSummary, &'static str)> {
        let mut s = self.state.lock().unwrap();
        let valid_token = prepare_token.is_some_and(|t| s.active_prepare_token.as_deref() == Some(t));
        if !s.paused || !valid_token {
            return Err((
                crate::control::ControlErrorCode::InvalidState,
                crate::status::WorkloadSummary::default(),
                "quit confirmation token is missing or expired",
            ));
        }
        let mut w = engine_workload();
        Self::add_pending_counts_locked(&s, &mut w);
        if (!force_if_busy && !w.is_idle())
            || seen.is_some_and(|prev| {
                w.runs > prev.runs
                    || w.terminals > prev.terminals
                    || w.services > prev.services
                    || w.previews > prev.previews
            })
        {
            return Err((crate::control::ControlErrorCode::WorkloadChanged, w, ""));
        }
        s.active_prepare_token = None;
        s.shutting_down = true;
        on_approve();
        Ok(())
    }

    /// Synchronously executes `dispatch(msg)` or defers `msg` into FIFO `pending` while holding `IntakeGate` lock,
    /// ensuring intake checks and engine workload registration cannot interleave with quit verification.
    pub fn dispatch_or_defer(&self, msg: ServerToDaemon, dispatch: impl FnOnce(ServerToDaemon)) {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down {
            return;
        }
        if s.paused && Self::should_defer_locked(&s, &msg) {
            s.pending.push_back(msg);
            return;
        }
        dispatch(msg);
    }

    pub fn drain_ready(&self, mut dispatch: impl FnMut(ServerToDaemon)) {
        let mut s = self.state.lock().unwrap();
        if s.paused || s.shutting_down {
            return;
        }
        while let Some(msg) = s.pending.pop_front() {
            dispatch(msg);
        }
    }

    fn should_defer_locked(s: &IntakeState, msg: &ServerToDaemon) -> bool {
        if is_intake_work(msg) {
            return true;
        }
        msg_run_id(msg).is_some_and(|id| {
            s.pending.iter().any(|queued| matches!(queued, ServerToDaemon::RunStart(run) if run.run_id == id))
        })
    }
}

fn msg_run_id(msg: &ServerToDaemon) -> Option<&str> {
    match msg {
        ServerToDaemon::RunStart(run) => Some(&run.run_id),
        ServerToDaemon::RunCancel { run_id }
        | ServerToDaemon::RunAppend { run_id, .. }
        | ServerToDaemon::RunTier { run_id, .. }
        | ServerToDaemon::ApprovalDecision { run_id, .. }
        | ServerToDaemon::QuestionAnswer { run_id, .. }
        | ServerToDaemon::TaskStop { run_id, .. }
        | ServerToDaemon::RunDiscard { run_id } => Some(run_id),
        _ => None,
    }
}

fn is_intake_work(msg: &ServerToDaemon) -> bool {
    match msg {
        ServerToDaemon::RunStart(_)
        | ServerToDaemon::ServiceRestart { .. }
        | ServerToDaemon::SiteHost(_)
        | ServerToDaemon::WorkspaceInstanceCreate(_)
        | ServerToDaemon::WorkspaceInstanceRetry(_) => true,
        ServerToDaemon::PreviewsSync { previews } => !previews.is_empty(),
        _ => false,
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

enum SessionEnd {
    Dropped,
    Rejected(Fatal),
    Shutdown,
    VersionSwitch(crate::desktop_bin::HandoffTarget),
}

async fn wait_shutdown(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow_and_update() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

impl<H: Handler> Service<H> {
    /// Runs until the server rejects us for good (protocol / revoked / unauthorized).
    pub async fn run(self) -> Fatal {
        let (_keep_alive, shutdown) = watch::channel(false);
        self.run_until(shutdown).await.expect("shutdown channel kept alive")
    }

    /// Runs until either the server rejects us for good or `shutdown` transitions to `true`.
    pub async fn run_until(self, shutdown: watch::Receiver<bool>) -> Option<Fatal> {
        self.run_with_controls(shutdown, IntakeGate::default(), Arc::new(Notify::new())).await
    }

    /// Runs with external intake gating and on-demand provider/state reporting notifications.
    pub async fn run_with_controls(
        self,
        shutdown: watch::Receiver<bool>,
        intake: IntakeGate,
        report_notify: Arc<Notify>,
    ) -> Option<Fatal> {
        match self.run_with_desktop_controls(shutdown, intake, report_notify, drain::DesktopSwitch::disabled()).await {
            drain::ServiceExit::Fatal(fatal) => Some(fatal),
            drain::ServiceExit::Shutdown | drain::ServiceExit::VersionSwitch(_) => None,
        }
    }

    /// Runs desktop-managed lifecycle controls alongside lossless sidecar version switching.
    pub async fn run_with_desktop_controls(
        self,
        mut shutdown: watch::Receiver<bool>,
        intake: IntakeGate,
        report_notify: Arc<Notify>,
        switch: drain::DesktopSwitch,
    ) -> drain::ServiceExit {
        let (outbox, mut rx) = Outbox::channel();
        let mut backlog = Backlog::default();
        let mut backoff = Duration::from_secs(1);
        let mut needs_reconcile = false;
        self.monitor.agents(self.agents.borrow().clone());
        loop {
            if *shutdown.borrow_and_update() {
                return drain::ServiceExit::Shutdown;
            }
            if !needs_reconcile
                && let Some((target, explicit)) = switch.pending_target(self.upgrader.as_ref())
                && rx.is_empty()
                && backlog.is_idle_for_switch()
                && !intake.has_pending()
                && !intake.is_paused()
                && self.handler.is_completely_idle()
            {
                return drain::ServiceExit::VersionSwitch(switch.commit_handoff(
                    self.upgrader.as_ref(),
                    explicit,
                    target,
                    false,
                ));
            }
            let error = match self
                .session(
                    &outbox,
                    &mut rx,
                    &mut backlog,
                    &mut shutdown,
                    &intake,
                    &report_notify,
                    &switch,
                    &mut needs_reconcile,
                )
                .await
            {
                Ok(SessionEnd::Rejected(fatal)) => return drain::ServiceExit::Fatal(fatal),
                Ok(SessionEnd::Shutdown) => return drain::ServiceExit::Shutdown,
                Ok(SessionEnd::VersionSwitch(handoff)) => return drain::ServiceExit::VersionSwitch(handoff),
                Ok(SessionEnd::Dropped) => {
                    needs_reconcile = true;
                    backoff = Duration::from_secs(1);
                    crate::t!("连接已断开").to_string()
                }
                Err(e) => {
                    needs_reconcile = true;
                    tracing::warn!("connection failed: {e:#}");
                    format!("{e:#}")
                }
            };
            if *shutdown.borrow_and_update() {
                return drain::ServiceExit::Shutdown;
            }
            let delay = jitter(backoff);
            tracing::info!("reconnecting in {delay:?}");
            self.monitor.offline(delay, error);
            let wait = tokio::time::sleep(delay);
            tokio::pin!(wait);
            loop {
                if !needs_reconcile
                    && let Some((target, explicit)) = switch.pending_target(self.upgrader.as_ref())
                    && rx.is_empty()
                    && backlog.is_idle_for_switch()
                    && !intake.has_pending()
                    && !intake.is_paused()
                    && self.handler.is_completely_idle()
                {
                    return drain::ServiceExit::VersionSwitch(switch.commit_handoff(
                        self.upgrader.as_ref(),
                        explicit,
                        target,
                        false,
                    ));
                }
                tokio::select! {
                    biased;
                    _ = wait_shutdown(&mut shutdown) => return drain::ServiceExit::Shutdown,
                    _ = switch.notify().notified() => {}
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
        if cfg!(target_os = "linux") && self.upgrader.as_ref().is_some_and(|u| !u.is_desktop_bin()) {
            features.push(crate::protocol::FEATURE_UPGRADE.into());
        }
        features
    }

    fn queue(&self, backlog: &mut Backlog, msg: DaemonToServer) {
        self.monitor.outbound(&msg);
        backlog.push(msg);
    }

    fn dispatch_msg(&self, outbox: &Outbox, msg: ServerToDaemon) {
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

    async fn maybe_drain_switch(
        &self,
        ws: &mut Ws,
        outbox: &Outbox,
        rx: &OutboxRx,
        backlog: &Backlog,
        intake: &IntakeGate,
        switch: &drain::DesktopSwitch,
        needs_reconcile: &mut bool,
    ) -> Option<SessionEnd> {
        let (target, explicit) = switch.pending_target(self.upgrader.as_ref())?;
        if !rx.is_empty()
            || !backlog.is_idle_for_switch()
            || intake.has_pending()
            || intake.is_paused()
            || !self.handler.is_completely_idle()
        {
            return None;
        }
        *needs_reconcile = true;
        match drain::close_drain(ws, &self.handler, outbox, intake, Duration::from_secs(2)).await {
            drain::DrainResult::ReadyToSwitch
                if rx.is_empty()
                    && backlog.is_idle_for_switch()
                    && !intake.has_pending()
                    && !intake.is_paused()
                    && self.handler.is_completely_idle() =>
            {
                Some(SessionEnd::VersionSwitch(switch.commit_handoff(self.upgrader.as_ref(), explicit, target, false)))
            }
            _ => Some(SessionEnd::Dropped),
        }
    }

    /// One connection lifetime.
    #[allow(clippy::too_many_arguments)]
    async fn session(
        &self,
        outbox: &Outbox,
        rx: &mut OutboxRx,
        backlog: &mut Backlog,
        shutdown: &mut watch::Receiver<bool>,
        intake: &IntakeGate,
        report_notify: &Notify,
        switch: &drain::DesktopSwitch,
        needs_reconcile: &mut bool,
    ) -> anyhow::Result<SessionEnd> {
        let mut ws = tokio::select! {
            biased;
            _ = wait_shutdown(shutdown) => return Ok(SessionEnd::Shutdown),
            res = crate::tls::connect_ws(&self.config) => res?,
        };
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
        let welcome = tokio::select! {
            biased;
            _ = wait_shutdown(shutdown) => {
                let _ = tokio::time::timeout(Duration::from_secs(1), ws.close(None)).await;
                return Ok(SessionEnd::Shutdown);
            }
            res = tokio::time::timeout(HANDSHAKE_TIMEOUT, welcome) => res,
        };
        let Ok(welcome) = welcome else {
            anyhow::bail!("{}", crate::t!("服务器无响应"));
        };
        let heartbeat_sec = match welcome? {
            ServerToDaemon::Welcome { heartbeat_sec, machine_id, upgrade, tunnel, release } => {
                tracing::info!(machine_id, "connected");
                *needs_reconcile = false;
                self.monitor.online(heartbeat_sec);
                switch.on_welcome();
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
                if reason == RejectReason::Protocol
                    && let Some(info) = upgrade
                {
                    if switch.is_enabled() {
                        if let Some(handoff) =
                            switch.try_protocol_upgrade(&self.config, self.upgrader.as_ref(), &info).await
                        {
                            return Ok(SessionEnd::VersionSwitch(handoff));
                        }
                    } else if let Some(up) = &self.upgrader {
                        up.apply_now(info).await;
                    }
                }
                return Ok(SessionEnd::Rejected(Fatal::Rejected { reason, message, server: self.config.server.clone() }));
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
            intake.drain_ready(|msg| self.dispatch_msg(outbox, msg));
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
            if switch.pending_target(self.upgrader.as_ref()).is_some()
                && rx.is_empty()
                && backlog.msgs.is_empty()
                && backlog.has_unconfirmed()
                && ping_at.is_none()
            {
                within(stall, ws.send(Message::Ping(Default::default()))).await?;
                ping_at = Some(Instant::now());
                backlog.pinged();
            }
            if let Some(end) = self.maybe_drain_switch(&mut ws, outbox, rx, backlog, intake, switch, needs_reconcile).await {
                return Ok(end);
            }
            let hold = backlog.hold();
            // Biased: a pong already waiting (say after a long flush) is read before the heartbeat checks for it, and
            // a busy outbox cannot hold the heartbeat back.
            tokio::select! {
                biased;
                _ = wait_shutdown(shutdown) => {
                    let _ = tokio::time::timeout(Duration::from_secs(2), ws.close(None)).await;
                    return Ok(SessionEnd::Shutdown);
                }
                incoming = ws.next() => match incoming {
                    Some(Ok(Message::Text(t))) => match serde_json::from_str::<ServerToDaemon>(&t) {
                        Ok(msg) => intake.dispatch_or_defer(msg, |m| self.dispatch_msg(outbox, m)),
                        Err(e) => tracing::warn!("ignoring unknown server message: {e}"),
                    },
                    Some(Ok(Message::Pong(_))) => {
                        if let Some(at) = ping_at.take() {
                            self.monitor.latency(at.elapsed());
                            backlog.ponged();
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => return Ok(SessionEnd::Dropped),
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
                _ = report_notify.notified() => {
                    self.handler.report(outbox);
                }
                _ = intake.notified() => {}
                _ = switch.notify().notified() => {}
                _ = idle.tick() => {
                    // Restart into a staged CLI build only when nothing runs or waits to be reported.
                    if let Some(up) = &self.upgrader
                        && !up.is_desktop_bin()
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
#[path = "service/tests.rs"]
mod tests;
