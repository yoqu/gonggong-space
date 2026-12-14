//! Target-commit submodule inspection, strict recursive checkout, and verification.
use crate::git::{self, git, unique_temp};
use crate::repo::{self, normalize_remote};
use crate::t;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmoduleSpec {
    pub name: String,
    pub path: String,
    pub url: String,
    pub oid: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TargetLayout {
    SingleRepo,
    Submodules(Vec<SubmoduleSpec>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmoduleFailure {
    pub path: String,
    pub expected_oid: String,
    pub actual_oid: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifyReport {
    pub verified_top: u32,
    pub total_top: u32,
    pub failures: Vec<SubmoduleFailure>,
}

impl VerifyReport {
    pub fn is_ok(&self) -> bool {
        self.failures.is_empty()
    }
}

struct TempFileGuard(PathBuf);

impl TempFileGuard {
    fn new(prefix: &str) -> Self {
        Self(unique_temp(prefix))
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn first_err_line(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    text.lines().find(|l| !l.trim().is_empty()).unwrap_or(t!("git 执行失败")).trim().to_string()
}

fn canon_or_self(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

fn is_cancelled(cancel: &watch::Receiver<bool>) -> bool {
    *cancel.borrow()
}

/// Resolves `rev` inside `dir` into a 40-char commit OID, rejecting flag-like input and missing refs.
pub async fn resolve_target_commit(dir: &Path, rev: &str) -> Result<String, String> {
    let rev = rev.trim();
    if rev.is_empty() || rev.starts_with('-') {
        return Err(t!("无效的 Git 版本引用：{rev}", rev = rev));
    }
    let spec = format!("{rev}^{{commit}}");
    let out = git::git_output(dir, &["rev-parse", "--verify", &spec], &[("LC_ALL", "C")], None).await?;
    if !out.status.success() {
        let e = first_err_line(&out.stderr);
        return Err(t!("无法解析目标提交 {rev}：{e}", rev = rev, e = e));
    }
    let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if oid.is_empty() {
        return Err(t!("无法解析目标提交 {rev}：{e}", rev = rev, e = t!("git 执行失败")));
    }
    Ok(oid)
}

/// Inspects `commit` strictly from its Git tree and `.gitmodules` blob without consulting the working directory.
/// Fails closed on any read error, corrupt `.gitmodules`, duplicate paths, or mismatch with `160000` gitlinks.
pub async fn inspect_commit(dir: &Path, commit: &str) -> Result<TargetLayout, String> {
    let tree_out = git::git_output(dir, &["ls-tree", "-r", "-z", commit], &[("LC_ALL", "C")], None).await?;
    if !tree_out.status.success() {
        let e = first_err_line(&tree_out.stderr);
        return Err(t!("读取目标提交目录树失败：{e}", e = e));
    }
    let mut gitlinks: BTreeMap<String, String> = BTreeMap::new();
    for rec in tree_out.stdout.split(|&b| b == 0).filter(|s| !s.is_empty()) {
        let line = std::str::from_utf8(rec).map_err(|_| t!("目标提交包含无效路径编码").to_string())?;
        let Some((meta, raw_path)) = line.split_once('\t') else {
            return Err(t!("目标提交目录树输出格式异常").into());
        };
        let mut parts = meta.split_whitespace();
        let (Some(mode), Some(kind), Some(oid)) = (parts.next(), parts.next(), parts.next()) else {
            return Err(t!("目标提交目录树输出格式异常").into());
        };
        if mode == "160000" || kind == "commit" {
            let path = raw_path.trim_end_matches('/').to_string();
            if path.is_empty() || gitlinks.insert(path.clone(), oid.to_string()).is_some() {
                return Err(t!("目标提交存在重复的子模块路径：{path}", path = path));
            }
        }
    }

    let gm_entry = git::git_output(dir, &["ls-tree", "-z", commit, "--", ".gitmodules"], &[("LC_ALL", "C")], None).await?;
    if !gm_entry.status.success() {
        let e = first_err_line(&gm_entry.stderr);
        return Err(t!("读取目标提交 .gitmodules 失败：{e}", e = e));
    }
    if gm_entry.stdout.is_empty() {
        if gitlinks.is_empty() {
            return Ok(TargetLayout::SingleRepo);
        }
        return Err(t!("目标提交包含子模块记录，但缺少 .gitmodules 清单").into());
    }
    let entry_line = std::str::from_utf8(gm_entry.stdout.split(|&b| b == 0).next().unwrap_or_default())
        .map_err(|_| t!("目标提交 .gitmodules 条目格式异常").to_string())?;
    let entry_meta = entry_line.split_once('\t').map(|(m, _)| m).unwrap_or("");
    if !entry_meta.contains(" blob ") {
        return Err(t!("目标提交 .gitmodules 不是普通文件").into());
    }

    let blob_spec = format!("{commit}:.gitmodules");
    let blob = git::git_output(dir, &["cat-file", "blob", &blob_spec], &[("LC_ALL", "C")], None).await?;
    if !blob.status.success() {
        let e = first_err_line(&blob.stderr);
        return Err(t!("读取目标提交 .gitmodules 失败：{e}", e = e));
    }

    let tmp = TempFileGuard::new("gg-gitmodules");
    std::fs::write(&tmp.0, &blob.stdout).map_err(|e| t!("写入临时 .gitmodules 失败：{e}", e = e))?;
    let tmp_str = tmp.0.to_string_lossy().into_owned();
    let cfg = git::git_output(dir, &["config", "--file", &tmp_str, "--list", "-z"], &[("LC_ALL", "C")], None).await?;
    if !cfg.status.success() {
        let e = first_err_line(&cfg.stderr);
        return Err(t!("解析目标提交 .gitmodules 失败：{e}", e = e));
    }

    let mut paths: BTreeMap<String, String> = BTreeMap::new();
    let mut urls: BTreeMap<String, String> = BTreeMap::new();
    for rec in cfg.stdout.split(|&b| b == 0).filter(|s| !s.is_empty()) {
        let entry = std::str::from_utf8(rec).map_err(|_| t!("目标提交 .gitmodules 包含无效编码").to_string())?;
        let Some((key, val)) = entry.split_once('\n') else { continue };
        let key_lower = key.to_ascii_lowercase();
        if let Some(rest) = key_lower.strip_prefix("submodule.") {
            if let Some(sub_len) = rest.len().checked_sub(".path".len()).filter(|_| rest.ends_with(".path")) {
                let name = &key["submodule.".len().."submodule.".len() + sub_len];
                paths.insert(name.to_string(), val.trim().trim_end_matches('/').to_string());
            } else if let Some(sub_len) = rest.len().checked_sub(".url".len()).filter(|_| rest.ends_with(".url")) {
                let name = &key["submodule.".len().."submodule.".len() + sub_len];
                urls.insert(name.to_string(), val.trim().to_string());
            }
        }
    }

    if paths.is_empty() {
        return Err(t!("目标提交存在 .gitmodules 但未声明有效子模块").into());
    }

    let mut by_path: BTreeMap<String, SubmoduleSpec> = BTreeMap::new();
    for (name, path) in paths {
        if path.is_empty() {
            return Err(t!("目标提交 .gitmodules 存在空子模块路径").into());
        }
        let url = urls.get(&name).cloned().unwrap_or_default();
        if url.is_empty() {
            return Err(t!("子模块 {path} 缺少仓库地址", path = path));
        }
        let Some(oid) = gitlinks.get(&path).cloned() else {
            return Err(t!("子模块 {path} 在 .gitmodules 中声明，但目录树缺少对应 gitlink 记录", path = path));
        };
        if by_path.insert(path.clone(), SubmoduleSpec { name, path: path.clone(), url, oid }).is_some() {
            return Err(t!("目标提交存在重复的子模块路径：{path}", path = path));
        }
    }

    for gitlink_path in gitlinks.keys() {
        if !by_path.contains_key(gitlink_path) {
            return Err(t!("目录树存在未在 .gitmodules 声明的子模块记录：{path}", path = gitlink_path));
        }
    }

    Ok(TargetLayout::Submodules(by_path.into_values().collect()))
}

/// Non-destructively verifies that `root` is checked out at `expected_commit` (and `expected_branch` if given)
/// and that every declared/gitlink submodule subtree matches its parent commit OID recursively.
pub async fn verify_tree_recursive(
    root: &Path,
    expected_branch: Option<&str>,
    expected_commit: &str,
) -> Result<VerifyReport, String> {
    if !git::is_repo(root) {
        return Err(t!("工作区不是有效的 Git 仓库").into());
    }
    let top_out = git::git_output(root, &["rev-parse", "--show-toplevel"], &[("LC_ALL", "C")], None).await?;
    if !top_out.status.success() {
        return Err(first_err_line(&top_out.stderr));
    }
    let top = PathBuf::from(String::from_utf8_lossy(&top_out.stdout).trim());
    if canon_or_self(&top) != canon_or_self(root) {
        return Err(t!("工作区根目录与 Git 仓库根不匹配").into());
    }
    let actual_commit = resolve_target_commit(root, "HEAD").await?;
    if actual_commit != expected_commit {
        return Err(t!(
            "主仓当前提交 {actual} 与目标提交 {expected} 不一致",
            actual = &actual_commit[..7.min(actual_commit.len())],
            expected = &expected_commit[..7.min(expected_commit.len())]
        ));
    }
    if let Some(want_branch) = expected_branch
        && git::branch(root).await.as_deref() != Some(want_branch)
    {
        return Err(t!("主仓当前不在目标分支 {branch}", branch = want_branch));
    }

    let specs = match inspect_commit(root, expected_commit).await? {
        TargetLayout::SingleRepo => return Ok(VerifyReport { verified_top: 0, total_top: 0, failures: vec![] }),
        TargetLayout::Submodules(specs) => specs,
    };

    let total_top = specs.len() as u32;
    let mut verified_top = 0u32;
    let mut failures = Vec::new();
    for spec in &specs {
        let mut sub_failures = Vec::new();
        verify_subtree(root, "", spec, &mut sub_failures).await;
        if sub_failures.is_empty() {
            verified_top += 1;
        } else {
            failures.extend(sub_failures);
        }
    }
    Ok(VerifyReport { verified_top, total_top, failures })
}

async fn verify_subtree(
    parent_dir: &Path,
    prefix: &str,
    spec: &SubmoduleSpec,
    failures: &mut Vec<SubmoduleFailure>,
) {
    let rel = if prefix.is_empty() { spec.path.clone() } else { format!("{prefix}/{}", spec.path) };
    let sub_dir = parent_dir.join(&spec.path);
    if !sub_dir.is_dir() || !git::is_repo(&sub_dir) {
        failures.push(SubmoduleFailure {
            path: rel,
            expected_oid: spec.oid.clone(),
            actual_oid: None,
            reason: t!("子模块未检出或不是有效的 Git 仓库").into(),
        });
        return;
    }
    let top_out = git::git_output(&sub_dir, &["rev-parse", "--show-toplevel"], &[("LC_ALL", "C")], None).await;
    let top_ok = top_out.as_ref().is_ok_and(|o| {
        o.status.success()
            && canon_or_self(Path::new(String::from_utf8_lossy(&o.stdout).trim())) == canon_or_self(&sub_dir)
    });
    if !top_ok {
        failures.push(SubmoduleFailure {
            path: rel,
            expected_oid: spec.oid.clone(),
            actual_oid: None,
            reason: t!("子模块路径未独立检出（指向父仓）").into(),
        });
        return;
    }
    let actual_oid = match resolve_target_commit(&sub_dir, "HEAD").await {
        Ok(oid) => oid,
        Err(e) => {
            failures.push(SubmoduleFailure { path: rel, expected_oid: spec.oid.clone(), actual_oid: None, reason: e });
            return;
        }
    };
    if actual_oid != spec.oid {
        failures.push(SubmoduleFailure {
            path: rel,
            expected_oid: spec.oid.clone(),
            actual_oid: Some(actual_oid),
            reason: t!("子模块版本与父仓记录不匹配").into(),
        });
        return;
    }
    match inspect_commit(&sub_dir, &spec.oid).await {
        Ok(TargetLayout::SingleRepo) => {}
        Ok(TargetLayout::Submodules(nested)) => {
            for child in &nested {
                Box::pin(verify_subtree(&sub_dir, &rel, child, failures)).await;
            }
        }
        Err(e) => failures.push(SubmoduleFailure {
            path: rel,
            expected_oid: spec.oid.clone(),
            actual_oid: Some(actual_oid),
            reason: e,
        }),
    }
}

async fn is_partial_or_shallow(dir: &Path) -> bool {
    let promisor = git::git_output(
        dir,
        &["config", "--get-regexp", r"^(remote\..*\.promisor|extensions\.partialclone)$"],
        &[("LC_ALL", "C")],
        None,
    )
    .await
    .is_ok_and(|o| o.status.success() && !o.stdout.is_empty());
    if promisor {
        return true;
    }
    git(dir, &["rev-parse", "--is-shallow-repository"]).await.is_ok_and(|s| s.trim() == "true")
}

async fn has_commit(dir: &Path, oid: &str) -> bool {
    let spec = format!("{oid}^{{commit}}");
    git::git_output(dir, &["cat-file", "-e", &spec], &[("LC_ALL", "C")], None)
        .await
        .is_ok_and(|o| o.status.success())
}

fn dir_has_user_files(dir: &Path) -> bool {
    let Ok(rd) = std::fs::read_dir(dir) else { return true };
    for entry in rd.flatten() {
        if entry.file_name() != ".git" {
            return true;
        }
    }
    false
}

fn is_remote_like(url: &str) -> bool {
    let u = url.trim();
    u.contains("://") || u.contains(':')
}

fn remote_matches(a: &str, b: &str) -> bool {
    normalize_remote(a) == normalize_remote(b)
}

async fn resolved_submodule_url(parent_dir: &Path, spec: &SubmoduleSpec) -> String {
    let _ = git(parent_dir, &["submodule", "sync", "--", &spec.path]).await;
    let key = format!("submodule.{}.url", spec.name);
    git(parent_dir, &["config", "--local", "--get", &key])
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| spec.url.clone())
}

async fn local_submodule_source(local_sub: Option<&Path>, resolved_url: &str, oid: &str) -> Option<(PathBuf, bool)> {
    let src = local_sub?;
    if !src.is_dir() || !git::is_repo(src) {
        return None;
    }
    let top_out = git::git_output(src, &["rev-parse", "--show-toplevel"], &[("LC_ALL", "C")], None).await.ok()?;
    if !top_out.status.success()
        || canon_or_self(Path::new(String::from_utf8_lossy(&top_out.stdout).trim())) != canon_or_self(src)
    {
        return None;
    }
    if is_partial_or_shallow(src).await {
        return None;
    }
    if let Ok(src_origin) = git(src, &["config", "--get", "remote.origin.url"]).await {
        let src_origin = src_origin.trim();
        if !src_origin.is_empty() && !remote_matches(src_origin, resolved_url) {
            return None;
        }
    }
    let has_oid = has_commit(src, oid).await;
    Some((canon_or_self(src), has_oid))
}

async fn has_dirty_or_unpushed(dir: &Path) -> bool {
    let dirty = git(dir, &["status", "--porcelain"]).await.map(|s| !s.trim().is_empty()).unwrap_or(true);
    if dirty {
        return true;
    }
    let unpushed = git(dir, &["rev-list", "--count", "--branches", "--tags", "HEAD", "--not", "--remotes"])
        .await
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(1);
    unpushed > 0
}

fn clone_candidates(url: &str) -> Vec<String> {
    if url.starts_with("http://")
        || url.starts_with("https://")
        || url.starts_with("ssh://")
        || (!url.contains("://") && is_remote_like(url))
    {
        repo::candidates(url, crate::protocol::GitProtocol::Auto)
    } else {
        vec![url.to_string()]
    }
}

/// Strictly checks out and verifies all submodules of `root` at `target_commit`.
/// Preserves existing dirty/unknown directories on retry, enforces `allow_network`, and reports top-level progress.
pub async fn checkout_submodules_strict(
    root: &Path,
    target_commit: &str,
    local_source: Option<&Path>,
    allow_network: bool,
    cancel: &mut watch::Receiver<bool>,
    on_progress: &mut (dyn FnMut(u32, u32) + Send),
) -> Result<VerifyReport, String> {
    if is_cancelled(cancel) {
        return Err(t!("已取消").into());
    }
    if !allow_network && is_partial_or_shallow(root).await {
        return Err(t!("本机源仓库为部分克隆或浅克隆，未开启联网无法保证子模块离线完整").into());
    }
    let specs = match inspect_commit(root, target_commit).await? {
        TargetLayout::SingleRepo => return Ok(VerifyReport { verified_top: 0, total_top: 0, failures: vec![] }),
        TargetLayout::Submodules(specs) => specs,
    };

    let total_top = specs.len() as u32;
    let mut completed_top = 0u32;
    let mut recorded_failures = Vec::new();
    for spec in &specs {
        if is_cancelled(cancel) {
            return Err(t!("已取消").into());
        }
        let before = recorded_failures.len();
        ensure_subtree(root, "", spec, local_source, allow_network, cancel, &mut recorded_failures).await?;
        if recorded_failures.len() == before {
            completed_top += 1;
            on_progress(completed_top, total_top);
        }
    }
    let mut report = verify_tree_recursive(root, None, target_commit).await?;
    for failure in &mut report.failures {
        if let Some(rich) = recorded_failures.iter().find(|f| f.path == failure.path) {
            failure.reason = rich.reason.clone();
        }
    }
    Ok(report)
}

async fn ensure_subtree(
    parent_dir: &Path,
    prefix: &str,
    spec: &SubmoduleSpec,
    local_parent: Option<&Path>,
    allow_network: bool,
    cancel: &mut watch::Receiver<bool>,
    failures: &mut Vec<SubmoduleFailure>,
) -> Result<(), String> {
    if is_cancelled(cancel) {
        return Err(t!("已取消").into());
    }
    let rel = if prefix.is_empty() { spec.path.clone() } else { format!("{prefix}/{}", spec.path) };
    let sub_dir = parent_dir.join(&spec.path);
    let local_sub = local_parent.map(|p| p.join(&spec.path));
    let resolved_url = resolved_submodule_url(parent_dir, spec).await;

    let mut need_clone = true;
    if sub_dir.exists() {
        if sub_dir.is_dir() && git::is_repo(&sub_dir) {
            let top_ok = git::git_output(&sub_dir, &["rev-parse", "--show-toplevel"], &[("LC_ALL", "C")], None)
                .await
                .is_ok_and(|o| {
                    o.status.success()
                        && canon_or_self(Path::new(String::from_utf8_lossy(&o.stdout).trim())) == canon_or_self(&sub_dir)
                });
            if top_ok {
                if resolve_target_commit(&sub_dir, "HEAD").await.ok().as_deref() == Some(spec.oid.as_str()) {
                    need_clone = false;
                } else if has_dirty_or_unpushed(&sub_dir).await {
                    failures.push(SubmoduleFailure {
                        path: rel,
                        expected_oid: spec.oid.clone(),
                        actual_oid: resolve_target_commit(&sub_dir, "HEAD").await.ok(),
                        reason: t!("子模块存在未提交改动或本地提交，保留现场未覆盖").into(),
                    });
                    return Ok(());
                } else if has_commit(&sub_dir, &spec.oid).await {
                    git(&sub_dir, &["checkout", "-q", "--detach", &spec.oid]).await?;
                    need_clone = false;
                } else if allow_network {
                    let fetch_args = ["fetch", "origin", &spec.oid];
                    let fetch_res = tokio::select! {
                        _ = wait_cancel(cancel) => return Err(t!("已取消").into()),
                        r = repo::remote_git(&sub_dir, &fetch_args, None) => r,
                    };
                    if fetch_res.is_ok() && has_commit(&sub_dir, &spec.oid).await {
                        git(&sub_dir, &["checkout", "-q", "--detach", &spec.oid]).await?;
                        need_clone = false;
                    } else if let Err(f) = fetch_res {
                        failures.push(SubmoduleFailure {
                            path: rel,
                            expected_oid: spec.oid.clone(),
                            actual_oid: resolve_target_commit(&sub_dir, "HEAD").await.ok(),
                            reason: f.detail,
                        });
                        return Ok(());
                    }
                } else {
                    failures.push(SubmoduleFailure {
                        path: rel,
                        expected_oid: spec.oid.clone(),
                        actual_oid: resolve_target_commit(&sub_dir, "HEAD").await.ok(),
                        reason: t!("本机缺少目标提交且未开启联网").into(),
                    });
                    return Ok(());
                }
            }
        }
        if need_clone && dir_has_user_files(&sub_dir) {
            failures.push(SubmoduleFailure {
                path: rel,
                expected_oid: spec.oid.clone(),
                actual_oid: None,
                reason: t!("目录已有未知文件，保留现场未覆盖").into(),
            });
            return Ok(());
        }
    }

    if need_clone
        && let Err(reason) =
            clone_one_submodule(parent_dir, &sub_dir, spec, &resolved_url, local_sub.as_deref(), allow_network, cancel)
                .await
    {
        if is_cancelled(cancel) {
            return Err(t!("已取消").into());
        }
        failures.push(SubmoduleFailure { path: rel, expected_oid: spec.oid.clone(), actual_oid: None, reason });
        return Ok(());
    }

    match inspect_commit(&sub_dir, &spec.oid).await {
        Ok(TargetLayout::SingleRepo) => {}
        Ok(TargetLayout::Submodules(nested)) => {
            for child in &nested {
                Box::pin(ensure_subtree(&sub_dir, &rel, child, local_sub.as_deref(), allow_network, cancel, failures))
                    .await?;
            }
        }
        Err(reason) => {
            failures.push(SubmoduleFailure {
                path: rel,
                expected_oid: spec.oid.clone(),
                actual_oid: resolve_target_commit(&sub_dir, "HEAD").await.ok(),
                reason,
            });
        }
    }
    Ok(())
}

async fn clone_one_submodule(
    parent_dir: &Path,
    sub_dir: &Path,
    spec: &SubmoduleSpec,
    resolved_url: &str,
    local_sub: Option<&Path>,
    allow_network: bool,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let parent_git = git::resolve_git_dir(parent_dir).ok_or_else(|| t!("无法定位父仓 Git 目录").to_string())?;
    let tmp_root = parent_git.join("gg-sub-tmp");
    std::fs::create_dir_all(&tmp_root).map_err(|e| e.to_string())?;
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_dir = tmp_root.join(format!("s-{}-{seq}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    let _guard = TempDirGuard(tmp_dir.clone());
    let tmp_str = tmp_dir.to_string_lossy().into_owned();

    let local_info = local_submodule_source(local_sub, resolved_url, &spec.oid).await;
    let mut cloned = false;

    if let Some((ref src_real, true)) = local_info {
        let file_url = format!("file://{}", src_real.display());
        let env = [
            ("GIT_CONFIG_COUNT", "2"),
            ("GIT_CONFIG_KEY_0", "protocol.allow"),
            ("GIT_CONFIG_VALUE_0", "never"),
            ("GIT_CONFIG_KEY_1", "protocol.file.allow"),
            ("GIT_CONFIG_VALUE_1", "always"),
        ];
        let args = ["clone", "-q", "--no-checkout", "-c", "core.autocrlf=false", "--", &file_url, &tmp_str];
        let out = tokio::select! {
            _ = wait_cancel(cancel) => return Err(t!("已取消").into()),
            r = repo::remote_output_with(&tmp_root, &args, &env, None) => r.map_err(|f| f.detail)?,
        };
        if out.status.success() && has_commit(&tmp_dir, &spec.oid).await {
            let _ = git(&tmp_dir, &["remote", "set-url", "origin", resolved_url]).await;
            cloned = true;
        } else {
            let _ = std::fs::remove_dir_all(&tmp_dir);
        }
    }

    if !cloned {
        if !allow_network {
            return Err(t!("本机缺少该子模块或目标提交且未开启联网").into());
        }
        let mut first_err = None;
        for cand in clone_candidates(resolved_url) {
            if tmp_dir.exists() {
                let _ = std::fs::remove_dir_all(&tmp_dir);
            }
            let mut args: Vec<String> =
                vec!["clone".into(), "-q".into(), "--no-checkout".into(), "-c".into(), "core.autocrlf=false".into()];
            if let Some((ref src_real, _)) = local_info {
                args.push("--reference".into());
                args.push(src_real.to_string_lossy().into_owned());
                args.push("--dissociate".into());
            }
            args.push("--".into());
            args.push(cand);
            args.push(tmp_str.clone());
            let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let res = tokio::select! {
                _ = wait_cancel(cancel) => return Err(t!("已取消").into()),
                r = repo::remote_git(&tmp_root, &arg_refs, None) => r,
            };
            match res {
                Ok(_) => {
                    cloned = true;
                    break;
                }
                Err(f) => {
                    first_err.get_or_insert(f.detail);
                }
            }
        }
        if !cloned {
            return Err(first_err.unwrap_or_else(|| t!("子模块克隆失败").into()));
        }
        if !has_commit(&tmp_dir, &spec.oid).await {
            let fetch_args = ["fetch", "origin", &spec.oid];
            let fetch_res = tokio::select! {
                _ = wait_cancel(cancel) => return Err(t!("已取消").into()),
                r = repo::remote_git(&tmp_dir, &fetch_args, None) => r,
            };
            if let Err(f) = fetch_res {
                return Err(f.detail);
            }
        }
    }

    git(&tmp_dir, &["checkout", "-q", "--detach", &spec.oid]).await?;
    if let Some(sub_parent) = sub_dir.parent() {
        std::fs::create_dir_all(sub_parent).map_err(|e| e.to_string())?;
    }
    if sub_dir.exists() {
        std::fs::remove_dir_all(sub_dir).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp_dir, sub_dir).map_err(|e| e.to_string())?;
    let _ = git(parent_dir, &["config", &format!("submodule.{}.active", spec.name), "true"]).await;
    let _ = git(parent_dir, &["submodule", "absorbgitdirs", "--", &spec.path]).await;
    Ok(())
}

async fn wait_cancel(cancel: &mut watch::Receiver<bool>) {
    while !*cancel.borrow_and_update() {
        if cancel.changed().await.is_err() {
            return;
        }
    }
}

/// Non-destructively diagnoses missing or broken submodules in an already existing workspace without modifying files.
pub async fn diagnose_existing_submodules(root: &Path) -> Vec<SubmoduleFailure> {
    let Ok(head) = resolve_target_commit(root, "HEAD").await else { return vec![] };
    let Ok(TargetLayout::Submodules(specs)) = inspect_commit(root, &head).await else { return vec![] };
    let mut failures = Vec::new();
    for spec in specs {
        Box::pin(diagnose_subtree(root, "", &spec, &mut failures)).await;
    }
    failures
}

async fn diagnose_subtree(
    parent_dir: &Path,
    prefix: &str,
    spec: &SubmoduleSpec,
    failures: &mut Vec<SubmoduleFailure>,
) {
    let rel = if prefix.is_empty() { spec.path.clone() } else { format!("{prefix}/{}", spec.path) };
    let sub_dir = parent_dir.join(&spec.path);
    if !sub_dir.is_dir() || !git::is_repo(&sub_dir) {
        failures.push(SubmoduleFailure {
            path: rel,
            expected_oid: spec.oid.clone(),
            actual_oid: None,
            reason: t!("子模块目录缺失或未初始化").into(),
        });
        return;
    }
    if let Ok(oid) = resolve_target_commit(&sub_dir, "HEAD").await
        && let Ok(TargetLayout::Submodules(nested)) = inspect_commit(&sub_dir, &oid).await
    {
        for child in nested {
            Box::pin(diagnose_subtree(&sub_dir, &rel, &child, failures)).await;
        }
    }
}

/// Quick read-only check whether `rev` (or `HEAD`) in `dir` declares submodules; returns `None` when unreadable.
pub async fn has_submodules_at_rev(dir: &Path, rev: &str) -> Option<bool> {
    let commit = resolve_target_commit(dir, rev).await.ok()?;
    match inspect_commit(dir, &commit).await.ok()? {
        TargetLayout::SingleRepo => Some(false),
        TargetLayout::Submodules(_) => Some(true),
    }
}

pub fn unique_paths(paths: &[SubmoduleSpec]) -> BTreeSet<String> {
    paths.iter().map(|s| s.path.clone()).collect()
}
