    use super::testing::{Remote, run};
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn status_reports_position_against_the_known_upstream_without_fetching() {
        let r = Remote::new();
        let w = r.clone_to("w");
        r.commit("a.txt", "a");
        assert_eq!(status(&w, &[], WorkspaceKind::Managed).await.unwrap().behind, Some(0));
        run(&w, &["fetch", "-q"]);
        let s = status(&w, &[], WorkspaceKind::Managed).await.unwrap();
        assert_eq!((s.branch.as_deref(), s.ahead, s.behind), (Some("main"), Some(0), Some(1)));
        run(&w, &["checkout", "-q", "--detach"]);
        let s = status(&w, &[], WorkspaceKind::Managed).await.unwrap();
        assert_eq!((s.branch, s.ahead, s.behind), (None, None, None));
    }

    #[tokio::test]
    async fn untracked_files_make_the_tree_dirty_but_the_private_dir_does_not() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::create_dir_all(w.join(".gonggong")).unwrap();
        fs::write(w.join(".gonggong/state"), "x").unwrap();
        assert!(!status(&w, &[], WorkspaceKind::Cd).await.unwrap().dirty);
        fs::write(w.join("new.txt"), "x").unwrap();
        assert!(status(&w, &[], WorkspaceKind::Cd).await.unwrap().dirty);
    }

    #[tokio::test]
    async fn status_counts_uncommitted_lines_without_ignored_or_private_files() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join(".gitignore"), "ignored.txt\n").unwrap();
        run(&w, &["add", ".gitignore"]);
        run(&w, &["commit", "-q", "-m", "ignore"]);
        fs::write(w.join("ignored.txt"), "not counted\n").unwrap();
        fs::create_dir_all(w.join(".gonggong")).unwrap();
        fs::write(w.join(".gonggong/state"), "not counted\n").unwrap();
        fs::write(w.join("README.md"), "changed\n").unwrap();
        fs::write(w.join("new.txt"), "one\ntwo\n").unwrap();
        run(&w, &["add", "new.txt"]);
        let s = status(&w, &[], WorkspaceKind::Managed).await.unwrap();
        assert_eq!((s.additions, s.deletions), (Some(3), Some(1)));
    }

    #[tokio::test]
    async fn counts_paths_changed_during_the_turn() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("pre.txt"), "already dirty").unwrap();
        fs::write(w.join("same.txt"), "untouched dirty").unwrap();
        let snap = snapshot(&w).await.unwrap();
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 0);

        fs::write(w.join("pre.txt"), "edited again").unwrap();
        fs::write(w.join("new.txt"), "untracked").unwrap();
        fs::create_dir_all(w.join(".gonggong")).unwrap();
        fs::write(w.join(".gonggong/log"), "private").unwrap();
        fs::write(w.join("c1.txt"), "c").unwrap();
        fs::write(w.join("README.md"), "changed").unwrap();
        run(&w, &["add", "c1.txt", "README.md"]);
        run(&w, &["commit", "-q", "-m", "turn"]);
        // pre.txt, new.txt, c1.txt, README.md
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 4);
    }

    #[tokio::test]
    async fn tracks_changes_when_the_private_dir_is_git_excluded() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::create_dir_all(w.join(".gonggong/attachments/m1")).unwrap();
        fs::write(w.join(".gonggong/attachments/m1/shot.png"), "png").unwrap();
        fs::write(w.join(".git/info/exclude"), ".gonggong/\n").unwrap();
        let snap = snapshot(&w).await.unwrap();
        fs::write(w.join("new.txt"), "untracked").unwrap();
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 1);
        assert!(patch_since(&w, &snap).await.unwrap().patch.is_some_and(|p| p.contains("new.txt")));
    }

    #[tokio::test]
    async fn uncommitted_patch_covers_edits_and_untracked_files() {
        let r = Remote::new();
        let w = r.clone_to("w");
        assert_eq!(uncommitted_patch(&w, &[]).await.unwrap().patch, None);
        fs::write(w.join("README.md"), "changed\n").unwrap();
        fs::write(w.join("new.txt"), "untracked\n").unwrap();
        let p = uncommitted_patch(&w, &[]).await.unwrap().patch.unwrap();
        assert!(p.contains("diff --git a/README.md b/README.md") && p.contains("+changed"));
        assert!(p.contains("b/new.txt") && p.contains("+untracked"));
    }

    #[tokio::test]
    async fn patches_keep_non_ascii_paths_readable() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("计划.md"), "中文\n").unwrap();
        let p = uncommitted_patch(&w, &[]).await.unwrap().patch.unwrap();
        assert!(p.contains("diff --git a/计划.md b/计划.md"), "{p}");
    }

    #[tokio::test]
    async fn base_patch_compares_a_branch_with_main_and_is_none_on_main() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let on_main = base_patch(&w, &[]).await.unwrap();
        assert_eq!(on_main, Diff { patch: None, repos: vec![root(Some("main"), None)] });

        run(&w, &["checkout", "-q", "-b", "feat/x"]);
        fs::write(w.join("feature.txt"), "f\n").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "feature"]);
        fs::write(w.join("wip.txt"), "wip\n").unwrap();
        // Main moving on upstream must not show up as a removal on the branch (merge base).
        r.commit("later.txt", "later");
        run(&w, &["fetch", "-q"]);
        let b = base_patch(&w, &[]).await.unwrap();
        assert_eq!(b.repos, vec![root(Some("feat/x"), Some("origin/main"))]);
        let p = b.patch.unwrap();
        assert!(p.contains("b/feature.txt") && p.contains("b/wip.txt"));
        assert!(!p.contains("later.txt"));
    }

    #[tokio::test]
    async fn commits_on_a_new_branch_count() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let snap = snapshot(&w).await.unwrap();
        run(&w, &["checkout", "-q", "-b", "feat/hello"]);
        fs::write(w.join("hello.txt"), "hi").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "hello"]);
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 1);
        assert_eq!(status(&w, &[], WorkspaceKind::Managed).await.unwrap().branch.as_deref(), Some("feat/hello"));
    }

    #[tokio::test]
    async fn patch_holds_only_this_turns_changes() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("gone.txt"), "bye\n").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "gone"]);
        fs::write(w.join("pre.txt"), "dirty before\n").unwrap();
        let snap = snapshot(&w).await.unwrap();
        assert_eq!(patch_since(&w, &snap).await.unwrap().patch, None);

        fs::write(w.join("README.md"), "hi\nmore\n").unwrap();
        fs::write(w.join("new.txt"), "fresh\n").unwrap();
        fs::remove_file(w.join("gone.txt")).unwrap();
        fs::write(w.join("pre.txt"), "dirty before\nand during\n").unwrap();
        fs::write(w.join("logo.bin"), [0u8, 159, 146, 150, 0, 1]).unwrap();
        fs::create_dir_all(w.join(".gonggong")).unwrap();
        fs::write(w.join(".gonggong/state"), "private\n").unwrap();
        let p = patch_since(&w, &snap).await.unwrap().patch.unwrap();
        assert!(p.contains("diff --git a/README.md b/README.md\n"), "{p}");
        assert!(p.contains("\n hi\n+more\n"), "{p}");
        assert!(p.contains("diff --git a/new.txt b/new.txt\nnew file mode 100644\n"), "{p}");
        assert!(p.contains("+fresh\n"), "{p}");
        assert!(p.contains("diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n"), "{p}");
        assert!(p.contains("\n dirty before\n+and during\n"), "pre-turn dirt is the baseline: {p}");
        assert!(p.contains("Binary files /dev/null and b/logo.bin differ"), "{p}");
        assert!(!p.contains(".gonggong"), "{p}");
        // The work tree was not touched: the real index still has no staged changes.
        assert_eq!(run(&w, &["diff", "--cached", "--name-only"]), "");
    }

    #[tokio::test]
    async fn patch_includes_changes_committed_during_the_turn() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let snap = snapshot(&w).await.unwrap();
        fs::write(w.join("c.txt"), "committed\n").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "turn"]);
        let p = patch_since(&w, &snap).await.unwrap().patch.unwrap();
        assert!(p.contains("+committed\n"), "{p}");
    }

    fn read(w: &Path, f: &str) -> Option<String> {
        fs::read_to_string(w.join(f)).ok()
    }

    #[tokio::test]
    async fn discard_restores_only_what_the_turn_touched() {
        let r = Remote::new();
        r.commit("gone.txt", "tracked\n");
        r.commit("edit.txt", "base\n");
        let w = r.clone_to("w");
        // Uncommitted work from before the turn.
        fs::write(w.join("README.md"), "local wip\n").unwrap();
        fs::write(w.join("mine.txt"), "untracked wip\n").unwrap();
        fs::write(w.join("pre.txt"), "pre-turn draft\n").unwrap();
        fs::write(w.join("drop.txt"), "untracked, deleted by the turn\n").unwrap();
        let snap = snapshot(&w).await.unwrap();

        fs::write(w.join("pre.txt"), "rewritten by the turn\n").unwrap();
        fs::remove_file(w.join("drop.txt")).unwrap();
        fs::write(w.join("edit.txt"), "changed\n").unwrap();
        fs::remove_file(w.join("gone.txt")).unwrap();
        fs::create_dir_all(w.join("src/new")).unwrap();
        fs::write(w.join("src/new/a.rs"), "fn a() {}\n").unwrap();
        fs::write(w.join("staged*.txt"), "new and staged\n").unwrap();
        run(&w, &["add", "staged*.txt"]);
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 6);

        assert_eq!(discard(&w, &snap).await.unwrap(), 6);
        assert_eq!(read(&w, "README.md").as_deref(), Some("local wip\n"));
        assert_eq!(read(&w, "mine.txt").as_deref(), Some("untracked wip\n"));
        assert_eq!(read(&w, "pre.txt").as_deref(), Some("pre-turn draft\n"));
        assert_eq!(read(&w, "drop.txt").as_deref(), Some("untracked, deleted by the turn\n"));
        assert_eq!(read(&w, "edit.txt").as_deref(), Some("base\n"));
        assert_eq!(read(&w, "gone.txt").as_deref(), Some("tracked\n"));
        assert!(!w.join("src").exists());
        assert!(!w.join("staged*.txt").exists());
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 0);
        let status = git(&w, &["status", "--porcelain"]).await.unwrap();
        assert_eq!(status, " M README.md\n?? drop.txt\n?? mine.txt\n?? pre.txt\n");
    }

    #[tokio::test]
    async fn discard_restores_files_committed_during_the_turn_without_rewriting_history() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let snap = snapshot(&w).await.unwrap();
        fs::write(w.join("README.md"), "committed by the turn\n").unwrap();
        fs::write(w.join("c.txt"), "c").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "turn"]);
        assert_eq!(discard(&w, &snap).await.unwrap(), 2);
        assert_eq!(read(&w, "README.md").as_deref(), Some("hi\n"));
        assert!(!w.join("c.txt").exists());
        assert_eq!(status(&w, &[], WorkspaceKind::Managed).await.unwrap().ahead, Some(1));
    }

    #[tokio::test]
    async fn patches_show_submodule_contents_instead_of_their_commit_pointers() {
        let r = Remote::new();
        let w = r.clone_to("w");
        r.add_submodule(&w, "lib", "my lib");
        fs::write(w.join("my lib/a.txt"), "a\nedited\n").unwrap();
        fs::write(w.join("my lib/n.txt"), "new\n").unwrap();
        let p = uncommitted_patch(&w, &[]).await.unwrap().patch.unwrap();
        assert!(p.contains("diff --git a/my lib/a.txt b/my lib/a.txt\n") && p.contains("+edited\n"), "{p}");
        assert!(p.contains("b/my lib/n.txt") && p.contains("+new\n"), "{p}");

        // A submodule's uncommitted work starts at its own HEAD, not at the commit the parent records.
        run(&w.join("my lib"), &["add", "-A"]);
        run(&w.join("my lib"), &["commit", "-q", "-m", "sub"]);
        let d = uncommitted_patch(&w, &[]).await.unwrap();
        assert_eq!(d.patch, None, "the bumped pointer is no content change");
        fs::write(w.join("my lib/n.txt"), "new\nwip\n").unwrap();
        let p = uncommitted_patch(&w, &[]).await.unwrap().patch.unwrap();
        assert!(p.contains("diff --git a/my lib/n.txt b/my lib/n.txt\n") && p.contains(" new\n+wip\n"), "{p}");
        assert!(!p.contains("a.txt") && !p.contains("Subproject commit"), "{p}");
    }

    #[tokio::test]
    async fn turns_track_additional_directories_under_their_absolute_paths() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let e = r.clone_to("sdk");
        let plain = r.root.path().join("notes");
        fs::create_dir_all(&plain).unwrap();
        let tracked = track(&w, &[e.clone(), plain.clone()]).await;
        let labels: Vec<_> = tracked.iter().map(|t| t.label.clone()).collect();
        assert_eq!(labels, vec![String::new(), e.to_string_lossy().into_owned()]);

        fs::write(w.join("README.md"), "hi\nmain\n").unwrap();
        fs::write(e.join("sdk.txt"), "sdk\n").unwrap();
        fs::write(plain.join("n.txt"), "untracked dir\n").unwrap();
        assert_eq!(turn_changed(&tracked).await.unwrap(), 2);
        let d = turn_patch(&tracked).await.unwrap();
        let ep = e.to_string_lossy();
        assert_eq!(d.repos, vec![root(Some("main"), None), repo(&ep, RepoKind::Extra, Some("main"), None)]);
        let p = d.patch.unwrap();
        assert!(p.contains("diff --git a/README.md b/README.md\n"), "{p}");
        assert!(p.contains(&format!("diff --git a/{ep}/sdk.txt b/{ep}/sdk.txt\n")), "{p}");

        assert_eq!(turn_discard(&tracked).await.unwrap(), 2);
        assert!(!e.join("sdk.txt").exists());
        assert_eq!(fs::read_to_string(w.join("README.md")).unwrap(), "hi\n");
    }

    #[tokio::test]
    async fn additional_directories_join_status_and_scoped_patches() {
        let r = Remote::new();
        let e = r.clone_to("sdk");
        let ep = e.to_string_lossy().into_owned();
        fs::write(e.join("sdk.txt"), "sdk\n").unwrap();
        // A repo-less workspace still reports the repos of its additional directories.
        let ws = tempfile::tempdir().unwrap();
        let s = status(ws.path(), std::slice::from_ref(&e), WorkspaceKind::Managed).await.unwrap();
        let sdk = RepoStatus {
            path: ep.clone(),
            kind: RepoKind::Extra,
            branch: Some("main".into()),
            ahead: Some(0),
            behind: Some(0),
            dirty: true,
        };
        assert_eq!((s.branch, s.repos), (None, vec![sdk]));
        let d = uncommitted_patch(ws.path(), std::slice::from_ref(&e)).await.unwrap();
        assert_eq!(d.repos, vec![repo(&ep, RepoKind::Extra, Some("main"), None)]);
        assert!(d.patch.unwrap().contains(&format!("b/{ep}/sdk.txt")));

        let w = r.clone_to("w");
        let s = status(&w, std::slice::from_ref(&e), WorkspaceKind::Managed).await.unwrap();
        assert_eq!((s.branch.as_deref(), s.repos.len(), s.repos[0].kind), (Some("main"), 1, RepoKind::Extra));
        assert_eq!(base_patch(&w, &[e]).await.unwrap().patch, None);
    }

    fn root(branch: Option<&str>, base: Option<&str>) -> DiffRepo {
        repo("", RepoKind::Root, branch, base)
    }

    fn repo(path: &str, kind: RepoKind, branch: Option<&str>, base: Option<&str>) -> DiffRepo {
        let (branch, base) = (branch.map(String::from), base.map(String::from));
        DiffRepo { path: path.into(), kind, branch, base, truncated: false }
    }

    /// `git init` at `dir` with one commit of `a.txt`.
    fn init(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        run(dir, &["init", "-q", "-b", "main"]);
        fs::write(dir.join("a.txt"), "a\n").unwrap();
        run(dir, &["add", "-A"]);
        run(dir, &["commit", "-q", "-m", "a"]);
    }

    #[tokio::test]
    async fn base_scope_compares_each_repo_with_its_own_main() {
        let r = Remote::new();
        let w = r.clone_to("w");
        r.add_submodule(&w, "lib", "lib");
        let sub = w.join("lib");
        run(&sub, &["checkout", "-q", "-b", "feat/y"]);
        fs::write(sub.join("b.txt"), "b\n").unwrap();
        run(&sub, &["add", "-A"]);
        run(&sub, &["commit", "-q", "-m", "b"]);
        fs::write(sub.join("a.txt"), "a\nwip\n").unwrap();
        // The root sits on its main: it adds nothing, but must not blank the submodule's changes.
        let d = base_patch(&w, &[]).await.unwrap();
        let main = main_branch(&sub).await;
        assert_eq!(
            d.repos,
            vec![root(Some("main"), None), repo("lib", RepoKind::Submodule, Some("feat/y"), main.as_deref())]
        );
        assert!(main.is_some());
        let p = d.patch.unwrap();
        assert!(p.contains("diff --git a/lib/b.txt b/lib/b.txt\n") && p.contains("+wip\n"), "{p}");
        assert!(!p.contains("Subproject commit"), "{p}");

        run(&sub, &["checkout", "-q", "-f", "main"]);
        assert_eq!(base_patch(&w, &[]).await.unwrap().patch, None);
    }

    #[tokio::test]
    async fn discovers_nested_repos_below_a_non_git_root() {
        let r = Remote::new();
        let ws = r.root.path().join("ws");
        init(&ws.join("a"));
        init(&ws.join("a/inner"));
        init(&ws.join("x/y/c"));
        init(&ws.join("x/y/z/d"));
        init(&ws.join("node_modules/n"));
        init(&ws.join(".hidden/h"));
        let lib = r.clone_to("ws/p/lib");
        r.add_submodule(&lib, "vendor", "vendor");
        let found: Vec<_> = discover(&ws).await.into_iter().map(|r| (r.path, r.kind)).collect();
        let want = [("a", RepoKind::Nested), ("p/lib", RepoKind::Nested), ("p/lib/vendor", RepoKind::Submodule)];
        let mut want: Vec<_> = want.into_iter().map(|(p, k)| (p.to_string(), k)).collect();
        want.push(("x/y/c".into(), RepoKind::Nested));
        assert_eq!(found, want);

        let w = r.clone_to("w");
        r.add_submodule(&w, "lib", "lib");
        init(&w.join("own"));
        let found: Vec<_> = discover(&w).await.into_iter().map(|r| (r.path, r.kind)).collect();
        assert_eq!(found, vec![(String::new(), RepoKind::Root), ("lib".into(), RepoKind::Submodule)]);
    }

    #[tokio::test]
    async fn non_git_roots_diff_and_report_their_nested_repos() {
        let ws = tempfile::tempdir().unwrap();
        let ws = ws.path();
        assert_eq!(uncommitted_patch(ws, &[]).await.unwrap_err(), not_git());
        assert_eq!(status(ws, &[], WorkspaceKind::Cd).await.unwrap_err(), not_git());
        init(&ws.join("a"));
        init(&ws.join("b"));
        fs::write(ws.join("a/a.txt"), "a\nmore\n").unwrap();
        run(&ws.join("b"), &["checkout", "-q", "-b", "feat/x"]);
        fs::write(ws.join("b/new.txt"), "n\n").unwrap();
        run(&ws.join("b"), &["add", "-A"]);
        run(&ws.join("b"), &["commit", "-q", "-m", "n"]);

        let d = uncommitted_patch(ws, &[]).await.unwrap();
        let p = d.patch.unwrap();
        assert!(p.contains("diff --git a/a/a.txt b/a/a.txt\n") && !p.contains("new.txt"), "{p}");
        let a = repo("a", RepoKind::Nested, Some("main"), None);
        assert_eq!(d.repos, vec![a.clone(), repo("b", RepoKind::Nested, Some("feat/x"), None)]);

        let d = base_patch(ws, &[]).await.unwrap();
        let p = d.patch.unwrap();
        assert!(p.contains("diff --git a/b/new.txt b/b/new.txt\n") && !p.contains("a/a.txt"), "{p}");
        assert_eq!(d.repos, vec![a, repo("b", RepoKind::Nested, Some("feat/x"), Some("main"))]);

        let s = status(ws, &[], WorkspaceKind::Cd).await.unwrap();
        let st = |path: &str, branch: &str, dirty| RepoStatus {
            path: path.into(),
            kind: RepoKind::Nested,
            branch: Some(branch.into()),
            ahead: None,
            behind: None,
            dirty,
        };
        let want = GitStatus {
            branch: None,
            ahead: None,
            behind: None,
            dirty: false,
            dirty_count: None,
            additions: None,
            deletions: None,
            checked_at: None,
            workspace: WorkspaceKind::Cd,
            repos: vec![st("a", "main", true), st("b", "feat/x", false)],
            head: None,
            ongoing: None,
            conflicts: None,
            stashes: None,
            backing: None,
        };
        assert!(s.checked_at.is_some());
        assert_eq!(GitStatus { checked_at: None, ..s }, want);
    }

    #[tokio::test]
    async fn status_reports_submodules_on_their_own() {
        let r = Remote::new();
        let w = r.clone_to("w");
        r.add_submodule(&w, "lib", "lib");
        run(&w.join("lib"), &["checkout", "-q", "-b", "feat/y"]);
        fs::write(w.join("lib/n.txt"), "n\n").unwrap();
        let s = status(&w, &[], WorkspaceKind::Managed).await.unwrap();
        assert_eq!((s.branch.as_deref(), s.dirty), (Some("main"), true));
        let lib = RepoStatus {
            path: "lib".into(),
            kind: RepoKind::Submodule,
            branch: Some("feat/y".into()),
            ahead: None,
            behind: None,
            dirty: true,
        };
        assert_eq!(s.repos, vec![lib]);
    }

    #[tokio::test]
    async fn repos_past_the_patch_cap_are_marked_truncated() {
        let ws = tempfile::tempdir().unwrap();
        let ws = ws.path();
        for name in ["a", "b", "c"] {
            init(&ws.join(name));
        }
        fs::write(ws.join("a/a.txt"), "small\n").unwrap();
        fs::write(ws.join("b/big.txt"), "x\n".repeat(PATCH_MAX_BYTES)).unwrap();
        fs::write(ws.join("c/a.txt"), "small\n").unwrap();
        let d = uncommitted_patch(ws, &[]).await.unwrap();
        assert!(d.patch.unwrap().ends_with(patch_truncated()));
        let truncated: Vec<_> = d.repos.iter().map(|r| (r.path.as_str(), r.truncated)).collect();
        assert_eq!(truncated, [("a", false), ("b", true), ("c", true)]);
    }

    #[tokio::test]
    async fn turns_track_patch_count_and_discard_inside_submodules() {
        let r = Remote::new();
        let w = r.clone_to("w");
        r.add_submodule(&w, "lib", "lib");
        let sub = w.join("lib");
        fs::write(sub.join("pre.txt"), "dirty before\n").unwrap();
        let snap = snapshot(&w).await.unwrap();
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 0);
        assert_eq!(patch_since(&w, &snap).await.unwrap().patch, None);

        fs::write(sub.join("pre.txt"), "dirty before\nand during\n").unwrap();
        fs::write(sub.join("a.txt"), "changed\n").unwrap();
        fs::write(sub.join("c.txt"), "committed\n").unwrap();
        run(&sub, &["add", "c.txt"]);
        run(&sub, &["commit", "-q", "-m", "turn"]);
        fs::write(w.join("top.txt"), "top\n").unwrap();
        let d = patch_since(&w, &snap).await.unwrap();
        let lib = repo("lib", RepoKind::Submodule, Some("main"), None);
        assert_eq!(d.repos, vec![root(Some("main"), None), lib]);
        let p = d.patch.unwrap();
        assert!(p.contains("diff --git a/lib/pre.txt b/lib/pre.txt\n") && p.contains("\n dirty before\n+and during\n"));
        assert!(p.contains("b/lib/c.txt") && p.contains("b/top.txt") && !p.contains("Subproject commit"), "{p}");
        // top.txt, lib/pre.txt, lib/a.txt, lib/c.txt
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 4);

        assert_eq!(discard(&w, &snap).await.unwrap(), 4);
        assert_eq!(read(&sub, "pre.txt").as_deref(), Some("dirty before\n"));
        assert_eq!(read(&sub, "a.txt").as_deref(), Some("a\n"));
        assert!(!sub.join("c.txt").exists() && !w.join("top.txt").exists());
    }

    #[test]
    fn caps_patches_at_a_line_boundary() {
        let small = "diff --git a/a b/a\n+x\n".to_string();
        assert_eq!(cap_patch(small.clone()), small);
        let line = format!("+{}\n", "é".repeat(99));
        let big = line.repeat(PATCH_MAX_BYTES / line.len() + 10);
        let capped = cap_patch(big);
        assert!(capped.len() <= PATCH_MAX_BYTES, "{}", capped.len());
        assert!(capped.ends_with(patch_truncated()));
        let body = capped.strip_suffix(patch_truncated()).unwrap();
        assert!(body.ends_with('\n') && body.lines().all(|l| l == line.trim_end()));
    }

    #[tokio::test]
    async fn edits_to_already_dirty_files_count_without_their_porcelain_changing() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("README.md"), "dirty before\n").unwrap();
        fs::write(w.join("draft.txt"), "untracked before\n").unwrap();
        let snap = snapshot(&w).await.unwrap();
        fs::write(w.join("README.md"), "dirty before\nand during\n").unwrap();
        fs::write(w.join("draft.txt"), "untracked before\nand during\n").unwrap();
        assert_eq!(git(&w, &["status", "--porcelain"]).await.unwrap(), " M README.md\n?? draft.txt\n");
        assert_eq!(changed_since(&w, &snap).await.unwrap(), 2);
    }

    #[tokio::test]
    async fn a_huge_patch_is_cut_while_it_is_read() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("big.txt"), "x\n".repeat(4 << 20)).unwrap();
        let out = git_capped(&w, &["diff", "--no-index", "--", "/dev/null", "big.txt"], 1000).await.unwrap();
        assert_eq!(out.len(), 1000);
        let p = uncommitted_patch(&w, &[]).await.unwrap().patch.unwrap();
        assert!(p.len() <= PATCH_MAX_BYTES && p.ends_with(patch_truncated()), "{}", p.len());
    }

    #[test]
    fn repo_detection_needs_a_git_root() {
        let r = Remote::new();
        let w = r.clone_to("w");
        assert!(is_repo(&w));
        fs::create_dir_all(w.join("sub")).unwrap();
        assert!(!is_repo(&w.join("sub")));
    }

    #[test]
    fn transient_lock_errors_cover_index_packed_refs_config_and_ref_locks() {
        assert!(is_transient_lock_error(b"fatal: Unable to create '/r/.git/index.lock': File exists."));
        assert!(is_transient_lock_error(b"fatal: Unable to create '/r/packed-refs.lock': File exists."));
        assert!(is_transient_lock_error(b"error: could not lock config file /r/config: config.lock"));
        assert!(is_transient_lock_error(b"error: cannot lock ref 'refs/heads/main': is at ..."));
        assert!(!is_transient_lock_error(b"fatal: not a git repository"));
    }
