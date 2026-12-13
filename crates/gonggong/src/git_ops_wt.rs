//! Linked worktree listing and dirty/unpushed probing for `git_ops`.
use super::*;

/// Parses `git status --porcelain=v1 -b` output into `(dirty_count, ahead, behind)`.
pub(crate) fn parse_worktree_status(raw: &str) -> (u32, Option<u32>, Option<u32>) {
    let mut lines = raw.lines();
    let header = lines.next().unwrap_or_default();
    let (ahead, behind) = parse_branch_track(header);
    let dirty = lines.filter(|l| !l.trim().is_empty()).count() as u32;
    (dirty, ahead, behind)
}

fn parse_branch_track(header: &str) -> (Option<u32>, Option<u32>) {
    let Some(rest) = header.strip_prefix("## ") else { return (None, None) };
    if !rest.contains("...") {
        return (None, None);
    }
    if let Some(open) = rest.rfind(" [")
        && let Some(bracket) = rest[open + 2..].strip_suffix(']')
    {
        if bracket == "gone" {
            return (None, None);
        }
        return (Some(count(bracket, "ahead ")), Some(count(bracket, "behind ")));
    }
    (Some(0), Some(0))
}

/// Probes `(dirty_count, unpushed_count, ahead, behind)` for one existing worktree directory.
pub(crate) async fn worktree_counts(dir: &Path) -> (Option<u32>, Option<u32>, Option<u32>, Option<u32>) {
    let (status, unpushed) = tokio::join!(
        git(dir, &["status", "--porcelain=v1", "-b", "--untracked-files=normal"]),
        git(dir, &["rev-list", "--count", "HEAD", "--not", "--remotes"]),
    );
    let (dirty, ahead, behind) = match status {
        Ok(raw) => {
            let (d, a, b) = parse_worktree_status(&raw);
            (Some(d), a, b)
        }
        Err(_) => (None, None, None),
    };
    let unpushed_count = unpushed.ok().and_then(|s| s.trim().parse::<u32>().ok()).or(ahead);
    (dirty, unpushed_count, ahead, behind)
}

fn canonical_path(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

fn under_daemon_home(home: &Path, path: &Path) -> bool {
    let real_path = canonical_path(path);
    ["workspaces", "worktrees", "local-wt"]
        .iter()
        .map(|sub| canonical_path(&home.join(sub)))
        .any(|root| real_path.starts_with(&root))
}

/// Lists all non-bare worktrees sharing `dir`'s git common dir, with managed ownership and live dirty/unpushed counts.
pub async fn worktrees(home: Option<&Path>, dir: &Path) -> Result<Vec<GitWorktree>, String> {
    repo_dir(dir)?;
    let entries = git::worktree_list(dir).await?;
    let self_real = canonical_path(dir);
    let records: HashMap<PathBuf, crate::workspace::worktree::WorktreeRecord> = home
        .map(|h| {
            crate::workspace::worktree::read_records(h)
                .into_values()
                .map(|r| (canonical_path(&r.path), r))
                .collect()
        })
        .unwrap_or_default();
    let non_bare: Vec<_> = entries.into_iter().filter(|e| !e.bare).collect();
    let mut out: Vec<GitWorktree> = futures_util::stream::iter(non_bare)
        .map(|e| {
            let real = canonical_path(&e.path);
            let current = real == self_real;
            let main = !e.prunable && e.path.join(".git").is_dir();
            let rec = records.get(&real).cloned();
            let managed = rec.is_some() || home.is_some_and(|h| under_daemon_home(h, &e.path));
            let origin = if managed { GitWorktreeOrigin::Managed } else { GitWorktreeOrigin::External };
            let (group_id, bot_id) = match rec {
                Some(r) => (Some(r.group_id), Some(r.bot_id)),
                None => (None, None),
            };
            async move {
                let (dirty_count, unpushed_count, ahead, behind) = if !e.prunable && e.path.is_dir() {
                    worktree_counts(&e.path).await
                } else {
                    (None, None, None, None)
                };
                GitWorktree {
                    path: e.path.to_string_lossy().into_owned(),
                    head: e.head,
                    branch: e.branch,
                    current,
                    main,
                    prunable: e.prunable,
                    locked: e.locked,
                    origin,
                    group_id,
                    bot_id,
                    dirty_count,
                    unpushed_count,
                    ahead,
                    behind,
                }
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;
    out.sort_by(|a, b| {
        b.current
            .cmp(&a.current)
            .then_with(|| b.main.cmp(&a.main))
            .then_with(|| (a.origin != GitWorktreeOrigin::Managed).cmp(&(b.origin != GitWorktreeOrigin::Managed)))
            .then_with(|| a.branch.cmp(&b.branch))
            .then_with(|| a.path.cmp(&b.path))
    });
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worktree_status_parses_ahead_behind_and_dirty_count() {
        assert_eq!(
            parse_worktree_status("## main...origin/main [ahead 2, behind 1]\n M a.rs\n?? b.rs\n"),
            (2, Some(2), Some(1))
        );
        assert_eq!(parse_worktree_status("## main...origin/main\n"), (0, Some(0), Some(0)));
        assert_eq!(parse_worktree_status("## feat/local\n M x.ts\n"), (1, None, None));
        assert_eq!(parse_worktree_status("## feat/old...origin/feat/old [gone]\n"), (0, None, None));
    }

    #[tokio::test]
    async fn worktrees_and_refs_report_linked_holders_and_dirty_counts() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let main_dir = tmp.path().join("repo");
        let wt_dir = home.join("worktrees/wt-feat");
        std::fs::create_dir_all(&main_dir).unwrap();
        std::fs::create_dir_all(wt_dir.parent().unwrap()).unwrap();
        let run = |dir: &Path, args: &[&str]| {
            let out = std::process::Command::new("git")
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
        };
        run(&main_dir, &["init", "-q", "-b", "main"]);
        std::fs::write(main_dir.join("a.txt"), "v1\n").unwrap();
        run(&main_dir, &["add", "a.txt"]);
        run(&main_dir, &["commit", "-q", "-m", "init"]);
        run(&main_dir, &["worktree", "add", "-q", "-b", "feat/ui", wt_dir.to_str().unwrap()]);
        std::fs::write(wt_dir.join("dirty.txt"), "wip\n").unwrap();

        let list = worktrees(Some(&home), &wt_dir).await.unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].current);
        assert!(!list[0].main);
        assert_eq!(list[0].branch.as_deref(), Some("feat/ui"));
        assert_eq!(list[0].origin, GitWorktreeOrigin::Managed);
        assert_eq!(list[0].dirty_count, Some(1));
        assert!(!list[1].current);
        assert!(list[1].main);
        assert_eq!(list[1].branch.as_deref(), Some("main"));
        assert_eq!(list[1].origin, GitWorktreeOrigin::External);
        assert_eq!(list[1].dirty_count, Some(0));

        let r = refs(&wt_dir).await.unwrap();
        let main_branch = r.branches.iter().find(|b| b.name == "main").unwrap();
        assert!(main_branch.checked_out_elsewhere);
        assert_eq!(
            main_branch.checked_out_at.as_deref().map(|p| canonical_path(Path::new(p))),
            Some(canonical_path(&main_dir))
        );
    }
}
