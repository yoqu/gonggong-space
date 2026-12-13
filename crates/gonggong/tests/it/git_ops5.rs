use super::git_ops::{commit, rig};
use gonggong::protocol::*;
use std::fs;

#[tokio::test]
async fn writes_record_each_real_git_command_in_order_on_success_and_failure() {
    let mut r = rig();
    fs::write(r.work.join("console.txt"), "one\n").unwrap();
    r.git(GitActionKind::Commit, |q| q.message = Some("console".into())).await.unwrap();
    let commands = r.detail.take().unwrap().commands.unwrap();
    let names: Vec<_> = commands.iter().map(|c| c.command.as_str()).collect();
    let add = names.iter().position(|c| c.contains(" add -A --")).unwrap();
    let commit = names.iter().rposition(|c| c.contains(" commit -m console")).unwrap();
    assert!(add < commit, "{names:?}");
    assert!(commands.iter().all(|c| c.exit_code.is_some() && !c.truncated));
    assert!(commands.iter().filter(|c| c.command.contains(" check-ignore ")).all(|c| c.exit_code == Some(1)));
    assert!(commands.iter().all(|c| c.started_at.ends_with('Z')));
    assert!(commands.last().unwrap().stdout.contains("console"));

    let error = r.git(GitActionKind::Commit, |q| q.message = Some("nothing".into())).await.unwrap_err();
    assert_eq!(error, "没有可提交的改动");
    let commands = r.detail.take().unwrap().commands.unwrap();
    assert!(commands.len() >= 2);
    assert!(commands.iter().any(|c| c.command.contains(" add -A --") && c.exit_code == Some(0)));
    assert!(commands.iter().any(|c| c.command.contains(" diff --cached --quiet") && c.exit_code == Some(0)));
}

#[tokio::test]
async fn remote_writes_record_stdout_stderr_and_a_failing_exit() {
    let mut r = rig();
    commit(&r.work, "console.txt", "one\n", "console");
    let req = |q: &mut GitAction| {
        q.branch = Some("main".into());
        q.remote = Some("origin".into());
    };
    r.git(GitActionKind::Push, req).await.unwrap();
    let commands = r.detail.take().unwrap().commands.unwrap();
    let push = commands.iter().find(|c| c.command.contains(" push --porcelain")).unwrap();
    assert_eq!(push.exit_code, Some(0));
    assert!(!push.stdout.is_empty() || !push.stderr.is_empty());

    fs::write(r.work.join("console.txt"), "rewritten\n").unwrap();
    r.git(GitActionKind::Commit, |q| {
        q.message = Some("rewrite".into());
        q.args = Some(GitActionArgs { amend: Some(true), ..Default::default() });
    })
    .await
    .unwrap();
    r.git(GitActionKind::Push, req).await.unwrap_err();
    let commands = r.detail.take().unwrap().commands.unwrap();
    let push = commands.iter().find(|c| c.command.contains(" push --porcelain")).unwrap();
    assert_eq!(push.exit_code, Some(1));
    assert!(push.stderr.contains("rejected") || push.stdout.contains("rejected"), "{push:?}");
}

#[tokio::test]
async fn commit_all_and_stash_all_skip_nested_and_orphan_worktrees() {
    use super::git_ops::sh;
    let mut r = rig();
    let wt_normal = r.work.join(".worktrees/sub");
    let wt_orphan = r.work.join("wt-orphan");
    sh(&r.work, &["worktree", "add", "-q", "-b", "wt-sub", &wt_normal.to_string_lossy()]);
    sh(&r.work, &["worktree", "add", "-q", "--orphan", "-b", "wt-orph", &wt_orphan.to_string_lossy()]);

    // Commit all (paths: None) must succeed and must not stage either nested worktree.
    fs::write(r.work.join("keep.txt"), "hello\n").unwrap();
    r.git(GitActionKind::Commit, |q| q.message = Some("clean commit".into())).await.unwrap();
    let files = sh(&r.work, &["ls-tree", "-r", "--name-only", "HEAD"]);
    assert!(files.lines().any(|l| l == "keep.txt"), "{files}");
    assert!(!files.contains(".worktrees") && !files.contains("wt-orphan"), "{files}");

    // Stash all with untracked (paths: None) must also succeed without touching nested worktrees.
    fs::write(r.work.join("wip.txt"), "wip\n").unwrap();
    r.git(GitActionKind::Stash, |q| {
        q.message = Some("wip stash".into());
        q.args = Some(GitActionArgs { untracked: Some(true), ..Default::default() });
    })
    .await
    .unwrap();
    assert!(!r.work.join("wip.txt").exists());
    assert!(wt_normal.join(".git").is_file() && wt_orphan.join(".git").is_file());
}

#[tokio::test]
async fn update_branch_checked_out_in_other_worktree_reports_branch_in_use() {
    use super::git_ops::sh;
    let mut r = rig();
    sh(&r.work, &["checkout", "-q", "-b", "wt-topic"]);
    commit(&r.work, "wt.txt", "one\n", "wt1");
    sh(&r.work, &["push", "-q", "-u", "origin", "wt-topic"]);
    sh(&r.work, &["checkout", "-q", "main"]);

    let wt = r._tmp.path().join("other-wt");
    sh(&r.work, &["worktree", "add", "-q", &wt.to_string_lossy(), "wt-topic"]);

    // Advance origin/wt-topic via `other` so updating wt-topic from main must fetch into it.
    sh(&r.other, &["fetch", "-q", "origin"]);
    sh(&r.other, &["checkout", "-q", "-b", "wt-topic", "origin/wt-topic"]);
    commit(&r.other, "wt2.txt", "two\n", "wt2");
    sh(&r.other, &["push", "-q", "origin", "wt-topic"]);

    let err = r.git(GitActionKind::Pull, |q| q.branch = Some("wt-topic".into())).await.unwrap_err();
    assert!(err.contains("占用"), "{err}");
    assert_eq!(r.detail.take().and_then(|d| d.code), Some(GitActionCode::BranchInUseByWorktree));
}
