use super::*;
use crate::autostart::{Output, Runner};
use std::cell::RefCell;

#[derive(Default)]
struct FakeRunner {
    calls: RefCell<Vec<String>>,
    fail_once_prefix: RefCell<Option<(String, String)>>,
    fail_prefix: RefCell<Option<(String, String)>>,
    fail_contains: RefCell<Option<(String, String)>>,
    linux_active_state: RefCell<Option<&'static str>>,
}

impl Runner for FakeRunner {
    fn run(&self, program: &str, args: &[&str]) -> std::io::Result<Output> {
        let line = format!("{program} {}", args.join(" "));
        self.calls.borrow_mut().push(line.clone());
        if self
            .fail_once_prefix
            .borrow()
            .as_ref()
            .is_some_and(|(prefix, _)| line.starts_with(prefix))
        {
            let (_, err) = self.fail_once_prefix.borrow_mut().take().unwrap();
            return Ok(Output { ok: false, stdout: String::new(), stderr: err });
        }
        if let Some((ref prefix, ref err)) = *self.fail_prefix.borrow()
            && line.starts_with(prefix)
        {
            return Ok(Output { ok: false, stdout: String::new(), stderr: err.clone() });
        }
        if let Some((ref needle, ref err)) = *self.fail_contains.borrow()
            && line.contains(needle)
        {
            return Ok(Output { ok: false, stdout: String::new(), stderr: err.clone() });
        }
        if line.starts_with("systemctl --user show --property=LoadState,ActiveState") {
            let active = self.linux_active_state.borrow().unwrap_or("active");
            return Ok(Output {
                ok: true,
                stdout: format!("LoadState=loaded\nActiveState={active}\n"),
                stderr: String::new(),
            });
        }
        Ok(Output { ok: true, stdout: String::new(), stderr: String::new() })
    }
}

struct FakeLegacy {
    probe: LegacyProbe,
    disabled: RefCell<bool>,
    restored: RefCell<bool>,
}

impl LegacyAutostart for FakeLegacy {
    fn probe(&self) -> LegacyProbe {
        self.probe
    }
    fn backup(&self, dir: &Path) -> Result<Option<PathBuf>> {
        std::fs::create_dir_all(dir)?;
        let p = dir.join("legacy.bak");
        std::fs::write(&p, "backup")?;
        Ok(Some(p))
    }
    fn disable(&self) -> Result<()> {
        *self.disabled.borrow_mut() = true;
        Ok(())
    }
    fn restore(&self, _backup: Option<&Path>) -> Result<()> {
        *self.restored.borrow_mut() = true;
        Ok(())
    }
}

fn spec(platform: Platform, root: &Path) -> DesktopSpec {
    DesktopSpec {
        platform,
        home: root.join("gg"),
        user_home: root.join("user"),
        desktop_exe: PathBuf::from("/Applications/Gonggong.app/Contents/MacOS/Gonggong"),
        path: "/usr/local/bin:/usr/bin:/bin".into(),
        gonggong_home: None,
        uid: 501,
    }
}

#[test]
fn macos_plist_uses_abandon_process_group_and_no_keep_alive_or_bootout_on_disable() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let p = desktop_plist(&s);
    assert!(p.contains("<string>com.gonggong.desktop.daemon</string>"));
    assert!(p.contains("<string>--autostart</string>"));
    assert!(p.contains("<key>RunAtLoad</key>\n\t<true/>"));
    assert!(p.contains("<key>KeepAlive</key>\n\t<false/>"));
    assert!(p.contains("<key>AbandonProcessGroup</key>\n\t<true/>"));

    let fake = FakeRunner::default();
    apply_headless_autostart(&s, true, &fake).unwrap();
    let plist_file = s.user_home.join("Library/LaunchAgents").join(format!("{DESKTOP_LABEL}.plist"));
    assert!(plist_file.is_file());

    fake.calls.borrow_mut().clear();
    apply_headless_autostart(&s, false, &fake).unwrap();
    assert!(!plist_file.exists());
    assert!(!fake.calls.borrow().iter().any(|c| c.contains("bootout")), "disable must not bootout active job");
}

#[test]
fn linux_unit_enables_and_disables_without_now_or_restart() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Linux, dir.path());
    let u = desktop_unit(&s);
    assert!(u.contains("--autostart"));
    assert!(u.contains("Restart=no"));

    let fake = FakeRunner::default();
    apply_headless_autostart(&s, true, &fake).unwrap();
    assert!(!fake.calls.borrow().iter().any(|c| c.contains("--now") || c.contains("restart")));

    fake.calls.borrow_mut().clear();
    apply_headless_autostart(&s, false, &fake).unwrap();
    assert!(!fake.calls.borrow().iter().any(|c| c.contains("--now") || c.contains("stop")));
}

#[test]
fn windows_run_command_quotes_exe_with_autostart_flag() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = spec(Platform::Windows, dir.path());
    s.desktop_exe = PathBuf::from(r"C:\Program Files\Gonggong\gonggong.exe");
    assert_eq!(windows_run_command(&s), "\"C:\\Program Files\\Gonggong\\gonggong.exe\" --autostart");
}

#[test]
fn migration_handles_fresh_legacy_enabled_legacy_disabled_read_failed_and_idempotence() {
    let dir1 = tempfile::tempdir().unwrap();
    let s1 = spec(Platform::Macos, dir1.path());
    let leg1 = FakeLegacy { probe: LegacyProbe::Disabled, disabled: RefCell::new(false), restored: RefCell::new(false) };
    let r1 = FakeRunner::default();
    let out1 = apply_after_first_bind(&s1, &leg1, &r1).unwrap();
    assert!(out1.settings.keep_alive_on_quit);
    assert_eq!(out1.settings.auto_connect_at_login, Some(true));
    assert!(out1.settings.autostart_migration_version >= 1);

    let dir2 = tempfile::tempdir().unwrap();
    let s2 = spec(Platform::Macos, dir2.path());
    let leg2 = FakeLegacy { probe: LegacyProbe::Enabled, disabled: RefCell::new(false), restored: RefCell::new(false) };
    let out2 = migrate_or_apply_on_startup(&s2, true, &leg2, &r1).unwrap();
    assert_eq!(out2.settings.auto_connect_at_login, Some(true));
    assert!(*leg2.disabled.borrow());

    let dir3 = tempfile::tempdir().unwrap();
    let s3 = spec(Platform::Macos, dir3.path());
    let leg3 = FakeLegacy { probe: LegacyProbe::Disabled, disabled: RefCell::new(false), restored: RefCell::new(false) };
    let out3 = migrate_or_apply_on_startup(&s3, true, &leg3, &r1).unwrap();
    assert_eq!(out3.settings.auto_connect_at_login, Some(false));
    assert!(out3.settings.autostart_migration_version >= 1);

    let dir4 = tempfile::tempdir().unwrap();
    let s4 = spec(Platform::Macos, dir4.path());
    let leg4 = FakeLegacy { probe: LegacyProbe::ReadFailed, disabled: RefCell::new(false), restored: RefCell::new(false) };
    let out4 = migrate_or_apply_on_startup(&s4, true, &leg4, &r1).unwrap();
    assert!(out4.settings.autostart_pending_verify);
    assert_eq!(out4.settings.auto_connect_at_login, Some(false));
    assert_eq!(out4.settings.autostart_migration_version, 0);

    let out5 = apply_after_first_bind(&s3, &leg3, &r1).unwrap();
    assert_eq!(out5.settings.auto_connect_at_login, Some(false));
}

#[test]
fn os_rejection_rolls_back_legacy_and_keeps_master_keep_alive_enabled() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let leg = FakeLegacy { probe: LegacyProbe::Enabled, disabled: RefCell::new(false), restored: RefCell::new(false) };
    let r = FakeRunner::default();
    *r.fail_prefix.borrow_mut() = Some(("launchctl bootstrap".into(), "Bootstrap failed: 5: Input/output error".into()));

    let out = migrate_or_apply_on_startup(&s, true, &leg, &r).unwrap();
    assert!(out.registration_error.is_some());
    assert!(out.settings.keep_alive_on_quit, "OS login-item failure must not disable keep-alive");
    assert!(!*leg.disabled.borrow() || *leg.restored.borrow(), "legacy must not remain stripped when replacement fails");
}

#[test]
fn external_gg_service_blocks_desktop_autostart_overwrite_and_supports_explicit_adoption() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let ext_plist = s.user_home.join("Library/LaunchAgents/com.gonggong.daemon.plist");
    std::fs::create_dir_all(ext_plist.parent().unwrap()).unwrap();
    std::fs::write(&ext_plist, "<plist>external</plist>").unwrap();
    assert!(external_service_installed(&s));

    let r = FakeRunner::default();
    let out = set_keep_alive_and_autostart(&s, true, Some(true), &r).unwrap();
    assert!(out.external_service_detected);
    assert!(r.calls.borrow().is_empty(), "must not overwrite external service");

    let adopted = adopt_external_service(&s, &r).unwrap();
    assert!(!adopted.external_service_detected);
    assert!(adopted.settings.effective_auto_connect());
    assert!(s.home.join("backups/external-service/com.gonggong.daemon.plist").is_file());
    assert!(!ext_file_exists(&ext_plist));
    assert!(s.desktop_plist_path().is_file());
}

fn ext_file_exists(p: &Path) -> bool {
    p.exists()
}

#[test]
fn mode_tx_reconciles_incomplete_switch_and_rollback_restores_previous_registration() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let r = FakeRunner::default();

    let on = set_keep_alive_and_autostart(&s, true, Some(true), &r).unwrap();
    assert!(on.settings.effective_auto_connect());
    assert!(s.desktop_plist_path().is_file());
    assert!(!mode_tx_path(&s.home).exists());

    // Simulate crash after OS removal before settings.json commit.
    apply_headless_autostart(&s, false, &r).unwrap();
    write_mode_tx(
        &s.home,
        &ModeTx {
            prev_keep_alive: true,
            prev_auto_connect: Some(true),
            target_keep_alive: false,
            target_auto_connect: Some(true),
            update_keep_alive: true,
            update_auto_connect: false,
            stage: TxStage::OsApplied,
        },
    )
    .unwrap();
    reconcile_pending_mode_tx(&s, &r).unwrap();
    assert!(s.desktop_plist_path().is_file(), "reconciliation must restore plist matching committed settings");
    assert!(!mode_tx_path(&s.home).exists());

    // Simulate IPC rollback after turning master OFF.
    let off = set_keep_alive_and_autostart(&s, false, None, &r).unwrap();
    assert!(!off.settings.keep_alive_on_quit);
    assert_eq!(off.settings.auto_connect_at_login, Some(true));
    assert!(!s.desktop_plist_path().exists());

    let restored = rollback_mode_change(&s, true, Some(true), &r).unwrap();
    assert!(restored.keep_alive_on_quit);
    assert!(s.desktop_plist_path().is_file());
}

#[test]
fn failed_autostart_when_enabling_keep_alive_persists_keep_alive_setting() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let r = FakeRunner::default();
    let initial = set_keep_alive_and_autostart(&s, false, Some(true), &r).unwrap();
    assert!(!initial.settings.keep_alive_on_quit);
    assert_eq!(initial.settings.auto_connect_at_login, Some(true));

    *r.fail_prefix.borrow_mut() = Some(("launchctl bootstrap".into(), "denied".into()));
    let out = set_keep_alive_and_autostart(&s, true, None, &r).unwrap();
    assert!(out.registration_error.is_some());
    assert!(out.settings.keep_alive_on_quit);
    assert!(
        Settings::load(&s.home).unwrap().keep_alive_on_quit,
        "keep_alive_on_quit change must persist on disk even when OS login-item registration fails"
    );
}

#[test]
fn linux_desktop_unit_preserves_forked_supervisor_process() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Linux, dir.path());
    let u = desktop_unit(&s);
    assert!(u.contains("RemainAfterExit=yes"), "unit must keep active state across helper exit:\n{u}");
    assert!(u.contains("KillMode=process"), "unit must not kill spawned supervisor cgroup:\n{u}");
}

#[test]
fn adopt_external_service_aborts_on_backup_failure_and_restores_os_service_on_failure() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let ext_plist = s.external_plist_path();
    std::fs::create_dir_all(ext_plist.parent().unwrap()).unwrap();
    std::fs::write(&ext_plist, "<plist>external</plist>").unwrap();

    // Case A: external backup target fails (unwritable backup destination) -> must abort BEFORE uninstalling external service.
    let backup_dest = s.home.join("backups/external-service").join(ext_plist.file_name().unwrap());
    std::fs::create_dir_all(&backup_dest).unwrap(); // directory at file destination makes fs::copy fail
    let r = FakeRunner::default();
    assert!(
        adopt_external_service(&s, &r).is_err(),
        "adoption must fail closed when backing up external service definition fails"
    );
    assert!(ext_plist.is_file(), "external plist must remain untouched when backup fails");
    assert!(r.calls.borrow().is_empty(), "must not run launchctl bootout when backup fails");

    // Case B: OS registration of desktop autostart fails AFTER uninstall -> restore file AND re-register external service!
    std::fs::remove_dir_all(s.home.join("backups/external-service")).unwrap();
    *r.fail_contains.borrow_mut() = Some((DESKTOP_LABEL.into(), "Bootstrap failed: denied".into()));
    assert!(adopt_external_service(&s, &r).is_err());
    assert_eq!(std::fs::read_to_string(&ext_plist).unwrap(), "<plist>external</plist>");
    assert!(
        r.calls
            .borrow()
            .iter()
            .any(|c| c.contains("launchctl bootstrap") && c.contains("com.gonggong.daemon.plist")),
        "rollback must re-register external OS service via launchctl bootstrap, calls: {:?}",
        *r.calls.borrow()
    );
}

#[test]
fn two_phase_mode_switch_keeps_tx_until_committed_and_preserves_concurrent_settings() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let r = FakeRunner::default();
    let init = set_keep_alive_and_autostart(&s, true, Some(true), &r).unwrap();
    assert!(init.settings.keep_alive_on_quit);
    assert!(s.desktop_plist_path().is_file());

    // Prepare switching to Companion (keep_alive = false) -> tx persisted, OS removed, settings.json STILL keep_alive=true!
    let prep = prepare_mode_switch(&s, false, None, &r).unwrap();
    assert!(mode_tx_path(&s.home).is_file(), "mode-tx.json must remain pending until IPC commit");
    assert!(Settings::load(&s.home).unwrap().keep_alive_on_quit, "settings.json must NOT be saved before commit");
    assert!(!s.desktop_plist_path().exists());

    // Simulate concurrent user edit (env) while IPC is in flight.
    Settings::update(&s.home, |st| {
        st.env.insert("CONCURRENT_KEY".into(), "kept".into());
        Ok(())
    })
    .unwrap();

    // Commit preserves concurrent env edit and removes mode-tx.json.
    let committed = commit_mode_switch(&s, &prep).unwrap();
    assert!(!committed.settings.keep_alive_on_quit);
    assert_eq!(committed.settings.env.get("CONCURRENT_KEY").map(String::as_str), Some("kept"));
    assert!(!mode_tx_path(&s.home).exists());

    // Rollback after another concurrent edit preserves concurrent edit too!
    let prep2 = prepare_mode_switch(&s, true, None, &r).unwrap();
    assert!(s.desktop_plist_path().is_file());
    Settings::update(&s.home, |st| {
        st.env.insert("SECOND_EDIT".into(), "preserved".into());
        Ok(())
    })
    .unwrap();
    let rolled_back = rollback_mode_switch(&s, &prep2.tx, &r).unwrap();
    assert!(!rolled_back.keep_alive_on_quit);
    assert_eq!(rolled_back.env.get("SECOND_EDIT").map(String::as_str), Some("preserved"));
    assert!(!s.desktop_plist_path().exists());
    assert!(!mode_tx_path(&s.home).exists());
}

#[test]
fn adopt_external_service_aborts_when_service_status_query_fails() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let ext_plist = s.external_plist_path();
    std::fs::create_dir_all(ext_plist.parent().unwrap()).unwrap();
    std::fs::write(&ext_plist, "<plist>external</plist>").unwrap();

    let r = FakeRunner::default();
    *r.fail_prefix.borrow_mut() = Some(("launchctl print".into(), "Could not find domain".into()));
    assert!(
        adopt_external_service(&s, &r).is_err(),
        "adoption must abort when external OS service query fails"
    );
    assert!(ext_plist.is_file(), "external plist must remain untouched");
    assert!(
        !r.calls.borrow().iter().any(|c| c.contains("bootout")),
        "must not uninstall external service when status query fails: {:?}",
        *r.calls.borrow()
    );
}

#[test]
fn sub_option_commit_preserves_concurrent_keep_alive_master_setting() {
    let dir = tempfile::tempdir().unwrap();
    let s = spec(Platform::Macos, dir.path());
    let r = FakeRunner::default();
    set_keep_alive_and_autostart(&s, true, Some(false), &r).unwrap();

    let prep = prepare_mode_switch_fields(&s, None, Some(true), &r).unwrap();
    // Simulate a master toggle setting keep_alive_on_quit = false concurrently.
    Settings::update(&s.home, |st| {
        st.keep_alive_on_quit = false;
        Ok(())
    })
    .unwrap();

    let outcome = commit_mode_switch(&s, &prep).unwrap();
    assert!(!outcome.settings.keep_alive_on_quit, "auto_connect commit must NOT clobber keep_alive_on_quit");
    assert_eq!(outcome.settings.auto_connect_at_login, Some(true));
}

#[test]
fn adopt_external_service_checks_uninstall_commands_and_rolls_back_on_settings_load_error() {
    // Case A: macOS launchctl bootout failure -> abort BEFORE removing external plist!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Macos, dir.path());
        std::fs::create_dir_all(s.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_plist_path(), "<plist>external</plist>").unwrap();

        let r = FakeRunner::default();
        *r.fail_prefix.borrow_mut() = Some(("launchctl bootout".into(), "Operation not permitted".into()));
        assert!(adopt_external_service(&s, &r).is_err(), "bootout failure must fail adoption");
        assert!(s.external_plist_path().is_file(), "external plist must remain on disk when bootout fails");
    }

    // Case B: Linux systemctl disable --now failure -> abort BEFORE removing external unit!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Linux, dir.path());
        std::fs::create_dir_all(s.external_unit_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_unit_path(), "[Service]\n").unwrap();

        let r = FakeRunner::default();
        *r.fail_prefix.borrow_mut() = Some(("systemctl --user disable --now".into(), "Permission denied".into()));
        assert!(adopt_external_service(&s, &r).is_err(), "systemctl disable --now failure must fail adoption");
        assert!(s.external_unit_path().is_file(), "external unit must remain on disk when disable --now fails");
    }

    // Case C1: Linux disable --now succeeds, initial daemon-reload fails -> must restore unit AND re-enable/start + verify active!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Linux, dir.path());
        std::fs::create_dir_all(s.external_unit_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_unit_path(), "[Service]\n").unwrap();

        let r = FakeRunner::default();
        *r.fail_once_prefix.borrow_mut() = Some(("systemctl --user daemon-reload".into(), "bus offline".into()));
        assert!(adopt_external_service(&s, &r).is_err(), "systemctl daemon-reload failure must fail adoption");
        assert_eq!(
            std::fs::read_to_string(&s.external_unit_path()).unwrap(),
            "[Service]\n",
            "external unit must be restored on disk if daemon-reload fails"
        );
        let calls = r.calls.borrow();
        let enable_idx = calls
            .iter()
            .position(|c| c == "systemctl --user enable --now gonggong.service")
            .expect("rollback MUST re-enable and restart disabled Linux service after daemon-reload failure");
        assert!(
            calls[..enable_idx].iter().filter(|c| *c == "systemctl --user daemon-reload").count() >= 2,
            "rollback must run daemon-reload after failed uninstall reload and before enable --now: {calls:?}"
        );
        assert!(
            calls[enable_idx..]
                .iter()
                .any(|c| c.starts_with("systemctl --user show --property=LoadState,ActiveState")),
            "rollback must re-verify active systemd state after enable --now: {calls:?}"
        );
    }

    // Case C2: Persistent daemon-reload failure breaks rollback too -> surface combined rollback error!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Linux, dir.path());
        std::fs::create_dir_all(s.external_unit_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_unit_path(), "[Service]\n").unwrap();

        let r = FakeRunner::default();
        *r.fail_prefix.borrow_mut() = Some(("systemctl --user daemon-reload".into(), "bus offline".into()));
        let err = adopt_external_service(&s, &r).unwrap_err().to_string();
        assert!(
            err.contains("external service rollback also failed"),
            "persistent rollback daemon-reload error must be surfaced: {err}"
        );
    }

    // Case D: Post-uninstall Settings::load failure -> must NOT bypass external service rollback!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Macos, dir.path());
        std::fs::create_dir_all(s.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_plist_path(), "<plist>external</plist>").unwrap();

        let r = FakeRunner::default();
        let prepared = prepare_external_service_adoption(&s, &r).unwrap();
        uninstall_external_os_service(&s, &prepared, true, &r).unwrap();
        assert!(!s.external_plist_path().exists());

        // Corrupt settings.json before complete_external_service_adoption loads Settings.
        std::fs::write(s.home.join("settings.json"), "{corrupt").unwrap();
        assert!(complete_external_service_adoption(&s, &prepared, true, &r).is_err());
        assert_eq!(
            std::fs::read_to_string(&s.external_plist_path()).unwrap(),
            "<plist>external</plist>",
            "settings.json load error MUST roll back external plist"
        );
        assert!(
            r.calls.borrow().iter().any(|c| c.contains("launchctl bootstrap") && c.contains("com.gonggong.daemon.plist")),
            "rollback must re-bootstrap external service: {:?}",
            *r.calls.borrow()
        );
    }

    // Case E: Rollback commands return ok=true, but service remains inactive -> verify_restored_external_service fails closed!
    {
        let dir = tempfile::tempdir().unwrap();
        let s = spec(Platform::Linux, dir.path());
        std::fs::create_dir_all(s.external_unit_path().parent().unwrap()).unwrap();
        std::fs::write(&s.external_unit_path(), "[Service]\n").unwrap();

        let r = FakeRunner::default();
        let prepared = prepare_external_service_adoption(&s, &r).unwrap();
        uninstall_external_os_service(&s, &prepared, true, &r).unwrap();

        *r.linux_active_state.borrow_mut() = Some("inactive");
        let err = restore_prepared_external_service(&s, &prepared, true, &r)
            .expect_err("rollback MUST fail if systemd still reports ActiveState=inactive")
            .to_string();
        assert!(err.contains("not active after rollback"), "{err}");
    }
}
