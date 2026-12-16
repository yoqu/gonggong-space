//! Spec §9 账号停用: once the server revokes this machine, drop what the team handed it (best effort, not a guarantee).

use std::path::{Path, PathBuf};

/// Removes every managed workspace (in `<home>/workspaces` and the named layout's root) and the saved machine token,
/// returning what was removed. /cd directories live elsewhere and symlinks are removed, never followed;
/// `<home>/backups` is kept.
pub fn wipe(home: &Path) -> Vec<PathBuf> {
    let entries = [home.join("workspaces"), crate::layout::root(home)]
        .into_iter()
        .flat_map(|root| std::fs::read_dir(root).into_iter().flatten().flatten());
    let mut removed: Vec<PathBuf> = entries.map(|e| e.path()).filter(|p| remove(p)).collect();
    crate::layout::clear(home);
    let repos = crate::workspace::worktree::repos_root(home);
    if remove(&repos) {
        removed.push(repos);
    }
    let worktrees = crate::workspace::worktree::records_path(home);
    if std::fs::remove_file(&worktrees).is_ok() {
        removed.push(worktrees);
    }
    let local_wt = home.join("local-wt");
    let local_wt_commondirs = collect_local_wt_commondirs(&local_wt);
    for dir in [
        crate::workspace::instance::isolated_root(home),
        local_wt.clone(),
        home.join("worktrees"),
    ] {
        if remove(&dir) {
            removed.push(dir);
        }
    }
    for common_dir in local_wt_commondirs {
        if common_dir.is_dir() {
            let _ = std::process::Command::new("git")
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GIT_OPTIONAL_LOCKS", "0")
                .arg("--git-dir")
                .arg(&common_dir)
                .args(["worktree", "prune"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    let instances = crate::workspace::instance::instances_file(home);
    if std::fs::remove_file(&instances).is_ok() {
        removed.push(instances);
    }
    let config = home.join("config.json");
    if std::fs::remove_file(&config).is_ok() {
        removed.push(config);
    }
    removed
}

fn collect_local_wt_commondirs(local_wt: &Path) -> std::collections::BTreeSet<PathBuf> {
    let mut dirs = std::collections::BTreeSet::new();
    let Ok(buckets) = std::fs::read_dir(local_wt) else {
        return dirs;
    };
    for bucket in buckets.flatten() {
        if !bucket.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let bpath = bucket.path();
        if let Some(common) = crate::git::resolve_common_dir(&bpath)
            && !common.starts_with(local_wt)
        {
            dirs.insert(common);
        }
        if let Ok(wts) = std::fs::read_dir(&bpath) {
            for wt in wts.flatten() {
                if !wt.file_type().is_ok_and(|t| t.is_dir()) {
                    continue;
                }
                if let Some(common) = crate::git::resolve_common_dir(&wt.path())
                    && !common.starts_with(local_wt)
                {
                    dirs.insert(common);
                }
            }
        }
    }
    dirs
}

fn remove(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path).is_ok(),
        Ok(_) => std::fs::remove_file(path).is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn wipes_managed_workspaces_and_the_token_but_not_cd_dirs_or_backups() {
        let home = tempfile::tempdir().unwrap();
        let cd = tempfile::tempdir().unwrap();
        let h = home.path();
        let managed = h.join("workspaces/g1/b1/_empty");
        fs::create_dir_all(&managed).unwrap();
        fs::write(managed.join("keep.txt"), "x").unwrap();
        fs::create_dir_all(h.join("workspaces/g2/b1/repo/.git")).unwrap();
        let names = crate::protocol::WorkspaceNames { group: "支付组".into(), bot: "小码".into() };
        let named = crate::layout::assign(h, "g3/b1/r1", &names, "pay-server").unwrap();
        fs::create_dir_all(named.join(".git")).unwrap();
        fs::create_dir_all(h.join("backups/g1")).unwrap();
        fs::write(h.join("backups/g1/old.patch"), "x").unwrap();
        fs::write(h.join("config.json"), "{}").unwrap();
        fs::write(cd.path().join("mine.go"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(cd.path(), h.join("workspaces/cd-link")).unwrap();

        let mut removed = wipe(h);
        removed.sort();
        let mut expected =
            vec![h.join("config.json"), h.join("workspaces/g1"), h.join("workspaces/g2"), h.join("named/支付组")];
        #[cfg(unix)]
        expected.push(h.join("workspaces/cd-link"));
        expected.sort();
        assert_eq!(removed, expected);
        assert!(fs::read_dir(h.join("workspaces")).unwrap().next().is_none());
        assert!(fs::read_dir(h.join("named")).unwrap().next().is_none());
        assert!(crate::layout::read(h).is_empty(), "the record goes too");
        assert!(h.join("backups/g1/old.patch").exists());
        assert!(cd.path().join("mine.go").exists());
    }

    #[test]
    fn a_machine_without_workspaces_or_token_removes_nothing() {
        let home = tempfile::tempdir().unwrap();
        assert!(wipe(home.path()).is_empty());
    }

    #[test]
    fn wipes_local_wt_and_prunes_parent_repo_worktree_registry() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let repo = root.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        let run = |dir: &Path, args: &[&str]| {
            let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).to_string()
        };
        run(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join("README.md"), "hi\n").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);

        let wt = home.join("local-wt/repo1/wt1");
        fs::create_dir_all(wt.parent().unwrap()).unwrap();
        run(&repo, &["worktree", "add", "-q", "-b", "feat/wt1", &wt.to_string_lossy()]);
        assert!(run(&repo, &["worktree", "list", "--porcelain"]).contains("feat/wt1"));

        wipe(&home);
        assert!(!home.join("local-wt").exists());
        let list_after = run(&repo, &["worktree", "list", "--porcelain"]);
        assert!(!list_after.contains("feat/wt1"), "stale worktree entry left behind:\n{list_after}");
    }
}
