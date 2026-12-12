//! Turn git snapshot lifecycle, GC turn pins, and linked-worktree tamper checks for `session`.
use super::*;

pub(super) async fn pin_tracked(home: Option<&Path>, run_id: &str, tracked: &[git::Tracked]) -> Vec<(PathBuf, String)> {
    let mut pins = vec![];
    for (idx, t) in tracked.iter().enumerate() {
        let Some(oid) = t.snap.base_oid() else { continue };
        let Some(wt_id) = workspace::worktree::resolve_wt_id(home, &t.dir) else { continue };
        if let Err(e) = git::pin_turn_tree(&t.dir, &wt_id, run_id, idx, oid).await {
            tracing::warn!("failed to pin turn snapshot for {}: {e}", t.dir.display());
        } else {
            pins.push((t.dir.clone(), wt_id));
        }
    }
    pins
}

pub(super) async fn unpin_tracked(run_id: &str, pins: &[(PathBuf, String)]) {
    let mut seen = HashSet::new();
    for (dir, wt_id) in pins {
        if seen.insert((dir, wt_id)) {
            git::unpin_turn_trees(dir, wt_id, run_id).await;
        }
    }
}

impl Shared {
    /// Arms change tracking for the repos among the workspace and its additional directories; the trees are never
    /// fetched or moved before a turn. Also checks shared bare-cache hook/config fingerprints (persisting them at turn
    /// end so a legitimate hook edit only marks this turn tampered) and pins turn snapshots under
    /// `refs/gonggong/<wtId>/turn/<runId>/*` for daemon worktrees.
    pub(super) async fn pre_turn(&self, req: &TurnReq, home: &Path) {
        let mut any_tampered = false;
        let mut fps = vec![];
        for root in std::iter::once(&req.cwd).chain(req.extras.iter()) {
            if let Some((fp, tampered)) = workspace::worktree::check_and_detect_tamper(home, root) {
                if tampered {
                    any_tampered = true;
                    tracing::warn!(
                        "shared bare cache hooks/config changed outside current run for {}; disabling auto-dev trust for this turn",
                        root.display()
                    );
                }
                fps.push((root.clone(), fp));
            }
        }
        if (any_tampered || !fps.is_empty())
            && let Some(a) = self.0.lock().unwrap().active.as_mut()
        {
            if any_tampered {
                a.rules.tampered = true;
            }
            if !fps.is_empty() {
                a.fingerprints = Some((home.to_path_buf(), fps));
            }
        }
        let tracked = git::track(&req.cwd, &req.extras).await;
        if tracked.is_empty() {
            return;
        }
        let pins = pin_tracked(Some(home), &req.start.run_id, &tracked).await;
        let kind = if req.start.workspace.cd_path.is_none() { WorkspaceKind::Managed } else { WorkspaceKind::Cd };
        let base_branch = req.start.workspace.repo.as_ref().map(|r| r.branch.clone());
        let orphan = {
            let mut s = self.0.lock().unwrap();
            if let Some(a) = s.active.as_mut() {
                a.git = Some(GitTurn {
                    cwd: req.cwd.clone(),
                    extras: req.extras.clone(),
                    kind,
                    tracked,
                    pins,
                    base_branch,
                    home: Some(home.to_path_buf()),
                });
                None
            } else {
                Some(pins)
            }
        };
        if let Some(pins) = orphan
            && !pins.is_empty()
        {
            unpin_tracked(&req.start.run_id, &pins).await;
        }
    }

    /// How the active turn ends, as `finish` will report it; `result` is the prompt's (Err = it failed).
    pub(super) fn ending(&self, result: Result<&PromptResponse, ()>) -> RunOutcome {
        let s = self.0.lock().unwrap();
        let Some(a) = s.active.as_ref() else { return RunOutcome::Failed };
        let cancelled = s.cancelled.contains(&a.run_id);
        match result {
            Ok(resp) if !cancelled && (a.turn.failure.is_some() || session_failure(resp.meta.as_ref()).is_some()) => {
                RunOutcome::Failed
            }
            Ok(resp) if cancelled || resp.stop_reason == StopReason::Cancelled => RunOutcome::Interrupted,
            Ok(_) => RunOutcome::Completed,
            Err(()) if cancelled => RunOutcome::Interrupted,
            Err(()) => RunOutcome::Failed,
        }
    }

    /// Records the workspace's git state, the paths changed since `pre_turn` and their patch on the active turn, then
    /// (force group) settles the turn's changes by how it ended, so run.done reports them settled.
    pub(super) async fn post_turn(&self, outcome: RunOutcome) {
        let Some((run_id, git, sync, artifacts, wrote, fingerprints)) =
            self.0.lock().unwrap().active.as_mut().map(|a| {
                let wrote = a.gate.as_ref().is_none_or(|g| g.open);
                (a.run_id.clone(), a.git.take(), a.sync.take(), a.artifacts.take(), wrote, a.fingerprints.take())
            })
        else {
            return;
        };
        if let Some((home, fps)) = fingerprints {
            for (root, fp) in fps {
                workspace::worktree::record_fingerprint(&home, &root, &fp);
            }
        }
        if let Some(artifacts) = artifacts {
            artifacts.finish().await;
        }
        // Before the submit: catching up afterwards writes the others' changes into the tree.
        if let Some(g) = git {
            let (status, changed, patch) = git::turn_end_for(
                &g.cwd,
                &g.extras,
                g.kind,
                &g.tracked,
                g.base_branch.as_deref(),
                g.home.as_deref(),
            )
            .await;
            let patch = patch.inspect_err(|e| tracing::warn!("git patch failed: {e}"));
            // A turn that never changed files beside others claims none of their changes, nor lets them be discarded.
            let changed = if wrote { changed } else { Ok(0) };
            let git = status.and_then(|s| Ok((s, changed?)));
            let git = git.inspect_err(|e| tracing::warn!("git post-turn failed: {e}")).ok();
            let keep_for_discard = outcome != RunOutcome::Completed && wrote;
            let unpin = {
                let mut s = self.0.lock().unwrap();
                if let Some(a) = s.active.as_mut() {
                    if let Some(d) = git.as_ref().and(patch.ok()).filter(|_| wrote) {
                        (a.turn.patch, a.turn.repos) = (d.patch, d.repos);
                    }
                    a.turn.git = git;
                }
                // The server offers to discard the changes of a turn that did not complete only.
                if keep_for_discard {
                    s.last = Some((run_id.clone(), g));
                    None
                } else {
                    Some(g.pins)
                }
            };
            if let Some(pins) = unpin
                && !pins.is_empty()
            {
                unpin_tracked(&run_id, &pins).await;
            }
        }
        if let Some(sync) = sync {
            let done = sync.finish(outcome).await;
            if let Some(a) = self.0.lock().unwrap().active.as_mut() {
                a.turn.sync = Some(done);
            }
        }
    }

    /// What the live turn `run_id` changed so far; None when it is not this conversation's active turn.
    pub(crate) async fn live_patch(&self, run_id: &str) -> Option<Result<git::Diff, String>> {
        let (git, open) = {
            let s = self.0.lock().unwrap();
            let a = s.active.as_ref().filter(|a| a.run_id == run_id)?;
            (a.git.as_ref().map(|g| g.tracked.clone()), a.gate.as_ref().is_none_or(|g| g.open))
        };
        let Some(tracked) = git else { return Some(Err(t!("本轮改动仅支持 Git 工作区").into())) };
        // Only others changed files so far.
        if !open {
            return Some(Ok(git::Diff { patch: None, repos: vec![] }));
        }
        Some(git::turn_patch(&tracked).await)
    }

    /// Restores the files `run_id` touched, if it is this conversation's last finished turn. None → not ours.
    pub(crate) async fn discard(&self, run_id: &str) -> Option<Result<usize, String>> {
        let g = {
            let mut s = self.0.lock().unwrap();
            if s.last.as_ref().is_none_or(|(id, _)| id != run_id) {
                return None;
            }
            s.last.take()?.1
        };
        let res = git::turn_discard(&g.tracked).await;
        if !g.pins.is_empty() {
            unpin_tracked(run_id, &g.pins).await;
        }
        Some(res)
    }

}
