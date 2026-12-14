use super::{
    DirGuard, Entry, EntryKind, EntryState, Holder, Pair, Workspaces, add_dirs, leaf, submodule, worktree,
};
use crate::protocol::*;
use crate::service::Outbox;
use crate::{git, repo, t};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::watch;

const INSTANCES_FILE: &str = "instances.json";
const ISOLATED_DIR: &str = "isolated";

pub fn isolated_root(home: &Path) -> PathBuf {
    home.join(ISOLATED_DIR)
}

pub fn instances_file(home: &Path) -> PathBuf {
    home.join(INSTANCES_FILE)
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstanceManifest {
    #[serde(default)]
    entries: Vec<WorkspaceInstanceRecord>,
}

struct BindLease {
    _guard: DirGuard,
    expires_at: Instant,
}

#[derive(Default)]
pub(super) struct StoreInner {
    pub(super) records: HashMap<String, WorkspaceInstanceRecord>,
    pub(super) active_preps: HashMap<(String, String), (String, u32)>,
    pub(super) cancels: HashMap<String, watch::Sender<bool>>,
    leases: HashMap<String, BindLease>,
}

pub struct InstanceStore {
    home: PathBuf,
    pub(super) inner: Mutex<StoreInner>,
}

impl InstanceStore {
    pub fn resolve_dir(&self, group_id: &str, bot_id: &str, workspace_id: &str) -> PathBuf {
        let guard = self.inner.lock().unwrap();
        if let Some(rec) = guard.records.get(workspace_id)
            && rec.group_id == group_id
            && rec.bot_id == bot_id
            && rec.state == WorkspaceInstancePhase::Ready
            && let Some(ref p) = rec.path
        {
            return PathBuf::from(p);
        }
        isolated_root(&self.home).join(safe_seg(workspace_id, "instance")).join(".unready")
    }

    pub fn load(home: &Path) -> Self {
        let manifest = read_manifest(home);
        let mut records = HashMap::new();
        let mut interrupted = false;
        for mut rec in manifest.entries {
            if matches!(rec.state, WorkspaceInstancePhase::Preparing | WorkspaceInstancePhase::Verifying) {
                rec.state = WorkspaceInstancePhase::Attention;
                rec.revision += 1;
                rec.error = Some(t!("客户端重启，准备已中断").into());
                rec.error_code = Some("interrupted".into());
                interrupted = true;
            }
            records.insert(rec.workspace_id.clone(), rec);
        }
        let store = Self { home: home.to_path_buf(), inner: Mutex::new(StoreInner { records, ..Default::default() }) };
        if interrupted {
            let guard = store.inner.lock().unwrap();
            let _ = write_manifest(home, &guard.records);
        }
        store
    }

    pub fn get(&self, workspace_id: &str) -> Option<WorkspaceInstanceRecord> {
        self.inner.lock().unwrap().records.get(workspace_id).cloned()
    }

    pub fn list(&self, group_id: Option<&str>, bot_id: Option<&str>) -> Vec<WorkspaceInstanceRecord> {
        let guard = self.inner.lock().unwrap();
        let mut rows: Vec<_> = guard
            .records
            .values()
            .filter(|r| group_id.is_none_or(|g| r.group_id == g) && bot_id.is_none_or(|b| r.bot_id == b))
            .cloned()
            .collect();
        rows.sort_by(|a, b| a.workspace_id.cmp(&b.workspace_id));
        rows
    }

    pub fn protected_paths(&self) -> Vec<PathBuf> {
        self.inner
            .lock()
            .unwrap()
            .records
            .values()
            .filter_map(|r| r.path.as_ref().map(PathBuf::from))
            .collect()
    }

    pub(super) fn save_locked(&self, guard: &StoreInner) -> Result<(), String> {
        write_manifest(&self.home, &guard.records)
    }
}

fn read_manifest(home: &Path) -> InstanceManifest {
    let Ok(bytes) = std::fs::read(instances_file(home)) else { return InstanceManifest::default() };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write_manifest(home: &Path, records: &HashMap<String, WorkspaceInstanceRecord>) -> Result<(), String> {
    std::fs::create_dir_all(home).map_err(|e| format!("create home failed: {e}"))?;
    let mut entries: Vec<_> = records.values().cloned().collect();
    entries.sort_by(|a, b| a.workspace_id.cmp(&b.workspace_id));
    let body = serde_json::to_vec_pretty(&InstanceManifest { entries }).map_err(|e| e.to_string())?;
    let dest = instances_file(home);
    let tmp = home.join(format!("{INSTANCES_FILE}.tmp.{}", std::process::id()));
    std::fs::write(&tmp, body).map_err(|e| format!("write instances.json tmp failed: {e}"))?;
    std::fs::rename(&tmp, &dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename instances.json failed: {e}")
    })
}

pub(super) fn canon_or_lexical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| {
        let mut out = PathBuf::new();
        for c in path.components() {
            match c {
                std::path::Component::ParentDir => {
                    out.pop();
                }
                std::path::Component::CurDir => {}
                other => out.push(other.as_os_str()),
            }
        }
        out
    })
}

fn safe_seg(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' => '-',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        fallback.into()
    } else {
        trimmed.into()
    }
}

fn instance_leaf(repo: Option<&RepoSpec>, local_path: Option<&str>) -> String {
    if let Some(r) = repo {
        return safe_seg(&leaf(Some(r)), "repo");
    }
    if let Some(lp) = local_path
        && let Some(name) = Path::new(lp).file_name().and_then(|n| n.to_str())
    {
        return safe_seg(name, "workspace");
    }
    "workspace".into()
}

fn instance_dir(home: &Path, workspace_id: &str, leaf_name: &str) -> PathBuf {
    isolated_root(home).join(safe_seg(workspace_id, "instance")).join(safe_seg(leaf_name, "workspace"))
}

pub fn managed_roots(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join("workspaces"),
        crate::layout::root(home),
        isolated_root(home),
        home.join("local-wt"),
        home.join("worktrees"),
        worktree::repos_root(home),
    ]
}

pub(super) fn is_under_managed_roots(home: &Path, path: &Path) -> bool {
    let real = canon_or_lexical(path);
    managed_roots(home).into_iter().any(|root| real.starts_with(canon_or_lexical(&root)))
}

pub fn is_protected_instance_path(home: &Path, path: &Path) -> bool {
    let real = canon_or_lexical(path);
    let iso_root = canon_or_lexical(&isolated_root(home));
    if real.starts_with(&iso_root) {
        return true;
    }
    read_manifest(home)
        .entries
        .into_iter()
        .filter_map(|r| r.path)
        .any(|p| canon_or_lexical(Path::new(&p)) == real)
}

pub(super) fn resolve_dir_from_disk(home: &Path, group_id: &str, bot_id: &str, workspace_id: &str) -> PathBuf {
    if let Some(rec) = read_manifest(home).entries.into_iter().find(|r| {
        r.workspace_id == workspace_id
            && r.group_id == group_id
            && r.bot_id == bot_id
            && r.state == WorkspaceInstancePhase::Ready
    }) && let Some(p) = rec.path
    {
        return PathBuf::from(p);
    }
    isolated_root(home).join(safe_seg(workspace_id, "instance")).join(".unready")
}

pub(super) fn list_instance_entries(home: &Path, pairs: &[Pair]) -> Vec<Entry> {
    let manifest = read_manifest(home);
    let mut seen = HashSet::new();
    let mut out = vec![];
    for rec in manifest.entries {
        let Some(ref p) = rec.path else { continue };
        let path = PathBuf::from(p);
        let key = canon_or_lexical(&path);
        if !seen.insert(key) {
            continue;
        }
        let pair = pairs.iter().find(|pair| pair.group_id == rec.group_id && pair.bot_id == rec.bot_id);
        let state = if rec.state == WorkspaceInstancePhase::Removed || pair.is_some_and(|p| p.removed) {
            EntryState::Removed
        } else if pair.is_some_and(|p| p.running) {
            EntryState::Running
        } else {
            EntryState::Idle
        };
        let backing = rec.backing.map(|b| match b {
            WorkspaceBacking::Clone => "clone".into(),
            WorkspaceBacking::Worktree => "worktree".into(),
        });
        let cache_key =
            if rec.backing == Some(WorkspaceBacking::Worktree) { worktree::cache_key_for_dir(home, &path) } else { None };
        out.push(Entry {
            group_id: rec.group_id,
            group_name: pair.map(|p| p.group_name.clone()),
            dm: pair.is_some_and(|p| p.group_kind == "dm"),
            bot_id: rec.bot_id,
            bot_name: pair.map(|p| p.bot_name.clone()),
            kind: EntryKind::Isolated,
            path,
            size: None,
            state,
            last_used_at: None,
            changes: None,
            backing,
            cache_key,
        });
    }
    out
}

pub(super) fn emit_state(out: &Outbox, request_id: Option<String>, instance: WorkspaceInstanceRecord) {
    out.send(DaemonToServer::WorkspaceInstanceState { request_id, instance });
}

async fn post_ready_check(root: &Path, is_worktree: bool) -> Result<(), (String, Vec<WorkspaceSubmoduleFailure>)> {
    if !root.is_dir() || !git::is_repo(root) {
        return Err((t!("独立工作区目录缺失或已损坏").into(), vec![]));
    }
    if is_worktree && (!root.join(".git").is_file() || git::head(root).await.is_none()) {
        return Err((t!("独立工作区目录缺失或已损坏").into(), vec![]));
    }
    let Some(head) = git::head(root).await else {
        return Err((t!("无法读取独立工作区当前提交").into(), vec![]));
    };
    let mut failures = vec![];
    post_ready_check_tree(root, &head, Path::new(""), &mut failures).await;
    if failures.is_empty() {
        Ok(())
    } else {
        Err((t!("部分子模块缺失或损坏，请先修复后继续").into(), failures))
    }
}

fn post_ready_check_tree<'a>(
    dir: &'a Path,
    commit: &'a str,
    prefix: &'a Path,
    failures: &'a mut Vec<WorkspaceSubmoduleFailure>,
) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
    Box::pin(async move {
        let layout = match submodule::inspect_commit(dir, commit).await {
            Ok(l) => l,
            Err(e) => {
                failures.push(WorkspaceSubmoduleFailure {
                    path: prefix.to_string_lossy().into_owned(),
                    expected_oid: commit.into(),
                    actual_oid: None,
                    reason: e,
                });
                return;
            }
        };
        let submodule::TargetLayout::Submodules(specs) = layout else { return };
        for spec in specs {
            let sub_dir = dir.join(&spec.path);
            let rel = if prefix.as_os_str().is_empty() { PathBuf::from(&spec.path) } else { prefix.join(&spec.path) };
            if !sub_dir.is_dir() || !git::is_repo(&sub_dir) {
                failures.push(WorkspaceSubmoduleFailure {
                    path: rel.to_string_lossy().into_owned(),
                    expected_oid: spec.oid,
                    actual_oid: None,
                    reason: t!("子模块目录缺失或未初始化").into(),
                });
                continue;
            }
            let Some(sub_head) = git::head(&sub_dir).await else {
                failures.push(WorkspaceSubmoduleFailure {
                    path: rel.to_string_lossy().into_owned(),
                    expected_oid: spec.oid,
                    actual_oid: None,
                    reason: t!("无法读取子模块当前提交").into(),
                });
                continue;
            };
            post_ready_check_tree(&sub_dir, &sub_head, &rel, failures).await;
        }
    })
}

impl Workspaces {
    pub fn instances(&self) -> &InstanceStore {
        &self.instances
    }

    pub(crate) fn instance_dirs_hold(&self, dir: &Path, lease_id: &str) -> Option<DirGuard> {
        let key = canon_or_lexical(dir);
        let sender = self.dirs.lock().unwrap().entry(key.clone()).or_insert_with(|| watch::Sender::new(vec![])).clone();
        let me = Holder {
            run_id: format!("bind:{lease_id}"),
            label: t!("工作区切换检查").into(),
            exclusive: true,
            writer: true,
        };
        let run_id = me.run_id.clone();
        let taken = sender.send_if_modified(|h| {
            if !h.is_empty() {
                return false;
            }
            h.push(me);
            true
        });
        taken.then_some(DirGuard { dir: sender, run_id, key, guarded: false })
    }

    pub(super) fn instance_reap_expired_leases(&self) {
        let now = Instant::now();
        self.instances.inner.lock().unwrap().leases.retain(|_, l| l.expires_at > now);
    }

    pub async fn instance_create(&self, req: WorkspaceInstanceCreate, out: &Outbox) {
        let pair_key = (req.group_id.clone(), req.bot_id.clone());
        let repo_key = req.repo.as_ref().map(|r| repo::normalize_remote(&r.url));
        let dest = instance_dir(&self.home, &req.workspace_id, &instance_leaf(req.repo.as_ref(), req.local_path.as_deref()));
        let (record, cancel_rx) = {
            let mut guard = self.instances.inner.lock().unwrap();
            if let Some(existing) = guard.records.get(&req.workspace_id) {
                let same = existing.group_id == req.group_id
                    && existing.bot_id == req.bot_id
                    && existing.source_kind == req.source_kind
                    && existing.base_ref == req.base_ref
                    && existing.branch == req.branch;
                let rec = existing.clone();
                if same {
                    emit_state(out, Some(req.request_id.clone()), rec);
                } else {
                    let mut bad = rec;
                    bad.error = Some(t!("工作区 ID 与参数不一致").into());
                    bad.error_code = Some("conflict".into());
                    emit_state(out, Some(req.request_id.clone()), bad);
                }
                return;
            }
            if let Some((active_id, _)) = guard.active_preps.get(&pair_key)
                && active_id != &req.workspace_id
            {
                let busy_rec = WorkspaceInstanceRecord {
                    workspace_id: req.workspace_id,
                    group_id: req.group_id,
                    bot_id: req.bot_id,
                    repo_key,
                    source_kind: req.source_kind,
                    source_path: req.local_path,
                    path: None,
                    branch: req.branch,
                    base_ref: req.base_ref,
                    target_commit: None,
                    backing: None,
                    state: WorkspaceInstancePhase::Attention,
                    attempt: req.attempt.max(1),
                    revision: 1,
                    verified_top: 0,
                    total_top: 0,
                    failures: vec![],
                    git: None,
                    error: Some(t!("该 Bot 正在准备另一个独立工作区，请稍后再试").into()),
                    error_code: Some("busy".into()),
                    allow_network: req.allow_network,
                };
                emit_state(out, Some(req.request_id), busy_rec);
                return;
            }
            let (tx, rx) = watch::channel(false);
            guard.cancels.insert(req.workspace_id.clone(), tx);
            guard.active_preps.insert(pair_key.clone(), (req.workspace_id.clone(), req.attempt.max(1)));
            let rec = WorkspaceInstanceRecord {
                workspace_id: req.workspace_id.clone(),
                group_id: req.group_id.clone(),
                bot_id: req.bot_id.clone(),
                repo_key,
                source_kind: req.source_kind,
                source_path: req.local_path.clone(),
                path: None,
                branch: req.branch.clone(),
                base_ref: req.base_ref.clone(),
                target_commit: None,
                backing: None,
                state: WorkspaceInstancePhase::Preparing,
                attempt: req.attempt.max(1),
                revision: 1,
                verified_top: 0,
                total_top: 0,
                failures: vec![],
                git: None,
                error: None,
                error_code: None,
                allow_network: req.allow_network,
            };
            guard.records.insert(req.workspace_id.clone(), rec.clone());
            let _ = self.instances.save_locked(&guard);
            (rec, rx)
        };
        emit_state(out, Some(req.request_id.clone()), record.clone());
        self.execute_instance_prep(
            req.workspace_id,
            pair_key,
            req.repo,
            req.local_path,
            req.new_branch,
            req.allow_worktree,
            req.allow_network,
            req.force,
            false,
            dest,
            Some(req.request_id),
            out,
            cancel_rx,
        )
        .await;
    }

    pub async fn instance_retry(&self, req: WorkspaceInstanceRetry, out: &Outbox) {
        let pair_key = (req.group_id.clone(), req.bot_id.clone());
        let (record, dest, cancel_rx) = {
            let mut guard = self.instances.inner.lock().unwrap();
            let Some(cur) = guard.records.get(&req.workspace_id).cloned() else {
                drop(guard);
                let missing = WorkspaceInstanceRecord {
                    workspace_id: req.workspace_id,
                    group_id: req.group_id,
                    bot_id: req.bot_id,
                    repo_key: req.repo.as_ref().map(|r| repo::normalize_remote(&r.url)),
                    source_kind: WorkspaceInstanceSourceKind::GroupRepo,
                    source_path: None,
                    path: None,
                    branch: String::new(),
                    base_ref: String::new(),
                    target_commit: None,
                    backing: None,
                    state: WorkspaceInstancePhase::Attention,
                    attempt: req.attempt.max(1),
                    revision: 1,
                    verified_top: 0,
                    total_top: 0,
                    failures: vec![],
                    git: None,
                    error: Some(t!("找不到该独立工作区记录").into()),
                    error_code: Some("not_found".into()),
                    allow_network: req.allow_network,
                };
                emit_state(out, Some(req.request_id), missing);
                return;
            };
            if cur.group_id != req.group_id || cur.bot_id != req.bot_id {
                return;
            }
            if let Some((active_id, active_att)) = guard.active_preps.get(&pair_key) {
                if active_id == &req.workspace_id && *active_att == req.attempt {
                    emit_state(out, Some(req.request_id), cur);
                    return;
                }
                if active_id != &req.workspace_id {
                    let mut busy = cur;
                    busy.error = Some(t!("该 Bot 正在准备另一个独立工作区，请稍后再试").into());
                    busy.error_code = Some("busy".into());
                    emit_state(out, Some(req.request_id), busy);
                    return;
                }
            }
            if req.attempt <= cur.attempt && cur.state != WorkspaceInstancePhase::Attention {
                emit_state(out, Some(req.request_id), cur);
                return;
            }
            let (tx, rx) = watch::channel(false);
            guard.cancels.insert(req.workspace_id.clone(), tx);
            guard.active_preps.insert(pair_key.clone(), (req.workspace_id.clone(), req.attempt.max(cur.attempt + 1)));
            let next = guard.records.get_mut(&req.workspace_id).unwrap();
            next.state = WorkspaceInstancePhase::Preparing;
            next.attempt = req.attempt.max(cur.attempt + 1);
            next.revision += 1;
            next.allow_network = req.allow_network;
            next.error = None;
            next.error_code = None;
            let cloned = next.clone();
            let dest = cloned
                .path
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| instance_dir(&self.home, &req.workspace_id, &instance_leaf(req.repo.as_ref(), cloned.source_path.as_deref())));
            let _ = self.instances.save_locked(&guard);
            (cloned, dest, rx)
        };
        emit_state(out, Some(req.request_id.clone()), record.clone());
        self.execute_instance_prep(
            req.workspace_id,
            pair_key,
            req.repo,
            record.source_path,
            true,
            record.backing == Some(WorkspaceBacking::Worktree),
            req.allow_network,
            false,
            true,
            dest,
            Some(req.request_id),
            out,
            cancel_rx,
        )
        .await;
    }

    pub async fn instance_cancel(&self, req: WorkspaceInstanceCancel, out: &Outbox) {
        let emitted = {
            let mut guard = self.instances.inner.lock().unwrap();
            let Some(state) = guard
                .records
                .get(&req.workspace_id)
                .filter(|rec| rec.group_id == req.group_id && rec.bot_id == req.bot_id)
                .map(|rec| rec.state)
            else {
                return;
            };
            if let Some(tx) = guard.cancels.get(&req.workspace_id) {
                let _ = tx.send(true);
            }
            let pair_key = (req.group_id.clone(), req.bot_id.clone());
            if guard.active_preps.get(&pair_key).is_some_and(|(id, _)| id == &req.workspace_id) {
                guard.active_preps.remove(&pair_key);
            }
            if matches!(state, WorkspaceInstancePhase::Preparing | WorkspaceInstancePhase::Verifying) {
                let r = guard.records.get_mut(&req.workspace_id).unwrap();
                r.state = WorkspaceInstancePhase::Attention;
                r.revision += 1;
                r.error = Some(t!("已取消").into());
                r.error_code = Some("cancelled".into());
                let out_rec = r.clone();
                let _ = self.instances.save_locked(&guard);
                Some(out_rec)
            } else {
                None
            }
        };
        if let Some(rec) = emitted {
            emit_state(out, Some(req.request_id), rec);
        }
    }

    pub fn instance_list(&self, req: WorkspaceInstanceList, out: &Outbox) {
        let instances = self.instances.list(req.group_id.as_deref(), req.bot_id.as_deref());
        out.send(DaemonToServer::WorkspaceInstanceListResult {
            request_id: req.request_id,
            instances,
            error: None,
        });
    }

    pub async fn instance_bind_check(&self, req: WorkspaceInstanceBindCheck, out: &Outbox) {
        self.instance_reap_expired_leases();
        let Some(rec) = self.instances.get(&req.workspace_id) else {
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: None,
                error: Some(t!("找不到该独立工作区记录").into()),
            });
            return;
        };
        if rec.group_id != req.group_id || rec.bot_id != req.bot_id {
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: Some(rec),
                error: Some(t!("工作区归属不匹配").into()),
            });
            return;
        }
        if rec.state != WorkspaceInstancePhase::Ready {
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: Some(rec),
                error: Some(t!("独立工作区尚未就绪").into()),
            });
            return;
        }
        let Some(ref p) = rec.path else {
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: Some(rec),
                error: Some(t!("独立工作区目录缺失或已损坏").into()),
            });
            return;
        };
        let dir = PathBuf::from(p);
        let Some(guard) = self.instance_dirs_hold(&dir, &req.lease_id) else {
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: Some(rec),
                error: Some(t!("目标工作区正在被占用，请稍后再试").into()),
            });
            return;
        };
        let is_wt = rec.backing == Some(WorkspaceBacking::Worktree);
        if let Err((msg, failures)) = post_ready_check(&dir, is_wt).await {
            drop(guard);
            let updated = {
                let mut g = self.instances.inner.lock().unwrap();
                let r = g.records.get_mut(&req.workspace_id).unwrap();
                r.state = WorkspaceInstancePhase::Attention;
                r.revision += 1;
                r.failures = failures;
                r.error = Some(msg.clone());
                r.error_code = Some("submodule_incomplete".into());
                let cloned = r.clone();
                let _ = self.instances.save_locked(&g);
                cloned
            };
            emit_state(out, None, updated.clone());
            out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
                request_id: req.request_id,
                lease_id: req.lease_id,
                ok: false,
                instance: Some(updated),
                error: Some(msg),
            });
            return;
        }
        let ttl = Duration::from_millis(req.ttl_ms.clamp(500, 60_000));
        self.instances.inner.lock().unwrap().leases.insert(
            req.lease_id.clone(),
            BindLease { _guard: guard, expires_at: Instant::now() + ttl },
        );
        out.send(DaemonToServer::WorkspaceInstanceBindCheckResult {
            request_id: req.request_id,
            lease_id: req.lease_id,
            ok: true,
            instance: Some(rec),
            error: None,
        });
    }

    pub fn instance_bind_release(&self, lease_id: &str) {
        self.instances.inner.lock().unwrap().leases.remove(lease_id);
        self.instance_reap_expired_leases();
    }

    pub async fn instance_remove(&self, req: WorkspaceInstanceRemove, out: &Outbox) {
        let Some(cur) = self.instances.get(&req.workspace_id) else {
            out.send(DaemonToServer::WorkspaceInstanceRemoveResult {
                request_id: req.request_id,
                instance: None,
                error: Some(t!("找不到该独立工作区记录").into()),
            });
            return;
        };
        if cur.group_id != req.group_id || cur.bot_id != req.bot_id {
            out.send(DaemonToServer::WorkspaceInstanceRemoveResult {
                request_id: req.request_id,
                instance: None,
                error: Some(t!("工作区归属不匹配").into()),
            });
            return;
        }
        let restore = req.restore.unwrap_or(false);
        let next = if restore {
            let Some(ref p) = cur.path else {
                out.send(DaemonToServer::WorkspaceInstanceRemoveResult {
                    request_id: req.request_id,
                    instance: Some(cur),
                    error: Some(t!("独立工作区目录缺失，无法重新登记").into()),
                });
                return;
            };
            let dir = PathBuf::from(p);
            let is_wt = cur.backing == Some(WorkspaceBacking::Worktree);
            match post_ready_check(&dir, is_wt).await {
                Ok(()) => {
                    let git_status = git::status(&dir, &[], WorkspaceKind::Managed).await.ok();
                    let mut g = self.instances.inner.lock().unwrap();
                    let r = g.records.get_mut(&req.workspace_id).unwrap();
                    r.state = WorkspaceInstancePhase::Ready;
                    r.revision += 1;
                    r.failures.clear();
                    r.error = None;
                    r.error_code = None;
                    r.git = git_status;
                    let cloned = r.clone();
                    let _ = self.instances.save_locked(&g);
                    cloned
                }
                Err((msg, failures)) => {
                    let mut g = self.instances.inner.lock().unwrap();
                    let r = g.records.get_mut(&req.workspace_id).unwrap();
                    r.state = WorkspaceInstancePhase::Attention;
                    r.revision += 1;
                    r.failures = failures;
                    r.error = Some(msg);
                    r.error_code = Some("submodule_incomplete".into());
                    let cloned = r.clone();
                    let _ = self.instances.save_locked(&g);
                    cloned
                }
            }
        } else {
            let mut g = self.instances.inner.lock().unwrap();
            let active = g.active_preps.get(&(req.group_id.clone(), req.bot_id.clone())).is_some_and(|(id, _)| id == &req.workspace_id);
            if active {
                out.send(DaemonToServer::WorkspaceInstanceRemoveResult {
                    request_id: req.request_id,
                    instance: g.records.get(&req.workspace_id).cloned(),
                    error: Some(t!("工作区正在准备中，请先取消后再移除").into()),
                });
                return;
            }
            let r = g.records.get_mut(&req.workspace_id).unwrap();
            r.state = WorkspaceInstancePhase::Removed;
            r.revision += 1;
            let cloned = r.clone();
            let _ = self.instances.save_locked(&g);
            cloned
        };
        emit_state(out, None, next.clone());
        out.send(DaemonToServer::WorkspaceInstanceRemoveResult {
            request_id: req.request_id,
            instance: Some(next),
            error: None,
        });
    }

    pub(super) async fn resolve_instance(
        &self,
        ws_id: &str,
        group: &str,
        bot: &str,
        names: &WorkspaceNames,
        spec: &mut WorkspaceSpec,
        allow_wt: bool,
    ) -> Result<PathBuf, String> {
        let Some(rec) = self.instances.get(ws_id) else {
            return Err(t!("当前绑定的独立工作区不存在，请重新选择或切回默认工作区").into());
        };
        if rec.group_id != group || rec.bot_id != bot {
            return Err(t!("当前绑定的独立工作区归属异常").into());
        }
        if rec.state != WorkspaceInstancePhase::Ready {
            return Err(t!("当前独立工作区尚未就绪，请先修复或切回其他工作区").into());
        }
        let Some(ref p) = rec.path else {
            return Err(t!("独立工作区目录缺失或已损坏").into());
        };
        let dir = PathBuf::from(p);
        let is_wt = rec.backing == Some(WorkspaceBacking::Worktree);
        if let Err((msg, failures)) = post_ready_check(&dir, is_wt).await {
            let mut g = self.instances.inner.lock().unwrap();
            if let Some(r) = g.records.get_mut(ws_id) {
                r.state = WorkspaceInstancePhase::Attention;
                r.revision += 1;
                r.failures = failures;
                r.error = Some(msg.clone());
                r.error_code = Some("submodule_incomplete".into());
                let _ = self.instances.save_locked(&g);
            }
            return Err(msg);
        }
        let (_tx, mut cancel) = watch::channel(false);
        let extras = self.extras(group, bot, names, &spec.extra_repos, allow_wt, &mut || {}, &mut cancel).await;
        add_dirs(spec, extras.map_err(|f| f.message)?);
        Ok(dir)
    }

    pub(super) async fn probe_has_submodules(&self, managed: &Path, repo_spec: &RepoSpec) -> Option<bool> {
        let rev = repo_spec.work_branch.as_deref().unwrap_or(&repo_spec.branch);
        if git::is_repo(managed) {
            for candidate in [format!("refs/remotes/origin/{rev}"), rev.to_string(), "HEAD".into()] {
                if let Some(has) = submodule::has_submodules_at_rev(managed, &candidate).await {
                    return Some(has);
                }
            }
        }
        let cache = worktree::cache_dir(&self.home, &repo_spec.url);
        if cache.exists() {
            for candidate in [format!("refs/remotes/origin/{rev}"), format!("refs/heads/{rev}"), rev.to_string()] {
                if let Some(has) = submodule::has_submodules_at_rev(&cache, &candidate).await {
                    return Some(has);
                }
            }
        }
        None
    }
}
