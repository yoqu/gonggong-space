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

/// Saves `LastFatal` only if the current binding on disk still belongs to `bound_token_hash` (or is absent).
/// Must be called after `daemon.lock` is released so global lock order stays `bind.lock -> daemon.lock`.
pub fn record_fatal_if_current(home: &Path, bound_token_hash: &str, record: &crate::config::LastFatal) {
    let Ok(_bind) = crate::config::bind_lock(home) else {
        return;
    };
    let current = match crate::config::Config::load_from(home) {
        Ok(Some(cfg)) => crate::config::token_hash(&cfg.token) == bound_token_hash,
        Ok(None) => true,
        Err(e) => {
            tracing::warn!("skipping last-fatal write because config.json could not be parsed: {e:#}");
            false
        }
    };
    if current && let Err(e) = record.save(home) {
        tracing::warn!("cannot save last-fatal.json: {e:#}");
    }
}

/// Handles server `Revoked` after releasing `daemon.lock`: preserves data if a newer login superseded this
/// daemon's token or `config.json` is unreadable, and defers directory wipe if stragglers remain or lock is busy.
pub fn finalize_revocation(
    home: &Path,
    revoked_token_hash: &str,
    clean_shutdown: bool,
    message: &str,
    server: &str,
    version: &str,
    at_ms: u64,
) -> Vec<PathBuf> {
    let Ok(_bind) = crate::config::bind_lock(home) else {
        tracing::warn!("cannot acquire bind.lock during revocation cleanup; preserving home");
        return Vec::new();
    };
    match crate::config::Config::load_from(home) {
        Ok(Some(cfg)) if crate::config::token_hash(&cfg.token) != revoked_token_hash => {
            tracing::info!("preserving superseded binding and workspaces after stale daemon revocation");
            if let Ok(Some(intent)) = crate::supervisor::UnbindIntent::load(home)
                && intent.target_token_hash.as_deref() == Some(revoked_token_hash)
            {
                crate::supervisor::UnbindIntent::clear(home);
            }
            return Vec::new();
        }
        Err(e) => {
            tracing::warn!("preserving home after revocation because config.json could not be parsed: {e:#}");
            return Vec::new();
        }
        Ok(Some(_)) | Ok(None) => {}
    }

    if let Ok(Some(intent)) = crate::supervisor::UnbindIntent::load(home)
        && intent.target_token_hash.is_some()
        && intent.target_token_hash.as_deref() != Some(revoked_token_hash)
    {
        tracing::info!("preserving home after revocation due to unbind-intent for another binding");
        return Vec::new();
    }

    let lock = if clean_shutdown { crate::lock::Lock::acquire(home).ok() } else { None };
    let wiped = if let Some(_daemon_lock) = lock {
        let wiped = wipe(home);
        crate::supervisor::UnbindIntent::clear(home);
        wiped
    } else {
        let _ = crate::config::Config::remove_if_token_matches(home, revoked_token_hash);
        if let Err(e) =
            crate::supervisor::UnbindIntent::write_for_token(home, true, Some(revoked_token_hash.to_string()))
        {
            tracing::warn!("cannot persist deferred unbind-intent after revocation: {e:#}");
        }
        Vec::new()
    };

    let record = crate::config::LastFatal {
        reason: crate::protocol::RejectReason::Revoked,
        message: message.to_string(),
        server: server.to_string(),
        version: version.to_string(),
        at_ms,
        wiped: wiped.iter().map(|p| p.display().to_string()).collect(),
    };
    if let Err(e) = record.save(home) {
        tracing::warn!("cannot save last-fatal.json: {e:#}");
    }
    wiped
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

    #[test]
    fn finalize_revocation_preserves_corrupt_config_and_defers_unclean_shutdown() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        let ws = h.join("workspaces/g1/b1");
        fs::create_dir_all(&ws).unwrap();
        fs::write(ws.join("keep.txt"), "data").unwrap();

        // Corrupt config.json must fail closed and preserve data.
        fs::write(h.join("config.json"), "{corrupt").unwrap();
        let wiped = finalize_revocation(h, "hash-a", true, "revoked", "https://gg.example", "0.1.0", 1);
        assert!(wiped.is_empty());
        assert!(ws.join("keep.txt").exists());
        assert!(crate::config::LastFatal::load(h).unwrap().is_none());

        // Valid matching config with unclean shutdown removes config and defers wipe via UnbindIntent.
        let cfg = crate::config::Config {
            server: "https://gg.example".into(),
            token: "mt_a".into(),
            machine_id: "m1".into(),
            owner_name: "Tester".into(),
            tls_trust: None,
        };
        cfg.save_to(h).unwrap();
        let hash_a = crate::config::token_hash(&cfg.token);
        let wiped = finalize_revocation(h, &hash_a, false, "revoked", "https://gg.example", "0.1.0", 2);
        assert!(wiped.is_empty());
        assert!(ws.join("keep.txt").exists(), "unclean shutdown must defer wipe");
        assert!(crate::config::Config::load_from(h).unwrap().is_none(), "credentials must still be cleared");
        assert_eq!(
            crate::supervisor::UnbindIntent::load(h).unwrap().and_then(|i| i.target_token_hash).as_deref(),
            Some(hash_a.as_str())
        );

        // Clean sweep afterwards completes deferred wipe.
        crate::supervisor::UnbindIntent::sweep_if_unbound(h);
        assert!(!ws.join("keep.txt").exists());
        assert!(!crate::supervisor::UnbindIntent::exists(h));
    }
}
