use super::*;
use gonggong::workspace::{Changes, Entry, EntryState};

fn sample_entry() -> Entry {
    Entry {
        group_id: "g1".into(),
        group_name: Some("支付".into()),
        dm: false,
        bot_id: "b1".into(),
        bot_name: Some("Claude".into()),
        kind: EntryKind::Managed,
        path: PathBuf::from("/tmp/ws/pay/claude"),
        size: Some(2048),
        state: EntryState::Removed,
        last_used_at: None,
        changes: None,
        backing: None,
        cache_key: None,
    }
}

#[test]
fn status_names_the_computer_and_says_how_to_bind() {
    let c = Config {
        server: "https://gg.example".into(),
        token: "t".into(),
        machine_id: "8f2c0d6e-uuid".into(),
        owner_name: "王磊".into(),
        tls_trust: None,
    };
    let bound = status_text(Some(&c), "wl-mbp");
    assert!(bound.contains("电脑 wl-mbp") && bound.contains("电脑主人 王磊"), "{bound}");
    assert!(!bound.contains("8f2c0d6e"), "{bound}");
    let unbound = status_text(None, "wl-mbp");
    assert_eq!(
        unbound,
        "尚未绑定：请在 Web 端「电脑与 Bot → 绑定新电脑」复制接入链接，再执行 gg login '<接入链接>'"
    );
}

#[test]
fn workspace_delete_prints_dirty_status_and_requires_confirmation_or_yes() {
    let entry = sample_entry();
    let items = vec![(&entry, Ok(Some(Changes { uncommitted: 2, unpushed: 1 })))];

    let mut out = Vec::new();
    assert!(confirm_workspace_delete(&items, false, false, &b""[..], &mut out).is_err());
    let printed = String::from_utf8(out).unwrap();
    assert!(printed.contains("/tmp/ws/pay/claude"), "{printed}");
    assert!(printed.contains("有 2 处未提交改动、1 个未推送提交"), "{printed}");

    let mut out = Vec::new();
    assert!(!confirm_workspace_delete(&items, false, true, &b"n\n"[..], &mut out).unwrap());
    assert!(!confirm_workspace_delete(&items, false, true, &b"\n"[..], &mut out).unwrap());
    assert!(confirm_workspace_delete(&items, false, true, &b"y\n"[..], &mut out).unwrap());
    assert!(confirm_workspace_delete(&items, true, false, &b""[..], &mut out).unwrap());
}

#[test]
fn workspaces_delete_parses_without_value_and_with_yes() {
    use clap::Parser;
    let cli = Cli::try_parse_from(["gg", "workspaces", "--delete"]).unwrap();
    assert!(matches!(cli.cmd, Cmd::Workspaces { delete: Some(None), yes: false, .. }));

    let cli_yes = Cli::try_parse_from(["gg", "workspaces", "--delete", "--yes"]).unwrap();
    assert!(matches!(cli_yes.cmd, Cmd::Workspaces { delete: Some(None), yes: true, .. }));

    let cli_yes_first = Cli::try_parse_from(["gg", "workspaces", "--yes", "--delete"]).unwrap();
    assert!(matches!(cli_yes_first.cmd, Cmd::Workspaces { delete: Some(None), yes: true, .. }));

    let cli_empty = Cli::try_parse_from(["gg", "workspaces", "--delete", "", "--yes"]).unwrap();
    assert!(matches!(
        cli_empty.cmd,
        Cmd::Workspaces { delete: Some(Some(ref d)), yes: true, .. } if d.is_empty()
    ));

    let cli_target = Cli::try_parse_from(["gg", "workspaces", "--delete=支付/Claude", "--yes"]).unwrap();
    assert!(matches!(
        cli_target.cmd,
        Cmd::Workspaces { delete: Some(Some(ref d)), yes: true, .. } if d == "支付/Claude"
    ));
}

#[test]
fn select_deletable_handles_bare_and_rejects_empty_and_ambiguous_target() {
    let removed = sample_entry();
    let active = Entry {
        group_id: "g2".into(),
        group_name: Some("研发".into()),
        bot_id: "b2".into(),
        bot_name: Some("Codex".into()),
        path: PathBuf::from("/tmp/ws/rd/codex"),
        size: None,
        state: EntryState::Idle,
        ..sample_entry()
    };
    let entries = vec![removed, active];

    assert_eq!(select_deletable_workspaces(&entries, None).unwrap().len(), 1);
    assert_eq!(select_deletable_workspaces(&entries, Some("支付 × Claude")).unwrap().len(), 1);
    assert_eq!(select_deletable_workspaces(&entries, Some("/tmp/ws/pay/claude")).unwrap().len(), 1);
    assert!(select_deletable_workspaces(&entries, Some("")).is_err());
    assert!(select_deletable_workspaces(&entries, Some("   ")).is_err());
    let bad = select_deletable_workspaces(&entries, Some("支付")).unwrap_err().to_string();
    assert!(bad.contains("gg workspaces --delete") && bad.contains("×"), "{bad}");

    let no_size = Entry { size: None, ..sample_entry() };
    assert_eq!(format_deleted_workspace(&no_size), "已删除 /tmp/ws/pay/claude");
}

#[test]
fn reset_cd_target_rejects_ambiguous_shared_path_and_accepts_unique_ids() {
    let shared = PathBuf::from("/tmp/shared-cd");
    let e1 = Entry {
        group_id: "g1".into(),
        group_name: Some("群A".into()),
        bot_id: "b1".into(),
        bot_name: Some("Claude".into()),
        kind: EntryKind::Cd,
        path: shared.clone(),
        ..sample_entry()
    };
    let e2 = Entry {
        group_id: "g2".into(),
        group_name: Some("群B".into()),
        bot_id: "b2".into(),
        bot_name: Some("Codex".into()),
        kind: EntryKind::Cd,
        path: shared,
        ..sample_entry()
    };
    let entries = vec![e1, e2];

    let err = resolve_reset_cd_target(&entries, "/tmp/shared-cd").unwrap_err().to_string();
    assert!(err.contains("g1/b1") && err.contains("g2/b2"), "{err}");
    assert_eq!(resolve_reset_cd_target(&entries, "g2/b2").unwrap().group_id, "g2");
}

#[test]
fn logout_parses_with_and_without_yes() {
    use clap::Parser;
    let cli = Cli::try_parse_from(["gg", "logout"]).unwrap();
    assert!(matches!(cli.cmd, Cmd::Logout { yes: false }));

    let cli_yes = Cli::try_parse_from(["gg", "logout", "--yes"]).unwrap();
    assert!(matches!(cli_yes.cmd, Cmd::Logout { yes: true }));

    let cli_short = Cli::try_parse_from(["gg", "logout", "-y"]).unwrap();
    assert!(matches!(cli_short.cmd, Cmd::Logout { yes: true }));
}

#[test]
fn logout_requires_confirmation_or_yes() {
    let mut out = Vec::new();
    let err =
        confirm_logout("https://gg.example", "王磊", false, false, &b""[..], &mut out).unwrap_err().to_string();
    assert!(err.contains("--yes"), "{err}");
    assert!(out.is_empty());

    let mut out = Vec::new();
    assert!(confirm_logout("https://gg.example", "王磊", true, false, &b""[..], &mut out).unwrap());
    assert!(out.is_empty());

    let mut out = Vec::new();
    assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"n\n"[..], &mut out).unwrap());
    assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"\n"[..], &mut out).unwrap());
    assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"no\n"[..], &mut out).unwrap());

    let mut out = Vec::new();
    assert!(confirm_logout("https://gg.example", "王磊", false, true, &b"y\n"[..], &mut out).unwrap());
    let prompt = String::from_utf8(out).unwrap();
    assert!(prompt.contains("https://gg.example") && prompt.contains("王磊"), "{prompt}");
    assert!(!prompt.ends_with('\n'), "{prompt}");

    let mut out = Vec::new();
    assert!(confirm_logout("https://gg.example", "王磊", false, true, &b" YES \n"[..], &mut out).unwrap());
}

#[test]
fn gg_run_loads_config_under_bind_and_daemon_lock() {
    let home = tempfile::tempdir().unwrap();
    let cfg = Config {
        server: "https://gg.example".into(),
        token: "mt_run_1".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(home.path()).unwrap();

    // Pending unbind intent matching the saved token must sweep before daemon starts.
    let ws = home.path().join("workspaces/old_ws");
    std::fs::create_dir_all(&ws).unwrap();
    gonggong::supervisor::UnbindIntent::write_for_token(
        home.path(),
        true,
        Some(config::token_hash(&cfg.token)),
    )
    .unwrap();
    assert!(load_locked_run_config(home.path(), DaemonOrigin::CliRun).is_err());
    assert!(!ws.exists());

    // Saving a new binding allows load_locked_run_config to return the active Config and Lock.
    let cfg2 = Config { token: "mt_run_2".into(), ..cfg };
    cfg2.save_to(home.path()).unwrap();
    match load_locked_run_config(home.path(), DaemonOrigin::DesktopManaged).unwrap() {
        LockedRunOutcome::Ready(lock, loaded) => {
            assert_eq!(loaded.token, "mt_run_2");
            assert!(matches!(
                load_locked_run_config(home.path(), DaemonOrigin::DesktopManaged).unwrap(),
                LockedRunOutcome::LockHeld
            ));
            drop(lock);
        }
        LockedRunOutcome::LockHeld => panic!("expected Ready lock"),
    }
}
