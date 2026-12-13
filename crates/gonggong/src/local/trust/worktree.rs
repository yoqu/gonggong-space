//! Worktree security boundary helpers: blocking writes to daemon bare caches, cache hook/config fingerprinting,
//! and scoping `git worktree` subcommands to the current workspace.
use super::super::shell::Shell;
use super::super::{Path, PathBuf, Trust, within_root};
use super::Place;

/// The branch checked out in `cwd`, from its worktree git dir's `HEAD` (excludes bare repository containers).
pub(crate) fn current_branch(cwd: &Path) -> Option<String> {
    let head = std::fs::read_to_string(crate::git::worktree_git_dir(cwd)?.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(String::from)
}

fn resolve_abs(path: &Path, cwd: &Path) -> PathBuf {
    let absolute = if path.is_absolute() { path.to_path_buf() } else { cwd.join(path) };
    if let Ok(real) = std::fs::canonicalize(&absolute) {
        return real;
    }
    if let Some(parent) = absolute.parent()
        && let Ok(parent) = std::fs::canonicalize(parent)
    {
        return parent.join(absolute.file_name().unwrap_or_default());
    }
    let mut clean = PathBuf::new();
    for part in absolute.components() {
        match part {
            std::path::Component::ParentDir => {
                clean.pop();
            }
            std::path::Component::CurDir => {}
            other => clean.push(other),
        }
    }
    clean
}

/// True when `path` lies inside `<GONGGONG_HOME>/repos` or the shared bare cache dir backing a linked worktree `cwd`.
pub(crate) fn in_repo_cache(path: &Path, cwd: &Path) -> bool {
    let target = resolve_abs(path, cwd);
    let starts_with_dir = |dir: &Path| {
        let canon = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        target.starts_with(dir) || target.starts_with(&canon)
    };
    let home_repos = crate::config::home().join("repos");
    if starts_with_dir(&home_repos) {
        return true;
    }
    let parts: Vec<_> = target.components().filter_map(|c| c.as_os_str().to_str()).collect();
    if parts.windows(2).any(|w| w == [".gonggong", "repos"]) {
        return true;
    }
    if crate::git::is_linked_worktree(cwd)
        && let Some(common) = crate::git::resolve_common_dir(cwd)
        && starts_with_dir(&common)
    {
        return true;
    }
    false
}

/// SHA-256 fingerprint of a shared bare cache's hook scripts (`<common>/hooks/*`) and code-executing config keys
/// (`core.hooksPath`, `core.fsmonitor`, `core.sshCommand`) in `<common>/config`.
pub fn cache_security_fingerprint(common_dir: &Path) -> String {
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    let hooks_dir = common_dir.join("hooks");
    let mut hook_files: Vec<(String, PathBuf)> = std::fs::read_dir(&hooks_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            p.is_file().then(|| (e.file_name().to_string_lossy().into_owned(), p))
        })
        .collect();
    hook_files.sort_by(|a, b| a.0.cmp(&b.0));
    hasher.update(b"hooks\0");
    for (name, path) in hook_files {
        hasher.update(name.as_bytes());
        hasher.update(b"\0");
        let bytes = std::fs::read(&path).unwrap_or_default();
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(&bytes);
        hasher.update(b"\0");
    }

    let config = std::fs::read_to_string(common_dir.join("config")).unwrap_or_default();
    let mut hooks_path = vec![];
    let mut fsmonitor = vec![];
    let mut ssh_command = vec![];
    let mut in_core = false;
    for raw in config.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            in_core = line.eq_ignore_ascii_case("[core]");
            continue;
        }
        if !in_core {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else { continue };
        let key = k.trim().to_ascii_lowercase();
        let val = strip_git_config_value(v);
        match key.as_str() {
            "hookspath" => hooks_path.push(val),
            "fsmonitor" => fsmonitor.push(val),
            "sshcommand" => ssh_command.push(val),
            _ => {}
        }
    }
    hasher.update(b"config\0");
    for (k, vals) in [("core.hookspath", hooks_path), ("core.fsmonitor", fsmonitor), ("core.sshcommand", ssh_command)] {
        hasher.update(k.as_bytes());
        hasher.update(b"=");
        for v in vals {
            hasher.update(v.as_bytes());
            hasher.update(b"\0");
        }
        hasher.update(b"\n");
    }
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn strip_git_config_value(raw: &str) -> String {
    let mut out = String::new();
    let mut in_quote = false;
    let mut escaped = false;
    for ch in raw.trim().chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        match ch {
            '\\' => escaped = true,
            '"' => in_quote = !in_quote,
            '#' | ';' if !in_quote => break,
            _ => out.push(ch),
        }
    }
    out.trim().to_string()
}


/// `git worktree`: only `list` is universally safe; `prune` mutates shared bare cache state for sibling worktrees
/// and always asks; `add`/`remove`/`move` require all target paths to stay strictly within the workspace `cwd`.
pub(super) fn worktree_cmd(rest: &[&str], roots: &[&Path], trust: Trust, sh: &Shell) -> bool {
    let Some(&sub) = rest.first() else { return false };
    if sub == "list" {
        return true;
    }
    if sh.away || sh.scratch {
        return false;
    }
    let own = &roots[..(trust.own + usize::from(sh.dir().is_some())).min(roots.len())];
    let target_ok = |p: &str| Place::literal(p) && within_root(Path::new(p), roots[0], own) && !in_repo_cache(Path::new(p), roots[0]);
    let args = &rest[1..];
    match sub {
        "add" => {
            let mut pos = vec![];
            let mut i = 0;
            while let Some(a) = args.get(i) {
                match *a {
                    "-b" | "-B" | "--reason" => {
                        if args.get(i + 1).is_none() {
                            return false;
                        }
                        i += 2;
                        continue;
                    }
                    "-f" | "--force" | "--detach" | "--checkout" | "--no-checkout" | "--lock" | "--guess-remote"
                    | "--no-guess-remote" | "--track" | "--no-track" | "--orphan" | "-q" | "--quiet" => {}
                    _ if a.starts_with("--reason=") => {}
                    "--" => {
                        pos.extend(&args[i + 1..]);
                        break;
                    }
                    _ if a.starts_with('-') => return false,
                    _ => pos.push(*a),
                }
                i += 1;
            }
            (1..=2).contains(&pos.len()) && target_ok(pos[0])
        }
        "remove" => {
            let mut pos = vec![];
            for a in args {
                match *a {
                    "-f" | "--force" => {}
                    _ if a.starts_with('-') => return false,
                    _ => pos.push(*a),
                }
            }
            pos.len() == 1 && target_ok(pos[0])
        }
        "move" => {
            let mut pos = vec![];
            for a in args {
                match *a {
                    "-f" | "--force" => {}
                    _ if a.starts_with('-') => return false,
                    _ => pos.push(*a),
                }
            }
            pos.len() == 2 && target_ok(pos[0]) && target_ok(pos[1])
        }
        _ => false,
    }
}

