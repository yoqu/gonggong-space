use super::*;

fn clone_at(dir: &Path, origin: &str) {
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    std::fs::write(
        dir.join(".git/config"),
        format!("[core]\n\tbare = false\n[remote \"origin\"]\n\turl = {origin}\n\tfetch = +refs/heads/*\n"),
    )
    .unwrap();
}

#[test]
fn finds_local_clones_of_the_repo_by_origin() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    clone_at(&h.join("code/pay-server"), "git@git.corp:pay/pay-server.git");
    clone_at(&h.join("Documents/work/pay"), "https://git.corp/pay/pay-server");
    clone_at(&h.join("code/other"), "git@git.corp:pay/other.git");
    clone_at(&h.join("code/node_modules/pay-server"), "git@git.corp:pay/pay-server.git");
    clone_at(&h.join(".gonggong/workspaces/g/b/r"), "git@git.corp:pay/pay-server.git");
    clone_at(&h.join("a/b/c/d/e/too-deep"), "git@git.corp:pay/pay-server.git");
    // Not descended into: a clone nested in another work tree is that tree's business.
    clone_at(&h.join("code/other/vendor/pay"), "git@git.corp:pay/pay-server.git");
    // The managed workspaces are not the owner's own clones.
    clone_at(&h.join("gonggong/workspaces/g/pay"), "git@git.corp:pay/pay-server.git");
    let skip = h.join("gonggong/workspaces");
    let mut found = find_clones(h, &normalize_remote("git@git.corp:pay/pay-server.git"), &skip);
    found.sort();
    assert_eq!(found, vec![h.join("Documents/work/pay"), h.join("code/pay-server")]);
}

#[test]
fn finds_linked_and_bare_worktrees_of_the_repo_by_origin() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let main = h.join("code/pay-server");
    clone_at(&main, "git@git.corp:pay/pay-server.git");

    let wt_sib = h.join("code/pay-wt");
    let wt_sib_admin = main.join(".git/worktrees/wt-sib");
    std::fs::create_dir_all(&wt_sib).unwrap();
    std::fs::create_dir_all(&wt_sib_admin).unwrap();
    std::fs::write(wt_sib.join(".git"), format!("gitdir: {}\n", wt_sib_admin.display())).unwrap();
    std::fs::write(wt_sib_admin.join("commondir"), "../..\n").unwrap();
    std::fs::write(wt_sib_admin.join("gitdir"), format!("{}\n", wt_sib.join(".git").display())).unwrap();

    let wt_in = main.join(".worktrees/feat");
    let wt_in_admin = main.join(".git/worktrees/feat");
    std::fs::create_dir_all(&wt_in).unwrap();
    std::fs::create_dir_all(&wt_in_admin).unwrap();
    std::fs::write(wt_in.join(".git"), format!("gitdir: {}\n", wt_in_admin.display())).unwrap();
    std::fs::write(wt_in_admin.join("commondir"), "../..\n").unwrap();
    std::fs::write(wt_in_admin.join("gitdir"), format!("{}\n", wt_in.join(".git").display())).unwrap();

    let bare_proj = h.join("code/pay-bare");
    let bare_git = bare_proj.join(".bare");
    let bare_wt = bare_proj.join("main");
    let bare_wt_admin = bare_git.join("worktrees/main");
    std::fs::create_dir_all(&bare_wt).unwrap();
    std::fs::create_dir_all(&bare_wt_admin).unwrap();
    std::fs::write(
        bare_git.join("config"),
        "[core]\n\tbare = true\n[remote \"origin\"]\n\turl = https://git.corp/pay/pay-server.git\n",
    )
    .unwrap();
    std::fs::write(bare_proj.join(".git"), "gitdir: ./.bare\n").unwrap();
    std::fs::write(bare_wt.join(".git"), format!("gitdir: {}\n", bare_wt_admin.display())).unwrap();
    std::fs::write(bare_wt_admin.join("commondir"), "../..\n").unwrap();
    std::fs::write(bare_wt_admin.join("gitdir"), format!("{}\n", bare_wt.join(".git").display())).unwrap();

    let direct_bare = h.join("code/pay-direct.git");
    let direct_wt = direct_bare.join(".worktrees/dev");
    let direct_admin = direct_bare.join("worktrees/dev");
    std::fs::create_dir_all(direct_bare.join("objects")).unwrap();
    std::fs::create_dir_all(&direct_wt).unwrap();
    std::fs::create_dir_all(&direct_admin).unwrap();
    std::fs::write(direct_bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(
        direct_bare.join("config"),
        "[core]\n\tbare = true\n[remote \"origin\"]\n\turl = https://git.corp/pay/pay-server.git\n",
    )
    .unwrap();
    std::fs::write(direct_wt.join(".git"), format!("gitdir: {}\n", direct_admin.display())).unwrap();
    std::fs::write(direct_admin.join("commondir"), "../..\n").unwrap();
    std::fs::write(direct_admin.join("gitdir"), format!("{}\n", direct_wt.join(".git").display())).unwrap();

    let skip = h.join("gonggong/workspaces");
    let mut found = find_clones(h, &normalize_remote("git@git.corp:pay/pay-server.git"), &skip);
    found.sort();
    assert_eq!(found, vec![bare_wt, direct_wt, main, wt_in, wt_sib]);
}

#[tokio::test]
async fn report_git_keeps_last_status_on_timeout_but_clears_for_non_git_dir() {
    let home = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let ws = WorkspaceSpec {
        repo: None,
        cd_path: Some(dir.path().to_string_lossy().into_owned()),
        extra_dirs: vec![],
        extra_repos: vec![],
        protect_base: false,
        allow_worktree: None,
        ..Default::default()
    };
    let (out, mut rx) = Outbox::channel();
    let reads = GitReads::new(1, std::time::Duration::from_secs(5));
    report_git(&out, "g1", "b1", &ws, dir.path(), &reads, home.path()).await;
    match rx.try_recv().unwrap() {
        DaemonToServer::WorkspaceState(s) => assert_eq!(s.git, None),
        other => panic!("unexpected {other:?}"),
    }

    let repo = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(repo.path().join(".git")).unwrap();
    let ws_repo = WorkspaceSpec {
        repo: None,
        cd_path: Some(repo.path().to_string_lossy().into_owned()),
        extra_dirs: vec![],
        extra_repos: vec![],
        protect_base: false,
        allow_worktree: None,
        ..Default::default()
    };
    let (out, mut rx) = Outbox::channel();
    let zero_timeout = GitReads::new(1, std::time::Duration::from_nanos(0));
    report_git(&out, "g1", "b1", &ws_repo, repo.path(), &zero_timeout, home.path()).await;
    assert!(rx.try_recv().is_err(), "transient timeout must not overwrite server gitStatus with None");
}

fn pair(group: &str, kind: WorkspaceKind, repo: Option<&str>) -> Pair {
    Pair {
        group_id: group.into(),
        group_name: format!("群 {group}"),
        group_kind: "group".into(),
        bot_id: "bw".into(),
        bot_name: "小王的 Claude".into(),
        kind,
        cd_path: None,
        repo_id: repo.map(Into::into),
        extra_repo_ids: vec![],
        removed: false,
        running: false,
    }
}

fn file(path: &Path, bytes: usize) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, vec![b'x'; bytes]).unwrap();
}

/// pay: managed + running, with an extra repo r9; data: /cd bound with its old managed clone left; old: removed; dm: repo-less, never
/// run; gx: a dir the server no longer knows.
fn fixture() -> (tempfile::TempDir, tempfile::TempDir, Vec<Pair>) {
    let home = tempfile::tempdir().unwrap();
    let cd = tempfile::tempdir().unwrap();
    let ws = home.path().join("workspaces");
    file(&ws.join("pay/bw/r1/src/main.go"), 1000);
    file(&ws.join("pay/bw/r1.partial/x"), 5);
    file(&ws.join("pay/bw/r9/web/x"), 40);
    file(&ws.join("data/bw/r2/a"), 300);
    file(&ws.join("old/bw/r3/a"), 2000);
    file(&ws.join("old/bw/r3/b/c"), 500);
    file(&ws.join("gx/by/_empty/notes.md"), 7);
    file(&cd.path().join("mine.go"), 10);
    let mut pay = pair("pay", WorkspaceKind::Managed, Some("r1"));
    pay.running = true;
    pay.extra_repo_ids = vec!["r9".into()];
    let mut data = pair("data", WorkspaceKind::Cd, Some("r2"));
    data.cd_path = Some(cd.path().to_string_lossy().into_owned());
    let mut old = pair("old", WorkspaceKind::Managed, None);
    old.removed = true;
    let mut dm = pair("dm", WorkspaceKind::Managed, None);
    dm.group_kind = "dm".into();
    (home, cd, vec![pay, data, old, dm])
}

#[test]
fn lists_active_pairs_and_leftover_dirs_with_sizes() {
    let (home, cd, pairs) = fixture();
    let ws = home.path().join("workspaces");
    let rows: Vec<_> = list(home.path(), &pairs)
        .into_iter()
        .map(|e| (e.group_id.clone(), e.kind, e.path.clone(), e.size, e.state, e.deletable()))
        .collect();
    use EntryKind::*;
    use EntryState::*;
    assert_eq!(
        rows,
        vec![
            ("pay".into(), Managed, ws.join("pay/bw/r1"), Some(1000), Running, false),
            ("pay".into(), Managed, ws.join("pay/bw/r9"), Some(40), Running, false),
            ("data".into(), Cd, cd.path().to_path_buf(), None, Idle, false),
            ("dm".into(), Empty, ws.join("dm/bw/_empty"), Some(0), Idle, false),
            ("data".into(), Managed, ws.join("data/bw/r2"), Some(300), Unused, true),
            ("gx".into(), Empty, ws.join("gx/by/_empty"), Some(7), Removed, true),
            ("old".into(), Managed, ws.join("old/bw/r3"), Some(2500), Removed, true),
        ]
    );
    let entries = list(home.path(), &pairs);
    let old = entries.iter().find(|e| e.group_id == "old").unwrap();
    assert_eq!((old.group_name.as_deref(), old.state_label()), (Some("群 old"), "已移出 · 2.5 KB".into()));
    assert_eq!(entries.iter().find(|e| e.group_id == "gx").unwrap().bot_name, None);
    assert!(entries.iter().find(|e| e.group_id == "dm").unwrap().dm);
    assert_eq!(entries[2].kind_label(), "本机目录");
    assert!(old.matches("old/bw") && old.matches("群 old/小王的 Claude") && !old.matches("old"));
    let gx = entries.iter().find(|e| e.group_id == "gx").unwrap();
    assert_eq!((gx.group_label(), gx.bot_label()), ("gx".into(), "by"));
    assert_eq!(entries[3].group_label(), "私聊");
}

#[test]
fn deletes_only_removed_or_unused_managed_dirs_and_never_cd_dirs() {
    let (home, cd, pairs) = fixture();
    let h = home.path();
    let entries = list(h, &pairs);
    let get = |g: &str, kind| entries.iter().find(|e| e.group_id == g && e.kind == kind).unwrap().clone();

    delete(h, &get("old", EntryKind::Managed)).unwrap();
    assert!(!h.join("workspaces/old").exists(), "emptied group/bot dirs are removed too");
    delete(h, &get("data", EntryKind::Managed)).unwrap();
    assert!(!h.join("workspaces/data").exists());

    assert!(delete(h, &get("pay", EntryKind::Managed)).is_err());
    let cd_entry = get("data", EntryKind::Cd);
    assert!(delete(h, &cd_entry).is_err());
    let forged = Entry { state: EntryState::Removed, kind: EntryKind::Managed, ..cd_entry };
    assert!(delete(h, &forged).unwrap_err().starts_with("不是托管工作区目录"));
    let escape = Entry { path: h.join("workspaces/pay/bw/../../../backups"), ..forged.clone() };
    assert!(delete(h, &escape).is_err());
    assert!(cd.path().join("mine.go").exists());
    assert!(h.join("workspaces/pay/bw/r1/src/main.go").exists());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(cd.path(), h.join("workspaces/gx/by/link")).unwrap();
        let link = Entry { path: h.join("workspaces/gx/by/link"), ..forged };
        assert!(delete(h, &link).is_err());
        assert!(cd.path().join("mine.go").exists());
    }
}

#[test]
fn lists_and_deletes_both_layouts_and_finds_the_clone_by_repo_id() {
    let home = tempfile::tempdir().unwrap();
    let (h, ws) = (home.path(), home.path().join("workspaces"));
    file(&ws.join("old/bw/r1/.git/HEAD"), 10);
    file(&ws.join("new/bw/r2/pay-server/.git/HEAD"), 20);
    file(&ws.join("new/bw/r2/pay-server/a"), 30);
    file(&ws.join("new/bw/r2/pay-server.partial/x"), 5);
    file(&ws.join("mid/bw/r3.moving/.git/HEAD"), 7);
    let rows: Vec<_> = list(h, &[]).into_iter().map(|e| (e.path.clone(), e.size, e.deletable())).collect();
    assert_eq!(rows, vec![(ws.join("new/bw/r2"), Some(55), true), (ws.join("old/bw/r1"), Some(10), true)]);

    assert_eq!(managed_clone(h, "old", "bw", Some("r1")), ws.join("old/bw/r1"));
    assert_eq!(managed_clone(h, "new", "bw", Some("r2")), ws.join("new/bw/r2/pay-server"));
    assert_eq!(managed_clone(h, "none", "bw", Some("r9")), ws.join("none/bw/r9"));
    assert_eq!(managed_clone(h, "new", "bw", None), ws.join("new/bw/_empty"));

    for e in list(h, &[]) {
        delete(h, &e).unwrap();
    }
    assert!(!ws.join("new").exists() && !ws.join("old").exists());
    assert!(ws.join("mid/bw/r3.moving/.git/HEAD").exists(), "an interrupted move is never offered for deletion");
}

#[test]
fn lists_and_deletes_workspaces_in_the_named_layout() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let names = WorkspaceNames { group: "支付组".into(), bot: "小码".into() };
    let place = |key: &str, leaf: &str| layout::assign(h, key, &names, leaf).unwrap();
    // pay: active on r1 (still in the id layout too, left over), r2 dropped since; gone: a group the Bot left.
    let r1 = place("pay/bw/r1", "pay-server");
    let r2 = place("pay/bw/r2", "web");
    let gone = place("gone/bw/_empty", "_empty");
    file(&r1.join("main.go"), 100);
    file(&r2.join("index.ts"), 20);
    file(&gone.join("notes.md"), 7);
    file(&h.join("workspaces/pay/bw/r1/pay-server/old.go"), 5);
    touch_used(h, &r1);
    let rows: Vec<_> = list(h, &[pair("pay", WorkspaceKind::Managed, Some("r1"))])
        .into_iter()
        .map(|e| (e.group_id.clone(), e.path.clone(), e.size, e.state, e.last_used_at.is_some()))
        .collect();
    use EntryState::*;
    assert_eq!(
        rows,
        vec![
            ("pay".into(), r1.clone(), Some(100), Idle, true),
            ("pay".into(), h.join("workspaces/pay/bw/r1"), Some(5), Unused, false),
            ("gone".into(), gone.clone(), Some(7), Removed, false),
            ("pay".into(), r2.clone(), Some(20), Unused, false),
        ]
    );

    for e in list(h, &[pair("pay", WorkspaceKind::Managed, Some("r1"))]).iter().filter(|e| e.deletable()) {
        delete(h, e).unwrap();
    }
    assert!(r1.join("main.go").exists() && !r2.exists() && !h.join("workspaces/pay").exists());
    assert!(!gone.parent().unwrap().parent().unwrap().exists(), "the emptied group dir goes too");
    assert_eq!(layout::read(h).into_keys().collect::<Vec<_>>(), ["pay/bw/r1"]);
    let outside = Entry { path: layout::root(h).join("支付组"), state: Removed, ..list(h, &[]).remove(0) };
    assert!(delete(h, &outside).is_err(), "only a workspace, never its group dir");
}

#[test]
fn sizes_do_not_follow_symlinks_and_stop_at_the_cap() {
    let dir = tempfile::tempdir().unwrap();
    let big = tempfile::tempdir().unwrap();
    file(&big.path().join("huge"), 50_000);
    for i in 0..5 {
        file(&dir.path().join(format!("f{i}")), 10);
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(big.path(), dir.path().join("link")).unwrap();
    assert_eq!(dir_size(dir.path(), 1000), 50);
    assert!(dir_size(dir.path(), 2) <= 20);
    assert_eq!(dir_size(&dir.path().join("missing"), 10), 0);
}

#[test]
fn lists_local_backups_newest_first() {
    let home = tempfile::tempdir().unwrap();
    assert!(backups(home.path()).is_empty());
    file(&home.path().join("backups/web-site/0921-1540/a.tsx"), 40);
    file(&home.path().join("backups/g1/old.patch"), 12);
    let names: Vec<_> = backups(home.path()).into_iter().map(|b| (b.name, b.size)).collect();
    assert_eq!(names, vec![("g1/old.patch".into(), 12), ("web-site/0921-1540".into(), 40)]);
}

fn git_in(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
    assert!(ok, "git {args:?}");
}

/// A clone at `<root>/app` with one local-only commit and one changed file.
fn repo_at(root: &Path) -> PathBuf {
    let dir = root.join("app");
    std::fs::create_dir_all(&dir).unwrap();
    git_in(&dir, &["init", "-q"]);
    file(&dir.join("a.txt"), 10);
    git_in(&dir, &["add", "."]);
    git_in(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
    file(&dir.join("b.txt"), 10);
    dir
}

#[test]
fn records_when_a_turn_last_used_a_managed_workspace() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    file(&h.join("workspaces/g/b/r1/pay/a"), 10);
    file(&h.join("workspaces/g/b/r2/pay/a"), 10);
    touch_used(h, &h.join("workspaces/g/b/r1/pay"));
    touch_used(h, Path::new("/elsewhere/mine"));
    let entries = list(h, &[]);
    assert_eq!(entries.len(), 2, "the marker is not a workspace");
    let used = entries[0].last_used_at.unwrap();
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64;
    assert!(now.abs_diff(used) < 60_000);
    assert_eq!(entries[1].last_used_at, None);
    delete(h, &entries[0]).unwrap();
    assert!(!h.join("workspaces/g/b/.r1.used").exists());
}

#[tokio::test]
async fn counts_uncommitted_files_and_commits_on_no_remote() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("workspaces/g/b/r1");
    repo_at(&root);
    let mut entry = list(home.path(), &[]).remove(0);
    assert_eq!(changes(&entry).await, Ok(Some(Changes { uncommitted: 1, unpushed: 1 })));
    entry.kind = EntryKind::Empty;
    assert_eq!(changes(&entry).await, Ok(None));
}

#[tokio::test]
async fn deletes_and_gcs_only_workspaces_nothing_is_in() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let clone = repo_at(&h.join("workspaces/g/b/r1"));
    let ws = Workspaces::new(h.to_path_buf());
    let services = crate::hosted::Services::new(h);
    let entry = list(h, &[]).remove(0);

    let busy = ws.hold(&clone, "manual").unwrap();
    assert!(ws.gc_entry(&entry).await.unwrap_err().contains("正在使用"));
    assert!(ws.delete_entry(entry.clone(), &services).await.unwrap_err().contains("正在使用"));
    drop(busy);

    let (before, after) = ws.gc_entry(&entry).await.unwrap();
    assert!(before > 0 && after > 0);
    let running = Entry { state: EntryState::Running, ..entry.clone() };
    assert!(ws.gc_entry(&running).await.is_err());
    ws.delete_entry(entry, &services).await.unwrap();
    assert!(!h.join("workspaces/g").exists());
}

#[test]
fn lists_subdirectories_with_their_modified_time() {
    let dir = tempfile::tempdir().unwrap();
    file(&dir.path().join("app/a"), 1);
    let entries = picker_entries(dir.path(), false);
    assert_eq!(entries.len(), 1);
    let now = ms(SystemTime::now()).unwrap();
    assert!(now.abs_diff(entries[0].modified.unwrap()) < 60_000);
}

#[test]
fn offers_the_user_folders_that_exist() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    std::fs::create_dir_all(h.join("Desktop")).unwrap();
    std::fs::create_dir_all(h.join("OneDrive/Documents")).unwrap();
    let got: Vec<_> = user_places(h).into_iter().map(|p| (p.kind, p.path)).collect();
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    assert_eq!(
        got,
        vec![
            (DirPlaceKind::Home, s(h.to_path_buf())),
            (DirPlaceKind::Desktop, s(h.join("Desktop"))),
            (DirPlaceKind::Documents, s(h.join("OneDrive/Documents"))),
        ]
    );
}

#[cfg(unix)]
#[test]
fn lists_mounted_volumes_but_not_links_to_the_boot_volume() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("Backup")).unwrap();
    std::fs::create_dir_all(root.path().join(".hidden")).unwrap();
    std::fs::create_dir_all(root.path().join("com.apple.TimeMachine.localsnapshots")).unwrap();
    std::os::unix::fs::symlink("/", root.path().join("Macintosh HD")).unwrap();
    let names: Vec<_> = volumes(root.path()).into_iter().map(|p| (p.kind, p.name)).collect();
    assert_eq!(names, vec![(DirPlaceKind::Volume, "Backup".to_string())]);
}

#[test]
fn creates_one_plain_folder_in_an_existing_parent() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().to_string_lossy().into_owned();
    let made = create_dir(parent.clone(), " 新项目 ").unwrap();
    assert_eq!(PathBuf::from(&made), dir.path().join("新项目"));
    assert!(dir.path().join("新项目").is_dir());
    assert_eq!(create_dir(parent.clone(), "新项目").unwrap_err(), "已有同名文件或文件夹");
    for bad in ["", "..", "a/b", "a\\b"] {
        assert_eq!(create_dir(parent.clone(), bad).unwrap_err(), "文件夹名称不合法", "{bad:?}");
    }
    assert!(create_dir(dir.path().join("missing").to_string_lossy().into_owned(), "x").is_err());
    assert!(create_dir("relative".into(), "x").is_err());
}

#[test]
fn human_sizes() {
    assert_eq!(human_size(0), "0 B");
    assert_eq!(human_size(2500), "2.5 KB");
    assert_eq!(human_size(412_000_000), "412 MB");
    assert_eq!(human_size(1_800_000_000), "1.8 GB");
}

#[tokio::test]
async fn prepare_refuses_to_wipe_existing_repo_when_git_check_fails() {
    let root = tempfile::tempdir().unwrap();
    let dir = repo_at(root.path());
    // Broken .git/config makes `git rev-parse --show-toplevel` fail; prepare must error, never delete the repo.
    std::fs::write(dir.join(".git/config"), "[broken").unwrap();
    let repo = RepoSpec {
        id: "r1".into(),
        url: "file:///nonexistent/repo.git".into(),
        branch: "main".into(),
        protocol: crate::protocol::GitProtocol::Auto,
        work_branch: None,
    };
    let (_tx, mut cancel) = watch::channel(false);
    let mut cloned = false;
    let err = prepare(&dir, Some(&repo), || cloned = true, &mut cancel).await.unwrap_err();
    assert!(!cloned, "must not start cloning when checking an existing workspace failed: {err:?}");
    assert!(dir.join("b.txt").is_file(), "uncommitted file must survive a failed git probe");

    // Even when git reports "not a git repository" (e.g. unreadable/missing HEAD under EMFILE/EACCES), an
    // existing `.git` entry must still stop prepare from wiping the directory.
    let root2 = tempfile::tempdir().unwrap();
    let dir2 = repo_at(root2.path());
    std::fs::remove_file(dir2.join(".git/HEAD")).unwrap();
    let mut cloned2 = false;
    let err2 = prepare(&dir2, Some(&repo), || cloned2 = true, &mut cancel).await.unwrap_err();
    assert!(!cloned2, "must not wipe a directory that already has .git: {err2:?}");
    assert!(dir2.join("b.txt").is_file(), "uncommitted file must survive when .git cannot be read");
}

#[tokio::test]
async fn is_clone_root_distinguishes_repo_roots_from_absent_or_non_repo_dirs() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(is_clone_root(&root.path().join("missing")).await, Ok(false));

    let plain = root.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    assert_eq!(is_clone_root(&plain).await, Ok(false));

    let repo = repo_at(root.path());
    assert_eq!(is_clone_root(&repo).await, Ok(true));

    let nested = repo.join("sub");
    std::fs::create_dir_all(&nested).unwrap();
    assert_eq!(is_clone_root(&nested).await, Ok(false));
}

#[test]
fn find_clones_and_origin_of_detect_linked_worktrees_via_git_file() {
    let root = tempfile::tempdir().unwrap();
    let h = root.path();
    let bare = h.join(".gonggong/repos/abc-pay.git");
    std::fs::create_dir_all(bare.join("worktrees/wt1")).unwrap();
    std::fs::write(
        bare.join("config"),
        "[core]\n\tbare = true\n[remote \"origin\"]\n\turl = git@git.corp:pay/pay-server.git\n",
    )
    .unwrap();
    std::fs::write(bare.join("worktrees/wt1/commondir"), "../..\n").unwrap();
    let wt = h.join("code/pay-wt");
    std::fs::create_dir_all(&wt).unwrap();
    std::fs::write(wt.join(".git"), format!("gitdir: {}\n", bare.join("worktrees/wt1").display())).unwrap();

    let found = find_clones(h, &normalize_remote("https://git.corp/pay/pay-server"), &h.join("gonggong/workspaces"));
    assert_eq!(found, vec![wt]);
}

#[tokio::test]
async fn prepare_reports_worktree_broken_for_dangling_git_file_without_wiping() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("wt");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(".git"), "gitdir: /nonexistent/cache.git/worktrees/wt\n").unwrap();
    std::fs::write(dir.join("dirty.txt"), "keep\n").unwrap();
    let repo = RepoSpec {
        id: "r1".into(),
        url: "file:///nonexistent/repo.git".into(),
        branch: "main".into(),
        protocol: crate::protocol::GitProtocol::Auto,
        work_branch: None,
    };
    let (_tx, mut cancel) = watch::channel(false);
    let mut cloned = false;
    let err = prepare(&dir, Some(&repo), || cloned = true, &mut cancel).await.unwrap_err();
    assert!(!cloned);
    assert_eq!(err.reason, Some(RepoAccessReason::WorktreeBroken));
    assert_eq!(std::fs::read_to_string(dir.join("dirty.txt")).unwrap(), "keep\n");
}

#[tokio::test]
async fn gc_entry_on_linked_worktree_allows_busy_sibling_under_repo_lock_and_blocks_self() {
    let remote_root = tempfile::tempdir().unwrap();
    git_in(remote_root.path(), &["init", "-q", "--bare", "-b", "main", "remote.git"]);
    git_in(remote_root.path(), &["clone", "-q", "remote.git", "seed"]);
    let seed = remote_root.path().join("seed");
    file(&seed.join("README.md"), 10);
    git_in(&seed, &["add", "."]);
    git_in(&seed, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    git_in(&seed, &["push", "-q", "origin", "main"]);

    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    let ws = Workspaces::new(h.to_path_buf());
    let repo = RepoSpec {
        id: "r1".into(),
        url: format!("file://{}", remote_root.path().join("remote.git").display()),
        branch: "main".into(),
        protocol: crate::protocol::GitProtocol::Auto,
        work_branch: None,
    };
    let names1 = WorkspaceNames { group: "G1".into(), bot: "B1".into() };
    let names2 = WorkspaceNames { group: "G2".into(), bot: "B1".into() };
    let d1 = layout::assign(h, "g1/b1/r1", &names1, "remote").unwrap();
    let d2 = layout::assign(h, "g2/b1/r2", &names2, "remote").unwrap();
    let (_tx, mut cancel) = watch::channel(false);
    worktree::provision_worktree(h, ws.store(), "g1", "b1", &names1, &repo, &d1, &mut cancel).await.unwrap();
    worktree::provision_worktree(h, ws.store(), "g2", "b1", &names2, &repo, &d2, &mut cancel).await.unwrap();

    let e1 = list(h, &[]).into_iter().find(|e| e.group_id == "g1").unwrap();
    let self_hold = ws.hold(&d1, "turn").unwrap();
    assert!(ws.gc_entry(&e1).await.unwrap_err().contains("正在使用"));
    drop(self_hold);

    // With --prune=1.hour.ago + refs/gonggong turn pins, a busy sibling must not block gc_entry.
    let _sibling_hold = ws.hold(&d2, "turn").unwrap();
    let (before, after) = ws.gc_entry(&e1).await.unwrap();
    assert!(before > 0 && after > 0);
}

#[test]
fn entry_matches_slash_cross_path_and_dm_aliases() {
    let managed = Entry {
        group_id: "g1".into(),
        group_name: Some("支付组".into()),
        dm: false,
        bot_id: "b1".into(),
        bot_name: Some("Claude".into()),
        kind: EntryKind::Managed,
        path: PathBuf::from("/tmp/ws/pay/claude"),
        size: Some(128),
        state: EntryState::Removed,
        last_used_at: None,
        changes: None,
        backing: None,
        cache_key: None,
    };
    assert!(managed.matches("支付组/Claude"));
    assert!(managed.matches("支付组 × Claude"));
    assert!(managed.matches("g1 × b1"));
    assert!(managed.matches("/tmp/ws/pay/claude"));
    assert!(!managed.matches("支付组"));

    let dm = Entry { group_name: None, dm: true, ..managed };
    assert!(dm.matches("私聊/Claude"));
    assert!(dm.matches("私聊 × Claude"));
    assert!(dm.matches("Direct chat/Claude"));
    assert!(dm.matches("DM/Claude"));
    assert!(dm.matches("dm × b1"));
}
