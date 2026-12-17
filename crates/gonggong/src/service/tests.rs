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
    assert!(switch.commit_handoff(None, pending.clone()).is_err());
    intake.abort_switch();
    assert!(!intake.is_shutting_down());
    assert!(!intake.is_paused());

    // Normal atomic commit sets shutting_down BEFORE writing handoff.json and rejects subsequent lease/prepare.
    std::fs::remove_dir_all(crate::desktop_bin::handoff_path(home.path())).unwrap();
    assert!(intake.try_commit_switch(|| true));
    let handoff = switch.commit_handoff(None, pending).unwrap();
    assert!(handoff.protocol_reject);
    assert_eq!(handoff.target_version, "99.9.9");
    assert_eq!(
        intake.try_acquire_upgrade_lease(true, WorkloadSummary::default),
        Err(LeaseAcquireError::ShuttingDown)
    );
    assert!(intake.prepare_quit("inst-1", WorkloadSummary::default).is_err());
}
