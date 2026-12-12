//! Explicit owner-triggered linked worktree repair.
use super::*;

/// Repairs a broken linked worktree: runs `git worktree repair` if the bare cache is healthy, or runs explicit
/// owner-triggered bare-cache recovery and re-attaches `dir` in place without wiping uncommitted files.
pub async fn repair_worktree(
    home: &Path,
    store: &RepoStore,
    repo: &RepoSpec,
    dir: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), WorktreeError> {
    repair_worktree_with_siblings(home, store, repo, dir, cancel, || Ok(())).await
}

/// Like [`repair_worktree`], calling `hold_siblings` only right before Stage 2's cache swap (X2-M2).
pub async fn repair_worktree_with_siblings<G>(
    home: &Path,
    store: &RepoStore,
    repo: &RepoSpec,
    dir: &Path,
    cancel: &mut watch::Receiver<bool>,
    hold_siblings: impl FnOnce() -> Result<G, String>,
) -> Result<(), WorktreeError> {
    let key = cache_key(&repo.url);
    let cache = cache_dir(home, &repo.url);
    let dir_str = dir.to_string_lossy().into_owned();

    // Fast path: bare cache is still structurally healthy and `worktree repair` fixes the pointer.
    if verify_cache_structure(&cache).await.is_ok() {
        let lock = store.repo_lock(&key);
        let _guard = lock.lock().await;
        let _ = git(&cache, &["worktree", "repair", &dir_str]).await;
        if git(dir, &["rev-parse", "--show-toplevel"]).await.is_ok()
            && git(dir, &["rev-parse", "--verify", "HEAD^{commit}"]).await.is_ok()
        {
            let _ = std::fs::remove_file(cache.join(IDLE_MARKER));
            return Ok(());
        }
    }

    // Slow path: ensure or recover the bare cache (outside repo_lock) and re-attach `dir` preserving every dirty file.
    let cache = ensure_or_recover_cache_for_repair(home, store, repo, cancel, hold_siblings).await?;
    let lock = store.repo_lock(&key);
    let _guard = tokio::select! {
        _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
        guard = lock.lock() => guard,
    };

    // Cache recovery may already have repaired `dir` in place.
    if git(dir, &["rev-parse", "--show-toplevel"]).await.is_ok()
        && git(dir, &["rev-parse", "--verify", "HEAD^{commit}"]).await.is_ok()
    {
        let _ = std::fs::remove_file(cache.join(IDLE_MARKER));
        return Ok(());
    }

    // X-S1: Read `dir`'s old admin HEAD before removing its stale admin registration so detached HEAD commits
    // remain reachable and are re-attached when valid.
    let mut detached_oid: Option<String> = None;
    let dir_dot_git = real_path(&dir.join(".git"));
    let wts_dir = cache.join("worktrees");
    if wts_dir.is_dir()
        && let Ok(rd) = std::fs::read_dir(&wts_dir)
    {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir()
                && let Ok(gitdir) = std::fs::read_to_string(p.join("gitdir"))
                && real_path(Path::new(gitdir.trim())) == dir_dot_git
            {
                if let Ok(head_raw) = std::fs::read_to_string(p.join("HEAD")) {
                    let head_raw = head_raw.trim();
                    if !head_raw.is_empty()
                        && !head_raw.starts_with("ref:")
                        && git(&cache, &["rev-parse", "--verify", &format!("{head_raw}^{{commit}}")]).await.is_ok()
                    {
                        detached_oid = Some(head_raw.to_string());
                    }
                }
                let _ = std::fs::remove_dir_all(&p);
            }
        }
    }

    let record = lookup_by_path(home, dir).map(|(_, r)| r);
    let branch = record
        .as_ref()
        .map(|r| r.assigned_branch.clone())
        .or_else(|| repo.work_branch.clone())
        .unwrap_or_else(|| format!("gg/repaired-{}", sha256_16(&dir_str)));

    let mut tmp_os = dir.as_os_str().to_owned();
    tmp_os.push(".repair-tmp");
    let tmp = PathBuf::from(tmp_os);
    let tmp_str = tmp.to_string_lossy().into_owned();
    if let Ok(entries) = git::worktree_list(&cache).await {
        let tmp_real = real_path(&tmp);
        if entries.iter().any(|e| !e.bare && real_path(&e.path) == tmp_real) {
            let _ = git(&cache, &["worktree", "remove", "--force", &tmp_str]).await;
        }
    }
    if tmp.exists() {
        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }

    let base_ref = format!("origin/{}", repo.branch);
    let created = if let Some(oid) = detached_oid.as_deref() {
        git(&cache, &["worktree", "add", "-q", "--no-checkout", "--detach", &tmp_str, oid]).await
    } else if local_branch_exists(&cache, &branch).await {
        git(&cache, &["worktree", "add", "-q", "--no-checkout", &tmp_str, &branch]).await
    } else {
        git(&cache, &["worktree", "add", "-q", "--no-checkout", "-b", &branch, "--no-track", &tmp_str, &base_ref]).await
    };
    if let Err(e) = created {
        let _ = tokio::fs::remove_dir_all(&tmp).await;
        return Err(WorktreeError::Other(e));
    }

    // Populate index to HEAD without touching any working tree files, then transplant `.git` pointer onto `dir`.
    let transplant: Result<(), WorktreeError> = async {
        git(&tmp, &["read-tree", "HEAD"]).await?;
        let dot_git = tokio::fs::read(tmp.join(".git")).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
        tokio::fs::write(dir.join(".git"), dot_git).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
        tokio::fs::remove_dir_all(&tmp).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
        git(&cache, &["worktree", "repair", &dir_str]).await?;
        git(dir, &["rev-parse", "--show-toplevel"]).await?;
        Ok(())
    }
    .await;
    if let Err(e) = transplant {
        let _ = git(&cache, &["worktree", "remove", "--force", &tmp_str]).await;
        let _ = tokio::fs::remove_dir_all(&tmp).await;
        return Err(e);
    }

    let _ = std::fs::remove_file(cache.join(IDLE_MARKER));
    Ok(())
}

