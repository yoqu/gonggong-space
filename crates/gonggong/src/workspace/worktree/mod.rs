//! Daemon-owned shared bare repository caches (`<home>/repos/`) and linked Git worktree lifecycle.
use super::{cancelled, repo_name};
use crate::git::{self, git};
use crate::layout;
use crate::protocol::{GitProtocol, RepoAccessReason, RepoSpec, WorkspaceNames};
use crate::repo::{Failure, normalize_remote};

mod cache;
mod migrate;
mod repair;
pub(crate) mod stash;

pub use cache::{CacheEntry, delete_cache, ensure_cache, gc_cache, inspect_cache, list_caches, sweep_idle_caches};
pub(crate) use cache::ensure_or_recover_cache_for_repair;
use cache::{has_stash_ref, verify_cache_structure};
pub use migrate::migrate_clone_to_worktree;
use migrate::clone_with_reference;
pub use repair::{repair_worktree, repair_worktree_with_siblings};
use crate::t;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

/// Minimum interval between `git fetch origin --prune` calls against the same shared bare cache.
const FETCH_TTL: Duration = Duration::from_secs(5);
/// Auto-cleanup threshold for idle bare caches with zero linked worktrees (D3).
pub const IDLE_CACHE_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Unborn sentinel under `refs/heads/` so bare cache `HEAD` never locks `main` or breaks `git worktree add`.
const CACHE_HEAD_SENTINEL: &str = "refs/heads/gg-cache-head";
const IDLE_MARKER: &str = "gg-idle-since";

/// Serializes atomic writes to `<home>/worktrees.json`.
static RECORDS_WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRecord {
    pub wt_id: String,
    pub path: PathBuf,
    pub group_id: String,
    pub bot_id: String,
    pub repo_id: String,
    pub cache_key: String,
    pub assigned_branch: String,
    pub backing: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configured_work_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Backing {
    Worktree,
    Clone,
}

impl Backing {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Worktree => "worktree",
            Self::Clone => "clone",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Provisioned {
    pub backing: Backing,
    pub branch: String,
    pub wt_id: String,
    pub cache_key: String,
}

#[derive(Debug)]
pub enum WorktreeError {
    BranchInUse { branch: String, holder_path: PathBuf },
    CacheBroken(String),
    Access(Failure),
    Cancelled,
    Other(String),
}

impl fmt::Display for WorktreeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BranchInUse { branch, holder_path } => {
                write!(
                    f,
                    "{}",
                    t!("分支 {branch} 已被其他工作区占用（{path}）", branch = branch, path = holder_path.display())
                )
            }
            Self::CacheBroken(msg) => write!(f, "{}", t!("共享仓库缓存已损坏，请修复工作区：{e}", e = msg)),
            Self::Access(err) => write!(f, "{}", t!("访问远程仓库失败：{detail}", detail = err.detail)),
            Self::Cancelled => f.write_str(t!("已取消")),
            Self::Other(msg) => f.write_str(msg),
        }
    }
}

impl From<String> for WorktreeError {
    fn from(s: String) -> Self {
        Self::Other(s)
    }
}

/// Shared concurrency state for bare repository caches:
/// - `repo_locks` serializes short local git metadata ops per `cache_key` (NEVER held across network `fetch` or blocking `dirs`).
/// - `fetch_flights` singleflights network `clone --bare` / `fetch` per `cache_key` OUTSIDE `repo_lock`, tracking the
///   last `(Instant, GitProtocol)` so a protocol switch still fetches with the caller's preferred protocol.
/// - `leases` tracks active out-of-lock users (`fetch`, `clone --reference --dissociate`) so the janitor skips leased caches.
#[derive(Default)]
pub struct RepoStore {
    repo_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    fetch_flights: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<(Instant, GitProtocol)>>>>>,
    leases: Arc<Mutex<HashMap<String, usize>>>,
}

pub struct LeaseGuard {
    leases: Arc<Mutex<HashMap<String, usize>>>,
    key: String,
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        let mut map = self.leases.lock().unwrap();
        if let Some(count) = map.get_mut(&self.key) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&self.key);
            }
        }
    }
}

impl RepoStore {
    pub fn repo_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.repo_locks.lock().unwrap().entry(key.to_string()).or_default().clone()
    }

    pub fn fetch_flight(&self, key: &str) -> Arc<tokio::sync::Mutex<Option<(Instant, GitProtocol)>>> {
        self.fetch_flights.lock().unwrap().entry(key.to_string()).or_default().clone()
    }

    pub fn lease(&self, key: &str) -> LeaseGuard {
        let mut map = self.leases.lock().unwrap();
        *map.entry(key.to_string()).or_insert(0) += 1;
        LeaseGuard { leases: Arc::clone(&self.leases), key: key.to_string() }
    }

    pub fn is_leased(&self, key: &str) -> bool {
        self.leases.lock().unwrap().get(key).copied().unwrap_or(0) > 0
    }
}

/// Checks a daemon-managed linked worktree's shared bare cache security fingerprint against the per-worktree baseline
/// persisted in `worktrees.json`. Returns `None` for non-worktrees or user-owned `/cd` worktrees outside `<home>/repos`.
/// On first sight (when `last_fingerprint` is `None`), persists the current fingerprint as the baseline (`tampered = false`).
pub fn check_and_detect_tamper(home: &Path, dir: &Path) -> Option<(String, bool)> {
    if !git::is_linked_worktree(dir) || cache_key_for_dir(home, dir).is_none() {
        return None;
    }
    let common = git::resolve_common_dir(dir)?;
    let current_fp = crate::local::cache_security_fingerprint(&common);
    let _write = RECORDS_WRITE.lock().unwrap();
    let mut records = read_records(home);
    let want = real_path(dir);
    let Some((_, record)) = records.iter_mut().find(|(_, r)| real_path(&r.path) == want) else {
        return Some((current_fp, false));
    };
    match &record.last_fingerprint {
        Some(prev) => Some((current_fp.clone(), prev != &current_fp)),
        None => {
            record.last_fingerprint = Some(current_fp.clone());
            let _ = write_records(home, &records);
            Some((current_fp, false))
        }
    }
}

/// Persists `fp` as the worktree's new trusted security fingerprint baseline in `worktrees.json` (called at turn end
/// so a legitimate hook/config change only marks that single turn tampered and survives restarts).
pub fn record_fingerprint(home: &Path, dir: &Path, fp: &str) {
    let _write = RECORDS_WRITE.lock().unwrap();
    let mut records = read_records(home);
    let want = real_path(dir);
    if let Some((_, record)) = records.iter_mut().find(|(_, r)| real_path(&r.path) == want)
        && record.last_fingerprint.as_deref() != Some(fp)
    {
        record.last_fingerprint = Some(fp.to_string());
        let _ = write_records(home, &records);
    }
}

pub fn repos_root(home: &Path) -> PathBuf {
    home.join("repos")
}

pub fn records_path(home: &Path) -> PathBuf {
    home.join("worktrees.json")
}

fn sha256_16(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

pub fn cache_key(url: &str) -> String {
    sha256_16(&normalize_remote(url))
}

pub fn cache_dir(home: &Path, url: &str) -> PathBuf {
    repos_root(home).join(format!("{}-{}.git", cache_key(url), repo_name(url)))
}

pub fn wt_id(layout_key: &str) -> String {
    sha256_16(layout_key)
}

pub fn read_records(home: &Path) -> BTreeMap<String, WorktreeRecord> {
    std::fs::read(records_path(home)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_records(home: &Path, records: &BTreeMap<String, WorktreeRecord>) -> std::io::Result<()> {
    let path = records_path(home);
    let tmp = path.with_extension("json.tmp");
    std::fs::create_dir_all(home)?;
    std::fs::write(&tmp, serde_json::to_vec_pretty(records)?)?;
    std::fs::rename(tmp, path)
}

pub fn lookup_record(home: &Path, layout_key: &str) -> Option<WorktreeRecord> {
    read_records(home).remove(layout_key)
}

fn real_path(p: &Path) -> PathBuf {
    if let Ok(real) = p.canonicalize() {
        return real;
    }
    for ancestor in p.ancestors() {
        if let Ok(real) = ancestor.canonicalize()
            && let Ok(rest) = p.strip_prefix(ancestor)
        {
            return real.join(rest);
        }
    }
    p.to_path_buf()
}

pub fn lookup_by_path(home: &Path, dir: &Path) -> Option<(String, WorktreeRecord)> {
    let want = real_path(dir);
    read_records(home).into_iter().find(|(_, r)| real_path(&r.path) == want)
}

pub fn lookup_by_wt_id(home: &Path, id: &str) -> Option<(String, WorktreeRecord)> {
    read_records(home).into_iter().find(|(_, r)| r.wt_id == id)
}

pub fn save_record(home: &Path, layout_key: &str, record: WorktreeRecord) -> std::io::Result<()> {
    let _write = RECORDS_WRITE.lock().unwrap();
    let mut records = read_records(home);
    records.insert(layout_key.to_string(), record);
    write_records(home, &records)
}

pub fn forget_record_by_path(home: &Path, dir: &Path) -> std::io::Result<()> {
    let _write = RECORDS_WRITE.lock().unwrap();
    let mut records = read_records(home);
    let want = real_path(dir);
    let before = records.len();
    records.retain(|_, r| real_path(&r.path) != want);
    if records.len() != before {
        write_records(home, &records)?;
    }
    Ok(())
}

pub fn clear_records(home: &Path) {
    let _write = RECORDS_WRITE.lock().unwrap();
    let _ = std::fs::remove_file(records_path(home));
}

fn is_corrupt_cache_name(name: &str) -> bool {
    name.contains(".git.corrupt.") && !name.ends_with(".partial")
}

fn cache_key_from_dir(cache: &Path) -> Option<String> {
    let name = cache.file_name()?.to_str()?;
    let stripped = name
        .strip_suffix(".git")
        .or_else(|| name.split_once(".git.corrupt.").map(|(base, _)| base))?;
    let (key, _) = stripped.split_once('-')?;
    (key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit())).then(|| key.to_string())
}

/// Resolves the `cache_key` for a linked worktree (or bare cache dir itself), if it belongs to `<home>/repos`.
pub fn cache_key_for_dir(home: &Path, dir: &Path) -> Option<String> {
    if let Some(common) = git::resolve_common_dir(dir) {
        let root = real_path(&repos_root(home));
        let common_real = real_path(&common);
        if common_real.starts_with(&root)
            && let Some(k) = cache_key_from_dir(&common_real)
        {
            return Some(k);
        }
    }
    lookup_by_path(home, dir).map(|(_, r)| r.cache_key)
}

/// Resolves a daemon-managed linked worktree's `wt_id`, returning `None` for standalone clones and user-owned `/cd`
/// linked worktrees outside `<home>/repos` (M4).
pub fn resolve_wt_id(home: Option<&Path>, dir: &Path) -> Option<String> {
    if !git::is_linked_worktree(dir) {
        return None;
    }
    if let Some(h) = home {
        cache_key_for_dir(h, dir)?;
        if let Some((_, rec)) = lookup_by_path(h, dir) {
            return Some(rec.wt_id);
        }
        let git_dir = git::resolve_git_dir(dir).unwrap_or_else(|| real_path(dir));
        return Some(sha256_16(&real_path(&git_dir).to_string_lossy()));
    }
    if let Some(common) = git::resolve_common_dir(dir)
        && let Some(repos) = common.parent()
        && repos.file_name().is_some_and(|n| n == "repos")
        && let Some(inferred_home) = repos.parent()
        && cache_key_for_dir(inferred_home, dir).is_some()
        && let Some((_, rec)) = lookup_by_path(inferred_home, dir)
    {
        return Some(rec.wt_id);
    }
    None
}

/// Acquires the `repo_lock` matching `dir`'s shared bare cache, or `None` for standalone clones.
pub async fn repo_lock_for_dir(home: &Path, store: &RepoStore, dir: &Path) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    let key = cache_key_for_dir(home, dir)?;
    Some(store.repo_lock(&key).lock_owned().await)
}


fn sanitize_branch_segment(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if ch == '_' {
            out.push('_');
            prev_dash = false;
        } else if (ch == '-' || ch.is_whitespace() || ch == '/') && !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 24 {
            break;
        }
    }
    out.trim_matches(['-', '.']).to_string()
}

fn id_prefix(id: &str) -> String {
    let s: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(8).collect();
    if s.is_empty() { "id".into() } else { s.to_ascii_lowercase() }
}

async fn valid_branch_name(cache: &Path, name: &str) -> bool {
    git::git_output(cache, &["check-ref-format", "--branch", name], &[], None).await.is_ok_and(|o| o.status.success())
}

async fn local_branch_exists(cache: &Path, name: &str) -> bool {
    git(cache, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")]).await.is_ok()
}

async fn remote_branch_exists(cache: &Path, name: &str) -> bool {
    git(cache, &["show-ref", "--verify", "--quiet", &format!("refs/remotes/origin/{name}")]).await.is_ok()
}

async fn unique_local_branch(cache: &Path, base: &str) -> String {
    if !local_branch_exists(cache, base).await {
        return base.to_string();
    }
    for n in 2u32.. {
        let candidate = format!("{base}-{n}");
        if !local_branch_exists(cache, &candidate).await {
            return candidate;
        }
    }
    unreachable!("infinite range")
}

struct BranchPlan {
    branch: String,
    create: bool,
    track: bool,
    start_point: Option<String>,
}

fn normalized_work_branch(repo: &RepoSpec) -> Option<String> {
    repo.work_branch.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

async fn plan_branch(
    home: &Path,
    cache: &Path,
    group_id: &str,
    bot_id: &str,
    names: &WorkspaceNames,
    repo: &RepoSpec,
    self_dir: &Path,
) -> Result<BranchPlan, WorktreeError> {
    let base_ref = format!("origin/{}", repo.branch);
    let Some(wb) = normalized_work_branch(repo) else {
        let sg = sanitize_branch_segment(&names.group);
        let sb = sanitize_branch_segment(&names.bot);
        let fallback = format!("gg/{}-{}", id_prefix(group_id), id_prefix(bot_id));
        let candidate = if !sg.is_empty() && !sb.is_empty() {
            let named = format!("gg/{sg}-{sb}");
            if valid_branch_name(cache, &named).await { named } else { fallback }
        } else {
            fallback
        };
        let branch = unique_local_branch(cache, &candidate).await;
        return Ok(BranchPlan { branch, create: true, track: false, start_point: Some(base_ref) });
    };
    let wb = wb.as_str();

    let entries = git::worktree_list(cache).await.map_err(WorktreeError::Other)?;
    let self_real = real_path(self_dir);
    let holder = entries
        .iter()
        .find(|e| !e.bare && !e.prunable && e.branch.as_deref() == Some(wb) && real_path(&e.path) != self_real);

    match holder {
        None => {
            // Adopting an unheld local `<wb>` is intentional: server-side validation warns when active groups collide
            // on `work_branch`, and once no worktree holds it the group can pick up its branch directly.
            if local_branch_exists(cache, wb).await {
                Ok(BranchPlan { branch: wb.to_string(), create: false, track: false, start_point: None })
            } else if remote_branch_exists(cache, wb).await {
                Ok(BranchPlan {
                    branch: wb.to_string(),
                    create: true,
                    track: true,
                    start_point: Some(format!("origin/{wb}")),
                })
            } else {
                Ok(BranchPlan { branch: wb.to_string(), create: true, track: false, start_point: Some(base_ref) })
            }
        }
        Some(h) => {
            let same_group = lookup_by_path(home, &h.path).is_some_and(|(_, rec)| rec.group_id == group_id);
            if !same_group {
                return Err(WorktreeError::BranchInUse { branch: wb.to_string(), holder_path: h.path.clone() });
            }
            let sb = sanitize_branch_segment(&names.bot);
            let fallback = format!("{wb}--{}", id_prefix(bot_id));
            let candidate = if !sb.is_empty() {
                let named = format!("{wb}--{sb}");
                if valid_branch_name(cache, &named).await { named } else { fallback }
            } else {
                fallback
            };
            let branch = unique_local_branch(cache, &candidate).await;
            let start = if local_branch_exists(cache, wb).await {
                format!("refs/heads/{wb}")
            } else if remote_branch_exists(cache, wb).await {
                format!("origin/{wb}")
            } else {
                base_ref
            };
            Ok(BranchPlan { branch, create: true, track: false, start_point: Some(start) })
        }
    }
}

/// Atomically provisions a linked worktree at `dir` (or falls back to `clone --reference --dissociate` if the base
/// branch declares `.gitmodules`).
#[allow(clippy::too_many_arguments)]
pub async fn provision_worktree(
    home: &Path,
    store: &RepoStore,
    group_id: &str,
    bot_id: &str,
    names: &WorkspaceNames,
    repo: &RepoSpec,
    dir: &Path,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Provisioned, WorktreeError> {
    let cache = ensure_cache(home, store, repo, cancel).await?;
    let key = cache_key(&repo.url);
    let layout_key = layout::key(group_id, bot_id, Some(&repo.id));
    let id = wt_id(&layout_key);

    if !remote_branch_exists(&cache, &repo.branch).await {
        return Err(WorktreeError::Access(Failure {
            reason: RepoAccessReason::BranchMissing,
            detail: t!("分支 {branch} 不存在", branch = repo.branch),
        }));
    }

    let target_branch = normalized_work_branch(repo).unwrap_or_else(|| repo.branch.clone());
    let start_ref = if normalized_work_branch(repo).is_some() && remote_branch_exists(&cache, &target_branch).await {
        format!("origin/{target_branch}")
    } else {
        format!("origin/{}", repo.branch)
    };
    let target_commit = crate::workspace::submodule::resolve_target_commit(&cache, &start_ref)
        .await
        .map_err(WorktreeError::Other)?;
    let layout = crate::workspace::submodule::inspect_commit(&cache, &target_commit)
        .await
        .map_err(WorktreeError::Other)?;
    if matches!(layout, crate::workspace::submodule::TargetLayout::Submodules(_)) {
        return clone_with_reference(
            home,
            store,
            &cache,
            &key,
            &layout_key,
            &id,
            group_id,
            bot_id,
            repo,
            &target_branch,
            &target_commit,
            dir,
            cancel,
        )
        .await;
    }

    let lock = store.repo_lock(&key);
    let _guard = tokio::select! {
        _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
        guard = lock.lock() => guard,
    };

    let parent = dir.parent().expect("worktree path has a parent");
    tokio::fs::create_dir_all(parent).await.map_err(|e| WorktreeError::Other(e.to_string()))?;

    let mut partial_os = dir.as_os_str().to_owned();
    partial_os.push(".partial");
    let partial = PathBuf::from(partial_os);
    let partial_str = partial.to_string_lossy().into_owned();
    let dir_str = dir.to_string_lossy().into_owned();

    // Clean only this target's stale `.partial` or missing-dir registration (never blanket `worktree prune`, which
    // would deregister sibling worktrees whose directories are temporarily absent).
    if let Ok(entries) = git::worktree_list(&cache).await {
        let partial_real = real_path(&partial);
        let dir_real = real_path(dir);
        for entry in entries.iter().filter(|e| !e.bare) {
            let ep = real_path(&entry.path);
            if ep == partial_real || ep == dir_real {
                let p = entry.path.to_string_lossy().into_owned();
                let _ = git(&cache, &["worktree", "remove", "--force", &p]).await;
            }
        }
    }
    if partial.exists() {
        let _ = tokio::fs::remove_dir_all(&partial).await;
    }

    if tokio::fs::try_exists(dir).await.unwrap_or(false) {
        tokio::fs::remove_dir_all(dir).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
    }

    let configured_wb = normalized_work_branch(repo);
    // If re-provisioning a workspace whose directory disappeared, reuse its previously assigned local branch when it
    // still exists and no other worktree holds it so local commits are not orphaned.
    let reused = if let Some(prev) = lookup_record(home, &layout_key)
        && prev.backing == Backing::Worktree.as_str()
        && prev.configured_work_branch == configured_wb
        && local_branch_exists(&cache, &prev.assigned_branch).await
    {
        let dir_real = real_path(dir);
        let held_elsewhere = git::worktree_list(&cache).await.unwrap_or_default().into_iter().any(|e| {
            !e.bare
                && !e.prunable
                && e.branch.as_deref() == Some(prev.assigned_branch.as_str())
                && real_path(&e.path) != dir_real
        });
        (!held_elsewhere).then_some(BranchPlan {
            branch: prev.assigned_branch,
            create: false,
            track: false,
            start_point: None,
        })
    } else {
        None
    };

    let plan = match reused {
        Some(p) => p,
        None => plan_branch(home, &cache, group_id, bot_id, names, repo, dir).await?,
    };
    let mut add_args: Vec<&str> = vec!["worktree", "add", "-q"];
    if plan.create {
        add_args.push("-b");
        add_args.push(&plan.branch);
        add_args.push(if plan.track { "--track" } else { "--no-track" });
        add_args.push(&partial_str);
        if let Some(start) = plan.start_point.as_deref() {
            add_args.push(start);
        }
    } else {
        add_args.push(&partial_str);
        add_args.push(&plan.branch);
    }
    if let Err(e) = git(&cache, &add_args).await {
        let _ = git(&cache, &["worktree", "remove", "--force", &partial_str]).await;
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(WorktreeError::Other(e));
    }

    if let Err(e) = git(&cache, &["worktree", "move", &partial_str, &dir_str]).await {
        let _ = git(&cache, &["worktree", "remove", "--force", &partial_str]).await;
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(WorktreeError::Other(e));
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
        configured_work_branch: configured_wb,
        last_fingerprint: Some(fp),
    };
    save_record(home, &layout_key, record).map_err(|e| WorktreeError::Other(e.to_string()))?;

    Ok(Provisioned { backing: Backing::Worktree, branch: plan.branch, wt_id: id, cache_key: key })
}

/// server never reports `ready` on a stale branch.
pub async fn maybe_switch_work_branch(
    home: &Path,
    store: &RepoStore,
    layout_key: &str,
    names: &WorkspaceNames,
    dir: &Path,
    repo: &RepoSpec,
) -> Result<bool, WorktreeError> {
    let Some(mut record) = lookup_record(home, layout_key).or_else(|| lookup_by_path(home, dir).map(|(_, r)| r)) else {
        return Ok(false);
    };
    if record.backing != Backing::Worktree.as_str() {
        return Ok(false);
    }
    let Some(new_wb) = normalized_work_branch(repo) else {
        if record.configured_work_branch.is_some() {
            record.configured_work_branch = None;
            let _ = save_record(home, layout_key, record);
        }
        return Ok(false);
    };
    if record.configured_work_branch.as_deref() == Some(new_wb.as_str()) {
        return Ok(false);
    }
    let current = git::branch(dir).await;
    let sb = sanitize_branch_segment(&names.bot);
    let derived_named = (!sb.is_empty()).then(|| format!("{new_wb}--{sb}"));
    let derived_id = format!("{new_wb}--{}", id_prefix(&record.bot_id));
    let already_on_target = current.as_deref() == Some(new_wb.as_str())
        || derived_named.as_deref().is_some_and(|d| current.as_deref() == Some(d))
        || current.as_deref() == Some(derived_id.as_str());
    if already_on_target {
        if let Some(cur) = current {
            record.assigned_branch = cur;
        }
        record.configured_work_branch = Some(new_wb);
        save_record(home, layout_key, record).map_err(|e| WorktreeError::Other(e.to_string()))?;
        return Ok(false);
    }
    let dirty = !git(dir, &["status", "--porcelain"]).await?.trim().is_empty();
    if dirty {
        return Err(WorktreeError::Other(t!(
            "工作区有未提交修改，无法切换到工作分支 {branch}，请先提交、贮藏或清理后再重试",
            branch = new_wb
        )));
    }
    if current.as_deref() != Some(record.assigned_branch.as_str()) {
        return Err(WorktreeError::Other(match current {
            Some(cur) => t!(
                "当前位于分支 {current}（非原工作分支 {assigned}），无法自动切换到 {target}，请手动切换后再重试",
                current = cur,
                assigned = record.assigned_branch,
                target = new_wb
            ),
            None => t!(
                "当前处于游离 HEAD 状态，无法自动切换到工作分支 {target}，请先切回分支后再重试",
                target = new_wb
            ),
        }));
    }
    let Some(cache) = git::resolve_common_dir(dir) else {
        return Err(WorktreeError::Other(t!("无法定位共享仓库缓存，请修复工作区后再试").into()));
    };

    let lock = store.repo_lock(&record.cache_key);
    let _guard = lock.lock().await;
    let plan = plan_branch(home, &cache, &record.group_id, &record.bot_id, names, repo, dir).await?;
    if plan.branch == record.assigned_branch {
        record.configured_work_branch = Some(new_wb);
        let _ = save_record(home, layout_key, record);
        return Ok(false);
    }
    if plan.create {
        let track_flag = if plan.track { "--track" } else { "--no-track" };
        let start = plan.start_point.as_deref().unwrap_or("HEAD");
        git(dir, &["switch", "-q", "-c", &plan.branch, track_flag, start]).await?;
    } else {
        git(dir, &["switch", "-q", &plan.branch]).await?;
    }
    record.assigned_branch = plan.branch;
    record.configured_work_branch = Some(new_wb);
    save_record(home, layout_key, record).map_err(|e| WorktreeError::Other(e.to_string()))?;
    Ok(true)
}

fn write_idle_since(cache: &Path, now: SystemTime) {
    let secs = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let _ = std::fs::write(cache.join(IDLE_MARKER), secs.to_string());
}

/// Safely removes a linked worktree under `repo_lock`, cleans `refs/gonggong/<wtId>/*`, forgets `worktrees.json`,
/// and stamps `<cache>/gg-idle-since` when no linked worktrees remain.
pub async fn remove_worktree(home: &Path, store: &RepoStore, dir: &Path) -> Result<(), String> {
    let key = lookup_by_path(home, dir).map(|(_, r)| r.cache_key).or_else(|| cache_key_for_dir(home, dir));
    let _guard = match &key {
        Some(k) => Some(store.repo_lock(k).lock_owned().await),
        None => None,
    };
    let home = home.to_path_buf();
    let dir = dir.to_path_buf();
    tokio::task::spawn_blocking(move || remove_worktree_unlocked(&home, &dir)).await.map_err(|e| e.to_string())?
}

/// Synchronous variant of [`remove_worktree`] for `workspace::listing::delete` (caller holds `repo_lock` when async).
pub(crate) fn remove_worktree_blocking(home: &Path, dir: &Path) -> Result<(), String> {
    remove_worktree_unlocked(home, dir)
}

fn remove_worktree_unlocked(home: &Path, dir: &Path) -> Result<(), String> {
    let record = lookup_by_path(home, dir).map(|(_, r)| r);
    let cache = git::resolve_common_dir(dir);
    let id = record.as_ref().map(|r| r.wt_id.clone());

    let run = |cwd: &Path, args: &[&str]| {
        crate::proc::command("git")
            .arg("-C")
            .arg(cwd)
            .args(["-c", "core.quotePath=false"])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
    };

    if let Some(cache) = cache.filter(|c| c.is_dir()) {
        let dir_str = dir.to_string_lossy().into_owned();
        let _ = run(&cache, &["worktree", "remove", "--force", &dir_str]);
        if dir.exists() {
            std::fs::remove_dir_all(dir).map_err(|e| t!("删除失败：{e}", e = e))?;
            let _ = run(&cache, &["worktree", "remove", "--force", &dir_str]);
        }
        if let Some(wt_id) = id {
            let prefix = format!("refs/gonggong/{wt_id}/");
            if let Ok(out) = run(&cache, &["for-each-ref", "--format=%(refname)", &prefix])
                && out.status.success()
            {
                for r in String::from_utf8_lossy(&out.stdout).lines().map(str::trim).filter(|s| !s.is_empty()) {
                    let _ = run(&cache, &["update-ref", "-d", r]);
                }
            }
        }
        if let Ok(out) = run(&cache, &["worktree", "list", "--porcelain"])
            && out.status.success()
        {
            let entries = git::parse_worktree_list(&String::from_utf8_lossy(&out.stdout));
            if !entries.iter().any(|e| !e.bare && !e.prunable) {
                write_idle_since(&cache, SystemTime::now());
            }
        }
    } else if dir.exists() {
        std::fs::remove_dir_all(dir).map_err(|e| t!("删除失败：{e}", e = e))?;
    }

    let _ = forget_record_by_path(home, dir);
    Ok(())
}
