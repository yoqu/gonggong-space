//! In-flight coalescing, concurrency bounding, and timeouts for daemon Git read operations (`git.refresh`,
//! `git.changes`, `git.compare`, `git.diff`) so overlapping 30 s polls across multiple bots/viewers sharing a repo
//! never pile up runaway `git` child processes.
use crate::coalesce::Coalesce;
use crate::protocol::{DaemonToServer, GitChanges, GitCompare, GitDiff, GitStatus, WorkspaceKind};
use crate::{git, git_ops, t};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

/// Matches the server's `READ_TIMEOUT_MS` (15 s): once the server stops waiting, dropping the future kills `git`.
const READ_TIMEOUT: Duration = Duration::from_secs(15);
/// Maximum concurrent heavy work-tree git scans across all repos on this machine.
const READ_SLOTS: usize = 2;

#[derive(Debug, Hash, Eq, PartialEq, Clone)]
struct StatusKey {
    dir: PathBuf,
    extras: Vec<PathBuf>,
    kind: u8,
    base_branch: Option<String>,
}

fn kind_tag(kind: WorkspaceKind) -> u8 {
    match kind {
        WorkspaceKind::Managed => 0,
        WorkspaceKind::Cd => 1,
    }
}

/// Normalizes trailing slashes and symlinks so `/repo` and `/repo/` coalesce to one scan.
fn canonical(dir: &Path) -> PathBuf {
    std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
}

fn status_key(dir: &Path, extras: &[PathBuf], kind: WorkspaceKind, base_branch: Option<&str>) -> StatusKey {
    let mut extras: Vec<PathBuf> = extras.iter().map(|e| canonical(e)).collect();
    extras.sort();
    extras.dedup();
    StatusKey { dir: canonical(dir), extras, kind: kind_tag(kind), base_branch: base_branch.map(String::from) }
}

pub(crate) struct GitReads {
    statuses: Coalesce<StatusKey, Result<GitStatus, String>>,
    changes: Coalesce<PathBuf, Result<git_ops::Changes, String>>,
    slots: Arc<Semaphore>,
    timeout: Duration,
}

impl Default for GitReads {
    fn default() -> Self {
        Self::new(READ_SLOTS, READ_TIMEOUT)
    }
}

impl GitReads {
    pub(crate) fn new(slots: usize, timeout: Duration) -> Self {
        Self {
            statuses: Coalesce::default(),
            changes: Coalesce::default(),
            slots: Arc::new(Semaphore::new(slots)),
            timeout,
        }
    }

    #[cfg(test)]
    pub(crate) async fn status(
        &self,
        dir: &Path,
        extras: &[PathBuf],
        kind: WorkspaceKind,
    ) -> Result<GitStatus, String> {
        self.status_with_base(dir, extras, kind, None, None).await
    }

    pub(crate) async fn status_with_base(
        &self,
        dir: &Path,
        extras: &[PathBuf],
        kind: WorkspaceKind,
        base_branch: Option<&str>,
        home: Option<&Path>,
    ) -> Result<GitStatus, String> {
        let key = status_key(dir, extras, kind, base_branch);
        // Keep the caller's original paths for git::status so extra repo labels match what the server expects.
        let (dir, extras, slots, timeout, base, home) = (
            dir.to_path_buf(),
            extras.to_vec(),
            self.slots.clone(),
            self.timeout,
            base_branch.map(String::from),
            home.map(Path::to_path_buf),
        );
        self.statuses
            .run(
                key,
                async move {
                    bounded(slots, timeout, async move {
                        git::status_for(&dir, &extras, kind, base.as_deref(), home.as_deref()).await
                    })
                    .await
                },
            )
            .await
    }

    pub(crate) async fn changes(&self, repo: &Path) -> Result<git_ops::Changes, String> {
        let key = canonical(repo);
        let (repo, slots, timeout) = (repo.to_path_buf(), self.slots.clone(), self.timeout);
        self.changes
            .run(key, async move { bounded(slots, timeout, async move { git_ops::changes(&repo).await }).await })
            .await
    }

    /// Runs an uncached heavy git read (`git.compare`, `git.diff`) under the same concurrency cap and timeout.
    pub(crate) async fn run_bounded<T>(&self, fut: impl Future<Output = Result<T, String>>) -> Result<T, String> {
        bounded(self.slots.clone(), self.timeout, fut).await
    }

    pub(crate) async fn handle_changes(&self, dir: &Path, req: GitChanges) -> DaemonToServer {
        let res = match git_ops::repo_path(dir, &req.workspace.extra_dirs, req.repo.as_deref()) {
            Ok(repo) => self.changes(&repo).await,
            Err(e) => Err(e),
        };
        let request_id = req.request_id;
        match res {
            Ok(c) => DaemonToServer::GitChangesResult {
                request_id,
                changes: c.changes,
                conflicts: c.conflicts,
                ongoing: c.ongoing,
                head: c.head,
                error: None,
            },
            Err(e) => DaemonToServer::GitChangesResult {
                request_id,
                changes: vec![],
                conflicts: vec![],
                ongoing: None,
                head: None,
                error: Some(e),
            },
        }
    }

    pub(crate) async fn handle_compare(&self, dir: &Path, req: GitCompare) -> DaemonToServer {
        let res = match git_ops::repo_path(dir, &req.workspace.extra_dirs, req.repo.as_deref()) {
            Ok(repo) => self.run_bounded(git_ops::compare(&repo, &req.from, req.to.as_deref())).await,
            Err(e) => Err(e),
        };
        let (changes, error) = match res {
            Ok(changes) => (changes, None),
            Err(e) => (vec![], Some(e)),
        };
        DaemonToServer::GitCompareResult { request_id: req.request_id, changes, error }
    }

    pub(crate) async fn handle_diff(&self, dir: &Path, req: GitDiff) -> DaemonToServer {
        let max = usize::try_from(req.max_bytes).unwrap_or(usize::MAX);
        let options = git_ops::DiffOptions {
            ignore_whitespace: req.ignore_whitespace == Some(true),
            whitespace: req.whitespace,
            context: req.context,
            old_path: req.old_path.clone(),
        };
        let res = match git_ops::repo_path(dir, &req.workspace.extra_dirs, req.repo.as_deref()) {
            Ok(repo) => {
                let f = git_ops::diff(&repo, &req.from, req.to.as_deref(), req.path.as_deref(), max, options);
                self.run_bounded(f).await
            }
            Err(e) => Err(e),
        };
        let (patch, truncated, error) = match res {
            Ok((patch, truncated)) => (Some(patch), truncated, None),
            Err(e) => (None, false, Some(e)),
        };
        DaemonToServer::GitDiffResult { request_id: req.request_id, patch, truncated, error }
    }
}

async fn bounded<T>(
    slots: Arc<Semaphore>,
    timeout: Duration,
    fut: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(timeout, async move {
        let _permit = slots.acquire_owned().await.expect("semaphore never closed");
        fut.await
    })
    .await
    .unwrap_or_else(|_| Err(t!("读取工作区改动超时").into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn git_run(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn init_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git_run(dir.path(), &["init", "-q", "-b", "main"]);
        fs::write(dir.path().join("a.txt"), "hello\n").unwrap();
        git_run(dir.path(), &["add", "a.txt"]);
        git_run(dir.path(), &["commit", "-q", "-m", "init"]);
        dir
    }

    #[test]
    fn trailing_slash_normalizes_to_same_status_key() {
        let repo = init_repo();
        let plain = repo.path().to_path_buf();
        let with_slash = PathBuf::from(format!("{}/", repo.path().display()));
        assert_eq!(
            status_key(&plain, &[], WorkspaceKind::Cd, None),
            status_key(&with_slash, &[], WorkspaceKind::Cd, None),
        );
    }

    #[tokio::test]
    async fn timeout_cancels_slow_scan_and_frees_slot() {
        let reads = GitReads::new(1, Duration::from_millis(50));
        let err = reads
            .run_bounded(async {
                tokio::time::sleep(Duration::from_secs(5)).await;
                Ok::<_, String>(1usize)
            })
            .await
            .unwrap_err();
        assert!(!err.is_empty());
        // Slot must be released immediately after timeout so the next scan succeeds.
        let ok = reads.run_bounded(async { Ok::<_, String>(42usize) }).await.unwrap();
        assert_eq!(ok, 42);
    }

    #[tokio::test]
    async fn semaphore_bounds_parallel_scans_across_different_repos() {
        let reads = Arc::new(GitReads::new(2, Duration::from_secs(5)));
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..6 {
            let (reads, active, peak) = (reads.clone(), active.clone(), peak.clone());
            tasks.push(tokio::spawn(async move {
                reads
                    .run_bounded(async move {
                        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        active.fetch_sub(1, Ordering::SeqCst);
                        Ok::<_, String>(())
                    })
                    .await
                    .unwrap();
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        assert!(peak.load(Ordering::SeqCst) <= 2, "peak concurrency exceeded 2: {}", peak.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn subsequent_status_sees_fresh_disk_changes_without_stale_cache() {
        let repo = init_repo();
        let reads = GitReads::new(2, Duration::from_secs(5));
        let s1 = reads.status(repo.path(), &[], WorkspaceKind::Cd).await.unwrap();
        assert!(!s1.dirty);

        fs::write(repo.path().join("a.txt"), "changed\n").unwrap();
        let s2 = reads.status(repo.path(), &[], WorkspaceKind::Cd).await.unwrap();
        assert!(s2.dirty, "after previous scan finishes, next status must see fresh disk edits");
    }
}
