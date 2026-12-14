//! Per-(group, bot) workspaces (spec §4.2, §4.3): managed clones made with the owner's own git credentials, and /cd
//! bindings to the owner's existing directories. Also the directory picker and the desktop 工作区 page.
use crate::config::{Config, user_home};
use crate::git::{self, git};
use crate::git_read::GitReads;
use crate::layout;
use crate::protocol::{
    DaemonToServer, DirEntry, DirGit, DirPlace, DirPlaceKind, DirResult, GitStatus, RepoAccessReason, RepoFind,
    RepoFound, RepoSpec, RunStart, ServerToDaemon, Tier, WorkspaceCd, WorkspaceEnsure, WorkspaceKind, WorkspaceMigrate,
    WorkspaceNames, WorkspaceRepair, WorkspaceSpec, WorkspaceState, WorkspaceStateKind,
};
use crate::repo::{self, normalize_remote};
use crate::service::Outbox;
use crate::session::{Shared, TurnReq};
use crate::t;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tokio::sync::{oneshot, watch};

/// The id layout older daemons placed workspaces in, until moved to their named dir (see `layout`):
/// `<home>/workspaces/<groupId>/<botId>/<repoId | _empty>/`, a repo's clone one level below (or, oldest, `<repoId>/`
/// itself).
pub fn managed_root(home: &Path, group: &str, bot: &str, repo_id: Option<&str>) -> PathBuf {
    home.join("workspaces").join(group).join(bot).join(repo_id.unwrap_or("_empty"))
}

/// The named dir's last segment: the repo name (named like a clone of one's own), or `_empty`.
fn leaf(repo: Option<&RepoSpec>) -> String {
    repo.map_or_else(|| "_empty".into(), |r| repo_name(&r.url))
}

/// What a workspace is named after when the server sent no names (an older server).
fn id_names(group: &str, bot: &str) -> WorkspaceNames {
    WorkspaceNames { group: group.into(), bot: bot.into() }
}

/// A workspace still in the id layout, waiting to be moved: an older daemon's interrupted move (`<repoId>.moving`),
/// the clone at or below `<repoId>/`, or `_empty/`.
fn unplaced(home: &Path, group: &str, bot: &str, repo_id: Option<&str>) -> Option<PathBuf> {
    let root = managed_root(home, group, bot, repo_id);
    if repo_id.is_none() {
        return root.is_dir().then_some(root);
    }
    let moving = root.with_extension("moving");
    if moving.is_dir() {
        return Some(moving);
    }
    let clone = clone_in(&root);
    clone.join(".git").exists().then_some(clone)
}

/// Where the managed workspace is now: its named dir once placed, else where it waits in the id layout. Never placed
/// (only binds and runs know the names to place it by): its id-layout path, where nothing is.
pub fn managed_path(home: &Path, group: &str, bot: &str, repo: Option<&RepoSpec>) -> PathBuf {
    let repo_id = repo.map(|r| &*r.id);
    let placed = layout::lookup(home, &layout::key(group, bot, repo_id));
    match (placed, unplaced(home, group, bot, repo_id)) {
        (Some(dir), Some(old)) if !dir.exists() => old,
        (Some(dir), _) => dir,
        (None, Some(old)) => old,
        (None, None) => {
            let root = managed_root(home, group, bot, repo_id);
            if repo.is_some() { root.join(leaf(repo)) } else { root }
        }
    }
}

/// The last path segment of a repo URL (https, ssh, scp-like or local path) without `.git`, in safe characters only;
/// `repo` when nothing usable is left.
pub fn repo_name(url: &str) -> String {
    let path = url.trim_end_matches(['/', '\\']);
    let last = path.rsplit(['/', '\\', ':']).next().unwrap_or_default();
    let last = last.strip_suffix(".git").unwrap_or(last);
    let name: String = last.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    if name.trim_start_matches('.').is_empty() { "repo".into() } else { name }
}

/// A clone made before workspaces were named after their repo: the clone root is `<repoId>/` itself.
fn legacy_clone(root: &Path) -> bool {
    root.join(".git").exists()
}

/// The clone when only its repo id is known (force sync): its named dir once there, else as in the id layout.
pub fn managed_clone(home: &Path, group: &str, bot: &str, repo_id: Option<&str>) -> PathBuf {
    let placed = layout::lookup(home, &layout::key(group, bot, repo_id)).filter(|d| d.exists());
    placed.or_else(|| unplaced(home, group, bot, repo_id)).unwrap_or_else(|| managed_root(home, group, bot, repo_id))
}

/// The directory a (group, bot) works in: the /cd directory, else the managed workspace.
pub fn workspace_dir(home: &Path, group: &str, bot: &str, spec: &WorkspaceSpec) -> PathBuf {
    if let Some(ws_id) = &spec.workspace_id {
        return instance::resolve_dir_from_disk(home, group, bot, ws_id);
    }
    match &spec.cd_path {
        Some(path) => PathBuf::from(path),
        None => managed_path(home, group, bot, spec.repo.as_ref()),
    }
}

mod find;
mod gate;
pub mod instance;
mod instance_prep;
mod listing;
pub mod submodule;
pub mod worktree;
use find::find_clones_excluding;
#[cfg(test)]
use find::find_clones;
use gate::{Holder, dir_question};
pub(crate) use gate::{WriteGate, parallel};
pub use listing::{
    Backup, Changes, Disk, Entry, EntryKind, EntryState, ListingCache, Pair, SizeCache, backups, changes, delete,
    dir_size, disk, fetch_pairs, human_size, list, list_for_web, list_meta, reset_cd, touch_used,
};
use listing::{SIZE_MAX_ENTRIES, clone_in, fetch_row, subdirs, used_marker};

type WebListing = Result<(Vec<Entry>, Option<Disk>), String>;

/// Serializes clones and run cwd resolution of one (group, bot).
type Locks = Mutex<HashMap<(String, String), Arc<tokio::sync::Mutex<()>>>>;
type Requests = Mutex<HashMap<(String, String), watch::Sender<bool>>>;

pub struct Workspaces {
    home: PathBuf,
    user_home: PathBuf,
    locks: Locks,
    requests: Requests,
    /// Turns in each real directory, across groups and bots sharing it (plan W10): one at a time unless the group
    /// confirmed running beside the others.
    dirs: Mutex<HashMap<PathBuf, watch::Sender<Vec<Holder>>>>,
    /// Coalesces concurrent `workspaces.list` requests and caches directory sizes across refreshes.
    listings: ListingCache,
    /// Shared bare-cache concurrency state (`repo_locks`, `fetch_flights`, `leases`).
    pub store: Arc<worktree::RepoStore>,
    instances: instance::InstanceStore,
}

/// The shared-directory confirmation of a waiting turn.
enum Ask {
    Unasked,
    Pending(String, oneshot::Receiver<bool>),
    /// Answered, or nobody to ask: wait without asking again.
    Answered,
}

/// A turn's place in its directory, given up when dropped.
pub struct DirGuard {
    dir: watch::Sender<Vec<Holder>>,
    run_id: String,
    key: PathBuf,
    /// The turn shares the directory and asks before its first change (`WriteGate`).
    pub(crate) guarded: bool,
}

impl DirGuard {
    pub(crate) fn gate(&self) -> WriteGate {
        WriteGate::new(self.dir.clone(), self.run_id.clone(), self.key.clone())
    }
}

impl Drop for DirGuard {
    fn drop(&mut self) {
        self.dir.send_modify(|h| h.retain(|x| x.run_id != self.run_id));
    }
}

/// A workspace that could not be set up; `reason` is set when the clone failed on repo access.
#[derive(Debug)]
struct Failed {
    reason: Option<RepoAccessReason>,
    message: String,
    cancelled: bool,
}

impl From<String> for Failed {
    fn from(message: String) -> Self {
        Failed { reason: None, message, cancelled: false }
    }
}

impl Failed {
    fn cancelled() -> Self {
        Failed { reason: None, message: String::new(), cancelled: true }
    }
}

impl From<worktree::WorktreeError> for Failed {
    fn from(err: worktree::WorktreeError) -> Self {
        match err {
            worktree::WorktreeError::Cancelled => Failed::cancelled(),
            worktree::WorktreeError::CacheBroken(msg) => Failed {
                reason: Some(RepoAccessReason::WorktreeBroken),
                message: t!("共享仓库缓存已损坏，请修复工作区：{e}", e = msg),
                cancelled: false,
            },
            worktree::WorktreeError::Access(f) => Failed {
                reason: Some(f.reason),
                message: t!("访问远程仓库失败：{detail}", detail = f.detail),
                cancelled: false,
            },
            other => Failed { reason: None, message: other.to_string(), cancelled: false },
        }
    }
}

/// Ready: the directory, its git status and (for /cd directories) its remote URLs.
type Outcome = Result<(PathBuf, Option<GitStatus>, Vec<String>), Failed>;

impl Workspaces {
    pub fn new(home: PathBuf) -> Self {
        Self::with_user_home(home, user_home())
    }

    pub fn with_user_home(home: PathBuf, user_home: PathBuf) -> Self {
        let instances = instance::InstanceStore::load(&home);
        Workspaces {
            home,
            user_home,
            locks: Mutex::default(),
            requests: Mutex::default(),
            dirs: Mutex::default(),
            listings: ListingCache::default(),
            store: Arc::new(worktree::RepoStore::default()),
            instances,
        }
    }

    pub fn store(&self) -> &Arc<worktree::RepoStore> {
        &self.store
    }

    /// Holds the turn's directory for its duration. A turn that asks before changing files (`guardable`: its agent
    /// can be switched to a mode that does; read-only bots always do) joins a busy directory guarded, and is asked
    /// only before its first change (`WriteGate`). Any other turn finding one that may write asks the group first:
    /// start beside it now, or wait until it is free (also when nobody answers). Manual git actions are waited for.
    /// None: the turn was cancelled while waiting.
    pub(crate) async fn occupy(&self, req: &TurnReq, shared: &Shared, guardable: bool) -> Option<DirGuard> {
        let key = req.cwd.canonicalize().unwrap_or_else(|_| req.cwd.clone());
        let dir = self.dirs.lock().unwrap().entry(key.clone()).or_insert_with(|| watch::Sender::new(vec![])).clone();
        let mut me = Holder {
            run_id: req.start.run_id.clone(),
            label: t!("{bot}（群「{group}」）", bot = req.start.bot.name, group = req.start.group_name),
            exclusive: false,
            writer: false,
        };
        let asks = req.start.bot.tier == Tier::ReadOnly;
        let mut guarded = false;
        let mut changed = dir.subscribe();
        let (mut ask, mut go) = (Ask::Unasked, false);
        loop {
            if shared.is_cancelled(&me.run_id) {
                if let Ask::Pending(request_id, _) = &ask {
                    shared.withdraw(request_id, t!("已停止，不再等待工作区空闲"));
                }
                return None;
            }
            let mut others = vec![];
            let taken = dir.send_if_modified(|h| {
                guarded = asks || (guardable && !h.is_empty());
                let blocked = if guarded { h.iter().any(|x| x.exclusive) } else { h.iter().any(|x| x.writer) };
                if blocked && (!go || h.iter().any(|x| x.exclusive)) {
                    others = h.iter().filter(|x| x.writer).cloned().collect();
                    return false;
                }
                me.writer = !guarded;
                h.push(me.clone());
                true
            });
            if taken {
                if let Ask::Pending(request_id, _) = &ask {
                    shared.withdraw(request_id, t!("工作区已空闲，开始运行"));
                }
                touch_used(&self.home, &req.cwd);
                return Some(DirGuard { dir, run_id: me.run_id, key, guarded });
            }
            if let Ask::Unasked = ask
                && !others.iter().any(|h| h.exclusive)
            {
                ask = shared
                    .confirm_dir(dir_question(&key, &others))
                    .map_or(Ask::Answered, |(id, rx)| Ask::Pending(id, rx));
            }
            let decided = match &mut ask {
                Ask::Pending(_, rx) => tokio::select! {
                    _ = changed.changed() => None,
                    choice = rx => Some(choice.unwrap_or(false)),
                    _ = shared.cancel_signal() => None,
                },
                _ => tokio::select! {
                    _ = changed.changed() => None,
                    _ = shared.cancel_signal() => None,
                },
            };
            if let Some(choice) = decided {
                (ask, go) = (Ask::Answered, choice);
                if !choice {
                    let holders: Vec<_> = others.iter().map(|h| h.label.as_str()).collect();
                    shared.status(&me.run_id, t!("等 {holders} 结束后再开始", holders = holders.join(t!("、"))));
                }
            }
        }
    }

    /// Holds `dir` for a manual git action if no turn is in it (None = busy): turns arriving meanwhile wait for the
    /// guard to drop.
    pub fn hold(&self, dir: &Path, id: &str) -> Option<DirGuard> {
        self.instance_reap_expired_leases();
        let key = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
        let dir = self.dirs.lock().unwrap().entry(key.clone()).or_insert_with(|| watch::Sender::new(vec![])).clone();
        let me =
            Holder {
                run_id: format!("git:{id}"), label: t!("手动 Git 操作").into(), exclusive: true, writer: true
            };
        let run_id = me.run_id.clone();
        let taken = dir.send_if_modified(|h| {
            if !h.is_empty() {
                return false;
            }
            h.push(me);
            true
        });
        taken.then_some(DirGuard { dir, run_id, key, guarded: false })
    }

    fn lock(&self, group: &str, bot: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks.lock().unwrap().entry((group.into(), bot.into())).or_default().clone()
    }

    /// The newest workspace request wins. In particular, /cd cancels a clone instead of waiting behind its lock.
    fn begin(&self, group: &str, bot: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        let previous = self.requests.lock().unwrap().insert((group.into(), bot.into()), tx);
        if let Some(previous) = previous {
            previous.send_replace(true);
        }
        rx
    }

    /// workspace.ensure: reports `cloning` only when a clone is actually needed, then `ready` / `failed`.
    pub async fn ensure(&self, req: WorkspaceEnsure, out: &Outbox) {
        let mut cancel = self.begin(&req.group_id, &req.bot_id);
        let lock = self.lock(&req.group_id, &req.bot_id);
        let _guard = tokio::select! {
            _ = cancelled(&mut cancel) => return,
            guard = lock.lock() => guard,
        };
        let reply = |outcome| report(out, &req.group_id, &req.bot_id, &req.request_id, outcome);
        let (group, bot, extras) = (&req.group_id, &req.bot_id, &req.extra_repos);
        let names = req.names.clone().unwrap_or_else(|| id_names(group, bot));
        let allow_wt = req.allow_worktree.unwrap_or(false) && git::supports_worktree().await;
        let outcome =
            self.managed(group, bot, &names, req.repo.as_ref(), extras, allow_wt, || reply(None), &mut cancel).await;
        reply(Some(outcome));
    }

    /// Holds every sibling worktree dir sharing `cache_key` (excluding `skip_dir`, which the caller already holds)
    /// in deterministic canonical order, called only right before a Stage 2 bare-cache swap (X2-M2).
    fn hold_siblings(&self, cache_key: &str, skip_dir: &Path, req_id: &str) -> Result<Vec<DirGuard>, String> {
        let skip_key = skip_dir.canonicalize().unwrap_or_else(|_| skip_dir.to_path_buf());
        let mut seen = std::collections::BTreeMap::new();
        for rec in worktree::read_records(&self.home).into_values() {
            if rec.cache_key == cache_key && rec.path.is_dir() {
                let k = rec.path.canonicalize().unwrap_or_else(|_| rec.path.clone());
                if k != skip_key {
                    seen.entry(k).or_insert(rec.path);
                }
            }
        }
        let mut guards = Vec::with_capacity(seen.len());
        for p in seen.into_values() {
            let g = self
                .hold(&p, &format!("repair:{req_id}"))
                .ok_or_else(|| t!("工作区正在使用中，请稍后再试").to_string())?;
            guards.push(g);
        }
        Ok(guards)
    }

    /// workspace.repair: repairs a broken linked worktree (or recovers a broken shared bare cache and provisions a new
    /// worktree when `dir` does not exist yet — X2-M1). Holds only `dir` up front; sibling worktrees are held only
    /// right before Stage 2's cache swap so fast-path & Stage 1 never block on sibling turns (X2-M2).
    pub async fn repair(&self, req: WorkspaceRepair) -> Result<PathBuf, String> {
        let mut cancel = self.begin(&req.group_id, &req.bot_id);
        let lock = self.lock(&req.group_id, &req.bot_id);
        let _guard = tokio::select! {
            _ = cancelled(&mut cancel) => return Err(t!("已取消").into()),
            guard = lock.lock() => guard,
        };
        let names = req.names.clone().unwrap_or_else(|| id_names(&req.group_id, &req.bot_id));
        let dir = self.settle(&req.group_id, &req.bot_id, &names, Some(&req.repo)).await?;
        let exists = dir.exists();
        if exists && !git::is_linked_worktree(&dir) {
            return Err(t!("该目录不是关联工作树，无需修复").to_string());
        }
        let _dir_guard = self
            .hold(&dir, &format!("repair:{}", req.request_id))
            .ok_or_else(|| t!("工作区正在使用中，请稍后再试").to_string())?;
        let key = worktree::cache_key(&req.repo.url);
        let hold_siblings = || self.hold_siblings(&key, &dir, &req.request_id);
        if exists {
            worktree::repair_worktree_with_siblings(
                &self.home,
                &self.store,
                &req.repo,
                &dir,
                &mut cancel,
                hold_siblings,
            )
            .await
            .map_err(|e| e.to_string())?;
        } else {
            // X2-M1: initial provisioning hit `CacheBroken` before `dir` existed -> recover cache, then provision.
            worktree::ensure_or_recover_cache_for_repair(&self.home, &self.store, &req.repo, &mut cancel, hold_siblings)
                .await
                .map_err(|e| e.to_string())?;
            worktree::provision_worktree(
                &self.home,
                &self.store,
                &req.group_id,
                &req.bot_id,
                &names,
                &req.repo,
                &dir,
                &mut cancel,
            )
            .await
            .map_err(|e| e.to_string())?;
        }
        Ok(dir)
    }

    /// workspace.migrate: converts a clean standalone managed clone into a linked worktree backed by `<home>/repos/`.
    /// Stops hosted services inside `dir` before renaming the directory (X-M3).
    pub async fn migrate(&self, req: WorkspaceMigrate, services: &crate::hosted::Services) -> Result<PathBuf, String> {
        let mut cancel = self.begin(&req.group_id, &req.bot_id);
        let lock = self.lock(&req.group_id, &req.bot_id);
        let _guard = tokio::select! {
            _ = cancelled(&mut cancel) => return Err(t!("已取消").into()),
            guard = lock.lock() => guard,
        };
        let names = req.names.clone().unwrap_or_else(|| id_names(&req.group_id, &req.bot_id));
        let dir = managed_path(&self.home, &req.group_id, &req.bot_id, Some(&req.repo));
        let _dir_guard = self
            .hold(&dir, &format!("migrate:{}", req.request_id))
            .ok_or_else(|| t!("工作区正在使用中，请稍后再试").to_string())?;
        services.stop_in(&dir).await;
        worktree::migrate_clone_to_worktree(
            &self.home,
            &self.store,
            &req.group_id,
            &req.bot_id,
            &names,
            &req.repo,
            &dir,
            &mut cancel,
        )
        .await
        .map_err(|e| e.to_string())?;
        Ok(dir)
    }

    /// Handles `workspace.repair` RPC: runs [`Self::repair`], replies with atomic `path` + `git`, and emits an
    /// unrequested `ready` `workspace.state` so slow repairs past RPC timeout still converge (X-M4).
    pub async fn handle_repair(&self, req: WorkspaceRepair, out: &Outbox) {
        let request_id = req.request_id.clone();
        let (group_id, bot_id, base) = (req.group_id.clone(), req.bot_id.clone(), req.repo.branch.clone());
        match self.repair(req).await {
            Ok(dir) => {
                let status = git::status_for(&dir, &[], WorkspaceKind::Managed, Some(&base), Some(&self.home)).await.ok();
                out.send(DaemonToServer::WorkspaceRepairResult {
                    request_id,
                    error: None,
                    path: Some(dir.to_string_lossy().into_owned()),
                    git: status.clone(),
                });
                send_ready(out, &group_id, &bot_id, dir, status);
            }
            Err(err) => out.send(DaemonToServer::WorkspaceRepairResult { request_id, error: Some(err), path: None, git: None }),
        }
    }

    /// Handles `workspace.migrate` RPC: stops hosted services, converts a clean clone to a linked worktree, and replies.
    pub async fn handle_migrate(&self, req: WorkspaceMigrate, services: &crate::hosted::Services, out: &Outbox) {
        let request_id = req.request_id.clone();
        let base = req.repo.branch.clone();
        match self.migrate(req, services).await {
            Ok(dir) => {
                let status = git::status_for(&dir, &[], WorkspaceKind::Managed, Some(&base), Some(&self.home)).await.ok();
                out.send(DaemonToServer::WorkspaceMigrateResult {
                    request_id,
                    error: None,
                    path: Some(dir.to_string_lossy().into_owned()),
                    git: status,
                });
            }
            Err(err) => out.send(DaemonToServer::WorkspaceMigrateResult { request_id, error: Some(err), path: None, git: None }),
        }
    }

    /// workspace.cd: bind to a validated local directory, or go back to the managed workspace (`path: None`).
    pub async fn cd(&self, req: WorkspaceCd, out: &Outbox) {
        let mut cancel = self.begin(&req.group_id, &req.bot_id);
        let reply = |outcome| report(out, &req.group_id, &req.bot_id, &req.request_id, outcome);
        let outcome = match &req.path {
            None => {
                let lock = self.lock(&req.group_id, &req.bot_id);
                let _guard = tokio::select! {
                    _ = cancelled(&mut cancel) => return,
                    guard = lock.lock() => guard,
                };
                let (group, bot) = (&req.group_id, &req.bot_id);
                let names = req.names.clone().unwrap_or_else(|| id_names(group, bot));
                let allow_wt = req.allow_worktree.unwrap_or(false) && git::supports_worktree().await;
                self.managed(group, bot, &names, req.repo.as_ref(), &[], allow_wt, || reply(None), &mut cancel).await
            }
            Some(path) => {
                let dir = PathBuf::from(path);
                match check_cd(&dir, req.repo.as_ref().filter(|_| !req.force)).await {
                    Ok(()) => {
                        let target = if req.derive_worktree {
                            let names = req.names.clone().unwrap_or_else(|| id_names(&req.group_id, &req.bot_id));
                            local_wt::derive_local_worktree(
                                &self.home,
                                &self.store,
                                &dir,
                                &req.group_id,
                                &req.bot_id,
                                &names,
                                req.worktree_branch.as_deref(),
                                req.copy_env,
                            )
                            .await
                            .map_err(Failed::from)
                        } else {
                            Ok(dir)
                        };
                        match target {
                            Ok(bound) => {
                                // A non-git dir still reports the repos below it.
                                let base = req.repo.as_ref().map(|r| r.branch.as_str());
                                let status = git::status_for(&bound, &[], WorkspaceKind::Cd, base, Some(&self.home))
                                    .await
                                    .inspect_err(|e| {
                                        if e != git::not_git() {
                                            tracing::warn!(dir = %bound.display(), "git status during /cd failed: {e}");
                                        }
                                    })
                                    .ok();
                                let remotes = if git::is_repo(&bound) || git::is_bare_repo(&bound) {
                                    remotes(&bound).await
                                } else {
                                    vec![]
                                };
                                Ok((bound, status, remotes))
                            }
                            Err(e) => Err(e),
                        }
                    }
                    Err(e) => Err(e.into()),
                }
            }
        };
        reply(Some(outcome));
    }

    /// repo.find: the owner's local clones of the group repo, and where a managed clone would go instead.
    pub async fn find(&self, req: RepoFind) -> RepoFound {
        let (group, bot) = (&req.group_id, &req.bot_id);
        let key = layout::key(group, bot, Some(&req.repo.id));
        let names = req.names.clone().unwrap_or_else(|| id_names(group, bot));
        let managed = layout::lookup(&self.home, &key)
            .unwrap_or_else(|| layout::preview(&self.home, &key, &names, &leaf(Some(&req.repo))));
        let want = normalize_remote(&req.repo.url);
        let search_root = self.user_home.clone();
        let mut skip_roots = instance::managed_roots(&self.home);
        skip_roots.extend(self.instances.protected_paths());
        let (paths, has_submodules) = tokio::join!(
            tokio::task::spawn_blocking(move || find_clones_excluding(&search_root, &want, &skip_roots)),
            self.probe_has_submodules(&managed, &req.repo),
        );
        let paths = paths.unwrap_or_default();
        RepoFound {
            request_id: req.request_id,
            managed_path: managed.to_string_lossy().into_owned(),
            paths: paths.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
            has_submodules,
        }
    }

    /// The directory a (group, bot) works in: the active isolated instance, `/cd` directory, or managed path.
    pub fn dir(&self, group: &str, bot: &str, spec: &WorkspaceSpec) -> PathBuf {
        if let Some(ws_id) = &spec.workspace_id {
            return self.instances.resolve_dir(group, bot, ws_id);
        }
        workspace_dir(&self.home, group, bot, spec)
    }

    /// A run's cwd: the /cd directory, else the managed clone (re-cloned if it went missing), else `_empty`. The
    /// group's extra repos are cloned too where they went missing, and added to the run's additional directories.
    pub async fn resolve(&self, start: &mut RunStart) -> Result<PathBuf, String> {
        let names = WorkspaceNames { group: start.group_name.clone(), bot: start.bot.name.clone() };
        let (group, bot, spec) = (&start.group_id, &start.bot.id, &mut start.workspace);
        let lock = self.lock(group, bot);
        let _guard = lock.lock().await;
        let (_cancel, mut cancelled) = watch::channel(false);
        let allow_wt = spec.allow_worktree.unwrap_or(false) && git::supports_worktree().await;
        if let Some(ws_id) = spec.workspace_id.clone() {
            return self.resolve_instance(&ws_id, group, bot, &names, spec, allow_wt).await;
        }
        let extras = self.extras(group, bot, &names, &spec.extra_repos, allow_wt, &mut || {}, &mut cancelled).await;
        add_dirs(spec, extras.map_err(|f| f.message)?);
        if let Some(path) = &spec.cd_path {
            let dir = PathBuf::from(path);
            return if dir.is_dir() { Ok(dir) } else { Err(t!("/cd 目录不存在：{path}", path = path)) };
        }
        let dir = self.settle(group, bot, &names, spec.repo.as_ref()).await?;
        self.prepare_dir(group, bot, &names, &dir, spec.repo.as_ref(), allow_wt, false, || {}, &mut cancelled)
            .await
            .map_err(|f| f.message)?;
        Ok(dir)
    }

    #[allow(clippy::too_many_arguments)]
    async fn managed(
        &self,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        repo: Option<&RepoSpec>,
        extra_repos: &[RepoSpec],
        allow_worktree: bool,
        on_clone: impl Fn() + Send + Sync,
        cancel: &mut watch::Receiver<bool>,
    ) -> Outcome {
        let dir = self.settle(group, bot, names, repo).await?;
        self.prepare_dir(group, bot, names, &dir, repo, allow_worktree, true, &on_clone, cancel).await?;
        let extras = self.extras(group, bot, names, extra_repos, allow_worktree, &mut || on_clone(), cancel).await?;
        let git = match repo {
            Some(r) => git::status_for(&dir, &extras, WorkspaceKind::Managed, Some(&r.branch), Some(&self.home))
                .await
                .inspect_err(|e| {
                    if e != git::not_git() {
                        tracing::warn!(dir = %dir.display(), "git status during workspace ensure failed: {e}");
                    }
                })
                .ok(),
            None => None,
        };
        Ok((dir, git, vec![]))
    }

    /// Clones the group's extra repos that are missing (existing clones are kept as they are), each to its own
    /// managed path beside the repo's.
    #[allow(clippy::too_many_arguments)]
    async fn extras(
        &self,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        repos: &[RepoSpec],
        allow_worktree: bool,
        on_clone: &mut (dyn FnMut() + Send),
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<Vec<PathBuf>, Failed> {
        let mut dirs = vec![];
        for repo in repos {
            let dir = self.settle(group, bot, names, Some(repo)).await?;
            self.prepare_dir(group, bot, names, &dir, Some(repo), allow_worktree, false, &mut *on_clone, cancel)
                .await
                .map_err(|f| Failed {
                    message: t!("附加仓库 {name}：{e}", name = repo_name(&repo.url), e = f.message),
                    ..f
                })?;
            dirs.push(dir);
        }
        Ok(dirs)
    }

    #[allow(clippy::too_many_arguments)]
    async fn prepare_dir(
        &self,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        dir: &Path,
        repo: Option<&RepoSpec>,
        allow_worktree: bool,
        strict_work_branch: bool,
        on_clone: impl FnOnce(),
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<(), Failed> {
        let Some(repo) = repo else {
            let io = |e: std::io::Error| t!("无法创建工作区 {path}: {e}", path = dir.display(), e = e);
            return Ok(tokio::fs::create_dir_all(dir).await.map_err(io)?);
        };
        match is_clone_root(dir).await {
            Ok(true) => {
                // Clones made before autocrlf was enforced get it too (spec §12 risk 1). Every turn passes here: only an
                // actual change rewrites .git/config, which the agent's own git commands may be reading or locking.
                let current = git(dir, &["config", "--local", "--get", "core.autocrlf"]).await.unwrap_or_default();
                if current.trim() != "false" {
                    git(dir, &["config", "core.autocrlf", "false"]).await?;
                }
                if git::is_linked_worktree(dir) {
                    let key = layout::key(group, bot, Some(&repo.id));
                    if let Err(err) =
                        worktree::maybe_switch_work_branch(&self.home, &self.store, &key, names, dir, repo).await
                    {
                        if strict_work_branch {
                            return Err(err.into());
                        }
                        tracing::warn!(
                            "worktree {} deferred work_branch switch during turn resolve: {err}",
                            dir.display()
                        );
                    }
                }
                for f in submodule::diagnose_existing_submodules(dir).await {
                    tracing::warn!(dir = %dir.display(), path = %f.path, "submodule diagnostic: {}", f.reason);
                }
            }
            Ok(false) => {
                on_clone();
                if allow_worktree {
                    worktree::provision_worktree(&self.home, &self.store, group, bot, names, repo, dir, cancel).await?;
                } else {
                    clone(dir, repo, cancel).await?;
                }
            }
            Err(msg) if git::is_linked_worktree(dir) => {
                return Err(Failed {
                    reason: Some(RepoAccessReason::WorktreeBroken),
                    message: t!("工作区 Git 引用已损坏，请修复工作区：{e}", e = msg),
                    cancelled: false,
                });
            }
            Err(msg) => return Err(Failed::from(msg)),
        }
        Ok(())
    }

    /// Adds the managed clones of the group's extra repos to the additional directories of a message that uses them,
    /// so everything downstream (the session, git, diffs, permission rules) treats them like the owner's own. A run
    /// gets them from `resolve`, which may move them first.
    pub fn expand(&self, msg: &mut ServerToDaemon) {
        let (group, bot, spec) = match msg {
            ServerToDaemon::GitRefs(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitLog(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitShow(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitChanges(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitBlame(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitStashes(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitWorktrees(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitConflict(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitTree(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitRead(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitCompare(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitDiff(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitRefresh(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::GitAction(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            ServerToDaemon::WorkspaceDiff(r) => (&r.group_id, &r.bot_id, &mut r.workspace),
            _ => return,
        };
        let dirs = spec.extra_repos.iter().map(|repo| managed_path(&self.home, group, bot, Some(repo))).collect();
        add_dirs(spec, dirs);
    }
}

fn add_dirs(spec: &mut WorkspaceSpec, dirs: Vec<PathBuf>) {
    for dir in dirs {
        let dir = dir.to_string_lossy().into_owned();
        if !spec.extra_dirs.contains(&dir) {
            spec.extra_dirs.push(dir);
        }
    }
}

impl Workspaces {
    /// The managed workspace to use, under the (group, bot) lock, named and recorded on first use. One still in the
    /// id layout is moved to its named dir first, unless a turn or git action is in it (a later run or bind moves
    /// it); when it cannot be moved it stays where it is, unrecorded.
    async fn settle(
        &self,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        repo: Option<&RepoSpec>,
    ) -> Result<PathBuf, String> {
        let repo_id = repo.map(|r| &*r.id);
        let key = layout::key(group, bot, repo_id);
        let assign = || layout::assign(&self.home, &key, names, &leaf(repo));
        let placed = layout::lookup(&self.home, &key).filter(|d| d.exists());
        let Some(old) = unplaced(&self.home, group, bot, repo_id).filter(|_| placed.is_none()) else {
            return assign()
                .map_err(|e| t!("无法创建工作区 {path}: {e}", path = layout::root(&self.home).display(), e = e));
        };
        let busy = {
            let key = old.canonicalize().unwrap_or_else(|_| old.clone());
            self.dirs.lock().unwrap().get(&key).is_some_and(|h| !h.borrow().is_empty())
        };
        if busy {
            return Ok(old);
        }
        let dir = match assign() {
            Ok(dir) => dir,
            Err(e) => {
                tracing::warn!("workspace {} stays where it is, naming it failed: {e}", old.display());
                return Ok(old);
            }
        };
        match relocate(&self.home, &managed_root(&self.home, group, bot, repo_id), &old, &dir).await {
            Ok(()) => Ok(dir),
            Err(e) => {
                tracing::warn!(
                    "workspace {} stays where it is, moving it to {} failed: {e}",
                    old.display(),
                    dir.display()
                );
                let _ = layout::forget(&self.home, &dir);
                Ok(old)
            }
        }
    }
}

/// Moves a workspace from the id layout to its named dir `dir` by one rename, so local changes, branches and stashes
/// stay. Its last-used marker goes along; the emptied id-layout dirs above `root` (`<repoId>` or `_empty`) go.
async fn relocate(home: &Path, root: &Path, old: &Path, dir: &Path) -> std::io::Result<()> {
    tokio::fs::create_dir_all(dir.parent().expect("named dirs have a parent")).await?;
    tokio::fs::rename(old, dir).await?;
    if let (Some(from), Some(to)) = (used_marker(home, root), used_marker(home, dir)) {
        let _ = tokio::fs::rename(from, to).await;
    }
    for emptied in root.ancestors().take(3) {
        match std::fs::remove_dir(emptied) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => break,
            _ => {}
        }
    }
    Ok(())
}

/// An unrequested workspace.state with the git status of `dir` as it is now, so the group sees a manual git action.
/// Transient read failures or timeouts keep the server's last known `gitStatus` instead of wiping the Git panel away.
pub(crate) async fn report_git(
    out: &Outbox,
    group: &str,
    bot: &str,
    ws: &WorkspaceSpec,
    dir: &Path,
    git: &GitReads,
    home: &Path,
) {
    let (kind, remotes) =
        if ws.cd_path.is_some() { (WorkspaceKind::Cd, remotes(dir).await) } else { (WorkspaceKind::Managed, vec![]) };
    let extras: Vec<PathBuf> = ws.extra_dirs.iter().map(PathBuf::from).filter(|d| d.is_dir()).collect();
    let base = ws.repo.as_ref().map(|r| r.branch.as_str());
    match git.status_with_base(dir, &extras, kind, base, Some(home)).await {
        Ok(status) => send_state(out, group, bot, None, Some(Ok((dir.to_path_buf(), Some(status), remotes)))),
        Err(e) if e == git::not_git() => {
            send_state(out, group, bot, None, Some(Ok((dir.to_path_buf(), None, remotes))));
        }
        Err(e) => tracing::warn!(dir = %dir.display(), "git status refresh failed, keeping last status: {e}"),
    }
}

/// Emits an unrequested `ready` workspace.state alongside `WorkspaceRepairResult` so slow repairs exceeding the
/// server's RPC timeout still converge out of `worktree_broken` (X-M4).
pub(crate) fn send_ready(out: &Outbox, group: &str, bot: &str, dir: PathBuf, git: Option<GitStatus>) {
    send_state(out, group, bot, None, Some(Ok((dir, git, vec![]))));
}

/// `None` = still cloning.
fn report(out: &Outbox, group: &str, bot: &str, request_id: &str, outcome: Option<Outcome>) {
    send_state(out, group, bot, Some(request_id), outcome)
}

fn send_state(out: &Outbox, group: &str, bot: &str, request_id: Option<&str>, outcome: Option<Outcome>) {
    let (state, path, git, error, reason, remotes) = match outcome {
        Some(Err(Failed { cancelled: true, .. })) => return,
        Some(Ok((dir, git, remotes))) => {
            (WorkspaceStateKind::Ready, Some(dir.to_string_lossy().into_owned()), git, None, None, remotes)
        }
        Some(Err(f)) => (WorkspaceStateKind::Failed, None, None, Some(f.message), f.reason, vec![]),
        None => (WorkspaceStateKind::Cloning, None, None, None, None, vec![]),
    };
    out.send(DaemonToServer::WorkspaceState(WorkspaceState {
        group_id: group.into(),
        bot_id: bot.into(),
        request_id: request_id.map(String::from),
        state,
        path,
        git,
        error,
        reason,
        remotes,
    }));
}

/// Makes `dir` a usable workspace: an existing clone is kept as is; anything else there is replaced by a fresh clone.
#[cfg(test)]
async fn prepare(
    dir: &Path,
    repo: Option<&RepoSpec>,
    on_clone: impl FnOnce(),
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), Failed> {
    let Some(repo) = repo else {
        let io = |e: std::io::Error| t!("无法创建工作区 {path}: {e}", path = dir.display(), e = e);
        return Ok(tokio::fs::create_dir_all(dir).await.map_err(io)?);
    };
    match is_clone_root(dir).await {
        Ok(true) => {
            let current = git(dir, &["config", "--local", "--get", "core.autocrlf"]).await.unwrap_or_default();
            if current.trim() != "false" {
                git(dir, &["config", "core.autocrlf", "false"]).await?;
            }
            for f in submodule::diagnose_existing_submodules(dir).await {
                tracing::warn!(dir = %dir.display(), path = %f.path, "submodule diagnostic: {}", f.reason);
            }
        }
        Ok(false) => {
            on_clone();
            clone(dir, repo, cancel).await?;
        }
        Err(msg) if git::is_linked_worktree(dir) => {
            return Err(Failed {
                reason: Some(RepoAccessReason::WorktreeBroken),
                message: t!("工作区 Git 引用已损坏，请修复工作区：{e}", e = msg),
                cancelled: false,
            });
        }
        Err(msg) => return Err(Failed::from(msg)),
    }
    Ok(())
}

/// `Ok(true)` if `dir` is the root of a git work tree, `Ok(false)` only when `dir` is absent or confirmed not to be a
/// repo. Any I/O or git error fails loudly so `prepare` never wipes an existing workspace on a transient failure (e.g.
/// `EMFILE`).
async fn is_clone_root(dir: &Path) -> Result<bool, String> {
    let inspect = |e: std::io::Error| t!("无法检查工作区 {path}: {e}", path = dir.display(), e = e);
    match tokio::fs::metadata(dir).await {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(inspect(e)),
    }
    // Force English stderr so "not a git repository" matches regardless of locale.
    let out = git::git_output(dir, &["rev-parse", "--show-toplevel"], &[("LC_ALL", "C")], None).await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("not a git repository") {
            // git also reports "not a git repository" when `.git/HEAD` cannot be opened (e.g. EMFILE or EACCES).
            match tokio::fs::symlink_metadata(dir.join(".git")).await {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
                Err(e) => return Err(inspect(e)),
                Ok(_) => {}
            }
        }
        let detail = stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or(t!("git 执行失败")).trim();
        return Err(t!("无法检查工作区 {path}: {e}", path = dir.display(), e = detail));
    }
    let top = String::from_utf8_lossy(&out.stdout);
    let a = Path::new(top.trim()).canonicalize().map_err(&inspect)?;
    let b = dir.canonicalize().map_err(&inspect)?;
    Ok(a == b)
}

/// Clones next to the target and renames, so an interrupted clone never looks like a valid workspace. Tries the
/// owner's preferred protocol first, then the other one; the URL that worked becomes `origin`.
async fn clone(dir: &Path, repo: &RepoSpec, cancel: &mut watch::Receiver<bool>) -> Result<(), Failed> {
    let parent = dir.parent().expect("managed paths have a parent");
    let mut partial = dir.as_os_str().to_owned();
    partial.push(".partial");
    let partial = PathBuf::from(partial);
    let io = |e: std::io::Error| t!("无法创建工作区 {path}: {e}", path = dir.display(), e = e);
    tokio::fs::create_dir_all(parent).await.map_err(io)?;
    if tokio::fs::try_exists(dir).await.map_err(io)? {
        tokio::fs::remove_dir_all(dir).await.map_err(io)?;
    }
    let target = partial.to_string_lossy();
    let mut first = None;
    let mut cloned = false;
    for url in repo::candidates(&repo.url, repo.protocol) {
        if partial.exists() {
            tokio::fs::remove_dir_all(&partial).await.map_err(io)?;
        }
        let args = ["clone", "-q", "--no-checkout", "-c", "core.autocrlf=false", "--branch", &repo.branch, "--", &url, &target];
        let result = tokio::select! {
            _ = cancelled(cancel) => {
                let _ = tokio::fs::remove_dir_all(&partial).await;
                return Err(Failed::cancelled());
            }
            result = repo::remote_git(parent, &args, None) => result,
        };
        match result {
            Ok(_) => {
                cloned = true;
                break;
            }
            // The repo answered, so the other protocol would not find the branch either.
            Err(f) if f.reason == RepoAccessReason::BranchMissing => {
                first = Some(f);
                break;
            }
            Err(f) => {
                first.get_or_insert(f);
            }
        }
    }
    if !cloned {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        let f = first.expect("candidates is never empty");
        return Err(Failed { reason: Some(f.reason), message: t!("clone 失败：{detail}", detail = f.detail), cancelled: false });
    }
    let finalize = async {
        let target_branch = repo.work_branch.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&repo.branch);
        let start_ref = if target_branch != repo.branch
            && git(&partial, &["show-ref", "--verify", "--quiet", &format!("refs/remotes/origin/{target_branch}")]).await.is_ok()
        {
            format!("origin/{target_branch}")
        } else {
            format!("origin/{}", repo.branch)
        };
        let target_commit = submodule::resolve_target_commit(&partial, &start_ref).await?;
        git(&partial, &["checkout", "-q", "-B", target_branch, &target_commit]).await?;
        let report = submodule::checkout_submodules_strict(&partial, &target_commit, None, true, cancel, &mut |_, _| {}).await?;
        if !report.is_ok() {
            let first = report.failures.first().map(|f| format!("{}: {}", f.path, f.reason)).unwrap_or_default();
            return Err(t!("子模块检出不完整（{n} 项失败）：{detail}", n = report.failures.len(), detail = first));
        }
        let verify = submodule::verify_tree_recursive(&partial, Some(target_branch), &target_commit).await?;
        if !verify.is_ok() {
            let first = verify.failures.first().map(|f| format!("{}: {}", f.path, f.reason)).unwrap_or_default();
            return Err(t!("子模块检出不完整（{n} 项失败）：{detail}", n = verify.failures.len(), detail = first));
        }
        Ok(())
    }
    .await;
    if let Err(msg) = finalize {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(if *cancel.borrow() { Failed::cancelled() } else { Failed::from(msg) });
    }
    Ok(tokio::fs::rename(&partial, dir).await.map_err(io)?)
}

async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    while !*cancel.borrow_and_update() {
        if cancel.changed().await.is_err() {
            return;
        }
    }
}

/// /cd target must be an absolute, existing, usable directory; with a group repo also a work tree of that repo.
async fn check_cd(dir: &Path, repo: Option<&RepoSpec>) -> Result<(), String> {
    existing_dir(dir)?;
    if let Some(why) = unusable(dir) {
        return Err(why);
    }
    let Some(repo) = repo else { return Ok(()) };
    let inside = git(dir, &["rev-parse", "--is-inside-work-tree"]).await.is_ok_and(|s| s.trim() == "true");
    let bare_with_worktrees = !inside && git::is_bare_repo(dir) && !git::discover(dir).await.is_empty();
    if !inside && !bare_with_worktrees {
        return Err(t!("不是 Git 仓库").into());
    }
    let urls = remotes(dir).await;
    let want = normalize_remote(&repo.url);
    if urls.iter().any(|u| normalize_remote(u) == want) {
        return Ok(());
    }
    let found = if urls.is_empty() { t!("无 remote").into() } else { urls.join(t!("、")) };
    Err(t!("remote 与群仓库不一致（{found}）", found = found))
}

fn existing_dir(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err(t!("需要本机绝对路径").into());
    }
    if !dir.is_dir() {
        return Err(t!("目录不存在").into());
    }
    Ok(())
}

const SYSTEM_DIRS: &[&str] =
    &["/System", "/usr", "/bin", "/sbin", "/etc", "/boot", "/proc", "/sys", "/dev", "C:\\Windows", "C:\\Program Files"];

/// Why `dir` must not be handed to an agent as its workspace (plan W8); None = fine.
pub fn unusable(dir: &Path) -> Option<String> {
    let real = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let home = user_home();
    if real.parent().is_none() || real == home.canonicalize().unwrap_or(home) {
        return Some(t!("目录范围过大，请选择具体的项目目录").into());
    }
    SYSTEM_DIRS.iter().any(|d| real.starts_with(d)).then(|| t!("不能使用系统目录").into())
}

/// Remote URLs configured in the repo containing `dir`.
async fn remotes(dir: &Path) -> Vec<String> {
    // Exits 1 when there is no remote at all.
    let listed = git(dir, &["config", "--get-regexp", r"^remote\..*\.url$"]).await.unwrap_or_default();
    listed.lines().filter_map(|l| l.split_once(' ').map(|(_, url)| url.to_string())).collect()
}

const DIR_LIST_MAX: usize = 500;

/// A bare drive like `D:` means the drive's current directory to Windows, not its root.
fn drive_root(mut path: String) -> String {
    if cfg!(windows) && path.len() == 2 && path.ends_with(':') {
        path.push('\\');
    }
    path
}

#[cfg(windows)]
fn fs_roots() -> Vec<String> {
    // GetLogicalDrives only reads a bitmask, so a disconnected network drive cannot stall the listing.
    let mask = unsafe { windows::Win32::Storage::FileSystem::GetLogicalDrives() };
    (b'A'..=b'Z').filter(|l| mask & (1 << (l - b'A')) != 0).map(|l| format!("{}:\\", l as char)).collect()
}

#[cfg(not(windows))]
fn fs_roots() -> Vec<String> {
    vec!["/".into()]
}

/// dir.list for the workspace picker: subdirectories of `path` (home when None) and the repo containing it.
pub async fn browse(request_id: String, path: Option<String>, hidden: bool) -> DirResult {
    let dir = path.map(drive_root).map(PathBuf::from).unwrap_or_else(user_home);
    let mut result = DirResult {
        request_id,
        path: dir.to_string_lossy().into_owned(),
        entries: vec![],
        git: None,
        unusable: None,
        roots: fs_roots(),
        places: vec![],
        can_create: true,
        error: None,
    };
    result.places = tokio::task::spawn_blocking(places).await.unwrap_or_default();
    if let Err(e) = existing_dir(&dir) {
        result.error = Some(e);
        return result;
    }
    let listed = dir.clone();
    result.entries = tokio::task::spawn_blocking(move || picker_entries(&listed, hidden)).await.unwrap_or_default();
    if let Ok(root) = git(&dir, &["rev-parse", "--show-toplevel"]).await {
        let branch = git(&dir, &["symbolic-ref", "--short", "-q", "HEAD"]).await.ok().map(|b| b.trim().to_string());
        result.git = Some(DirGit { root: root.trim().into(), remotes: remotes(&dir).await, branch });
    } else if git::is_bare_repo(&dir) {
        result.git =
            Some(DirGit { root: dir.to_string_lossy().into_owned(), remotes: remotes(&dir).await, branch: None });
    }
    result.unusable = unusable(&dir);
    result
}

/// The first DIR_LIST_MAX subdirectories by name (dot-directories only when `hidden`); only those are probed for a repo. The entry type comes with
/// the listing on most file systems, so only symlinks cost a stat to tell whether they lead to a directory.
fn picker_entries(dir: &Path, hidden: bool) -> Vec<DirEntry> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut dirs: Vec<(String, PathBuf)> = rd
        .flatten()
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e)))
        .filter(|(name, _)| hidden || !name.starts_with('.'))
        .filter(|(_, e)| e.file_type().is_ok_and(|t| t.is_dir() || t.is_symlink() && e.path().is_dir()))
        .map(|(name, e)| (name, e.path()))
        .collect();
    dirs.sort_by_key(|(name, _)| name.to_lowercase());
    dirs.truncate(DIR_LIST_MAX);
    dirs.into_iter()
        .map(|(name, path)| {
            let modified = path.metadata().and_then(|m| m.modified()).ok().and_then(ms);
            DirEntry { git: git::is_repo(&path), name, modified }
        })
        .collect()
}

fn ms(at: SystemTime) -> Option<u64> {
    Some(at.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// The picker's sidebar: the user's own folders, then mounted volumes, like Finder / Explorer.
fn places() -> Vec<DirPlace> {
    let mut out = user_places(&user_home());
    #[cfg(windows)]
    out.extend(fs_roots().into_iter().map(|r| place(DirPlaceKind::Volume, r.trim_end_matches('\\').into(), r)));
    #[cfg(target_os = "macos")]
    out.extend(volumes(Path::new("/Volumes")));
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        out.extend(volumes(Path::new("/mnt")));
        let user = user_home().file_name().map(|n| Path::new("/media").join(n));
        out.extend(user.map(|m| volumes(&m)).unwrap_or_default());
    }
    out
}

fn place(kind: DirPlaceKind, name: String, path: String) -> DirPlace {
    DirPlace { kind, name, path }
}

/// Home, Desktop, Documents and Downloads where they exist (on Windows also redirected into OneDrive).
fn user_places(home: &Path) -> Vec<DirPlace> {
    let mut out = vec![];
    if home.is_dir() {
        let name = home.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        out.push(place(DirPlaceKind::Home, name, home.to_string_lossy().into_owned()));
    }
    for (kind, dir) in [
        (DirPlaceKind::Desktop, "Desktop"),
        (DirPlaceKind::Documents, "Documents"),
        (DirPlaceKind::Downloads, "Downloads"),
    ] {
        let found = [home.join(dir), home.join("OneDrive").join(dir)].into_iter().find(|p| p.is_dir());
        if let Some(p) = found {
            out.push(place(kind, dir.into(), p.to_string_lossy().into_owned()));
        }
    }
    out
}

/// Mounted volumes under `root`, by name; symlinks (the boot volume in /Volumes points at `/`) are skipped.
#[cfg(unix)]
fn volumes(root: &Path) -> Vec<DirPlace> {
    let mut out: Vec<DirPlace> = subdirs(root)
        // Time Machine's local snapshots and similar system mounts, hidden by Finder too.
        .filter(|(name, _)| !name.starts_with('.') && !name.starts_with("com.apple."))
        .map(|(name, p)| place(DirPlaceKind::Volume, name, p.to_string_lossy().into_owned()))
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// dir.create for the picker's 新建文件夹: `name` must be one plain path segment, made directly in `parent`.
pub fn create_dir(parent: String, name: &str) -> Result<String, String> {
    let parent = PathBuf::from(drive_root(parent));
    existing_dir(&parent)?;
    let name = name.trim();
    let bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.chars().any(|c| c == '/' || c == '\\' || c.is_control() || cfg!(windows) && ":*?\"<>|".contains(c));
    if bad {
        return Err(t!("文件夹名称不合法").into());
    }
    let path = parent.join(name);
    std::fs::create_dir(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => t!("已有同名文件或文件夹").to_string(),
        _ => t!("无法新建文件夹：{e}", e = e),
    })?;
    Ok(path.to_string_lossy().into_owned())
}

impl Workspaces {
    /// Web `workspaces.list`, coalescing concurrent calls so simultaneous refreshes share one scan.
    pub async fn list_for_web(&self, config: Option<Config>) -> WebListing {
        self.listings.for_web(self.home.clone(), config).await
    }

    /// The web's chosen row if it is still that row (metadata only, without walking every workspace's size/git).
    async fn row(&self, config: Option<Config>, group_id: &str, bot_id: &str, path: &str) -> Result<Entry, String> {
        fetch_row(self.home.clone(), config, group_id, bot_id, path).await
    }

    /// Holds the clone of `entry` so no turn or git action starts in it meanwhile.
    fn hold_clone(&self, entry: &Entry, id: &str) -> Result<DirGuard, String> {
        self.hold(&clone_in(&entry.path), id).ok_or_else(|| t!("工作区正在使用中，请稍后再试").to_string())
    }

    /// Deletes the web's chosen workspace if it is still that row, still deletable (see [`delete`]) and no turn or
    /// git action is in it; services still running in it are stopped first.
    pub async fn delete_for_web(
        &self,
        config: Option<Config>,
        services: &crate::hosted::Services,
        (group_id, bot_id, path): (String, String, String),
    ) -> Result<(), String> {
        let entry = self.row(config, &group_id, &bot_id, &path).await?;
        self.delete_entry(entry, services).await
    }

    async fn delete_entry(&self, entry: Entry, services: &crate::hosted::Services) -> Result<(), String> {
        if !entry.deletable() {
            return Err(t!("只能删除已移出或未使用的托管工作区").into());
        }
        let _guard = self.hold_clone(&entry, &format!("delete:{}", entry.path.display()))?;
        services.stop_in(&entry.path).await;
        let clone_dir = clone_in(&entry.path);
        let _repo_lock = if git::is_linked_worktree(&clone_dir) {
            worktree::repo_lock_for_dir(&self.home, &self.store, &clone_dir).await
        } else {
            None
        };
        let (home, path) = (self.home.clone(), entry.path.clone());
        tokio::task::spawn_blocking(move || delete(&home, &entry)).await.map_err(|e| e.to_string())??;
        self.listings.invalidate(&path);
        Ok(())
    }

    /// 瘦身: `git gc --prune=now` in a managed clone (or `--prune=1.hour.ago` on the shared bare cache for a linked
    /// worktree under `repo_lock`, protected by turn snapshot pins); its size before and after.
    pub async fn gc_for_web(
        &self,
        config: Option<Config>,
        (group_id, bot_id, path): (String, String, String),
    ) -> Result<(u64, u64), String> {
        let entry = self.row(config, &group_id, &bot_id, &path).await?;
        self.gc_entry(&entry).await
    }

    async fn gc_entry(&self, entry: &Entry) -> Result<(u64, u64), String> {
        let dir = clone_in(&entry.path);
        if entry.kind != EntryKind::Managed || entry.state == EntryState::Running || !git::is_repo(&dir) {
            return Err(t!("只能整理未在运行的托管仓库").into());
        }
        let _guard = self.hold_clone(entry, &format!("gc:{}", entry.path.display()))?;
        let size = |p: PathBuf| async move {
            tokio::task::spawn_blocking(move || dir_size(&p, SIZE_MAX_ENTRIES)).await.map_err(|e| e.to_string())
        };
        if git::is_linked_worktree(&dir) {
            let cache = git::resolve_common_dir(&dir)
                .ok_or_else(|| t!("整理失败：{e}", e = t!("缺少 Git 公共目录")))?;
            let _repo_lock = worktree::repo_lock_for_dir(&self.home, &self.store, &dir).await;
            let before = size(cache.clone()).await?;
            git(&cache, &["gc", "--prune=1.hour.ago", "--quiet"]).await.map_err(|e| t!("整理失败：{e}", e = e))?;
            return Ok((before, size(cache).await?));
        }
        let before = size(entry.path.clone()).await?;
        git(&dir, &["gc", "--prune=now", "--quiet"]).await.map_err(|e| t!("整理失败：{e}", e = e))?;
        self.listings.invalidate(&entry.path);
        Ok((before, size(entry.path.clone()).await?))
    }
}

pub mod local_wt;
#[cfg(test)]
mod tests;
