//! Submodule reference-clone fallback and explicit clone-to-worktree migration.
use super::*;
use crate::repo::{self, Failure};

#[allow(clippy::too_many_arguments)]
pub(super) async fn clone_with_reference(
    home: &Path,
    store: &RepoStore,
    cache: &Path,
    key: &str,
    layout_key: &str,
    id: &str,
    group_id: &str,
    bot_id: &str,
    repo: &RepoSpec,
    target_branch: &str,
    target_commit: &str,
    dir: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Provisioned, WorktreeError> {
    // Hold a lease outside repo_lock while cloning with --reference --dissociate.
    let _lease = store.lease(key);
    let parent = dir.parent().expect("managed path has a parent");
    tokio::fs::create_dir_all(parent).await.map_err(|e| WorktreeError::Other(e.to_string()))?;

    let mut partial_os = dir.as_os_str().to_owned();
    partial_os.push(".partial");
    let partial = PathBuf::from(partial_os);
    let partial_str = partial.to_string_lossy().into_owned();
    let cache_str = cache.to_string_lossy().into_owned();

    let mut urls = repo::candidates(&repo.url, repo.protocol);
    if let Ok(origin) = git(cache, &["config", "--get", "remote.origin.url"]).await {
        let origin = origin.trim().to_string();
        if !origin.is_empty() && !urls.contains(&origin) {
            urls.push(origin);
        }
    }

    let mut first_err = None;
    let mut ok = false;
    for url in urls {
        if partial.exists() {
            let _ = tokio::fs::remove_dir_all(&partial).await;
        }
        let args = [
            "clone",
            "--reference",
            &cache_str,
            "--dissociate",
            "-q",
            "--no-checkout",
            "-c",
            "core.autocrlf=false",
            "--",
            &url,
            &partial_str,
        ];
        let res = tokio::select! {
            _ = cancelled(cancel) => {
                let _ = tokio::fs::remove_dir_all(&partial).await;
                return Err(WorktreeError::Cancelled);
            }
            res = repo::remote_git(parent, &args, None) => res,
        };
        match res {
            Ok(_) => {
                ok = true;
                break;
            }
            Err(f) if f.reason == RepoAccessReason::BranchMissing => {
                first_err = Some(f);
                break;
            }
            Err(f) => {
                first_err.get_or_insert(f);
            }
        }
    }
    if !ok {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(WorktreeError::Access(first_err.expect("urls is never empty")));
    }

    let checkout_res: Result<(), WorktreeError> = async {
        git(&partial, &["checkout", "-q", "-B", target_branch, target_commit])
            .await
            .map_err(WorktreeError::Other)?;
        let report = crate::workspace::submodule::checkout_submodules_strict(
            &partial,
            target_commit,
            None,
            true,
            cancel,
            &mut |_, _| {},
        )
        .await
        .map_err(WorktreeError::Other)?;
        if !report.is_ok() {
            let first = report.failures.first().map(|f| format!("{}: {}", f.path, f.reason)).unwrap_or_default();
            return Err(WorktreeError::Other(t!("子模块检出不完整（{n} 项失败）：{detail}", n = report.failures.len(), detail = first)));
        }
        let verify = crate::workspace::submodule::verify_tree_recursive(&partial, Some(target_branch), target_commit)
            .await
            .map_err(WorktreeError::Other)?;
        if !verify.is_ok() {
            let first = verify.failures.first().map(|f| format!("{}: {}", f.path, f.reason)).unwrap_or_default();
            return Err(WorktreeError::Other(t!("子模块检出不完整（{n} 项失败）：{detail}", n = verify.failures.len(), detail = first)));
        }
        Ok(())
    }
    .await;
    if let Err(err) = checkout_res {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(err);
    }

    if tokio::fs::try_exists(dir).await.unwrap_or(false) {
        tokio::fs::remove_dir_all(dir).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
    }
    tokio::fs::rename(&partial, dir).await.map_err(|e| WorktreeError::Other(e.to_string()))?;

    let record = WorktreeRecord {
        wt_id: id.to_string(),
        path: dir.to_path_buf(),
        group_id: group_id.to_string(),
        bot_id: bot_id.to_string(),
        repo_id: repo.id.clone(),
        cache_key: key.to_string(),
        assigned_branch: target_branch.to_string(),
        backing: Backing::Clone.as_str().to_string(),
        configured_work_branch: normalized_work_branch(repo),
        last_fingerprint: None,
    };
    let _ = save_record(home, layout_key, record);

    Ok(Provisioned {
        backing: Backing::Clone,
        branch: target_branch.to_string(),
        wt_id: id.to_string(),
        cache_key: key.to_string(),
    })
}

/// Switches a linked worktree to a newly configured `work_branch` in place when `repo.work_branch` changed from
/// `record.configured_work_branch`. Returns `Ok(false)` when unchanged or already on the target branch; returns a
/// clear error when the change cannot be applied safely (dirty worktree or checked out on another branch) so the


/// Explicitly migrates a clean, standalone managed git clone at `dir` into a linked worktree backed by `<home>/repos/`.
/// Refuses (fail-closed) when the clone has uncommitted edits, unpushed commits, stashes, unpushed local tags, or
/// submodules. Moves all ignored/excluded files & directories (`.env`, `node_modules`, `.gonggong/`, etc.) across on
/// the same filesystem and preserves the clone's current pushed feature branch when `work_branch` is unset.
#[allow(clippy::too_many_arguments)]
pub async fn migrate_clone_to_worktree(
    home: &Path,
    store: &RepoStore,
    group_id: &str,
    bot_id: &str,
    names: &WorkspaceNames,
    repo: &RepoSpec,
    dir: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Provisioned, WorktreeError> {
    if !git::supports_worktree().await {
        return Err(WorktreeError::Other(t!("当前系统 Git 版本不支持工作树（需要 Git 2.30+）").into()));
    }
    if git::is_linked_worktree(dir) {
        return Err(WorktreeError::Other(t!("该工作区已是工作树，无需迁移").into()));
    }
    if crate::workspace::is_clone_root(dir).await != Ok(true) {
        return Err(WorktreeError::Other(t!("当前目录不是独立的 Git 克隆，无法转为工作树").into()));
    }
    let local_head = crate::workspace::submodule::resolve_target_commit(dir, "HEAD")
        .await
        .map_err(WorktreeError::Other)?;
    match crate::workspace::submodule::inspect_commit(dir, &local_head).await.map_err(WorktreeError::Other)? {
        crate::workspace::submodule::TargetLayout::SingleRepo => {}
        crate::workspace::submodule::TargetLayout::Submodules(_) => {
            return Err(WorktreeError::Other(t!("包含子模块的仓库保持独立克隆，暂不支持转为工作树").into()));
        }
    }
    let dirty = !git(dir, &["status", "--porcelain"]).await?.trim().is_empty();
    if dirty {
        return Err(WorktreeError::Other(t!("工作区有未提交修改，请先提交或贮藏后再转为工作树").into()));
    }
    let cnt = git(dir, &["rev-list", "--count", "--branches", "--not", "--remotes"]).await?;
    let unpushed: u64 = cnt.trim().parse().map_err(|e| WorktreeError::Other(format!("git rev-list: {e}")))?;
    if unpushed > 0 {
        return Err(WorktreeError::Other(t!(
            "工作区有 {n} 个未推送提交，请先推送后再转为工作树",
            n = unpushed
        )));
    }
    if has_stash_ref(dir).await.map_err(WorktreeError::Other)? {
        return Err(WorktreeError::Other(t!("工作区存在未清理的贮藏记录，请先处理后再转为工作树").into()));
    }

    // Collect current branch and ignored/excluded paths before touching the directory (X-B2, X-M2).
    let prev_branch = git::branch(dir).await;
    let local_tags_raw = git(dir, &["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags/"]).await?;
    let ignored_bytes =
        git::git_bytes(dir, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]).await?;
    let ignored_paths: Vec<PathBuf> = ignored_bytes
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .filter_map(|s| std::str::from_utf8(s).ok())
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty() && *s != ".git" && !s.starts_with(".git/"))
        .map(PathBuf::from)
        .collect();

    let cache = ensure_cache(home, store, repo, cancel).await?;
    let key = cache_key(&repo.url);
    let layout_key = layout::key(group_id, bot_id, Some(&repo.id));
    let id = wt_id(&layout_key);

    // Refuse if local clone has any tag not present on the remote cache with the same OID (X-B2).
    if !local_tags_raw.trim().is_empty() {
        let cache_tags_raw =
            git(&cache, &["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags/"]).await?;
        let cache_tags: HashMap<&str, &str> =
            cache_tags_raw.lines().filter_map(|l| l.trim().split_once(' ')).collect();
        for line in local_tags_raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some((tag, oid)) = line.split_once(' ')
                && cache_tags.get(tag).copied() != Some(oid)
            {
                return Err(WorktreeError::Other(t!(
                    "工作区存在未推送的本地标签「{tag}」，请先推送或清理后再转为工作树",
                    tag = tag
                )));
            }
        }
    }

    if !remote_branch_exists(&cache, &repo.branch).await {
        return Err(WorktreeError::Access(Failure {
            reason: RepoAccessReason::BranchMissing,
            detail: t!("分支 {branch} 不存在", branch = repo.branch),
        }));
    }
    let remote_head = crate::workspace::submodule::resolve_target_commit(&cache, &format!("origin/{}", repo.branch))
        .await
        .map_err(WorktreeError::Other)?;
    match crate::workspace::submodule::inspect_commit(&cache, &remote_head)
        .await
        .map_err(WorktreeError::Other)?
    {
        crate::workspace::submodule::TargetLayout::SingleRepo => {}
        crate::workspace::submodule::TargetLayout::Submodules(_) => {
            return Err(WorktreeError::Other(t!("包含子模块的仓库保持独立克隆，暂不支持转为工作树").into()));
        }
    }

    let lock = store.repo_lock(&key);
    let _guard = tokio::select! {
        _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
        guard = lock.lock() => guard,
    };

    let mut mig_os = dir.as_os_str().to_owned();
    mig_os.push(".wt-migrate");
    let mig = PathBuf::from(mig_os);
    let mig_str = mig.to_string_lossy().into_owned();
    let dir_str = dir.to_string_lossy().into_owned();

    if let Ok(entries) = git::worktree_list(&cache).await {
        let mig_real = real_path(&mig);
        if entries.iter().any(|e| !e.bare && real_path(&e.path) == mig_real) {
            let _ = git(&cache, &["worktree", "remove", "--force", &mig_str]).await;
        }
    }
    if mig.exists() {
        let _ = tokio::fs::remove_dir_all(&mig).await;
    }

    // X-M2: When no fixed `work_branch` is configured and the clone was on a pushed non-base feature branch not held
    // by any sibling worktree, preserve that branch context in the new worktree.
    let preserved_plan = if normalized_work_branch(repo).is_none()
        && let Some(cur) = prev_branch.as_deref()
        && cur != repo.branch
        && remote_branch_exists(&cache, cur).await
    {
        let held = git::worktree_list(&cache)
            .await
            .unwrap_or_default()
            .into_iter()
            .any(|e| !e.bare && !e.prunable && e.branch.as_deref() == Some(cur));
        if !held {
            if local_branch_exists(&cache, cur).await {
                Some(BranchPlan { branch: cur.to_string(), create: false, track: false, start_point: None })
            } else {
                Some(BranchPlan {
                    branch: cur.to_string(),
                    create: true,
                    track: true,
                    start_point: Some(format!("origin/{cur}")),
                })
            }
        } else {
            None
        }
    } else {
        None
    };

    let plan = match preserved_plan {
        Some(p) => p,
        None => plan_branch(home, &cache, group_id, bot_id, names, repo, dir).await?,
    };
    let mut add_args: Vec<&str> = vec!["worktree", "add", "-q"];
    if plan.create {
        add_args.push("-b");
        add_args.push(&plan.branch);
        add_args.push(if plan.track { "--track" } else { "--no-track" });
        add_args.push(&mig_str);
        if let Some(start) = plan.start_point.as_deref() {
            add_args.push(start);
        }
    } else {
        add_args.push(&mig_str);
        add_args.push(&plan.branch);
    }
    if let Err(e) = git(&cache, &add_args).await {
        let _ = git(&cache, &["worktree", "remove", "--force", &mig_str]).await;
        let _ = tokio::fs::remove_dir_all(&mig).await;
        return Err(WorktreeError::Other(e));
    }

    let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let mut backup_os = dir.as_os_str().to_owned();
    backup_os.push(format!(".wt-backup.{ts}"));
    let backup = PathBuf::from(backup_os);
    if let Err(e) = tokio::fs::rename(dir, &backup).await {
        let _ = git(&cache, &["worktree", "remove", "--force", &mig_str]).await;
        let _ = tokio::fs::remove_dir_all(&mig).await;
        return Err(WorktreeError::Other(e.to_string()));
    }
    if let Err(e) = git(&cache, &["worktree", "move", &mig_str, &dir_str]).await {
        let _ = tokio::fs::rename(&backup, dir).await;
        let _ = git(&cache, &["worktree", "remove", "--force", &mig_str]).await;
        let _ = tokio::fs::remove_dir_all(&mig).await;
        return Err(WorktreeError::Other(e));
    }

    // Move all ignored/excluded files & dirs back from `backup` into the new worktree (same filesystem rename).
    let mut moved_ignored: Vec<PathBuf> = Vec::new();
    let mut move_err: Option<String> = None;
    for rel in &ignored_paths {
        let src = backup.join(rel);
        if !src.exists() {
            continue;
        }
        let dst = dir.join(rel);
        if dst.exists() {
            continue;
        }
        if let Some(parent) = dst.parent()
            && let Err(e) = std::fs::create_dir_all(parent)
        {
            move_err = Some(e.to_string());
            break;
        }
        if let Err(e) = std::fs::rename(&src, &dst) {
            move_err = Some(e.to_string());
            break;
        }
        moved_ignored.push(rel.clone());
    }
    if let Some(err) = move_err {
        for rel in moved_ignored.iter().rev() {
            let _ = std::fs::rename(dir.join(rel), backup.join(rel));
        }
        let _ = git(&cache, &["worktree", "remove", "--force", &dir_str]).await;
        let _ = tokio::fs::remove_dir_all(dir).await;
        let _ = tokio::fs::rename(&backup, dir).await;
        return Err(WorktreeError::Other(t!("迁移忽略文件失败，已回滚原工作区：{e}", e = err)));
    }

    let _ = std::fs::remove_file(cache.join(IDLE_MARKER));
    let fp = crate::local::cache_security_fingerprint(&cache);
    let record = WorktreeRecord {
        wt_id: id.clone(),
        path: dir.to_path_buf(),
        group_id: group_id.to_string(),
        bot_id: bot_id.to_string(),
        repo_id: repo.id.clone(),
        cache_key: key.clone(),
        assigned_branch: plan.branch.clone(),
        backing: Backing::Worktree.as_str().to_string(),
        configured_work_branch: normalized_work_branch(repo),
        last_fingerprint: Some(fp),
    };
    if let Err(e) = save_record(home, &layout_key, record) {
        // Keep backup intact on metadata failure so nothing is lost.
        return Err(WorktreeError::Other(e.to_string()));
    }
    let _ = tokio::fs::remove_dir_all(&backup).await;

    Ok(Provisioned { backing: Backing::Worktree, branch: plan.branch, wt_id: id, cache_key: key })
}

