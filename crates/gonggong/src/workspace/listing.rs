//! Workspace listing, size calculation, git change counts, disk usage, deletion and backups.
use super::{legacy_clone, managed_root};
use crate::coalesce::Coalesce;
use crate::config::Config;
use crate::git::{self, git};
use crate::layout;
use crate::protocol::WorkspaceKind;
use crate::t;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tokio::time::Instant;

/// Stops a size walk on huge trees; the result is then a lower bound.
pub(super) const SIZE_MAX_ENTRIES: usize = 500_000;
/// Bounded worker count for parallel `dir_size` walks and `git` change probes across workspaces.
const LIST_CONCURRENCY: usize = 8;

/// A (group, bot) pair of this machine as the server knows it (`GET /api/daemon/workspaces`, DaemonWorkspaceDto).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    pub group_id: String,
    pub group_name: String,
    pub group_kind: String,
    pub bot_id: String,
    pub bot_name: String,
    pub kind: WorkspaceKind,
    pub cd_path: Option<String>,
    pub repo_id: Option<String>,
    /// The group's extra repos, cloned beside the repo.
    #[serde(default)]
    pub extra_repo_ids: Vec<String>,
    pub removed: bool,
    pub running: bool,
}

pub async fn fetch_pairs(config: &Config) -> anyhow::Result<Vec<Pair>> {
    let url = format!("{}/api/daemon/workspaces", config.server.trim_end_matches('/'));
    let res = crate::tls::http(config)?.get(url).bearer_auth(&config.token).send().await?;
    Ok(crate::bots::ok(res).await?.json().await?)
}

/// 改回托管: the server treats it as `/cd @bot --reset` from the bot owner.
pub async fn reset_cd(config: &Config, group: &str, bot: &str) -> anyhow::Result<()> {
    let url = format!("{}/api/daemon/workspaces/{group}/{bot}/reset-cd", config.server.trim_end_matches('/'));
    let res = crate::tls::http(config)?.post(url).bearer_auth(&config.token).send().await?;
    crate::bots::ok(res).await.map(drop)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Managed,
    /// Managed dir of a group without a repo (`_empty`).
    Empty,
    Cd,
    Isolated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryState {
    Running,
    Idle,
    /// The bot left the group (or the group / bot is gone): the dir only takes space.
    Removed,
    /// The pair is active but works elsewhere now (/cd bound, or the group switched repos).
    Unused,
}

/// One row of the 工作区 page. Names are `None` for dirs the server no longer knows about.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub group_id: String,
    pub group_name: Option<String>,
    pub dm: bool,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub kind: EntryKind,
    pub path: PathBuf,
    /// Bytes on disk; `None` for /cd dirs, which are the owner's own checkout.
    pub size: Option<u64>,
    pub state: EntryState,
    /// When a turn last started in it (ms since epoch), see [`touch_used`]; `None` when never recorded or a /cd dir.
    #[serde(default)]
    pub last_used_at: Option<u64>,
    /// Filled in by [`changes`]; `None` without a repo or for /cd dirs.
    #[serde(default)]
    pub changes: Option<Changes>,
    /// `"clone"` or `"worktree"` when backed by a git repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backing: Option<String>,
    /// Shared bare cache key when backed by a linked worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_key: Option<String>,
}

/// Work in a clone that is on no remote yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Changes {
    pub uncommitted: u64,
    pub unpushed: u64,
}

/// The volume holding the daemon home.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Disk {
    pub free: u64,
    pub total: u64,
}

impl Entry {
    pub fn deletable(&self) -> bool {
        matches!(self.kind, EntryKind::Managed | EntryKind::Empty)
            && matches!(self.state, EntryState::Removed | EntryState::Unused)
    }

    /// `私聊` for DMs; the id when the server no longer knows the group.
    pub fn group_label(&self) -> String {
        match (&self.group_name, self.dm) {
            (_, true) => t!("私聊").into(),
            (Some(name), false) => name.clone(),
            (None, false) => self.group_id.clone(),
        }
    }

    pub fn bot_label(&self) -> &str {
        self.bot_name.as_deref().unwrap_or(&self.bot_id)
    }

    /// `<group>/<bot>` (using `/` or `×`, with DM aliases) or an exact workspace path.
    pub fn matches(&self, target: &str) -> bool {
        let trimmed = target.trim();
        if trimmed.is_empty() {
            return false;
        }
        if self.path == Path::new(trimmed) {
            return true;
        }
        let Some((g, b)) = split_group_bot(trimmed) else { return false };
        let group_ok = g == self.group_id
            || self.group_name.as_deref() == Some(g)
            || (self.dm && (g == "私聊" || g.eq_ignore_ascii_case("dm") || g.eq_ignore_ascii_case("direct chat")));
        let bot_ok = b == self.bot_id || self.bot_name.as_deref() == Some(b);
        group_ok && bot_ok
    }

    pub fn kind_label(&self) -> &'static str {
        match self.kind {
            EntryKind::Managed => t!("托管"),
            EntryKind::Empty => t!("托管 · 无仓库"),
            EntryKind::Cd => t!("本机目录"),
            EntryKind::Isolated => t!("独立工作区"),
        }
    }

    pub fn state_label(&self) -> String {
        let size = self.size.map(|s| format!(" · {}", human_size(s))).unwrap_or_default();
        match self.state {
            EntryState::Running => t!("运行中").into(),
            EntryState::Idle => t!("空闲").into(),
            EntryState::Removed => t!("已移出{size}", size = size),
            EntryState::Unused => t!("未使用{size}", size = size),
        }
    }
}

fn split_group_bot(target: &str) -> Option<(&str, &str)> {
    let (g, b) = target.split_once('/').or_else(|| target.split_once('×'))?;
    Some((g.trim(), b.trim()))
}

/// Metadata for every workspace of this machine without walking directory sizes.
pub fn list_meta(home: &Path, pairs: &[Pair]) -> Vec<Entry> {
    let by_pair: HashMap<(&str, &str), &Pair> = pairs.iter().map(|p| ((&*p.group_id, &*p.bot_id), p)).collect();
    let placed = layout::read(home);
    let wt_records = super::worktree::read_records(home);
    let wt_by_path: HashMap<PathBuf, &super::worktree::WorktreeRecord> =
        wt_records.values().map(|r| (real(&r.path), r)).collect();
    // Its named dir once there (or nothing is left to move), else its dir in the id layout.
    let managed = |group: &str, bot: &str, repo_id: Option<&str>| {
        let old = managed_root(home, group, bot, repo_id);
        match placed.get(&layout::key(group, bot, repo_id)) {
            Some(dir) if dir.exists() || !old.exists() => dir.clone(),
            _ => old,
        }
    };
    let mut claimed = HashSet::new();
    let mut entries = vec![];
    for p in pairs.iter().filter(|p| !p.removed) {
        let (kind, path) = match (p.kind, &p.cd_path) {
            (WorkspaceKind::Cd, Some(cd)) => (EntryKind::Cd, PathBuf::from(cd)),
            _ => (
                if p.repo_id.is_some() { EntryKind::Managed } else { EntryKind::Empty },
                managed(&p.group_id, &p.bot_id, p.repo_id.as_deref()),
            ),
        };
        claimed.insert(real(&path));
        let state = if p.running { EntryState::Running } else { EntryState::Idle };
        entries.push(entry(home, &wt_by_path, &p.group_id, &p.bot_id, Some(p), kind, path, None, state));
        for id in &p.extra_repo_ids {
            let path = managed(&p.group_id, &p.bot_id, Some(id));
            claimed.insert(real(&path));
            entries.push(entry(
                home,
                &wt_by_path,
                &p.group_id,
                &p.bot_id,
                Some(p),
                EntryKind::Managed,
                path,
                None,
                state,
            ));
        }
    }
    let named = placed.iter().filter(|(_, dir)| dir.is_dir()).filter_map(|(key, dir)| {
        let (group, bot) = layout::pair(key)?;
        Some((group.to_string(), bot.to_string(), dir.clone()))
    });
    for (group, bot, path) in managed_dirs(&home.join("workspaces")).into_iter().chain(named) {
        if claimed.contains(&real(&path)) {
            continue;
        }
        let pair = by_pair.get(&(&*group, &*bot)).copied();
        let state = if pair.is_some_and(|p| !p.removed) { EntryState::Unused } else { EntryState::Removed };
        let kind = if path.ends_with("_empty") { EntryKind::Empty } else { EntryKind::Managed };
        entries.push(entry(home, &wt_by_path, &group, &bot, pair, kind, path, None, state));
    }
    for e in super::instance::list_instance_entries(home, pairs) {
        if claimed.insert(real(&e.path)) {
            entries.push(e);
        }
    }
    entries
}

/// Computes `dir_size` for `paths` in parallel using up to `LIST_CONCURRENCY` worker threads, preserving order.
fn parallel_sizes(paths: &[PathBuf]) -> Vec<u64> {
    if paths.len() <= 1 {
        return paths.iter().map(|p| dir_size(p, SIZE_MAX_ENTRIES)).collect();
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(LIST_CONCURRENCY)
        .min(paths.len())
        .max(1);
    let next = AtomicUsize::new(0);
    let mut results = vec![0u64; paths.len()];
    let slots: Vec<std::sync::atomic::AtomicU64> =
        (0..paths.len()).map(|_| std::sync::atomic::AtomicU64::new(0)).collect();
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= paths.len() {
                        break;
                    }
                    let bytes = dir_size(&paths[i], SIZE_MAX_ENTRIES);
                    slots[i].store(bytes, Ordering::Relaxed);
                }
            });
        }
    });
    for (dst, slot) in results.iter_mut().zip(slots) {
        *dst = slot.into_inner();
    }
    results
}

/// Every workspace of this machine: the server's active pairs plus whatever managed dirs are left on disk, in the
/// named layout (as recorded) and the id layout. Sizes are walked in parallel across workspaces.
pub fn list(home: &Path, pairs: &[Pair]) -> Vec<Entry> {
    let mut entries = list_meta(home, pairs);
    let targets: Vec<(usize, PathBuf)> =
        entries.iter().enumerate().filter(|(_, e)| e.kind != EntryKind::Cd).map(|(i, e)| (i, e.path.clone())).collect();
    let paths: Vec<PathBuf> = targets.iter().map(|(_, p)| p.clone()).collect();
    for ((i, _), size) in targets.into_iter().zip(parallel_sizes(&paths)) {
        entries[i].size = Some(size);
    }
    entries
}

pub const IDLE_SIZE_TTL: Duration = Duration::from_secs(300);
pub const RUNNING_SIZE_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Copy)]
struct CachedSize {
    bytes: u64,
    at: Instant,
    last_used_at: Option<u64>,
    running: bool,
}

/// Caches per-workspace byte totals so periodic UI polls do not re-walk unchanged directory trees.
#[derive(Clone, Default)]
pub struct SizeCache {
    #[cfg(test)]
    walks: Arc<AtomicUsize>,
    inner: Arc<Mutex<HashMap<PathBuf, CachedSize>>>,
}

impl SizeCache {
    pub fn fill_sizes(&self, entries: &mut [Entry]) {
        let mut targets = Vec::new();
        let mut live = HashSet::with_capacity(entries.len());
        {
            let cache = self.inner.lock().unwrap();
            for (i, e) in entries.iter_mut().enumerate() {
                if e.kind == EntryKind::Cd {
                    continue;
                }
                live.insert(e.path.clone());
                let running = e.state == EntryState::Running;
                let ttl = if running { RUNNING_SIZE_TTL } else { IDLE_SIZE_TTL };
                if let Some(c) = cache.get(&e.path)
                    && c.last_used_at == e.last_used_at
                    && !(c.running && !running)
                    && c.at.elapsed() < ttl
                {
                    e.size = Some(c.bytes);
                } else {
                    targets.push((i, e.path.clone()));
                }
            }
        }
        let paths: Vec<PathBuf> = targets.iter().map(|(_, p)| p.clone()).collect();
        let sizes = parallel_sizes(&paths);
        #[cfg(test)]
        self.walks.fetch_add(paths.len(), Ordering::Relaxed);
        let now = Instant::now();
        let mut cache = self.inner.lock().unwrap();
        cache.retain(|p, _| live.contains(p));
        for ((i, path), bytes) in targets.into_iter().zip(sizes) {
            let e = &mut entries[i];
            e.size = Some(bytes);
            cache.insert(
                path,
                CachedSize { bytes, at: now, last_used_at: e.last_used_at, running: e.state == EntryState::Running },
            );
        }
    }

    pub fn list(&self, home: &Path, pairs: &[Pair]) -> Vec<Entry> {
        let mut entries = list_meta(home, pairs);
        self.fill_sizes(&mut entries);
        entries
    }

    pub fn invalidate(&self, path: &Path) {
        self.inner.lock().unwrap().remove(path);
    }

    #[cfg(test)]
    fn walks(&self) -> usize {
        self.walks.load(Ordering::Relaxed)
    }
}

type WebListing = Result<(Vec<Entry>, Option<Disk>), String>;

/// Coalesces concurrent workspace scans and reuses [`SizeCache`] across desktop and web refreshes.
#[derive(Default)]
pub struct ListingCache {
    sizes: SizeCache,
    desktop: Coalesce<(), (Vec<Entry>, bool)>,
    web: Coalesce<(), WebListing>,
}

impl ListingCache {
    pub async fn entries<F>(&self, home: &Path, fetch: F) -> (Vec<Entry>, bool)
    where
        F: Future<Output = Option<Vec<Pair>>> + Send + 'static,
    {
        let home = home.to_path_buf();
        let sizes = self.sizes.clone();
        self.desktop
            .run((), async move {
                let pairs = fetch.await;
                let offline = pairs.is_none();
                let pairs = pairs.unwrap_or_default();
                let list = tokio::task::spawn_blocking(move || sizes.list(&home, &pairs)).await;
                (list.unwrap_or_default(), offline)
            })
            .await
    }

    pub(super) async fn for_web(&self, home: PathBuf, config: Option<Config>) -> WebListing {
        let sizes = self.sizes.clone();
        self.run_web(async move {
            let config = config.ok_or_else(|| t!("尚未登录服务器，请先执行 gg login").to_string())?;
            let pairs = fetch_pairs(&config).await.map_err(|e| t!("读取工作区失败：{e}", e = e))?;
            list_with_sizes(home, pairs, sizes).await
        })
        .await
    }

    pub(super) async fn run_web(&self, compute: impl Future<Output = WebListing> + Send + 'static) -> WebListing {
        self.web.run((), compute).await
    }

    pub fn invalidate(&self, path: &Path) {
        self.sizes.invalidate(path);
    }
}

#[allow(clippy::too_many_arguments)]
fn entry(
    home: &Path,
    wt_by_path: &HashMap<PathBuf, &super::worktree::WorktreeRecord>,
    group: &str,
    bot: &str,
    pair: Option<&Pair>,
    kind: EntryKind,
    path: PathBuf,
    size: Option<u64>,
    state: EntryState,
) -> Entry {
    let (backing, cache_key) = if kind == EntryKind::Managed {
        let clone_dir = clone_in(&path);
        if let Some(rec) = wt_by_path.get(&real(&clone_dir)) {
            let key = (rec.backing == "worktree").then(|| rec.cache_key.clone());
            (Some(rec.backing.clone()), key)
        } else if git::is_linked_worktree(&clone_dir) {
            (Some("worktree".into()), super::worktree::cache_key_for_dir(home, &clone_dir))
        } else if git::is_repo(&clone_dir) {
            (Some("clone".into()), None)
        } else {
            (None, None)
        }
    } else {
        (None, None)
    };
    Entry {
        group_id: group.into(),
        group_name: pair.map(|p| p.group_name.clone()),
        dm: pair.is_some_and(|p| p.group_kind == "dm"),
        bot_id: bot.into(),
        bot_name: pair.map(|p| p.bot_name.clone()),
        kind,
        last_used_at: (kind != EntryKind::Cd).then(|| last_used(&path)).flatten(),
        path,
        size,
        state,
        changes: None,
        backing,
        cache_key,
    }
}

/// Both layouts' roots: `<root>/<group>/<bot>/<leaf>` is a managed workspace.
fn trees(home: &Path) -> [PathBuf; 2] {
    [home.join("workspaces"), layout::root(home)]
}

/// `<root>/<group>/<bot>/.<leaf>.used`, beside the workspace so neither git nor the agent sees it; None when `dir` is
/// not inside a managed workspace.
pub(super) fn used_marker(home: &Path, dir: &Path) -> Option<PathBuf> {
    trees(home).into_iter().find_map(|root| {
        let rel = dir.strip_prefix(&root).ok()?;
        let parts: Vec<_> = rel.components().take(3).collect();
        let [Component::Normal(g), Component::Normal(b), Component::Normal(leaf)] = parts[..] else { return None };
        Some(root.join(g).join(b).join(format!(".{}.used", leaf.to_string_lossy())))
    })
}

/// Records that a turn starts in `dir` (a managed workspace or its clone); /cd dirs are left alone.
pub fn touch_used(home: &Path, dir: &Path) {
    if let Some(marker) = used_marker(home, dir) {
        let _ = std::fs::write(marker, b"");
    }
}

fn last_used(path: &Path) -> Option<u64> {
    let marker = path.parent()?.join(format!(".{}.used", path.file_name()?.to_string_lossy()));
    let at = std::fs::metadata(marker).ok()?.modified().ok()?;
    Some(at.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// The clone a managed workspace dir holds: the dir itself in the old layout and for `_empty`, else its one clone.
pub(super) fn clone_in(root: &Path) -> PathBuf {
    if legacy_clone(root) {
        return root.to_path_buf();
    }
    let mut clones: Vec<PathBuf> = subdirs(root)
        .filter(|(name, p)| !name.ends_with(".partial") && p.join(".git").exists())
        .map(|(_, p)| p)
        .collect();
    if clones.len() == 1 { clones.remove(0) } else { root.to_path_buf() }
}

/// Uncommitted files and commits on no remote (any local branch or HEAD) in a managed clone; None without a repo,
/// Err when git cannot tell.
pub async fn changes(entry: &Entry) -> Result<Option<Changes>, String> {
    if !matches!(entry.kind, EntryKind::Managed | EntryKind::Isolated) {
        return Ok(None);
    }
    let dir = clone_in(&entry.path);
    if !git::is_repo(&dir) {
        return Ok(None);
    }
    // Linked worktrees share local branches across siblings; count only HEAD so sibling groups don't inflate warnings.
    let unpushed_args: &[&str] = if git::is_linked_worktree(&dir) {
        &["rev-list", "--count", "--ignore-missing", "HEAD", "--not", "--remotes"]
    } else {
        &["rev-list", "--count", "--ignore-missing", "HEAD", "--branches", "--not", "--remotes"]
    };
    let (status, unpushed) = tokio::join!(git(&dir, &["status", "--porcelain"]), git(&dir, unpushed_args));
    let status = status?;
    let unpushed = unpushed?.trim().parse().map_err(|e| format!("git rev-list: {e}"))?;
    Ok(Some(Changes { uncommitted: status.lines().count() as u64, unpushed }))
}

/// The volume holding `home`.
pub fn disk(home: &Path) -> Option<Disk> {
    let volume = home.ancestors().find(|p| p.exists())?;
    Some(Disk { free: fs4::available_space(volume).ok()?, total: fs4::total_space(volume).ok()? })
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

pub(super) fn subdirs(dir: &Path) -> impl Iterator<Item = (String, PathBuf)> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| {
        let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
        is_dir.then(|| (e.file_name().to_string_lossy().into_owned(), e.path()))
    })
}

/// `<root>/<group>/<bot>/<repo | _empty>` dirs, holding the clone or (old layout) being it; symlinks, interrupted
/// clones (`*.partial`) and interrupted moves (`*.moving`) are not workspaces.
fn managed_dirs(root: &Path) -> Vec<(String, String, PathBuf)> {
    let mut out = vec![];
    for (group, g) in subdirs(root) {
        for (bot, b) in subdirs(&g) {
            let leaves = subdirs(&b).filter(|(name, _)| !name.ends_with(".partial") && !name.ends_with(".moving"));
            out.extend(leaves.map(|(_, path)| (group.clone(), bot.clone(), path)));
        }
    }
    out.sort_by(|a, b| a.2.cmp(&b.2));
    out
}

/// Apparent size of a tree without following symlinks, stopping after `max_entries`.
pub fn dir_size(path: &Path, max_entries: usize) -> u64 {
    let (mut total, mut seen, mut stack) = (0, 0, vec![path.to_path_buf()]);
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            seen += 1;
            if seen > max_entries {
                return total;
            }
            // DirEntry metadata does not follow symlinks: a link is neither, so neither its target nor its own size counts.
            match e.metadata() {
                Ok(m) if m.is_dir() => stack.push(e.path()),
                Ok(m) if m.is_file() => total += m.len(),
                _ => {}
            }
        }
    }
    total
}

/// Deletes a removed / unused managed workspace: never a /cd dir, an active one, or anything but a real dir at
/// `<root>/<group>/<bot>/<leaf>` of either layout. Emptied bot and group dirs go too.
pub fn delete(home: &Path, entry: &Entry) -> Result<(), String> {
    if !entry.deletable()
        || entry.kind == EntryKind::Isolated
        || super::instance::is_protected_instance_path(home, &entry.path)
    {
        return Err(t!("只能删除已移出或未使用的托管工作区").into());
    }
    let inside = trees(home).iter().any(|root| {
        entry.path.strip_prefix(root).is_ok_and(|rel| {
            rel.components().count() == 3 && rel.components().all(|c| matches!(c, Component::Normal(_)))
        })
    });
    let is_dir = std::fs::symlink_metadata(&entry.path).is_ok_and(|m| m.is_dir());
    if !inside || !is_dir {
        return Err(t!("不是托管工作区目录：{path}", path = entry.path.display()));
    }
    let clone = clone_in(&entry.path);
    if git::is_linked_worktree(&entry.path) {
        super::worktree::remove_worktree_blocking(home, &entry.path)?;
    } else if clone != entry.path && git::is_linked_worktree(&clone) {
        super::worktree::remove_worktree_blocking(home, &clone)?;
        if entry.path.exists() {
            std::fs::remove_dir_all(&entry.path).map_err(|e| t!("删除失败：{e}", e = e))?;
        }
    } else {
        std::fs::remove_dir_all(&entry.path).map_err(|e| t!("删除失败：{e}", e = e))?;
    }
    let _ = layout::forget(home, &entry.path);
    if let Some(marker) = used_marker(home, &entry.path) {
        let _ = std::fs::remove_file(marker);
    }
    for dir in entry.path.ancestors().skip(1).take(2) {
        if std::fs::remove_dir(dir).is_err() {
            break;
        }
    }
    Ok(())
}

/// Resolves workspace sizes and git change counts concurrently for `pairs`.
pub(super) async fn list_with_details(home: PathBuf, pairs: Vec<Pair>) -> Result<(Vec<Entry>, Option<Disk>), String> {
    list_with_sizes(home, pairs, SizeCache::default()).await
}

async fn list_with_sizes(
    home: PathBuf,
    pairs: Vec<Pair>,
    sizes: SizeCache,
) -> Result<(Vec<Entry>, Option<Disk>), String> {
    let (entries, disk) = tokio::task::spawn_blocking(move || {
        let entries = list_meta(&home, &pairs);
        (entries, disk(&home))
    })
    .await
    .map_err(|e| e.to_string())?;

    let change_targets: Vec<(usize, Entry)> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| matches!(e.kind, EntryKind::Managed | EntryKind::Isolated))
        .map(|(i, e)| (i, e.clone()))
        .collect();
    let mut sized = entries;
    let sizes_fut = tokio::task::spawn_blocking(move || {
        sizes.fill_sizes(&mut sized);
        sized
    });
    let changes_fut = futures_util::stream::iter(change_targets)
        .map(|(i, e)| async move { (i, changes(&e).await.ok().flatten()) })
        .buffer_unordered(LIST_CONCURRENCY)
        .collect::<Vec<_>>();

    let (entries, changed) = tokio::join!(sizes_fut, changes_fut);
    let mut entries = entries.map_err(|e| e.to_string())?;
    for (i, c) in changed {
        entries[i].changes = c;
    }
    Ok((entries, disk))
}

/// The 工作区 page for the web's 机器与 Bot: the server's pairs as the desktop app gets them, sizes walked off the
/// async runtime in parallel, each clone's unpushed work probed concurrently and the free space.
pub async fn list_for_web(home: PathBuf, config: Option<Config>) -> Result<(Vec<Entry>, Option<Disk>), String> {
    let config = config.ok_or_else(|| t!("尚未登录服务器，请先执行 gg login").to_string())?;
    let pairs = fetch_pairs(&config).await.map_err(|e| t!("读取工作区失败：{e}", e = e))?;
    list_with_details(home, pairs).await
}

/// Looks up one workspace row by `(group_id, bot_id, path)` using metadata only (no full disk/git scan).
pub(super) async fn fetch_row(
    home: PathBuf,
    config: Option<Config>,
    group_id: &str,
    bot_id: &str,
    path: &str,
) -> Result<Entry, String> {
    let config = config.ok_or_else(|| t!("尚未登录服务器，请先执行 gg login").to_string())?;
    let pairs = fetch_pairs(&config).await.map_err(|e| t!("读取工作区失败：{e}", e = e))?;
    let entries = tokio::task::spawn_blocking(move || list_meta(&home, &pairs)).await.map_err(|e| e.to_string())?;
    entries
        .into_iter()
        .find(|e| e.group_id == group_id && e.bot_id == bot_id && e.path == Path::new(path))
        .ok_or_else(|| t!("工作区不存在或已变化，请刷新").to_string())
}

/// A local backup under `<home>/backups` (overwritten local edits, interrupted leftovers); never uploaded.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// Relative to `<home>/backups`, e.g. `web-site/0923-1002`.
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub modified: Option<SystemTime>,
}

/// `<home>/backups/<scope>/<item>` plus loose files directly in `backups`, newest first.
pub fn backups(home: &Path) -> Vec<Backup> {
    let root = home.join("backups");
    let mut items = vec![];
    for e in std::fs::read_dir(&root).into_iter().flatten().flatten() {
        match e.file_type() {
            Ok(t) if t.is_dir() => {
                items.extend(std::fs::read_dir(e.path()).into_iter().flatten().flatten().map(|i| i.path()))
            }
            Ok(t) if t.is_file() => items.push(e.path()),
            _ => {}
        }
    }
    let mut out: Vec<Backup> = items
        .into_iter()
        .map(|path| {
            let meta = std::fs::symlink_metadata(&path).ok();
            let size = match &meta {
                Some(m) if m.is_dir() => dir_size(&path, SIZE_MAX_ENTRIES),
                Some(m) => m.len(),
                None => 0,
            };
            let name = path.strip_prefix(&root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            Backup { name, size, modified: meta.and_then(|m| m.modified().ok()), path }
        })
        .collect();
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.name.cmp(&b.name)));
    out
}

/// `412 MB`, `1.8 GB`: decimal units, like Finder.
pub fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let (mut v, mut unit) = (bytes as f64, 0);
    while v >= 1000.0 && unit < UNITS.len() - 1 {
        v /= 1000.0;
        unit += 1;
    }
    if unit == 0 || v >= 100.0 { format!("{v:.0} {}", UNITS[unit]) } else { format!("{v:.1} {}", UNITS[unit]) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &Path, bytes: usize) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![b'x'; bytes]).unwrap();
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    fn repo_at(root: &Path, dirty_files: usize) -> PathBuf {
        let dir = root.join("app");
        std::fs::create_dir_all(&dir).unwrap();
        git_in(&dir, &["init", "-q"]);
        file(&dir.join("a.txt"), 10);
        git_in(&dir, &["add", "."]);
        git_in(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
        for i in 0..dirty_files {
            file(&dir.join(format!("dirty-{i}.txt")), 5);
        }
        dir
    }

    fn pair(group: &str, kind: WorkspaceKind, repo_id: Option<&str>, cd_path: Option<&str>) -> Pair {
        Pair {
            group_id: group.into(),
            group_name: group.into(),
            group_kind: "group".into(),
            bot_id: "bw".into(),
            bot_name: "bw".into(),
            kind,
            cd_path: cd_path.map(String::from),
            repo_id: repo_id.map(String::from),
            extra_repo_ids: vec![],
            removed: false,
            running: false,
        }
    }

    #[test]
    fn list_meta_skips_sizing_while_list_fills_sizes_in_parallel_preserving_order() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        for i in 0..6 {
            file(&h.join(format!("workspaces/g{i}/bw/r{i}/data.bin")), (i + 1) * 100);
        }
        let cd_dir = h.join("my-cd");
        file(&cd_dir.join("big.bin"), 9999);
        let pairs = vec![
            pair("g0", WorkspaceKind::Managed, Some("r0"), None),
            pair("cdg", WorkspaceKind::Cd, None, Some(cd_dir.to_str().unwrap())),
            pair("g3", WorkspaceKind::Managed, Some("r3"), None),
        ];

        let meta = list_meta(h, &pairs);
        assert!(meta.iter().all(|e| e.size.is_none()), "list_meta must not walk disk sizes");

        let full = list(h, &pairs);
        let summary: Vec<_> = full.iter().map(|e| (e.group_id.as_str(), e.kind, e.size)).collect();
        assert_eq!(
            summary,
            vec![
                ("g0", EntryKind::Managed, Some(100)),
                ("cdg", EntryKind::Cd, None),
                ("g3", EntryKind::Managed, Some(400)),
                ("g1", EntryKind::Managed, Some(200)),
                ("g2", EntryKind::Managed, Some(300)),
                ("g4", EntryKind::Managed, Some(500)),
                ("g5", EntryKind::Managed, Some(600)),
            ]
        );
    }

    #[tokio::test]
    async fn list_with_details_computes_sizes_and_changes_concurrently_preserving_order() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        for i in 0..5 {
            repo_at(&h.join(format!("workspaces/g{i}/bw/r{i}")), i + 1);
        }
        file(&h.join("workspaces/empty/bw/_empty/note.txt"), 42);
        let cd_dir = h.join("local-cd");
        std::fs::create_dir_all(&cd_dir).unwrap();

        let pairs = vec![
            pair("g2", WorkspaceKind::Managed, Some("r2"), None),
            pair("cdg", WorkspaceKind::Cd, None, Some(cd_dir.to_str().unwrap())),
            pair("empty", WorkspaceKind::Managed, None, None),
        ];
        let (entries, disk) = list_with_details(h.to_path_buf(), pairs).await.unwrap();
        assert!(disk.is_some());
        let summary: Vec<_> = entries.iter().map(|e| (e.group_id.as_str(), e.size.is_some(), e.changes)).collect();
        assert_eq!(
            summary,
            vec![
                ("g2", true, Some(Changes { uncommitted: 3, unpushed: 1 })),
                ("cdg", false, None),
                ("empty", true, None),
                ("g0", true, Some(Changes { uncommitted: 1, unpushed: 1 })),
                ("g1", true, Some(Changes { uncommitted: 2, unpushed: 1 })),
                ("g3", true, Some(Changes { uncommitted: 4, unpushed: 1 })),
                ("g4", true, Some(Changes { uncommitted: 5, unpushed: 1 })),
            ]
        );
    }

    #[tokio::test]
    async fn workspaces_list_for_web_coalesces_concurrent_requests() {
        let home = tempfile::tempdir().unwrap();
        let ws = super::super::Workspaces::new(home.path().to_path_buf());
        let runs = std::sync::Arc::new(AtomicUsize::new(0));
        let scan = |runs: std::sync::Arc<AtomicUsize>, home: PathBuf| async move {
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            runs.fetch_add(1, Ordering::SeqCst);
            list_with_details(home, vec![]).await
        };
        let h = home.path().to_path_buf();
        let (a, b) = tokio::join!(
            ws.listings.run_web(scan(runs.clone(), h.clone())),
            ws.listings.run_web(scan(runs.clone(), h.clone()))
        );
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(runs.load(Ordering::SeqCst), 1, "concurrent list requests share one scan");
        assert!(ws.listings.run_web(scan(runs.clone(), h)).await.is_ok());
        assert_eq!(runs.load(Ordering::SeqCst), 2, "a later list request computes fresh data");
    }

    #[tokio::test(start_paused = true)]
    async fn size_cache_skips_idle_rewalks_and_refreshes_on_use_run_end_invalidate_or_ttl() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        file(&h.join("workspaces/g0/bw/r0/a.bin"), 100);
        file(&h.join("workspaces/g1/bw/r1/a.bin"), 200);
        let mut pairs = vec![
            pair("g0", WorkspaceKind::Managed, Some("r0"), None),
            pair("g1", WorkspaceKind::Managed, Some("r1"), None),
        ];
        let cache = SizeCache::default();

        let first = cache.list(h, &pairs);
        assert_eq!((first[0].size, first[1].size, cache.walks()), (Some(100), Some(200), 2));

        // Repeated 15s Overview polls reuse cached byte totals without walking idle workspace trees again.
        tokio::time::advance(Duration::from_secs(15)).await;
        let second = cache.list(h, &pairs);
        assert_eq!((second[0].size, second[1].size, cache.walks()), (Some(100), Some(200), 2));

        // A brand-new workspace on disk appears immediately and only its own directory is walked.
        file(&h.join("workspaces/g2/bw/r2/a.bin"), 300);
        let third = cache.list(h, &pairs);
        assert_eq!(third.len(), 3);
        assert_eq!((third[2].size, cache.walks()), (Some(300), 3));

        // A turn starting (touch_used) or running -> finishing refreshes only that workspace's size.
        touch_used(h, &h.join("workspaces/g0/bw/r0"));
        file(&h.join("workspaces/g0/bw/r0/b.bin"), 50);
        pairs[0].running = true;
        let during_run = cache.list(h, &pairs);
        assert_eq!((during_run[0].size, cache.walks()), (Some(150), 4));

        // While still running within RUNNING_SIZE_TTL, 15s polls do not re-walk it either.
        file(&h.join("workspaces/g0/bw/r0/c.bin"), 25);
        tokio::time::advance(Duration::from_secs(15)).await;
        assert_eq!((cache.list(h, &pairs)[0].size, cache.walks()), (Some(150), 4));

        // As soon as the run finishes (Running -> Idle), its final size is captured once.
        pairs[0].running = false;
        let after_run = cache.list(h, &pairs);
        assert_eq!((after_run[0].size, cache.walks()), (Some(175), 5));

        // Explicit invalidation refreshes only the invalidated path.
        file(&h.join("workspaces/g1/bw/r1/b.bin"), 80);
        cache.invalidate(&h.join("workspaces/g1/bw/r1"));
        assert_eq!((cache.list(h, &pairs)[1].size, cache.walks()), (Some(280), 6));

        // After IDLE_SIZE_TTL expires, idle workspaces refresh automatically.
        tokio::time::advance(IDLE_SIZE_TTL + Duration::from_secs(1)).await;
        let _ = cache.list(h, &pairs);
        assert_eq!(cache.walks(), 9);
    }

    #[tokio::test]
    async fn listing_cache_coalesces_concurrent_calls_and_reuses_sizes_across_polls() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        file(&h.join("workspaces/g0/bw/r0/a.bin"), 100);
        file(&h.join("workspaces/g1/bw/r1/a.bin"), 200);
        let cache = ListingCache::default();
        let fetches = Arc::new(AtomicUsize::new(0));
        let fetch = |fetches: Arc<AtomicUsize>| async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            fetches.fetch_add(1, Ordering::SeqCst);
            Some(vec![pair("g0", WorkspaceKind::Managed, Some("r0"), None)])
        };
        let (a, b) = tokio::join!(cache.entries(h, fetch(fetches.clone())), cache.entries(h, fetch(fetches.clone())));
        assert_eq!(fetches.load(Ordering::SeqCst), 1, "concurrent polls share one fetch + scan");
        assert_eq!((a.0.len(), a.1, b.0.len(), b.1), (2, false, 2, false));
        assert_eq!(cache.sizes.walks(), 2);

        // Next poll runs fresh metadata fetch, but reuses cached sizes (0 new dir_size walks).
        let (c, offline) = cache.entries(h, async { None }).await;
        assert!(offline);
        assert_eq!(c.len(), 2);
        assert_eq!(cache.sizes.walks(), 2);
    }
}
