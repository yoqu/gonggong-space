//! Managed desktop `gg` sidecar binaries under `<home>/desktop-bin/<version>/gg[.exe]`
//! and atomic `current.json` versioning with anti-downgrade, refused quarantine, and 2-version GC.

use crate::config::file_lock;
use crate::upgrade::is_newer;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BinState {
    pub current_version: Option<String>,
    pub previous_version: Option<String>,
    pub candidate_version: Option<String>,
    pub stage: Option<SwitchStage>,
    pub refused_versions: Vec<String>,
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
    let dir = root(home);
    std::fs::create_dir_all(&dir)?;
    let p = handoff_path(home);
    let tmp = dir.join(format!("handoff.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serde_json::to_vec_pretty(target)?)?;
    std::fs::rename(&tmp, &p).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

pub fn take_handoff(home: &Path) -> Option<HandoffTarget> {
    let p = handoff_path(home);
    let text = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    serde_json::from_str(&text).ok()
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
    let _lock = file_lock(home, "desktop-bin.lock")?;
    if !bundled_sidecar.is_file() || is_stub_binary(bundled_sidecar) {
        bail!("bundled gg sidecar missing or stub: {}", bundled_sidecar.display());
    }
    let mut state = load_state(home)?;
    if state.refused_versions.iter().any(|v| v == bundled_version) {
        if let Some(cur) = &state.current_version {
            let p = bin_path(home, cur);
            if p.is_file() {
                return Ok((p, false));
            }
        }
        bail!("bundled gg version {bundled_version} is quarantined in refused_versions");
    }
    if let Some(cur) = &state.current_version
        && !is_newer(bundled_version, cur)
    {
        let p = bin_path(home, cur);
        if p.is_file() {
            return Ok((p, false));
        }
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
    let _lock = file_lock(home, "desktop-bin.lock")?;
    if let Some(expected) = expected_sha256 {
        let actual: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        if !actual.eq_ignore_ascii_case(expected) {
            bail!("sha256 mismatch for desktop-bin {version}: expected {expected}, got {actual}");
        }
    }
    stage_file_locked(home, version, bytes)
}

fn stage_file_locked(home: &Path, version: &str, bytes: &[u8]) -> Result<PathBuf> {
    let dest = bin_path(home, version);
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
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    state.candidate_version = Some(candidate.to_string());
    state.stage = Some(SwitchStage::Verifying);
    save_state(home, &state)
}

/// Atomically commits `running_version` as `current_version` once verified & welcomed, then prunes old dirs.
pub fn commit_verified(home: &Path, running_version: &str) -> Result<()> {
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    if state.current_version.as_deref() == Some(running_version)
        && state.candidate_version.is_none()
        && state.stage == Some(SwitchStage::Committed)
    {
        return Ok(());
    }
    if state.current_version.as_deref() != Some(running_version) {
        let prev = state.current_version.take();
        if prev.as_deref() != Some(running_version) {
            state.previous_version = prev;
        }
        state.current_version = Some(running_version.to_string());
    }
    state.candidate_version = None;
    state.stage = Some(SwitchStage::Committed);
    save_state(home, &state)?;
    gc_locked(home, &state);
    Ok(())
}

pub fn quarantine_and_rollback(home: &Path, bad_version: &str) -> Result<Option<String>> {
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let mut state = load_state(home)?;
    if !state.refused_versions.iter().any(|v| v == bad_version) {
        state.refused_versions.push(bad_version.to_string());
    }
    state.candidate_version = None;
    state.stage = Some(SwitchStage::Committed);
    if state.current_version.as_deref() == Some(bad_version) {
        state.current_version = state.previous_version.take();
    }
    save_state(home, &state)?;
    let _ = std::fs::remove_dir_all(root(home).join(bad_version));
    Ok(state.current_version)
}

pub fn gc(home: &Path) -> Result<()> {
    let _lock = file_lock(home, "desktop-bin.lock")?;
    let state = load_state(home)?;
    gc_locked(home, &state);
    Ok(())
}

fn gc_locked(home: &Path, state: &BinState) {
    let Ok(entries) = std::fs::read_dir(root(home)) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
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
    let ver = state.current_version?;
    let path = bin_path(home, &ver);
    (path.is_file() && !is_stub_binary(&path)).then_some((ver, path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_staging_refuses_downgrade_and_keeps_at_most_two_versions_on_gc() {
        let home = tempfile::tempdir().unwrap();
        let src = home.path().join("src-gg");
        std::fs::write(&src, b"bin-v1").unwrap();
        let (p1, switch1) = stage_bundled(home.path(), &src, "0.4.39").unwrap();
        assert!(!switch1);
        assert!(p1.is_file());
        commit_verified(home.path(), "0.4.39").unwrap();

        // Simulate daemon-only upgrade to 0.4.41 committed.
        let p41 = stage_verified_bytes(home.path(), "0.4.41", b"bin-v41", None).unwrap();
        assert!(p41.is_file());
        commit_verified(home.path(), "0.4.41").unwrap();

        // Older bundled GUI (0.4.40) must NOT downgrade 0.4.41!
        let old_gui = home.path().join("old-gui-gg");
        std::fs::write(&old_gui, b"bin-v40").unwrap();
        let (chosen, switch_old) = stage_bundled(home.path(), &old_gui, "0.4.40").unwrap();
        assert!(!switch_old);
        assert_eq!(chosen, p41);

        // Upgrade to 0.4.42 -> GC keeps only 0.4.42 (current) and 0.4.41 (previous), removing 0.4.39.
        stage_verified_bytes(home.path(), "0.4.42", b"bin-v42", None).unwrap();
        commit_verified(home.path(), "0.4.42").unwrap();
        assert!(bin_path(home.path(), "0.4.42").is_file());
        assert!(bin_path(home.path(), "0.4.41").is_file());
        assert!(!root(home.path()).join("0.4.39").exists(), "older version beyond 2 must be garbage collected");
    }

    #[test]
    fn sha256_mismatch_fails_staging_and_quarantine_rolls_back_to_previous() {
        let home = tempfile::tempdir().unwrap();
        stage_verified_bytes(home.path(), "0.4.39", b"good-v39", None).unwrap();
        commit_verified(home.path(), "0.4.39").unwrap();

        let err = stage_verified_bytes(home.path(), "0.4.40", b"corrupt", Some("0000"));
        assert!(err.is_err());

        stage_verified_bytes(home.path(), "0.4.40", b"bad-bin", None).unwrap();
        mark_verifying(home.path(), "0.4.40").unwrap();
        let rolled = quarantine_and_rollback(home.path(), "0.4.40").unwrap();
        assert_eq!(rolled.as_deref(), Some("0.4.39"));
        let state = load_state(home.path()).unwrap();
        assert!(state.refused_versions.contains(&"0.4.40".to_string()));
        assert!(!root(home.path()).join("0.4.40").exists());
    }

    #[test]
    fn commit_verified_and_gc_preserve_pre_staged_newer_version() {
        let home = tempfile::tempdir().unwrap();
        stage_verified_bytes(home.path(), "0.4.39", b"v39", None).unwrap();
        commit_verified(home.path(), "0.4.39").unwrap();
        // A newer sidecar update (0.4.40) staged before candidate_version is marked must survive Welcome/GC.
        let newer = stage_verified_bytes(home.path(), "0.4.40", b"v40", None).unwrap();
        commit_verified(home.path(), "0.4.39").unwrap();
        gc(home.path()).unwrap();
        assert!(newer.is_file(), "pre-staged newer version must survive GC");
    }
}
