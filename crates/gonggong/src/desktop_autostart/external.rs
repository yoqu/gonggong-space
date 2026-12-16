use super::{
    DesktopSpec, MigrationOutcome, Platform, apply_headless_autostart, install_id_for, write_registration_record,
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

fn restore_external_os_service(spec: &DesktopSpec, backup: Option<&(PathBuf, PathBuf)>, run: &dyn Runner) -> Result<()> {
    if let Some((src, dst)) = backup {
        if let Some(parent) = src.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(dst, src).with_context(|| format!("restore {} from {}", src.display(), dst.display()))?;
    }
    match spec.platform {
        Platform::Macos => {
            if let Some((plist_path, _)) = backup {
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
                let en = run
                    .run("systemctl", &["--user", "enable", "--now", crate::autostart::UNIT])
                    .context("systemctl enable")?;
                if !en.ok {
                    bail!("systemctl enable failed: {}", en.stderr.trim());
                }
            }
        }
        Platform::Windows | Platform::Other => {}
    }
    Ok(())
}

fn verify_external_service_queryable(spec: &DesktopSpec, run: &dyn Runner) -> Result<()> {
    match spec.platform {
        Platform::Macos => {
            if spec.external_plist_path().exists() {
                let target = format!("gui/{}", spec.uid);
                let out = run.run("launchctl", &["print", &target]).context("launchctl print")?;
                if !out.ok {
                    bail!("cannot verify launchd domain before external service adoption: {}", out.stderr.trim());
                }
            }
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
            }
        }
        Platform::Windows | Platform::Other => {}
    }
    Ok(())
}

/// Explicitly adopts an external CLI `gg service` registration after user confirmation:
/// backs up external unit/plist (failing closed on backup error) before uninstalling and registering desktop autostart.
pub fn adopt_external_service(spec: &DesktopSpec, run: &dyn Runner) -> Result<MigrationOutcome> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let mut settings = Settings::load(&spec.home)?;
    let id = install_id_for(spec, &settings);
    if settings.install_id.is_none() {
        settings.install_id = Some(id.clone());
    }

    let backup_file = match external_service_file(spec) {
        Some(src) if src.exists() => {
            let dst = external_service_backup_path(spec, &src)?;
            std::fs::copy(&src, &dst)
                .with_context(|| format!("back up external service {} to {}", src.display(), dst.display()))?;
            Some((src, dst))
        }
        _ => None,
    };

    verify_external_service_queryable(spec, run)?;

    let cli_spec = crate::autostart::Spec {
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
    };
    if let Err(e) = crate::autostart::uninstall(&cli_spec, run) {
        let _ = restore_external_os_service(spec, backup_file.as_ref(), run);
        return Err(e);
    }

    if let Err(e) = apply_headless_autostart(spec, true, run) {
        let _ = apply_headless_autostart(spec, false, run);
        let _ = restore_external_os_service(spec, backup_file.as_ref(), run);
        return Err(e);
    }

    let _ = write_registration_record(spec, &id);
    settings.keep_alive_on_quit = true;
    settings.auto_connect_at_login = Some(true);
    settings.autostart_pending_verify = false;
    settings.autostart_migration_version = settings.autostart_migration_version.max(1);
    if let Err(e) = settings.save(&spec.home) {
        let _ = apply_headless_autostart(spec, false, run);
        let _ = restore_external_os_service(spec, backup_file.as_ref(), run);
        return Err(e);
    }
    Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: false })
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
    restore_external_os_service(spec, backup.as_ref(), run)?;
    let mut settings = Settings::load(&spec.home)?;
    settings.keep_alive_on_quit = prev_keep_alive;
    settings.auto_connect_at_login = prev_auto_connect;
    settings.save(&spec.home)?;
    Ok(())
}
