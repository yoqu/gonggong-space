//! Spec §9 账号停用: once the server revokes this machine, drop what the team handed it (best effort, not a guarantee).

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UncleanEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub pid: u32,
    pub process_start_time: Option<u64>,
    #[serde(default)]
    pub lingering_sids: Vec<u32>,
    pub recorded_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UncleanShutdown {
    pub entries: Vec<UncleanEntry>,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum UncleanFileFormat {
    Multi { entries: Vec<UncleanEntry> },
    Legacy(UncleanEntry),
}

fn marker_mutex() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn fail_record_homes() -> &'static std::sync::Mutex<std::collections::HashSet<PathBuf>> {
    static HOMES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    HOMES.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn fail_all_writes_homes() -> &'static std::sync::Mutex<std::collections::HashSet<PathBuf>> {
    static HOMES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    HOMES.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn is_fail_all_writes_for_test(home: &Path) -> bool {
    let guard = fail_all_writes_homes().lock().unwrap();
    guard.contains(home) || home.canonicalize().ok().is_some_and(|c| guard.contains(&c))
}

fn take_fail_record_for_test(home: &Path) -> bool {
    let mut guard = fail_record_homes().lock().unwrap();
    let removed_raw = guard.remove(home);
    let removed_canon = home.canonicalize().ok().is_some_and(|c| guard.remove(&c));
    removed_raw || removed_canon
}

fn filter_alive_entries(entries: Vec<UncleanEntry>) -> Vec<UncleanEntry> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};

    if entries.is_empty() {
        return Vec::new();
    }
    let self_pid = std::process::id();
    let mut system = System::new();
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let need_all = entries.iter().any(|e| !e.lingering_sids.is_empty());
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let need_all = false;
    if need_all {
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    } else {
        let pids: Vec<Pid> = entries.iter().map(|e| Pid::from_u32(e.pid)).collect();
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
    }
    entries
        .into_iter()
        .filter(|entry| {
            if entry.pid == self_pid {
                return true;
            }
            let pid_alive = system.process(Pid::from_u32(entry.pid)).is_some_and(|proc| {
                !matches!(proc.status(), ProcessStatus::Zombie | ProcessStatus::Dead)
                    && entry.process_start_time.is_none_or(|ts| proc.start_time() == ts)
            });
            if pid_alive {
                return true;
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if !entry.lingering_sids.is_empty() {
                return system.processes().values().any(|proc| {
                    if matches!(proc.status(), ProcessStatus::Zombie | ProcessStatus::Dead) {
                        return false;
                    }
                    let sid = unsafe { libc::getsid(proc.pid().as_u32() as i32) };
                    sid > 0 && entry.lingering_sids.contains(&(sid as u32))
                });
            }
            false
        })
        .collect()
}

impl UncleanShutdown {
    pub fn path(home: &Path) -> PathBuf {
        home.join("unclean-shutdown.json")
    }

    pub fn poison_path(home: &Path) -> PathBuf {
        home.join("unclean-shutdown.poison")
    }

    /// Creates a minimal poison sentinel blocking destructive cleanup after an unclean marker write/read failure.
    pub fn poison(home: &Path) {
        if is_fail_all_writes_for_test(home) {
            return;
        }
        let _ = std::fs::create_dir_all(home);
        let _ = std::fs::OpenOptions::new().create(true).write(true).open(Self::poison_path(home));
    }

    #[doc(hidden)]
    pub fn set_fail_next_record_for_test(home: &Path) {
        let mut guard = fail_record_homes().lock().unwrap();
        guard.insert(home.to_path_buf());
        if let Ok(canon) = home.canonicalize() {
            guard.insert(canon);
        }
    }

    #[doc(hidden)]
    pub fn set_fail_all_writes_for_test(home: &Path, fail: bool) {
        let mut guard = fail_all_writes_homes().lock().unwrap();
        if fail {
            guard.insert(home.to_path_buf());
            if let Ok(canon) = home.canonicalize() {
                guard.insert(canon);
            }
        } else {
            guard.remove(home);
            if let Ok(canon) = home.canonicalize() {
                guard.remove(&canon);
            }
        }
    }

    fn pid_start_time(pid: u32) -> Option<u64> {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

        let spid = Pid::from_u32(pid);
        let mut system = System::new();
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[spid]), true, ProcessRefreshKind::nothing());
        system.process(spid).map(|p| p.start_time())
    }

    fn now_ms() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
    }

    fn load_entries_fail_closed(home: &Path) -> Result<Option<Vec<UncleanEntry>>, ()> {
        match std::fs::symlink_metadata(Self::poison_path(home)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => {
                tracing::warn!("deferring destructive cleanup because unclean-shutdown poison marker exists");
                return Err(());
            }
        }
        let path = Self::path(home);
        match std::fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Ok(meta) if meta.is_file() => {
                let Ok(bytes) = std::fs::read(&path) else {
                    tracing::warn!("deferring destructive cleanup because unclean-shutdown.json could not be read");
                    return Err(());
                };
                match serde_json::from_slice::<UncleanFileFormat>(&bytes) {
                    Ok(UncleanFileFormat::Multi { entries }) => Ok(Some(entries)),
                    Ok(UncleanFileFormat::Legacy(entry)) => Ok(Some(vec![entry])),
                    Err(_) => {
                        tracing::warn!("deferring destructive cleanup because unclean-shutdown.json could not be parsed");
                        Err(())
                    }
                }
            }
            Ok(_) | Err(_) => {
                tracing::warn!("deferring destructive cleanup due to unsafe or unreadable unclean-shutdown.json");
                Err(())
            }
        }
    }

    /// Reads valid entries without clearing or rejecting an existing `.poison` sentinel so new live SIDs are still
    /// recorded alongside prior poison protection.
    fn load_existing_entries_preserving_poison(home: &Path) -> anyhow::Result<Vec<UncleanEntry>> {
        let path = Self::path(home);
        match std::fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Ok(meta) if meta.is_file() => {
                let bytes = std::fs::read(&path)?;
                match serde_json::from_slice::<UncleanFileFormat>(&bytes)? {
                    UncleanFileFormat::Multi { entries } => Ok(entries),
                    UncleanFileFormat::Legacy(entry) => Ok(vec![entry]),
                }
            }
            Ok(_) => anyhow::bail!("unsafe unclean-shutdown.json path"),
            Err(e) => Err(e.into()),
        }
    }

    fn write_entries_atomic(home: &Path, entries: Vec<UncleanEntry>) -> anyhow::Result<()> {
        use std::io::Write;

        if is_fail_all_writes_for_test(home) {
            anyhow::bail!("simulated unclean-shutdown all-write failure");
        }
        let path = Self::path(home);
        let tmp = home.join(format!(".unclean-shutdown.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
        let json = serde_json::to_vec_pretty(&Self { entries })?;
        let write_res = (|| -> anyhow::Result<()> {
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, &path)?;
            Ok(())
        })();
        if write_res.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        write_res
    }

    /// Pre-persists the running daemon instance under `daemon.lock` before accepting any work or spawning descendants.
    pub fn register_running_instance(
        home: &Path,
        instance_id: &str,
        _daemon_lock: &crate::lock::Lock,
    ) -> anyhow::Result<()> {
        let _guard = marker_mutex().lock().unwrap();
        if take_fail_record_for_test(home) {
            anyhow::bail!("simulated unclean-shutdown marker persistence failure");
        }
        std::fs::create_dir_all(home)?;
        let mut entries = filter_alive_entries(Self::load_existing_entries_preserving_poison(home)?);
        entries.retain(|e| e.instance_id.as_deref() != Some(instance_id));
        let pid = std::process::id();
        entries.push(UncleanEntry {
            instance_id: Some(instance_id.to_string()),
            pid,
            process_start_time: Self::pid_start_time(pid),
            lingering_sids: Vec::new(),
            recorded_at_ms: Self::now_ms(),
        });
        Self::write_entries_atomic(home, entries)
    }

    /// Persists an active detached PTY session ID (`sid`) BEFORE exposing the terminal session to callers/agents.
    pub fn register_active_sid(
        home: &Path,
        instance_id: Option<&str>,
        pid: u32,
        sid: u32,
    ) -> anyhow::Result<()> {
        let _guard = marker_mutex().lock().unwrap();
        if take_fail_record_for_test(home) {
            anyhow::bail!("simulated unclean-shutdown marker persistence failure");
        }
        std::fs::create_dir_all(home)?;
        let mut entries = filter_alive_entries(Self::load_existing_entries_preserving_poison(home)?);
        let idx = entries.iter().position(|e| match instance_id {
            Some(inst) => e.instance_id.as_deref() == Some(inst),
            None => e.instance_id.is_none() && e.pid == pid,
        });
        if let Some(i) = idx {
            if !entries[i].lingering_sids.contains(&sid) {
                entries[i].lingering_sids.push(sid);
            }
            entries[i].recorded_at_ms = Self::now_ms();
        } else {
            entries.push(UncleanEntry {
                instance_id: instance_id.map(str::to_string),
                pid,
                process_start_time: Self::pid_start_time(pid),
                lingering_sids: vec![sid],
                recorded_at_ms: Self::now_ms(),
            });
        }
        Self::write_entries_atomic(home, entries)
    }

    /// Removes a cleanly terminated PTY SID (only after `kill_session` verified its process tree exited).
    pub fn unregister_exited_sid(home: &Path, instance_id: Option<&str>, pid: u32, sid: u32) {
        let _guard = marker_mutex().lock().unwrap();
        let Ok(mut entries) = Self::load_existing_entries_preserving_poison(home) else {
            return;
        };
        let Some(entry) = entries.iter_mut().find(|e| match instance_id {
            Some(inst) => e.instance_id.as_deref() == Some(inst),
            None => e.instance_id.is_none() && e.pid == pid,
        }) else {
            return;
        };
        let prev_len = entry.lingering_sids.len();
        entry.lingering_sids.retain(|s| *s != sid);
        if entry.lingering_sids.len() != prev_len {
            entry.recorded_at_ms = Self::now_ms();
            if Self::write_entries_atomic(home, entries).is_err() {
                Self::poison(home);
            }
        }
    }

    /// Persists an unclean shutdown for `instance_id`, retaining prior generations and any pre-registered active SIDs.
    /// Creates `unclean-shutdown.poison` if persistence fails so subsequent cleanups fail closed.
    pub fn record_unclean_instance(home: &Path, instance_id: &str, lingering_sids: Vec<u32>) -> anyhow::Result<()> {
        let _guard = marker_mutex().lock().unwrap();
        let res = (|| -> anyhow::Result<()> {
            if take_fail_record_for_test(home) {
                anyhow::bail!("simulated unclean-shutdown marker persistence failure");
            }
            std::fs::create_dir_all(home)?;
            let mut entries = filter_alive_entries(Self::load_existing_entries_preserving_poison(home)?);
            let mut merged_sids = lingering_sids;
            if let Some(prev) = entries.iter().find(|e| e.instance_id.as_deref() == Some(instance_id)) {
                for sid in &prev.lingering_sids {
                    if !merged_sids.contains(sid) {
                        merged_sids.push(*sid);
                    }
                }
            }
            entries.retain(|e| e.instance_id.as_deref() != Some(instance_id));
            let pid = std::process::id();
            entries.push(UncleanEntry {
                instance_id: Some(instance_id.to_string()),
                pid,
                process_start_time: Self::pid_start_time(pid),
                lingering_sids: merged_sids,
                recorded_at_ms: Self::now_ms(),
            });
            Self::write_entries_atomic(home, entries)
        })();
        if res.is_err() {
            Self::poison(home);
        }
        res
    }

    /// Clears only this `instance_id`'s pre-registered entry on verified clean shutdown while preserving prior live
    /// generations and existing poison sentinels.
    pub fn complete_clean_instance(home: &Path, instance_id: &str, _daemon_lock: &crate::lock::Lock) {
        let _guard = marker_mutex().lock().unwrap();
        let Ok(Some(mut entries)) = Self::load_entries_fail_closed(home) else {
            return;
        };
        entries.retain(|e| e.instance_id.as_deref() != Some(instance_id));
        let alive = filter_alive_entries(entries);
        if alive.is_empty() {
            if let Err(e) = std::fs::remove_file(Self::path(home))
                && e.kind() != std::io::ErrorKind::NotFound
            {
                Self::poison(home);
            }
        } else if Self::write_entries_atomic(home, alive).is_err() {
            Self::poison(home);
        }
    }

    /// Persists the PID and any un-reaped terminal session IDs while retaining still-alive prior generations.
    /// Creates `unclean-shutdown.poison` if persistence fails so subsequent cleanups fail closed.
    pub fn record_for_pid(home: &Path, pid: u32, lingering_sids: Vec<u32>) -> anyhow::Result<()> {
        let _guard = marker_mutex().lock().unwrap();
        let res = (|| -> anyhow::Result<()> {
            if take_fail_record_for_test(home) {
                anyhow::bail!("simulated unclean-shutdown marker persistence failure");
            }
            std::fs::create_dir_all(home)?;
            let mut entries = match Self::load_entries_fail_closed(home) {
                Ok(None) => Vec::new(),
                Ok(Some(prev)) => {
                    let mut alive = filter_alive_entries(prev);
                    alive.retain(|e| !(e.instance_id.is_none() && e.pid == pid));
                    alive
                }
                Err(()) => anyhow::bail!("existing unclean-shutdown state is poisoned or unreadable"),
            };
            entries.push(UncleanEntry {
                instance_id: None,
                pid,
                process_start_time: Self::pid_start_time(pid),
                lingering_sids,
                recorded_at_ms: Self::now_ms(),
            });
            Self::write_entries_atomic(home, entries)
        })();
        if res.is_err() {
            Self::poison(home);
        }
        res
    }

    pub fn record_current_process(home: &Path, lingering_sids: Vec<u32>) -> anyhow::Result<()> {
        Self::record_for_pid(home, std::process::id(), lingering_sids)
    }

    pub fn clear(home: &Path) {
        let _guard = marker_mutex().lock().unwrap();
        let _ = std::fs::remove_file(Self::path(home));
        let _ = std::fs::remove_file(Self::poison_path(home));
    }

    /// Side-effect-free readiness check for polling and preview (never deletes or modifies markers).
    pub fn is_settled_readonly(home: &Path) -> bool {
        let _guard = marker_mutex().lock().unwrap();
        match Self::load_entries_fail_closed(home) {
            Ok(None) => true,
            Ok(Some(entries)) => filter_alive_entries(entries).is_empty(),
            Err(()) => false,
        }
    }

    /// Settles/prunes exited entries under `daemon.lock`; preserves still-alive prior generations and returns `false`
    /// while any generation (PID or lingering SID) remains alive or marker state is poisoned/unreadable.
    pub fn settle_under_lock(home: &Path, _daemon_lock: &crate::lock::Lock) -> bool {
        let _guard = marker_mutex().lock().unwrap();
        let entries = match Self::load_entries_fail_closed(home) {
            Ok(None) => return true,
            Ok(Some(v)) => v,
            Err(()) => return false,
        };
        let alive = filter_alive_entries(entries);
        if alive.is_empty() {
            return match std::fs::remove_file(Self::path(home)) {
                Ok(()) => true,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
                Err(_) => false,
            };
        }
        if Self::write_entries_atomic(home, alive).is_err() {
            Self::poison(home);
        }
        false
    }
}

/// Removes every managed workspace (in `<home>/workspaces` and the named layout's root) and the saved machine token,
/// returning what was removed. /cd directories live elsewhere and symlinks are removed, never followed;
/// `<home>/backups` is kept.
pub fn wipe(home: &Path) -> Vec<PathBuf> {
    let entries = [home.join("workspaces"), crate::layout::root(home)]
        .into_iter()
        .flat_map(|root| std::fs::read_dir(root).into_iter().flatten().flatten());
    let mut removed: Vec<PathBuf> = entries.map(|e| e.path()).filter(|p| remove(p)).collect();
    crate::layout::clear(home);
    let repos = crate::workspace::worktree::repos_root(home);
    if remove(&repos) {
        removed.push(repos);
    }
    let worktrees = crate::workspace::worktree::records_path(home);
    if std::fs::remove_file(&worktrees).is_ok() {
        removed.push(worktrees);
    }
    let local_wt = home.join("local-wt");
    let local_wt_commondirs = collect_local_wt_commondirs(&local_wt);
    for dir in [
        crate::workspace::instance::isolated_root(home),
        local_wt.clone(),
        home.join("worktrees"),
    ] {
        if remove(&dir) {
            removed.push(dir);
        }
    }
    for common_dir in local_wt_commondirs {
        if common_dir.is_dir() {
            let _ = std::process::Command::new("git")
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GIT_OPTIONAL_LOCKS", "0")
                .arg("--git-dir")
                .arg(&common_dir)
                .args(["worktree", "prune"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    let instances = crate::workspace::instance::instances_file(home);
    if std::fs::remove_file(&instances).is_ok() {
        removed.push(instances);
    }
    let requeue_runs = crate::desktop_bin::requeue_runs_path(home);
    if std::fs::remove_file(&requeue_runs).is_ok() {
        removed.push(requeue_runs);
    }
    let config = home.join("config.json");
    if std::fs::remove_file(&config).is_ok() {
        removed.push(config);
    }
    removed
}

/// Saves `LastFatal` only if the current binding on disk still belongs to `bound_token_hash` (or is absent).
/// Must be called after `daemon.lock` is released so global lock order stays `bind.lock -> daemon.lock`.
pub fn record_fatal_if_current(home: &Path, bound_token_hash: &str, record: &crate::config::LastFatal) {
    let Ok(_bind) = crate::config::bind_lock(home) else {
        return;
    };
    let current = match crate::config::Config::load_from(home) {
        Ok(Some(cfg)) => crate::config::token_hash(&cfg.token) == bound_token_hash,
        Ok(None) => true,
        Err(e) => {
            tracing::warn!("skipping last-fatal write because config.json could not be parsed: {e:#}");
            false
        }
    };
    if current && let Err(e) = record.save(home) {
        tracing::warn!("cannot save last-fatal.json: {e:#}");
    }
}

fn acquire_lock_after_release(home: &Path) -> Option<crate::lock::Lock> {
    for attempt in 0..25 {
        if let Ok(lock) = crate::lock::Lock::acquire(home) {
            return Some(lock);
        }
        if attempt < 24 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    None
}

/// Handles server `Revoked` after releasing `daemon.lock`: preserves data if a newer login superseded this
/// daemon's token or `config.json` is unreadable, and defers directory wipe if stragglers remain or lock is busy.
pub fn finalize_revocation(
    home: &Path,
    revoked_token_hash: &str,
    clean_shutdown: bool,
    message: &str,
    server: &str,
    version: &str,
    at_ms: u64,
) -> Vec<PathBuf> {
    let Ok(_bind) = crate::config::bind_lock(home) else {
        tracing::warn!("cannot acquire bind.lock during revocation cleanup; preserving home");
        return Vec::new();
    };
    match crate::config::Config::load_from(home) {
        Ok(Some(cfg)) if crate::config::token_hash(&cfg.token) != revoked_token_hash => {
            tracing::info!("preserving superseded binding and workspaces after stale daemon revocation");
            if let Ok(Some(intent)) = crate::supervisor::UnbindIntent::load(home)
                && intent.target_token_hash.as_deref() == Some(revoked_token_hash)
            {
                crate::supervisor::UnbindIntent::clear(home);
            }
            return Vec::new();
        }
        Err(e) => {
            tracing::warn!("preserving home after revocation because config.json could not be parsed: {e:#}");
            return Vec::new();
        }
        Ok(Some(_)) | Ok(None) => {}
    }

    if let Ok(Some(intent)) = crate::supervisor::UnbindIntent::load(home)
        && intent.target_token_hash.is_some()
        && intent.target_token_hash.as_deref() != Some(revoked_token_hash)
    {
        tracing::info!("preserving home after revocation due to unbind-intent for another binding");
        return Vec::new();
    }

    let lock = if clean_shutdown { acquire_lock_after_release(home) } else { None };
    let wiped = if let Some(ref daemon_lock) = lock
        && UncleanShutdown::settle_under_lock(home, daemon_lock)
    {
        crate::hosted::Services::new(home).sweep_orphans(daemon_lock);
        let wiped = wipe(home);
        crate::supervisor::UnbindIntent::clear(home);
        wiped
    } else {
        drop(lock);
        let _ = crate::config::Config::remove_if_token_matches(home, revoked_token_hash);
        if let Err(e) =
            crate::supervisor::UnbindIntent::write_for_token(home, true, Some(revoked_token_hash.to_string()))
        {
            tracing::warn!("cannot persist deferred unbind-intent after revocation: {e:#}");
        }
        Vec::new()
    };

    let record = crate::config::LastFatal {
        reason: crate::protocol::RejectReason::Revoked,
        message: message.to_string(),
        server: server.to_string(),
        version: version.to_string(),
        at_ms,
        wiped: wiped.iter().map(|p| p.display().to_string()).collect(),
    };
    if let Err(e) = record.save(home) {
        tracing::warn!("cannot save last-fatal.json: {e:#}");
    }
    wiped
}

fn collect_local_wt_commondirs(local_wt: &Path) -> std::collections::BTreeSet<PathBuf> {
    let mut dirs = std::collections::BTreeSet::new();
    let Ok(buckets) = std::fs::read_dir(local_wt) else {
        return dirs;
    };
    for bucket in buckets.flatten() {
        if !bucket.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let bpath = bucket.path();
        if let Some(common) = crate::git::resolve_common_dir(&bpath)
            && !common.starts_with(local_wt)
        {
            dirs.insert(common);
        }
        if let Ok(wts) = std::fs::read_dir(&bpath) {
            for wt in wts.flatten() {
                if !wt.file_type().is_ok_and(|t| t.is_dir()) {
                    continue;
                }
                if let Some(common) = crate::git::resolve_common_dir(&wt.path())
                    && !common.starts_with(local_wt)
                {
                    dirs.insert(common);
                }
            }
        }
    }
    dirs
}

fn remove(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path).is_ok(),
        Ok(_) => std::fs::remove_file(path).is_ok(),
        Err(_) => false,
    }
}

#[cfg(test)]
#[path = "revoke/tests.rs"]
mod tests;
