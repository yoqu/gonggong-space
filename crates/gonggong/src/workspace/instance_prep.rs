use super::instance::{canon_or_lexical, emit_state, is_under_managed_roots};
use super::{Workspaces, cancelled, submodule, worktree};
use crate::protocol::*;
use crate::{git, proc, repo, t};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::sync::watch;

async fn run_git_env(
    dir: Option<&Path>,
    args: &[&str],
    allow_network: bool,
    cancel: &mut watch::Receiver<bool>,
) -> Result<String, String> {
    let mut cmd = proc::async_command("git");
    if let Some(d) = dir {
        cmd.arg("-C").arg(d);
    }
    if !allow_network {
        cmd.args(["-c", "protocol.allow=never", "-c", "protocol.file.allow=always"]);
    }
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_PARAMETERS", "'submodule.recurse=false'")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    let child = cmd.spawn().map_err(|e| t!("无法执行 git：{e}", e = e))?;
    let out = tokio::select! {
        _ = cancelled(cancel) => return Err(t!("已取消").into()),
        res = child.wait_with_output() => res.map_err(|e| t!("无法执行 git：{e}", e = e))?,
    };
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            match out.status.code() {
                Some(code) => t!("git 执行失败（退出码 {code}）", code = code),
                None => t!("git 执行被信号中断").into(),
            }
        } else {
            err
        })
    }
}

async fn is_partial_or_shallow(dir: &Path) -> bool {
    if git::git(dir, &["rev-parse", "--is-shallow-repository"]).await.is_ok_and(|s| s.trim() == "true") {
        return true;
    }
    git::git(dir, &["config", "--get", "remote.origin.promisor"])
        .await
        .is_ok_and(|s| s.trim().eq_ignore_ascii_case("true"))
}

async fn has_missing_objects(dir: &Path, commit: &str) -> bool {
    let Ok(out) = git::git(dir, &["rev-list", "-n", "1", "--missing=print", commit]).await else { return true };
    out.lines().any(|l| l.starts_with('?'))
}

async fn resolve_git_ref_to_oid(dir: &Path, base_ref: &str, prefer_remote: bool) -> Result<String, String> {
    let candidates = if prefer_remote {
        vec![
            format!("refs/remotes/origin/{base_ref}"),
            base_ref.to_string(),
            format!("refs/heads/{base_ref}"),
            format!("refs/tags/{base_ref}"),
        ]
    } else {
        vec![
            base_ref.to_string(),
            format!("refs/heads/{base_ref}"),
            format!("refs/remotes/origin/{base_ref}"),
            format!("refs/tags/{base_ref}"),
        ]
    };
    for candidate in candidates {
        if let Ok(oid) = submodule::resolve_target_commit(dir, &candidate).await {
            return Ok(oid);
        }
    }
    Err(t!("无法解析起点版本：{r}", r = base_ref).into())
}

fn dir_has_unexpected_files(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|rd| rd.flatten().next().is_some())
}

fn to_proto_failures(list: Vec<submodule::SubmoduleFailure>) -> Vec<WorkspaceSubmoduleFailure> {
    list.into_iter()
        .map(|f| WorkspaceSubmoduleFailure {
            path: f.path,
            expected_oid: f.expected_oid,
            actual_oid: f.actual_oid,
            reason: f.reason,
        })
        .collect()
}

impl Workspaces {
    fn fail_instance_prep(
        &self,
        workspace_id: &str,
        pair_key: &(String, String),
        cancel_requested: bool,
        request_id: Option<&str>,
        out: &crate::service::Outbox,
        code: &str,
        msg: String,
        verified: u32,
        total: u32,
        failures: Vec<WorkspaceSubmoduleFailure>,
    ) {
        let out_rec = {
            let mut g = self.instances.inner.lock().unwrap();
            if g.active_preps.get(pair_key).is_some_and(|(id, _)| id == workspace_id) {
                g.active_preps.remove(pair_key);
            }
            g.cancels.remove(workspace_id);
            let Some(r) = g.records.get_mut(workspace_id) else { return };
            if cancel_requested && r.state == WorkspaceInstancePhase::Attention && r.error_code.as_deref() == Some("cancelled") {
                return;
            }
            r.state = WorkspaceInstancePhase::Attention;
            r.revision += 1;
            r.verified_top = verified;
            r.total_top = total;
            r.failures = failures;
            r.error = Some(msg);
            r.error_code = Some(code.into());
            let cloned = r.clone();
            let _ = self.instances.save_locked(&g);
            cloned
        };
        emit_state(out, request_id.map(str::to_string), out_rec);
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn execute_instance_prep(
        &self,
        workspace_id: String,
        pair_key: (String, String),
        repo_spec: Option<RepoSpec>,
        local_path: Option<String>,
        new_branch: bool,
        allow_worktree: bool,
        allow_network: bool,
        force: bool,
        is_retry: bool,
        dest: PathBuf,
        request_id: Option<String>,
        out: &crate::service::Outbox,
        mut cancel: watch::Receiver<bool>,
    ) {
        let req_id_ref = request_id.as_deref();
        let fail = |was_cancelled: bool, code: &str, msg: String, v: u32, t_top: u32, f: Vec<WorkspaceSubmoduleFailure>| {
            self.fail_instance_prep(&workspace_id, &pair_key, was_cancelled, req_id_ref, out, code, msg, v, t_top, f);
        };

        let Some(cur) = self.instances.get(&workspace_id) else { return };
        let pinned_commit = cur.target_commit.clone();
        let base_ref = cur.base_ref.clone();
        let branch = cur.branch.clone();
        let source_kind = cur.source_kind;

        // 1. Resolve pinned target commit & choose backing (`worktree` vs standalone `clone`).
        let mut local_source_dir: Option<PathBuf> = None;
        let target_commit: String;
        let backing: WorkspaceBacking;
        let mut clone_urls: Vec<String> = vec![];
        let mut cache_ref: Option<PathBuf> = None;

        match source_kind {
            WorkspaceInstanceSourceKind::LocalPath => {
                let Some(ref lp) = local_path else {
                    return fail(false, "invalid", t!("本机来源需要指定目录路径").into(), 0, 0, vec![]);
                };
                let src = PathBuf::from(lp);
                if !src.is_dir() || !git::is_repo(&src) || is_under_managed_roots(&self.home, &src) {
                    return fail(false, "invalid_source", t!("所选本机目录不是可用的 Git 仓库").into(), 0, 0, vec![]);
                }
                if !is_retry && let Some(ref r) = repo_spec && !force {
                    let want = repo::normalize_remote(&r.url);
                    let matched = match git::git(&src, &["remote"]).await {
                        Ok(remotes) => {
                            let mut ok = false;
                            for rem in remotes.lines().map(str::trim).filter(|s| !s.is_empty()) {
                                if let Ok(u) = git::git(&src, &["remote", "get-url", rem]).await
                                    && repo::normalize_remote(u.trim()) == want
                                {
                                    ok = true;
                                    break;
                                }
                            }
                            ok
                        }
                        Err(_) => false,
                    };
                    if !matched {
                        return fail(false, "foreign_remote", t!("本地仓库的 remote 与群仓库不一致").into(), 0, 0, vec![]);
                    }
                }
                if !allow_network && is_partial_or_shallow(&src).await {
                    return fail(false, "offline_missing", t!("本机仓库为部分克隆且未允许联网补齐").into(), 0, 0, vec![]);
                }
                let oid = match pinned_commit {
                    Some(c) => c,
                    None => match resolve_git_ref_to_oid(&src, &base_ref, false).await {
                        Ok(c) => c,
                        Err(e) => return fail(false, "ref_not_found", e, 0, 0, vec![]),
                    },
                };
                if !allow_network && has_missing_objects(&src, &oid).await {
                    return fail(false, "offline_missing", t!("本机仓库缺少目标提交对象且未允许联网补齐").into(), 0, 0, vec![]);
                }
                target_commit = oid;
                backing = WorkspaceBacking::Clone;
                local_source_dir = Some(src);
            }
            WorkspaceInstanceSourceKind::GroupRepo => {
                let Some(ref r) = repo_spec else {
                    return fail(false, "invalid", t!("该群未绑定仓库").into(), 0, 0, vec![]);
                };
                let cache = if allow_network {
                    match worktree::ensure_cache(&self.home, &self.store, r, &mut cancel).await {
                        Ok(c) => c,
                        Err(worktree::WorktreeError::Cancelled) => {
                            return fail(*cancel.borrow(), "cancelled", t!("已取消").into(), 0, 0, vec![]);
                        }
                        Err(e) => return fail(*cancel.borrow(), "fetch_failed", e.to_string(), 0, 0, vec![]),
                    }
                } else {
                    let c = worktree::cache_dir(&self.home, &r.url);
                    if !c.is_dir() {
                        return fail(false, "network_required", t!("未启用联网，且本机无可用仓库缓存").into(), 0, 0, vec![]);
                    }
                    c
                };
                let oid = match pinned_commit {
                    Some(c) => c,
                    None => match resolve_git_ref_to_oid(&cache, &base_ref, true).await {
                        Ok(c) => c,
                        Err(e) => return fail(false, "ref_not_found", e, 0, 0, vec![]),
                    },
                };
                let layout = match submodule::inspect_commit(&cache, &oid).await {
                    Ok(l) => l,
                    Err(e) => return fail(false, "inspect_failed", e, 0, 0, vec![]),
                };
                let can_wt = matches!(layout, submodule::TargetLayout::SingleRepo)
                    && allow_worktree
                    && git::supports_worktree().await
                    && cur.backing != Some(WorkspaceBacking::Clone);
                backing = if can_wt { WorkspaceBacking::Worktree } else { WorkspaceBacking::Clone };
                target_commit = oid;
                cache_ref = Some(cache);
                clone_urls = repo::candidates(&r.url, r.protocol);
            }
        }

        if *cancel.borrow() {
            return fail(true, "cancelled", t!("已取消").into(), 0, 0, vec![]);
        }

        {
            let mut g = self.instances.inner.lock().unwrap();
            if let Some(r) = g.records.get_mut(&workspace_id) {
                r.target_commit = Some(target_commit.clone());
                r.backing = Some(backing);
                r.revision += 1;
                let _ = self.instances.save_locked(&g);
            }
        }

        if dest.exists() && !git::is_repo(&dest) && dir_has_unexpected_files(&dest) {
            return fail(false, "dir_conflict", t!("目标目录包含非 Git 文件，已保留现场").into(), 0, 0, vec![]);
        }

        if backing == WorkspaceBacking::Worktree {
            let Some(cache) = cache_ref.as_ref() else {
                return fail(false, "internal", t!("缺少共享缓存目录").into(), 0, 0, vec![]);
            };
            let lock = self.store.repo_lock(&worktree::cache_key(&repo_spec.as_ref().unwrap().url));
            let _repo_guard = lock.lock().await;
            if !git::is_repo(&dest) {
                if let Ok(entries) = git::worktree_list(cache).await {
                    let dest_real = canon_or_lexical(&dest);
                    if let Some(holder) = entries.into_iter().find(|e| {
                        !e.bare && !e.prunable && e.branch.as_deref() == Some(branch.as_str()) && canon_or_lexical(&e.path) != dest_real
                    }) {
                        return fail(
                            false,
                            "branch_in_use",
                            t!("分支 {branch} 已被其他工作区占用（{path}）", branch = &branch, path = holder.path.display()),
                            0,
                            0,
                            vec![],
                        );
                    }
                }
                if let Some(parent) = dest.parent()
                    && let Err(e) = std::fs::create_dir_all(parent)
                {
                    return fail(false, "io_error", t!("无法创建独立工作区目录：{e}", e = e), 0, 0, vec![]);
                }
                let dest_str = dest.to_string_lossy().into_owned();
                let branch_flag = if new_branch { "-b" } else { "-B" };
                let args = ["worktree", "add", branch_flag, &branch, &dest_str, &target_commit];
                if let Err(e) = run_git_env(Some(cache), &args, allow_network, &mut cancel).await {
                    let _ = std::fs::remove_dir(&dest);
                    let code = if e.to_ascii_lowercase().contains("already checked out")
                        || e.to_ascii_lowercase().contains("used by worktree")
                    {
                        "branch_in_use"
                    } else {
                        "checkout_failed"
                    };
                    return fail(*cancel.borrow(), code, e, 0, 0, vec![]);
                }
            }
            self.mark_verifying_and_emit(&workspace_id, &dest, out);
            match submodule::verify_tree_recursive(&dest, Some(&branch), &target_commit).await {
                Ok(rep) if rep.is_ok() => {
                    self.mark_ready_and_emit(&workspace_id, &pair_key, &dest, rep.verified_top, rep.total_top, request_id, out).await;
                }
                Ok(rep) => {
                    fail(
                        false,
                        "verify_failed",
                        t!("工作树状态校验未通过").into(),
                        rep.verified_top,
                        rep.total_top,
                        to_proto_failures(rep.failures),
                    );
                }
                Err(e) => fail(false, "verify_failed", e, 0, 0, vec![]),
            }
            return;
        }

        // Clone backing
        if !git::is_repo(&dest) {
            if let Some(parent) = dest.parent()
                && let Err(e) = std::fs::create_dir_all(parent)
            {
                return fail(false, "io_error", t!("无法创建独立工作区目录：{e}", e = e), 0, 0, vec![]);
            }
            let dest_str = dest.to_string_lossy().into_owned();
            if let Some(ref src) = local_source_dir {
                let file_url = format!("file://{}", src.display());
                let args = ["clone", "-q", "--no-checkout", "--dissociate", "--", &file_url, &dest_str];
                if let Err(e) = run_git_env(None, &args, false, &mut cancel).await {
                    let _ = std::fs::remove_dir_all(&dest);
                    return fail(*cancel.borrow(), "clone_failed", e, 0, 0, vec![]);
                }
                if let Ok(src_origin) = git::git(src, &["remote", "get-url", "origin"]).await {
                    let orig = src_origin.trim();
                    if !orig.is_empty() {
                        let _ = git::git(&dest, &["remote", "set-url", "origin", orig]).await;
                    }
                }
            } else {
                let mut cloned_ok = false;
                let mut last_err = String::new();
                for url in &clone_urls {
                    let mut args = vec!["clone", "-q", "--no-checkout", "--dissociate"];
                    let ref_str = cache_ref.as_ref().map(|c| c.to_string_lossy().into_owned());
                    if let Some(ref c) = ref_str {
                        args.push("--reference-if-able");
                        args.push(c);
                    }
                    args.push("--");
                    args.push(url);
                    args.push(&dest_str);
                    match run_git_env(None, &args, allow_network, &mut cancel).await {
                        Ok(_) => {
                            cloned_ok = true;
                            break;
                        }
                        Err(e) => {
                            let _ = std::fs::remove_dir_all(&dest);
                            last_err = e;
                            if *cancel.borrow() {
                                return fail(true, "cancelled", t!("已取消").into(), 0, 0, vec![]);
                            }
                        }
                    }
                }
                if !cloned_ok {
                    return fail(*cancel.borrow(), "clone_failed", last_err, 0, 0, vec![]);
                }
            }
            if let Err(e) = run_git_env(Some(&dest), &["checkout", "-q", "-B", &branch, &target_commit], allow_network, &mut cancel).await {
                return fail(*cancel.borrow(), "checkout_failed", e, 0, 0, vec![]);
            }
        } else if git::head(&dest).await.as_deref() != Some(target_commit.as_str()) {
            return fail(false, "head_mismatch", t!("工作区提交与原固定版本不一致，已保留现场").into(), 0, 0, vec![]);
        }

        self.mark_verifying_and_emit(&workspace_id, &dest, out);

        let mut on_progress = |done: u32, total: u32| {
            let mut g = self.instances.inner.lock().unwrap();
            if let Some(r) = g.records.get_mut(&workspace_id) {
                if r.state == WorkspaceInstancePhase::Attention && r.error_code.as_deref() == Some("cancelled") {
                    return;
                }
                r.verified_top = done;
                r.total_top = total;
                r.revision += 1;
                let cloned = r.clone();
                drop(g);
                emit_state(out, None, cloned);
            }
        };

        let report = match submodule::checkout_submodules_strict(
            &dest,
            &target_commit,
            local_source_dir.as_deref(),
            allow_network,
            &mut cancel,
            &mut on_progress,
        )
        .await
        {
            Ok(rep) => rep,
            Err(e) => {
                let cancelled_now = *cancel.borrow();
                let code = if cancelled_now { "cancelled" } else { "submodule_failed" };
                return fail(cancelled_now, code, e, 0, 0, vec![]);
            }
        };

        if *cancel.borrow() {
            return fail(true, "cancelled", t!("已取消").into(), report.verified_top, report.total_top, to_proto_failures(report.failures));
        }

        if !report.is_ok() {
            let msg = t!("{ok}/{total} 已校验 · 待处理", ok = report.verified_top, total = report.total_top);
            let code = if !allow_network { "offline_missing" } else { "submodule_incomplete" };
            return fail(false, code, msg, report.verified_top, report.total_top, to_proto_failures(report.failures));
        }

        match submodule::verify_tree_recursive(&dest, Some(&branch), &target_commit).await {
            Ok(v) if v.is_ok() => {
                self.mark_ready_and_emit(&workspace_id, &pair_key, &dest, v.verified_top, v.total_top, request_id, out).await;
            }
            Ok(v) => {
                fail(
                    false,
                    "submodule_incomplete",
                    t!("{ok}/{total} 已校验 · 待处理", ok = v.verified_top, total = v.total_top),
                    v.verified_top,
                    v.total_top,
                    to_proto_failures(v.failures),
                );
            }
            Err(e) => fail(false, "verify_failed", e, report.verified_top, report.total_top, vec![]),
        }
    }

    fn mark_verifying_and_emit(&self, workspace_id: &str, dest: &Path, out: &crate::service::Outbox) {
        let mut g = self.instances.inner.lock().unwrap();
        if let Some(r) = g.records.get_mut(workspace_id) {
            if r.state == WorkspaceInstancePhase::Attention && r.error_code.as_deref() == Some("cancelled") {
                return;
            }
            r.path = Some(dest.to_string_lossy().into_owned());
            r.state = WorkspaceInstancePhase::Verifying;
            r.revision += 1;
            let cloned = r.clone();
            let _ = self.instances.save_locked(&g);
            drop(g);
            emit_state(out, None, cloned);
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn mark_ready_and_emit(
        &self,
        workspace_id: &str,
        pair_key: &(String, String),
        dest: &Path,
        verified_top: u32,
        total_top: u32,
        request_id: Option<String>,
        out: &crate::service::Outbox,
    ) {
        let git_status = git::status(dest, &[], WorkspaceKind::Managed).await.ok();
        let out_rec = {
            let mut g = self.instances.inner.lock().unwrap();
            if g.active_preps.get(pair_key).is_some_and(|(id, _)| id == workspace_id) {
                g.active_preps.remove(pair_key);
            }
            g.cancels.remove(workspace_id);
            let Some(r) = g.records.get_mut(workspace_id) else { return };
            if r.state == WorkspaceInstancePhase::Attention && r.error_code.as_deref() == Some("cancelled") {
                return;
            }
            r.state = WorkspaceInstancePhase::Ready;
            r.revision += 1;
            r.verified_top = verified_top;
            r.total_top = total_top;
            r.failures.clear();
            r.git = git_status;
            r.error = None;
            r.error_code = None;
            let cloned = r.clone();
            let _ = self.instances.save_locked(&g);
            cloned
        };
        emit_state(out, request_id, out_rec);
    }
}
