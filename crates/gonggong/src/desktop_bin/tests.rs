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

#[test]
fn rejects_invalid_and_traversal_versions_and_does_not_follow_symlinks() {
    let home = tempfile::tempdir().unwrap();
    let src = home.path().join("src-gg");
    std::fs::write(&src, b"bin-v1").unwrap();
    stage_verified_bytes(home.path(), "0.4.39", b"v39", None).unwrap();
    commit_verified(home.path(), "0.4.39").unwrap();

    let invalid = [
        "",
        ".",
        "..",
        "../workspaces",
        "0.4.40/../../x",
        "0.4.40\\x",
        "/tmp/0.4.40",
        "v0.4.40",
        "0.4",
    ];
    for bad in invalid {
        assert!(stage_bundled(home.path(), &src, bad).is_err(), "stage_bundled must reject {bad:?}");
        assert!(stage_verified_bytes(home.path(), bad, b"x", None).is_err(), "stage_verified_bytes must reject {bad:?}");
        assert!(mark_verifying(home.path(), bad).is_err(), "mark_verifying must reject {bad:?}");
        assert!(commit_verified(home.path(), bad).is_err(), "commit_verified must reject {bad:?}");
        assert!(quarantine_and_rollback(home.path(), bad).is_err(), "quarantine_and_rollback must reject {bad:?}");

        std::fs::create_dir_all(root(home.path())).unwrap();
        std::fs::write(
            handoff_path(home.path()),
            serde_json::to_vec(&HandoffTarget {
                target_version: bad.into(),
                protocol_reject: false,
                rejected_version: None,
            })
            .unwrap(),
        )
        .unwrap();
        assert!(take_handoff(home.path()).is_none(), "take_handoff must ignore invalid {bad:?}");
    }

    #[cfg(unix)]
    {
        let outside1 = home.path().join("outside-quarantine");
        let outside2 = home.path().join("outside-gc");
        std::fs::create_dir_all(&outside1).unwrap();
        std::fs::create_dir_all(&outside2).unwrap();
        std::fs::write(outside1.join("keep.txt"), b"keep1").unwrap();
        std::fs::write(outside2.join("keep.txt"), b"keep2").unwrap();

        std::os::unix::fs::symlink(&outside1, root(home.path()).join("0.4.40")).unwrap();
        std::os::unix::fs::symlink(&outside2, root(home.path()).join("0.4.41")).unwrap();

        assert!(quarantine_and_rollback(home.path(), "0.4.40").is_ok());
        assert!(outside1.join("keep.txt").is_file(), "quarantine_and_rollback must never recurse into symlink target");
        assert!(!root(home.path()).join("0.4.40").exists(), "symlink itself should be unlinked");

        gc(home.path()).unwrap();
        assert!(outside2.join("keep.txt").is_file(), "gc must never recurse into symlink target");
    }
}

#[test]
fn prepare_candidate_exec_and_commit_verified_reject_disallowed_and_mismatch() {
    let home = tempfile::tempdir().unwrap();
    stage_verified_bytes(home.path(), "0.4.39", b"v39", None).unwrap();
    commit_verified(home.path(), "0.4.39").unwrap();
    stage_verified_bytes(home.path(), "0.4.40", b"v40", None).unwrap();

    // Candidate 0.4.40 fails commit_verified if wrong binary version (e.g. 0.4.39) tries to commit.
    let path = prepare_candidate_exec(home.path(), "0.4.40").unwrap();
    assert!(path.is_file());
    assert!(commit_verified(home.path(), "0.4.39").is_err(), "mismatched version must fail commit_verified");
    assert_eq!(load_state(home.path()).unwrap().current_version.as_deref(), Some("0.4.39"));

    // Quarantining 0.4.40 moves it to refused_versions and prepare_candidate_exec must reject even if binary restored.
    quarantine_and_rollback(home.path(), "0.4.40").unwrap();
    stage_verified_bytes(home.path(), "0.4.40", b"v40-repacked", None).unwrap();
    assert!(prepare_candidate_exec(home.path(), "0.4.40").is_err());
    assert!(is_version_disallowed(home.path(), "0.4.40").unwrap());
}

#[test]
fn write_handoff_with_requeue_rolls_back_on_handoff_error_and_merges_chains() {
    let home = tempfile::tempdir().unwrap();
    let target = HandoffTarget {
        target_version: "0.4.41".into(),
        protocol_reject: true,
        rejected_version: Some("0.4.40".into()),
    };
    // Obstructed handoff.json rolls back newly written requeue-runs.json cleanly.
    std::fs::create_dir_all(handoff_path(home.path())).unwrap();
    assert!(write_handoff_with_requeue(home.path(), &target, &["r-1".into()]).is_err());
    assert!(!requeue_runs_path(home.path()).exists());
    std::fs::remove_dir_all(handoff_path(home.path())).unwrap();

    // Normal write persists 0o600 requeue-runs.json; subsequent chain handoff merges without dropping prior IDs.
    write_handoff_with_requeue(home.path(), &target, &["r-1".into(), "r-2".into()]).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(requeue_runs_path(home.path())).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    write_handoff_with_requeue(home.path(), &target, &[]).unwrap();
    assert_eq!(load_requeue_runs(home.path()).unwrap(), vec!["r-1".to_string(), "r-2".to_string()]);
    write_handoff_with_requeue(home.path(), &target, &["r-2".into(), "r-3".into()]).unwrap();
    assert_eq!(
        load_requeue_runs(home.path()).unwrap(),
        vec!["r-1".to_string(), "r-2".to_string(), "r-3".to_string()]
    );
    clear_requeue_runs(home.path()).unwrap();
    assert!(load_requeue_runs(home.path()).unwrap().is_empty());
}

#[test]
fn load_and_clear_requeue_runs_fail_closed_on_corrupt_or_obstructed_files() {
    let home = tempfile::tempdir().unwrap();
    assert!(load_requeue_runs(home.path()).unwrap().is_empty());
    clear_requeue_runs(home.path()).unwrap();

    // Corrupt JSON must return Err rather than silently dropping pending handoff run IDs.
    std::fs::create_dir_all(root(home.path())).unwrap();
    std::fs::write(requeue_runs_path(home.path()), b"{not-valid-json").unwrap();
    assert!(load_requeue_runs(home.path()).is_err());

    // Directory occupying requeue-runs.json must fail both load and clear.
    std::fs::remove_file(requeue_runs_path(home.path())).unwrap();
    std::fs::create_dir_all(requeue_runs_path(home.path())).unwrap();
    assert!(load_requeue_runs(home.path()).is_err());
    assert!(clear_requeue_runs(home.path()).is_err());
}
