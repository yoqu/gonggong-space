//! Scratch work-tree snapshots (`work_tree`): stages tracked edits plus untracked files up to a size/count budget so
//! huge untracked media or dataset trees never stall status/cd/turn snapshots or bloat `.git/objects/`.
use super::{PRIVATE_DIR, git, run_git, run_git_input, unique_temp};
use crate::t;
use std::path::{Path, PathBuf};

/// Untracked files past these limits are omitted from scratch work-tree snapshots.
/// 10 MiB per file keeps large text patches (tests exercise 8 MiB) while skipping huge media/archives;
/// 32 MiB / 1,000 files caps worst-case hashing and `.git/objects/` growth to a few tens of milliseconds.
const MAX_UNTRACKED_FILE_BYTES: u64 = 10 << 20;
const MAX_UNTRACKED_TOTAL_BYTES: u64 = 32 << 20;
const MAX_UNTRACKED_FILES: usize = 1_000;

#[derive(Debug, Clone, Copy)]
pub(super) struct Budget {
    pub(super) max_file: u64,
    pub(super) max_total: u64,
    pub(super) max_files: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            max_file: MAX_UNTRACKED_FILE_BYTES,
            max_total: MAX_UNTRACKED_TOTAL_BYTES,
            max_files: MAX_UNTRACKED_FILES,
        }
    }
}

/// A scratch index, deleted with its lock however the staging ends: a diff dropped on timeout leaves nothing behind.
pub(super) struct Scratch(pub(super) PathBuf);

impl Scratch {
    pub(super) fn new() -> Self {
        Scratch(unique_temp("gonggong-index"))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let mut lock = self.0.clone().into_os_string();
        lock.push(".lock");
        let _ = std::fs::remove_file(lock);
    }
}

/// Relative paths (slash-separated) of own linked worktrees nested strictly inside `dir`.
fn nested_worktree_rels(dir: &Path) -> Vec<String> {
    let Ok(root) = dir.canonicalize() else { return vec![] };
    let mut rels: Vec<String> = super::linked_worktree_dirs(dir)
        .into_iter()
        .filter_map(|wt| wt.canonicalize().ok())
        .filter(|wt| *wt != root)
        .filter_map(|wt| wt.strip_prefix(&root).ok().map(Path::to_path_buf))
        .filter_map(|rel| {
            let parts: Option<Vec<&str>> = rel
                .components()
                .map(|c| match c {
                    std::path::Component::Normal(s) => s.to_str(),
                    _ => None,
                })
                .collect();
            parts.filter(|p| !p.is_empty()).map(|p| p.join("/"))
        })
        .collect();
    rels.sort();
    rels.dedup();
    rels
}

/// Pathspec of the whole work tree excluding the daemon's private dir and any non-ignored nested worktrees.
pub(crate) async fn everything(dir: &Path) -> Vec<String> {
    let mut spec = vec![".".to_string()];
    // Naming an ignored path in a pathspec is an error, so each exclusion is only spelled out when git doesn't ignore it.
    if git(dir, &["check-ignore", "-q", ".gonggong"]).await.is_err() {
        spec.push(":(exclude).gonggong".into());
    }
    for rel in nested_worktree_rels(dir) {
        if git(dir, &["check-ignore", "-q", "--", &rel]).await.is_err() {
            spec.push(format!(":(exclude,literal){rel}"));
        }
    }
    spec
}

/// Untracked non-ignored paths relative to `dir`, excluding the daemon's private dir.
async fn ls_untracked(dir: &Path) -> Result<Vec<String>, String> {
    let raw = git(dir, &["ls-files", "-z", "--others", "--exclude-standard"]).await?;
    Ok(raw
        .split('\0')
        .filter(|p| !p.is_empty() && !p.starts_with(PRIVATE_DIR))
        .map(|p| p.trim_end_matches('/').to_string())
        .collect())
}

/// Writes the current work tree (tracked + budgeted untracked, honoring .gitignore, without `.gonggong/`) as a tree
/// object, staging through a scratch copy of the index so the user's staging area stays as it was.
pub(crate) async fn work_tree(dir: &Path) -> Result<String, String> {
    let untracked = ls_untracked(dir).await?;
    work_tree_with(dir, untracked).await
}

pub(crate) async fn work_tree_with(dir: &Path, untracked: Vec<String>) -> Result<String, String> {
    work_tree_budgeted(dir, untracked, Budget::default()).await
}

enum UntrackedPlan {
    /// Every untracked file fits within the budget and no nested worktree/embedded repo sits inside `dir`:
    /// one `git add -A` stages the whole tree.
    All,
    /// Over budget, or an embedded repo / nested worktree is present: `git add -u` stages tracked changes, then only
    /// the selected ordinary untracked files are added (never staging embedded repos or triggering `.gitignore` errors).
    Subset { keep: Vec<String>, skipped: usize },
}

fn select_untracked(dir: &Path, untracked: Vec<String>, budget: Budget) -> UntrackedPlan {
    let nested_wt = !nested_worktree_rels(dir).is_empty();
    if untracked.is_empty() && !nested_wt {
        return UntrackedPlan::All;
    }
    let mut has_embedded = nested_wt;
    let mut oversized = false;
    let mut total_count: usize = 0;
    let mut total_bytes: u64 = 0;
    let mut candidates: Vec<(u64, String)> = Vec::with_capacity(untracked.len());
    for path in untracked {
        let full = dir.join(&path);
        // Untracked embedded git repos / nested worktrees (especially orphan or broken ones) fail `git add -A`
        // with exit 128 and are never ordinary workspace files to stage.
        if full.join(".git").exists() {
            has_embedded = true;
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&full) else { continue };
        total_count += 1;
        let size = if meta.is_dir() { 0 } else { meta.len() };
        total_bytes = total_bytes.saturating_add(size);
        if size > budget.max_file {
            oversized = true;
        } else {
            candidates.push((size, path));
        }
    }
    if !has_embedded && !oversized && total_count <= budget.max_files && total_bytes <= budget.max_total {
        return UntrackedPlan::All;
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut keep = Vec::new();
    let mut kept_bytes: u64 = 0;
    for (size, path) in candidates {
        if keep.len() >= budget.max_files || kept_bytes.saturating_add(size) > budget.max_total {
            break;
        }
        kept_bytes = kept_bytes.saturating_add(size);
        keep.push(path);
    }
    let skipped = total_count.saturating_sub(keep.len());
    UntrackedPlan::Subset { keep, skipped }
}

pub(super) async fn work_tree_budgeted(dir: &Path, untracked: Vec<String>, budget: Budget) -> Result<String, String> {
    let dir_owned = dir.to_path_buf();
    let plan_task = tokio::task::spawn_blocking(move || select_untracked(&dir_owned, untracked, budget));
    let (index, spec, plan) = tokio::join!(
        git(dir, &["rev-parse", "--path-format=absolute", "--git-path", "index"]),
        everything(dir),
        plan_task,
    );
    let index = PathBuf::from(index?.trim());
    let plan = plan.map_err(|e| e.to_string())?;
    // The guard is made inside the copy task: if this future is dropped meanwhile, the task's output still drops it.
    let scratch = tokio::task::spawn_blocking(move || {
        let scratch = Scratch::new();
        if index.exists() {
            std::fs::copy(&index, &scratch.0)?;
        }
        Ok::<_, std::io::Error>(scratch)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| t!("无法复制 git index：{e}", e = e))?;
    let spec_refs: Vec<&str> = spec.iter().map(String::as_str).collect();
    match plan {
        UntrackedPlan::All => {
            run_git(dir, &[&["add", "-A", "--"][..], &spec_refs].concat(), Some(&scratch.0)).await?;
        }
        UntrackedPlan::Subset { keep, skipped } => {
            tracing::debug!(
                dir = %dir.display(),
                kept = keep.len(),
                skipped,
                "work_tree skipped oversized or excess untracked files"
            );
            run_git(dir, &[&["add", "-u", "--"][..], &spec_refs].concat(), Some(&scratch.0)).await?;
            if !keep.is_empty() {
                let mut input = Vec::new();
                for path in &keep {
                    input.extend_from_slice(path.as_bytes());
                    input.push(0);
                }
                let args = ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"];
                run_git_input(dir, &args, &input, Some(&scratch.0)).await?;
            }
        }
    }
    Ok(run_git(dir, &["write-tree"], Some(&scratch.0)).await?.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::super::testing::{Remote, run};
    use super::*;
    use std::fs;

    fn loose_object_count(dir: &Path) -> usize {
        let mut n = 0;
        let objects = dir.join(".git/objects");
        for entry in fs::read_dir(&objects).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.len() == 2 && name.chars().all(|c| c.is_ascii_hexdigit()) {
                n += fs::read_dir(entry.path()).into_iter().flatten().count();
            }
        }
        n
    }

    #[test]
    fn dropping_a_scratch_index_deletes_it_and_its_lock() {
        let (a, b) = (Scratch::new(), Scratch::new());
        assert_ne!(a.0, b.0);
        let lock = PathBuf::from(format!("{}.lock", a.0.display()));
        fs::write(&a.0, "index").unwrap();
        fs::write(&lock, "").unwrap();
        let path = a.0.clone();
        drop(a);
        assert!(!path.exists() && !lock.exists());
    }

    #[tokio::test]
    async fn skips_oversized_untracked_files_without_bloating_git_objects() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("README.md"), "modified\n").unwrap();
        fs::write(w.join("small.txt"), "hello\n").unwrap();
        fs::write(w.join("huge.bin"), vec![b'X'; 4096]).unwrap();
        let before_objects = loose_object_count(&w);

        let untracked = vec!["small.txt".into(), "huge.bin".into()];
        let budget = Budget { max_file: 1024, max_total: 4096, max_files: 100 };
        let tree = work_tree_budgeted(&w, untracked, budget).await.unwrap();
        let files = git(&w, &["ls-tree", "-r", "--name-only", &tree]).await.unwrap();
        let listed: Vec<&str> = files.lines().collect();
        assert!(listed.contains(&"README.md") && listed.contains(&"small.txt"), "{listed:?}");
        assert!(!listed.contains(&"huge.bin"), "oversized untracked file must not be staged: {listed:?}");

        let blob_id = run(&w, &["hash-object", "huge.bin"]);
        let blob_id = blob_id.trim();
        let loose = w.join(".git/objects").join(&blob_id[..2]).join(&blob_id[2..]);
        assert!(!loose.exists(), "oversized untracked file must not be written into .git/objects");
        assert!(loose_object_count(&w) >= before_objects);
    }

    #[tokio::test]
    async fn caps_total_untracked_bytes_and_prefers_smaller_files() {
        let r = Remote::new();
        let w = r.clone_to("w");
        for i in 0..5 {
            fs::write(w.join(format!("a_frame_{i}.bin")), vec![i as u8; 500]).unwrap();
        }
        // Alphabetically last, but tiny like a newly created source file.
        fs::write(w.join("z_code.rs"), "fn main() {}\n").unwrap();

        let untracked = ls_untracked(&w).await.unwrap();
        let budget = Budget { max_file: 1000, max_total: 1100, max_files: 100 };
        let tree = work_tree_budgeted(&w, untracked, budget).await.unwrap();
        let files = git(&w, &["ls-tree", "-r", "--name-only", &tree]).await.unwrap();
        let listed: Vec<&str> = files.lines().collect();
        assert!(listed.contains(&"z_code.rs"), "small code file must fit before larger blobs: {listed:?}");
        let frames = listed.iter().filter(|f| f.starts_with("a_frame_")).count();
        assert_eq!(frames, 2, "at most 2 x 500B frames fit in 1100B after 13B z_code.rs: {listed:?}");
    }

    #[tokio::test]
    async fn caps_untracked_file_count_while_keeping_tracked_edits_and_deletions() {
        let r = Remote::new();
        let w = r.clone_to("w");
        fs::write(w.join("keep.txt"), "v1\n").unwrap();
        fs::write(w.join("gone.txt"), "bye\n").unwrap();
        run(&w, &["add", "-A"]);
        run(&w, &["commit", "-q", "-m", "base"]);

        fs::write(w.join("keep.txt"), "v2\n").unwrap();
        fs::remove_file(w.join("gone.txt")).unwrap();
        for i in 0..6 {
            fs::write(w.join(format!("u{i}.txt")), format!("u{i}\n")).unwrap();
        }

        let untracked = ls_untracked(&w).await.unwrap();
        let budget = Budget { max_file: 1024, max_total: 10_000, max_files: 2 };
        let tree = work_tree_budgeted(&w, untracked, budget).await.unwrap();
        let files = git(&w, &["ls-tree", "-r", "--name-only", &tree]).await.unwrap();
        let listed: Vec<&str> = files.lines().collect();
        assert!(listed.contains(&"keep.txt") && !listed.contains(&"gone.txt"), "{listed:?}");
        let body = git(&w, &["cat-file", "blob", &format!("{tree}:keep.txt")]).await.unwrap();
        assert_eq!(body, "v2\n");
        let kept_untracked = listed.iter().filter(|f| f.starts_with('u')).count();
        assert_eq!(kept_untracked, 2, "{listed:?}");
    }

    #[tokio::test]
    async fn skips_embedded_orphan_worktrees_without_failing_scratch_staging() {
        let r = Remote::new();
        let w = r.clone_to("w");
        let wt = w.join("wt-orphan");
        run(&w, &["worktree", "add", "-q", "--orphan", "-b", "orph", &wt.to_string_lossy()]);
        fs::write(w.join("README.md"), "edited\n").unwrap();
        fs::write(w.join("note.txt"), "hi\n").unwrap();

        let untracked = ls_untracked(&w).await.unwrap();
        let tree_all = work_tree_budgeted(&w, untracked.clone(), Budget::default()).await.unwrap();
        let files_all = git(&w, &["ls-tree", "-r", "--name-only", &tree_all]).await.unwrap();
        let listed: Vec<&str> = files_all.lines().collect();
        assert!(listed.contains(&"README.md") && listed.contains(&"note.txt"), "{listed:?}");
        assert!(!listed.contains(&"wt-orphan"), "{listed:?}");

        let tight = Budget { max_file: 1024, max_total: 1024, max_files: 1 };
        let tree_sub = work_tree_budgeted(&w, untracked, tight).await.unwrap();
        let files_sub = git(&w, &["ls-tree", "-r", "--name-only", &tree_sub]).await.unwrap();
        let listed_sub: Vec<&str> = files_sub.lines().collect();
        assert!(listed_sub.contains(&"README.md") && listed_sub.contains(&"note.txt"), "{listed_sub:?}");
        assert!(!listed_sub.contains(&"wt-orphan"), "{listed_sub:?}");
    }

    #[test]
    fn broken_git_file_is_not_treated_as_a_repo() {
        let r = Remote::new();
        let broken = r.root.path().join("broken");
        fs::create_dir_all(&broken).unwrap();
        fs::write(broken.join(".git"), "gitdir: /nonexistent/worktree\n").unwrap();
        assert!(!super::super::is_repo(&broken));
        assert!(super::super::is_linked_worktree(&broken));
    }

    #[tokio::test]
    async fn bare_repo_containers_discover_worktrees_instead_of_failing_status() {
        use super::super::{is_bare_repo, is_repo, status};
        use crate::protocol::WorkspaceKind;
        let r = Remote::new();
        // Layout 1: bare dir behind `.git` pointer file.
        let proj = r.root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        run(&proj, &["clone", "-q", "--bare", &r.root.path().join("remote.git").to_string_lossy(), ".bare"]);
        fs::write(proj.join(".git"), "gitdir: ./.bare\n").unwrap();
        run(&proj, &["worktree", "add", "-q", "main", "main"]);
        run(&proj, &["worktree", "add", "-q", "-b", "feat/x", ".worktrees/feat"]);
        assert!(is_bare_repo(&proj));
        assert!(!is_repo(&proj));
        assert!(is_repo(&proj.join("main")));
        assert!(is_repo(&proj.join(".worktrees/feat")));
        fs::write(proj.join(".worktrees/feat/a.txt"), "hello\n").unwrap();
        let s = status(&proj, &[], WorkspaceKind::Cd).await.unwrap();
        assert_eq!(s.branch, None);
        let found: Vec<_> = s.repos.iter().map(|r| (r.path.as_str(), r.branch.as_deref(), r.dirty)).collect();
        assert_eq!(found, vec![(".worktrees/feat", Some("feat/x"), true), ("main", Some("main"), false)]);

        // Layout 2: direct bare repo with worktrees inside.
        let direct = r.root.path().join("direct.git");
        run(r.root.path(), &["clone", "-q", "--bare", "remote.git", "direct.git"]);
        run(&direct, &["worktree", "add", "-q", "wt-main", "main"]);
        assert!(is_bare_repo(&direct));
        assert!(!is_repo(&direct));
        let s2 = status(&direct, &[], WorkspaceKind::Cd).await.unwrap();
        let found2: Vec<_> = s2.repos.iter().map(|r| (r.path.as_str(), r.branch.as_deref())).collect();
        assert_eq!(found2, vec![("wt-main", Some("main"))]);
    }

    #[tokio::test]
    async fn nested_worktrees_including_orphan_do_not_break_status_or_mark_main_dirty() {
        use super::super::status;
        use crate::protocol::WorkspaceKind;
        let r = Remote::new();
        let w = r.clone_to("w");
        let wt_hidden = w.join(".worktrees/feat");
        run(&w, &["worktree", "add", "-q", "-b", "feat/in", &wt_hidden.to_string_lossy()]);
        let wt_orphan = w.join("wt-orphan");
        run(&w, &["worktree", "add", "-q", "--orphan", "-b", "orph", &wt_orphan.to_string_lossy()]);

        let clean = status(&w, &[], WorkspaceKind::Cd).await.unwrap();
        assert_eq!(clean.branch.as_deref(), Some("main"));
        assert!(!clean.dirty, "own linked worktrees must not make the main repo look dirty");
        assert_eq!(clean.dirty_count, Some(0));

        fs::write(w.join("real.txt"), "hello\n").unwrap();
        let dirty = status(&w, &[], WorkspaceKind::Cd).await.unwrap();
        assert!(dirty.dirty);
        assert_eq!(dirty.dirty_count, Some(1));
        assert_eq!((dirty.additions, dirty.deletions), (Some(1), Some(0)));
    }
}
