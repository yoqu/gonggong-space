//! Linked Git worktree path resolution, version detection, porcelain parsing, turn GC pins, and serialized excludes.
use super::git;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::OnceCell;

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Resolves the git directory of `dir`, following a `.git` file's `gitdir:` pointer (relative or absolute).
pub fn resolve_git_dir(dir: &Path) -> Option<PathBuf> {
    let dot_git = dir.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    if !dot_git.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let raw = text.lines().next()?.trim().strip_prefix("gitdir:")?.trim();
    if raw.is_empty() {
        return None;
    }
    let p = PathBuf::from(raw);
    let resolved = if p.is_absolute() { p } else { dir.join(p) };
    Some(resolved.canonicalize().unwrap_or_else(|_| normalize_lexical(&resolved)))
}

/// Resolves the shared common git directory of `dir`, following `<gitdir>/commondir` for linked worktrees.
pub fn resolve_common_dir(dir: &Path) -> Option<PathBuf> {
    let git_dir = resolve_git_dir(dir)?;
    let commondir = git_dir.join("commondir");
    if commondir.is_file()
        && let Ok(text) = std::fs::read_to_string(&commondir)
        && let Some(raw) = text.lines().next().map(str::trim).filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(raw);
        let resolved = if p.is_absolute() { p } else { git_dir.join(p) };
        return Some(resolved.canonicalize().unwrap_or_else(|_| normalize_lexical(&resolved)));
    }
    Some(git_dir)
}

/// True when `dir` is a linked worktree (`.git` file pointing to a worktree admin dir with `commondir`, or a broken
/// `.git` file whose target is missing/unreadable; excludes healthy submodules whose git dir has no `commondir`).
pub fn is_linked_worktree(dir: &Path) -> bool {
    if !dir.join(".git").is_file() {
        return false;
    }
    match resolve_git_dir(dir) {
        Some(gd) if gd.exists() => gd.join("commondir").is_file(),
        _ => true,
    }
}

/// A bare repository's gitdir has no `commondir` (unlike linked worktrees of a bare repo) and sets `core.bare = true`.
fn is_bare_git_dir(gd: &Path) -> bool {
    if gd.join("commondir").is_file() {
        return false;
    }
    let Ok(config) = std::fs::read_to_string(gd.join("config")) else { return false };
    let mut in_core = false;
    let mut bare = false;
    for line in config.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            in_core = line.eq_ignore_ascii_case("[core]");
        } else if in_core
            && let Some((k, v)) = line.split_once('=')
            && k.trim().eq_ignore_ascii_case("bare")
        {
            let val = v.split(['#', ';']).next().unwrap_or(v).trim();
            bare = val.eq_ignore_ascii_case("true");
        }
    }
    bare
}

/// Resolves a bare repository's gitdir: either `dir/.git` pointing to a bare gitdir (e.g. `.bare`), or `dir` itself
/// when it is a direct bare clone (`HEAD` + `config` with `core.bare = true` + `objects`/`refs`).
pub(crate) fn bare_git_dir(dir: &Path) -> Option<PathBuf> {
    if let Some(gd) = resolve_git_dir(dir).filter(|gd| gd.is_dir()) {
        return is_bare_git_dir(&gd).then_some(gd);
    }
    let direct = dir.join("HEAD").is_file()
        && dir.join("config").is_file()
        && (dir.join("objects").is_dir() || dir.join("refs").is_dir())
        && is_bare_git_dir(dir);
    direct.then(|| dir.to_path_buf())
}

/// Whether `dir` is a bare repository (either `.git` -> `.bare` container or a direct bare clone).
pub fn is_bare_repo(dir: &Path) -> bool {
    bare_git_dir(dir).is_some()
}

/// Resolves a worktree's git metadata directory, excluding broken `.git` pointers and bare repository containers.
pub fn worktree_git_dir(dir: &Path) -> Option<PathBuf> {
    resolve_git_dir(dir).filter(|gd| gd.is_dir() && !is_bare_git_dir(gd))
}

/// Only a work-tree root counts: a managed `_empty` dir nested in another checkout, a broken `.git` pointer, or a bare
/// repository container is not a work tree.
pub fn is_repo(dir: &Path) -> bool {
    worktree_git_dir(dir).is_some()
}

/// Existing linked worktree directories registered under `dir`'s git common dir (or bare git dir).
pub(crate) fn linked_worktree_dirs(dir: &Path) -> Vec<PathBuf> {
    let Some(common) = resolve_common_dir(dir).or_else(|| bare_git_dir(dir)) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(common.join("worktrees")) else { return vec![] };
    let mut dirs = vec![];
    for entry in entries.flatten() {
        let admin = entry.path();
        let Ok(text) = std::fs::read_to_string(admin.join("gitdir")) else { continue };
        let raw = text.trim();
        if raw.is_empty() {
            continue;
        }
        let dot_git = Path::new(raw);
        let dot_git = if dot_git.is_absolute() { dot_git.to_path_buf() } else { admin.join(dot_git) };
        if let Some(wt) = dot_git.parent()
            && wt.is_dir()
            && is_repo(wt)
        {
            dirs.push(wt.to_path_buf());
        }
    }
    dirs
}

/// Whether `rel` inside `dir` is a linked worktree sharing `dir`'s git common dir (never an untracked file to commit).
pub(crate) fn is_own_worktree(dir: &Path, rel: &str) -> bool {
    let rel = rel.trim_end_matches('/');
    if rel.is_empty() {
        return false;
    }
    let candidate = dir.join(rel);
    if !candidate.join(".git").is_file() {
        return false;
    }
    let (Some(mine), Some(theirs)) = (resolve_common_dir(dir), resolve_common_dir(&candidate)) else {
        return false;
    };
    matches!((mine.canonicalize(), theirs.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// Parses `(major, minor)` from `git --version` output (e.g. `git version 2.54.0 (Apple Git-157)`).
pub fn parse_git_version(s: &str) -> Option<(u32, u32)> {
    for token in s.split_whitespace() {
        let mut parts = token.split('.');
        let (Some(maj), Some(min)) = (parts.next(), parts.next()) else { continue };
        if let (Ok(maj), Ok(min)) = (maj.parse::<u32>(), min.parse::<u32>()) {
            return Some((maj, min));
        }
    }
    None
}

static WORKTREE_SUPPORTED: OnceCell<bool> = OnceCell::const_new();

/// True when the local `git` binary is >= 2.30 (required for `worktree repair`, `--porcelain`, safe `worktree move`).
pub async fn supports_worktree() -> bool {
    *WORKTREE_SUPPORTED
        .get_or_init(async || {
            let out = crate::proc::async_command("git").arg("--version").output().await.ok();
            out.filter(|o| o.status.success())
                .and_then(|o| parse_git_version(&String::from_utf8_lossy(&o.stdout)))
                .is_some_and(|v| v >= (2, 30))
        })
        .await
}

/// Non-blocking read of [`supports_worktree`] once populated at startup (returns `false` before initialization).
pub fn supports_worktree_cached() -> bool {
    WORKTREE_SUPPORTED.get().copied().unwrap_or(false)
}

/// One entry from `git worktree list --porcelain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeEntry {
    pub path: PathBuf,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub bare: bool,
    pub prunable: bool,
    pub locked: bool,
}

pub(crate) fn parse_worktree_list(stdout: &str) -> Vec<WorktreeEntry> {
    let mut entries = vec![];
    let mut current: Option<WorktreeEntry> = None;
    for line in stdout.lines() {
        if line.is_empty() {
            if let Some(entry) = current.take() {
                entries.push(entry);
            }
            continue;
        }
        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(entry) = current.take() {
                entries.push(entry);
            }
            current = Some(WorktreeEntry {
                path: PathBuf::from(path),
                head: None,
                branch: None,
                bare: false,
                prunable: false,
                locked: false,
            });
        } else if let Some(entry) = current.as_mut() {
            if let Some(head) = line.strip_prefix("HEAD ") {
                entry.head = Some(head.to_string());
            } else if let Some(branch) = line.strip_prefix("branch ") {
                entry.branch = Some(branch.strip_prefix("refs/heads/").unwrap_or(branch).to_string());
            } else if line == "bare" {
                entry.bare = true;
            } else if line == "prunable" || line.starts_with("prunable ") {
                entry.prunable = true;
            } else if line == "locked" || line.starts_with("locked ") {
                entry.locked = true;
            }
        }
    }
    if let Some(entry) = current {
        entries.push(entry);
    }
    entries
}

/// Lists all worktrees registered in `repo_dir` (bare cache or any linked worktree).
pub async fn worktree_list(repo_dir: &Path) -> Result<Vec<WorktreeEntry>, String> {
    let raw = git(repo_dir, &["worktree", "list", "--porcelain"]).await?;
    Ok(parse_worktree_list(&raw))
}

/// Pins a turn snapshot object under the shared `refs/gonggong/<wtId>/turn/<runId>/<idx>` namespace so concurrent
/// sibling `git gc` cannot prune it (never `refs/worktree/*`, which breaks on git 2.54 if any dangling ref exists).
pub async fn pin_turn_tree(dir: &Path, wt_id: &str, run_id: &str, idx: usize, oid: &str) -> Result<(), String> {
    let refname = format!("refs/gonggong/{wt_id}/turn/{run_id}/{idx}");
    git(dir, &["update-ref", &refname, oid]).await?;
    Ok(())
}

/// Removes all turn pins belonging to `(wt_id, run_id)`.
pub async fn unpin_turn_trees(dir: &Path, wt_id: &str, run_id: &str) {
    let prefix = format!("refs/gonggong/{wt_id}/turn/{run_id}/");
    let Ok(refs) = git(dir, &["for-each-ref", "--format=%(refname)", &prefix]).await else { return };
    for refname in refs.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let _ = git(dir, &["update-ref", "-d", refname]).await;
    }
}

/// Drops all `refs/gonggong/*/turn/*` pins in `repo_dir` (called at daemon startup when no turn is running).
pub async fn sweep_all_turn_pins(repo_dir: &Path) {
    let Ok(refs) = git(repo_dir, &["for-each-ref", "--format=%(refname)", "refs/gonggong/"]).await else { return };
    for refname in refs.lines().map(str::trim).filter(|r| {
        r.strip_prefix("refs/gonggong/").and_then(|rest| rest.split_once('/')).is_some_and(|(_, tail)| {
            tail.starts_with("turn/")
        })
    }) {
        let _ = git(repo_dir, &["update-ref", "-d", refname]).await;
    }
}


fn canonical_or_ancestor(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    let clean = normalize_lexical(path);
    for ancestor in clean.ancestors() {
        if let Ok(real) = ancestor.canonicalize()
            && let Ok(rest) = clean.strip_prefix(ancestor)
        {
            return real.join(rest);
        }
    }
    clean
}

/// Process-wide async mutex keyed by the canonical exclude file path so concurrent `exclude` / `unexclude` calls from
/// sibling worktrees sharing `<common>/info/exclude` cannot lose lines.
fn exclude_lock(file: &Path) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: std::sync::OnceLock<Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
        std::sync::OnceLock::new();
    let key = canonical_or_ancestor(file);
    LOCKS.get_or_init(Mutex::default).lock().unwrap().entry(key).or_default().clone()
}

/// Adds `pattern` to the repo's `.git/info/exclude` unless already there: kept out of git, not shared by sync.
pub async fn exclude(cwd: &Path, pattern: &str) -> Result<(), String> {
    let file = cwd.join(git(cwd, &["rev-parse", "--git-path", "info/exclude"]).await?.trim());
    let lock = exclude_lock(&file);
    let _guard = lock.lock().await;
    let current = tokio::fs::read_to_string(&file).await.unwrap_or_default();
    if current.lines().any(|l| l.trim() == pattern) {
        return Ok(());
    }
    let sep = if current.is_empty() || current.ends_with('\n') { "" } else { "\n" };
    tokio::fs::create_dir_all(file.parent().expect("exclude has a parent")).await.map_err(|e| e.to_string())?;
    tokio::fs::write(&file, format!("{current}{sep}{pattern}\n")).await.map_err(|e| e.to_string())
}

/// Removes a line added by [`exclude`]; the rest of the file is kept as is. In a linked worktree sharing
/// `<common>/info/exclude`, skips removal while any sibling worktree still contains the excluded path.
pub async fn unexclude(cwd: &Path, pattern: &str) -> Result<(), String> {
    let file = cwd.join(git(cwd, &["rev-parse", "--git-path", "info/exclude"]).await?.trim());
    let lock = exclude_lock(&file);
    let _guard = lock.lock().await;
    if is_linked_worktree(cwd)
        && let rel = pattern.trim_start_matches('/')
        && !rel.is_empty()
        && let Ok(entries) = worktree_list(cwd).await
    {
        let self_real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
        let sibling_uses = entries.iter().filter(|e| !e.bare && !e.prunable).any(|e| {
            let p = e.path.canonicalize().unwrap_or_else(|_| e.path.clone());
            p != self_real && std::fs::symlink_metadata(e.path.join(rel)).is_ok()
        });
        if sibling_uses {
            return Ok(());
        }
    }
    let Ok(current) = tokio::fs::read_to_string(&file).await else { return Ok(()) };
    if !current.lines().any(|l| l.trim() == pattern) {
        return Ok(());
    }
    let kept: String = current.lines().filter(|l| l.trim() != pattern).map(|l| format!("{l}\n")).collect();
    tokio::fs::write(&file, kept).await.map_err(|e| e.to_string())
}
