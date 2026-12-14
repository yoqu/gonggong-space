//! Local clone & linked worktree discovery (`repo.find`): walks the user's folders without spawning git.
use crate::git;
use crate::repo::normalize_remote;
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};

/// Bounds of the repo.find walk: deep enough for `~/Documents/code/<repo>`, cheap enough to answer in a moment.
const FIND_DEPTH: usize = 4;
const FIND_MAX_DIRS: usize = 20_000;
const FIND_SKIP: [&str; 9] =
    ["node_modules", "target", "dist", "build", "vendor", "Library", "Applications", "Pictures", "Movies"];

/// Work trees under `root` whose origin is `want` (a normalized remote); hidden dirs (the id-layout clones under
/// `~/.gonggong` among them), the managed workspaces' `skip` and other work trees are not descended into. Linked
/// worktrees registered under a matching repo or bare cache are included even when stored in hidden folders.
#[cfg(test)]
pub(super) fn find_clones(root: &Path, want: &str, skip: &Path) -> Vec<PathBuf> {
    find_clones_excluding(root, want, &[skip.to_path_buf()])
}

pub(super) fn find_clones_excluding(root: &Path, want: &str, skip_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut found = vec![];
    let mut found_real = HashSet::new();
    let skip_reals: Vec<PathBuf> =
        skip_roots.iter().map(|s| s.canonicalize().unwrap_or_else(|_| s.clone())).collect();
    let is_skipped = |p: &Path| {
        let real = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
        skip_reals.iter().any(|s| real.starts_with(s)) || skip_roots.iter().any(|s| p.starts_with(s))
    };
    let mut record = |path: PathBuf| {
        let real = path.canonicalize().unwrap_or_else(|_| path.clone());
        if !skip_reals.iter().any(|s| real.starts_with(s)) && found_real.insert(real) {
            found.push(path);
        }
    };
    let mut queue = VecDeque::from([(root.to_path_buf(), 0)]);
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        seen += 1;
        if seen > FIND_MAX_DIRS {
            break;
        }
        if is_skipped(&dir) {
            continue;
        }
        if git::is_repo(&dir) {
            if origin_of(&dir).is_some_and(|url| normalize_remote(&url) == want) {
                for wt in git::linked_worktree_dirs(&dir) {
                    record(wt);
                }
                record(dir);
            }
            continue;
        }
        if git::is_bare_repo(&dir) {
            if origin_of(&dir).is_some_and(|url| normalize_remote(&url) == want) {
                for wt in git::linked_worktree_dirs(&dir) {
                    record(wt);
                }
            }
            continue;
        }
        if depth == FIND_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || FIND_SKIP.contains(&&*name) {
                continue;
            }
            if e.file_type().is_ok_and(|t| t.is_dir()) && !is_skipped(&e.path()) {
                queue.push_back((e.path(), depth + 1));
            }
        }
    }
    found
}

/// `remote.origin.url` read from `<common>/config` directly (handles normal clones, linked worktrees, and bare repos
/// without spawning git for every repo during the walk).
fn origin_of(dir: &Path) -> Option<String> {
    let common = git::resolve_common_dir(dir).or_else(|| git::bare_git_dir(dir))?;
    let config = std::fs::read_to_string(common.join("config")).ok()?;
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_origin = line == r#"[remote "origin"]"#;
        } else if in_origin
            && let Some((key, value)) = line.split_once('=')
            && key.trim() == "url"
        {
            return Some(value.trim().to_string());
        }
    }
    None
}
