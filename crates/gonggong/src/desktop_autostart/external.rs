use super::{
    DesktopSpec, MigrationOutcome, Platform, apply_headless_autostart, clear_registration_record, install_id_for,
    write_registration_record,
};
use crate::autostart::Runner;
use crate::config::{Settings, file_lock};
use anyhow::{Context, Result, bail};
use std::path::{Path, PathBuf};

pub fn external_service_installed(spec: &DesktopSpec) -> bool {
    match spec.platform {
        Platform::Macos => spec.external_plist_path().exists(),
        Platform::Linux => spec.external_unit_path().exists(),
        Platform::Windows | Platform::Other => false,
    }
}

fn external_service_file(spec: &DesktopSpec) -> Option<PathBuf> {
    match spec.platform {
        Platform::Macos => Some(spec.external_plist_path()),
        Platform::Linux => Some(spec.external_unit_path()),
        _ => None,
    }
}

fn external_service_backup_path(spec: &DesktopSpec, src: &Path) -> Result<PathBuf> {
    let backup_dir = spec.home.join("backups/external-service");
    std::fs::create_dir_all(&backup_dir)?;
    let name = src.file_name().context("external service path has no file name")?;
    Ok(backup_dir.join(name))
}

fn restore_external_os_service(
    spec: &DesktopSpec,
    backup: Option<&(PathBuf, PathBuf)>,
    should_start: bool,
    run: &dyn Runner,
) -> Result<()> {
    if let Some((src, dst)) = backup {
        if let Some(parent) = src.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(dst, src).with_context(|| format!("restore {} from {}", src.display(), dst.display()))?;
    }
    match spec.platform {
        Platform::Macos => {
            if let Some((plist_path, _)) = backup
                && should_start
            {
                let target = format!("gui/{}", spec.uid);
                let path = plist_path.to_string_lossy().into_owned();
                let out = run.run("launchctl", &["bootstrap", &target, &path]).context("launchctl bootstrap")?;
                if !out.ok {
                    bail!("launchctl bootstrap failed during external service rollback: {}", out.stderr.trim());
                }
            }
        }
        Platform::Linux => {
            if backup.is_some() {
                let reload = run.run("systemctl", &["--user", "daemon-reload"]).context("systemctl daemon-reload")?;
                if !reload.ok {
                    bail!("systemctl daemon-reload failed: {}", reload.stderr.trim());
                }
                let args: &[&str] = if should_start {
                    &["--user", "enable", "--now", crate::autostart::UNIT]
                } else {
                    &["--user", "enable", crate::autostart::UNIT]
                };
                let en = run.run("systemctl", args).context("systemctl enable")?;
                if !en.ok {
                    bail!("systemctl enable failed: {}", en.stderr.trim());
                }
            }
        }
        Platform::Windows | Platform::Other => {}
    }
    Ok(())
}

fn verify_external_service_queryable(spec: &DesktopSpec, run: &dyn Runner) -> Result<bool> {
    match spec.platform {
        Platform::Macos => {
            if spec.external_plist_path().exists() {
                let target = format!("gui/{}", spec.uid);
                let out = run.run("launchctl", &["print", &target]).context("launchctl print")?;
                if !out.ok {
                    bail!("cannot verify launchd domain before external service adoption: {}", out.stderr.trim());
                }
                let job = run
                    .run("launchctl", &["print", &format!("{target}/{}", crate::autostart::LABEL)])
                    .ok()
                    .is_some_and(|o| o.ok);
                return Ok(job);
            }
            Ok(false)
        }
        Platform::Linux => {
            if spec.external_unit_path().exists() {
                let env_out = run.run("systemctl", &["--user", "show-environment"]).context("systemctl show-environment")?;
                if !env_out.ok {
                    bail!("cannot query systemd user environment: {}", env_out.stderr.trim());
                }
                let unit_out = run
                    .run(
                        "systemctl",
                        &["--user", "show", "--property=LoadState,ActiveState", crate::autostart::UNIT],
                    )
                    .context("systemctl show")?;
                if !unit_out.ok {
                    bail!("cannot query external systemd service state: {}", unit_out.stderr.trim());
                }
                if unit_out
                    .stdout
                    .lines()
                    .any(|l| matches!(l.trim(), "LoadState=not-found" | "LoadState=error"))
                {
                    bail!("external systemd service failed to load: {}", unit_out.stdout.trim());
                }
                return Ok(unit_out.stdout.lines().any(|l| l.trim() == "ActiveState=active"));
            }
            Ok(false)
        }
        Platform::Windows | Platform::Other => Ok(false),
    }
}

fn cli_spec_for(spec: &DesktopSpec) -> crate::autostart::Spec {
    crate::autostart::Spec {
        os: match spec.platform {
            Platform::Macos => crate::autostart::Os::Macos,
            Platform::Linux => crate::autostart::Os::Linux,
            _ => crate::autostart::Os::Other,
        },
        user_home: spec.user_home.clone(),
        home: spec.home.clone(),
        exe: spec.desktop_exe.clone(),
        path: spec.path.clone(),
        gonggong_home: spec.gonggong_home.clone(),
        uid: spec.uid,
    }
}

pub struct PreparedExternalAdoption {
    pub install_id: String,
    backup_file: Option<(PathBuf, PathBuf)>,
    was_service_active: bool,
}

fn normalize_home(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
}

fn unescape_plist_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("&amp;") {
            out.push('&');
            rest = after;
        } else if let Some(after) = rest.strip_prefix("&lt;") {
            out.push('<');
            rest = after;
        } else if let Some(after) = rest.strip_prefix("&gt;") {
            out.push('>');
            rest = after;
        } else if let Some(after) = rest.strip_prefix("&quot;") {
            out.push('"');
            rest = after;
        } else if let Some(ch) = rest.chars().next() {
            out.push(ch);
            rest = &rest[ch.len_utf8()..];
        }
    }
    out
}

fn unescape_systemd_value(raw: &str) -> String {
    let trimmed = raw.trim();
    let inner = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(trimmed);
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&next) = chars.peek() {
                if next == '\\' || next == '"' {
                    chars.next();
                    out.push(next);
                    continue;
                }
            }
        } else if c == '%' && chars.peek() == Some(&'%') {
            chars.next();
        }
        out.push(c);
    }
    out
}

fn verify_external_service_home_matches(spec: &DesktopSpec, raw: &str) -> Result<()> {
    let target_home = match spec.platform {
        Platform::Macos => {
            if let Some(idx) = raw.find("<key>GONGGONG_HOME</key>") {
                let after = &raw[idx + "<key>GONGGONG_HOME</key>".len()..];
                let start = after.find("<string>").context("malformed GONGGONG_HOME entry in plist")?;
                let inner = &after[start + "<string>".len()..];
                let end = inner.find("</string>").context("unclosed GONGGONG_HOME string in plist")?;
                Some(PathBuf::from(unescape_plist_text(&inner[..end])))
            } else if raw.contains("<key>ProgramArguments</key>") {
                Some(spec.user_home.join(".gonggong"))
            } else {
                None
            }
        }
        Platform::Linux => {
            let explicit = raw.lines().find_map(|line| {
                let rest = line.trim().strip_prefix("Environment=")?;
                let kv = unescape_systemd_value(rest);
                kv.strip_prefix("GONGGONG_HOME=").map(PathBuf::from)
            });
            if explicit.is_some() {
                explicit
            } else if raw.contains("ExecStart=") {
                Some(spec.user_home.join(".gonggong"))
            } else {
                None
            }
        }
        _ => None,
    };
    if let Some(svc_home) = target_home
        && normalize_home(&svc_home) != normalize_home(&spec.home)
    {
        bail!(
            "external service belongs to a different GONGGONG_HOME ({} != {})",
            svc_home.display(),
            spec.home.display()
        );
    }
    Ok(())
}

/// Backs up any external service definition and verifies the OS service manager is queryable without stopping anything.
pub fn prepare_external_service_adoption(spec: &DesktopSpec, run: &dyn Runner) -> Result<PreparedExternalAdoption> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let settings = Settings::load(&spec.home)?;
    let install_id = install_id_for(spec, &settings);
    let Some(src) = external_service_file(spec).filter(|p| p.is_file()) else {
        bail!("external service definition file not found");
    };
    let raw = std::fs::read_to_string(&src)
        .with_context(|| format!("read external service definition {}", src.display()))?;
    verify_external_service_home_matches(spec, &raw)?;
    let dst = external_service_backup_path(spec, &src)?;
    std::fs::copy(&src, &dst)
        .with_context(|| format!("back up external service {} to {}", src.display(), dst.display()))?;
    let backup_file = Some((src, dst));
    let was_service_active = verify_external_service_queryable(spec, run)?;
    Ok(PreparedExternalAdoption { install_id, backup_file, was_service_active })
}

fn verify_restored_external_service(spec: &DesktopSpec, should_start: bool, run: &dyn Runner) -> Result<()> {
    let active = verify_external_service_queryable(spec, run)?;
    if should_start && !active {
        bail!("restored external service is not active after rollback");
    }
    Ok(())
}

/// Uninstalls the external OS service in staged steps; returns `Err((unloaded, err))` where `unloaded == true` means
/// the OS service was already unloaded/disabled and must be rolled back by the caller.
pub fn try_uninstall_external_os_service(
    spec: &DesktopSpec,
    run: &dyn Runner,
) -> std::result::Result<(), (bool, anyhow::Error)> {
    let cli_spec = cli_spec_for(spec);
    match spec.platform {
        Platform::Macos => {
            let out = run
                .run("launchctl", &["bootout", &format!("{}/{}", cli_spec.target(), crate::autostart::LABEL)])
                .context("launchctl bootout")
                .map_err(|e| (false, e))?;
            if !out.ok
                && !(crate::autostart::is_launchd_not_loaded(&out)
                    && crate::autostart::state(&cli_spec, run) != crate::autostart::State::Running)
            {
                return Err((false, anyhow::anyhow!("launchctl bootout failed: {}", out.stderr.trim())));
            }
            super::remove_if_exists(&spec.external_plist_path()).map_err(|e| (true, e))?;
            Ok(())
        }
        Platform::Linux => {
            let unit_path = spec.external_unit_path();
            let out = run
                .run("systemctl", &["--user", "disable", "--now", crate::autostart::UNIT])
                .context("systemctl --user disable --now")
                .map_err(|e| (false, e))?;
            if !out.ok && !(!unit_path.exists() && crate::autostart::is_systemd_not_loaded(&out)) {
                return Err((false, anyhow::anyhow!("systemctl --user disable --now failed: {}", out.stderr.trim())));
            }
            super::remove_if_exists(&unit_path).map_err(|e| (true, e))?;
            let reload = run
                .run("systemctl", &["--user", "daemon-reload"])
                .context("systemctl --user daemon-reload")
                .map_err(|e| (true, e))?;
            if !reload.ok {
                return Err((true, anyhow::anyhow!("systemctl --user daemon-reload failed: {}", reload.stderr.trim())));
            }
            Ok(())
        }
        Platform::Windows | Platform::Other => Err((false, anyhow::anyhow!("unsupported platform"))),
    }
}

pub fn uninstall_external_os_service(
    spec: &DesktopSpec,
    prepared: &PreparedExternalAdoption,
    was_running: bool,
    run: &dyn Runner,
) -> Result<()> {
    match try_uninstall_external_os_service(spec, run) {
        Ok(()) => Ok(()),
        Err((false, e)) => Err(e),
        Err((true, e)) => match restore_prepared_external_service(spec, prepared, was_running, run) {
            Ok(()) => Err(e),
            Err(re) => Err(e.context(format!("external service rollback also failed: {re:#}"))),
        },
    }
}

pub fn restore_prepared_external_service(
    spec: &DesktopSpec,
    prepared: &PreparedExternalAdoption,
    was_running: bool,
    run: &dyn Runner,
) -> Result<()> {
    let cleanup_err = apply_headless_autostart(spec, false, run).err();
    clear_registration_record(&spec.home);
    let should_start = was_running || prepared.was_service_active;
    restore_external_os_service(spec, prepared.backup_file.as_ref(), should_start, run)?;
    if let Some((ref src, _)) = prepared.backup_file
        && !src.is_file()
    {
        bail!("restored external service file {} is missing", src.display());
    }
    verify_restored_external_service(spec, should_start, run)?;
    if let Some(err) = cleanup_err {
        return Err(err);
    }
    Ok(())
}

/// Applies only desktop-side autostart & settings updates (never restarts the external OS service on failure,
/// so callers holding `daemon.lock` can release it first before restoring the external service).
pub fn commit_desktop_side_of_adoption(
    spec: &DesktopSpec,
    prepared: &PreparedExternalAdoption,
    run: &dyn Runner,
) -> Result<MigrationOutcome> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let mut settings = Settings::load(&spec.home)?;
    if settings.install_id.is_none() {
        settings.install_id = Some(prepared.install_id.clone());
    }
    apply_headless_autostart(spec, true, run)?;
    let _ = write_registration_record(spec, &prepared.install_id);
    settings.keep_alive_on_quit = true;
    settings.auto_connect_at_login = Some(true);
    settings.autostart_pending_verify = false;
    settings.autostart_migration_version = settings.autostart_migration_version.max(1);
    if let Err(e) = settings.save(&spec.home) {
        let _ = apply_headless_autostart(spec, false, run);
        clear_registration_record(&spec.home);
        return Err(e);
    }
    Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: false })
}

pub fn complete_external_service_adoption(
    spec: &DesktopSpec,
    prepared: &PreparedExternalAdoption,
    was_running: bool,
    run: &dyn Runner,
) -> Result<MigrationOutcome> {
    match commit_desktop_side_of_adoption(spec, prepared, run) {
        Ok(outcome) => Ok(outcome),
        Err(e) => match restore_prepared_external_service(spec, prepared, was_running, run) {
            Ok(()) => Err(e),
            Err(re) => Err(e.context(format!("external service rollback also failed: {re:#}"))),
        },
    }
}

/// Explicitly adopts an external CLI `gg service` registration after user confirmation:
/// backs up external unit/plist (failing closed on backup error) before uninstalling and registering desktop autostart.
pub fn adopt_external_service(spec: &DesktopSpec, run: &dyn Runner) -> Result<MigrationOutcome> {
    let prepared = prepare_external_service_adoption(spec, run)?;
    uninstall_external_os_service(spec, &prepared, true, run)?;
    complete_external_service_adoption(spec, &prepared, true, run)
}

pub fn rollback_external_service_adoption(
    spec: &DesktopSpec,
    prev_keep_alive: bool,
    prev_auto_connect: Option<bool>,
    run: &dyn Runner,
) -> Result<()> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let _ = apply_headless_autostart(spec, false, run);
    let backup = external_service_file(spec).and_then(|src| {
        let dst = external_service_backup_path(spec, &src).ok()?;
        dst.exists().then_some((src, dst))
    });
    restore_external_os_service(spec, backup.as_ref(), true, run)?;
    let mut settings = Settings::load(&spec.home)?;
    settings.keep_alive_on_quit = prev_keep_alive;
    settings.auto_connect_at_login = prev_auto_connect;
    settings.save(&spec.home)?;
    Ok(())
}
