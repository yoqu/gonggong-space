//! Managed desktop `gg` sidecar binaries under `<home>/desktop-bin/<version>/gg[.exe]`
//! and atomic `current.json` versioning with anti-downgrade, refused quarantine, and 2-version GC.

use crate::config::file_lock;
use crate::upgrade::is_newer;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BinState {
    pub current_version: Option<String>,
    pub previous_version: Option<String>,
    pub candidate_version: Option<String>,
    pub stage: Option<SwitchStage>,
    pub refused_versions: Vec<String>,
    pub protocol_rejected_versions: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwitchStage {
    Verifying,
    Committed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffTarget {
    pub target_version: String,
    pub protocol_reject: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rejected_version: Option<String>,
}

pub fn root(home: &Path) -> PathBuf {
    home.join("desktop-bin")
}

pub fn state_path(home: &Path) -> PathBuf {
    root(home).join("current.json")
}

pub fn handoff_path(home: &Path) -> PathBuf {
    root(home).join("handoff.json")
}

pub fn requeue_runs_path(home: &Path) -> PathBuf {
    root(home).join("requeue-runs.json")
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RequeueRunsState {
    run_ids: Vec<String>,
}

/// Validates a single-component semver-like desktop-bin version (e.g. `0.4.39` or `0.4.40-rc.1`).
/// Rejects path separators, traversal segments, `v` prefixes, non-ASCII, and incomplete numeric cores.
pub fn validate_version(version: &str) -> Result<&str> {
    if version.is_empty() || version.len() > 64 || !version.is_ascii() {
        bail!("invalid desktop-bin version: {version:?}");
    }
    if !version.bytes().next().is_some_and(|b| b.is_ascii_digit())
        || version.contains("..")
        || version.ends_with(['.', '-', '+'])
        || !version.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z' | b'.' | b'-' | b'+'))
    {
        bail!("invalid desktop-bin version: {version:?}");
    }
    let core = version.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() < 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
        bail!("invalid desktop-bin version core: {version:?}");
    }
    Ok(version)
}

fn ensure_safe_root(home: &Path) -> Result<PathBuf> {
    let r = root(home);
    match std::fs::symlink_metadata(&r) {
        Ok(meta) if meta.file_type().is_symlink() => bail!("desktop-bin root must not be a symlink: {}", r.display()),
        Ok(meta) if !meta.file_type().is_dir() => bail!("desktop-bin root must be a directory: {}", r.display()),
        Ok(_) => Ok(r),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(r),
        Err(e) => Err(e.into()),
    }
}

pub fn checked_version_dir(home: &Path, version: &str) -> Result<PathBuf> {
    validate_version(version)?;
    let r = ensure_safe_root(home)?;
    let dir = r.join(version);
    if dir.parent() != Some(r.as_path()) || dir.file_name() != Some(OsStr::new(version)) {
        bail!("desktop-bin version escapes root: {version:?}");
    }
    match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => bail!("desktop-bin version dir is a symlink: {}", dir.display()),
        Ok(meta) if !meta.file_type().is_dir() => bail!("desktop-bin version path is not a directory: {}", dir.display()),
        Ok(_) => Ok(dir),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(dir),
        Err(e) => Err(e.into()),
    }
}

pub fn checked_bin_path(home: &Path, version: &str) -> Result<PathBuf> {
    let dir = checked_version_dir(home, version)?;
    let bin = dir.join(format!("gg{}", std::env::consts::EXE_SUFFIX));
    if let Ok(meta) = std::fs::symlink_metadata(&bin)
        && meta.file_type().is_symlink()
    {
        bail!("desktop-bin binary must not be a symlink: {}", bin.display());
    }
    Ok(bin)
}

fn remove_version_dir_safe(home: &Path, version: &str) -> Result<()> {
    validate_version(version)?;
    let r = ensure_safe_root(home)?;
    let dir = r.join(version);
    if dir.parent() != Some(r.as_path()) || dir.file_name() != Some(OsStr::new(version)) {
        bail!("desktop-bin version escapes root: {version:?}");
    }
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() || !meta.file_type().is_dir() => {
            std::fs::remove_file(&dir).map_err(Into::into)
        }
        Ok(_) => std::fs::remove_dir_all(&dir).map_err(Into::into),
    }
}

pub fn is_version_disallowed(home: &Path, version: &str) -> Result<bool> {
    validate_version(version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let state = load_state(home)?;
    Ok(version_disallowed(&state, version))
}

/// Validates the candidate binary path (no symlinks/stub/disallowed version) and persists Verifying state.
pub fn prepare_candidate_exec(home: &Path, candidate: &str) -> Result<PathBuf> {
    validate_version(candidate)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let path = checked_bin_path(home, candidate)?;
    if !path.is_file() || is_stub_binary(&path) {
        bail!("candidate desktop binary {candidate} missing or stub at {}", path.display());
    }
    let mut state = load_state(home)?;
    if version_disallowed(&state, candidate) {
        bail!("candidate desktop binary {candidate} is disallowed");
    }
    state.candidate_version = Some(candidate.to_string());
    state.stage = Some(SwitchStage::Verifying);
    save_state(home, &state)?;
    Ok(path)
}

pub fn bin_path(home: &Path, version: &str) -> PathBuf {
    root(home).join(version).join(format!("gg{}", std::env::consts::EXE_SUFFIX))
}

pub fn load_state(home: &Path) -> Result<BinState> {
    let p = state_path(home);
    match std::fs::read_to_string(&p) {
        Ok(s) => Ok(serde_json::from_str(&s)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BinState::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn save_state(home: &Path, state: &BinState) -> Result<()> {
    let dir = root(home);
    std::fs::create_dir_all(&dir)?;
    let p = state_path(home);
    let tmp = dir.join(format!("current.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec_pretty(state)?)?;
    std::fs::rename(&tmp, &p).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

pub fn write_handoff(home: &Path, target: &HandoffTarget) -> Result<()> {
    write_handoff_with_requeue(home, target, &[])
}

pub fn load_requeue_runs(home: &Path) -> Result<Vec<String>> {
    match std::fs::symlink_metadata(home) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
        Ok(_) => {}
    }
    let _lock = file_lock(home, "desktop-bin.lock")?;
    load_requeue_runs_locked(home)
}

pub fn clear_requeue_runs(home: &Path) -> Result<()> {
    match std::fs::symlink_metadata(home) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
        Ok(_) => {}
    }
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let _ = ensure_safe_root(home)?;
    let p = requeue_runs_path(home);
    match std::fs::symlink_metadata(&p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(meta) if meta.file_type().is_dir() => {
            bail!("requeue-runs.json must not be a directory: {}", p.display())
        }
        Ok(_) => std::fs::remove_file(&p).with_context(|| format!("remove {}", p.display())),
    }
}

fn load_requeue_runs_locked(home: &Path) -> Result<Vec<String>> {
    let _ = ensure_safe_root(home)?;
    let p = requeue_runs_path(home);
    match std::fs::symlink_metadata(&p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() => bail!("requeue-runs.json must not be a symlink: {}", p.display()),
        Ok(meta) if !meta.file_type().is_file() => bail!("requeue-runs.json must be a regular file: {}", p.display()),
        Ok(_) => {}
    }
    let text = std::fs::read_to_string(&p)?;
    let parsed: RequeueRunsState = serde_json::from_str(&text)?;
    Ok(dedupe_run_ids(&parsed.run_ids, &[]))
}

fn dedupe_run_ids(first: &[String], second: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for id in first.iter().chain(second.iter()) {
        if !id.is_empty() && seen.insert(id.clone()) {
            out.push(id.clone());
        }
    }
    out
}

fn write_atomic_private(dir: &Path, path: &Path, prefix: &str, bytes: &[u8]) -> Result<()> {
    let tmp = dir.join(format!("{prefix}.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
    {
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
        }
        #[cfg(not(unix))]
        {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().create_new(true).write(true).open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
        }
    }
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

pub fn write_handoff_with_requeue(home: &Path, target: &HandoffTarget, requeue_run_ids: &[String]) -> Result<()> {
    validate_version(&target.target_version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let dir = ensure_safe_root(home)?;
    std::fs::create_dir_all(&dir)?;

    let p = handoff_path(home);
    if let Ok(meta) = std::fs::symlink_metadata(&p)
        && meta.file_type().is_symlink()
    {
        bail!("handoff.json must not be a symlink: {}", p.display());
    }

    let existing = load_requeue_runs_locked(home)?;
    let merged = dedupe_run_ids(&existing, requeue_run_ids);
    let rq_path = requeue_runs_path(home);
    let prev_bytes = if !merged.is_empty() && !requeue_run_ids.is_empty() {
        std::fs::read(&rq_path).ok()
    } else {
        None
    };
    let wrote_new_requeue = if !merged.is_empty() && existing != merged {
        let payload = serde_json::to_vec(&RequeueRunsState { run_ids: merged })?;
        write_atomic_private(&dir, &rq_path, "requeue-runs", &payload)?;
        true
    } else {
        false
    };

    let tmp = dir.join(format!("handoff.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
    let ho_res = (|| -> Result<()> {
        std::fs::write(&tmp, serde_json::to_vec_pretty(target)?)?;
        std::fs::rename(&tmp, &p).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        Ok(())
    })();
    if let Err(err) = ho_res {
        if wrote_new_requeue {
            if let Some(prev) = prev_bytes {
                let _ = write_atomic_private(&dir, &rq_path, "requeue-runs-rollback", &prev);
            } else {
                let _ = std::fs::remove_file(&rq_path);
            }
        }
        return Err(err);
    }
    Ok(())
}

pub fn take_handoff(home: &Path) -> Option<HandoffTarget> {
    let p = handoff_path(home);
    let text = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    let target: HandoffTarget = serde_json::from_str(&text).ok()?;
    validate_version(&target.target_version).ok()?;
    if target.protocol_reject
        && let Ok(_lock) = file_lock(home, "desktop-bin.lock")
        && let Ok(mut state) = load_state(home)
        && let Some(rej) = target.rejected_version.clone().or_else(|| state.current_version.clone())
        && validate_version(&rej).is_ok()
        && !state.protocol_rejected_versions.iter().any(|v| v == &rej)
    {
        state.protocol_rejected_versions.push(rej);
        let _ = save_state(home, &state);
    }
    Some(target)
}

pub fn is_version_committed(home: &Path, version: &str) -> bool {
    load_state(home).is_ok_and(|s| {
        s.stage == Some(SwitchStage::Committed)
            && s.current_version.as_deref() == Some(version)
            && s.candidate_version.is_none()
    })
}

pub fn is_protocol_rejected(home: &Path, version: &str) -> bool {
    load_state(home).is_ok_and(|s| s.protocol_rejected_versions.iter().any(|v| v == version))
}

pub fn record_protocol_rejected(home: &Path, version: &str) -> Result<()> {
    validate_version(version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    if !state.protocol_rejected_versions.iter().any(|v| v == version) {
        state.protocol_rejected_versions.push(version.to_string());
        save_state(home, &state)?;
    }
    Ok(())
}

pub fn is_stub_binary(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return true;
    };
    bytes.is_empty() || bytes.starts_with(b"GONGGONG_DEV_STUB")
}

/// Stages a bundled sidecar binary if newer than `current_version` (never downgrading a newer daemon-only binary).
/// Returns the staged binary path and whether a live upgrade switch to `bundled_version` is needed.
pub fn stage_bundled(home: &Path, bundled_sidecar: &Path, bundled_version: &str) -> Result<(PathBuf, bool)> {
    validate_version(bundled_version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let _ = ensure_safe_root(home)?;
    if !bundled_sidecar.is_file() || is_stub_binary(bundled_sidecar) {
        bail!("bundled gg sidecar missing or stub: {}", bundled_sidecar.display());
    }
    let mut state = load_state(home)?;
    if version_disallowed(&state, bundled_version) {
        if let Some(cur) = &state.current_version
            && let Ok(p) = checked_bin_path(home, cur)
            && p.is_file()
        {
            return Ok((p, false));
        }
        bail!("bundled gg version {bundled_version} is quarantined or protocol-rejected");
    }
    if let Some(cur) = &state.current_version
        && !is_newer(bundled_version, cur)
        && let Ok(p) = checked_bin_path(home, cur)
        && p.is_file()
    {
        return Ok((p, false));
    }
    let dest = stage_file_locked(home, bundled_version, &std::fs::read(bundled_sidecar)?)?;
    if state.current_version.is_none() {
        state.current_version = Some(bundled_version.to_string());
        state.stage = Some(SwitchStage::Committed);
        save_state(home, &state)?;
        return Ok((dest, false));
    }
    Ok((dest, true))
}

/// Stages verified bytes downloaded by `Upgrader` into `<home>/desktop-bin/<version>/gg[.exe]`.
pub fn stage_verified_bytes(home: &Path, version: &str, bytes: &[u8], expected_sha256: Option<&str>) -> Result<PathBuf> {
    validate_version(version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let _ = ensure_safe_root(home)?;
    if let Some(expected) = expected_sha256 {
        let actual: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        if !actual.eq_ignore_ascii_case(expected) {
            bail!("sha256 mismatch for desktop-bin {version}: expected {expected}, got {actual}");
        }
    }
    stage_file_locked(home, version, bytes)
}

fn stage_file_locked(home: &Path, version: &str, bytes: &[u8]) -> Result<PathBuf> {
    let dest = checked_bin_path(home, version)?;
    std::fs::create_dir_all(dest.parent().expect("has parent"))?;
    let tmp = dest.with_extension(format!("part.{}", std::process::id()));
    std::fs::write(&tmp, bytes).with_context(|| format!("write {}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))?;
    }
    std::fs::rename(&tmp, &dest).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(dest)
}

pub fn mark_verifying(home: &Path, candidate: &str) -> Result<()> {
    validate_version(candidate)?;
    let _ = checked_version_dir(home, candidate)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    state.candidate_version = Some(candidate.to_string());
    state.stage = Some(SwitchStage::Verifying);
    save_state(home, &state)
}

/// Atomically commits `running_version` as `current_version` once verified & welcomed, then prunes old dirs.
pub fn commit_verified(home: &Path, running_version: &str) -> Result<()> {
    validate_version(running_version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    if state.stage == Some(SwitchStage::Verifying)
        && state.candidate_version.as_deref().is_some_and(|cand| cand != running_version)
    {
        bail!(
            "refusing to commit running version {running_version} while verifying {:?}",
            state.candidate_version
        );
    }
    if state.current_version.as_deref() == Some(running_version)
        && state.candidate_version.is_none()
        && state.stage == Some(SwitchStage::Committed)
    {
        return Ok(());
    }
    if state.current_version.as_deref() != Some(running_version) {
        let prev = state.current_version.take();
        state.previous_version = prev.filter(|v| v != running_version && !version_disallowed(&state, v));
        state.current_version = Some(running_version.to_string());
    }
    state.candidate_version = None;
    state.stage = Some(SwitchStage::Committed);
    state.protocol_rejected_versions.retain(|v| v != running_version);
    save_state(home, &state)?;
    gc_locked(home, &state);
    Ok(())
}

fn version_disallowed(state: &BinState, version: &str) -> bool {
    state.refused_versions.iter().any(|v| v == version)
        || state.protocol_rejected_versions.iter().any(|v| v == version)
}

pub fn quarantine_and_rollback(home: &Path, bad_version: &str) -> Result<Option<String>> {
    validate_version(bad_version)?;
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    if !state.refused_versions.iter().any(|v| v == bad_version) {
        state.refused_versions.push(bad_version.to_string());
    }
    state.candidate_version = None;
    state.stage = Some(SwitchStage::Committed);
    if state.current_version.as_deref().is_some_and(|v| v == bad_version || version_disallowed(&state, v)) {
        state.current_version = state.previous_version.take().filter(|v| !version_disallowed(&state, v));
    }
    if state.previous_version.as_deref().is_some_and(|v| version_disallowed(&state, v)) {
        state.previous_version = None;
    }
    save_state(home, &state)?;
    let _ = remove_version_dir_safe(home, bad_version);
    Ok(state.current_version.filter(|ver| {
        checked_bin_path(home, ver).is_ok_and(|p| p.is_file() && !is_stub_binary(&p))
    }))
}

pub fn gc(home: &Path) -> Result<()> {
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let state = load_state(home)?;
    gc_locked(home, &state);
    Ok(())
}

fn gc_locked(home: &Path, state: &BinState) {
    let Ok(root_dir) = ensure_safe_root(home) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(&root_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if ft.is_symlink() {
            // Never recurse into symlinks placed inside desktop-bin; unlink the symlink itself.
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if !ft.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if validate_version(name).is_err() {
            continue;
        }
        if state.current_version.as_deref() == Some(name)
            || state.previous_version.as_deref() == Some(name)
            || state.candidate_version.as_deref() == Some(name)
            || (!state.refused_versions.iter().any(|r| r == name)
                && state.current_version.as_deref().is_some_and(|cur| is_newer(name, cur)))
        {
            continue;
        }
        let _ = std::fs::remove_dir_all(&path);
    }
}

pub fn active_binary(home: &Path) -> Option<(String, PathBuf)> {
    let state = load_state(home).ok()?;
    let ver = state.current_version.as_ref()?;
    if version_disallowed(&state, ver) {
        return None;
    }
    let path = checked_bin_path(home, ver).ok()?;
    (path.is_file() && !is_stub_binary(&path)).then(|| (ver.clone(), path))
}

#[cfg(test)]
#[path = "desktop_bin/tests.rs"]
mod tests;
