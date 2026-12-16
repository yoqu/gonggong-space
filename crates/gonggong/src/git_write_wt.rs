//! Linked-worktree branch & OID-based stash isolation helpers for `git_write`.
use super::*;

impl Writer<'_> {
    pub(super) fn daemon_wt_id(&self) -> Option<String> {
        worktree::resolve_wt_id(self.home, self.dir)
    }

    pub(super) async fn acquire_repo_lock(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        let (home, store) = (self.home?, self.store?);
        worktree::repo_lock_for_dir(home, store, self.dir).await
    }

    /// Resolves `stash@{n}` (verifying `expect` if given) to its full immutable OID in a single read under `repo_lock`.
    pub(super) async fn resolve_stash_oid(&self, n: u32, expect: Option<&str>) -> Result<(usize, String), Failed> {
        let entries = list_stashes_raw(self.dir).await?;
        let Some((oid, _)) = entries.get(n as usize) else {
            return Err(t!("贮藏列表已变化，请刷新后重试").into());
        };
        if let Some(expect) = expect
            && (expect.is_empty() || !oid_matches(oid, expect))
        {
            return Err(t!("贮藏列表已变化，请刷新后重试").into());
        }
        Ok((n as usize, oid.clone()))
    }

    pub(super) async fn is_base_branch(&self, name: &str) -> bool {
        if let Some(base) = self.base_branch {
            return base == name;
        }
        git(self.dir, &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"])
            .await
            .ok()
            .and_then(|s| s.trim().strip_prefix("origin/").map(String::from))
            .is_some_and(|b| b == name)
    }

    pub(super) async fn drop_stash_by_oid(&self, target_oid: &str, ignore_missing: bool) -> Result<String, Failed> {
        let _lock = self.acquire_repo_lock().await;
        let entries = list_stashes_raw(self.dir).await?;
        let Some((idx, _)) = entries.iter().enumerate().find(|(_, (oid, _))| oid_matches(oid, target_oid)) else {
            return if ignore_missing { Ok(String::new()) } else { Err(t!("贮藏列表已变化，请刷新后重试").into()) };
        };
        drop_stash_expecting_oid_in(self, idx, target_oid).await
    }

    /// `args` after the identity.

    pub(super) async fn branch_rename(&self, branch: &str, name: &str) -> Result<String, Failed> {
        let (branch, name) = (arg(branch)?, new_name(self.dir, name).await?);
        if self.daemon_wt_id().is_some()
            && let Ok(entries) = git::worktree_list(self.dir).await
        {
            let self_real = self.dir.canonicalize().unwrap_or_else(|_| self.dir.to_path_buf());
            if let Some(holder) = entries.into_iter().find(|e| {
                !e.bare
                    && !e.prunable
                    && e.branch.as_deref() == Some(branch)
                    && e.path.canonicalize().unwrap_or_else(|_| e.path.clone()) != self_real
            }) {
                return Err(Failed {
                    error: t!(
                        "分支 {branch} 已被其他工作区占用（{path}）",
                        branch = branch,
                        path = holder.path.display()
                    ),
                    detail: Some(Box::new(GitActionDetail {
                        code: Some(GitActionCode::BranchInUseByWorktree),
                        ..GitActionDetail::default()
                    })),
                });
            }
        }
        self.run(&["branch", "-m", branch, name]).await?;
        Ok(format!("{branch} → {name}"))
    }

    /// A local branch (`force` even when unmerged), or a remote-tracking `origin/x`: x deleted on that remote.
    pub(super) async fn branch_delete(&self, branch: &str, force: bool) -> Result<String, Failed> {
        let dir = self.dir;
        let branch = arg(branch)?;
        if has_ref(dir, &format!("refs/heads/{branch}")).await {
            let out = self.run(&["branch", if force { "-D" } else { "-d" }, branch]).await?;
            return Ok(out.lines().next().unwrap_or_default().trim().to_string());
        }
        if !has_ref(dir, &format!("refs/remotes/{branch}")).await {
            return Err(t!("分支不存在：{branch}", branch = branch).into());
        }
        let (remote, name) = remote_of(dir, branch).await?;
        let full = format!("refs/heads/{name}");
        let deleted = push_refs(dir, &["push", "--porcelain", remote, "--delete", &full], remote).await?;
        Ok(format!("{branch} {}", deleted.first().map_or("", |(_, s)| s.as_str())))
    }

    /// `branch` into the current one, `mode` default | no-ff | ff-only | squash; changes stashed around a merge that
    /// commits.

    pub(super) async fn stash(&self, message: Option<&str>, untracked: bool, paths: Option<&[String]>) -> Result<String, Failed> {
        let dir = self.dir;
        let wt_id = self.daemon_wt_id();
        let _lock = if wt_id.is_some() { self.acquire_repo_lock().await } else { None };
        let tagged = wt_id.as_deref().map(|id| match message.filter(|m| !m.trim().is_empty()) {
            Some(m) => format!("[gg:{id}] {m}"),
            None => format!("[gg:{id}] WIP"),
        });
        let mut args = vec!["stash", "push"];
        if untracked {
            args.push("-u");
        }
        if let Some(m) = tagged.as_deref() {
            args.extend(["-m", m]);
        } else if let Some(m) = message.filter(|m| !m.trim().is_empty()) {
            args.extend(["-m", m]);
        }
        let before = stash_top(dir).await;
        let out = match paths {
            None => {
                let spec = git::everything(dir).await;
                args.push("--");
                args.extend(spec.iter().map(String::as_str));
                self.run(&args).await?
            }
            Some(paths) => {
                let picked = picked(paths)?;
                if picked.is_empty() {
                    return Err(t!("没有可贮藏的改动").into());
                }
                args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
                self.run_input(&[&["--literal-pathspecs"][..], &args].concat(), Some(&nul_list(&picked))).await?
            }
        };
        // git says "No local changes to save" and succeeds.
        if out.contains("No local changes to save") || (wt_id.is_none() && stash_top(dir).await == before) {
            return Err(t!("没有可贮藏的改动").into());
        }
        Ok(git(dir, &["stash", "list", "-1", "--format=%gd: %gs"]).await?.trim().to_string())
    }

    /// Applies `stash@{n}`, dropped when `pop`, `index` reinstating the index; with `branch`: as that new branch, made
    /// where the stash was. On daemon worktrees, resolves `expect`/index to an immutable OID once under `repo_lock`.
    pub(super) async fn unstash(
        &self,
        n: u32,
        pop: bool,
        index: bool,
        branch: Option<&str>,
        expect: Option<&str>,
    ) -> Result<String, Failed> {
        let stash = format!("stash@{{{n}}}");
        if self.daemon_wt_id().is_some() {
            let oid = {
                let _lock = self.acquire_repo_lock().await;
                self.resolve_stash_oid(n, expect).await?.1
            };
            if let Some(b) = branch {
                self.merging(&["stash", "branch", new_name(self.dir, b).await?, &oid]).await?;
                let _ = self.drop_stash_by_oid(&oid, true).await;
                return Ok(head_line(self.dir).await?);
            }
            let mut args = vec!["stash", "apply"];
            if index {
                args.push("--index");
            }
            args.push(&oid);
            self.merging(&args).await?;
            if pop {
                let _ = self.drop_stash_by_oid(&oid, true).await;
            }
            return Ok(if pop { t!("已弹出 {stash}", stash = stash) } else { t!("已应用 {stash}", stash = stash) });
        }
        if let Some(b) = branch {
            self.merging(&["stash", "branch", new_name(self.dir, b).await?, &stash]).await?;
            return Ok(head_line(self.dir).await?);
        }
        let mut args = vec!["stash", if pop { "pop" } else { "apply" }];
        if index {
            args.push("--index");
        }
        args.push(&stash);
        self.merging(&args).await?;
        Ok(if pop { t!("已弹出 {stash}", stash = stash) } else { t!("已应用 {stash}", stash = stash) })
    }

    /// `stash@{n}`, or every stash belonging to this workspace.
    pub(super) async fn stash_drop(&self, n: Option<u32>, expect: Option<&str>) -> Result<String, Failed> {
        if let Some(wt_id) = self.daemon_wt_id() {
            let _lock = self.acquire_repo_lock().await;
            match n {
                Some(n) => {
                    let (idx, oid) = self.resolve_stash_oid(n, expect).await?;
                    return drop_stash_expecting_oid_in(self, idx, &oid).await;
                }
                None => {
                    // Never run raw `git stash clear` on a daemon worktree: only drop stashes owned by this worktree
                    // or untagged entries on its current branch (NEVER untagged `(no branch)` stashes).
                    let cur_branch = git::branch(self.dir).await;
                    let entries = list_stashes_raw(self.dir).await?;
                    let targets: Vec<(usize, String)> = entries
                        .into_iter()
                        .enumerate()
                        .filter(|(_, (_, subj))| {
                            git_ops::stash_matches_worktree(subj, &wt_id, cur_branch.as_deref(), false)
                        })
                        .map(|(i, (oid, _))| (i, oid))
                        .collect();
                    for (idx, oid) in targets.into_iter().rev() {
                        drop_stash_expecting_oid_in(self, idx, &oid).await?;
                    }
                    return Ok(t!("已清空贮藏").into());
                }
            }
        }
        match n {
            Some(n) => {
                let out = self.run(&["stash", "drop", &format!("stash@{{{n}}}")]).await?;
                Ok(out.lines().next().unwrap_or_default().trim().to_string())
            }
            None => {
                self.run(&["stash", "clear"]).await?;
                Ok(t!("已清空贮藏").into())
            }
        }
    }

    /// Creates a new linked worktree under daemon-managed storage (`<home>/worktrees/<cacheKey>/...` or
    /// `<home>/local-wt/<repo>-<hash>/...`) and returns its path in `detail.worktree_path`.
    pub(super) async fn worktree_add(
        &self,
        branch: Option<&str>,
        from: Option<&str>,
        new_branch: bool,
        detach: bool,
    ) -> Result<Done, Failed> {
        let _lock = self.acquire_repo_lock().await;
        let from = match from {
            Some(f) if !f.is_empty() => Some(arg(f)?),
            _ => None,
        };
        if !detach {
            let b = need(branch, t!("分支名称"))?;
            if new_branch {
                new_name(self.dir, b).await?;
            } else {
                arg(b)?;
            }
        }
        let target_rev = if detach || new_branch { from.unwrap_or("HEAD") } else { need(branch, t!("分支名称"))? };
        let target_commit = crate::workspace::submodule::resolve_target_commit(self.dir, target_rev)
            .await
            .map_err(Failed::from)?;
        match crate::workspace::submodule::inspect_commit(self.dir, &target_commit).await {
            Ok(crate::workspace::submodule::TargetLayout::SingleRepo) => {}
            Ok(crate::workspace::submodule::TargetLayout::Submodules(_)) => {
                return Err(t!("目标版本包含子模块，请使用「新建独立工作区」").into());
            }
            Err(e) => return Err(e.into()),
        }
        let dest = worktree_dest(self.home, self.dir, branch, from)?;
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| t!("无法创建工作树目录：{e}", e = e))?;
        }
        let dest_str = dest.to_string_lossy().into_owned();
        let mut args = vec!["worktree", "add"];
        if detach {
            args.push("--detach");
            args.push(&dest_str);
            if let Some(start) = from {
                args.push(start);
            }
        } else if new_branch {
            let b = need(branch, t!("分支名称"))?;
            args.extend(["-b", b, &dest_str]);
            if let Some(start) = from {
                args.push(start);
            }
        } else {
            let b = need(branch, t!("分支名称"))?;
            args.extend([&dest_str, b]);
        }
        if let Err(err) = self.run(&args).await {
            let _ = std::fs::remove_dir(&dest);
            return Err(err);
        }
        Ok(Done {
            output: t!("已创建工作树：{path}", path = dest_str),
            detail: Some(GitActionDetail { worktree_path: Some(dest_str), ..GitActionDetail::default() }),
        })
    }

    /// Removes a linked worktree belonging to this repo, refusing main/current/locked worktrees and dirty/unpushed
    /// ones unless `force` is explicitly set.
    pub(super) async fn worktree_remove(&self, target: &str, force: bool) -> Result<String, Failed> {
        let _lock = self.acquire_repo_lock().await;
        if let Some(home) = self.home
            && crate::workspace::instance::is_protected_instance_path(home, Path::new(target))
        {
            return Err(t!("独立工作区受保护，请在群内「工作区」面板管理或移除记录").into());
        }
        let entries = git::worktree_list(self.dir).await?;
        let target_real = canon_or_lexical(Path::new(target));
        let self_real = canon_or_lexical(self.dir);
        let Some(entry) = entries.into_iter().find(|e| canon_or_lexical(&e.path) == target_real) else {
            return Err(t!("找不到目标工作树：{path}", path = target).into());
        };
        if entry.bare || (!entry.prunable && entry.path.join(".git").is_dir()) {
            return Err(t!("不能移除主工作树").into());
        }
        if target_real == self_real {
            return Err(t!("不能移除当前工作树").into());
        }
        if entry.locked {
            return Err(t!("该工作树已锁定，请先在本机解锁").into());
        }
        if !force && !entry.prunable && entry.path.is_dir() {
            let (dirty, unpushed, _, _) = git_ops::worktree_counts(&entry.path).await;
            if dirty.unwrap_or(0) > 0 || unpushed.unwrap_or(0) > 0 {
                return Err(t!("工作树有未提交或未推送改动，确认后可强制移除").into());
            }
        }
        let path_str = entry.path.to_string_lossy().into_owned();
        if entry.prunable && !entry.path.exists() {
            self.run(&["worktree", "prune"]).await?;
        } else if force {
            self.run(&["worktree", "remove", "--force", &path_str]).await?;
        } else {
            self.run(&["worktree", "remove", &path_str]).await?;
        }
        if let Some(h) = self.home {
            let _ = worktree::forget_record_by_path(h, &entry.path);
        }
        Ok(t!("已移除工作树：{path}", path = path_str))
    }

    /// Prunes stale worktree administrative entries for this repository.
    pub(super) async fn worktree_prune(&self) -> Result<String, Failed> {
        let _lock = self.acquire_repo_lock().await;
        self.run(&["worktree", "prune"]).await?;
        Ok(t!("已清理失效工作树引用").into())
    }
}

fn canon_or_lexical(p: &Path) -> std::path::PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

fn slugify_name(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == '/' || ch == '.' || ch.is_whitespace())
            && !out.is_empty()
            && !prev_dash
        {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() { "wt".into() } else { trimmed.to_string() }
}

fn short_hash(input: &str) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(input.as_bytes());
    d[..4].iter().map(|b| format!("{b:02x}")).collect()
}

fn worktree_dest(
    home: Option<&Path>,
    dir: &Path,
    branch: Option<&str>,
    from: Option<&str>,
) -> Result<std::path::PathBuf, Failed> {
    let label = branch.or(from).unwrap_or("detached");
    let suffix = short_hash(&unique_token());
    let leaf = format!("{}-{suffix}", slugify_name(label));
    if let Some(h) = home {
        if let Some(key) = worktree::cache_key_for_dir(h, dir) {
            return Ok(h.join("worktrees").join(key).join(leaf));
        }
        let common = git::resolve_common_dir(dir).unwrap_or_else(|| canon_or_lexical(dir));
        let repo_label = dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(slugify_name)
            .unwrap_or_else(|| "repo".into());
        let repo_hash = short_hash(&common.to_string_lossy());
        return Ok(h.join("local-wt").join(format!("{repo_label}-{repo_hash}")).join(leaf));
    }
    let parent = dir.parent().ok_or_else(|| t!("无法确定工作树存放位置"))?;
    Ok(parent.join(".worktrees").join(leaf))
}

pub(super) fn branch_in_use(stderr: &str) -> Option<Failed> {
    let lower = stderr.to_ascii_lowercase();
    if !lower.contains("used by worktree")
        && !lower.contains("already checked out at")
        && !(lower.contains("refusing to fetch into branch") && lower.contains("checked out at"))
    {
        return None;
    }
    let detail = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("hint:"))
        .unwrap_or("branch is already used by another worktree");
    let action_detail =
        GitActionDetail { code: Some(GitActionCode::BranchInUseByWorktree), ..GitActionDetail::default() };
    Some(Failed {
        error: t!("分支已被其他工作区占用：{detail}", detail = detail),
        detail: Some(Box::new(action_detail)),
    })
}

pub(super) fn unique_token() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("t{}-{nanos}-{seq}", std::process::id())
}

pub(super) async fn list_stashes_raw(dir: &Path) -> Result<Vec<(String, String)>, String> {
    let raw = git(dir, &["stash", "list", "--format=%H%x00%gs"]).await?;
    Ok(raw
        .lines()
        .filter_map(|line| {
            let (oid, msg) = line.split_once('\0')?;
            Some((oid.trim().to_string(), msg.to_string()))
        })
        .collect())
}

pub(super) async fn find_stash_oid_by_token(dir: &Path, token: &str) -> Result<Option<String>, String> {
    let entries = list_stashes_raw(dir).await?;
    Ok(entries.into_iter().find(|(_, msg)| msg.contains(token)).map(|(oid, _)| oid))
}

pub(super) fn oid_matches(actual: &str, expected: &str) -> bool {
    !actual.is_empty() && !expected.is_empty() && (actual == expected || actual.starts_with(expected) || expected.starts_with(actual))
}

pub(super) fn parse_dropped_stash_oid(stdout: &str) -> Option<&str> {
    for line in stdout.lines() {
        let line = line.trim();
        if line.starts_with("Dropped ")
            && let Some(open) = line.rfind('(')
            && let Some(close) = line.rfind(')')
            && close > open + 1
        {
            let oid = &line[open + 1..close];
            if oid.len() >= 7 && oid.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Some(oid);
            }
        }
    }
    None
}

/// Drops `stash@{initial_index}` while verifying stdout `Dropped stash@{n} (<oid>)` matches `expected_oid`.
/// If a concurrent terminal push shifted the stack and another stash was dropped instead, restores that entry via
/// `git stash store -m <orig_msg> <dropped_oid>` and retries by re-locating `expected_oid`.
pub async fn drop_stash_expecting_oid(dir: &Path, initial_index: usize, expected_oid: &str) -> Result<String, Failed> {
    let w = Writer::new(dir, None, None, None, None);
    drop_stash_expecting_oid_in(&w, initial_index, expected_oid).await
}

pub(super) async fn drop_stash_expecting_oid_in(
    w: &Writer<'_>,
    initial_index: usize,
    expected_oid: &str,
) -> Result<String, Failed> {
    const MAX_ATTEMPTS: usize = 6;
    let mut index = initial_index;
    for attempt in 0..MAX_ATTEMPTS {
        let entries = list_stashes_raw(w.dir).await?;
        let msgs: HashMap<String, String> = entries.iter().cloned().collect();
        if attempt > 0 {
            let Some((found, _)) = entries.iter().enumerate().find(|(_, (oid, _))| oid_matches(oid, expected_oid))
            else {
                return Err(t!("贮藏列表已变化，请刷新后重试").into());
            };
            index = found;
        }
        let out = w.run(&["stash", "drop", &format!("stash@{{{index}}}")]).await?;
        let line = out.lines().next().unwrap_or_default().trim().to_string();
        let Some(dropped_oid) = parse_dropped_stash_oid(&out) else {
            return Ok(line);
        };
        if oid_matches(dropped_oid, expected_oid) {
            return Ok(line);
        }
        // Concurrent terminal stash race: restore the wrongly dropped stash before retrying lookup.
        let orig_msg = match msgs.get(dropped_oid).cloned() {
            Some(m) => m,
            None => git(w.dir, &["log", "-1", "--format=%s", dropped_oid])
                .await
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| "restored stash".to_string()),
        };
        let _ = w.run(&["stash", "store", "-m", &orig_msg, dropped_oid]).await;
    }
    Err(t!("贮藏列表已变化，请刷新后重试").into())
}

/// The files git lists as in the way of a checkout, a merge or the like (`error: Your local changes to the following
/// files would be overwritten by checkout:`, untracked ones alike), one per tab-indented line: detail overwritten.

pub(super) async fn stash_top(dir: &Path) -> Option<String> {
    git(dir, &["rev-parse", "-q", "--verify", "refs/stash"]).await.ok()
}

/// Refuses when `stash@{n}` is not the stash `expect` names (a full or abbreviated hash) any more: the list moved since
/// it was shown.
pub(super) async fn expect_stash(dir: &Path, n: u32, expect: Option<&str>) -> Result<(), String> {
    let Some(expect) = expect else { return Ok(()) };
    let found = git(dir, &["rev-parse", "-q", "--verify", &format!("stash@{{{n}}}")]).await;
    match !expect.is_empty() && found.is_ok_and(|hash| hash.trim().starts_with(expect)) {
        true => Ok(()),
        false => Err(t!("贮藏列表已变化，请刷新后重试").into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{GitActionArgs, WorkspaceSpec};

    fn run_git(dir: &Path, args: &[&str]) {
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
    }

    fn req(action: GitActionKind, branch: Option<&str>, args: GitActionArgs) -> GitAction {
        GitAction {
            request_id: "r1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            workspace: WorkspaceSpec {
                repo: None,
                cd_path: None,
                extra_dirs: vec![],
                extra_repos: vec![],
                protect_base: false,
                allow_worktree: None,
                ..Default::default()
            },
            repo: None,
            action,
            branch: branch.map(String::from),
            remote: None,
            message: None,
            paths: None,
            identity: None,
            args: Some(args),
        }
    }

    #[tokio::test]
    async fn worktree_add_remove_and_prune_enforce_safety_guards() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let main_dir = tmp.path().join("app");
        std::fs::create_dir_all(&main_dir).unwrap();
        run_git(&main_dir, &["init", "-q", "-b", "main"]);
        std::fs::write(main_dir.join("a.txt"), "one\n").unwrap();
        run_git(&main_dir, &["add", "a.txt"]);
        run_git(&main_dir, &["commit", "-q", "-m", "init"]);
        let store = Arc::new(RepoStore::default());

        // 1. worktree-add creates a linked worktree under <home>/local-wt and returns its path.
        let added = act_with(
            &main_dir,
            &req(GitActionKind::WorktreeAdd, Some("feat/wt-test"), GitActionArgs { new_branch: Some(true), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap();
        let created = added.detail.and_then(|d| d.worktree_path).expect("worktree_path returned");
        assert!(Path::new(&created).starts_with(home.join("local-wt")));
        assert!(git::is_linked_worktree(Path::new(&created)));

        // 2. worktree-remove refuses removing the main worktree.
        let main_err = act_with(
            Path::new(&created),
            &req(GitActionKind::WorktreeRemove, None, GitActionArgs { path: Some(main_dir.to_string_lossy().into()), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap_err();
        assert!(main_err.error.contains("主工作树"), "{}", main_err.error);

        // 3. worktree-remove refuses removing the current worktree.
        let self_err = act_with(
            Path::new(&created),
            &req(GitActionKind::WorktreeRemove, None, GitActionArgs { path: Some(created.clone()), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap_err();
        assert!(self_err.error.contains("当前工作树"), "{}", self_err.error);

        // 4. worktree-remove refuses dirty worktree without force, then succeeds with force.
        std::fs::write(Path::new(&created).join("wip.txt"), "dirty\n").unwrap();
        let dirty_err = act_with(
            &main_dir,
            &req(GitActionKind::WorktreeRemove, None, GitActionArgs { path: Some(created.clone()), force: Some(false), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap_err();
        assert!(dirty_err.error.contains("未提交"), "{}", dirty_err.error);

        act_with(
            &main_dir,
            &req(GitActionKind::WorktreeRemove, None, GitActionArgs { path: Some(created.clone()), force: Some(true), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap();
        assert!(!Path::new(&created).exists());

        // 5. worktree-prune cleans a manually deleted detached worktree.
        let detached = act_with(
            &main_dir,
            &req(GitActionKind::WorktreeAdd, None, GitActionArgs { detach: Some(true), ..Default::default() }),
            &home,
            &store,
        )
        .await
        .unwrap();
        let det_path = detached.detail.and_then(|d| d.worktree_path).unwrap();
        std::fs::remove_dir_all(&det_path).unwrap();
        let before = git::worktree_list(&main_dir).await.unwrap();
        assert!(before.iter().any(|e| e.prunable));

        act_with(&main_dir, &req(GitActionKind::WorktreePrune, None, GitActionArgs::default()), &home, &store)
            .await
            .unwrap();
        let after = git::worktree_list(&main_dir).await.unwrap();
        assert_eq!(after.len(), 1);
    }
}
