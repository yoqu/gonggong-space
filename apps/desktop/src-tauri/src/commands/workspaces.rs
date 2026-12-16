use super::Result;
use crate::host::Host;
use crate::i18n::tr;
use gonggong::config::Config;
use gonggong::protocol::ContextUsage;
use gonggong::workspace::{self, Changes, Entry, EntryKind, EntryState, human_size, worktree};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    group_id: String,
    bot_id: String,
    group: String,
    bot: String,
    kind: EntryKind,
    kind_label: &'static str,
    backing: Option<String>,
    path: PathBuf,
    state: EntryState,
    state_label: String,
    deletable: bool,
    /// The conversation's context occupancy as this daemon last saw it; null when unknown.
    context: Option<ContextUsage>,
}

impl From<&Entry> for Row {
    fn from(e: &Entry) -> Self {
        Row {
            group_id: e.group_id.clone(),
            bot_id: e.bot_id.clone(),
            group: e.group_label(),
            bot: e.bot_label().to_string(),
            kind: e.kind,
            kind_label: e.kind_label(),
            backing: e.backing.clone(),
            path: e.path.clone(),
            state: e.state,
            state_label: e.state_label(),
            deletable: e.deletable(),
            context: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRow {
    name: String,
    path: PathBuf,
    size: String,
    modified_ms: Option<u128>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheRow {
    key: String,
    name: String,
    path: PathBuf,
    size: String,
    linked_count: usize,
    unpushed_branches: Vec<String>,
    has_stashes: bool,
}

impl From<worktree::CacheEntry> for CacheRow {
    fn from(c: worktree::CacheEntry) -> Self {
        CacheRow {
            key: c.key,
            name: c.name,
            path: c.path,
            size: human_size(c.size),
            linked_count: c.linked_count,
            unpushed_branches: c.unpushed_branches,
            has_stashes: c.has_stashes,
        }
    }
}

#[derive(Serialize)]
pub struct Workspaces {
    rows: Vec<Row>,
    caches: Vec<CacheRow>,
    backups: Vec<BackupRow>,
    offline: bool,
}

/// Every workspace of this machine; without the server (`offline`), from disk alone. Coalesces concurrent UI polls
/// and reuses cached directory sizes across refreshes.
pub async fn entries(host: &Host) -> (Vec<Entry>, bool) {
    host.workspaces
        .entries(&host.home, async {
            let config = Config::load().ok().flatten()?;
            workspace::fetch_pairs(&config).await.ok()
        })
        .await
}

#[tauri::command]
pub async fn workspaces(host: State<'_, Host>) -> Result<Workspaces> {
    let home = host.home.clone();
    let backups_task = tauri::async_runtime::spawn_blocking(move || workspace::backups(&home));
    let (entries, offline) = entries(&host).await;
    let caches = worktree::list_caches(&host.home).await;
    let backups = backups_task
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|b| BackupRow {
            name: b.name,
            path: b.path,
            size: human_size(b.size),
            modified_ms: b.modified.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis()),
        })
        .collect();
    let rows = entries.iter().map(|e| Row { context: host.context(&e.group_id, &e.bot_id), ..Row::from(e) }).collect();
    let caches = caches.into_iter().map(CacheRow::from).collect();
    Ok(Workspaces { rows, caches, backups, offline })
}

/// 打开 / 在 Finder 中显示.
#[tauri::command]
pub fn reveal(path: PathBuf, app: AppHandle) -> Result<()> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// 改回托管 (`/cd @bot --reset`).
#[tauri::command]
pub async fn reset_cd(group_id: String, bot_id: String) -> Result<()> {
    let config = Config::load().map_err(|e| e.to_string())?.ok_or(tr!("尚未绑定"))?;
    workspace::reset_cd(&config, &group_id, &bot_id).await.map_err(|e| format!("{e:#}"))
}

/// Work a delete would lose, as the confirmation showed it; `unknown` when git could not tell.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unsaved {
    uncommitted: u64,
    unpushed: u64,
    unknown: bool,
}

async fn unsaved(entry: &Entry) -> Unsaved {
    match workspace::changes(entry).await {
        Ok(c) => {
            let Changes { uncommitted, unpushed } = c.unwrap_or(Changes { uncommitted: 0, unpushed: 0 });
            Unsaved { uncommitted, unpushed, unknown: false }
        }
        Err(_) => Unsaved { unknown: true, ..Unsaved::default() },
    }
}

/// Refuses when there is more to lose than the confirmation said, or git can no longer tell and it said it could.
fn as_seen(now: Unsaved, seen: Unsaved) -> Result<()> {
    if now.unknown && !seen.unknown {
        return Err(tr!("无法确认工作区是否有未保存的改动").into());
    }
    if now.uncommitted > seen.uncommitted || now.unpushed > seen.unpushed {
        return Err(tr!("工作区有新的改动，请重新确认").into());
    }
    Ok(())
}

/// Unsaved work in the workspace dir at `path`, from disk alone: no server round trip or sibling size walks before the
/// confirmation opens.
async fn changes_at(home: &Path, path: PathBuf) -> Result<Unsaved> {
    let home = home.to_path_buf();
    let list = tauri::async_runtime::spawn_blocking(move || workspace::list_meta(&home, &[])).await.unwrap_or_default();
    let entry = list.iter().find(|e| e.path == path).ok_or(tr!("工作区不存在或已变化，请刷新"))?;
    Ok(unsaved(entry).await)
}

/// Counted right before the delete confirmation, so it never warns from a stale listing.
#[tauri::command]
pub async fn workspace_changes(path: PathBuf, host: State<'_, Host>) -> Result<Unsaved> {
    changes_at(&host.home, path).await
}

/// Deletes the listed entry at `path`, re-checked against a fresh listing so only removed / unused managed dirs go,
/// and recounted so work landed while the confirmation was open (`seen`) is never lost unwarned.
#[tauri::command]
pub async fn delete_workspace(
    group_id: String,
    bot_id: String,
    path: PathBuf,
    seen: Unsaved,
    host: State<'_, Host>,
) -> Result<()> {
    let pairs = match Config::load().ok().flatten() {
        Some(config) => workspace::fetch_pairs(&config).await.ok().unwrap_or_default(),
        None => vec![],
    };
    let home = host.home.clone();
    let entries =
        tauri::async_runtime::spawn_blocking(move || workspace::list_meta(&home, &pairs)).await.unwrap_or_default();
    let entry = entries
        .into_iter()
        .find(|e| e.group_id == group_id && e.bot_id == bot_id && e.path == path)
        .ok_or(tr!("工作区不存在或已变化，请刷新"))?;
    as_seen(unsaved(&entry).await, seen)?;
    let home = host.home.clone();
    tauri::async_runtime::spawn_blocking(move || workspace::delete(&home, &entry))
        .await
        .map_err(|e| e.to_string())??;
    host.workspaces.invalidate(&path);
    Ok(())
}

fn cache_as_seen(now: &worktree::CacheEntry, seen_unpushed: &[String], seen_stashes: bool) -> Result<()> {
    let new_branch = now.unpushed_branches.iter().any(|b| !seen_unpushed.contains(b));
    if new_branch || (now.has_stashes && !seen_stashes) {
        return Err(tr!("缓存中新增了未推送分支或暂存记录，请重新确认").into());
    }
    Ok(())
}

/// Inspects a shared bare cache right before opening the delete confirmation.
#[tauri::command]
pub async fn inspect_repo_cache(path: PathBuf, host: State<'_, Host>) -> Result<CacheRow> {
    worktree::inspect_cache(&host.home, &path).await.map(CacheRow::from)
}

/// Runs a safe `git gc --prune=1.hour.ago` on a shared bare cache.
#[tauri::command]
pub async fn gc_repo_cache(path: PathBuf, host: State<'_, Host>) -> Result<()> {
    let store = host.repo_store();
    worktree::gc_cache(&host.home, &store, &path).await
}

/// Deletes an unused shared bare cache after verifying no new unpushed branches or stashes appeared.
#[tauri::command]
pub async fn delete_repo_cache(
    path: PathBuf,
    seen_unpushed: Vec<String>,
    seen_stashes: bool,
    host: State<'_, Host>,
) -> Result<()> {
    let fresh = worktree::inspect_cache(&host.home, &path).await?;
    cache_as_seen(&fresh, &seen_unpushed, seen_stashes)?;
    let store = host.repo_store();
    worktree::delete_cache(&host.home, &store, &path).await
}

/// 概览 · 工作区: `5 个` / `托管 4 · 本机目录 1 · 1.8 GB` (托管 includes removed dirs still on disk).
pub fn summary(entries: &[Entry]) -> (usize, String) {
    let cd = entries.iter().filter(|e| e.kind == EntryKind::Cd).count();
    let isolated = entries.iter().filter(|e| e.kind == EntryKind::Isolated).count();
    let managed = entries.len() - cd - isolated;
    let size: u64 = entries.iter().filter_map(|e| e.size).sum();
    let text = if isolated > 0 {
        let iso = tr!("独立 {n}", n = isolated);
        tr!("托管 {managed} · {isolated} · 本机目录 {cd} · {size}", managed = managed, isolated = iso, cd = cd, size = human_size(size))
    } else {
        tr!("托管 {managed} · 本机目录 {cd} · {size}", managed = managed, cd = cd, size = human_size(size))
    };
    (entries.len(), text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: EntryKind, size: Option<u64>, state: EntryState) -> Entry {
        Entry {
            group_id: "g".into(),
            group_name: Some("支付服务重构".into()),
            dm: false,
            bot_id: "b".into(),
            bot_name: None,
            kind,
            path: "/x".into(),
            size,
            state,
            last_used_at: None,
            changes: None,
            backing: None,
            cache_key: None,
        }
    }

    #[test]
    fn summarizes_counts_by_kind_and_total_size() {
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
        let entries = [
            entry(EntryKind::Managed, Some(1_200_000_000), EntryState::Running),
            entry(EntryKind::Empty, Some(0), EntryState::Idle),
            entry(EntryKind::Cd, None, EntryState::Idle),
            entry(EntryKind::Managed, Some(600_000_000), EntryState::Removed),
        ];
        assert_eq!(summary(&entries), (4, "托管 3 · 本机目录 1 · 1.8 GB".into()));
        assert_eq!(summary(&[]), (0, "托管 0 · 本机目录 0 · 0 B".into()));
    }

    #[test]
    fn rows_carry_the_prototype_labels() {
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
        let row = Row::from(&entry(EntryKind::Managed, Some(412_000_000), EntryState::Removed));
        assert_eq!((row.group.as_str(), row.bot.as_str()), ("支付服务重构", "b"));
        assert_eq!((row.kind_label, row.state_label.as_str(), row.deletable), ("托管", "已移出 · 412 MB", true));
        assert_eq!(
            serde_json::to_value(&row).unwrap()["context"],
            serde_json::Value::Null,
            "unknown until a run reports"
        );
    }

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn counts_unsaved_work_afresh_at_the_listed_path() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("workspaces/g/b/r1");
        let clone = root.join("pay");
        std::fs::create_dir_all(&clone).unwrap();
        git(&clone, &["init", "-q"]);
        std::fs::write(clone.join("a"), "1").unwrap();
        git(&clone, &["add", "a"]);
        git(&clone, &["commit", "-qm", "a"]);
        let count = |path: PathBuf| tauri::async_runtime::block_on(changes_at(home.path(), path));
        let seen = |uncommitted, unpushed| Ok(Unsaved { uncommitted, unpushed, unknown: false });
        assert_eq!(count(root.clone()), seen(0, 1));
        std::fs::write(clone.join("b"), "2").unwrap();
        assert_eq!(count(root.clone()), seen(1, 1), "not a stale listing");
        std::fs::write(clone.join(".git/config"), "[broken").unwrap();
        assert_eq!(count(root.clone()), Ok(Unsaved { unknown: true, ..Unsaved::default() }), "never 0 when git fails");
        assert!(count(home.path().join("elsewhere")).is_err());
    }

    #[test]
    fn deletes_only_what_the_confirmation_warned_of() {
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
        let n = |uncommitted, unpushed| Unsaved { uncommitted, unpushed, unknown: false };
        let unknown = Unsaved { unknown: true, ..Unsaved::default() };
        assert_eq!(as_seen(n(2, 1), n(2, 1)), Ok(()));
        assert_eq!(as_seen(n(0, 0), n(2, 1)), Ok(()), "less to lose is fine");
        assert_eq!(as_seen(n(3, 1), n(2, 1)), Err("工作区有新的改动，请重新确认".into()));
        assert_eq!(as_seen(n(1, 2), n(2, 1)), Err("工作区有新的改动，请重新确认".into()), "a new local commit");
        assert_eq!(as_seen(unknown, n(2, 1)), Err("无法确认工作区是否有未保存的改动".into()));
        assert_eq!(as_seen(unknown, unknown), Ok(()), "the user accepted not knowing");
        assert_eq!(as_seen(n(1, 0), unknown), Err("工作区有新的改动，请重新确认".into()));
    }

    #[test]
    fn cache_delete_refuses_newly_appeared_unpushed_branches_or_stashes() {
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
        let mk = |branches: &[&str], stashes: bool| worktree::CacheEntry {
            key: "0123456789abcdef".into(),
            name: "app".into(),
            path: PathBuf::from("/tmp/repos/0123456789abcdef-app.git"),
            size: 1024,
            linked_count: 0,
            unpushed_branches: branches.iter().map(|s| (*s).into()).collect(),
            has_stashes: stashes,
        };
        assert_eq!(cache_as_seen(&mk(&["gg/a"], false), &["gg/a".into()], false), Ok(()));
        assert_eq!(cache_as_seen(&mk(&[], false), &["gg/a".into()], true), Ok(()), "less to lose is fine");
        assert!(cache_as_seen(&mk(&["gg/a", "gg/b"], false), &["gg/a".into()], false).is_err());
        assert!(cache_as_seen(&mk(&[], true), &[], false).is_err());
    }

    #[test]
    fn summarizes_isolated_workspaces_separately_in_zh_and_en() {
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
        let entries = [
            entry(EntryKind::Managed, Some(1_000_000_000), EntryState::Running),
            entry(EntryKind::Isolated, Some(500_000_000), EntryState::Running),
            entry(EntryKind::Cd, None, EntryState::Idle),
        ];
        assert_eq!(summary(&entries), (3, "托管 1 · 独立 1 · 本机目录 1 · 1.5 GB".into()));
        gonggong::i18n::set_locale(gonggong::i18n::Locale::En);
        assert_eq!(
            summary(&entries),
            (3, "Managed 1 · 1 isolated · local folders 1 · 1.5 GB".into())
        );
        gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
    }
}
