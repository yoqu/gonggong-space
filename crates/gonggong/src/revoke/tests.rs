use super::*;
use std::fs;

#[test]
fn wipes_managed_workspaces_and_the_token_but_not_cd_dirs_or_backups() {
    let home = tempfile::tempdir().unwrap();
    let cd = tempfile::tempdir().unwrap();
    let h = home.path();
    let managed = h.join("workspaces/g1/b1/_empty");
    fs::create_dir_all(&managed).unwrap();
    fs::write(managed.join("keep.txt"), "x").unwrap();
    fs::create_dir_all(h.join("workspaces/g2/b1/repo/.git")).unwrap();
    let names = crate::protocol::WorkspaceNames { group: "支付组".into(), bot: "小码".into() };
    let named = crate::layout::assign(h, "g3/b1/r1", &names, "pay-server").unwrap();
    fs::create_dir_all(named.join(".git")).unwrap();
    fs::create_dir_all(h.join("backups/g1")).unwrap();
    fs::write(h.join("backups/g1/old.patch"), "x").unwrap();
    fs::write(h.join("config.json"), "{}").unwrap();
    fs::write(cd.path().join("mine.go"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(cd.path(), h.join("workspaces/cd-link")).unwrap();

    let mut removed = wipe(h);
    removed.sort();
    let mut expected =
        vec![h.join("config.json"), h.join("workspaces/g1"), h.join("workspaces/g2"), h.join("named/支付组")];
    #[cfg(unix)]
    expected.push(h.join("workspaces/cd-link"));
    expected.sort();
    assert_eq!(removed, expected);
    assert!(fs::read_dir(h.join("workspaces")).unwrap().next().is_none());
    assert!(fs::read_dir(h.join("named")).unwrap().next().is_none());
    assert!(crate::layout::read(h).is_empty(), "the record goes too");
    assert!(h.join("backups/g1/old.patch").exists());
    assert!(cd.path().join("mine.go").exists());
}

#[test]
fn a_machine_without_workspaces_or_token_removes_nothing() {
    let home = tempfile::tempdir().unwrap();
    assert!(wipe(home.path()).is_empty());
}

#[test]
fn wipes_local_wt_and_prunes_parent_repo_worktree_registry() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    let repo = root.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    let run = |dir: &Path, args: &[&str]| {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    run(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("README.md"), "hi\n").unwrap();
    run(&repo, &["add", "."]);
    run(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);

    let wt = home.join("local-wt/repo1/wt1");
    fs::create_dir_all(wt.parent().unwrap()).unwrap();
    run(&repo, &["worktree", "add", "-q", "-b", "feat/wt1", &wt.to_string_lossy()]);
    assert!(run(&repo, &["worktree", "list", "--porcelain"]).contains("feat/wt1"));

    wipe(&home);
    assert!(!home.join("local-wt").exists());
    let list_after = run(&repo, &["worktree", "list", "--porcelain"]);
    assert!(!list_after.contains("feat/wt1"), "stale worktree entry left behind:\n{list_after}");
}

#[test]
fn finalize_revocation_preserves_corrupt_config_and_defers_unclean_shutdown() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = h.join("workspaces/g1/b1");
    fs::create_dir_all(&ws).unwrap();
    fs::write(ws.join("keep.txt"), "data").unwrap();

    // Corrupt config.json must fail closed and preserve data.
    fs::write(h.join("config.json"), "{corrupt").unwrap();
    let wiped = finalize_revocation(h, "hash-a", true, "revoked", "https://gg.example", "0.1.0", 1);
    assert!(wiped.is_empty());
    assert!(ws.join("keep.txt").exists());
    assert!(crate::config::LastFatal::load(h).unwrap().is_none());

    // Valid matching config with unclean shutdown removes config and defers wipe via UnbindIntent.
    let cfg = crate::config::Config {
        server: "https://gg.example".into(),
        token: "mt_a".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(h).unwrap();
    let hash_a = crate::config::token_hash(&cfg.token);
    let wiped = finalize_revocation(h, &hash_a, false, "revoked", "https://gg.example", "0.1.0", 2);
    assert!(wiped.is_empty());
    assert!(ws.join("keep.txt").exists(), "unclean shutdown must defer wipe");
    assert!(crate::config::Config::load_from(h).unwrap().is_none(), "credentials must still be cleared");
    assert_eq!(
        crate::supervisor::UnbindIntent::load(h).unwrap().and_then(|i| i.target_token_hash).as_deref(),
        Some(hash_a.as_str())
    );

    // Clean sweep afterwards completes deferred wipe.
    crate::supervisor::UnbindIntent::sweep_if_unbound(h);
    assert!(!ws.join("keep.txt").exists());
    assert!(!crate::supervisor::UnbindIntent::exists(h));
}

#[cfg(unix)]
struct KillGuard(std::process::Child);

#[cfg(unix)]
impl Drop for KillGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn unclean_shutdown_marker_blocks_settle_while_pid_alive_and_clears_after_exit() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    assert!(UncleanShutdown::is_settled_readonly(h));

    UncleanShutdown::record_current_process(h, vec![12345]).unwrap();
    assert!(UncleanShutdown::path(h).is_file());
    assert!(!UncleanShutdown::is_settled_readonly(h), "same PID must not settle");
    UncleanShutdown::clear(h);

    #[cfg(unix)]
    {
        let mut child = KillGuard(
            std::process::Command::new("sleep")
                .arg("30")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap(),
        );
        UncleanShutdown::record_for_pid(h, child.0.id(), vec![]).unwrap();
        assert!(!UncleanShutdown::is_settled_readonly(h), "live recorded PID must block cleanup");
        let _ = child.0.kill();
        let _ = child.0.wait();
        let lock = crate::lock::Lock::acquire(h).unwrap();
        assert!(
            UncleanShutdown::settle_under_lock(h, &lock),
            "dead recorded PID must settle under lock and remove marker"
        );
        assert!(!UncleanShutdown::path(h).exists());
    }
    UncleanShutdown::clear(h);
}

#[cfg(unix)]
#[test]
fn unclean_shutdown_preserves_prior_live_generation_and_blocks_on_write_failure() {
    use std::os::unix::process::CommandExt;

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = h.join("workspaces/g1/b1");
    fs::create_dir_all(&ws).unwrap();
    fs::write(ws.join("keep.txt"), "data").unwrap();

    // Dead gen-1 daemon PID paired with a live session leader SID.
    let mut dead_proc = std::process::Command::new("true").spawn().unwrap();
    let _ = dead_proc.wait();
    let mut sid_cmd = std::process::Command::new("sleep");
    sid_cmd
        .arg("30")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // SAFETY: setsid is async-signal-safe and detaches this test child into its own session id.
    unsafe {
        sid_cmd.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut sid_child = KillGuard(sid_cmd.spawn().unwrap());
    UncleanShutdown::record_for_pid(h, dead_proc.id(), vec![sid_child.0.id()]).unwrap();

    // Gen-2 unclean shutdown records a second PID without clobbering Gen-1's lingering SID!
    let mut gen2_child = KillGuard(
        std::process::Command::new("sleep")
            .arg("30")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    UncleanShutdown::record_for_pid(h, gen2_child.0.id(), vec![]).unwrap();
    let _ = gen2_child.0.kill();
    let _ = gen2_child.0.wait();

    // Side-effect-free polling returns false without deleting marker while Gen-1 SID lives.
    assert!(!UncleanShutdown::is_settled_readonly(h));
    crate::supervisor::UnbindIntent::write(h, true).unwrap();
    crate::supervisor::UnbindIntent::sweep_if_unbound(h);
    assert!(
        ws.join("keep.txt").exists(),
        "prior generation lingering SID must remain protected after newer generation exits"
    );

    let _ = sid_child.0.kill();
    let _ = sid_child.0.wait();
    crate::supervisor::UnbindIntent::sweep_if_unbound(h);
    assert!(!ws.join("keep.txt").exists());

    // Simulated record persistence failure must write poison marker and block finalization/sweep.
    let home2 = tempfile::tempdir().unwrap();
    let h2 = home2.path();
    let ws2 = h2.join("workspaces/g1/b1");
    fs::create_dir_all(&ws2).unwrap();
    fs::write(ws2.join("keep.txt"), "data").unwrap();
    UncleanShutdown::set_fail_next_record_for_test(h2);
    assert!(UncleanShutdown::record_current_process(h2, vec![]).is_err());
    assert!(UncleanShutdown::poison_path(h2).exists());
    assert!(!UncleanShutdown::is_settled_readonly(h2));

    let cfg = crate::config::Config {
        server: "https://gg.example".into(),
        token: "mt_poison".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    };
    cfg.save_to(h2).unwrap();
    let hash = crate::config::token_hash(&cfg.token);
    let wiped = finalize_revocation(h2, &hash, true, "revoked", "https://gg.example", "0.1.0", 3);
    assert!(wiped.is_empty());
    assert!(ws2.join("keep.txt").exists(), "poisoned marker must forbid revocation wipe even when clean_shutdown=true");

    crate::supervisor::UnbindIntent::sweep_if_unbound(h2);
    assert!(ws2.join("keep.txt").exists(), "poisoned marker must block sweep_if_unbound");

    // Directory obstruction at unclean-shutdown.json must also poison and fail closed.
    let home3 = tempfile::tempdir().unwrap();
    let h3 = home3.path();
    let ws3 = h3.join("workspaces/g1/b1");
    fs::create_dir_all(&ws3).unwrap();
    fs::write(ws3.join("keep.txt"), "data").unwrap();
    fs::create_dir_all(UncleanShutdown::path(h3)).unwrap();
    assert!(UncleanShutdown::record_current_process(h3, vec![]).is_err());
    assert!(UncleanShutdown::poison_path(h3).exists());
    crate::supervisor::UnbindIntent::write(h3, true).unwrap();
    crate::supervisor::UnbindIntent::sweep_if_unbound(h3);
    assert!(ws3.join("keep.txt").exists(), "obstructed unclean-shutdown path must block destructive sweep");
}

#[cfg(unix)]
#[test]
fn double_write_failure_at_shutdown_still_protects_pre_persisted_sid_after_worker_exit() {
    use std::os::unix::process::CommandExt;

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = h.join("workspaces/g1/b1");
    fs::create_dir_all(&ws).unwrap();
    fs::write(ws.join("keep.txt"), "precious").unwrap();

    let mut dead_proc = std::process::Command::new("true").spawn().unwrap();
    let _ = dead_proc.wait();
    let mut sid_cmd = std::process::Command::new("sleep");
    sid_cmd
        .arg("30")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // SAFETY: setsid is async-signal-safe and isolates this test child in its own session ID.
    unsafe {
        sid_cmd.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut sid_child = KillGuard(sid_cmd.spawn().unwrap());
    let sid = sid_child.0.id();

    UncleanShutdown::register_active_sid(h, Some("inst-dw"), dead_proc.id(), sid).unwrap();

    // Simulate double write failure at shutdown (both record_unclean_instance and poison fail), then worker exits
    // releasing daemon.lock while `sid_child` remains alive.
    UncleanShutdown::set_fail_all_writes_for_test(h, true);
    assert!(UncleanShutdown::record_unclean_instance(h, "inst-dw", vec![sid]).is_err());
    UncleanShutdown::poison(h);
    assert!(!UncleanShutdown::poison_path(h).exists(), "poison write also failed in double-failure test");
    UncleanShutdown::set_fail_all_writes_for_test(h, false);

    assert!(crate::lock::Lock::acquire(h).is_ok(), "daemon.lock is released after dead worker exits");
    assert!(
        !UncleanShutdown::is_settled_readonly(h),
        "pre-persisted SID must still block settlement after double write failure and worker exit"
    );

    crate::supervisor::UnbindIntent::write(h, true).unwrap();
    crate::supervisor::UnbindIntent::sweep_if_unbound(h);
    assert!(
        ws.join("keep.txt").is_file(),
        "workspaces MUST NOT be wiped while pre-persisted lingering SID lives"
    );

    let _ = sid_child.0.kill();
    let _ = sid_child.0.wait();
    crate::supervisor::UnbindIntent::sweep_if_unbound(h);
    assert!(!ws.join("keep.txt").exists(), "workspaces must wipe once lingering SID exits");
    assert!(!UncleanShutdown::path(h).exists());
}
