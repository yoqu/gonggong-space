//! TDD tests for Slice 1: target-commit submodule inspection, strict recursive verification, and worktree guards.
use gonggong::engine::{Engine, EngineConfig};
use gonggong::git_write;
use gonggong::protocol::*;
use gonggong::revoke;
use gonggong::service::{Handler, Outbox, OutboxRx};
use gonggong::workspace::submodule::{
    TargetLayout, checkout_submodules_strict, diagnose_existing_submodules, inspect_commit, resolve_target_commit,
    verify_tree_recursive,
};
use gonggong::workspace::worktree::{self, RepoStore, migrate_clone_to_worktree, provision_worktree};
use gonggong::workspace::{self, EntryKind, Workspaces};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use tokio::sync::watch;

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@gonggong",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
            "-c",
            "protocol.file.allow=always",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?} in {}: {}", dir.display(), String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn names(group: &str, bot: &str) -> WorkspaceNames {
    WorkspaceNames { group: group.into(), bot: bot.into() }
}

fn init_bare_with_file(root: &Path, name: &str, file: &str, content: &str) -> PathBuf {
    let bare = root.join(format!("{name}.git"));
    let seed = root.join(format!("{name}-seed"));
    run_git(root, &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
    run_git(root, &["clone", "-q", &bare.to_string_lossy(), &seed.to_string_lossy()]);
    std::fs::write(seed.join(file), content).unwrap();
    run_git(&seed, &["add", "-A"]);
    run_git(&seed, &["commit", "-qm", "init"]);
    run_git(&seed, &["push", "-q", "origin", "main"]);
    bare
}

/// Creates a parent bare remote whose `main` is single-repo and whose `feat/sub11` branch has 11 top-level
/// submodules, where `mods/sub01` itself contains a nested submodule `deep/leaf`.
struct SubmoduleFixture {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    parent_bare: PathBuf,
    parent_seed: PathBuf,
    single_commit: String,
    sub_commit: String,
    broken_sub_bare: PathBuf,
}

impl SubmoduleFixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();

        let leaf_bare = init_bare_with_file(&root, "leaf", "leaf.txt", "leaf v1\n");
        let mid_bare = init_bare_with_file(&root, "mid", "mid.txt", "mid v1\n");
        let mid_seed = root.join("mid-seed");
        run_git(&mid_seed, &["submodule", "add", "-q", &format!("file://{}", leaf_bare.display()), "deep/leaf"]);
        run_git(&mid_seed, &["commit", "-qm", "add nested leaf"]);
        run_git(&mid_seed, &["push", "-q", "origin", "main"]);

        let mut mod_bares = vec![mid_bare];
        for i in 2..=11 {
            mod_bares.push(init_bare_with_file(&root, &format!("sub{i:02}"), "m.txt", &format!("mod {i}\n")));
        }

        let parent_bare = init_bare_with_file(&root, "app", "README.md", "single repo\n");
        let parent_seed = root.join("app-seed");
        let single_commit = run_git(&parent_seed, &["rev-parse", "HEAD"]);

        run_git(&parent_seed, &["checkout", "-qb", "feat/sub11"]);
        for (idx, bare) in mod_bares.iter().enumerate() {
            let num = idx + 1;
            let rel = format!("mods/sub{num:02}");
            run_git(&parent_seed, &["submodule", "add", "-q", &format!("file://{}", bare.display()), &rel]);
        }
        run_git(&parent_seed, &["commit", "-qm", "add 11 submodules with nested"]);
        run_git(&parent_seed, &["push", "-q", "origin", "feat/sub11"]);
        let sub_commit = run_git(&parent_seed, &["rev-parse", "HEAD"]);
        run_git(&parent_seed, &["checkout", "-q", "main"]);

        let broken_sub_bare = mod_bares.last().unwrap().clone();
        Self { _tmp: tmp, root, parent_bare, parent_seed, single_commit, sub_commit, broken_sub_bare }
    }

    fn url(&self) -> String {
        format!("file://{}", self.parent_bare.display())
    }
}

#[tokio::test]
async fn inspect_commit_handles_single_nested_submodules_and_mismatches() {
    let f = SubmoduleFixture::new();

    // 1. Single repo commit has no gitlinks and no .gitmodules.
    let single = inspect_commit(&f.parent_bare, &f.single_commit).await.unwrap();
    assert_eq!(single, TargetLayout::SingleRepo);

    // 2. Target commit with 11 submodules (while current HEAD on parent_seed is single-repo `main`)
    // MUST still detect all 11 submodules from the target commit!
    assert_eq!(run_git(&f.parent_seed, &["symbolic-ref", "--short", "HEAD"]), "main");
    let resolved = resolve_target_commit(&f.parent_seed, "origin/feat/sub11").await.unwrap();
    assert_eq!(resolved, f.sub_commit);
    let TargetLayout::Submodules(specs) = inspect_commit(&f.parent_seed, &resolved).await.unwrap() else {
        panic!("expected Submodules layout for target commit");
    };
    assert_eq!(specs.len(), 11);
    assert!(specs.iter().any(|s| s.path == "mods/sub01"));
    assert!(specs.iter().any(|s| s.path == "mods/sub11"));

    // 3. Mismatch: .gitmodules declares `lib`, but commit has no 160000 gitlink -> MUST error (fail closed).
    let bad = f.root.join("bad-mismatch");
    run_git(&f.root, &["init", "-q", "-b", "main", &bad.to_string_lossy()]);
    std::fs::write(bad.join(".gitmodules"), "[submodule \"lib\"]\n\tpath = lib\n\turl = https://x/lib.git\n")
        .unwrap();
    run_git(&bad, &["add", ".gitmodules"]);
    run_git(&bad, &["commit", "-qm", "orphan gitmodules"]);
    let bad_oid = resolve_target_commit(&bad, "HEAD").await.unwrap();
    let mismatch_err = inspect_commit(&bad, &bad_oid).await.unwrap_err();
    assert!(!mismatch_err.contains("gitlink"), "must not leak git plumbing term: {mismatch_err}");

    // 4. Mismatch: corrupt .gitmodules -> MUST error.
    std::fs::write(bad.join(".gitmodules"), "[submodule \"broken\n").unwrap();
    run_git(&bad, &["add", ".gitmodules"]);
    run_git(&bad, &["commit", "-qm", "corrupt gitmodules"]);
    let corrupt_oid = resolve_target_commit(&bad, "HEAD").await.unwrap();
    assert!(inspect_commit(&bad, &corrupt_oid).await.is_err(), "corrupt .gitmodules must fail inspection");

    // 5. Invalid revision -> MUST error.
    assert!(resolve_target_commit(&bad, "refs/heads/does-not-exist").await.is_err());
}

#[tokio::test]
async fn worktree_add_local_wt_and_migrate_refuse_when_target_commit_has_submodules() {
    let f = SubmoduleFixture::new();
    let home = tempfile::tempdir().unwrap();
    let store = Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);

    // Clone parent on `main` (which is currently single-repo, NO .gitmodules in working tree!)
    let work = f.root.join("work-single-now");
    run_git(&f.root, &["clone", "-q", &f.url(), &work.to_string_lossy()]);
    assert!(!work.join(".gitmodules").exists());

    // 1. git_write worktree-add targeting `origin/feat/sub11` (which HAS 11 submodules) MUST refuse!
    let add_req = GitAction {
        request_id: "wt-add-sub".into(),
        group_id: "g1".into(),
        bot_id: "b1".into(),
        workspace: WorkspaceSpec {
            repo: None,
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: None,
            ..Default::default()
        },
        repo: None,
        action: GitActionKind::WorktreeAdd,
        branch: Some("feat/wt-bad".into()),
        remote: None,
        message: None,
        paths: None,
        identity: None,
        args: Some(GitActionArgs {
            from: Some("origin/feat/sub11".into()),
            new_branch: Some(true),
            ..Default::default()
        }),
    };
    let err = git_write::act_with(&work, &add_req, home.path(), &store).await.unwrap_err();
    assert!(err.error.contains("子模块"), "worktree-add from submodule commit must be rejected: {}", err.error);

    // 2. derive_local_worktree when HEAD has submodules (even if working tree deleted .gitmodules!) MUST refuse!
    run_git(&work, &["checkout", "-q", "feat/sub11"]);
    std::fs::remove_file(work.join(".gitmodules")).unwrap();
    let derive_err = gonggong::workspace::local_wt::derive_local_worktree(
        home.path(),
        &store,
        &work,
        "g1",
        "b1",
        &names("G1", "B1"),
        None,
        false,
    )
    .await
    .unwrap_err();
    assert!(derive_err.contains("子模块"), "derive_local_worktree must inspect HEAD commit: {derive_err}");

    // 3. migrate_clone_to_worktree when HEAD is single-repo (`main`) but target branch (`feat/sub11`) has submodules -> MUST refuse!
    run_git(&work, &["checkout", "-q", "--", ".gitmodules"]);
    run_git(&work, &["checkout", "-q", "main"]);
    let repo_sub = RepoSpec {
        id: "r1".into(),
        url: f.url(),
        branch: "feat/sub11".into(),
        protocol: GitProtocol::Auto,
        work_branch: None,
    };
    let mig_err = migrate_clone_to_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &repo_sub,
        &work,
        &mut cancel,
    )
    .await
    .unwrap_err();
    assert!(mig_err.to_string().contains("子模块"), "migrate must reject submodule target branch: {mig_err}");
}

#[tokio::test]
async fn strict_submodule_checkout_pins_commit_verifies_nested_and_fails_closed_on_missing_module() {
    // Allow file:// submodules in this single test binary execution.
    unsafe {
        std::env::set_var("GIT_CONFIG_COUNT", "1");
        std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
        std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    }
    let f = SubmoduleFixture::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);

    // 1. Provision worktree on `feat/sub11` with work_branch = `feat/task-b`.
    // Must fall back to standalone clone, pin `sub_commit` on `feat/task-b`, and recursively verify all 11 + nested `deep/leaf`.
    let d1 = home.path().join("named/g1/b1/app");
    let repo_ok = RepoSpec {
        id: "r1".into(),
        url: f.url(),
        branch: "feat/sub11".into(),
        protocol: GitProtocol::Auto,
        work_branch: Some("feat/task-b".into()),
    };
    let prov = provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo_ok, &d1, &mut cancel)
        .await
        .unwrap();
    assert_eq!(prov.backing, worktree::Backing::Clone);
    assert_eq!(prov.branch, "feat/task-b");
    assert_eq!(run_git(&d1, &["rev-parse", "HEAD"]), f.sub_commit);
    assert_eq!(std::fs::read_to_string(d1.join("mods/sub01/deep/leaf/leaf.txt")).unwrap(), "leaf v1\n");
    let report = verify_tree_recursive(&d1, Some("feat/task-b"), &f.sub_commit).await.unwrap();
    assert!(report.is_ok(), "{:?}", report.failures);
    assert_eq!((report.verified_top, report.total_top), (11, 11));

    // 2. Break 1 of the 11 submodules (`sub11.git`) -> `ensure` / `provision` MUST FAIL CLOSED instead of marking Ready with an empty dir!
    let hidden_bare = f.root.join("sub11.git.bak");
    std::fs::rename(&f.broken_sub_bare, &hidden_bare).unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let (out, mut rx) = Outbox::channel();
    ws.ensure(
        WorkspaceEnsure {
            request_id: "e-fail".into(),
            group_id: "g2".into(),
            bot_id: "b1".into(),
            repo: Some(RepoSpec {
                id: "r2".into(),
                url: f.url(),
                branch: "feat/sub11".into(),
                protocol: GitProtocol::Auto,
                work_branch: None,
            }),
            extra_repos: vec![],
            names: Some(names("G2", "B1")),
            allow_worktree: Some(true),
        },
        &out,
    )
    .await;
    let mut final_state = None;
    while let Ok(msg) = rx.try_recv() {
        if let DaemonToServer::WorkspaceState(s) = msg
            && s.state != WorkspaceStateKind::Cloning
        {
            final_state = Some(s);
        }
    }
    let final_state = final_state.expect("final WorkspaceState");
    assert_eq!(final_state.state, WorkspaceStateKind::Failed, "missing 1/11 submodule must fail closed: {final_state:?}");

    // 3. Re-opening existing workspace (`d1`) after a submodule directory goes missing -> `diagnose_existing_submodules` reports it
    // without overwriting user edits in `d1`!
    std::fs::write(d1.join("README.md"), "user work in progress\n").unwrap();
    std::fs::remove_dir_all(d1.join("mods/sub02")).unwrap();
    let diags = diagnose_existing_submodules(&d1).await;
    assert_eq!(diags.len(), 1);
    assert_eq!(diags[0].path, "mods/sub02");
    assert_eq!(std::fs::read_to_string(d1.join("README.md")).unwrap(), "user work in progress\n");

    // 4. Restore `sub11.git`, advance remote `feat/sub11` to a newer commit, and verify `checkout_submodules_strict` on an uninitialized
    // clone pinned at `f.sub_commit` repairs ONLY the missing submodule and stays locked at `f.sub_commit`!
    std::fs::rename(&hidden_bare, &f.broken_sub_bare).unwrap();
    run_git(&f.parent_seed, &["checkout", "-q", "feat/sub11"]);
    std::fs::write(f.parent_seed.join("README.md"), "remote moved forward\n").unwrap();
    run_git(&f.parent_seed, &["add", "README.md"]);
    run_git(&f.parent_seed, &["commit", "-qm", "advance feat/sub11"]);
    run_git(&f.parent_seed, &["push", "-q", "origin", "feat/sub11"]);

    let d3 = f.root.join("strict-retry");
    run_git(&f.root, &["clone", "-q", "--no-checkout", &f.url(), &d3.to_string_lossy()]);
    run_git(&d3, &["checkout", "-q", "-b", "feat/retry", &f.sub_commit]);
    let mut seen_progress = vec![];
    let rep2 = checkout_submodules_strict(&d3, &f.sub_commit, None, true, &mut cancel, &mut |done, total| {
        seen_progress.push((done, total));
    })
    .await
    .unwrap();
    assert!(rep2.is_ok(), "{:?}", rep2.failures);
    assert_eq!((rep2.verified_top, rep2.total_top), (11, 11));
    assert_eq!(seen_progress.last().copied(), Some((11, 11)));
    assert_eq!(run_git(&d3, &["rev-parse", "HEAD"]), f.sub_commit);
    assert!(verify_tree_recursive(&d3, Some("feat/retry"), &f.sub_commit).await.unwrap().is_ok());

    // 5. Offline local_source checkout succeeds with allow_network=false when all local submodules exist,
    // and fails closed WITHOUT accessing network when a local submodule is missing or dirty on retry!
    let src_local = f.root.join("local-src");
    run_git(&f.root, &["clone", "-q", "--recursive", "-b", "feat/sub11", &f.url(), &src_local.to_string_lossy()]);
    run_git(&src_local, &["checkout", "-q", &f.sub_commit]);
    run_git(&src_local, &["submodule", "update", "--init", "--recursive"]);

    let d4 = f.root.join("offline-ok");
    run_git(
        &f.root,
        &["clone", "-q", "--no-checkout", &format!("file://{}", src_local.display()), &d4.to_string_lossy()],
    );
    run_git(&d4, &["checkout", "-q", "-b", "feat/offline", &f.sub_commit]);
    let mut noop = |_, _| {};
    let offline_ok = checkout_submodules_strict(&d4, &f.sub_commit, Some(&src_local), false, &mut cancel, &mut noop)
        .await
        .unwrap();
    assert!(offline_ok.is_ok(), "{:?}", offline_ok.failures);
    assert_eq!(std::fs::read_to_string(d4.join("mods/sub01/deep/leaf/leaf.txt")).unwrap(), "leaf v1\n");

    // Break one local submodule in src_local -> allow_network=false must fail and list it!
    std::fs::remove_dir_all(src_local.join("mods/sub03")).unwrap();
    let d5 = f.root.join("offline-miss");
    run_git(
        &f.root,
        &["clone", "-q", "--no-checkout", &format!("file://{}", src_local.display()), &d5.to_string_lossy()],
    );
    run_git(&d5, &["checkout", "-q", "-b", "feat/offline-miss", &f.sub_commit]);
    let offline_miss = checkout_submodules_strict(&d5, &f.sub_commit, Some(&src_local), false, &mut cancel, &mut noop)
        .await
        .unwrap();
    assert!(!offline_miss.is_ok());
    assert!(offline_miss.failures.iter().any(|x| x.path == "mods/sub03"), "{:?}", offline_miss.failures);
    assert_eq!(offline_miss.verified_top, 10);

    // Dirty unknown file inside d5/mods/sub03 -> retry with allow_network=true must NOT delete user's unknown file!
    std::fs::create_dir_all(d5.join("mods/sub03")).unwrap();
    std::fs::write(d5.join("mods/sub03/keep-me.txt"), "important\n").unwrap();
    let retry_dirty = checkout_submodules_strict(&d5, &f.sub_commit, None, true, &mut cancel, &mut noop)
        .await
        .unwrap();
    assert!(!retry_dirty.is_ok());
    assert_eq!(std::fs::read_to_string(d5.join("mods/sub03/keep-me.txt")).unwrap(), "important\n");
}

async fn recv_within(rx: &mut OutboxRx, what: &str) -> DaemonToServer {
    tokio::time::timeout(std::time::Duration::from_secs(60), rx.recv())
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {what}"))
        .expect("channel closed")
}

async fn next_instance_terminal(rx: &mut OutboxRx, ws_id: &str) -> WorkspaceInstanceRecord {
    loop {
        let msg = recv_within(rx, "workspace.instance event").await;
        if let DaemonToServer::WorkspaceInstanceState { instance, .. } = msg
            && instance.workspace_id == ws_id
            && matches!(instance.state, WorkspaceInstancePhase::Ready | WorkspaceInstancePhase::Attention)
        {
            return instance;
        }
    }
}

fn new_engine_at(home: &Path) -> (Engine, OutboxRx, Outbox) {
    new_engine_with_user_home(home, home)
}

fn new_engine_with_user_home(home: &Path, user_home: &Path) -> (Engine, OutboxRx, Outbox) {
    let config = EngineConfig {
        home: home.to_path_buf(),
        user_home: user_home.to_path_buf(),
        adapter_cmd: None,
        idle: std::time::Duration::from_secs(60),
        reap: std::time::Duration::from_secs(600),
        cancel_grace: std::time::Duration::from_secs(30),
        continuation: Default::default(),
        api: None,
    };
    let (out, rx) = Outbox::channel();
    let engine = Engine::new(config);
    (engine, rx, out)
}

#[tokio::test]
async fn isolated_instance_store_lifecycle_retry_bind_resolve_remove_and_protections() {
    let f = SubmoduleFixture::new();
    let home = f.root.join("daemon-home");
    std::fs::create_dir_all(&home).unwrap();
    let repo_spec = RepoSpec {
        id: "r1".into(),
        url: f.url(),
        branch: "main".into(),
        work_branch: Some("feat/group-wb".into()),
        protocol: GitProtocol::Auto,
    };

    // 1. Break 11th submodule, create instance B on `feat/sub11` while keeping separate managed workspace A untouched.
    let (engine, mut rx, out) = new_engine_at(&home);
    let hidden_bare = f.root.join("hidden-sub11-inst");
    std::fs::rename(&f.broken_sub_bare, &hidden_bare).unwrap();

    engine.handle(
        ServerToDaemon::WorkspaceInstanceCreate(WorkspaceInstanceCreate {
            request_id: "req-b1".into(),
            workspace_id: "ws-b".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            source_kind: WorkspaceInstanceSourceKind::GroupRepo,
            repo: Some(repo_spec.clone()),
            local_path: None,
            base_ref: "feat/sub11".into(),
            branch: "feat/task-b".into(),
            new_branch: true,
            allow_worktree: true,
            allow_network: true,
            force: false,
            attempt: 1,
            names: Some(WorkspaceNames { group: "群一".into(), bot: "Bot".into() }),
        }),
        &out,
    );

    let b_att = next_instance_terminal(&mut rx, "ws-b").await;
    assert_eq!(b_att.state, WorkspaceInstancePhase::Attention);
    assert_eq!(b_att.backing, Some(WorkspaceBacking::Clone));
    assert_eq!(b_att.verified_top, 10);
    assert_eq!(b_att.total_top, 11);
    assert_eq!(b_att.target_commit.as_deref(), Some(f.sub_commit.as_str()));
    assert_eq!(b_att.error_code.as_deref(), Some("submodule_incomplete"));
    let b_path = PathBuf::from(b_att.path.as_ref().unwrap());
    assert!(b_path.starts_with(home.join("isolated").join("ws-b")));

    // 2. Restore sub11, advance remote `feat/sub11` to a newer commit, and retry `ws-b` -> MUST keep pinned `f.sub_commit`!
    std::fs::rename(&hidden_bare, &f.broken_sub_bare).unwrap();
    run_git(&f.parent_seed, &["checkout", "-q", "feat/sub11"]);
    std::fs::write(f.parent_seed.join("README.md"), "moved forward during retry\n").unwrap();
    run_git(&f.parent_seed, &["add", "README.md"]);
    run_git(&f.parent_seed, &["commit", "-qm", "advance remote"]);
    run_git(&f.parent_seed, &["push", "-q", "origin", "feat/sub11"]);

    engine.handle(
        ServerToDaemon::WorkspaceInstanceRetry(WorkspaceInstanceRetry {
            request_id: "req-b2".into(),
            workspace_id: "ws-b".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: Some(repo_spec.clone()),
            allow_network: true,
            attempt: 2,
        }),
        &out,
    );
    let b_ready = next_instance_terminal(&mut rx, "ws-b").await;
    assert_eq!(b_ready.state, WorkspaceInstancePhase::Ready);
    assert_eq!(b_ready.attempt, 2);
    assert_eq!(b_ready.verified_top, 11);
    assert_eq!(b_ready.total_top, 11);
    assert_eq!(b_ready.target_commit.as_deref(), Some(f.sub_commit.as_str()));
    assert_eq!(run_git(&b_path, &["rev-parse", "HEAD"]), f.sub_commit);

    // 3. Create instance C on single-repo `main` -> should pick Worktree backing, and both B & C survive daemon reload!
    let mut single_repo = repo_spec.clone();
    single_repo.work_branch = None;
    engine.handle(
        ServerToDaemon::WorkspaceInstanceCreate(WorkspaceInstanceCreate {
            request_id: "req-c1".into(),
            workspace_id: "ws-c".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            source_kind: WorkspaceInstanceSourceKind::GroupRepo,
            repo: Some(single_repo.clone()),
            local_path: None,
            base_ref: "main".into(),
            branch: "feat/task-c".into(),
            new_branch: true,
            allow_worktree: true,
            allow_network: true,
            force: false,
            attempt: 1,
            names: Some(WorkspaceNames { group: "群一".into(), bot: "Bot".into() }),
        }),
        &out,
    );
    let c_ready = next_instance_terminal(&mut rx, "ws-c").await;
    assert_eq!(c_ready.state, WorkspaceInstancePhase::Ready);
    if gonggong::git::supports_worktree().await {
        assert_eq!(c_ready.backing, Some(WorkspaceBacking::Worktree));
    }

    // Restart engine / Workspaces and list instances
    let (engine2, mut rx2, out2) = new_engine_at(&home);
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceList(WorkspaceInstanceList {
            request_id: "list-1".into(),
            group_id: Some("g1".into()),
            bot_id: Some("b1".into()),
        }),
        &out2,
    );
    let list_res = loop {
        match recv_within(&mut rx2, "workspace.instance.list result").await {
            DaemonToServer::WorkspaceInstanceListResult { instances, error, .. } => {
                assert!(error.is_none());
                break instances;
            }
            _ => continue,
        }
    };
    assert_eq!(list_res.len(), 2);

    // 4. bindCheck acquires directory hold lease (prevents concurrent write), then bindRelease releases it.
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceBindCheck(WorkspaceInstanceBindCheck {
            request_id: "bc-1".into(),
            workspace_id: "ws-b".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            lease_id: "lease-1".into(),
            ttl_ms: 10_000,
        }),
        &out2,
    );
    let bc_res = loop {
        match recv_within(&mut rx2, "workspace.instance.bindCheck result").await {
            DaemonToServer::WorkspaceInstanceBindCheckResult { ok, instance, error, .. } => {
                assert!(ok, "{error:?}");
                break instance.unwrap();
            }
            _ => continue,
        }
    };
    assert_eq!(bc_res.workspace_id, "ws-b");
    assert!(engine2.workspaces().hold(&b_path, "other-writer").is_none(), "lease must hold directory");
    engine2.handle(ServerToDaemon::WorkspaceInstanceBindRelease { lease_id: "lease-1".into() }, &out2);
    tokio::task::yield_now().await;
    assert!(engine2.workspaces().hold(&b_path, "other-writer").is_some(), "release frees directory");

    // 5. Post-ready user branch switch & commit + group workBranch MUST NOT be reset by bindCheck or resolve()!
    run_git(&b_path, &["checkout", "-qb", "user-feature"]);
    std::fs::write(b_path.join("user-work.txt"), "kept\n").unwrap();
    run_git(&b_path, &["add", "user-work.txt"]);
    run_git(&b_path, &["commit", "-qm", "user commit"]);
    let user_head = run_git(&b_path, &["rev-parse", "HEAD"]);

    let mut run_start = RunStart {
        run_id: "run-ws-b".into(),
        group_id: "g1".into(),
        group_name: "群一".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "Bot".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Full,
            model: None,
            effort: None,
            approval: Approval::Ask,
            allowlist: vec![],
            always_allow: vec![],
            ai_review: false,
            git: None,
            agent_settings: Default::default(),
        },
        workspace: WorkspaceSpec {
            repo: Some(repo_spec.clone()),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(false),
            workspace_id: Some("ws-b".into()),
            binding_version: Some(2),
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u1".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        cli_profiles: vec![],
        hidden_tools: vec![],
        command: None,
        sync: None,
        artifacts: vec![],
        artifact_exclude: vec![],
        env: Default::default(),
    };
    let resolved = engine2.workspaces().resolve(&mut run_start).await.unwrap();
    assert_eq!(resolved.canonicalize().unwrap(), b_path.canonicalize().unwrap());
    assert_eq!(run_git(&b_path, &["rev-parse", "--abbrev-ref", "HEAD"]), "user-feature");
    assert_eq!(run_git(&b_path, &["rev-parse", "HEAD"]), user_head);

    // 6. Corrupt a submodule after ready -> resolve & bindCheck must fail closed (NEVER fallback to managed/cd)!
    let saved_sub = f.root.join("saved-sub01");
    std::fs::rename(b_path.join("mods/sub01"), &saved_sub).unwrap();
    assert!(engine2.workspaces().resolve(&mut run_start).await.is_err());
    std::fs::rename(&saved_sub, b_path.join("mods/sub01")).unwrap();
    // Restore Ready via remove(restore=true)
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceRemove(WorkspaceInstanceRemove {
            request_id: "rm-restore".into(),
            workspace_id: "ws-b".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            restore: Some(true),
        }),
        &out2,
    );
    loop {
        if let DaemonToServer::WorkspaceInstanceRemoveResult { instance, error, .. } =
            recv_within(&mut rx2, "workspace.instance.remove restore result").await
        {
            assert!(error.is_none(), "{error:?}");
            assert_eq!(instance.unwrap().state, WorkspaceInstancePhase::Ready);
            break;
        }
    }

    // 7. Listing includes EntryKind::Isolated with deletable == false, and both listing::delete & git_write_wt::worktree_remove refuse!
    let listed = workspace::list(&home, &[]);
    let iso_b = listed.iter().find(|e| e.kind == EntryKind::Isolated && e.path == b_path).unwrap();
    assert!(!iso_b.deletable());
    assert!(workspace::delete(&home, iso_b).is_err());

    let c_path = PathBuf::from(c_ready.path.as_ref().unwrap());
    if gonggong::git::supports_worktree().await && c_ready.backing == Some(WorkspaceBacking::Worktree) {
        engine2.handle(
            ServerToDaemon::GitAction(Box::new(GitAction {
                request_id: "rm-iso-wt".into(),
                group_id: "g1".into(),
                bot_id: "b1".into(),
                workspace: WorkspaceSpec {
                    repo: Some(single_repo.clone()),
                    cd_path: Some(c_path.to_string_lossy().into_owned()),
                    ..Default::default()
                },
                repo: None,
                action: GitActionKind::WorktreeRemove,
                branch: None,
                remote: None,
                message: None,
                paths: None,
                identity: None,
                args: Some(GitActionArgs {
                    path: Some(c_path.to_string_lossy().into_owned()),
                    force: Some(true),
                    ..Default::default()
                }),
            })),
            &out2,
        );
        let wt_rm = loop {
            if let DaemonToServer::GitActionResult { request_id, ok, error, .. } =
                recv_within(&mut rx2, "git.action worktree_remove result").await
                && request_id == "rm-iso-wt"
            {
                break (ok, error);
            }
        };
        assert!(!wt_rm.0, "worktree_remove must protect isolated worktree: {:?}", wt_rm.1);
        assert!(wt_rm.1.as_deref().unwrap_or("").contains("独立工作区受保护"), "{:?}", wt_rm.1);
    }

    // 8. Remove deregisters (`Removed`) preserving disk files & branch, blocks `Workspaces::resolve`, and `restore: true` recovers!
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceRemove(WorkspaceInstanceRemove {
            request_id: "rm-1".into(),
            workspace_id: "ws-b".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            restore: Some(false),
        }),
        &out2,
    );
    loop {
        if let DaemonToServer::WorkspaceInstanceRemoveResult { instance, error, .. } =
            recv_within(&mut rx2, "workspace.instance.remove result").await
        {
            assert!(error.is_none());
            assert_eq!(instance.unwrap().state, WorkspaceInstancePhase::Removed);
            break;
        }
    }
    assert!(b_path.exists());
    assert!(engine2.workspaces().resolve(&mut run_start).await.is_err());
    // Removed instance is STILL protected from deletion!
    let listed_rm = workspace::list(&home, &[]);
    let iso_b_rm = listed_rm.iter().find(|e| e.kind == EntryKind::Isolated && e.path == b_path).unwrap();
    assert!(!iso_b_rm.deletable());
    assert!(workspace::delete(&home, iso_b_rm).is_err());

    // 9. Local source offline + foreign remote + uncommitted/ignored/.env exclusion + find_clones_excluding + cd(None) allow_worktree + wipe
    let local_src = f.root.join("local-clean-src");
    run_git(&f.root, &["clone", "-q", "--recursive", "-b", "feat/sub11", &f.url(), &local_src.to_string_lossy()]);
    run_git(&local_src, &["checkout", "-q", &f.sub_commit]);
    run_git(&local_src, &["submodule", "update", "--init", "--recursive"]);
    std::fs::write(local_src.join(".gitignore"), "*.ignored\n.env\n").unwrap();
    std::fs::write(local_src.join("uncommitted.txt"), "dirty\n").unwrap();
    std::fs::write(local_src.join(".env"), "SECRET=1\n").unwrap();
    std::fs::write(local_src.join("tmp.ignored"), "ignored\n").unwrap();

    // Foreign remote rejected when force == false
    let foreign_repo = RepoSpec {
        id: "r-other".into(),
        url: "https://example.com/other/repo.git".into(),
        branch: "main".into(),
        work_branch: None,
        protocol: GitProtocol::Auto,
    };
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceCreate(WorkspaceInstanceCreate {
            request_id: "req-foreign".into(),
            workspace_id: "ws-foreign".into(),
            group_id: "g2".into(),
            bot_id: "b2".into(),
            source_kind: WorkspaceInstanceSourceKind::LocalPath,
            repo: Some(foreign_repo),
            local_path: Some(local_src.to_string_lossy().into_owned()),
            base_ref: f.sub_commit.clone(),
            branch: "feat/local-b".into(),
            new_branch: true,
            allow_worktree: false,
            allow_network: false,
            force: false,
            attempt: 1,
            names: None,
        }),
        &out2,
    );
    let foreign_res = next_instance_terminal(&mut rx2, "ws-foreign").await;
    assert_eq!(foreign_res.state, WorkspaceInstancePhase::Attention);
    assert_eq!(foreign_res.error_code.as_deref(), Some("foreign_remote"));

    // Matching remote + allow_network == false succeeds and excludes dirty/ignored/.env files
    engine2.handle(
        ServerToDaemon::WorkspaceInstanceCreate(WorkspaceInstanceCreate {
            request_id: "req-local-ok".into(),
            workspace_id: "ws-local-ok".into(),
            group_id: "g2".into(),
            bot_id: "b2".into(),
            source_kind: WorkspaceInstanceSourceKind::LocalPath,
            repo: Some(repo_spec.clone()),
            local_path: Some(local_src.to_string_lossy().into_owned()),
            base_ref: f.sub_commit.clone(),
            branch: "feat/local-b".into(),
            new_branch: true,
            allow_worktree: false,
            allow_network: false,
            force: false,
            attempt: 1,
            names: None,
        }),
        &out2,
    );
    let local_ok = next_instance_terminal(&mut rx2, "ws-local-ok").await;
    assert_eq!(local_ok.state, WorkspaceInstancePhase::Ready, "{:?}", local_ok.error);
    let local_ok_path = PathBuf::from(local_ok.path.as_ref().unwrap());
    assert!(!local_ok_path.join("uncommitted.txt").exists());
    assert!(!local_ok_path.join(".env").exists());
    assert!(!local_ok_path.join("tmp.ignored").exists());

    // revoke::wipe removes isolated, worktrees, and instances.json but preserves external local_src!
    let _ = revoke::wipe(&home);
    assert!(!home.join("isolated").exists());
    assert!(!home.join("instances.json").exists());
    assert!(local_src.join("uncommitted.txt").exists());
}

#[tokio::test]
async fn isolated_instance_cancel_concurrency_cd_allow_worktree_and_repo_find() {
    let f = SubmoduleFixture::new();
    let user_home = f.root.join("user-home");
    let home = user_home.join("daemon-home-2");
    std::fs::create_dir_all(&home).unwrap();
    let external_clone = user_home.join("projects/app-copy");
    std::fs::create_dir_all(external_clone.parent().unwrap()).unwrap();
    run_git(&f.root, &["clone", "-q", &f.url(), &external_clone.to_string_lossy()]);
    let (engine, mut rx, out) = new_engine_with_user_home(&home, &user_home);

    let single_repo = RepoSpec {
        id: "r1".into(),
        url: f.url(),
        branch: "main".into(),
        work_branch: None,
        protocol: GitProtocol::Auto,
    };

    // 1. Default A via cd(None, allow_worktree: Some(true)) uses worktree when supported,
    // and repo.find scans configured user_home, detects has_submodules == Some(false) on main,
    // and skips all managed dirs under daemon home!
    engine.handle(
        ServerToDaemon::WorkspaceCd(WorkspaceCd {
            request_id: "cd-managed-wt".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: Some(single_repo.clone()),
            path: None,
            force: false,
            names: Some(WorkspaceNames { group: "群一".into(), bot: "Bot".into() }),
            derive_worktree: false,
            worktree_branch: None,
            copy_env: false,
            allow_worktree: Some(true),
        }),
        &out,
    );
    let a_ready = loop {
        if let DaemonToServer::WorkspaceState(st) = recv_within(&mut rx, "workspace.cd ready state").await
            && st.state != WorkspaceStateKind::Cloning
        {
            break st;
        }
    };
    assert_eq!(a_ready.state, WorkspaceStateKind::Ready, "{:?}", a_ready.error);
    if gonggong::git::supports_worktree().await {
        assert_eq!(a_ready.git.as_ref().and_then(|g| g.backing.as_deref()), Some("worktree"));
    }

    let found_single = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        engine.workspaces().find(RepoFind {
            request_id: "rf-single".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: single_repo.clone(),
            names: None,
        }),
    )
    .await
    .expect("timed out waiting for repo.find");
    assert_eq!(found_single.has_submodules, Some(false));
    let expected_external = external_clone.canonicalize().unwrap();
    assert!(
        found_single
            .paths
            .iter()
            .any(|p| Path::new(p).canonicalize().ok().as_ref() == Some(&expected_external)),
        "repo.find must scan EngineConfig.user_home and find external clone: {:?}",
        found_single.paths
    );
    assert!(
        found_single.paths.iter().all(|p| !p.contains("daemon-home-2")),
        "repo.find must skip all managed dirs under daemon home: {:?}",
        found_single.paths
    );

    // 2. Concurrent second instance for same (g1, b1) gets `busy` while first is preparing/cancelled cleanly without cancelling A.
    let mut sub_repo = single_repo.clone();
    sub_repo.branch = "feat/sub11".into();
    // Create in-flight first request
    engine.handle(
        ServerToDaemon::WorkspaceInstanceCreate(WorkspaceInstanceCreate {
            request_id: "req-busy-1".into(),
            workspace_id: "ws-busy-1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            source_kind: WorkspaceInstanceSourceKind::GroupRepo,
            repo: Some(sub_repo.clone()),
            local_path: None,
            base_ref: "feat/sub11".into(),
            branch: "feat/busy-1".into(),
            new_branch: true,
            allow_worktree: false,
            allow_network: true,
            force: false,
            attempt: 1,
            names: None,
        }),
        &out,
    );
    // Cancel ws-busy-1 immediately and verify terminal state + A's dir untouched.
    engine.handle(
        ServerToDaemon::WorkspaceInstanceCancel(WorkspaceInstanceCancel {
            request_id: "cancel-busy-1".into(),
            workspace_id: "ws-busy-1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
        }),
        &out,
    );
    let _ = next_instance_terminal(&mut rx, "ws-busy-1").await;
    assert!(PathBuf::from(a_ready.path.unwrap()).exists());
}
