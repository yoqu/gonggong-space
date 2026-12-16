//! Git worktree read and manual git action dispatch for `Engine`.
use super::{Engine, repo_in};
use crate::protocol::{DaemonToServer, GitAction, GitActionKind, GitWorktrees};
use crate::service::Outbox;
use crate::{git_ops, git_write, t, workspace};
use std::path::Path;

impl Engine {
    pub(super) fn handle_git_worktrees(&self, req: GitWorktrees, out: &Outbox) {
        let dir = self.0.workspaces.dir(&req.group_id, &req.bot_id, &req.workspace);
        let (home, out) = (self.0.config.home.clone(), out.clone());
        self.0.spawn_tracked(async move {
            let worktrees = async {
                let repo = repo_in(&dir, &req.workspace, req.repo.as_deref())?;
                git_ops::worktrees(Some(&home), &repo).await
            };
            let (worktrees, error) = match worktrees.await {
                Ok(w) => (w, None),
                Err(e) => (vec![], Some(e)),
            };
            out.send(DaemonToServer::GitWorktreesResult { request_id: req.request_id, worktrees, error });
        });
    }

    pub(super) fn handle_git_action(&self, req: Box<GitAction>, out: &Outbox) {
        let dir = self.0.workspaces.dir(&req.group_id, &req.bot_id, &req.workspace);
        // Taken here, before any later message is handled: a run.start right behind waits for it.
        let Some(guard) = self.0.workspaces.hold(&dir, &req.request_id) else {
            return out.send(DaemonToServer::GitActionResult {
                request_id: req.request_id,
                ok: false,
                busy: true,
                output: None,
                error: Some(t!("工作目录正被运行占用").into()),
                detail: None,
            });
        };
        // Also lock the target worktree directory on removal so no active turn is disrupted.
        let target_guard = if req.action == GitActionKind::WorktreeRemove
            && let Some(target) = req.args.as_ref().and_then(|a| a.path.as_deref()).filter(|p| !p.is_empty())
        {
            let target_path = Path::new(target);
            if dir.canonicalize().ok() == target_path.canonicalize().ok() {
                None
            } else {
                match self.0.workspaces.hold(target_path, &req.request_id) {
                    Some(g) => Some(g),
                    None => {
                        drop(guard);
                        return out.send(DaemonToServer::GitActionResult {
                            request_id: req.request_id,
                            ok: false,
                            busy: true,
                            output: None,
                            error: Some(t!("目标工作树正被运行占用").into()),
                            detail: None,
                        });
                    }
                }
            }
        } else {
            None
        };
        let (inner, out) = (self.0.clone(), out.clone());
        self.0.spawn_tracked(async move {
            // The run holds the workspace root; the action works in the chosen repo of it.
            let result = match repo_in(&dir, &req.workspace, req.repo.as_deref()) {
                Ok(repo) => git_write::act_with(&repo, &req, &inner.config.home, inner.workspaces.store()).await,
                Err(e) => Err(e.into()),
            };
            let (ok, output, error, detail) = match result {
                Ok(done) => (true, Some(done.output), None, done.detail),
                Err(failed) => (false, None, Some(failed.error), failed.detail.map(|d| *d)),
            };
            out.send(DaemonToServer::GitActionResult {
                request_id: req.request_id,
                ok,
                busy: false,
                output,
                error,
                detail,
            });
            // Read before a waiting turn gets the directory, so the status is the action's own.
            workspace::report_git(
                &out,
                &req.group_id,
                &req.bot_id,
                &req.workspace,
                &dir,
                &inner.git_reads,
                &inner.config.home,
            )
            .await;
            drop(target_guard);
            drop(guard);
        });
    }
}
