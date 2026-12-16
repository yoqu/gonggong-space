//! Desktop-owned headless login startup, legacy GUI autostart migration, external `gg service` detection,
//! and transactional mode switching (`<home>/mode-tx.json`). Completely separate from CLI `gg service` (`autostart.rs`).

use crate::autostart::Runner;
use crate::config::{Settings, file_lock};
use crate::t;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DESKTOP_LABEL: &str = "com.gonggong.desktop.daemon";
pub const DESKTOP_UNIT: &str = "gonggong-desktop.service";
pub const WINDOWS_RUN_VALUE: &str = "GonggongDaemon";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Macos,
    Linux,
    Windows,
    Other,
}

impl Platform {
    pub fn current() -> Self {
        match std::env::consts::OS {
            "macos" => Self::Macos,
            "linux" => Self::Linux,
            "windows" => Self::Windows,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DesktopSpec {
    pub platform: Platform,
    pub home: PathBuf,
    pub user_home: PathBuf,
    pub desktop_exe: PathBuf,
    pub path: String,
    pub gonggong_home: Option<String>,
    pub uid: u32,
}

impl DesktopSpec {
    pub fn current(desktop_exe: PathBuf) -> Self {
        let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".into());
        #[cfg(unix)]
        // SAFETY: getuid has no preconditions and cannot fail.
        let uid = unsafe { libc::getuid() };
        #[cfg(not(unix))]
        let uid = 0;
        Self {
            platform: Platform::current(),
            home: crate::config::home(),
            user_home: crate::config::user_home(),
            desktop_exe,
            path,
            gonggong_home: std::env::var("GONGGONG_HOME").ok().filter(|h| !h.is_empty()),
            uid,
        }
    }

    pub fn desktop_plist_path(&self) -> PathBuf {
        self.user_home.join("Library/LaunchAgents").join(format!("{DESKTOP_LABEL}.plist"))
    }

    pub fn desktop_unit_path(&self) -> PathBuf {
        self.user_home.join(".config/systemd/user").join(DESKTOP_UNIT)
    }

    pub fn external_plist_path(&self) -> PathBuf {
        self.user_home.join("Library/LaunchAgents").join(format!("{}.plist", crate::autostart::LABEL))
    }

    pub fn external_unit_path(&self) -> PathBuf {
        self.user_home.join(".config/systemd/user").join(crate::autostart::UNIT)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyProbe {
    Enabled,
    Disabled,
    ReadFailed,
}

pub trait LegacyAutostart {
    fn probe(&self) -> LegacyProbe;
    fn backup(&self, dir: &Path) -> Result<Option<PathBuf>>;
    fn disable(&self) -> Result<()>;
    fn restore(&self, backup: Option<&Path>) -> Result<()>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct MigrationOutcome {
    pub settings: Settings,
    pub registration_error: Option<String>,
    pub external_service_detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopRegistrationRecord {
    pub install_id: String,
    pub home: PathBuf,
    pub desktop_exe: PathBuf,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TxStage {
    Pending,
    OsApplied,
    Committed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeTx {
    pub prev_keep_alive: bool,
    pub prev_auto_connect: Option<bool>,
    pub target_keep_alive: bool,
    pub target_auto_connect: Option<bool>,
    pub stage: TxStage,
}

pub fn registration_record_path(home: &Path) -> PathBuf {
    home.join("desktop-autostart.json")
}

pub fn mode_tx_path(home: &Path) -> PathBuf {
    home.join("mode-tx.json")
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn systemd_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%"))
}

pub fn desktop_plist(spec: &DesktopSpec) -> String {
    let string = |s: &str| format!("<string>{}</string>", xml(s));
    let mut env = vec![("PATH", spec.path.as_str())];
    if let Some(h) = spec.gonggong_home.as_deref() {
        env.push(("GONGGONG_HOME", h));
    }
    let env_xml: String =
        env.iter().map(|(k, v)| format!("\n\t\t<key>{k}</key>\n\t\t{}", string(v))).collect::<String>();
    let log = string(&spec.home.join("logs/autostart.log").to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{DESKTOP_LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		{exe}
		<string>--autostart</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<false/>
	<key>AbandonProcessGroup</key>
	<true/>
	<key>EnvironmentVariables</key>
	<dict>{env_xml}
	</dict>
	<key>StandardOutPath</key>
	{log}
	<key>StandardErrorPath</key>
	{log}
</dict>
</plist>
"#,
        exe = string(&spec.desktop_exe.to_string_lossy()),
    )
}

pub fn desktop_unit(spec: &DesktopSpec) -> String {
    let mut env = vec![format!("PATH={}", spec.path)];
    if let Some(h) = spec.gonggong_home.as_deref() {
        env.push(format!("GONGGONG_HOME={h}"));
    }
    let env_lines: String = env.iter().map(|e| format!("Environment={}\n", systemd_quote(e))).collect();
    format!(
        "[Unit]\nDescription=Gonggong headless background startup\nAfter=network-online.target\n\n\
         [Service]\nType=oneshot\nRemainAfterExit=yes\nKillMode=process\nExecStart={} --autostart\nRestart=no\n{env_lines}\n[Install]\nWantedBy=default.target\n",
        systemd_quote(&spec.desktop_exe.to_string_lossy())
    )
}

pub fn windows_run_command(spec: &DesktopSpec) -> String {
    format!("\"{}\" --autostart", spec.desktop_exe.display())
}

pub fn autostart_available(spec: &DesktopSpec, run: &dyn Runner) -> bool {
    match spec.platform {
        Platform::Macos | Platform::Windows => true,
        Platform::Linux => run.run("systemctl", &["--user", "show-environment"]).is_ok_and(|o| o.ok),
        Platform::Other => false,
    }
}

pub fn external_service_installed(spec: &DesktopSpec) -> bool {
    match spec.platform {
        Platform::Macos => spec.external_plist_path().exists(),
        Platform::Linux => spec.external_unit_path().exists(),
        Platform::Windows | Platform::Other => false,
    }
}

fn write_atomic(path: &Path, content: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

fn remove_if_exists(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

pub fn write_registration_record(spec: &DesktopSpec, install_id: &str) -> Result<()> {
    let rec = DesktopRegistrationRecord {
        install_id: install_id.to_string(),
        home: spec.home.clone(),
        desktop_exe: spec.desktop_exe.clone(),
        args: vec!["--autostart".into()],
    };
    write_atomic(&registration_record_path(&spec.home), &serde_json::to_vec_pretty(&rec)?)
}

pub fn clear_registration_record(home: &Path) {
    let _ = remove_if_exists(&registration_record_path(home));
}

pub fn read_registration_record(home: &Path) -> Option<DesktopRegistrationRecord> {
    let text = std::fs::read_to_string(registration_record_path(home)).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn apply_headless_autostart(spec: &DesktopSpec, enable: bool, run: &dyn Runner) -> Result<()> {
    match spec.platform {
        Platform::Other => bail!(t!("当前系统不支持登录自动启动")),
        Platform::Macos => {
            let plist_path = spec.desktop_plist_path();
            if enable {
                std::fs::create_dir_all(spec.home.join("logs"))?;
                write_atomic(&plist_path, desktop_plist(spec).as_bytes())?;
                let domain = format!("gui/{}", spec.uid);
                let plist_str = plist_path.to_string_lossy().into_owned();
                let out = run
                    .run("launchctl", &["bootstrap", &domain, &plist_str])
                    .context("launchctl bootstrap")?;
                if !out.ok {
                    let msg = out.stderr.trim();
                    let already = msg.contains("already") || msg.contains("37") || msg.contains("17");
                    if !already {
                        let _ = remove_if_exists(&plist_path);
                        if msg.contains("5") || msg.contains("Input/output error") || msg.contains("not permitted") {
                            bail!(t!(
                                "系统未允许后台登录项注册（{err}），请前往「系统设置 → 通用 → 登录项」允许共工空间后重试",
                                err = msg
                            ));
                        }
                        bail!(t!("注册登录项失败：{err}", err = msg));
                    }
                }
            } else {
                // Only remove the plist so next login won't start; never `bootout` an active daemon!
                remove_if_exists(&plist_path)?;
            }
        }
        Platform::Linux => {
            if enable {
                let ok = run.run("systemctl", &["--user", "show-environment"]).is_ok_and(|o| o.ok);
                if !ok {
                    bail!(t!("未检测到 systemd 用户服务，当前会话可保持后台连接，但登录自启不可用"));
                }
                write_atomic(&spec.desktop_unit_path(), desktop_unit(spec).as_bytes())?;
                let reload = run.run("systemctl", &["--user", "daemon-reload"]).context("systemctl daemon-reload")?;
                if !reload.ok {
                    bail!(t!("注册登录项失败：{err}", err = reload.stderr.trim()));
                }
                let en = run.run("systemctl", &["--user", "enable", DESKTOP_UNIT]).context("systemctl enable")?;
                if !en.ok {
                    let _ = remove_if_exists(&spec.desktop_unit_path());
                    bail!(t!("注册登录项失败：{err}", err = en.stderr.trim()));
                }
            } else {
                if run.run("systemctl", &["--user", "show-environment"]).is_ok_and(|o| o.ok) {
                    let _ = run.run("systemctl", &["--user", "disable", DESKTOP_UNIT]);
                    remove_if_exists(&spec.desktop_unit_path())?;
                    let _ = run.run("systemctl", &["--user", "daemon-reload"]);
                } else {
                    remove_if_exists(&spec.desktop_unit_path())?;
                }
            }
        }
        Platform::Windows => {
            let cmd = windows_run_command(spec);
            #[cfg(windows)]
            {
                let _ = run;
                win_reg::set_run_value(WINDOWS_RUN_VALUE, enable.then_some(cmd.as_str()))?;
            }
            #[cfg(not(windows))]
            {
                let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
                if enable {
                    let out = run
                        .run("reg", &["add", key, "/v", WINDOWS_RUN_VALUE, "/t", "REG_SZ", "/d", &cmd, "/f"])
                        .context("reg add")?;
                    if !out.ok {
                        bail!(t!("注册登录项失败：{err}", err = out.stderr.trim()));
                    }
                } else {
                    let _ = run.run("reg", &["delete", key, "/v", WINDOWS_RUN_VALUE, "/f"]);
                }
            }
        }
    }
    if !enable {
        clear_registration_record(&spec.home);
    }
    Ok(())
}

#[cfg(windows)]
mod win_reg {
    use anyhow::{Result, bail};
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    const HKEY_CURRENT_USER: *mut c_void = -2147483647isize as *mut c_void;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const ERROR_FILE_NOT_FOUND: u32 = 2;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegCreateKeyExW(
            hkey: *mut c_void,
            lp_sub_key: *const u16,
            reserved: u32,
            lp_class: *mut u16,
            dw_options: u32,
            sam_desired: u32,
            lp_security_attributes: *mut c_void,
            phk_result: *mut *mut c_void,
            lpdw_disposition: *mut u32,
        ) -> u32;
        fn RegSetValueExW(
            hkey: *mut c_void,
            lp_value_name: *const u16,
            reserved: u32,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> u32;
        fn RegDeleteValueW(hkey: *mut c_void, lp_value_name: *const u16) -> u32;
        fn RegCloseKey(hkey: *mut c_void) -> u32;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn set_run_value(name: &str, value: Option<&str>) -> Result<()> {
        let subkey = wide(r"Software\Microsoft\Windows\CurrentVersion\Run");
        let val_name = wide(name);
        let mut hkey: *mut c_void = std::ptr::null_mut();
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null_mut(),
                0,
                KEY_SET_VALUE,
                std::ptr::null_mut(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if rc != 0 {
            bail!("RegCreateKeyExW failed with {rc}");
        }
        let res = match value {
            Some(cmd) => {
                let data = wide(cmd);
                let rc = unsafe {
                    RegSetValueExW(
                        hkey,
                        val_name.as_ptr(),
                        0,
                        REG_SZ,
                        data.as_ptr().cast(),
                        (data.len() * 2) as u32,
                    )
                };
                if rc != 0 {
                    Err(anyhow::anyhow!("RegSetValueExW failed with {rc}"))
                } else {
                    Ok(())
                }
            }
            None => {
                let rc = unsafe { RegDeleteValueW(hkey, val_name.as_ptr()) };
                if rc != 0 && rc != ERROR_FILE_NOT_FOUND {
                    Err(anyhow::anyhow!("RegDeleteValueW failed with {rc}"))
                } else {
                    Ok(())
                }
            }
        };
        unsafe { RegCloseKey(hkey) };
        res
    }
}

fn write_mode_tx(home: &Path, tx: &ModeTx) -> Result<()> {
    write_atomic(&mode_tx_path(home), &serde_json::to_vec_pretty(tx)?)
}

fn clear_mode_tx(home: &Path) {
    let _ = remove_if_exists(&mode_tx_path(home));
}

pub fn reconcile_pending_mode_tx(spec: &DesktopSpec, run: &dyn Runner) -> Result<()> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let path = mode_tx_path(&spec.home);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    let Ok(tx) = serde_json::from_str::<ModeTx>(&text) else {
        clear_mode_tx(&spec.home);
        return Ok(());
    };
    let settings = Settings::load(&spec.home)?;
    match tx.stage {
        TxStage::Committed => {
            clear_mode_tx(&spec.home);
        }
        TxStage::Pending | TxStage::OsApplied => {
            // Restore OS login item to match committed settings.json truth.
            let should_enable = settings.effective_auto_connect() && !external_service_installed(spec);
            let _ = apply_headless_autostart(spec, should_enable, run);
            clear_mode_tx(&spec.home);
        }
    }
    Ok(())
}

fn install_id_for(spec: &DesktopSpec, settings: &Settings) -> String {
    if let Some(id) = &settings.install_id {
        return id.clone();
    }
    let path = spec.home.join("install-id");
    if let Ok(s) = std::fs::read_to_string(&path)
        && !s.trim().is_empty()
    {
        return s.trim().to_string();
    }
    let id = uuid::Uuid::new_v4().to_string();
    let _ = write_atomic(&path, id.as_bytes());
    id
}

pub fn migrate_or_apply_on_startup(
    spec: &DesktopSpec,
    bound: bool,
    legacy: &dyn LegacyAutostart,
    run: &dyn Runner,
) -> Result<MigrationOutcome> {
    let _ = reconcile_pending_mode_tx(spec, run);
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let mut settings = Settings::load(&spec.home)?;
    let ext = external_service_installed(spec);
    if !bound {
        return Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: ext });
    }
    let id = install_id_for(spec, &settings);
    if settings.install_id.is_none() {
        settings.install_id = Some(id.clone());
    }

    if settings.autostart_migration_version >= 1 {
        if settings.effective_auto_connect() && !ext && !is_registered(spec) {
            if let Err(e) = apply_headless_autostart(spec, true, run) {
                return Ok(MigrationOutcome {
                    settings,
                    registration_error: Some(format!("{e:#}")),
                    external_service_detected: ext,
                });
            }
            let _ = write_registration_record(spec, &id);
        }
        settings.save(&spec.home)?;
        return Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: ext });
    }

    match legacy.probe() {
        LegacyProbe::Enabled => {
            settings.keep_alive_on_quit = true;
            settings.auto_connect_at_login = Some(true);
            settings.autostart_pending_verify = false;
            if ext {
                settings.autostart_migration_version = 1;
                settings.save(&spec.home)?;
                return Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: true });
            }
            let backup_dir = spec.home.join("backups/autostart");
            let backup = legacy.backup(&backup_dir)?;
            match apply_headless_autostart(spec, true, run) {
                Ok(()) => {
                    if let Err(e) = legacy.disable() {
                        let _ = apply_headless_autostart(spec, false, run);
                        let _ = legacy.restore(backup.as_deref());
                        settings.save(&spec.home)?;
                        return Ok(MigrationOutcome {
                            settings,
                            registration_error: Some(format!("{e:#}")),
                            external_service_detected: false,
                        });
                    }
                    let _ = write_registration_record(spec, &id);
                    settings.autostart_migration_version = 1;
                    settings.save(&spec.home)?;
                    Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: false })
                }
                Err(e) => {
                    let _ = legacy.restore(backup.as_deref());
                    settings.save(&spec.home)?;
                    Ok(MigrationOutcome {
                        settings,
                        registration_error: Some(format!("{e:#}")),
                        external_service_detected: false,
                    })
                }
            }
        }
        LegacyProbe::Disabled => {
            settings.keep_alive_on_quit = true;
            settings.auto_connect_at_login = Some(false);
            settings.autostart_pending_verify = false;
            settings.autostart_migration_version = 1;
            settings.save(&spec.home)?;
            Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: ext })
        }
        LegacyProbe::ReadFailed => {
            settings.keep_alive_on_quit = true;
            settings.auto_connect_at_login = Some(false);
            settings.autostart_pending_verify = true;
            settings.autostart_migration_version = 0;
            settings.save(&spec.home)?;
            Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: ext })
        }
    }
}

pub fn apply_after_first_bind(
    spec: &DesktopSpec,
    legacy: &dyn LegacyAutostart,
    run: &dyn Runner,
) -> Result<MigrationOutcome> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let mut settings = Settings::load(&spec.home)?;
    let ext = external_service_installed(spec);
    let id = install_id_for(spec, &settings);
    if settings.install_id.is_none() {
        settings.install_id = Some(id.clone());
    }

    if settings.autostart_migration_version >= 1 || settings.auto_connect_at_login.is_some() {
        settings.save(&spec.home)?;
        return Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: ext });
    }

    // Fresh install first bind: enable both keep-alive and headless auto-connect unless an external service exists.
    settings.keep_alive_on_quit = true;
    settings.auto_connect_at_login = Some(true);
    settings.autostart_pending_verify = false;
    if ext {
        settings.autostart_migration_version = 1;
        settings.save(&spec.home)?;
        return Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: true });
    }
    let backup = if legacy.probe() == LegacyProbe::Enabled {
        legacy.backup(&spec.home.join("backups/autostart")).ok().flatten()
    } else {
        None
    };
    match apply_headless_autostart(spec, true, run) {
        Ok(()) => {
            if legacy.probe() == LegacyProbe::Enabled {
                let _ = legacy.disable();
            }
            let _ = write_registration_record(spec, &id);
            settings.autostart_migration_version = 1;
            settings.save(&spec.home)?;
            Ok(MigrationOutcome { settings, registration_error: None, external_service_detected: false })
        }
        Err(e) => {
            let _ = legacy.restore(backup.as_deref());
            settings.autostart_migration_version = 1;
            settings.save(&spec.home)?;
            Ok(MigrationOutcome {
                settings,
                registration_error: Some(format!("{e:#}")),
                external_service_detected: false,
            })
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreparedModeSwitch {
    pub tx: ModeTx,
    pub install_id: String,
    pub registration_error: Option<String>,
    pub external_service_detected: bool,
    pub settings: Settings,
}

pub fn prepare_mode_switch(
    spec: &DesktopSpec,
    keep_alive: bool,
    auto_connect: Option<bool>,
    run: &dyn Runner,
) -> Result<PreparedModeSwitch> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let settings = Settings::load(&spec.home)?;
    if external_service_installed(spec) {
        return Ok(PreparedModeSwitch {
            tx: ModeTx {
                prev_keep_alive: settings.keep_alive_on_quit,
                prev_auto_connect: settings.auto_connect_at_login,
                target_keep_alive: keep_alive,
                target_auto_connect: auto_connect.or(settings.auto_connect_at_login),
                stage: TxStage::Pending,
            },
            install_id: install_id_for(spec, &settings),
            registration_error: None,
            external_service_detected: true,
            settings,
        });
    }
    let id = install_id_for(spec, &settings);
    let prev_keep = settings.keep_alive_on_quit;
    let prev_auto = settings.auto_connect_at_login;
    let next_auto = auto_connect.or(prev_auto);
    let mut tx = ModeTx {
        prev_keep_alive: prev_keep,
        prev_auto_connect: prev_auto,
        target_keep_alive: keep_alive,
        target_auto_connect: next_auto,
        stage: TxStage::Pending,
    };
    write_mode_tx(&spec.home, &tx)?;

    let desired_os = keep_alive && next_auto.unwrap_or(false);
    let prev_os = prev_keep && prev_auto.unwrap_or(false);
    let registration_error = match apply_headless_autostart(spec, desired_os, run) {
        Ok(()) => {
            tx.stage = TxStage::OsApplied;
            write_mode_tx(&spec.home, &tx)?;
            None
        }
        Err(e) => {
            let _ = apply_headless_autostart(spec, prev_os, run);
            Some(format!("{e:#}"))
        }
    };
    Ok(PreparedModeSwitch {
        tx,
        install_id: id,
        registration_error,
        external_service_detected: false,
        settings,
    })
}

pub fn commit_mode_switch(spec: &DesktopSpec, prep: &PreparedModeSwitch) -> Result<MigrationOutcome> {
    if prep.external_service_detected {
        return Ok(MigrationOutcome {
            settings: prep.settings.clone(),
            registration_error: None,
            external_service_detected: true,
        });
    }
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let mut settings = Settings::load(&spec.home)?;
    if settings.install_id.is_none() {
        settings.install_id = Some(prep.install_id.clone());
    }
    settings.keep_alive_on_quit = prep.tx.target_keep_alive;
    settings.auto_connect_at_login = prep.tx.target_auto_connect;
    settings.autostart_pending_verify = false;
    settings.autostart_migration_version = settings.autostart_migration_version.max(1);
    settings.save(&spec.home)?;
    if prep.tx.target_keep_alive && prep.tx.target_auto_connect.unwrap_or(false) && prep.registration_error.is_none() {
        let _ = write_registration_record(spec, &prep.install_id);
    }
    clear_mode_tx(&spec.home);
    Ok(MigrationOutcome {
        settings,
        registration_error: prep.registration_error.clone(),
        external_service_detected: false,
    })
}

pub fn rollback_mode_switch(spec: &DesktopSpec, tx: &ModeTx, run: &dyn Runner) -> Result<Settings> {
    let _lock = file_lock(&spec.home, "settings.lock")?;
    let prev_os = tx.prev_keep_alive && tx.prev_auto_connect.unwrap_or(false);
    apply_headless_autostart(spec, prev_os, run)?;
    let mut settings = Settings::load(&spec.home)?;
    settings.keep_alive_on_quit = tx.prev_keep_alive;
    settings.auto_connect_at_login = tx.prev_auto_connect;
    settings.save(&spec.home)?;
    clear_mode_tx(&spec.home);
    Ok(settings)
}

pub fn set_keep_alive_and_autostart(
    spec: &DesktopSpec,
    keep_alive: bool,
    auto_connect: Option<bool>,
    run: &dyn Runner,
) -> Result<MigrationOutcome> {
    let prep = prepare_mode_switch(spec, keep_alive, auto_connect, run)?;
    commit_mode_switch(spec, &prep)
}

pub fn rollback_mode_change(
    spec: &DesktopSpec,
    prev_keep_alive: bool,
    prev_auto_connect: Option<bool>,
    run: &dyn Runner,
) -> Result<Settings> {
    rollback_mode_switch(
        spec,
        &ModeTx {
            prev_keep_alive,
            prev_auto_connect,
            target_keep_alive: prev_keep_alive,
            target_auto_connect: prev_auto_connect,
            stage: TxStage::OsApplied,
        },
        run,
    )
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

fn is_registered(spec: &DesktopSpec) -> bool {
    match spec.platform {
        Platform::Macos => spec.desktop_plist_path().exists(),
        Platform::Linux => spec.desktop_unit_path().exists(),
        Platform::Windows => registration_record_path(&spec.home).exists(),
        Platform::Other => false,
    }
}

#[cfg(test)]
#[path = "desktop_autostart/tests.rs"]
mod tests;
