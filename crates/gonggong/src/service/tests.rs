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

#[tokio::test]
async fn protocol_reject_commit_blocks_lease_and_aborts_cleanly_on_write_error() {
    use crate::service::drain::{DesktopSwitch, PendingSwitch, PendingSwitchKind};
    use crate::status::WorkloadSummary;

    let home = tempfile::tempdir().unwrap();
    let intake = IntakeGate::default();
    let switch = DesktopSwitch::enabled(home.path().to_path_buf());
    let pending = PendingSwitch {
        target_version: "99.9.9".into(),
        kind: PendingSwitchKind::ProtocolReject { rejected_version: crate::upgrade::CURRENT.into() },
    };

    // Obstructed handoff path causes commit_handoff error -> abort_switch restores open IntakeGate.
    std::fs::create_dir_all(crate::desktop_bin::handoff_path(home.path())).unwrap();
    assert!(intake.try_commit_switch(|| true));
    assert!(intake.is_shutting_down());
    assert!(switch.commit_handoff(None, pending.clone(), &[]).is_err());
    intake.abort_switch();
    assert!(!intake.is_shutting_down());
    assert!(!intake.is_paused());

    // Normal atomic commit sets shutting_down BEFORE writing handoff.json and rejects subsequent lease/prepare.
    std::fs::remove_dir_all(crate::desktop_bin::handoff_path(home.path())).unwrap();
    assert!(intake.try_commit_switch(|| true));
    let handoff = switch.commit_handoff(None, pending, &[]).unwrap();
    assert!(handoff.protocol_reject);
    assert_eq!(handoff.target_version, "99.9.9");
    assert_eq!(
        intake.try_acquire_upgrade_lease(true, WorkloadSummary::default),
        Err(LeaseAcquireError::ShuttingDown)
    );
    assert!(intake.prepare_quit("inst-1", WorkloadSummary::default).is_err());
}

#[tokio::test]
async fn protocol_switch_commits_with_pending_work_and_candidate_pause_while_respecting_leases() {
    use crate::protocol::{
        AgentKind, Approval, ContextMessage, RunBot, RunPrompt, RunStart, ServerToDaemon, Tier, WorkspaceSpec,
    };
    use crate::service::drain::{DesktopSwitch, PendingSwitch, PendingSwitchKind};
    use crate::status::WorkloadSummary;
    use std::collections::VecDeque;

    let intake = IntakeGate::default();
    let sample_start = ServerToDaemon::RunStart(Box::new(RunStart {
        run_id: "r-queued".into(),
        group_id: "g1".into(),
        group_name: "G".into(),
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
        workspace: WorkspaceSpec::default(),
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
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![ContextMessage {
                seq: 1,
                author: "u".into(),
                kind: "user".into(),
                body: "hi".into(),
                at: "2026-12-17T00:00:00Z".into(),
                attachments: vec![],
            }],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
    }));

    // Buffer an unstarted RunStart under Quit pause + simulate unverified --candidate-verify mode.
    let _prep = intake.prepare_quit("inst-1", WorkloadSummary::default).unwrap();
    intake.dispatch_or_defer(sample_start, |_| panic!("paused intake must defer RunStart"));
    assert!(intake.has_pending());
    intake.set_candidate_paused(true);

    // Normal switch must stay blocked while candidate_paused / pending / quit_paused hold gate.
    assert!(!intake.try_commit_switch(|| true));
    // Protocol switch must ALSO wait while control quit_paused holds gate.
    assert!(intake.try_commit_protocol_switch(|| true).is_none());

    // Add upgrade lease, cancel quit -> still blocked while lease is active.
    intake.try_acquire_upgrade_lease(false, WorkloadSummary::default).unwrap();
    intake.resume();
    assert!(intake.try_commit_protocol_switch(|| true).is_none());

    // Release lease -> even with candidate_paused == true and non-empty pending, protocol switch commits atomically!
    intake.set_lease_paused(false);
    let dropped: VecDeque<ServerToDaemon> =
        intake.try_commit_protocol_switch(|| true).expect("protocol switch must succeed after lease release");
    assert_eq!(dropped.len(), 1);
    assert!(!intake.has_pending());
    assert!(intake.is_shutting_down());
    assert!(intake.is_candidate_paused(), "candidate_paused stays closed so business runs stay blocked");

    // Failed handoff write restores pending + clears shutting_down while preserving candidate_paused.
    let home = tempfile::tempdir().unwrap();
    let switch = DesktopSwitch::enabled(home.path().to_path_buf());
    std::fs::create_dir_all(crate::desktop_bin::handoff_path(home.path())).unwrap();
    let pending = PendingSwitch {
        target_version: "99.9.9".into(),
        kind: PendingSwitchKind::ProtocolReject { rejected_version: crate::upgrade::CURRENT.into() },
    };
    assert!(switch.commit_handoff(None, pending.clone(), &[]).is_err());
    intake.abort_protocol_switch(dropped);
    assert!(!intake.is_shutting_down());
    assert!(intake.has_pending(), "pending must be preserved if disk write failed before handoff");
    assert!(intake.is_candidate_paused());

    // Service-level helper returns ProtocolFailed(fatal) instead of spinning indefinitely on write error.
    let (_out, mut rx) = Outbox::channel();
    let backlog = Backlog::default();
    let dummy_cfg = Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "u".into(),
        tls_trust: None,
    };
    let (_tx_agents, rx_agents) = watch::channel(Vec::new());
    struct DummyHandler;
    impl Handler for DummyHandler {
        fn handle(&self, _msg: ServerToDaemon, _out: &Outbox) {}
    }
    let svc = Service {
        config: dummy_cfg,
        machine: crate::protocol::MachineInfo {
            name: "m".into(),
            os: "macos".into(),
            arch: "aarch64".into(),
            hardware_id: None,
            system: None,
        },
        agents: rx_agents,
        handler: DummyHandler,
        max_backoff: Duration::from_secs(1),
        upgrader: None,
        monitor: Default::default(),
    };
    *switch.protocol_staged.lock().unwrap() = Some(drain::StagedProtocol {
        target_version: "99.9.9".into(),
        rejected_version: crate::upgrade::CURRENT.into(),
        fallback_fatal: Fatal::Rejected {
            reason: RejectReason::Protocol,
            message: "old".into(),
            server: "http://127.0.0.1:1".into(),
        },
    });
    assert!(matches!(
        svc.try_commit_pending_switch(&rx, &backlog, &intake, &switch, false),
        SwitchCommit::ProtocolFailed(Fatal::Rejected { reason: RejectReason::Protocol, .. })
    ));
    let _ = rx.try_recv();
}

fn test_server_run_start(run_id: &str) -> ServerToDaemon {
    use crate::protocol::{
        AgentKind, Approval, ContextMessage, RunBot, RunPrompt, RunStart, Tier, WorkspaceSpec,
    };
    ServerToDaemon::RunStart(Box::new(RunStart {
        run_id: run_id.into(),
        group_id: "g1".into(),
        group_name: "G".into(),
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
        workspace: WorkspaceSpec::default(),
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
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![ContextMessage {
                seq: 1,
                author: "u".into(),
                kind: "user".into(),
                body: "hi".into(),
                at: "2026-12-17T00:00:00Z".into(),
                attachments: vec![],
            }],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
    }))
}

fn test_service<H: Handler>(server: String, handler: H) -> Service<H> {
    let (_tx_agents, rx_agents) = watch::channel(Vec::new());
    Service {
        config: Config {
            server,
            token: "mt_1".into(),
            machine_id: "m1".into(),
            owner_name: "u".into(),
            tls_trust: None,
        },
        machine: crate::protocol::MachineInfo {
            name: "m".into(),
            os: "macos".into(),
            arch: "aarch64".into(),
            hardware_id: None,
            system: None,
        },
        agents: rx_agents,
        handler,
        max_backoff: Duration::from_secs(1),
        upgrader: None,
        monitor: Default::default(),
    }
}

#[tokio::test]
async fn desktop_switch_request_stores_wakeup_permit_before_notified_is_polled() {
    let home = tempfile::tempdir().unwrap();
    crate::desktop_bin::stage_verified_bytes(home.path(), "9.9.9", b"#!/bin/sh\nexit 0\n", None).unwrap();
    let switch = drain::DesktopSwitch::enabled(home.path().to_path_buf());
    switch.request("9.9.9".into()).unwrap();

    tokio::time::timeout(Duration::from_millis(50), switch.notify().notified())
        .await
        .expect("DesktopSwitch::request before notified() must store a wakeup permit");
}

#[tokio::test]
async fn close_drain_routes_run_start_through_service_dispatch_and_monitor() {
    use std::sync::Mutex;

    struct RecordingHandler(Arc<Mutex<Vec<String>>>);
    impl Handler for RecordingHandler {
        fn handle(&self, msg: ServerToDaemon, _out: &Outbox) {
            if let ServerToDaemon::RunStart(run) = msg {
                self.0.lock().unwrap().push(run.run_id);
            }
        }
        fn active_runs(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let run_msg = serde_json::to_string(&test_server_run_start("r-drain")).unwrap();
        ws.send(Message::text(run_msg)).await.unwrap();
        ws.send(Message::Close(None)).await.unwrap();
        while let Some(msg) = ws.next().await {
            if matches!(msg, Ok(Message::Close(_))) {
                break;
            }
        }
    });

    let home = tempfile::tempdir().unwrap();
    crate::desktop_bin::stage_verified_bytes(home.path(), "9.9.9", b"#!/bin/sh\nexit 0\n", None).unwrap();
    let switch = drain::DesktopSwitch::enabled(home.path().to_path_buf());
    switch.request("9.9.9".into()).unwrap();

    let seen = Arc::new(Mutex::new(Vec::new()));
    let svc = test_service(format!("http://127.0.0.1:{port}"), RecordingHandler(Arc::clone(&seen)));
    let mut ws = crate::tls::connect_ws(&svc.config).await.unwrap();
    let (outbox, rx) = Outbox::channel();
    let backlog = Backlog::default();
    let intake = IntakeGate::default();
    let mut needs_reconcile = false;

    let end = svc
        .maybe_drain_switch(&mut ws, &outbox, &rx, &backlog, &intake, &switch, &mut needs_reconcile)
        .await;
    assert!(matches!(end, Some(SessionEnd::Dropped)));
    assert!(needs_reconcile);
    assert_eq!(seen.lock().unwrap().as_slice(), ["r-drain"]);
    assert!(
        svc.monitor.snapshot().runs.iter().any(|r| r.run_id == "r-drain"),
        "close_drain must dispatch through Service::dispatch_msg so Monitor::inbound tracks r-drain"
    );
    server.await.unwrap();
}

#[tokio::test]
async fn session_hello_keeps_run_that_finishes_concurrently_with_hello_sampling() {
    use std::sync::Mutex;

    struct FinishingOnSampleHandler {
        outbox: Arc<Mutex<Option<Outbox>>>,
        arm_finish: Arc<AtomicBool>,
        emitted: AtomicBool,
        report_ready: Arc<Notify>,
    }
    impl Handler for FinishingOnSampleHandler {
        fn handle(&self, _msg: ServerToDaemon, _out: &Outbox) {}
        fn report(&self, out: &Outbox) {
            *self.outbox.lock().unwrap() = Some(out.clone());
            self.report_ready.notify_waiters();
        }
        fn active_runs(&self) -> Vec<String> {
            if self.arm_finish.load(Ordering::Acquire)
                && let Some(out) = self.outbox.lock().unwrap().as_ref()
                && !self.emitted.swap(true, Ordering::SeqCst)
            {
                out.send(failed("r-just-finished", "done".into()));
            }
            Vec::new()
        }
    }

    let outbox_slot = Arc::new(Mutex::new(None));
    let arm_finish = Arc::new(AtomicBool::new(false));
    let report_ready = Arc::new(Notify::new());
    let arm_for_server = Arc::clone(&arm_finish);
    let ready_for_server = Arc::clone(&report_ready);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (hello2_tx, hello2_rx) = tokio::sync::oneshot::channel::<Vec<String>>();
    let server = tokio::spawn(async move {
        // Session 1: accept Hello, send Welcome, wait for report() to capture Outbox, then drop link.
        let (s1, _) = listener.accept().await.unwrap();
        let mut ws1 = tokio_tungstenite::accept_async(s1).await.unwrap();
        let _hello1 = ws1.next().await.unwrap().unwrap();
        let welcome = serde_json::json!({
            "t": "welcome",
            "machineId": "m1",
            "heartbeatSec": 10,
            "tunnel": false,
            "release": false,
        });
        ws1.send(Message::text(welcome.to_string())).await.unwrap();
        ready_for_server.notified().await;
        arm_for_server.store(true, Ordering::Release);
        let _ = ws1.close(None).await;
        drop(ws1);

        // Session 2: read reconnect Hello and report its activeRuns.
        let (s2, _) = listener.accept().await.unwrap();
        let mut ws2 = tokio_tungstenite::accept_async(s2).await.unwrap();
        let Some(Ok(Message::Text(txt))) = ws2.next().await else {
            panic!("expected reconnect Hello text frame");
        };
        let hello2: serde_json::Value = serde_json::from_str(&txt).unwrap();
        let active: Vec<String> = hello2["activeRuns"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        let _ = hello2_tx.send(active);
    });

    let svc = test_service(
        format!("http://127.0.0.1:{port}"),
        FinishingOnSampleHandler {
            outbox: outbox_slot,
            arm_finish,
            emitted: AtomicBool::new(false),
            report_ready,
        },
    );
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let svc_task = tokio::spawn(async move {
        svc.run_with_desktop_controls(
            shutdown_rx,
            IntakeGate::default(),
            Arc::new(Notify::new()),
            drain::DesktopSwitch::disabled(),
        )
        .await
    });

    let hello2_active = tokio::time::timeout(Duration::from_secs(5), hello2_rx)
        .await
        .expect("timed out waiting for reconnect Hello")
        .unwrap();
    let _ = shutdown_tx.send(true);
    let _ = svc_task.await;
    server.await.unwrap();

    assert_eq!(
        hello2_active,
        vec!["r-just-finished".to_string()],
        "Hello.activeRuns must not lose a run whose RunDone enters Outbox right before active_runs() is sampled"
    );
}
