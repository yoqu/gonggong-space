//! Intake gating and Hello reconciliation helpers for Companion quit, upgrade lease, and candidate verification.

use crate::control::ControlErrorCode;
use crate::protocol::ServerToDaemon;
use crate::status::WorkloadSummary;
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

#[derive(Default)]
struct IntakeState {
    quit_paused: bool,
    lease_paused: bool,
    candidate_paused: bool,
    manual_paused: bool,
    shutting_down: bool,
    prepare_seq: u64,
    active_prepare_token: Option<String>,
    pending: VecDeque<ServerToDaemon>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LeaseAcquireError {
    ShuttingDown,
    Busy(WorkloadSummary),
}

/// Suspends accepting new server-dispatched workload while keeping heartbeats and cancellations responsive.
#[derive(Clone, Default)]
pub struct IntakeGate {
    state: Arc<Mutex<IntakeState>>,
    notify: Arc<Notify>,
    previews: Arc<Mutex<Option<crate::tunnel::Allow>>>,
}

impl IntakeGate {
    pub fn set_previews_allow(&self, allow: crate::tunnel::Allow) {
        *self.previews.lock().unwrap() = Some(allow);
    }

    fn is_control_paused_locked(s: &IntakeState) -> bool {
        s.quit_paused || s.lease_paused || s.manual_paused
    }

    fn is_paused_locked(s: &IntakeState) -> bool {
        Self::is_control_paused_locked(s) || s.candidate_paused
    }

    /// Gates non-WS live admission (e.g. PTY terminal spawns) under `IntakeGate.state` before `TerminalManager.lifecycle`.
    pub fn try_begin_live_work<T, E>(
        &self,
        paused_err: impl FnOnce() -> E,
        enter: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        let s = self.state.lock().unwrap();
        if Self::is_paused_locked(&s) || s.shutting_down {
            return Err(paused_err());
        }
        enter()
    }

    /// Atomically verifies idle state + open gate before committing a version switch handoff.
    pub fn try_commit_switch(&self, is_idle: impl FnOnce() -> bool) -> bool {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down || Self::is_paused_locked(&s) || !s.pending.is_empty() || !is_idle() {
            return false;
        }
        s.shutting_down = true;
        s.manual_paused = true;
        s.active_prepare_token = None;
        true
    }

    /// Atomically commits a server-mandated protocol-reject version switch once no control hold (`PrepareCompanionQuit`,
    /// upgrade lease, or manual pause) is active and active execution is idle. Allows unverified `--candidate-verify`
    /// binaries (`candidate_paused == true`) to chain-upgrade and drops unstarted deferred messages for reconciliation.
    pub fn try_commit_protocol_switch(&self, is_idle: impl FnOnce() -> bool) -> Option<VecDeque<ServerToDaemon>> {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down || Self::is_control_paused_locked(&s) || !is_idle() {
            return None;
        }
        let dropped = std::mem::take(&mut s.pending);
        s.shutting_down = true;
        s.manual_paused = true;
        s.active_prepare_token = None;
        Some(dropped)
    }

    /// Reverts a provisional switch commit if writing `handoff.json` fails on disk.
    pub fn abort_switch(&self) {
        let should_notify = {
            let mut s = self.state.lock().unwrap();
            s.shutting_down = false;
            s.manual_paused = false;
            !Self::is_paused_locked(&s)
        };
        if should_notify {
            self.notify.notify_one();
        }
    }

    /// Reverts a provisional protocol switch commit and restores previously dropped deferred messages.
    pub fn abort_protocol_switch(&self, restored_pending: VecDeque<ServerToDaemon>) {
        let should_notify = {
            let mut s = self.state.lock().unwrap();
            if s.pending.is_empty() {
                s.pending = restored_pending;
            } else {
                for msg in restored_pending.into_iter().rev() {
                    s.pending.push_front(msg);
                }
            }
            s.shutting_down = false;
            s.manual_paused = false;
            !Self::is_control_paused_locked(&s)
        };
        if should_notify {
            self.notify.notify_one();
        }
    }

    pub fn pause(&self) {
        self.state.lock().unwrap().manual_paused = true;
    }

    pub fn resume(&self) {
        let should_notify = {
            let mut s = self.state.lock().unwrap();
            s.quit_paused = false;
            if !s.shutting_down {
                s.manual_paused = false;
            }
            s.active_prepare_token = None;
            !Self::is_control_paused_locked(&s) && !s.shutting_down
        };
        if should_notify {
            self.notify.notify_one();
        }
    }

    pub fn resume_if_token(&self, token: &str) -> bool {
        let (resumed, should_notify) = {
            let mut s = self.state.lock().unwrap();
            if s.active_prepare_token.as_deref() == Some(token) {
                s.quit_paused = false;
                s.active_prepare_token = None;
                (true, !Self::is_control_paused_locked(&s) && !s.shutting_down)
            } else {
                (false, false)
            }
        };
        if should_notify {
            self.notify.notify_one();
        }
        resumed
    }

    pub fn set_lease_paused(&self, paused: bool) {
        let should_notify = {
            let mut s = self.state.lock().unwrap();
            s.lease_paused = paused;
            !paused && !Self::is_control_paused_locked(&s) && !s.shutting_down
        };
        if should_notify {
            self.notify.notify_one();
        }
    }

    pub fn set_candidate_paused(&self, paused: bool) {
        let should_notify = {
            let mut s = self.state.lock().unwrap();
            s.candidate_paused = paused;
            !paused && !Self::is_paused_locked(&s) && !s.shutting_down
        };
        if should_notify {
            self.notify.notify_one();
        }
    }

    pub fn mark_shutting_down(&self) {
        let mut s = self.state.lock().unwrap();
        s.shutting_down = true;
        s.manual_paused = true;
        s.active_prepare_token = None;
    }

    pub fn is_paused(&self) -> bool {
        Self::is_paused_locked(&self.state.lock().unwrap())
    }

    pub fn is_candidate_paused(&self) -> bool {
        self.state.lock().unwrap().candidate_paused
    }

    pub fn is_shutting_down(&self) -> bool {
        self.state.lock().unwrap().shutting_down
    }

    pub fn has_pending(&self) -> bool {
        !self.state.lock().unwrap().pending.is_empty()
    }

    pub fn pending_run_ids(&self) -> Vec<String> {
        self.state
            .lock()
            .unwrap()
            .pending
            .iter()
            .filter_map(|m| match m {
                ServerToDaemon::RunStart(run) => Some(run.run_id.clone()),
                _ => None,
            })
            .collect()
    }

    pub fn notified(&self) -> tokio::sync::futures::Notified<'_> {
        self.notify.notified()
    }

    pub fn add_pending_counts(&self, w: &mut WorkloadSummary) {
        let s = self.state.lock().unwrap();
        self.add_pending_counts_locked(&s, w);
    }

    fn add_pending_counts_locked(&self, s: &IntakeState, w: &mut WorkloadSummary) {
        let allow = self.previews.lock().unwrap().clone();
        for m in &s.pending {
            match m {
                ServerToDaemon::RunStart(_) => w.runs += 1,
                ServerToDaemon::ServiceRestart { .. } | ServerToDaemon::SiteHost(_) => w.services += 1,
                ServerToDaemon::PreviewsSync { previews } => {
                    w.previews += match allow.as_ref() {
                        Some(map) => {
                            let guard = map.read().unwrap();
                            previews.iter().filter(|p| guard.get(&p.id) != Some(&p.port)).count()
                        }
                        None => previews.len(),
                    };
                }
                _ => {}
            }
        }
    }

    /// Atomically pauses intake, issues a single-use prepare token, and samples full engine + pending workload.
    pub fn prepare_quit(
        &self,
        instance_id: &str,
        engine_workload: impl FnOnce() -> WorkloadSummary,
    ) -> Result<(String, WorkloadSummary), &'static str> {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down {
            return Err("daemon is shutting down or switching versions");
        }
        s.quit_paused = true;
        s.prepare_seq += 1;
        let token = format!("{instance_id}:{}", s.prepare_seq);
        s.active_prepare_token = Some(token.clone());
        let mut w = engine_workload();
        self.add_pending_counts_locked(&s, &mut w);
        Ok((token, w))
    }

    /// Atomically validates the prepare token, rechecks workload against `seen`, and arms shutdown under lock.
    pub fn confirm_quit(
        &self,
        prepare_token: Option<&str>,
        force_if_busy: bool,
        seen: Option<&WorkloadSummary>,
        engine_workload: impl FnOnce() -> WorkloadSummary,
        on_approve: impl FnOnce(),
    ) -> Result<(), (ControlErrorCode, WorkloadSummary, &'static str)> {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down {
            return Err((
                ControlErrorCode::InvalidState,
                WorkloadSummary::default(),
                "daemon is already shutting down",
            ));
        }
        let valid_token = prepare_token.is_some_and(|t| s.active_prepare_token.as_deref() == Some(t));
        if !s.quit_paused || !valid_token {
            return Err((
                ControlErrorCode::InvalidState,
                WorkloadSummary::default(),
                "quit confirmation token is missing or expired",
            ));
        }
        let mut w = engine_workload();
        self.add_pending_counts_locked(&s, &mut w);
        if (!force_if_busy && !w.is_idle())
            || seen.is_some_and(|prev| {
                w.runs > prev.runs
                    || w.terminals > prev.terminals
                    || w.services > prev.services
                    || w.previews > prev.previews
            })
        {
            return Err((ControlErrorCode::WorkloadChanged, w, ""));
        }
        s.active_prepare_token = None;
        s.shutting_down = true;
        on_approve();
        Ok(())
    }

    /// Atomically verifies workload is idle (if `require_idle`) and pauses new intake under the gate lock.
    pub fn try_acquire_upgrade_lease(
        &self,
        require_idle: bool,
        engine_workload: impl FnOnce() -> WorkloadSummary,
    ) -> Result<(), LeaseAcquireError> {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down {
            return Err(LeaseAcquireError::ShuttingDown);
        }
        if require_idle {
            let mut w = engine_workload();
            self.add_pending_counts_locked(&s, &mut w);
            if !w.is_idle() {
                return Err(LeaseAcquireError::Busy(w));
            }
        }
        s.lease_paused = true;
        Ok(())
    }

    /// Atomically verifies workload is idle (if `require_idle`), closes intake, and triggers shutdown under lock.
    pub fn try_shutdown_for_unbind(
        &self,
        require_idle: bool,
        engine_workload: impl FnOnce() -> WorkloadSummary,
        on_approve: impl FnOnce(),
    ) -> Result<(), WorkloadSummary> {
        let mut s = self.state.lock().unwrap();
        if require_idle {
            let mut w = engine_workload();
            self.add_pending_counts_locked(&s, &mut w);
            if !w.is_idle() {
                return Err(w);
            }
        }
        s.shutting_down = true;
        s.manual_paused = true;
        s.active_prepare_token = None;
        on_approve();
        Ok(())
    }

    /// Synchronously drains any queued messages first (in strict FIFO order) or defers `msg` while holding lock,
    /// ensuring resume -> incoming cancel -> drain never reorders queued starts behind newly arrived messages.
    pub fn dispatch_or_defer(&self, msg: ServerToDaemon, mut dispatch: impl FnMut(ServerToDaemon)) {
        let mut s = self.state.lock().unwrap();
        if s.shutting_down {
            return;
        }
        if Self::is_paused_locked(&s) {
            if let ServerToDaemon::PreviewsSync { previews } = msg {
                // Keep only the latest preview snapshot; revoke closed previews immediately even while paused.
                s.pending.retain(|queued| !matches!(queued, ServerToDaemon::PreviewsSync { .. }));
                if previews.is_empty() {
                    dispatch(ServerToDaemon::PreviewsSync { previews });
                    return;
                }
                let allow_opt = self.previews.lock().unwrap().clone();
                if let Some(allow) = allow_opt {
                    let latest: std::collections::HashMap<&str, u16> =
                        previews.iter().map(|p| (p.id.as_str(), p.port)).collect();
                    let mut map = allow.write().unwrap();
                    map.retain(|id, port| latest.get(id.as_str()) == Some(port));
                    let has_new = previews.iter().any(|p| map.get(&p.id) != Some(&p.port));
                    drop(map);
                    if has_new {
                        s.pending.push_back(ServerToDaemon::PreviewsSync { previews });
                    }
                } else {
                    s.pending.push_back(ServerToDaemon::PreviewsSync { previews });
                }
                return;
            }
            if Self::should_defer_locked(&s, &msg) {
                if let ServerToDaemon::RunStart(run) = &msg
                    && s.pending
                        .iter()
                        .any(|queued| matches!(queued, ServerToDaemon::RunStart(existing) if existing.run_id == run.run_id))
                {
                    return;
                }
                s.pending.push_back(msg);
            } else {
                dispatch(msg);
            }
            return;
        }
        while let Some(queued) = s.pending.pop_front() {
            dispatch(queued);
        }
        dispatch(msg);
    }

    pub fn drain_ready(&self, mut dispatch: impl FnMut(ServerToDaemon)) {
        let mut s = self.state.lock().unwrap();
        if Self::is_paused_locked(&s) || s.shutting_down {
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

/// Returns deduplicated `RunStart` IDs in FIFO order that were deferred and not cancelled (`RunCancel` / `RunDiscard`)
/// within the same unstarted batch.
pub fn unstarted_requeue_run_ids(msgs: &VecDeque<ServerToDaemon>) -> Vec<String> {
    let mut cancelled = HashSet::new();
    for msg in msgs {
        if let ServerToDaemon::RunCancel { run_id } | ServerToDaemon::RunDiscard { run_id } = msg {
            cancelled.insert(run_id.as_str());
        }
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for msg in msgs {
        if let ServerToDaemon::RunStart(run) = msg
            && !cancelled.contains(run.run_id.as_str())
            && seen.insert(run.run_id.clone())
        {
            out.push(run.run_id.clone());
        }
    }
    out
}

/// Keeps active engine runs, finished runs awaiting ack in backlog, and deferred intake RunStarts cleanly.
pub fn collect_hello_active_runs(
    active: Vec<String>,
    finished: impl IntoIterator<Item = String>,
    pending: impl IntoIterator<Item = String>,
) -> Vec<String> {
    let mut seen = HashSet::with_capacity(active.len());
    let mut out = Vec::with_capacity(active.len());
    for id in active.into_iter().chain(finished).chain(pending) {
        if seen.insert(id.clone()) {
            out.push(id);
        }
    }
    out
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{
        AgentKind, Approval, ContextMessage, RunBot, RunPrompt, RunStart, Tier, WorkspaceSpec,
    };

    fn test_run(run_id: &str) -> ServerToDaemon {
        ServerToDaemon::RunStart(Box::new(RunStart {
            run_id: run_id.into(),
            group_id: "g1".into(),
            group_name: "G".into(),
            thread_root_id: None,
            bot: RunBot {
                id: "b1".into(),
                name: "B".into(),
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
                text: "hi".into(),
                triggered_by: "u".into(),
                context: vec![ContextMessage {
                    seq: 1,
                    author: "u".into(),
                    kind: "user".into(),
                    body: "hi".into(),
                    at: "2026-12-16T00:00:00Z".into(),
                    attachments: vec![],
                }],
                omitted: 0,
                fallback_context: vec![],
                attachments: vec![],
                quote: None,
            },
        }))
    }

    #[test]
    fn resume_then_incoming_cancel_before_drain_preserves_start_before_cancel() {
        let gate = IntakeGate::default();
        let mut seen = Vec::new();
        gate.pause();
        gate.dispatch_or_defer(test_run("r1"), |m| seen.push(m));
        assert!(seen.is_empty());

        gate.resume();
        gate.dispatch_or_defer(ServerToDaemon::RunCancel { run_id: "r1".into() }, |m| seen.push(m));
        gate.drain_ready(|m| seen.push(m));

        let order: Vec<&str> = seen
            .iter()
            .map(|m| match m {
                ServerToDaemon::RunStart(r) => {
                    assert_eq!(r.run_id, "r1");
                    "start"
                }
                ServerToDaemon::RunCancel { run_id } => {
                    assert_eq!(run_id, "r1");
                    "cancel"
                }
                _ => panic!("unexpected"),
            })
            .collect();
        assert_eq!(order, vec!["start", "cancel"]);
    }

    #[test]
    fn collect_hello_active_runs_includes_pending_and_deduplicates() {
        let gate = IntakeGate::default();
        gate.pause();
        gate.dispatch_or_defer(test_run("r-pending"), |_| {});
        gate.dispatch_or_defer(test_run("r-pending"), |_| {});
        gate.dispatch_or_defer(test_run("r-active"), |_| {});
        assert_eq!(gate.pending_run_ids(), vec!["r-pending".to_string(), "r-active".to_string()]);

        let combined = collect_hello_active_runs(
            vec!["r-active".into(), "r-eng".into()],
            vec!["r-fin".into(), "r-eng".into()],
            gate.pending_run_ids(),
        );
        assert_eq!(
            combined,
            vec!["r-active".to_string(), "r-eng".to_string(), "r-fin".to_string(), "r-pending".to_string()]
        );
    }

    #[test]
    fn previews_sync_while_paused_drops_stale_pending_when_closed_or_narrowed() {
        use crate::protocol::PreviewPort;

        let gate = IntakeGate::default();
        let mut dispatched = Vec::new();
        let allow = crate::tunnel::Allow::default();

        // Case 1: pause -> [A] -> [] -> resume: closed A must NOT be reopened on resume.
        gate.pause();
        gate.dispatch_or_defer(
            ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "a".into(), port: 3001 }] },
            |m| dispatched.push(m),
        );
        gate.dispatch_or_defer(ServerToDaemon::PreviewsSync { previews: vec![] }, |m| dispatched.push(m));
        let mut w = WorkloadSummary::default();
        gate.add_pending_counts(&mut w);
        assert_eq!(w.previews, 0, "closing all previews while paused must clear pending preview count");

        dispatched.clear();
        gate.resume();
        gate.drain_ready(|m| dispatched.push(m));
        assert!(
            dispatched.is_empty(),
            "stale PreviewsSync([a]) must be evicted when PreviewsSync([]) arrived while paused: {dispatched:?}"
        );

        // Case 2: [A, B] -> [B] while paused keeps only latest snapshot [B].
        let _ = allow;
        gate.pause();
        gate.dispatch_or_defer(
            ServerToDaemon::PreviewsSync {
                previews: vec![
                    PreviewPort { id: "a".into(), port: 3001 },
                    PreviewPort { id: "b".into(), port: 3002 },
                ],
            },
            |_| {},
        );
        gate.dispatch_or_defer(
            ServerToDaemon::PreviewsSync { previews: vec![PreviewPort { id: "b".into(), port: 3002 }] },
            |_| {},
        );
        let mut w2 = WorkloadSummary::default();
        gate.add_pending_counts(&mut w2);
        assert_eq!(w2.previews, 1, "only latest preview snapshot [B] should count toward workload");

        let mut after = Vec::new();
        gate.resume();
        gate.drain_ready(|m| after.push(m));
        assert_eq!(after.len(), 1, "only latest snapshot must be drained: {after:?}");
        match &after[0] {
            ServerToDaemon::PreviewsSync { previews } => {
                assert_eq!(previews.len(), 1);
                assert_eq!(previews[0].id, "b");
            }
            other => panic!("expected PreviewsSync, got {other:?}"),
        }
    }

    #[test]
    fn switch_commit_and_lease_or_prepare_are_mutually_exclusive_in_both_orders() {
        // Order A: prepare_quit / upgrade lease first blocks switch commit until released.
        let gate_a = IntakeGate::default();
        let (tok, _) = gate_a.prepare_quit("inst-1", WorkloadSummary::default).unwrap();
        assert!(!gate_a.try_commit_switch(|| true));
        assert!(gate_a.resume_if_token(&tok));
        gate_a.try_acquire_upgrade_lease(true, WorkloadSummary::default).unwrap();
        assert!(!gate_a.try_commit_switch(|| true));
        gate_a.set_lease_paused(false);
        assert!(gate_a.try_commit_switch(|| true));

        // Order B: switch commit first rejects both prepare_quit and upgrade lease (even require_idle=false),
        // and resume / cancel lease never reopen the committed switch gate.
        let gate_b = IntakeGate::default();
        assert!(gate_b.try_commit_switch(|| true));
        assert!(gate_b.prepare_quit("inst-1", WorkloadSummary::default).is_err());
        assert_eq!(
            gate_b.try_acquire_upgrade_lease(true, WorkloadSummary::default),
            Err(LeaseAcquireError::ShuttingDown)
        );
        assert_eq!(
            gate_b.try_acquire_upgrade_lease(false, WorkloadSummary::default),
            Err(LeaseAcquireError::ShuttingDown)
        );
        gate_b.resume();
        gate_b.set_lease_paused(false);
        assert!(gate_b.is_shutting_down());
        assert!(gate_b.is_paused());
    }

    #[test]
    fn unstarted_requeue_run_ids_excludes_cancelled_and_preserves_order() {
        let mut q = VecDeque::new();
        q.push_back(test_run("r1"));
        q.push_back(test_run("r2"));
        q.push_back(ServerToDaemon::RunCancel { run_id: "r1".into() });
        q.push_back(ServerToDaemon::RunAppend {
            run_id: "r2".into(),
            text: "follow-up".into(),
            from: "alice".into(),
            attachments: vec![],
        });
        q.push_back(test_run("r2"));
        q.push_back(test_run("r3"));
        q.push_back(ServerToDaemon::RunDiscard { run_id: "r3".into() });
        assert_eq!(unstarted_requeue_run_ids(&q), vec!["r2".to_string()]);
    }
}
