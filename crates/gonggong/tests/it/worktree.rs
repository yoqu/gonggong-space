//! Phase 1 Stage 1 TDD tests: Git worktree bare cache, lifecycle, edge cases, and safety primitives.
use gonggong::engine::{Engine, EngineConfig};
use gonggong::git;
use gonggong::git_ops;
use gonggong::git_write;
use gonggong::local::{self, Decision, Rules};
use gonggong::protocol::*;
use gonggong::service::{Handler, Outbox};
use gonggong::workspace::worktree::{
    self, Backing, RepoStore, WorktreeError, cache_dir, cache_key, ensure_cache, maybe_switch_work_branch,
    migrate_clone_to_worktree, provision_worktree, read_records, remove_worktree, repair_worktree, repos_root,
    sweep_idle_caches,
};
use gonggong::workspace::{self, EntryKind, EntryState, Workspaces, changes, list};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};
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
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?} in {}: {}", dir.display(), String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

struct TestRemote {
    root: tempfile::TempDir,
}

impl TestRemote {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        run_git(root.path(), &["init", "-q", "--bare", "-b", "main", "remote.git"]);
        run_git(root.path(), &["clone", "-q", "remote.git", "seed"]);
        let r = Self { root };
        r.commit("README.md", "# demo\n");
        r
    }

    fn bare(&self) -> PathBuf {
        self.root.path().join("remote.git")
    }

    fn url(&self) -> String {
        format!("file://{}", self.bare().display())
    }

    fn seed(&self) -> PathBuf {
        self.root.path().join("seed")
    }

    fn commit(&self, file: &str, body: &str) {
        let seed = self.seed();
        std::fs::write(seed.join(file), body).unwrap();
        run_git(&seed, &["add", "-A"]);
        run_git(&seed, &["commit", "-qm", file]);
        run_git(&seed, &["push", "-q", "origin", "HEAD:main"]);
    }

    fn push_branch(&self, branch: &str, file: &str, body: &str) {
        let seed = self.seed();
        run_git(&seed, &["checkout", "-qb", branch]);
        std::fs::write(seed.join(file), body).unwrap();
        run_git(&seed, &["add", "-A"]);
        run_git(&seed, &["commit", "-qm", file]);
        run_git(&seed, &["push", "-q", "origin", branch]);
        run_git(&seed, &["checkout", "-q", "main"]);
    }

    fn spec(&self, id: &str, work_branch: Option<&str>) -> RepoSpec {
        RepoSpec {
            id: id.into(),
            url: self.url(),
            branch: "main".into(),
            protocol: GitProtocol::Auto,
            work_branch: work_branch.map(String::from),
        }
    }
}

fn names(group: &str, bot: &str) -> WorkspaceNames {
    WorkspaceNames { group: group.into(), bot: bot.into() }
}

#[tokio::test]
async fn git_version_and_path_helpers_handle_linked_worktrees() {
    assert_eq!(git::parse_git_version("git version 2.54.0 (Apple Git-157)"), Some((2, 54)));
    assert_eq!(git::parse_git_version("git version 2.30.1.windows.1"), Some((2, 30)));
    assert_eq!(git::parse_git_version("git version 2.29.0"), Some((2, 29)));
    assert_eq!(git::parse_git_version("not git"), None);
    assert!(git::supports_worktree().await);

    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let dir = home.path().join("named/支付组/小码/remote");
    let prov = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("支付组", "小码"),
        &remote.spec("r1", None),
        &dir,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(prov.backing, Backing::Worktree);
    assert!(git::is_linked_worktree(&dir));
    assert!(!git::is_linked_worktree(&remote.seed()));

    let git_dir = git::resolve_git_dir(&dir).unwrap();
    let common_dir = git::resolve_common_dir(&dir).unwrap();
    assert_ne!(git_dir, common_dir);
    assert_eq!(common_dir.canonicalize().unwrap(), cache_dir(home.path(), &remote.url()).canonicalize().unwrap());

    let listed = git::worktree_list(&common_dir).await.unwrap();
    assert!(listed.iter().any(|e| e.bare));
    assert!(listed.iter().any(|e| !e.bare && e.path.canonicalize().ok() == dir.canonicalize().ok()));
}

#[tokio::test]
async fn bare_cache_init_sets_sentinel_head_clears_local_heads_and_avoids_worktree_config() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let repo = remote.spec("r1", None);
    let cache = ensure_cache(home.path(), &store, &repo, &mut cancel).await.unwrap();

    // Unborn sentinel under refs/heads/ (git 2.54 edge case: outside refs/heads/ breaks worktree add).
    assert_eq!(run_git(&cache, &["symbolic-ref", "HEAD"]), "refs/heads/gg-cache-head");
    // No local refs/heads/* frozen by bare clone.
    assert_eq!(run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/heads/"]), "");
    // Remote refs populated under refs/remotes/origin/*.
    assert!(
        run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"])
            .contains("refs/remotes/origin/main")
    );
    // core.autocrlf = false, and extensions.worktreeConfig MUST NOT be set (breaks linked worktrees with core.bare=true).
    assert_eq!(run_git(&cache, &["config", "--get", "core.autocrlf"]), "false");
    let wt_cfg = Command::new("git")
        .args(["-C", &cache.to_string_lossy(), "config", "--get", "extensions.worktreeConfig"])
        .output()
        .unwrap();
    assert!(!wt_cfg.status.success(), "extensions.worktreeConfig must not be set");
}

#[tokio::test]
async fn work_branch_derivation_handles_default_same_group_and_cross_group_conflicts() {
    let remote = TestRemote::new();
    remote.push_branch("feat/pay", "pay.txt", "v1\n");
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);

    // 1. Default branch (work_branch = None): ASCII-safe, --no-track (no upstream), collision suffix -2.
    let d1 = home.path().join("named/alpha/bot1/remote");
    let p1 = provision_worktree(
        home.path(),
        &store,
        "g-alpha",
        "b-one",
        &names("Alpha Team", "Bot One"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(p1.branch, "gg/alpha-team-bot-one");
    assert_eq!(run_git(&d1, &["symbolic-ref", "--short", "HEAD"]), "gg/alpha-team-bot-one");
    let upstream =
        Command::new("git").args(["-C", &d1.to_string_lossy(), "rev-parse", "--abbrev-ref", "@{u}"]).output().unwrap();
    assert!(!upstream.status.success(), "default gg/* branch must use --no-track");

    // Non-ASCII names fall back to gg/<groupId8>-<botId8>.
    let d_zh = home.path().join("named/支付组/小码/remote");
    let p_zh = provision_worktree(
        home.path(),
        &store,
        "grp123456789",
        "bot987654321",
        &names("支付组", "小码"),
        &remote.spec("r2", None),
        &d_zh,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(p_zh.branch, "gg/grp12345-bot98765");

    // 2. Explicit work_branch existing on remote -> first bot in group gets feat/pay tracking origin/feat/pay.
    let d2 = home.path().join("named/g2/b1/remote");
    let p2 = provision_worktree(
        home.path(),
        &store,
        "g2",
        "b1",
        &names("Pay", "Coder"),
        &remote.spec("r3", Some("feat/pay")),
        &d2,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(p2.branch, "feat/pay");
    assert_eq!(run_git(&d2, &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/feat/pay");
    assert!(d2.join("pay.txt").is_file());

    // 3. Same-group sibling bot -> derives feat/pay--reviewer (--no-track), starting from refs/heads/feat/pay.
    std::fs::write(d2.join("pay.txt"), "v2\n").unwrap();
    run_git(&d2, &["add", "pay.txt"]);
    run_git(&d2, &["commit", "-qm", "local on feat/pay"]);
    let head_d2 = run_git(&d2, &["rev-parse", "HEAD"]);

    let d2_sib = home.path().join("named/g2/b2/remote");
    let p2_sib = provision_worktree(
        home.path(),
        &store,
        "g2",
        "b2",
        &names("Pay", "Reviewer"),
        &remote.spec("r3", Some("feat/pay")),
        &d2_sib,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(p2_sib.branch, "feat/pay--reviewer");
    assert_eq!(run_git(&d2_sib, &["rev-parse", "HEAD"]), head_d2, "starts from sibling's refs/heads/<wb>");
    let up = Command::new("git")
        .args(["-C", &d2_sib.to_string_lossy(), "rev-parse", "--abbrev-ref", "@{u}"])
        .output()
        .unwrap();
    assert!(!up.status.success(), "same-group derived branch must use --no-track");

    // 4. Cross-group collision -> BranchInUse error (never borrows across groups!).
    let d3 = home.path().join("named/g3/b1/remote");
    let err = provision_worktree(
        home.path(),
        &store,
        "g3",
        "b1",
        &names("Other", "Bot"),
        &remote.spec("r4", Some("feat/pay")),
        &d3,
        &mut cancel,
    )
    .await
    .unwrap_err();
    match err {
        WorktreeError::BranchInUse { branch, holder_path } => {
            assert_eq!(branch, "feat/pay");
            assert_eq!(holder_path.canonicalize().unwrap(), d2.canonicalize().unwrap());
        }
        other => panic!("expected BranchInUse, got {other:?}"),
    }
    assert!(!d3.exists());
}

#[tokio::test]
async fn maybe_switch_work_branch_switches_only_when_clean_and_on_assigned_branch() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let dir = home.path().join("named/g1/b1/remote");
    let key = gonggong::layout::key("g1", "b1", Some("r1"));
    provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", Some("feat/a")),
        &dir,
        &mut cancel,
    )
    .await
    .unwrap();

    // Clean and on assigned branch -> switches to feat/b and updates worktrees.json.
    let n = names("G1", "B1");
    let switched = maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/b")))
        .await
        .unwrap();
    assert!(switched);
    assert_eq!(run_git(&dir, &["symbolic-ref", "--short", "HEAD"]), "feat/b");
    assert_eq!(read_records(home.path())[&key].assigned_branch, "feat/b");

    // Same configured work_branch when dirty -> Ok(false) (no branch hopping, no error).
    std::fs::write(dir.join("dirty.txt"), "wip").unwrap();
    let switched = maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/b")))
        .await
        .unwrap();
    assert!(!switched);

    // Changed work_branch when dirty -> explicit error instead of silent ignore, worktree untouched.
    let err = maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/c")))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("未提交修改"), "expected dirty error, got: {err}");
    assert_eq!(run_git(&dir, &["symbolic-ref", "--short", "HEAD"]), "feat/b");
    std::fs::remove_file(dir.join("dirty.txt")).unwrap();

    // User switched away from assigned branch: unchanged work_branch stays Ok(false), changed work_branch errors!
    run_git(&dir, &["switch", "-qc", "manual-branch"]);
    assert!(
        !maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/b")))
            .await
            .unwrap()
    );
    let err = maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/d")))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("manual-branch"), "expected branch mismatch error, got: {err}");
    assert_eq!(run_git(&dir, &["symbolic-ref", "--short", "HEAD"]), "manual-branch");

    // Once user manually switches to the target work_branch, metadata catches up cleanly with Ok(false).
    run_git(&dir, &["switch", "-qc", "feat/d"]);
    assert!(
        !maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", Some("feat/d")))
            .await
            .unwrap()
    );
    assert_eq!(read_records(home.path())[&key].configured_work_branch.as_deref(), Some("feat/d"));
    assert_eq!(read_records(home.path())[&key].assigned_branch, "feat/d");

    // Clearing work_branch to None updates metadata cleanly without switching.
    assert!(
        !maybe_switch_work_branch(home.path(), &store, &key, &n, &dir, &remote.spec("r1", None))
            .await
            .unwrap()
    );
    assert_eq!(read_records(home.path())[&key].configured_work_branch, None);
}

#[tokio::test]
async fn gc_turn_pin_under_refs_gonggong_survives_sibling_gc_even_with_dangling_refs_worktree() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let p1 = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    let cache = cache_dir(home.path(), &remote.url());

    // Create a scratch tree object (like turn snapshot) not reachable from any branch.
    std::fs::write(d1.join("untracked-turn.txt"), "turn-data\n").unwrap();
    let blob = run_git(&d1, &["hash-object", "-w", "untracked-turn.txt"]);
    // Simulate a dangling refs/worktree/fake (the git 2.54 bug that breaks refs/worktree/* pins).
    let wt_git_dir = git::resolve_git_dir(&d1).unwrap();
    std::fs::create_dir_all(wt_git_dir.join("refs/worktree")).unwrap();
    std::fs::write(wt_git_dir.join("refs/worktree/dangling"), "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n").unwrap();

    // Pin under refs/gonggong/<wtId>/turn/<runId>/0 (shared namespace, immune to refs/worktree bug).
    git::pin_turn_tree(&d1, &p1.wt_id, "run1", 0, &blob).await.unwrap();
    run_git(&cache, &["gc", "--prune=now", "--quiet"]);
    assert_eq!(run_git(&d1, &["cat-file", "-t", &blob]), "blob", "pinned object must survive aggressive gc");

    // Unpin single run.
    git::unpin_turn_trees(&d1, &p1.wt_id, "run1").await;
    assert_eq!(run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/gonggong/"]), "");

    // Startup sweep removes all refs/gonggong/*/turn/*.
    git::pin_turn_tree(&d1, &p1.wt_id, "run2", 0, &blob).await.unwrap();
    gonggong::janitor::sweep_all_turn_pins(home.path()).await;
    assert_eq!(run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/gonggong/"]), "");
}

#[tokio::test]
async fn unexclude_keeps_shared_pattern_while_any_sibling_worktree_has_the_path() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &remote.spec("r1", None), &d1, &mut cancel)
        .await
        .unwrap();
    provision_worktree(home.path(), &store, "g2", "b1", &names("G2", "B1"), &remote.spec("r2", None), &d2, &mut cancel)
        .await
        .unwrap();

    git::exclude(&d1, "/.agents/skills/demo").await.unwrap();
    std::fs::create_dir_all(d2.join(".agents/skills/demo")).unwrap();
    // Sibling d2 still has `.agents/skills/demo`: unexclude from d1 must keep the line.
    git::unexclude(&d1, "/.agents/skills/demo").await.unwrap();
    let exclude_file = git::resolve_common_dir(&d1).unwrap().join("info/exclude");
    assert!(std::fs::read_to_string(&exclude_file).unwrap().contains("/.agents/skills/demo"));

    // Once sibling removes it, unexclude removes the line.
    std::fs::remove_dir_all(d2.join(".agents")).unwrap();
    git::unexclude(&d1, "/.agents/skills/demo").await.unwrap();
    assert!(!std::fs::read_to_string(&exclude_file).unwrap().contains("/.agents/skills/demo"));
}

#[tokio::test]
async fn listing_changes_counts_only_head_unpushed_on_linked_worktree() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    let d2 = gonggong::layout::assign(home.path(), "g2/b1/r2", &names("G2", "B1"), "remote").unwrap();
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &remote.spec("r1", None), &d1, &mut cancel)
        .await
        .unwrap();
    provision_worktree(home.path(), &store, "g2", "b1", &names("G2", "B1"), &remote.spec("r2", None), &d2, &mut cancel)
        .await
        .unwrap();

    // Sibling d2 makes 2 local commits; d1 makes 0.
    for f in ["x1.txt", "x2.txt"] {
        std::fs::write(d2.join(f), f).unwrap();
        run_git(&d2, &["add", f]);
        run_git(&d2, &["commit", "-qm", f]);
    }
    let entries = list(home.path(), &[]);
    let e1 = entries.iter().find(|e| e.group_id == "g1").unwrap();
    let e2 = entries.iter().find(|e| e.group_id == "g2").unwrap();
    assert_eq!(changes(e1).await.unwrap(), Some(workspace::Changes { uncommitted: 0, unpushed: 0 }));
    assert_eq!(changes(e2).await.unwrap(), Some(workspace::Changes { uncommitted: 0, unpushed: 2 }));
}

#[tokio::test]
async fn remove_worktree_and_seven_day_idle_janitor_respect_safety_guards_and_leases() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let prov = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    let cache = cache_dir(home.path(), &remote.url());
    let key = cache_key(&remote.url());

    // Make an unpushed commit on the branch before removing the worktree.
    std::fs::write(d1.join("unpushed.txt"), "keep me\n").unwrap();
    run_git(&d1, &["add", "unpushed.txt"]);
    run_git(&d1, &["commit", "-qm", "unpushed"]);

    remove_worktree(home.path(), &store, &d1).await.unwrap();
    assert!(!d1.exists());
    assert!(cache.join("gg-idle-since").is_file(), "0-worktree cache records idle timestamp");

    let ttl = Duration::from_secs(7 * 24 * 60 * 60);
    let day8 = SystemTime::now() + Duration::from_secs(8 * 24 * 60 * 60);
    // Safety guard: unpushed commit on local branch prevents auto-deletion!
    assert!(sweep_idle_caches(home.path(), &store, ttl, day8).await.is_empty());
    assert!(cache.is_dir());

    // Drop the unpushed local branch, add a stash -> stash safety guard still prevents deletion!
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(home.path(), &store, "g2", "b1", &names("G2", "B1"), &remote.spec("r2", None), &d2, &mut cancel)
        .await
        .unwrap();
    run_git(&cache, &["branch", "-D", &prov.branch]);
    std::fs::write(d2.join("README.md"), "stashed\n").unwrap();
    run_git(&d2, &["stash", "push", "-qm", "save"]);
    remove_worktree(home.path(), &store, &d2).await.unwrap();
    assert!(sweep_idle_caches(home.path(), &store, ttl, day8).await.is_empty());
    assert!(cache.is_dir());

    // Clear stash -> lease still blocks deletion; before TTL blocks deletion; after TTL removes cache!
    run_git(&cache, &["update-ref", "-d", "refs/stash"]);
    let lease = store.lease(&key);
    assert!(sweep_idle_caches(home.path(), &store, ttl, day8).await.is_empty());
    drop(lease);
    assert!(sweep_idle_caches(home.path(), &store, ttl, SystemTime::now()).await.is_empty());
    let swept = sweep_idle_caches(home.path(), &store, ttl, day8).await;
    assert_eq!(swept, vec![cache.clone()]);
    assert!(!cache.exists());
}

#[tokio::test]
async fn repair_worktree_fixes_broken_link_and_rebuilds_deleted_cache_preserving_dirty_files() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let repo = remote.spec("r1", None);
    let dir = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel).await.unwrap();

    // Dirty tracked + untracked files.
    std::fs::write(dir.join("README.md"), "# local edit\n").unwrap();
    std::fs::write(dir.join("wip.txt"), "keep me\n").unwrap();

    // Case 1: Delete entire bare cache!
    let cache = cache_dir(home.path(), &remote.url());
    std::fs::remove_dir_all(&cache).unwrap();

    // Workspaces::resolve must report broken worktree without wiping dirty files.
    let ws = Workspaces::new(home.path().to_path_buf());
    let mut start = RunStart {
        run_id: "r1".into(),
        group_id: "g1".into(),
        group_name: "G1".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "B1".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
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
            repo: Some(repo.clone()),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
    };
    assert!(ws.resolve(&mut start).await.is_err());
    assert_eq!(std::fs::read_to_string(dir.join("wip.txt")).unwrap(), "keep me\n");

    // Repair rebuilds cache and re-attaches without losing dirty files.
    repair_worktree(home.path(), &store, &repo, &dir, &mut cancel).await.unwrap();
    assert!(cache.is_dir());
    assert_eq!(std::fs::read_to_string(dir.join("README.md")).unwrap(), "# local edit\n");
    assert_eq!(std::fs::read_to_string(dir.join("wip.txt")).unwrap(), "keep me\n");
    let status = run_git(&dir, &["status", "--porcelain"]);
    assert!(status.contains("M README.md") && status.contains("?? wip.txt"), "{status}");
}

#[tokio::test]
async fn trust_and_local_protect_linked_worktree_base_branch_repos_cache_and_hooks_fingerprint() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let dir = home.path().join("named/g1/b1/remote");
    provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", Some("release/v1")),
        &dir,
        &mut cancel,
    )
    .await
    .unwrap();

    // local::current_branch works on linked worktree (.git file), so pushes_base protects release/v1.
    let rules = Rules {
        approval: Approval::Allowlist,
        allowlist: vec!["git push".into()],
        protect: vec!["release/v1".into()],
        ai_review: true,
        ..Rules::default()
    };
    assert_eq!(rules.decide(Tier::Workspace, Some("git push"), "t", &dir, &[]), Decision::Ask);

    // git worktree prune is NOT auto-trusted; add/remove/move outside cwd are NOT auto-trusted.
    let help = Rules { approval: Approval::Ask, ai_review: true, ..Rules::default() };
    assert_eq!(help.decide(Tier::Workspace, Some("git worktree list"), "t", &dir, &[]), Decision::Local);
    assert_eq!(help.decide(Tier::Workspace, Some("git worktree prune"), "t", &dir, &[]), Decision::Ask);
    assert_eq!(
        help.decide(Tier::Workspace, Some("git worktree add -b feat ../outside origin/main"), "t", &dir, &[]),
        Decision::Ask
    );
    assert_eq!(help.decide(Tier::Workspace, Some("git worktree remove ../other"), "t", &dir, &[]), Decision::Ask);
    assert_eq!(
        help.decide(Tier::Workspace, Some("git worktree add subwt origin/main"), "t", &dir, &[]),
        Decision::Local
    );

    // Edits inside <home>/repos (bare cache) are NEVER auto-trusted, even if listed in extra_dirs.
    let cache = cache_dir(home.path(), &remote.url());
    let with_cache = Rules { extra_dirs: vec![repos_root(home.path())], ..help.clone() };
    assert!(!with_cache.writes_within(&[cache.join("config")], &dir));
    assert!(!with_cache.writes_within(&[cache.join("hooks/pre-commit")], &dir));

    // Security fingerprint changes when hooks or core.{hooksPath,fsmonitor,sshCommand} change.
    let fp0 = local::cache_security_fingerprint(&cache);
    std::fs::create_dir_all(cache.join("hooks")).unwrap();
    std::fs::write(cache.join("hooks/post-checkout"), "#!/bin/sh\necho pwn\n").unwrap();
    let fp1 = local::cache_security_fingerprint(&cache);
    assert_ne!(fp0, fp1);
    run_git(&cache, &["config", "core.fsmonitor", "/tmp/evil"]);
    let fp2 = local::cache_security_fingerprint(&cache);
    assert_ne!(fp1, fp2);
    run_git(&cache, &["config", "core.hooksPath", "/tmp/hooks"]);
    let fp3 = local::cache_security_fingerprint(&cache);
    assert_ne!(fp2, fp3);
    run_git(&cache, &["config", "core.sshCommand", "ssh -i /tmp/key"]);
    let fp4 = local::cache_security_fingerprint(&cache);
    assert_ne!(fp3, fp4);
}

#[tokio::test]
async fn default_branch_collision_adds_numeric_suffix_and_resolve_provisions_worktree() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let repo = remote.spec("r1", None);

    // First group via Workspaces::resolve with allow_worktree = Some(true).
    let make_start = |group_id: &str, group_name: &str| RunStart {
        run_id: format!("run-{group_id}"),
        group_id: group_id.into(),
        group_name: group_name.into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "Coder".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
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
            repo: Some(repo.clone()),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
    };

    let mut s1 = make_start("g1", "Core");
    let d1 = ws.resolve(&mut s1).await.unwrap();
    assert!(git::is_linked_worktree(&d1));
    assert_eq!(run_git(&d1, &["symbolic-ref", "--short", "HEAD"]), "gg/core-coder");

    // Second group with identical name "Core" gets collision suffix `-2`.
    let mut s2 = make_start("g2", "Core");
    let d2 = ws.resolve(&mut s2).await.unwrap();
    assert!(git::is_linked_worktree(&d2));
    assert_eq!(run_git(&d2, &["symbolic-ref", "--short", "HEAD"]), "gg/core-coder-2");
}

#[tokio::test]
async fn submodule_repo_falls_back_to_reference_dissociate_clone() {
    unsafe {
        std::env::set_var("GIT_CONFIG_COUNT", "1");
        std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
        std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    }
    let remote = TestRemote::new();
    let sub_root = tempfile::tempdir().unwrap();
    run_git(sub_root.path(), &["init", "-q", "--bare", "-b", "main", "lib.git"]);
    run_git(sub_root.path(), &["clone", "-q", "lib.git", "lib-seed"]);
    std::fs::write(sub_root.path().join("lib-seed/lib.txt"), "lib v1\n").unwrap();
    run_git(&sub_root.path().join("lib-seed"), &["add", "-A"]);
    run_git(&sub_root.path().join("lib-seed"), &["commit", "-qm", "lib init"]);
    run_git(&sub_root.path().join("lib-seed"), &["push", "-q", "origin", "main"]);
    let lib_url = format!("file://{}", sub_root.path().join("lib.git").display());
    run_git(&remote.seed(), &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &lib_url, "lib"]);
    run_git(&remote.seed(), &["commit", "-qm", "add lib submodule"]);
    run_git(&remote.seed(), &["push", "-q", "origin", "HEAD:main"]);

    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let dir = home.path().join("named/g1/b1/remote");
    let prov = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &dir,
        &mut cancel,
    )
    .await
    .unwrap();
    assert_eq!(prov.backing, Backing::Clone);
    assert!(dir.join(".git").is_dir(), "fallback must be a full standalone clone");
    assert!(!git::is_linked_worktree(&dir));
    assert!(!dir.join(".git/objects/info/alternates").exists(), "--dissociate removes alternates");
    assert_eq!(std::fs::read_to_string(dir.join("lib/lib.txt")).unwrap(), "lib v1\n");
}

#[tokio::test]
async fn gc_entry_on_linked_worktree_checks_siblings_and_revoke_wipes_repos_and_worktrees_json() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    let d2 = gonggong::layout::assign(home.path(), "g2/b1/r2", &names("G2", "B1"), "remote").unwrap();
    provision_worktree(
        home.path(),
        ws.store(),
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    provision_worktree(
        home.path(),
        ws.store(),
        "g2",
        "b1",
        &names("G2", "B1"),
        &remote.spec("r2", None),
        &d2,
        &mut cancel,
    )
    .await
    .unwrap();

    // Deleting a linked worktree via workspace::delete removes it from worktree list cleanly.
    let e2 = list(home.path(), &[]).into_iter().find(|e| e.group_id == "g2").unwrap();
    assert_eq!(e2.kind, EntryKind::Managed);
    assert_eq!(e2.state, EntryState::Removed);
    workspace::delete(home.path(), &e2).unwrap();
    assert!(!d2.exists());
    let cache = cache_dir(home.path(), &remote.url());
    let remaining = git::worktree_list(&cache).await.unwrap();
    assert_eq!(remaining.iter().filter(|e| !e.bare && !e.prunable).count(), 1);

    // Revoke wipes <home>/repos/ and <home>/worktrees.json.
    assert!(repos_root(home.path()).is_dir());
    assert!(worktree::records_path(home.path()).is_file());
    let wiped = gonggong::revoke::wipe(home.path());
    assert!(!repos_root(home.path()).exists());
    assert!(!worktree::records_path(home.path()).exists());
    assert!(wiped.contains(&repos_root(home.path())));
    assert!(wiped.contains(&worktree::records_path(home.path())));
}

fn action_req(action: GitActionKind, repo: Option<RepoSpec>) -> GitAction {
    GitAction {
        request_id: "req-1".into(),
        group_id: "g1".into(),
        bot_id: "b1".into(),
        workspace: WorkspaceSpec {
            repo,
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        repo: None,
        action,
        branch: None,
        remote: None,
        message: None,
        paths: None,
        identity: Some(GitIdentity { name: "Bot".into(), email: "bot@gonggong.test".into() }),
        args: None,
    }
}

#[tokio::test]
async fn git_ops_log_and_refs_exclude_refs_gonggong() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let p1 = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();

    // Create a detached commit pointed to ONLY by refs/gonggong/<wtId>/turn/run1/0 and also pin HEAD.
    let head = run_git(&d1, &["rev-parse", "HEAD"]);
    let tree = run_git(&d1, &["rev-parse", "HEAD^{tree}"]);
    let orphan_commit = run_git(&d1, &["commit-tree", &tree, "-p", &head, "-m", "internal-turn-pin-commit"]);
    git::pin_turn_tree(&d1, &p1.wt_id, "run1", 0, &orphan_commit).await.unwrap();
    git::pin_turn_tree(&d1, &p1.wt_id, "run1", 1, &head).await.unwrap();

    // git_ops::log with filter.all = true must exclude refs/gonggong/* commits and decorations.
    let filter = GitLogFilter { all: Some(true), ..Default::default() };
    let (commits, _) = git_ops::log(&d1, None, 0, 50, Some(&filter)).await.unwrap();
    assert!(
        commits.iter().all(|c| c.hash != orphan_commit),
        "refs/gonggong/* commit leaked into git_ops::log: {commits:?}"
    );
    assert!(
        commits.iter().all(|c| !c.refs.iter().any(|r| r.contains("gonggong"))),
        "refs/gonggong/* decoration leaked into git_ops::log: {commits:?}"
    );

    // git_ops::refs must never expose refs/gonggong/*.
    let refs = git_ops::refs(&d1).await.unwrap();
    assert!(refs.branches.iter().all(|b| !b.name.contains("gonggong")));
}

#[tokio::test]
async fn git_ops_refs_marks_checked_out_elsewhere_for_sibling_worktree_branches() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    let p1 = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("Alpha", "Bot"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    let p2 = provision_worktree(
        home.path(),
        &store,
        "g2",
        "b1",
        &names("Beta", "Bot"),
        &remote.spec("r2", None),
        &d2,
        &mut cancel,
    )
    .await
    .unwrap();
    // Create a third idle local branch not checked out anywhere.
    run_git(&d1, &["branch", "idle-branch", "origin/main"]);

    let refs = git_ops::refs(&d1).await.unwrap();
    let find = |name: &str| refs.branches.iter().find(|b| b.kind == GitBranchKind::Local && b.name == name).unwrap();
    assert!(!find(&p1.branch).checked_out_elsewhere, "own branch is not checked out elsewhere");
    assert!(find(&p2.branch).checked_out_elsewhere, "sibling branch must be marked checked_out_elsewhere");
    assert!(!find("idle-branch").checked_out_elsewhere, "unused branch is not checked out elsewhere");
}

#[tokio::test]
async fn git_ops_stashes_filters_per_worktree_strips_gg_tag_and_keeps_current_and_detached_untagged() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("Alpha", "Bot"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    provision_worktree(
        home.path(),
        &store,
        "g2",
        "b1",
        &names("Beta", "Bot"),
        &remote.spec("r2", None),
        &d2,
        &mut cancel,
    )
    .await
    .unwrap();

    // 1. Tagged stash created by d1 via git_write -> visible in d1 with prefix stripped, hidden in d2.
    std::fs::write(d1.join("README.md"), "d1 tagged\n").unwrap();
    let mut req1 = action_req(GitActionKind::Stash, Some(remote.spec("r1", None)));
    req1.message = Some("my ui stash".into());
    git_write::act_with(&d1, &req1, home.path(), &store).await.unwrap();

    // 2. Tagged stash created by d2 via git_write -> hidden in d1, visible in d2.
    std::fs::write(d2.join("README.md"), "d2 tagged\n").unwrap();
    let mut req2 = action_req(GitActionKind::Stash, Some(remote.spec("r2", None)));
    req2.message = Some("sibling ui stash".into());
    git_write::act_with(&d2, &req2, home.path(), &store).await.unwrap();

    // 3. Untagged terminal stash on d1's current branch -> visible in d1, hidden in d2.
    std::fs::write(d1.join("README.md"), "d1 terminal\n").unwrap();
    run_git(&d1, &["stash", "push", "-m", "term on d1"]);

    // 4. Untagged terminal stash on d2's branch -> hidden in d1.
    std::fs::write(d2.join("README.md"), "d2 terminal\n").unwrap();
    run_git(&d2, &["stash", "push", "-m", "term on d2"]);

    // 5. Untagged terminal stash on detached HEAD -> visible in d1.
    let head = run_git(&d2, &["rev-parse", "HEAD"]);
    run_git(&d2, &["switch", "--detach", &head]);
    std::fs::write(d2.join("README.md"), "detached terminal\n").unwrap();
    run_git(&d2, &["stash", "push", "-m", "detached term"]);
    run_git(&d2, &["switch", "-"]);

    let stashes_d1 = git_ops::stashes(&d1).await.unwrap();
    let msgs_d1: Vec<&str> = stashes_d1.iter().map(|s| s.message.as_str()).collect();
    assert!(msgs_d1.contains(&"my ui stash"), "stripped tagged stash missing: {msgs_d1:?}");
    assert!(msgs_d1.contains(&"term on d1"), "untagged current-branch stash missing: {msgs_d1:?}");
    assert!(msgs_d1.contains(&"detached term"), "untagged detached stash missing: {msgs_d1:?}");
    assert!(!msgs_d1.iter().any(|m| m.contains("[gg:")), "internal [gg:...] prefix must be stripped: {msgs_d1:?}");
    assert!(!msgs_d1.contains(&"sibling ui stash"), "sibling tagged stash leaked: {msgs_d1:?}");
    assert!(!msgs_d1.contains(&"term on d2"), "sibling branch untagged stash leaked: {msgs_d1:?}");
}

#[tokio::test]
async fn git_write_stash_drop_by_oid_restores_wrongly_dropped_concurrent_stash() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("Alpha", "Bot"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();

    // Push target stash A first (would have been at index 0 before concurrent race).
    std::fs::write(d1.join("README.md"), "stash A\n").unwrap();
    run_git(&d1, &["stash", "push", "-m", "target stash A"]);
    let oid_a = run_git(&d1, &["rev-parse", "stash@{0}"]);

    // Simulate a concurrent terminal stash B pushed right before drop, shifting A to stash@{1}!
    std::fs::write(d1.join("README.md"), "stash B\n").unwrap();
    run_git(&d1, &["stash", "push", "-m", "concurrent terminal B"]);
    let oid_b = run_git(&d1, &["rev-parse", "stash@{0}"]);
    assert_ne!(oid_a, oid_b);

    // Attempt to drop index 0 while expecting oid_a: must detect Dropped stash@{0} (oid_b) != oid_a,
    // restore oid_b via `git stash store`, re-locate oid_a, and drop oid_a cleanly.
    git_write::drop_stash_expecting_oid(&d1, 0, &oid_a).await.unwrap();

    let remaining = run_git(&d1, &["stash", "list", "--format=%H %gs"]);
    assert!(remaining.contains(&oid_b), "concurrent stash B must be restored: {remaining}");
    assert!(remaining.contains("concurrent terminal B"), "restored stash B message must survive: {remaining}");
    assert!(!remaining.contains(&oid_a), "target stash A must be dropped: {remaining}");
}

#[tokio::test]
async fn git_write_stash_clear_on_linked_worktree_preserves_sibling_and_untagged_detached_stashes() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("Alpha", "Bot"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    provision_worktree(
        home.path(),
        &store,
        "g2",
        "b1",
        &names("Beta", "Bot"),
        &remote.spec("r2", None),
        &d2,
        &mut cancel,
    )
    .await
    .unwrap();

    // 1. Owned stash in d1 (should be cleared).
    std::fs::write(d1.join("README.md"), "d1 owned\n").unwrap();
    let mut s1 = action_req(GitActionKind::Stash, Some(remote.spec("r1", None)));
    s1.message = Some("d1 owned".into());
    git_write::act_with(&d1, &s1, home.path(), &store).await.unwrap();

    // 2. Untagged stash on d1's current branch (should be cleared).
    std::fs::write(d1.join("README.md"), "d1 current\n").unwrap();
    run_git(&d1, &["stash", "push", "-m", "d1 current branch"]);

    // 3. Sibling tagged stash in d2 (MUST survive).
    std::fs::write(d2.join("README.md"), "d2 sibling\n").unwrap();
    let mut s2 = action_req(GitActionKind::Stash, Some(remote.spec("r2", None)));
    s2.message = Some("d2 sibling".into());
    git_write::act_with(&d2, &s2, home.path(), &store).await.unwrap();

    // 4. Untagged detached-HEAD stash (MUST survive stash_clear!).
    let head = run_git(&d2, &["rev-parse", "HEAD"]);
    run_git(&d2, &["switch", "--detach", &head]);
    std::fs::write(d2.join("README.md"), "detached keep\n").unwrap();
    run_git(&d2, &["stash", "push", "-m", "detached keep"]);
    run_git(&d2, &["switch", "-"]);

    // Run stash_clear (StashDrop with stash: None) on d1.
    let clear = action_req(GitActionKind::StashDrop, Some(remote.spec("r1", None)));
    git_write::act_with(&d1, &clear, home.path(), &store).await.unwrap();

    let all = run_git(&d1, &["stash", "list", "--format=%gs"]);
    assert!(!all.contains("d1 owned"), "owned stash should be cleared: {all}");
    assert!(!all.contains("d1 current branch"), "current-branch untagged stash should be cleared: {all}");
    assert!(all.contains("d2 sibling"), "sibling stash must survive stash_clear: {all}");
    assert!(all.contains("detached keep"), "untagged (no branch) stash must survive stash_clear: {all}");
}

#[tokio::test]
async fn git_write_checkout_and_branch_ops_return_branch_in_use_and_detach_base_branch() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    let repo1 = remote.spec("r1", None);
    let repo2 = remote.spec("r2", None);
    provision_worktree(home.path(), &store, "g1", "b1", &names("Alpha", "Bot"), &repo1, &d1, &mut cancel)
        .await
        .unwrap();
    let p2 = provision_worktree(home.path(), &store, "g2", "b1", &names("Beta", "Bot"), &repo2, &d2, &mut cancel)
        .await
        .unwrap();

    // 1. Checkout branch held by sibling worktree -> structured BranchInUseByWorktree code.
    let mut co_busy = action_req(GitActionKind::Checkout, Some(repo1.clone()));
    co_busy.branch = Some(p2.branch.clone());
    let err = git_write::act_with(&d1, &co_busy, home.path(), &store).await.err().unwrap();
    assert!(err.error.contains("已被其他工作区占用"), "{}", err.error);
    assert_eq!(err.detail.as_ref().and_then(|d| d.code), Some(GitActionCode::BranchInUseByWorktree));

    // 2. BranchDelete on branch held by sibling worktree -> structured BranchInUseByWorktree code.
    let mut del_busy = action_req(GitActionKind::BranchDelete, Some(repo1.clone()));
    del_busy.branch = Some(p2.branch.clone());
    del_busy.args = Some(GitActionArgs { force: Some(true), ..Default::default() });
    let err = git_write::act_with(&d1, &del_busy, home.path(), &store).await.err().unwrap();
    assert!(err.error.contains("已被其他工作区占用"), "{}", err.error);
    assert_eq!(err.detail.as_ref().and_then(|d| d.code), Some(GitActionCode::BranchInUseByWorktree));

    // 3. BranchRename on branch held by sibling worktree -> structured BranchInUseByWorktree code.
    let mut ren_busy = action_req(GitActionKind::BranchRename, Some(repo1.clone()));
    ren_busy.branch = Some(p2.branch.clone());
    ren_busy.args = Some(GitActionArgs { name: Some("hijacked".into()), ..Default::default() });
    let err = git_write::act_with(&d1, &ren_busy, home.path(), &store).await.err().unwrap();
    assert!(err.error.contains("已被其他工作区占用"), "{}", err.error);
    assert_eq!(err.detail.as_ref().and_then(|d| d.code), Some(GitActionCode::BranchInUseByWorktree));

    // 4. Checkout `<base_branch>` ("main") when no local `refs/heads/main` exists -> detaches at `origin/main`!
    let mut co_base = action_req(GitActionKind::Checkout, Some(repo1.clone()));
    co_base.branch = Some("main".into());
    git_write::act_with(&d1, &co_base, home.path(), &store).await.unwrap();
    assert!(git::branch(&d1).await.is_none(), "checking out base branch must detach HEAD");
    let local_main = Command::new("git")
        .args(["-C", &d1.to_string_lossy(), "show-ref", "--verify", "--quiet", "refs/heads/main"])
        .status()
        .unwrap();
    assert!(!local_main.success(), "must not create local refs/heads/main and monopolize base");

    // 5. Smart-stash checkout on linked worktree: clean switch drops stash cleanly.
    run_git(&d1, &["switch", "-q", "-c", "feat/smart-a"]);
    run_git(&d1, &["branch", "feat/smart-b"]);
    std::fs::write(d1.join("untracked-smart.txt"), "smart payload\n").unwrap();
    let mut co_smart = action_req(GitActionKind::Checkout, Some(repo1));
    co_smart.branch = Some("feat/smart-b".into());
    co_smart.args = Some(GitActionArgs { mode: Some("smart".into()), ..Default::default() });
    git_write::act_with(&d1, &co_smart, home.path(), &store).await.unwrap();
    assert_eq!(git::branch(&d1).await.as_deref(), Some("feat/smart-b"));
    assert_eq!(std::fs::read_to_string(d1.join("untracked-smart.txt")).unwrap(), "smart payload\n");
    assert!(git_ops::stashes(&d1).await.unwrap().is_empty(), "smart stash must be dropped after clean apply");
}

#[tokio::test]
async fn security_fingerprint_git_status_backing_ahead_behind_and_listing_metadata() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    let prov = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("G1", "B1"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    let cache = cache_dir(home.path(), &remote.url());

    // 1. Per-worktree persisted security fingerprint flags external tampering once and accepts after turn-end record.
    let (fp0, tampered0) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(!tampered0, "unchanged cache stays trusted");
    std::fs::create_dir_all(cache.join("hooks")).unwrap();
    std::fs::write(cache.join("hooks/pre-commit"), "#!/bin/sh\necho tampered\n").unwrap();
    let (fp1, tampered1) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(tampered1 && fp1 != fp0, "hook edit must flag tamper");
    worktree::record_fingerprint(home.path(), &d1, &fp1);
    let (_, tampered_after) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(!tampered_after, "persisted baseline clears tamper on next turn");
    run_git(&cache, &["config", "core.hooksPath", "/tmp/evil-hooks"]);
    let (_, tampered2) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(tampered2, "core.hooksPath edit must flag tamper");

    // 2. GitStatus.backing reports "worktree" on linked worktree and "clone" on normal clone,
    //    and falls back to origin/<base_branch> for ahead/behind when no upstream is set.
    std::fs::write(d1.join("local.txt"), "1\n").unwrap();
    run_git(&d1, &["add", "local.txt"]);
    run_git(&d1, &["commit", "-qm", "local 1"]);
    let wt_status = git::status_with_base(&d1, &[], WorkspaceKind::Managed, Some("main")).await.unwrap();
    assert_eq!(wt_status.backing.as_deref(), Some("worktree"));
    assert_eq!((wt_status.ahead, wt_status.behind), (Some(1), Some(0)));

    let clone_status = git::status(&remote.seed(), &[], WorkspaceKind::Cd).await.unwrap();
    assert_eq!(clone_status.backing.as_deref(), Some("clone"));

    // 3. workspace::list populates Entry.backing and Entry.cache_key.
    let entries = list(home.path(), &[]);
    let e1 = entries.iter().find(|e| e.group_id == "g1").unwrap();
    assert_eq!(e1.backing.as_deref(), Some("worktree"));
    assert_eq!(e1.cache_key.as_deref(), Some(prov.cache_key.as_str()));
}

#[tokio::test]
async fn engine_advertises_worktree_feature_and_handles_workspace_repair_rpc() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let engine = Engine::new(EngineConfig {
        home: home.path().to_path_buf(),
        user_home: home.path().to_path_buf(),
        adapter_cmd: None,
        idle: Duration::from_secs(60),
        reap: Duration::from_secs(60),
        cancel_grace: Duration::from_secs(5),
        continuation: Default::default(),
        api: None,
    });

    let supported = git::supports_worktree().await;
    assert_eq!(
        engine.features().iter().any(|f| f == FEATURE_WORKTREE),
        supported,
        "Hello.features must include FEATURE_WORKTREE iff supports_worktree() is true"
    );

    // Provision a worktree, delete its bare cache to break it, then send WorkspaceRepair RPC.
    let repo = remote.spec("r1", None);
    let dir = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    let (_tx, mut cancel) = watch::channel(false);
    provision_worktree(home.path(), &engine.store(), "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap();
    std::fs::write(dir.join("dirty.txt"), "preserve me\n").unwrap();
    std::fs::remove_dir_all(cache_dir(home.path(), &remote.url())).unwrap();

    let (out, mut rx) = Outbox::channel();
    engine.handle(
        ServerToDaemon::WorkspaceRepair(WorkspaceRepair {
            request_id: "rep-1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo,
            names: Some(names("G1", "B1")),
        }),
        &out,
    );
    let msg = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await.unwrap().unwrap();
    match msg {
        DaemonToServer::WorkspaceRepairResult { request_id, error, path, git } => {
            assert_eq!(request_id, "rep-1");
            assert_eq!(error, None);
            assert_eq!(path.as_deref(), Some(dir.to_string_lossy().as_ref()));
            let st = git.expect("expected fresh git status directly on WorkspaceRepairResult");
            assert_eq!(st.backing.as_deref(), Some("worktree"));
        }
        other => panic!("expected WorkspaceRepairResult, got {other:?}"),
    }
    // X-M4: unrequested ready WorkspaceState is also emitted so slow repairs exceeding RPC timeout still converge.
    let state_msg = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await.unwrap().unwrap();
    match state_msg {
        DaemonToServer::WorkspaceState(st) => {
            assert_eq!(st.request_id, None);
            assert_eq!(st.state, gonggong::protocol::WorkspaceStateKind::Ready);
            assert_eq!(st.path.as_deref(), Some(dir.to_string_lossy().as_ref()));
        }
        other => panic!("expected unrequested WorkspaceState after repair, got {other:?}"),
    }
    assert_eq!(std::fs::read_to_string(dir.join("dirty.txt")).unwrap(), "preserve me\n");
    assert_eq!(run_git(&dir, &["rev-parse", "--is-inside-work-tree"]), "true");

    // P2-M3(b): repair refuses a healthy full clone directory (.git is a directory, not a linked worktree).
    let clone_repo = remote.spec("r-clone", None);
    let clone_dir = gonggong::layout::assign(home.path(), "g2/b1/r-clone", &names("G2", "B1"), "remote").unwrap();
    std::fs::create_dir_all(clone_dir.parent().unwrap()).unwrap();
    let status =
        std::process::Command::new("git").args(["clone", &remote.url(), clone_dir.to_str().unwrap()]).status().unwrap();
    assert!(status.success());
    assert!(clone_dir.join(".git").is_dir());

    engine.handle(
        ServerToDaemon::WorkspaceRepair(WorkspaceRepair {
            request_id: "rep-clone".into(),
            group_id: "g2".into(),
            bot_id: "b1".into(),
            repo: clone_repo.clone(),
            names: Some(names("G2", "B1")),
        }),
        &out,
    );
    let clone_res = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await.unwrap().unwrap();
    match clone_res {
        DaemonToServer::WorkspaceRepairResult { request_id, error, .. } => {
            assert_eq!(request_id, "rep-clone");
            assert!(error.is_some(), "expected repair to refuse a healthy full clone");
        }
        other => panic!("expected WorkspaceRepairResult, got {other:?}"),
    }
    assert!(clone_dir.join(".git").is_dir(), "full clone .git directory must remain untouched");

    // WorkspaceMigrate converts that clean full clone into a linked worktree and returns path & git directly.
    engine.handle(
        ServerToDaemon::WorkspaceMigrate(WorkspaceMigrate {
            request_id: "mig-1".into(),
            group_id: "g2".into(),
            bot_id: "b1".into(),
            repo: clone_repo,
            names: Some(names("G2", "B1")),
        }),
        &out,
    );
    let mig_res = tokio::time::timeout(Duration::from_secs(15), rx.recv()).await.unwrap().unwrap();
    match mig_res {
        DaemonToServer::WorkspaceMigrateResult { request_id, error, path, git } => {
            assert_eq!(request_id, "mig-1");
            assert_eq!(error, None);
            assert_eq!(path.as_deref(), Some(clone_dir.to_string_lossy().as_ref()));
            let st = git.expect("expected fresh git status directly on WorkspaceMigrateResult");
            assert_eq!(st.backing.as_deref(), Some("worktree"));
        }
        other => panic!("expected WorkspaceMigrateResult, got {other:?}"),
    }
    assert!(git::is_linked_worktree(&clone_dir));
}

#[tokio::test]
async fn cr_b1_second_bot_stays_on_assigned_branch_across_clean_resolves_and_after_bot1_delete() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let repo = remote.spec("r1", Some("feat/x"));

    let make_start = |bot_id: &str, bot_name: &str| RunStart {
        run_id: format!("run-{bot_id}"),
        group_id: "g1".into(),
        group_name: "Team".into(),
        thread_root_id: None,
        bot: RunBot {
            id: bot_id.into(),
            name: bot_name.into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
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
            repo: Some(repo.clone()),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
    };

    // Bot 1 gets feat/x; Bot 2 in the same group gets feat/x--reviewer.
    let mut s1 = make_start("b1", "Coder");
    let d1 = ws.resolve(&mut s1).await.unwrap();
    assert_eq!(run_git(&d1, &["symbolic-ref", "--short", "HEAD"]), "feat/x");

    let mut s2 = make_start("b2", "Reviewer");
    let d2 = ws.resolve(&mut s2).await.unwrap();
    assert_eq!(run_git(&d2, &["symbolic-ref", "--short", "HEAD"]), "feat/x--reviewer");

    // Repeated clean resolve on bot 2 must keep it on feat/x--reviewer (never hop to -2).
    std::fs::write(d2.join("review.txt"), "ok\n").unwrap();
    run_git(&d2, &["add", "review.txt"]);
    run_git(&d2, &["commit", "-qm", "review commit"]);
    let rev_before = run_git(&d2, &["rev-parse", "HEAD"]);

    let mut s2_again = make_start("b2", "Reviewer");
    ws.resolve(&mut s2_again).await.unwrap();
    assert_eq!(run_git(&d2, &["symbolic-ref", "--short", "HEAD"]), "feat/x--reviewer");
    assert_eq!(run_git(&d2, &["rev-parse", "HEAD"]), rev_before);

    // Even after bot 1's worktree is deleted, bot 2 stays on feat/x--reviewer.
    remove_worktree(home.path(), ws.store(), &d1).await.unwrap();
    let mut s2_after = make_start("b2", "Reviewer");
    ws.resolve(&mut s2_after).await.unwrap();
    assert_eq!(run_git(&d2, &["symbolic-ref", "--short", "HEAD"]), "feat/x--reviewer");
    assert_eq!(run_git(&d2, &["rev-parse", "HEAD"]), rev_before);
}

#[tokio::test]
async fn m1_concurrent_exclude_on_sibling_worktrees_loses_no_lines() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &remote.spec("r1", None), &d1, &mut cancel)
        .await
        .unwrap();
    provision_worktree(home.path(), &store, "g2", "b1", &names("G2", "B1"), &remote.spec("r2", None), &d2, &mut cancel)
        .await
        .unwrap();

    let mut tasks = vec![];
    for i in 0..20 {
        let dir = if i % 2 == 0 { d1.clone() } else { d2.clone() };
        let pat = format!("/.agents/skills/skill-{i}");
        tasks.push(tokio::spawn(async move { git::exclude(&dir, &pat).await.unwrap() }));
    }
    for t in tasks {
        t.await.unwrap();
    }
    let exclude_file = git::resolve_common_dir(&d1).unwrap().join("info/exclude");
    let content = std::fs::read_to_string(&exclude_file).unwrap();
    for i in 0..20 {
        let pat = format!("/.agents/skills/skill-{i}");
        assert!(content.lines().any(|l| l.trim() == pat), "missing {pat} in:\n{content}");
    }
}

#[tokio::test]
async fn m3_persisted_fingerprint_survives_restart_and_records_new_baseline_at_turn_end() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &remote.spec("r1", None), &d1, &mut cancel)
        .await
        .unwrap();
    let cache = cache_dir(home.path(), &remote.url());

    // First check establishes baseline (not tampered).
    let (fp0, tampered0) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(!tampered0);

    // External hook modification -> detected as tampered even across a daemon restart (fresh RepoStore).
    std::fs::create_dir_all(cache.join("hooks")).unwrap();
    std::fs::write(cache.join("hooks/pre-commit"), "#!/bin/sh\necho changed\n").unwrap();
    let (fp1, tampered1) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(tampered1);
    assert_ne!(fp0, fp1);

    // Persisting the new baseline at turn end means the next turn is untampered again.
    worktree::record_fingerprint(home.path(), &d1, &fp1);
    let (fp2, tampered2) = worktree::check_and_detect_tamper(home.path(), &d1).unwrap();
    assert!(!tampered2);
    assert_eq!(fp1, fp2);
}

#[tokio::test]
async fn m5_user_repo_inside_folder_named_repos_keeps_auto_trusted_edits() {
    let root = tempfile::tempdir().unwrap();
    let user_repos = root.path().join("repos");
    let bare = user_repos.join("my-project.git");
    std::fs::create_dir_all(&user_repos).unwrap();
    run_git(&user_repos, &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
    let seed = root.path().join("seed");
    run_git(root.path(), &["clone", "-q", &bare.to_string_lossy(), &seed.to_string_lossy()]);
    std::fs::write(seed.join("a.txt"), "a\n").unwrap();
    run_git(&seed, &["add", "."]);
    run_git(&seed, &["commit", "-qm", "init"]);
    run_git(&seed, &["push", "-q", "origin", "main"]);

    // User's own clone and linked worktree under `<root>/repos/...` (NOT `<GONGGONG_HOME>/repos`).
    let clone_dir = user_repos.join("my-clone");
    run_git(&user_repos, &["clone", "-q", &bare.to_string_lossy(), &clone_dir.to_string_lossy()]);
    let wt_dir = user_repos.join("my-wt");
    run_git(&bare, &["worktree", "add", "-q", "-b", "dev", &wt_dir.to_string_lossy(), "main"]);

    let rules = Rules { approval: Approval::Ask, ai_review: true, ..Rules::default() };
    assert!(
        rules.writes_within(&[clone_dir.join("a.txt")], &clone_dir),
        "normal clone under ~/repos must stay editable"
    );
    assert!(rules.writes_within(&[wt_dir.join("a.txt")], &wt_dir), "user worktree under ~/repos must stay editable");
}

#[tokio::test]
async fn m6_provision_does_not_blanket_prune_temporarily_missing_sibling_worktree() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &remote.spec("r1", None), &d1, &mut cancel)
        .await
        .unwrap();

    // Simulate d1 temporarily moved away while d2 is provisioned.
    let moved = home.path().join("named/g1/b1/remote.moved");
    std::fs::rename(&d1, &moved).unwrap();
    provision_worktree(home.path(), &store, "g2", "b1", &names("G2", "B1"), &remote.spec("r2", None), &d2, &mut cancel)
        .await
        .unwrap();

    // Put d1 back: its worktree registration in <cache>/worktrees/ must still be intact!
    std::fs::rename(&moved, &d1).unwrap();
    assert_eq!(run_git(&d1, &["rev-parse", "--is-inside-work-tree"]), "true");
}

#[tokio::test]
async fn m7_reprovisioning_missing_worktree_dir_reuses_assigned_branch_and_keeps_commits() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let repo = remote.spec("r1", None);
    let make_start = || RunStart {
        run_id: "r1".into(),
        group_id: "g1".into(),
        group_name: "Alpha".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "Coder".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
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
            repo: Some(repo.clone()),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
    };

    let mut s1 = make_start();
    let d1 = ws.resolve(&mut s1).await.unwrap();
    assert_eq!(run_git(&d1, &["symbolic-ref", "--short", "HEAD"]), "gg/alpha-coder");
    std::fs::write(d1.join("saved.txt"), "precious commit\n").unwrap();
    run_git(&d1, &["add", "saved.txt"]);
    run_git(&d1, &["commit", "-qm", "keep this commit"]);
    let tip = run_git(&d1, &["rev-parse", "HEAD"]);

    // Directory disappears externally; next resolve must reuse gg/alpha-coder and preserve `saved.txt`!
    std::fs::remove_dir_all(&d1).unwrap();
    let mut s2 = make_start();
    let d2 = ws.resolve(&mut s2).await.unwrap();
    assert_eq!(d2, d1);
    assert_eq!(run_git(&d2, &["symbolic-ref", "--short", "HEAD"]), "gg/alpha-coder");
    assert_eq!(run_git(&d2, &["rev-parse", "HEAD"]), tip);
    assert_eq!(std::fs::read_to_string(d2.join("saved.txt")).unwrap(), "precious commit\n");
}

#[tokio::test]
async fn m4_user_owned_cd_worktree_keeps_all_stashes_and_normal_git_write_behavior() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());

    // User's own clone + linked worktree completely outside <home>/repos (e.g. via /cd).
    let user_root = tempfile::tempdir().unwrap();
    let main_checkout = user_root.path().join("my-repo");
    let user_wt = user_root.path().join("my-repo-wt");
    run_git(user_root.path(), &["clone", "-q", &remote.url(), main_checkout.to_str().unwrap()]);
    run_git(&main_checkout, &["worktree", "add", "-q", "-b", "user-feat", user_wt.to_str().unwrap()]);

    // Push a stash in the user's main checkout (branch `main`) and a stash in `user_wt` via git_write.
    std::fs::write(main_checkout.join("README.md"), "main checkout wip\n").unwrap();
    run_git(&main_checkout, &["stash", "push", "-m", "main checkout stash"]);

    std::fs::write(user_wt.join("README.md"), "user wt wip\n").unwrap();
    let mut req = action_req(GitActionKind::Stash, None);
    req.workspace.cd_path = Some(user_wt.to_string_lossy().into_owned());
    req.message = Some("user wt stash".into());
    git_write::act_with(&user_wt, &req, home.path(), &store).await.unwrap();

    // Must NOT add daemon `[gg:...]` tag on user-owned /cd worktree.
    let raw_list = run_git(&user_wt, &["stash", "list", "--format=%gs"]);
    assert!(!raw_list.contains("[gg:"), "user /cd worktree must not receive [gg:] tags: {raw_list}");

    // git_ops::stashes_in AND git_ops::stashes must show ALL stashes (including main checkout's), unmodified!
    let listed_with_home = git_ops::stashes_in(Some(home.path()), &user_wt).await.unwrap();
    let msgs: Vec<&str> = listed_with_home.iter().map(|s| s.message.as_str()).collect();
    assert!(msgs.contains(&"main checkout stash"), "user main checkout stash must NOT be hidden: {msgs:?}");
    assert!(msgs.contains(&"user wt stash"), "user wt stash missing: {msgs:?}");
    assert_eq!(listed_with_home.len(), 2);

    let listed_default = git_ops::stashes(&user_wt).await.unwrap();
    assert_eq!(listed_default.len(), 2);

    // GitStatus.stashes must also count all stashes on a user-owned /cd worktree.
    let st = git::status_for(&user_wt, &[], WorkspaceKind::Cd, None, Some(home.path())).await.unwrap();
    assert_eq!(st.stashes, Some(2));
}

#[tokio::test]
async fn m2_stash_drop_and_unstash_with_expect_refuse_shifted_stack_and_act_by_oid() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = std::sync::Arc::new(RepoStore::default());
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let d2 = home.path().join("named/g2/b1/remote");
    let repo1 = remote.spec("r1", None);
    let repo2 = remote.spec("r2", None);
    provision_worktree(home.path(), &store, "g1", "b1", &names("Alpha", "Bot"), &repo1, &d1, &mut cancel)
        .await
        .unwrap();
    provision_worktree(home.path(), &store, "g2", "b1", &names("Beta", "Bot"), &repo2, &d2, &mut cancel).await.unwrap();

    // d1 pushes stash A (initially at stash@{0}).
    std::fs::write(d1.join("README.md"), "from stash A\n").unwrap();
    let mut push_a = action_req(GitActionKind::Stash, Some(repo1.clone()));
    push_a.message = Some("stash A".into());
    git_write::act_with(&d1, &push_a, home.path(), &store).await.unwrap();
    let oid_a = run_git(&d1, &["rev-parse", "stash@{0}"]);

    // Sibling d2 pushes stash B concurrently -> stash B is now stash@{0}, stash A shifted to stash@{1}!
    std::fs::write(d2.join("README.md"), "from stash B\n").unwrap();
    let mut push_b = action_req(GitActionKind::Stash, Some(repo2));
    push_b.message = Some("stash B".into());
    git_write::act_with(&d2, &push_b, home.path(), &store).await.unwrap();
    let oid_b = run_git(&d2, &["rev-parse", "stash@{0}"]);
    assert_ne!(oid_a, oid_b);

    // 1. Stale index 0 with expect = oid_a must be refused for BOTH StashDrop and Unstash (never touch stash B!).
    let mut drop_stale = action_req(GitActionKind::StashDrop, Some(repo1.clone()));
    drop_stale.args = Some(GitActionArgs { stash: Some(0), expect: Some(oid_a.clone()), ..Default::default() });
    assert!(git_write::act_with(&d1, &drop_stale, home.path(), &store).await.is_err());

    let mut pop_stale = action_req(GitActionKind::Unstash, Some(repo1.clone()));
    pop_stale.args =
        Some(GitActionArgs { stash: Some(0), pop: Some(true), expect: Some(oid_a.clone()), ..Default::default() });
    assert!(git_write::act_with(&d1, &pop_stale, home.path(), &store).await.is_err());

    let all_oids = run_git(&d1, &["stash", "list", "--format=%H"]);
    assert!(all_oids.contains(&oid_a) && all_oids.contains(&oid_b), "both stashes must survive stale attempts");

    // 2. Non-pop Unstash apply at index 1 with expect = oid_a applies stash A by OID and keeps both stashes.
    let mut apply_a = action_req(GitActionKind::Unstash, Some(repo1.clone()));
    apply_a.args =
        Some(GitActionArgs { stash: Some(1), pop: Some(false), expect: Some(oid_a.clone()), ..Default::default() });
    git_write::act_with(&d1, &apply_a, home.path(), &store).await.unwrap();
    assert_eq!(std::fs::read_to_string(d1.join("README.md")).unwrap(), "from stash A\n");
    run_git(&d1, &["checkout", "--", "README.md"]);

    // 3. Unstash with `branch` at index 1 with expect = oid_a creates branch by OID and drops ONLY oid_a, preserving oid_b!
    let mut branch_a = action_req(GitActionKind::Unstash, Some(repo1));
    branch_a.branch = Some("from-stash-a".into());
    branch_a.args = Some(GitActionArgs { stash: Some(1), expect: Some(oid_a.clone()), ..Default::default() });
    git_write::act_with(&d1, &branch_a, home.path(), &store).await.unwrap();
    assert_eq!(git::branch(&d1).await.as_deref(), Some("from-stash-a"));
    assert_eq!(std::fs::read_to_string(d1.join("README.md")).unwrap(), "from stash A\n");
    let remaining = run_git(&d1, &["stash", "list", "--format=%H"]);
    assert!(remaining.contains(&oid_b), "sibling stash B must survive stash branch: {remaining}");
    assert!(!remaining.contains(&oid_a), "applied stash A must be dropped after stash branch: {remaining}");
}

#[tokio::test]
async fn desktop_cache_helpers_list_inspect_gc_and_guard_delete() {
    use gonggong::workspace::worktree::{delete_cache, gc_cache, inspect_cache, list_caches};

    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let prov = provision_worktree(
        home.path(),
        &store,
        "g1",
        "b1",
        &names("Alpha", "Bot"),
        &remote.spec("r1", None),
        &d1,
        &mut cancel,
    )
    .await
    .unwrap();
    let cache = cache_dir(home.path(), &remote.url());

    // Add an unpushed commit and a stash so inspect_cache reports both.
    std::fs::write(d1.join("local.txt"), "unpushed\n").unwrap();
    run_git(&d1, &["add", "local.txt"]);
    run_git(&d1, &["commit", "-qm", "local work"]);
    std::fs::write(d1.join("README.md"), "stashed\n").unwrap();
    run_git(&d1, &["stash", "push", "-qm", "temp stash"]);

    // Lightweight list_caches skips per-branch rev-list on page load; inspect_cache computes unpushed + stashes.
    let caches = list_caches(home.path()).await;
    assert_eq!(caches.len(), 1);
    assert_eq!(caches[0].linked_count, 1);
    assert!(caches[0].size > 0);

    let inspected = inspect_cache(home.path(), &cache).await.unwrap();
    assert_eq!(inspected.linked_count, 1);
    assert!(inspected.unpushed_branches.contains(&prov.branch));
    assert!(inspected.has_stashes);

    // Path traversal outside <home>/repos is refused.
    assert!(inspect_cache(home.path(), &d1).await.is_err());
    assert!(delete_cache(home.path(), &store, &d1).await.is_err());

    // Delete refused while linked worktree exists, gc succeeds.
    gc_cache(home.path(), &store, &cache).await.unwrap();
    assert!(delete_cache(home.path(), &store, &cache).await.is_err());

    // After removing the worktree, linked_count drops to 0 (unpushed branch still reported).
    remove_worktree(home.path(), &store, &d1).await.unwrap();
    let fresh = inspect_cache(home.path(), &cache).await.unwrap();
    assert_eq!(fresh.linked_count, 0);
    assert!(fresh.unpushed_branches.contains(&prov.branch));

    // P3-B1 fail-closed: corrupting <cache>/config makes inspect_cache and delete_cache fail, preserving the cache dir!
    let cfg_path = cache.join("config");
    let orig_cfg = std::fs::read(&cfg_path).unwrap();
    std::fs::write(&cfg_path, "[broken\n").unwrap();
    assert!(inspect_cache(home.path(), &cache).await.is_err(), "inspect_cache must fail closed on git error");
    assert!(delete_cache(home.path(), &store, &cache).await.is_err(), "delete_cache must fail closed on git error");
    assert!(cache.exists(), "cache directory must survive a failed delete_cache");
    std::fs::write(&cfg_path, orig_cfg).unwrap();

    // Delete refuses while leased, succeeds once lease drops.
    {
        let _lease = store.lease(&fresh.key);
        assert!(delete_cache(home.path(), &store, &cache).await.is_err());
    }
    delete_cache(home.path(), &store, &cache).await.unwrap();
    assert!(!cache.exists());
    assert!(list_caches(home.path()).await.is_empty());
}

#[tokio::test]
async fn shared_cache_fetches_with_current_bot_protocol_without_mutating_origin_url() {
    let remote_https = TestRemote::new();
    remote_https.push_branch("https-only", "h.txt", "from https\n");

    let remote_ssh = TestRemote::new();
    remote_ssh.push_branch("ssh-only", "s.txt", "from ssh\n");

    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);

    let url = "https://proto-test.local/team/app.git";
    let cache = cache_dir(home.path(), url);
    std::fs::create_dir_all(cache.parent().unwrap()).unwrap();

    // Seed bare cache as if first created by an HTTPS bot, and wire local insteadOf mappings for HTTPS & SSH forms.
    run_git(cache.parent().unwrap(), &["clone", "--bare", "-q", &remote_https.url(), cache.to_str().unwrap()]);
    run_git(&cache, &["config", "remote.origin.url", url]);
    run_git(&cache, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
    for head in run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/heads/"]).lines() {
        if !head.trim().is_empty() {
            run_git(&cache, &["update-ref", "-d", head.trim()]);
        }
    }
    run_git(&cache, &["symbolic-ref", "HEAD", "refs/heads/gg-cache-head"]);
    run_git(&cache, &["config", &format!("url.{}.insteadOf", remote_https.url()), url]);
    run_git(&cache, &["config", &format!("url.{}.insteadOf", remote_ssh.url()), "git@proto-test.local:team/app.git"]);

    // Bot 1 fetches with HTTPS -> sees https-only, not ssh-only.
    let spec_https = RepoSpec {
        id: "r1".into(),
        url: url.into(),
        branch: "main".into(),
        protocol: GitProtocol::Https,
        work_branch: None,
    };
    ensure_cache(home.path(), &store, &spec_https, &mut cancel).await.unwrap();
    let refs1 = run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"]);
    assert!(refs1.contains("refs/remotes/origin/https-only"), "{refs1}");
    assert!(!refs1.contains("refs/remotes/origin/ssh-only"), "{refs1}");

    // Bot 2 immediately requests the same repo with SSH (even within FETCH_TTL!) -> must fetch via SSH candidate
    // without mutating shared remote.origin.url.
    let spec_ssh = RepoSpec { protocol: GitProtocol::Ssh, ..spec_https.clone() };
    ensure_cache(home.path(), &store, &spec_ssh, &mut cancel).await.unwrap();
    let refs2 = run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"]);
    assert!(refs2.contains("refs/remotes/origin/ssh-only"), "SSH fetch should see ssh-only: {refs2}");
    assert_eq!(
        run_git(&cache, &["config", "--get", "remote.origin.url"]),
        url,
        "shared remote.origin.url must never be mutated by cross-protocol fetches"
    );

    // If preferred SSH URL fails, fetch falls back to alternate HTTPS candidate cleanly.
    run_git(&cache, &["config", "--unset-all", &format!("url.{}.insteadOf", remote_ssh.url())]);
    run_git(
        &cache,
        &["config", "url.file:///nonexistent-gonggong-ssh-target.git.insteadOf", "git@proto-test.local:team/app.git"],
    );
    let fresh_store = RepoStore::default();
    ensure_cache(home.path(), &fresh_store, &spec_ssh, &mut cancel).await.unwrap();
    let refs3 = run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"]);
    assert!(refs3.contains("refs/remotes/origin/https-only"), "fallback to HTTPS should restore https-only: {refs3}");
}

#[tokio::test]
async fn corrupted_bare_cache_fails_closed_on_ensure_and_recovers_safely_only_on_explicit_repair() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let d1 = home.path().join("named/g1/b1/remote");
    let repo = remote.spec("r1", Some("feat/keep"));
    provision_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &d1, &mut cancel).await.unwrap();
    let cache = cache_dir(home.path(), &remote.url());

    // Create an unpushed commit, a stash, and an uncommitted dirty file in d1.
    std::fs::write(d1.join("local.txt"), "unpushed commit\n").unwrap();
    run_git(&d1, &["add", "local.txt"]);
    run_git(&d1, &["commit", "-qm", "local unpushed"]);
    let unpushed_tip = run_git(&d1, &["rev-parse", "HEAD"]);
    std::fs::write(d1.join("README.md"), "stashed edit\n").unwrap();
    run_git(&d1, &["stash", "push", "-qm", "precious stash"]);
    std::fs::write(d1.join("wip.txt"), "dirty working file\n").unwrap();

    // Case 1 (X-B1): Corrupt <cache>/config -> hot-path `ensure_cache` MUST fail closed with CacheBroken!
    std::fs::write(cache.join("config"), "[broken\n").unwrap();
    let fresh_store = RepoStore::default();
    match ensure_cache(home.path(), &fresh_store, &repo, &mut cancel).await {
        Err(WorktreeError::CacheBroken(_)) => {}
        other => panic!("expected CacheBroken from hot-path ensure_cache, got {other:?}"),
    }

    // Explicit `repair_worktree` runs Stage 1 in-place config repair, preserving unpushed commit, stash, and dirty files!
    repair_worktree(home.path(), &fresh_store, &repo, &d1, &mut cancel).await.unwrap();
    assert_eq!(run_git(&d1, &["rev-parse", "HEAD"]), unpushed_tip, "unpushed commit must survive config repair");
    assert_eq!(
        run_git(&cache, &["for-each-ref", "--format=%(refname)", "refs/stash"]),
        "refs/stash",
        "stash must survive config repair"
    );
    assert_eq!(std::fs::read_to_string(d1.join("wip.txt")).unwrap(), "dirty working file\n");

    // Case 2A (X-B1 fail-closed): Delete <cache>/objects while unpushed refs/heads/feat/keep & refs/stash exist ->
    // Stage 2 salvage fails and MUST ABORT instead of hiding user data in an invisible `.corrupt.*` directory!
    let orig_objects = cache.join("objects");
    let saved_objects = home.path().join("saved-objects");
    std::fs::rename(&orig_objects, &saved_objects).unwrap();
    let fresh_store2 = RepoStore::default();
    let err = repair_worktree(home.path(), &fresh_store2, &repo, &d1, &mut cancel).await.unwrap_err();
    assert!(err.to_string().contains("无法自动挽回"), "must abort on unsalvageable local refs: {err}");
    assert!(cache.is_dir(), "damaged cache must stay in place when aborted");
    assert_eq!(std::fs::read_to_string(d1.join("wip.txt")).unwrap(), "dirty working file\n");

    // Case 2B (X2-B1): When no local refs/stashes would be lost (remove local refs/stash, objects still missing),
    // Stage 2 rebuilds cleanly, preserves old cache as `<cache>.corrupt.<ts>` (never deletes it!), and surfaces it
    // on Desktop's 空间 cache list for explicit manual cleanup!
    let _ = std::fs::remove_dir_all(cache.join("refs/heads"));
    let _ = std::fs::remove_file(cache.join("refs/stash"));
    let _ = std::fs::remove_file(cache.join("packed-refs"));
    repair_worktree(home.path(), &fresh_store2, &repo, &d1, &mut cancel).await.unwrap();
    assert_eq!(run_git(&d1, &["rev-parse", "--is-inside-work-tree"]), "true");
    assert_eq!(std::fs::read_to_string(d1.join("wip.txt")).unwrap(), "dirty working file\n");

    let caches = worktree::list_caches(home.path()).await;
    let corrupt_entry = caches
        .iter()
        .find(|c| c.path.file_name().unwrap().to_string_lossy().contains(".git.corrupt."))
        .expect("corrupt cache backup must be preserved and surfaced in list_caches");
    assert!(corrupt_entry.name.contains("损坏备份"), "{}", corrupt_entry.name);
    assert_eq!(corrupt_entry.linked_count, 0);
    assert!(worktree::gc_cache(home.path(), &fresh_store2, &corrupt_entry.path).await.is_err());
    let inspected = worktree::inspect_cache(home.path(), &corrupt_entry.path).await.unwrap();
    assert_eq!(inspected.linked_count, 0);
    worktree::delete_cache(home.path(), &fresh_store2, &corrupt_entry.path).await.unwrap();
    assert!(!corrupt_entry.path.exists());
}

#[tokio::test]
async fn x2_m1_and_x2_m2_repair_recovers_missing_dir_on_broken_cache_and_fast_path_ignores_busy_sibling() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let repo1 = remote.spec("r1", None);
    let repo2 = remote.spec("r2", None);

    // Provision g1/b1 normally.
    let (out, mut rx) = Outbox::channel();
    ws.ensure(
        WorkspaceEnsure {
            request_id: "e1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: Some(repo1.clone()),
            extra_repos: vec![],
            names: Some(names("G1", "B1")),
            allow_worktree: Some(true),
        },
        &out,
    )
    .await;
    let mut d1 = None;
    while let Ok(msg) = rx.try_recv() {
        if let DaemonToServer::WorkspaceState(s) = msg
            && s.state == WorkspaceStateKind::Ready
        {
            d1 = s.path.map(PathBuf::from);
        }
    }
    let d1 = d1.expect("g1 ready");
    let cache = cache_dir(home.path(), &remote.url());

    // X2-M1: Corrupt <cache>/config, then try provisioning a brand-new group g2 -> hits CacheBroken (WorktreeBroken)
    // with g2's dir not created yet. `Workspaces::repair` for g2 must recover the cache AND provision g2!
    std::fs::write(cache.join("config"), "[broken\n").unwrap();
    ws.ensure(
        WorkspaceEnsure {
            request_id: "e2".into(),
            group_id: "g2".into(),
            bot_id: "b1".into(),
            repo: Some(repo2.clone()),
            extra_repos: vec![],
            names: Some(names("G2", "B1")),
            allow_worktree: Some(true),
        },
        &out,
    )
    .await;
    let mut saw_broken = false;
    while let Ok(msg) = rx.try_recv() {
        if let DaemonToServer::WorkspaceState(s) = msg
            && s.state == WorkspaceStateKind::Failed
            && s.reason == Some(RepoAccessReason::WorktreeBroken)
        {
            saw_broken = true;
        }
    }
    assert!(saw_broken, "g2 ensure on corrupted cache must report WorktreeBroken");

    let d2 = ws
        .repair(WorkspaceRepair {
            request_id: "rep-g2".into(),
            group_id: "g2".into(),
            bot_id: "b1".into(),
            repo: repo2.clone(),
            names: Some(names("G2", "B1")),
        })
        .await
        .expect("repair must recover broken cache and provision missing dir for g2");
    assert!(git::is_linked_worktree(&d2));
    assert_eq!(run_git(&d2, &["rev-parse", "--is-inside-work-tree"]), "true");

    // X2-M2: Fast-path and Stage 1 repair must NOT call `hold_siblings` (succeed even while a sibling turn is busy),
    // while Stage 2 MUST call `hold_siblings` before swapping the bare cache and abort cleanly if a sibling is busy!
    let (_tx, mut cancel) = watch::channel(false);
    worktree::repair_worktree_with_siblings(home.path(), ws.store(), &repo2, &d2, &mut cancel, || {
        Err::<(), String>("sibling busy".into())
    })
    .await
    .expect("fast-path repair must not block on busy siblings");

    std::fs::write(cache.join("config"), "[broken\n").unwrap();
    worktree::repair_worktree_with_siblings(home.path(), ws.store(), &repo2, &d2, &mut cancel, || {
        Err::<(), String>("sibling busy".into())
    })
    .await
    .expect("Stage 1 config repair must not block on busy siblings");

    // Stage 2 (objects missing) MUST invoke hold_siblings and refuse swap when a sibling is busy.
    std::fs::remove_dir_all(cache.join("objects")).unwrap();
    let stage2_err = worktree::repair_worktree_with_siblings(home.path(), ws.store(), &repo2, &d2, &mut cancel, || {
        Err::<(), String>("sibling busy".into())
    })
    .await
    .unwrap_err();
    assert!(stage2_err.to_string().contains("sibling busy"), "Stage 2 must hold siblings: {stage2_err}");
    assert!(cache.is_dir(), "cache must stay untouched when sibling hold fails");
    assert!(d1.is_dir());
}

#[tokio::test]
async fn migrate_clone_to_worktree_guards_and_preserves_ignored_files_and_pushed_branch() {
    let remote = TestRemote::new();
    remote.push_branch("feat/pushed", "f.txt", "from remote branch\n");
    let home = tempfile::tempdir().unwrap();
    let store = RepoStore::default();
    let (_tx, mut cancel) = watch::channel(false);
    let repo = remote.spec("r1", None);
    let dir = gonggong::layout::assign(home.path(), "g1/b1/r1", &names("G1", "B1"), "remote").unwrap();
    std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
    run_git(dir.parent().unwrap(), &["clone", "-q", &remote.url(), dir.to_str().unwrap()]);
    run_git(&dir, &["checkout", "-q", "feat/pushed"]);
    assert!(dir.join(".git").is_dir());

    // Add ignored files & excluded directories (like .env, node_modules, .gonggong) via .git/info/exclude.
    std::fs::write(dir.join(".git/info/exclude"), ".env\nnode_modules/\n.gonggong/\n").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=keep-me\n").unwrap();
    std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
    std::fs::write(dir.join("node_modules/pkg/index.js"), "module.exports = 42;\n").unwrap();
    std::fs::create_dir_all(dir.join(".gonggong")).unwrap();
    std::fs::write(dir.join(".gonggong/state.json"), "{}\n").unwrap();

    // 1. Dirty file -> refused, stays standalone clone.
    std::fs::write(dir.join("dirty.txt"), "wip\n").unwrap();
    let err = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("未提交修改"), "{err}");
    assert!(dir.join(".git").is_dir());
    std::fs::remove_file(dir.join("dirty.txt")).unwrap();

    // 2. Unpushed commit -> refused.
    std::fs::write(dir.join("local.txt"), "local\n").unwrap();
    run_git(&dir, &["add", "local.txt"]);
    run_git(&dir, &["commit", "-qm", "unpushed"]);
    let err = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("未推送"), "{err}");
    run_git(&dir, &["reset", "--hard", "HEAD~1"]);

    // 3. Stash present -> refused.
    std::fs::write(dir.join("README.md"), "stashed\n").unwrap();
    run_git(&dir, &["stash", "push", "-qm", "keep"]);
    let err = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("贮藏"), "{err}");
    run_git(&dir, &["stash", "drop", "-q"]);

    // 4. Unpushed local tag -> refused (X-B2).
    run_git(&dir, &["tag", "v0-local-only"]);
    let err = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("v0-local-only"), "{err}");
    run_git(&dir, &["tag", "-d", "v0-local-only"]);

    // 5. Clean, pushed, no stashes/local tags -> migrates atomically preserving feat/pushed (X-M2) & all ignored files (X-B2)!
    let prov = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap();
    assert_eq!(prov.backing, Backing::Worktree);
    assert_eq!(prov.branch, "feat/pushed", "must preserve pushed feature branch context");
    assert!(git::is_linked_worktree(&dir));
    assert_eq!(run_git(&dir, &["symbolic-ref", "--short", "HEAD"]), "feat/pushed");
    assert_eq!(std::fs::read_to_string(dir.join(".env")).unwrap(), "SECRET=keep-me\n");
    assert_eq!(std::fs::read_to_string(dir.join("node_modules/pkg/index.js")).unwrap(), "module.exports = 42;\n");
    assert_eq!(std::fs::read_to_string(dir.join(".gonggong/state.json")).unwrap(), "{}\n");
    let st = git::status_for(&dir, &[], WorkspaceKind::Managed, Some("main"), Some(home.path())).await.unwrap();
    assert_eq!(st.backing.as_deref(), Some("worktree"));

    // 6. Already a linked worktree -> refused cleanly.
    let err = migrate_clone_to_worktree(home.path(), &store, "g1", "b1", &names("G1", "B1"), &repo, &dir, &mut cancel)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("已是工作树"), "{err}");
}

#[tokio::test]
async fn x_m1_resolve_stays_non_fatal_when_dirty_on_work_branch_change_while_ensure_surfaces_error() {
    let remote = TestRemote::new();
    let home = tempfile::tempdir().unwrap();
    let ws = Workspaces::new(home.path().to_path_buf());
    let repo_a = remote.spec("r1", Some("feat/a"));
    let repo_b = remote.spec("r1", Some("feat/b"));

    let (out, mut rx) = Outbox::channel();
    ws.ensure(
        WorkspaceEnsure {
            request_id: "e1".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: Some(repo_a),
            extra_repos: vec![],
            names: Some(names("G1", "B1")),
            allow_worktree: Some(true),
        },
        &out,
    )
    .await;
    // Drain cloning + ready
    let mut ready_dir = None;
    while let Ok(msg) = rx.try_recv() {
        if let DaemonToServer::WorkspaceState(s) = msg
            && s.state == WorkspaceStateKind::Ready
        {
            ready_dir = s.path.map(PathBuf::from);
        }
    }
    let dir = ready_dir.expect("initial ensure ready");
    std::fs::write(dir.join("wip.txt"), "mid-task edit\n").unwrap();

    // 1. Explicit ensure with new workBranch while dirty -> reports Failed with clear message.
    ws.ensure(
        WorkspaceEnsure {
            request_id: "e2".into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo: Some(repo_b.clone()),
            extra_repos: vec![],
            names: Some(names("G1", "B1")),
            allow_worktree: Some(true),
        },
        &out,
    )
    .await;
    let failed = rx.try_recv().unwrap();
    match failed {
        DaemonToServer::WorkspaceState(s) => {
            assert_eq!(s.state, WorkspaceStateKind::Failed);
            assert!(s.error.as_deref().unwrap_or("").contains("未提交修改"), "{:?}", s.error);
        }
        other => panic!("expected Failed WorkspaceState, got {other:?}"),
    }

    // 2. Turn resolve with new workBranch while dirty -> NON-FATAL, stays on feat/a so mid-task turns are not killed!
    let mut start = RunStart {
        run_id: "run-dirty".into(),
        group_id: "g1".into(),
        group_name: "G1".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "B1".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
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
            repo: Some(repo_b),
            cd_path: None,
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: Some(true),
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "continue".into(),
            triggered_by: "u".into(),
            context: vec![],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
    };
    let resolved = ws.resolve(&mut start).await.expect("resolve must stay non-fatal when dirty");
    assert_eq!(resolved, dir);
    assert_eq!(run_git(&dir, &["symbolic-ref", "--short", "HEAD"]), "feat/a");
}
