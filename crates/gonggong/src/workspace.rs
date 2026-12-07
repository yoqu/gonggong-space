//! Per-(group, bot) workspaces (spec §4.2, §4.3): managed clones made with the owner's own git credentials, and /cd
//! bindings to the owner's existing directories. Also the directory picker and the desktop 工作区 page.
use crate::coalesce::Coalesce;
use crate::config::{Config, user_home};
use crate::git::{self, git};
use crate::git_read::GitReads;
use crate::layout;
use crate::protocol::{
    DaemonToServer, DirEntry, DirGit, DirPlace, DirPlaceKind, DirResult, GitStatus, RepoAccessReason, RepoFind,
    RepoFound, RepoSpec, RunStart, ServerToDaemon, Tier, WorkspaceCd, WorkspaceEnsure, WorkspaceKind, WorkspaceNames,
    WorkspaceSpec, WorkspaceState, WorkspaceStateKind,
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
    match &spec.cd_path {
        Some(path) => PathBuf::from(path),
        None => managed_path(home, group, bot, spec.repo.as_ref()),
    }
}

mod gate;
mod listing;
use gate::{Holder, dir_question};
pub(crate) use gate::{WriteGate, parallel};
pub use listing::{
    Backup, Changes, Disk, Entry, EntryKind, EntryState, Pair, backups, changes, delete, dir_size, disk, fetch_pairs,
    human_size, list, list_for_web, reset_cd, touch_used,
};
use listing::{SIZE_MAX_ENTRIES, clone_in, fetch_row, subdirs, used_marker};

type WebListing = Result<(Vec<Entry>, Option<Disk>), String>;

/// Serializes clones and run cwd resolution of one (group, bot).
type Locks = Mutex<HashMap<(String, String), Arc<tokio::sync::Mutex<()>>>>;
type Requests = Mutex<HashMap<(String, String), watch::Sender<bool>>>;

pub struct Workspaces {
    home: PathBuf,
    locks: Locks,
    requests: Requests,
    /// Turns in each real directory, across groups and bots sharing it (plan W10): one at a time unless the group
    /// confirmed running beside the others.
    dirs: Mutex<HashMap<PathBuf, watch::Sender<Vec<Holder>>>>,
    /// Coalesces concurrent `workspaces.list` requests so refreshes or multiple tabs share one disk/git scan.
    listings: Coalesce<(), WebListing>,
}

/// The shared-directory confirmation of a waiting turn.
enum Ask {
    Unasked,
    Pending(String, oneshot::Receiver<bool>),
    /// Answered, or nobody to ask: wait without asking again.
    Answered,
}

/// A turn's place in its directory, given up when dropped.
pub(crate) struct DirGuard {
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

/// Ready: the directory, its git status and (for /cd directories) its remote URLs.
type Outcome = Result<(PathBuf, Option<GitStatus>, Vec<String>), Failed>;

impl Workspaces {
    pub fn new(home: PathBuf) -> Self {
        Workspaces {
            home,
            locks: Mutex::default(),
            requests: Mutex::default(),
            dirs: Mutex::default(),
            listings: Coalesce::default(),
        }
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
    pub(crate) fn hold(&self, dir: &Path, id: &str) -> Option<DirGuard> {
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
        let outcome = self.managed(group, bot, &names, req.repo.as_ref(), extras, || reply(None), &mut cancel).await;
        reply(Some(outcome));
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
                self.managed(group, bot, &names, req.repo.as_ref(), &[], || reply(None), &mut cancel).await
            }
            Some(path) => {
                let dir = PathBuf::from(path);
                match check_cd(&dir, req.repo.as_ref().filter(|_| !req.force)).await {
                    Ok(()) => {
                        // A non-git dir still reports the repos below it.
                        let status = git::status(&dir, &[], WorkspaceKind::Cd).await.ok();
                        let remotes = if git::is_repo(&dir) { remotes(&dir).await } else { vec![] };
                        Ok((dir, status, remotes))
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
        let skip = layout::root(&self.home);
        let paths =
            tokio::task::spawn_blocking(move || find_clones(&user_home(), &want, &skip)).await.unwrap_or_default();
        RepoFound {
            request_id: req.request_id,
            managed_path: managed.to_string_lossy().into_owned(),
            paths: paths.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
        }
    }

    /// The directory a (group, bot) works in: the /cd directory, else the managed path.
    pub fn dir(&self, group: &str, bot: &str, spec: &WorkspaceSpec) -> PathBuf {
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
        let extras = self.extras(group, bot, &names, &spec.extra_repos, &mut || {}, &mut cancelled).await;
        add_dirs(spec, extras.map_err(|f| f.message)?);
        if let Some(path) = &spec.cd_path {
            let dir = PathBuf::from(path);
            return if dir.is_dir() { Ok(dir) } else { Err(t!("/cd 目录不存在：{path}", path = path)) };
        }
        let dir = self.settle(group, bot, &names, spec.repo.as_ref()).await?;
        prepare(&dir, spec.repo.as_ref(), || {}, &mut cancelled).await.map_err(|f| f.message)?;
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
        on_clone: impl Fn() + Send + Sync,
        cancel: &mut watch::Receiver<bool>,
    ) -> Outcome {
        let dir = self.settle(group, bot, names, repo).await?;
        prepare(&dir, repo, &on_clone, cancel).await?;
        let extras = self.extras(group, bot, names, extra_repos, &mut || on_clone(), cancel).await?;
        let git = match repo {
            Some(_) => git::status(&dir, &extras, WorkspaceKind::Managed).await.ok(),
            None => None,
        };
        Ok((dir, git, vec![]))
    }

    /// Clones the group's extra repos that are missing (existing clones are kept as they are), each to its own
    /// managed path beside the repo's.
    async fn extras(
        &self,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        repos: &[RepoSpec],
        on_clone: &mut (dyn FnMut() + Send),
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<Vec<PathBuf>, Failed> {
        let mut dirs = vec![];
        for repo in repos {
            let dir = self.settle(group, bot, names, Some(repo)).await?;
            prepare(&dir, Some(repo), &mut *on_clone, cancel).await.map_err(|f| Failed {
                message: t!("附加仓库 {name}：{e}", name = repo_name(&repo.url), e = f.message),
                ..f
            })?;
            dirs.push(dir);
        }
        Ok(dirs)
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
pub(crate) async fn report_git(out: &Outbox, group: &str, bot: &str, ws: &WorkspaceSpec, dir: &Path, git: &GitReads) {
    let (kind, remotes) =
        if ws.cd_path.is_some() { (WorkspaceKind::Cd, remotes(dir).await) } else { (WorkspaceKind::Managed, vec![]) };
    let extras: Vec<PathBuf> = ws.extra_dirs.iter().map(PathBuf::from).filter(|d| d.is_dir()).collect();
    let status = git.status(dir, &extras, kind).await.ok();
    send_state(out, group, bot, None, Some(Ok((dir.to_path_buf(), status, remotes))));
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
    if is_clone_root(dir).await {
        // Clones made before autocrlf was enforced get it too (spec §12 risk 1). Every turn passes here: only an
        // actual change rewrites .git/config, which the agent's own git commands may be reading or locking.
        let current = git(dir, &["config", "--local", "--get", "core.autocrlf"]).await.unwrap_or_default();
        if current.trim() != "false" {
            git(dir, &["config", "core.autocrlf", "false"]).await?;
        }
    } else {
        on_clone();
        clone(dir, repo, cancel).await?;
    }
    init_submodules(dir, cancel).await?;
    Ok(())
}

/// Checks out the submodules this clone never initialized (fresh clones, clones from before submodules were
/// supported), one at a time so a broken one doesn't hold back the rest. A failed one stays initialized, so later
/// runs don't retry it; the workspace works without it.
async fn init_submodules(dir: &Path, cancel: &mut watch::Receiver<bool>) -> Result<(), Failed> {
    for (name, path) in git::gitmodules(dir).await {
        if git(dir, &["config", "--get", &format!("submodule.{name}.url")]).await.is_ok() {
            continue;
        }
        let args = ["submodule", "update", "--init", "--recursive", "--", &path];
        let result = tokio::select! {
            _ = cancelled(cancel) => return Err(Failed::cancelled()),
            result = repo::remote_git(dir, &args, None) => result,
        };
        if let Err(f) = result {
            tracing::warn!("submodule {path} of {} not checked out: {}", dir.display(), f.detail);
        }
    }
    Ok(())
}

async fn is_clone_root(dir: &Path) -> bool {
    let Ok(top) = git(dir, &["rev-parse", "--show-toplevel"]).await else { return false };
    matches!((Path::new(top.trim()).canonicalize(), dir.canonicalize()), (Ok(a), Ok(b)) if a == b)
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
    if dir.exists() {
        tokio::fs::remove_dir_all(dir).await.map_err(io)?;
    }
    let target = partial.to_string_lossy();
    let mut first = None;
    for url in repo::candidates(&repo.url, repo.protocol) {
        if partial.exists() {
            tokio::fs::remove_dir_all(&partial).await.map_err(io)?;
        }
        let args = ["clone", "-q", "-c", "core.autocrlf=false", "--branch", &repo.branch, "--", &url, &target];
        let result = tokio::select! {
            _ = cancelled(cancel) => {
                let _ = tokio::fs::remove_dir_all(&partial).await;
                return Err(Failed::cancelled());
            }
            result = repo::remote_git(parent, &args, None) => result,
        };
        match result {
            Ok(_) => return Ok(tokio::fs::rename(&partial, dir).await.map_err(io)?),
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
    let _ = tokio::fs::remove_dir_all(&partial).await;
    let f = first.expect("candidates is never empty");
    Err(Failed { reason: Some(f.reason), message: t!("clone 失败：{detail}", detail = f.detail), cancelled: false })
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
    if !git(dir, &["rev-parse", "--is-inside-work-tree"]).await.is_ok_and(|s| s.trim() == "true") {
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

/// Bounds of the repo.find walk: deep enough for `~/Documents/code/<repo>`, cheap enough to answer in a moment.
const FIND_DEPTH: usize = 4;
const FIND_MAX_DIRS: usize = 20_000;
const FIND_SKIP: [&str; 9] =
    ["node_modules", "target", "dist", "build", "vendor", "Library", "Applications", "Pictures", "Movies"];

/// Work trees under `root` whose origin is `want` (a normalized remote); hidden dirs (the id-layout clones under
/// `~/.gonggong` among them), the managed workspaces' `skip` and other work trees are not descended into.
fn find_clones(root: &Path, want: &str, skip: &Path) -> Vec<PathBuf> {
    let mut found = vec![];
    let mut queue = std::collections::VecDeque::from([(root.to_path_buf(), 0)]);
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        seen += 1;
        if seen > FIND_MAX_DIRS {
            break;
        }
        if dir.join(".git").is_dir() {
            if origin_of(&dir).is_some_and(|url| normalize_remote(&url) == want) {
                found.push(dir);
            }
            continue;
        }
        if depth == FIND_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || FIND_SKIP.contains(&&*name) {
                continue;
            }
            if e.file_type().is_ok_and(|t| t.is_dir()) && e.path() != skip {
                queue.push_back((e.path(), depth + 1));
            }
        }
    }
    found
}

/// `remote.origin.url` read from `.git/config` directly: spawning git for every repo would make the walk slow.
fn origin_of(dir: &Path) -> Option<String> {
    let config = std::fs::read_to_string(dir.join(".git/config")).ok()?;
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_origin = line == r#"[remote "origin"]"#;
        } else if in_origin
            && let Some((key, value)) = line.split_once('=')
            && key.trim() == "url"
        {
            return Some(value.trim().to_string());
        }
    }
    None
}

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
        self.list_coalesced(list_for_web(self.home.clone(), config)).await
    }

    async fn list_coalesced(
        &self,
        compute: impl std::future::Future<Output = WebListing> + Send + 'static,
    ) -> WebListing {
        self.listings.run((), compute).await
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
        let home = self.home.clone();
        tokio::task::spawn_blocking(move || delete(&home, &entry)).await.map_err(|e| e.to_string())?
    }

    /// 瘦身: `git gc --prune=now` in a managed clone no turn is in; its size before and after.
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
        let before = size(entry.path.clone()).await?;
        git(&dir, &["gc", "--prune=now", "--quiet"]).await.map_err(|e| t!("整理失败：{e}", e = e))?;
        Ok((before, size(entry.path.clone()).await?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clone_at(dir: &Path, origin: &str) {
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(
            dir.join(".git/config"),
            format!("[core]\n\tbare = false\n[remote \"origin\"]\n\turl = {origin}\n\tfetch = +refs/heads/*\n"),
        )
        .unwrap();
    }

    #[test]
    fn finds_local_clones_of_the_repo_by_origin() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        clone_at(&h.join("code/pay-server"), "git@git.corp:pay/pay-server.git");
        clone_at(&h.join("Documents/work/pay"), "https://git.corp/pay/pay-server");
        clone_at(&h.join("code/other"), "git@git.corp:pay/other.git");
        clone_at(&h.join("code/node_modules/pay-server"), "git@git.corp:pay/pay-server.git");
        clone_at(&h.join(".gonggong/workspaces/g/b/r"), "git@git.corp:pay/pay-server.git");
        clone_at(&h.join("a/b/c/d/e/too-deep"), "git@git.corp:pay/pay-server.git");
        // Not descended into: a clone nested in another work tree is that tree's business.
        clone_at(&h.join("code/other/vendor/pay"), "git@git.corp:pay/pay-server.git");
        // The managed workspaces are not the owner's own clones.
        clone_at(&h.join("gonggong/workspaces/g/pay"), "git@git.corp:pay/pay-server.git");
        let skip = h.join("gonggong/workspaces");
        let mut found = find_clones(h, &normalize_remote("git@git.corp:pay/pay-server.git"), &skip);
        found.sort();
        assert_eq!(found, vec![h.join("Documents/work/pay"), h.join("code/pay-server")]);
    }

    fn pair(group: &str, kind: WorkspaceKind, repo: Option<&str>) -> Pair {
        Pair {
            group_id: group.into(),
            group_name: format!("群 {group}"),
            group_kind: "group".into(),
            bot_id: "bw".into(),
            bot_name: "小王的 Claude".into(),
            kind,
            cd_path: None,
            repo_id: repo.map(Into::into),
            extra_repo_ids: vec![],
            removed: false,
            running: false,
        }
    }

    fn file(path: &Path, bytes: usize) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![b'x'; bytes]).unwrap();
    }

    /// pay: managed + running, with an extra repo r9; data: /cd bound with its old managed clone left; old: removed; dm: repo-less, never
    /// run; gx: a dir the server no longer knows.
    fn fixture() -> (tempfile::TempDir, tempfile::TempDir, Vec<Pair>) {
        let home = tempfile::tempdir().unwrap();
        let cd = tempfile::tempdir().unwrap();
        let ws = home.path().join("workspaces");
        file(&ws.join("pay/bw/r1/src/main.go"), 1000);
        file(&ws.join("pay/bw/r1.partial/x"), 5);
        file(&ws.join("pay/bw/r9/web/x"), 40);
        file(&ws.join("data/bw/r2/a"), 300);
        file(&ws.join("old/bw/r3/a"), 2000);
        file(&ws.join("old/bw/r3/b/c"), 500);
        file(&ws.join("gx/by/_empty/notes.md"), 7);
        file(&cd.path().join("mine.go"), 10);
        let mut pay = pair("pay", WorkspaceKind::Managed, Some("r1"));
        pay.running = true;
        pay.extra_repo_ids = vec!["r9".into()];
        let mut data = pair("data", WorkspaceKind::Cd, Some("r2"));
        data.cd_path = Some(cd.path().to_string_lossy().into_owned());
        let mut old = pair("old", WorkspaceKind::Managed, None);
        old.removed = true;
        let mut dm = pair("dm", WorkspaceKind::Managed, None);
        dm.group_kind = "dm".into();
        (home, cd, vec![pay, data, old, dm])
    }

    #[test]
    fn lists_active_pairs_and_leftover_dirs_with_sizes() {
        let (home, cd, pairs) = fixture();
        let ws = home.path().join("workspaces");
        let rows: Vec<_> = list(home.path(), &pairs)
            .into_iter()
            .map(|e| (e.group_id.clone(), e.kind, e.path.clone(), e.size, e.state, e.deletable()))
            .collect();
        use EntryKind::*;
        use EntryState::*;
        assert_eq!(
            rows,
            vec![
                ("pay".into(), Managed, ws.join("pay/bw/r1"), Some(1000), Running, false),
                ("pay".into(), Managed, ws.join("pay/bw/r9"), Some(40), Running, false),
                ("data".into(), Cd, cd.path().to_path_buf(), None, Idle, false),
                ("dm".into(), Empty, ws.join("dm/bw/_empty"), Some(0), Idle, false),
                ("data".into(), Managed, ws.join("data/bw/r2"), Some(300), Unused, true),
                ("gx".into(), Empty, ws.join("gx/by/_empty"), Some(7), Removed, true),
                ("old".into(), Managed, ws.join("old/bw/r3"), Some(2500), Removed, true),
            ]
        );
        let entries = list(home.path(), &pairs);
        let old = entries.iter().find(|e| e.group_id == "old").unwrap();
        assert_eq!((old.group_name.as_deref(), old.state_label()), (Some("群 old"), "已移出 · 2.5 KB".into()));
        assert_eq!(entries.iter().find(|e| e.group_id == "gx").unwrap().bot_name, None);
        assert!(entries.iter().find(|e| e.group_id == "dm").unwrap().dm);
        assert_eq!(entries[2].kind_label(), "本机目录");
        assert!(old.matches("old/bw") && old.matches("群 old/小王的 Claude") && !old.matches("old"));
        let gx = entries.iter().find(|e| e.group_id == "gx").unwrap();
        assert_eq!((gx.group_label(), gx.bot_label()), ("gx".into(), "by"));
        assert_eq!(entries[3].group_label(), "私聊");
    }

    #[test]
    fn deletes_only_removed_or_unused_managed_dirs_and_never_cd_dirs() {
        let (home, cd, pairs) = fixture();
        let h = home.path();
        let entries = list(h, &pairs);
        let get = |g: &str, kind| entries.iter().find(|e| e.group_id == g && e.kind == kind).unwrap().clone();

        delete(h, &get("old", EntryKind::Managed)).unwrap();
        assert!(!h.join("workspaces/old").exists(), "emptied group/bot dirs are removed too");
        delete(h, &get("data", EntryKind::Managed)).unwrap();
        assert!(!h.join("workspaces/data").exists());

        assert!(delete(h, &get("pay", EntryKind::Managed)).is_err());
        let cd_entry = get("data", EntryKind::Cd);
        assert!(delete(h, &cd_entry).is_err());
        let forged = Entry { state: EntryState::Removed, kind: EntryKind::Managed, ..cd_entry };
        assert!(delete(h, &forged).unwrap_err().starts_with("不是托管工作区目录"));
        let escape = Entry { path: h.join("workspaces/pay/bw/../../../backups"), ..forged.clone() };
        assert!(delete(h, &escape).is_err());
        assert!(cd.path().join("mine.go").exists());
        assert!(h.join("workspaces/pay/bw/r1/src/main.go").exists());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(cd.path(), h.join("workspaces/gx/by/link")).unwrap();
            let link = Entry { path: h.join("workspaces/gx/by/link"), ..forged };
            assert!(delete(h, &link).is_err());
            assert!(cd.path().join("mine.go").exists());
        }
    }

    #[test]
    fn lists_and_deletes_both_layouts_and_finds_the_clone_by_repo_id() {
        let home = tempfile::tempdir().unwrap();
        let (h, ws) = (home.path(), home.path().join("workspaces"));
        file(&ws.join("old/bw/r1/.git/HEAD"), 10);
        file(&ws.join("new/bw/r2/pay-server/.git/HEAD"), 20);
        file(&ws.join("new/bw/r2/pay-server/a"), 30);
        file(&ws.join("new/bw/r2/pay-server.partial/x"), 5);
        file(&ws.join("mid/bw/r3.moving/.git/HEAD"), 7);
        let rows: Vec<_> = list(h, &[]).into_iter().map(|e| (e.path.clone(), e.size, e.deletable())).collect();
        assert_eq!(rows, vec![(ws.join("new/bw/r2"), Some(55), true), (ws.join("old/bw/r1"), Some(10), true)]);

        assert_eq!(managed_clone(h, "old", "bw", Some("r1")), ws.join("old/bw/r1"));
        assert_eq!(managed_clone(h, "new", "bw", Some("r2")), ws.join("new/bw/r2/pay-server"));
        assert_eq!(managed_clone(h, "none", "bw", Some("r9")), ws.join("none/bw/r9"));
        assert_eq!(managed_clone(h, "new", "bw", None), ws.join("new/bw/_empty"));

        for e in list(h, &[]) {
            delete(h, &e).unwrap();
        }
        assert!(!ws.join("new").exists() && !ws.join("old").exists());
        assert!(ws.join("mid/bw/r3.moving/.git/HEAD").exists(), "an interrupted move is never offered for deletion");
    }

    #[test]
    fn lists_and_deletes_workspaces_in_the_named_layout() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        let names = WorkspaceNames { group: "支付组".into(), bot: "小码".into() };
        let place = |key: &str, leaf: &str| layout::assign(h, key, &names, leaf).unwrap();
        // pay: active on r1 (still in the id layout too, left over), r2 dropped since; gone: a group the Bot left.
        let r1 = place("pay/bw/r1", "pay-server");
        let r2 = place("pay/bw/r2", "web");
        let gone = place("gone/bw/_empty", "_empty");
        file(&r1.join("main.go"), 100);
        file(&r2.join("index.ts"), 20);
        file(&gone.join("notes.md"), 7);
        file(&h.join("workspaces/pay/bw/r1/pay-server/old.go"), 5);
        touch_used(h, &r1);
        let rows: Vec<_> = list(h, &[pair("pay", WorkspaceKind::Managed, Some("r1"))])
            .into_iter()
            .map(|e| (e.group_id.clone(), e.path.clone(), e.size, e.state, e.last_used_at.is_some()))
            .collect();
        use EntryState::*;
        assert_eq!(
            rows,
            vec![
                ("pay".into(), r1.clone(), Some(100), Idle, true),
                ("pay".into(), h.join("workspaces/pay/bw/r1"), Some(5), Unused, false),
                ("gone".into(), gone.clone(), Some(7), Removed, false),
                ("pay".into(), r2.clone(), Some(20), Unused, false),
            ]
        );

        for e in list(h, &[pair("pay", WorkspaceKind::Managed, Some("r1"))]).iter().filter(|e| e.deletable()) {
            delete(h, e).unwrap();
        }
        assert!(r1.join("main.go").exists() && !r2.exists() && !h.join("workspaces/pay").exists());
        assert!(!gone.parent().unwrap().parent().unwrap().exists(), "the emptied group dir goes too");
        assert_eq!(layout::read(h).into_keys().collect::<Vec<_>>(), ["pay/bw/r1"]);
        let outside = Entry { path: layout::root(h).join("支付组"), state: Removed, ..list(h, &[]).remove(0) };
        assert!(delete(h, &outside).is_err(), "only a workspace, never its group dir");
    }

    #[test]
    fn sizes_do_not_follow_symlinks_and_stop_at_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let big = tempfile::tempdir().unwrap();
        file(&big.path().join("huge"), 50_000);
        for i in 0..5 {
            file(&dir.path().join(format!("f{i}")), 10);
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(big.path(), dir.path().join("link")).unwrap();
        assert_eq!(dir_size(dir.path(), 1000), 50);
        assert!(dir_size(dir.path(), 2) <= 20);
        assert_eq!(dir_size(&dir.path().join("missing"), 10), 0);
    }

    #[test]
    fn lists_local_backups_newest_first() {
        let home = tempfile::tempdir().unwrap();
        assert!(backups(home.path()).is_empty());
        file(&home.path().join("backups/web-site/0921-1540/a.tsx"), 40);
        file(&home.path().join("backups/g1/old.patch"), 12);
        let names: Vec<_> = backups(home.path()).into_iter().map(|b| (b.name, b.size)).collect();
        assert_eq!(names, vec![("g1/old.patch".into(), 12), ("web-site/0921-1540".into(), 40)]);
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    /// A clone at `<root>/app` with one local-only commit and one changed file.
    fn repo_at(root: &Path) -> PathBuf {
        let dir = root.join("app");
        std::fs::create_dir_all(&dir).unwrap();
        git_in(&dir, &["init", "-q"]);
        file(&dir.join("a.txt"), 10);
        git_in(&dir, &["add", "."]);
        git_in(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
        file(&dir.join("b.txt"), 10);
        dir
    }

    #[test]
    fn records_when_a_turn_last_used_a_managed_workspace() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        file(&h.join("workspaces/g/b/r1/pay/a"), 10);
        file(&h.join("workspaces/g/b/r2/pay/a"), 10);
        touch_used(h, &h.join("workspaces/g/b/r1/pay"));
        touch_used(h, Path::new("/elsewhere/mine"));
        let entries = list(h, &[]);
        assert_eq!(entries.len(), 2, "the marker is not a workspace");
        let used = entries[0].last_used_at.unwrap();
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64;
        assert!(now.abs_diff(used) < 60_000);
        assert_eq!(entries[1].last_used_at, None);
        delete(h, &entries[0]).unwrap();
        assert!(!h.join("workspaces/g/b/.r1.used").exists());
    }

    #[tokio::test]
    async fn counts_uncommitted_files_and_commits_on_no_remote() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("workspaces/g/b/r1");
        repo_at(&root);
        let mut entry = list(home.path(), &[]).remove(0);
        assert_eq!(changes(&entry).await, Ok(Some(Changes { uncommitted: 1, unpushed: 1 })));
        entry.kind = EntryKind::Empty;
        assert_eq!(changes(&entry).await, Ok(None));
    }

    #[tokio::test]
    async fn deletes_and_gcs_only_workspaces_nothing_is_in() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        let clone = repo_at(&h.join("workspaces/g/b/r1"));
        let ws = Workspaces::new(h.to_path_buf());
        let services = crate::hosted::Services::new(h);
        let entry = list(h, &[]).remove(0);

        let busy = ws.hold(&clone, "manual").unwrap();
        assert!(ws.gc_entry(&entry).await.unwrap_err().contains("正在使用"));
        assert!(ws.delete_entry(entry.clone(), &services).await.unwrap_err().contains("正在使用"));
        drop(busy);

        let (before, after) = ws.gc_entry(&entry).await.unwrap();
        assert!(before > 0 && after > 0);
        let running = Entry { state: EntryState::Running, ..entry.clone() };
        assert!(ws.gc_entry(&running).await.is_err());
        ws.delete_entry(entry, &services).await.unwrap();
        assert!(!h.join("workspaces/g").exists());
    }

    #[test]
    fn lists_subdirectories_with_their_modified_time() {
        let dir = tempfile::tempdir().unwrap();
        file(&dir.path().join("app/a"), 1);
        let entries = picker_entries(dir.path(), false);
        assert_eq!(entries.len(), 1);
        let now = ms(SystemTime::now()).unwrap();
        assert!(now.abs_diff(entries[0].modified.unwrap()) < 60_000);
    }

    #[test]
    fn offers_the_user_folders_that_exist() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        std::fs::create_dir_all(h.join("Desktop")).unwrap();
        std::fs::create_dir_all(h.join("OneDrive/Documents")).unwrap();
        let got: Vec<_> = user_places(h).into_iter().map(|p| (p.kind, p.path)).collect();
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        assert_eq!(
            got,
            vec![
                (DirPlaceKind::Home, s(h.to_path_buf())),
                (DirPlaceKind::Desktop, s(h.join("Desktop"))),
                (DirPlaceKind::Documents, s(h.join("OneDrive/Documents"))),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn lists_mounted_volumes_but_not_links_to_the_boot_volume() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("Backup")).unwrap();
        std::fs::create_dir_all(root.path().join(".hidden")).unwrap();
        std::fs::create_dir_all(root.path().join("com.apple.TimeMachine.localsnapshots")).unwrap();
        std::os::unix::fs::symlink("/", root.path().join("Macintosh HD")).unwrap();
        let names: Vec<_> = volumes(root.path()).into_iter().map(|p| (p.kind, p.name)).collect();
        assert_eq!(names, vec![(DirPlaceKind::Volume, "Backup".to_string())]);
    }

    #[test]
    fn creates_one_plain_folder_in_an_existing_parent() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().to_string_lossy().into_owned();
        let made = create_dir(parent.clone(), " 新项目 ").unwrap();
        assert_eq!(PathBuf::from(&made), dir.path().join("新项目"));
        assert!(dir.path().join("新项目").is_dir());
        assert_eq!(create_dir(parent.clone(), "新项目").unwrap_err(), "已有同名文件或文件夹");
        for bad in ["", "..", "a/b", "a\\b"] {
            assert_eq!(create_dir(parent.clone(), bad).unwrap_err(), "文件夹名称不合法", "{bad:?}");
        }
        assert!(create_dir(dir.path().join("missing").to_string_lossy().into_owned(), "x").is_err());
        assert!(create_dir("relative".into(), "x").is_err());
    }

    #[test]
    fn human_sizes() {
        assert_eq!(human_size(0), "0 B");
        assert_eq!(human_size(2500), "2.5 KB");
        assert_eq!(human_size(412_000_000), "412 MB");
        assert_eq!(human_size(1_800_000_000), "1.8 GB");
    }
}
