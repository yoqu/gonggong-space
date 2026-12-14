//! Managed clones and /cd validation against local bare repos, driven through the Engine like the server does.
use gonggong::engine::{Engine, EngineConfig};
use gonggong::git;
use gonggong::layout;
use gonggong::protocol::*;
use gonggong::service::{Handler, Outbox, OutboxRx};
use gonggong::workspace::{managed_path, managed_root, repo_name};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@gonggong", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A bare repo with one commit on main plus a seed clone to push more commits from.
struct Remote {
    root: tempfile::TempDir,
}

impl Remote {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        git(root.path(), &["init", "-q", "--bare", "-b", "main", "remote.git"]);
        git(root.path(), &["clone", "-q", "remote.git", "seed"]);
        let r = Remote { root };
        r.commit("README.md", "# demo\n");
        r
    }
    fn bare(&self) -> PathBuf {
        self.root.path().join("remote.git")
    }
    fn url(&self) -> String {
        format!("file://{}", self.bare().display())
    }
    fn spec(&self, id: &str) -> RepoSpec {
        RepoSpec { id: id.into(), url: self.url(), branch: "main".into(), protocol: GitProtocol::Auto, work_branch: None }
    }
    fn commit(&self, file: &str, content: &str) {
        let seed = self.root.path().join("seed");
        std::fs::write(seed.join(file), content).unwrap();
        git(&seed, &["add", "."]);
        git(&seed, &["commit", "-qm", file]);
        git(&seed, &["push", "-q", "origin", "main"]);
    }
    /// A plain-path clone, as a developer would have it locally.
    fn clone_to(&self, name: &str) -> PathBuf {
        git(self.root.path(), &["clone", "-q", &self.bare().to_string_lossy(), name]);
        self.root.path().join(name)
    }
}

struct Rig {
    engine: Engine,
    out: Outbox,
    rx: OutboxRx,
    home: tempfile::TempDir,
}

fn rig() -> Rig {
    gonggong::i18n::set_locale(gonggong::i18n::Locale::Zh);
    let home = tempfile::tempdir().unwrap();
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/mock-agent/agent.js");
    let engine = Engine::new(EngineConfig {
        home: home.path().to_path_buf(),
        user_home: home.path().to_path_buf(),
        adapter_cmd: Some(format!("node {}", agent.display())),
        idle: Duration::from_secs(60),
        reap: Duration::from_secs(600),
        cancel_grace: Duration::from_secs(30),
        continuation: Default::default(),
        api: None,
    });
    let (out, rx) = Outbox::channel();
    Rig { engine, out, rx, home }
}

impl Rig {
    fn ensure(&self, id: &str, repo: Option<RepoSpec>) {
        self.ensure_with(id, repo, vec![]);
    }

    fn ensure_with(&self, id: &str, repo: Option<RepoSpec>, extra_repos: Vec<RepoSpec>) {
        self.ensure_named(id, "g1", Some(names("支付组", "小码")), repo, extra_repos);
    }

    fn ensure_named(
        &self,
        id: &str,
        group: &str,
        names: Option<WorkspaceNames>,
        repo: Option<RepoSpec>,
        extra_repos: Vec<RepoSpec>,
    ) {
        let (request_id, group_id, bot_id) = (id.into(), group.into(), "b1".into());
        let msg = WorkspaceEnsure { request_id, group_id, bot_id, repo, extra_repos, names, allow_worktree: None };
        self.engine.handle(ServerToDaemon::WorkspaceEnsure(msg), &self.out);
    }

    fn cd(&self, id: &str, repo: Option<RepoSpec>, path: Option<&Path>) {
        self.cd_with(id, repo, path, false);
    }

    fn cd_with(&self, id: &str, repo: Option<RepoSpec>, path: Option<&Path>, force: bool) {
        let msg = WorkspaceCd {
            request_id: id.into(),
            group_id: "g1".into(),
            bot_id: "b1".into(),
            repo,
            path: path.map(|p| p.to_string_lossy().into_owned()),
            force,
            names: Some(names("支付组", "小码")),
            derive_worktree: false,
            worktree_branch: None,
            copy_env: false,
            allow_worktree: None,
        };
        self.engine.handle(ServerToDaemon::WorkspaceCd(msg), &self.out);
    }

    async fn state(&mut self) -> WorkspaceState {
        match tokio::time::timeout(Duration::from_secs(30), self.rx.recv()).await.expect("quiet").unwrap() {
            DaemonToServer::WorkspaceState(s) => s,
            other => panic!("unexpected {other:?}"),
        }
    }

    /// Final (non-cloning) state of request `id`, and whether a cloning state came first.
    async fn settled(&mut self, id: &str) -> (WorkspaceState, bool) {
        let mut cloned = false;
        loop {
            let s = self.state().await;
            assert_eq!(s.request_id.as_deref(), Some(id));
            if s.state == WorkspaceStateKind::Cloning {
                cloned = true;
                continue;
            }
            return (s, cloned);
        }
    }

    /// Where the managed workspace of a `Remote` repo (`remote.git`) goes, named after group 支付组 and Bot 小码.
    fn managed(&self, repo_id: Option<&str>) -> PathBuf {
        self.named().join("支付组/小码").join(if repo_id.is_some() { "remote" } else { "_empty" })
    }

    fn named(&self) -> PathBuf {
        layout::root(self.home.path())
    }
}

fn names(group: &str, bot: &str) -> WorkspaceNames {
    WorkspaceNames { group: group.into(), bot: bot.into() }
}

fn clean(branch: &str, workspace: WorkspaceKind) -> Option<GitStatus> {
    let (dirty, dirty_count, checked_at) = (false, Some(0), None);
    Some(GitStatus {
        branch: Some(branch.into()),
        ahead: Some(0),
        behind: Some(0),
        dirty,
        dirty_count,
        additions: Some(0),
        deletions: Some(0),
        checked_at,
        workspace,
        repos: vec![],
        head: None,
        ongoing: None,
        conflicts: Some(0),
        stashes: Some(0),
        backing: Some("clone".into()),
    })
}

/// The status without its timestamp and HEAD's hash, to compare.
fn unstamped(git: Option<GitStatus>) -> Option<GitStatus> {
    git.map(|g| GitStatus { checked_at: None, head: None, ..g })
}

#[test]
fn managed_paths_are_isolated_per_group_bot_and_repo_and_named_after_the_repo() {
    let h = Path::new("/h");
    let spec = |id: &str, url: &str| RepoSpec {
        id: id.into(),
        url: url.into(),
        branch: "main".into(),
        protocol: GitProtocol::Auto,
        work_branch: None,
    };
    let pay = spec("r", "https://git.corp/pay/pay-server.git");
    assert_eq!(managed_path(h, "g", "b", Some(&pay)), Path::new("/h/workspaces/g/b/r/pay-server"));
    assert_eq!(managed_path(h, "g", "b", None), Path::new("/h/workspaces/g/b/_empty"));
    assert_eq!(managed_root(h, "g", "b", Some("r")), Path::new("/h/workspaces/g/b/r"));
    assert_ne!(managed_path(h, "g2", "b", Some(&pay)), managed_path(h, "g", "b", Some(&pay)));
    for (url, name) in [
        ("https://git.corp/pay/pay-server.git", "pay-server"),
        ("https://git.corp/pay/pay-server/", "pay-server"),
        ("https://github.com/yoqu/gonggong-space", "gonggong-space"),
        ("git@git.corp:pay/pay-server.git", "pay-server"),
        ("git@git.corp:pay-server.git", "pay-server"),
        ("ssh://git@git.corp:2222/pay/pay.server.git", "pay.server"),
        ("file:///srv/git/remote.git", "remote"),
        ("C:\\repos\\web-site", "web-site"),
        ("https://git.corp/pay/支付服务.git", "repo"),
        ("https://git.corp/pay/..", "repo"),
        ("https://git.corp/pay/a b$(x).git", "abx"),
        ("", "repo"),
    ] {
        assert_eq!(repo_name(url), name, "{url}");
    }
}

#[tokio::test]
async fn ensure_clones_the_extra_repos_beside_the_repo_and_reports_them_as_extra_repos() {
    let (main, web) = (Remote::new(), Remote::new());
    web.commit("web.txt", "web\n");
    let mut r = rig();
    r.ensure_with("e1", Some(main.spec("rp")), vec![RepoSpec { branch: "main".into(), ..web.spec("rw") }]);
    let (s, cloned) = r.settled("e1").await;
    assert!(cloned);
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    // The bot works in the repo; the extra repo is its own clone beside it.
    assert_eq!(s.path.as_deref(), Some(&*r.managed(Some("rp")).to_string_lossy()));
    // Both repos are named `remote`: the second one placed gets a suffix.
    let extra = r.named().join("支付组/小码/remote-2");
    assert!(extra.join("web.txt").is_file());
    let repos = s.git.expect("status").repos;
    assert_eq!(repos.len(), 1, "{repos:?}");
    assert_eq!(
        (repos[0].path.as_str(), repos[0].kind, repos[0].branch.as_deref()),
        (&*extra.to_string_lossy(), RepoKind::Extra, Some("main"))
    );

    // Git messages see it too: the server sends only the repo spec, the daemon knows where it is cloned.
    std::fs::write(extra.join("web.txt"), "changed\n").unwrap();
    let workspace = WorkspaceSpec {
        repo: Some(main.spec("rp")),
        cd_path: None,
        protect_base: false,
        extra_dirs: vec![],
        extra_repos: vec![web.spec("rw")],
        allow_worktree: None,
        ..Default::default()
    };
    let msg =
        GitRefresh { request_id: "f1".into(), group_id: "g1".into(), bot_id: "b1".into(), workspace, fetch: false };
    r.engine.handle(ServerToDaemon::GitRefresh(msg), &r.out);
    let s = r.state().await;
    match r.rx.recv().await.unwrap() {
        DaemonToServer::GitRefreshResult { error, .. } => assert_eq!(error, None),
        other => panic!("unexpected {other:?}"),
    }
    let repos = s.git.expect("status").repos;
    assert_eq!((repos[0].path.as_str(), repos[0].dirty), (&*extra.to_string_lossy(), true));

    // An extra repo that cannot be cloned fails the workspace, naming it.
    let mut broken = web.spec("rx");
    broken.branch = "nope".into();
    r.ensure_with("e2", Some(main.spec("rp")), vec![broken]);
    let (s, _) = r.settled("e2").await;
    assert_eq!(s.state, WorkspaceStateKind::Failed);
    assert!(s.error.as_deref().unwrap_or_default().starts_with("附加仓库 remote："), "{:?}", s.error);
}

#[tokio::test]
async fn ensure_clones_once_with_autocrlf_off_and_reports_git_status() {
    let remote = Remote::new();
    let mut r = rig();
    r.ensure("e1", Some(remote.spec("rp")));
    let (s, cloned) = r.settled("e1").await;
    assert!(cloned);
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    let dir = r.managed(Some("rp"));
    assert_eq!(s.path.as_deref(), Some(&*dir.to_string_lossy()));
    assert_eq!(unstamped(s.git), clean("main", WorkspaceKind::Managed));
    assert!(dir.join("README.md").is_file());
    assert_eq!(git(&dir, &["config", "--local", "core.autocrlf"]), "false");
    let config = || std::fs::metadata(dir.join(".git/config")).unwrap().modified().unwrap();
    let written = config();

    std::fs::write(dir.join("keep.txt"), "x").unwrap();
    r.ensure("e2", Some(remote.spec("rp")));
    let (s, cloned) = r.settled("e2").await;
    assert!(!cloned, "an existing clone is reused");
    assert_eq!(s.state, WorkspaceStateKind::Ready);
    assert!(s.git.unwrap().dirty);
    assert!(dir.join("keep.txt").is_file());
    assert_eq!(config(), written, "the config is only rewritten when autocrlf is on");

    git(&dir, &["config", "core.autocrlf", "true"]);
    r.ensure("e3", Some(remote.spec("rp")));
    r.settled("e3").await;
    assert_eq!(git(&dir, &["config", "--local", "core.autocrlf"]), "false");
}

#[tokio::test]
async fn ensure_replaces_a_broken_leftover_and_reports_clone_failures() {
    let remote = Remote::new();
    let mut r = rig();
    // Recorded, then left broken (a junk folder already there without a record is someone else's: see `layout`).
    let dir = r.managed(Some("rp"));
    let key = layout::key("g1", "b1", Some("rp"));
    assert_eq!(layout::assign(r.home.path(), &key, &names("支付组", "小码"), "remote").unwrap(), dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("junk"), "x").unwrap();
    r.ensure("e1", Some(remote.spec("rp")));
    let (s, _) = r.settled("e1").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    assert!(dir.join("README.md").is_file() && !dir.join("junk").exists());

    let missing = RepoSpec {
        id: "bad".into(),
        url: "file:///nonexistent/gonggong.git".into(),
        branch: "main".into(),
        protocol: GitProtocol::Auto,
        work_branch: None,
    };
    r.ensure("e2", Some(missing));
    let (s, cloned) = r.settled("e2").await;
    assert!(cloned);
    assert_eq!(s.state, WorkspaceStateKind::Failed);
    assert!(s.error.unwrap().starts_with("clone 失败："));
    assert_eq!(s.reason, Some(RepoAccessReason::Denied));
    assert!(!r.named().join("支付组/小码/gonggong").exists());

    let mut wrong = remote.spec("rp2");
    wrong.branch = "nope".into();
    r.ensure("e3", Some(wrong));
    let (s, _) = r.settled("e3").await;
    assert_eq!((s.state, s.reason), (WorkspaceStateKind::Failed, Some(RepoAccessReason::BranchMissing)));
}

/// A clone of `remote` at `dir` with a branch, a stash, an edited file and an untracked one: everything a move must
/// keep.
fn local_work(remote: &Remote, dir: &Path) {
    std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
    git(dir.parent().unwrap(), &["clone", "-q", &remote.url(), &dir.file_name().unwrap().to_string_lossy()]);
    git(dir, &["checkout", "-qb", "feat"]);
    std::fs::write(dir.join("wip.txt"), "draft").unwrap();
    git(dir, &["stash", "-q", "--include-untracked"]);
    std::fs::write(dir.join("README.md"), "# edited\n").unwrap();
    std::fs::write(dir.join("notes.txt"), "mine").unwrap();
}

fn kept_local_work(dir: &Path) {
    assert_eq!(std::fs::read_to_string(dir.join("README.md")).unwrap(), "# edited\n");
    assert_eq!(std::fs::read_to_string(dir.join("notes.txt")).unwrap(), "mine");
    assert_eq!(git(dir, &["branch", "--show-current"]), "feat");
    assert_eq!(git(dir, &["stash", "list"]).lines().count(), 1);
}

#[tokio::test]
async fn managed_workspaces_are_named_after_the_group_and_bot_once() {
    let remote = Remote::new();
    let mut r = rig();
    let named = r.named();
    let ready = async |r: &mut Rig, id: &str| {
        let (s, _) = r.settled(id).await;
        assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
        PathBuf::from(s.path.unwrap())
    };
    r.ensure_named("n1", "g1", Some(names("支付组", "小码")), Some(remote.spec("rp")), vec![]);
    assert_eq!(ready(&mut r, "n1").await, named.join("支付组/小码/remote"));
    // Renamed since: nothing moves.
    r.ensure_named("n2", "g1", Some(names("支付二组", "小码 2")), Some(remote.spec("rp")), vec![]);
    assert_eq!(ready(&mut r, "n2").await, named.join("支付组/小码/remote"));
    // Another group of the same name, and an older server sending no names.
    r.ensure_named("n3", "g2", Some(names("支付组", "小码")), Some(remote.spec("rp")), vec![]);
    assert_eq!(ready(&mut r, "n3").await, named.join("支付组-2/小码/remote"));
    r.ensure_named("n4", "g3", None, None, vec![]);
    assert_eq!(ready(&mut r, "n4").await, named.join("g3/b1/_empty"));
    assert!(named.join("g3/b1/_empty").is_dir());
    let placed = layout::read(r.home.path());
    assert_eq!(placed.get("g1/b1/rp"), Some(&named.join("支付组/小码/remote")));
}

#[tokio::test]
async fn a_clone_in_an_old_layout_moves_to_its_named_dir_with_local_changes() {
    let remote = Remote::new();
    let mut r = rig();
    let h = r.home.path().to_path_buf();
    // The oldest layout (the clone is `<repoId>/` itself) and the id layout (`<repoId>/<repo name>/`).
    local_work(&remote, &managed_root(&h, "g1", "b1", Some("rp")));
    local_work(&remote, &managed_root(&h, "g2", "b1", Some("rp")).join("remote"));
    std::fs::write(h.join("workspaces/g1/b1/.rp.used"), "").unwrap();

    r.ensure("e1", Some(remote.spec("rp")));
    let (s, cloned) = r.settled("e1").await;
    assert!(!cloned, "moved, not cloned again");
    let dir = r.managed(Some("rp"));
    assert_eq!(s.path.as_deref(), Some(&*dir.to_string_lossy()));
    kept_local_work(&dir);
    assert!(!h.join("workspaces/g1").exists(), "the emptied id-layout dirs go");
    assert!(dir.parent().unwrap().join(".remote.used").exists(), "when it was last used moves along");

    r.ensure_named("e2", "g2", Some(names("数据组", "小码")), Some(remote.spec("rp")), vec![]);
    let (s, cloned) = r.settled("e2").await;
    let dir = r.named().join("数据组/小码/remote");
    assert_eq!((s.path.as_deref(), cloned), (Some(&*dir.to_string_lossy()), false));
    kept_local_work(&dir);
    assert!(!h.join("workspaces/g2").exists());
}

#[tokio::test]
async fn an_interrupted_move_is_completed_next_time() {
    let remote = Remote::new();
    let mut r = rig();
    let h = r.home.path().to_path_buf();
    // Left by an older daemon moving a clone of the oldest layout under its repo name.
    let root = managed_root(&h, "g1", "b1", Some("rp"));
    local_work(&remote, &root.with_extension("moving"));
    std::fs::create_dir(&root).unwrap();
    r.ensure("e1", Some(remote.spec("rp")));
    let (s, cloned) = r.settled("e1").await;
    assert_eq!((s.path.as_deref(), cloned), (Some(&*r.managed(Some("rp")).to_string_lossy()), false));
    kept_local_work(&r.managed(Some("rp")));
    assert!(!h.join("workspaces/g1").exists());

    // Named and recorded, then stopped before the rename.
    local_work(&remote, &managed_root(&h, "g1", "b1", Some("rq")).join("remote"));
    let dir = layout::assign(&h, &layout::key("g1", "b1", Some("rq")), &names("支付组", "小码"), "remote").unwrap();
    assert_eq!(dir, r.named().join("支付组/小码/remote-2"));
    r.ensure("e2", Some(remote.spec("rq")));
    let (s, cloned) = r.settled("e2").await;
    assert_eq!((s.path.as_deref(), cloned), (Some(&*dir.to_string_lossy()), false));
    kept_local_work(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn a_workspace_that_cannot_be_moved_stays_where_it_is() {
    use std::os::unix::fs::PermissionsExt;
    let remote = Remote::new();
    let mut r = rig();
    let h = r.home.path().to_path_buf();
    let root = managed_root(&h, "g1", "b1", Some("rp"));
    local_work(&remote, &root);
    let named = r.named();
    std::fs::create_dir_all(&named).unwrap();
    std::fs::set_permissions(&named, std::fs::Permissions::from_mode(0o555)).unwrap();

    r.ensure("e1", Some(remote.spec("rp")));
    let (s, cloned) = r.settled("e1").await;
    std::fs::set_permissions(&named, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    assert_eq!((s.path.as_deref(), cloned), (Some(&*root.to_string_lossy()), false));
    kept_local_work(&root);
    assert_eq!(layout::lookup(&h, &layout::key("g1", "b1", Some("rp"))), None, "the record is forgotten");
    assert_eq!(managed_path(&h, "g1", "b1", Some(&remote.spec("rp"))), root);

    // Moved on a later bind once it can be.
    r.ensure("e2", Some(remote.spec("rp")));
    let (s, _) = r.settled("e2").await;
    assert_eq!(s.path.as_deref(), Some(&*r.managed(Some("rp")).to_string_lossy()));
    kept_local_work(&r.managed(Some("rp")));
}

#[tokio::test]
async fn ensure_without_repo_creates_the_empty_workspace() {
    let mut r = rig();
    r.ensure("e1", None);
    let (s, cloned) = r.settled("e1").await;
    assert!(!cloned);
    assert_eq!(s.state, WorkspaceStateKind::Ready);
    assert_eq!(s.git, None);
    assert!(r.managed(None).is_dir());
}

#[tokio::test]
async fn cd_validates_directory_repo_and_remote() {
    let remote = Remote::new();
    let foreign = Remote::new();
    let mut r = rig();
    let plain = tempfile::tempdir().unwrap();
    let cases: [(PathBuf, String); 4] = [
        (plain.path().join("missing"), "目录不存在".into()),
        (PathBuf::from("relative/dir"), "需要本机绝对路径".into()),
        (plain.path().to_path_buf(), "不是 Git 仓库".into()),
        (foreign.clone_to("other"), format!("remote 与群仓库不一致（{}）", foreign.bare().display())),
    ];
    for (i, (path, error)) in cases.iter().enumerate() {
        let id = format!("c{i}");
        r.cd(&id, Some(remote.spec("rp")), Some(path));
        let (s, _) = r.settled(&id).await;
        assert_eq!((s.state, s.error.as_deref()), (WorkspaceStateKind::Failed, Some(error.as_str())), "{path:?}");
    }

    let local = remote.clone_to("local");
    r.cd("ok", Some(remote.spec("rp")), Some(&local));
    let (s, _) = r.settled("ok").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    assert_eq!(s.path.as_deref(), Some(&*local.to_string_lossy()));
    assert_eq!(unstamped(s.git), clean("main", WorkspaceKind::Cd));
    assert_eq!(s.remotes, [remote.bare().to_string_lossy()]);

    r.cd("back", Some(remote.spec("rp")), None);
    let (s, _) = r.settled("back").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready);
    assert_eq!(s.path.as_deref(), Some(&*r.managed(Some("rp")).to_string_lossy()));
    assert_eq!(s.git.unwrap().workspace, WorkspaceKind::Managed);
    assert!(s.remotes.is_empty());
}

#[tokio::test]
async fn cd_and_browse_support_linked_worktrees_and_bare_worktree_containers() {
    let remote = Remote::new();
    let mut r = rig();
    let main = remote.clone_to("main-repo");
    let wt = remote.root.path().join("feat-wt");
    git(&main, &["worktree", "add", "-q", "-b", "feat/wt", &wt.to_string_lossy()]);

    r.cd("wt", Some(remote.spec("rp")), Some(&wt));
    let (s, _) = r.settled("wt").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    assert_eq!(s.git.as_ref().and_then(|g| g.branch.as_deref()), Some("feat/wt"));

    // Bare container with `.git` pointer -> `.bare`.
    let container = remote.root.path().join("bare-container");
    std::fs::create_dir_all(&container).unwrap();
    git(&container, &["clone", "-q", "--bare", &remote.bare().to_string_lossy(), ".bare"]);
    std::fs::write(container.join(".git"), "gitdir: ./.bare\n").unwrap();
    git(&container, &["worktree", "add", "-q", "main", "main"]);
    git(&container, &["worktree", "add", "-q", "-b", "feat/b", "feat"]);

    let browsed = gonggong::workspace::browse("b1".into(), Some(container.to_string_lossy().into()), false).await;
    assert_eq!(browsed.git.as_ref().map(|g| g.root.as_str()), Some(&*container.to_string_lossy()));
    assert!(browsed.entries.iter().any(|e| e.name == "main" && e.git));
    assert!(browsed.entries.iter().any(|e| e.name == "feat" && e.git));

    r.cd("bare", Some(remote.spec("rp")), Some(&container));
    let (s, _) = r.settled("bare").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    let repos: Vec<_> = s.git.expect("git status").repos.into_iter().map(|repo| repo.path).collect();
    assert_eq!(repos, vec!["feat", "main"]);

    // Direct bare repository containing linked worktrees.
    let direct = remote.root.path().join("direct.git");
    git(remote.root.path(), &["clone", "-q", "--bare", &remote.bare().to_string_lossy(), "direct.git"]);
    git(&direct, &["worktree", "add", "-q", "wt-main", "main"]);
    r.cd("direct", Some(remote.spec("rp")), Some(&direct));
    let (s, _) = r.settled("direct").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    let repos: Vec<_> = s.git.expect("git status").repos.into_iter().map(|repo| repo.path).collect();
    assert_eq!(repos, vec!["wt-main"]);
}

#[tokio::test]
async fn forced_cd_skips_only_the_group_repo_check() {
    let remote = Remote::new();
    let foreign = Remote::new();
    let mut r = rig();
    let other = foreign.clone_to("other");
    r.cd_with("f1", Some(remote.spec("rp")), Some(&other), true);
    let (s, _) = r.settled("f1").await;
    assert_eq!(s.state, WorkspaceStateKind::Ready, "{:?}", s.error);
    assert_eq!(unstamped(s.git), clean("main", WorkspaceKind::Cd));

    let plain = tempfile::tempdir().unwrap();
    r.cd_with("f2", Some(remote.spec("rp")), Some(plain.path()), true);
    let (s, _) = r.settled("f2").await;
    assert_eq!((s.state, s.git), (WorkspaceStateKind::Ready, None), "{:?}", s.error);

    r.cd_with("f3", Some(remote.spec("rp")), Some(&plain.path().join("missing")), true);
    let (s, _) = r.settled("f3").await;
    assert_eq!((s.state, s.error.as_deref()), (WorkspaceStateKind::Failed, Some("目录不存在")));
}

#[tokio::test]
async fn cd_without_group_repo_accepts_any_usable_directory() {
    let remote = Remote::new();
    let mut r = rig();
    let plain = tempfile::tempdir().unwrap();
    r.cd("plain", None, Some(plain.path()));
    let (s, _) = r.settled("plain").await;
    assert_eq!((s.state, s.git), (WorkspaceStateKind::Ready, None), "{:?}", s.error);

    let foreign = remote.clone_to("any");
    r.cd("repo", None, Some(&foreign));
    let (s, _) = r.settled("repo").await;
    assert_eq!(unstamped(s.git), clean("main", WorkspaceKind::Cd));

    let home = gonggong::config::user_home();
    for (i, path) in [PathBuf::from("/"), home].iter().enumerate() {
        let id = format!("bad{i}");
        r.cd(&id, None, Some(path));
        let (s, _) = r.settled(&id).await;
        assert_eq!(s.state, WorkspaceStateKind::Failed, "{path:?}");
        assert!(s.error.unwrap().contains("范围过大"), "{path:?}");
    }
}

#[tokio::test]
async fn dir_list_shows_subdirectories_with_git_info() {
    let remote = Remote::new();
    let mut r = rig();
    let root = remote.root.path();
    std::fs::create_dir(root.join(".hidden")).unwrap();
    std::fs::write(root.join("file.txt"), "x").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("seed"), root.join("linked")).unwrap();
        std::os::unix::fs::symlink(root.join("file.txt"), root.join("linked.txt")).unwrap();
    }
    let list_with = |r: &Rig, id: &str, path: Option<&Path>, hidden: bool| {
        let path = path.map(|p| p.to_string_lossy().into());
        r.engine.handle(ServerToDaemon::DirList { request_id: id.into(), path, hidden }, &r.out);
    };
    let list = |r: &Rig, id: &str, path: Option<&Path>| list_with(r, id, path, false);
    list(&r, "d1", Some(root));
    let d = dir_result(&mut r.rx).await;
    assert_eq!(d.request_id, "d1");
    let names: Vec<_> = d.entries.iter().map(|e| (e.name.as_str(), e.git)).collect();
    if cfg!(unix) {
        assert_eq!(names, [("linked", true), ("remote.git", false), ("seed", true)]);
    } else {
        assert_eq!(names, [("remote.git", false), ("seed", true)]);
    }
    assert_eq!((d.git, d.unusable, d.error), (None, None, None));
    if cfg!(windows) {
        assert!(d.roots.iter().any(|r| r == "C:\\"), "{:?}", d.roots);
    } else {
        assert_eq!(d.roots, ["/"]);
    }

    list_with(&r, "d1h", Some(root), true);
    let d = dir_result(&mut r.rx).await;
    assert_eq!(d.entries.first().map(|e| e.name.as_str()), Some(".hidden"));

    let seed = root.join("seed");
    list(&r, "d2", Some(&seed));
    let d = dir_result(&mut r.rx).await;
    let g = d.git.unwrap();
    assert_eq!((g.branch.as_deref(), g.remotes.len()), (Some("main"), 1));
    assert_eq!(Path::new(&g.root).canonicalize().unwrap(), seed.canonicalize().unwrap());

    list(&r, "d3", None);
    let d = dir_result(&mut r.rx).await;
    assert_eq!(PathBuf::from(&d.path), gonggong::config::user_home());
    assert!(d.unusable.is_some());

    list(&r, "d4", Some(&root.join("missing")));
    assert_eq!(dir_result(&mut r.rx).await.error.as_deref(), Some("目录不存在"));

    if cfg!(windows) {
        list(&r, "d5", Some(Path::new("C:")));
        let d = dir_result(&mut r.rx).await;
        assert_eq!((d.path.as_str(), d.error), ("C:\\", None));
    }
}

#[tokio::test]
async fn git_status_tracks_ahead_behind_dirty_and_missing_upstream() {
    let remote = Remote::new();
    let dir = remote.clone_to("work");
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "local", "--author", "t <t@gonggong>"]);
    remote.commit("b.txt", "b");
    remote.commit("c.txt", "c");
    git(&dir, &["fetch", "-q"]);
    std::fs::write(dir.join("new.txt"), "x").unwrap();
    let s = git::status(&dir, &[], WorkspaceKind::Managed).await.unwrap();
    let checked = chrono::DateTime::parse_from_rfc3339(s.checked_at.as_deref().unwrap()).unwrap();
    assert!((chrono::Utc::now() - checked.to_utc()).num_seconds() < 60);
    assert_eq!(
        unstamped(Some(s)).unwrap(),
        GitStatus {
            branch: Some("main".into()),
            ahead: Some(1),
            behind: Some(2),
            dirty: true,
            dirty_count: Some(1),
            additions: Some(1),
            deletions: Some(0),
            checked_at: None,
            workspace: WorkspaceKind::Managed,
            repos: vec![],
            head: None,
            ongoing: None,
            conflicts: Some(0),
            stashes: Some(0),
            backing: Some("clone".into()),
        }
    );

    git(&dir, &["checkout", "-q", "-b", "feat/x"]);
    let s = git::status(&dir, &[], WorkspaceKind::Cd).await.unwrap();
    assert_eq!((s.branch.as_deref(), s.ahead, s.behind), (Some("feat/x"), None, None));
}

#[tokio::test]
async fn runs_use_the_managed_clone_recreating_it_if_deleted_or_the_cd_directory() {
    let remote = Remote::new();
    let mut r = rig();
    let start = |run_id: &str, cd: Option<&Path>| RunStart {
        run_id: run_id.into(),
        group_id: "g1".into(),
        group_name: "支付组".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "小码".into(),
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
            repo: Some(remote.spec("rp")),
            cd_path: cd.map(|p| p.to_string_lossy().into_owned()),
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: None,
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: Some("requested".into()),
        prompt: RunPrompt {
            text: "mock:echo".into(),
            triggered_by: "t".into(),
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
    let cwd = |d: &RunDone| -> PathBuf {
        let v: serde_json::Value = serde_json::from_str(&d.reply).unwrap_or_else(|_| panic!("{d:?}"));
        PathBuf::from(v["cwd"].as_str().unwrap()).canonicalize().unwrap()
    };

    r.engine.handle(ServerToDaemon::RunStart(Box::new(start("r1", None))), &r.out);
    let d = done(&mut r.rx).await;
    let managed = r.managed(Some("rp"));
    assert_eq!(cwd(&d), managed.canonicalize().unwrap());
    assert!(managed.join("README.md").is_file());

    let local = remote.clone_to("local");
    r.engine.handle(ServerToDaemon::RunStart(Box::new(start("r2", Some(&local)))), &r.out);
    assert_eq!(cwd(&done(&mut r.rx).await), local.canonicalize().unwrap());

    let gone = local.join("nope");
    r.engine.handle(ServerToDaemon::RunStart(Box::new(start("r3", Some(&gone)))), &r.out);
    let d = done(&mut r.rx).await;
    assert_eq!(d.outcome, RunOutcome::Failed);
    assert!(d.error.unwrap().contains("目录不存在"));
}

#[tokio::test]
async fn runs_of_different_groups_in_one_directory_take_turns() {
    let mut r = rig();
    let dir = tempfile::tempdir().unwrap();
    let cmd = "mock:sh echo start >> log; sleep 1; echo end >> log";
    for (run, group) in [("r1", "g1"), ("r2", "g2")] {
        let mut s = run_start(run, group, dir.path());
        s.prompt.text = cmd.into();
        r.engine.handle(ServerToDaemon::RunStart(Box::new(s)), &r.out);
    }
    done(&mut r.rx).await;
    done(&mut r.rx).await;
    let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
    assert_eq!(log, "start\nend\nstart\nend\n");
}

fn echoed(d: &RunDone) -> serde_json::Value {
    serde_json::from_str(&d.reply).unwrap_or_else(|_| panic!("{d:?}"))
}

#[tokio::test]
async fn a_run_moves_the_old_workspace_and_its_extra_repos_before_starting() {
    let (main, web) = (Remote::new(), Remote::new());
    let mut r = rig();
    let h = r.home.path().to_path_buf();
    local_work(&main, &managed_root(&h, "g1", "b1", Some("rp")));
    local_work(&web, &managed_root(&h, "g1", "b1", Some("rw")).join("remote"));
    let mut s = run_start("r1", "g1", Path::new("/unused"));
    (s.group_name, s.bot.name) = ("支付组".into(), "小码".into());
    s.workspace = WorkspaceSpec {
        repo: Some(main.spec("rp")),
        cd_path: None,
        protect_base: false,
        extra_dirs: vec![],
        extra_repos: vec![web.spec("rw")],
        allow_worktree: None,
        ..Default::default()
    };
    r.engine.handle(ServerToDaemon::RunStart(Box::new(s)), &r.out);
    let v = echoed(&done(&mut r.rx).await);
    let placed = layout::read(&h);
    let (dir, extra) = (&placed["g1/b1/rp"], &placed["g1/b1/rw"]);
    assert!(dir.starts_with(r.named().join("支付组/小码")) && extra.starts_with(r.named().join("支付组/小码")));
    assert_eq!(PathBuf::from(v["cwd"].as_str().unwrap()), *dir);
    assert_eq!(v["additionalDirectories"], serde_json::json!([extra]));
    kept_local_work(dir);
    kept_local_work(extra);
    assert!(!h.join("workspaces/g1").exists());
}

/// A workspace moved since the agent's session was opened: the next turn gets a new adapter process in the new
/// directory instead of the live session still in the old one.
#[tokio::test]
async fn a_turn_in_another_directory_gets_a_new_adapter_process() {
    let mut r = rig();
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    r.engine.handle(ServerToDaemon::RunStart(Box::new(run_start("r1", "g1", a.path()))), &r.out);
    let first = done(&mut r.rx).await;
    let mut next = run_start("r2", "g1", b.path());
    next.resume_session_id = first.session_id.clone();
    r.engine.handle(ServerToDaemon::RunStart(Box::new(next)), &r.out);
    let v = echoed(&done(&mut r.rx).await);
    assert_eq!(PathBuf::from(v["cwd"].as_str().unwrap()), b.path());
    assert_ne!(v["pid"], echoed(&first)["pid"]);
}

fn run_start(run_id: &str, group: &str, cd: &Path) -> RunStart {
    RunStart {
        run_id: run_id.into(),
        group_id: group.into(),
        group_name: String::new(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "bot".into(),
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
            repo: None,
            cd_path: Some(cd.to_string_lossy().into_owned()),
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: None,
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        prompt: RunPrompt {
            text: "mock:echo".into(),
            triggered_by: "t".into(),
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
    }
}

#[tokio::test]
async fn dir_create_makes_a_folder_and_dir_list_offers_it() {
    let mut r = rig();
    let root = tempfile::tempdir().unwrap();
    let parent = root.path().to_string_lossy().into_owned();
    let create = |r: &Rig, id: &str, name: &str| {
        let msg = ServerToDaemon::DirCreate { request_id: id.into(), parent: parent.clone(), name: name.into() };
        r.engine.handle(msg, &r.out);
    };
    create(&r, "c1", "新项目");
    let (id, path, error) = created(&mut r.rx).await;
    assert_eq!((id.as_str(), error), ("c1", None));
    assert_eq!(path.map(PathBuf::from), Some(root.path().join("新项目")));
    create(&r, "c2", "../x");
    assert_eq!(created(&mut r.rx).await.2.as_deref(), Some("文件夹名称不合法"));

    r.engine
        .handle(ServerToDaemon::DirList { request_id: "d".into(), path: Some(parent.clone()), hidden: false }, &r.out);
    let d = dir_result(&mut r.rx).await;
    assert!(d.can_create);
    assert_eq!(d.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新项目"]);
    assert!(d.entries[0].modified.is_some());
    assert!(d.places.iter().any(|p| p.kind == gonggong::protocol::DirPlaceKind::Home), "{:?}", d.places);
}

async fn created(rx: &mut OutboxRx) -> (String, Option<String>, Option<String>) {
    match tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap() {
        DaemonToServer::DirCreateResult { request_id, path, error } => (request_id, path, error),
        other => panic!("unexpected {other:?}"),
    }
}

async fn dir_result(rx: &mut OutboxRx) -> DirResult {
    match tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.unwrap().unwrap() {
        DaemonToServer::DirResult(d) => d,
        other => panic!("unexpected {other:?}"),
    }
}

async fn done(rx: &mut OutboxRx) -> RunDone {
    loop {
        if let DaemonToServer::RunDone(d) =
            tokio::time::timeout(Duration::from_secs(30), rx.recv()).await.unwrap().unwrap()
        {
            return d;
        }
    }
}

/// Deleting a workspace warns about work on any local branch, not only the checked-out one.
#[tokio::test]
async fn counts_unpushed_commits_on_every_local_branch_not_just_head() {
    use gonggong::workspace::{Changes, changes, list};
    let remote = Remote::new();
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("workspaces/g/b/r1");
    std::fs::create_dir_all(&root).unwrap();
    git(&root, &["clone", "-q", &remote.url(), "app"]);
    let dir = root.join("app");
    git(&dir, &["checkout", "-q", "-b", "feature"]);
    for f in ["a", "b"] {
        std::fs::write(dir.join(f), f).unwrap();
        git(&dir, &["add", f]);
        git(&dir, &["commit", "-qm", f]);
    }
    git(&dir, &["checkout", "-q", "main"]);
    git(&dir, &["branch", "-q", "no-upstream"]);
    let entry = list(home.path(), &[]).remove(0);
    let two = Ok(Some(Changes { uncommitted: 0, unpushed: 2 }));
    assert_eq!(changes(&entry).await, two, "HEAD is clean and pushed");
    git(&dir, &["checkout", "-q", "--detach", "feature"]);
    git(&dir, &["branch", "-qD", "feature"]);
    assert_eq!(changes(&entry).await, two, "a detached HEAD counts too");
}

/// A git that cannot read the clone leaves the work unknown, never "nothing to lose".
#[tokio::test]
async fn a_failing_git_leaves_unsaved_work_unknown_not_zero() {
    use gonggong::workspace::{changes, list};
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("workspaces/g/b/r1/app");
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q"]);
    std::fs::write(dir.join(".git/config"), "[broken").unwrap();
    let entry = list(home.path(), &[]).remove(0);
    assert!(changes(&entry).await.is_err());
}
