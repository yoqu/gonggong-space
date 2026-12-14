//! Zero-network local linked worktree derivation from a user-owned `/cd` Git repository.
use super::worktree::RepoStore;
use crate::git::{self, git};
use crate::protocol::WorkspaceNames;
use crate::t;
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_INCLUDE_FILES: usize = 500;
const MAX_INCLUDE_BYTES: u64 = 50 * 1024 * 1024;

fn short_hash(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    digest[..4].iter().map(|b| format!("{b:02x}")).collect()
}

fn unique_suffix() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    short_hash(&format!("{}-{nanos}-{seq}", std::process::id()))
}

fn slug(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if ch == '_' {
            out.push('_');
            prev_dash = false;
        } else if (ch == '-' || ch == '/' || ch == '.' || ch.is_whitespace()) && !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 24 {
            break;
        }
    }
    let trimmed = out.trim_matches(['-', '.']);
    if trimmed.is_empty() { fallback.into() } else { trimmed.to_string() }
}

fn id_prefix(id: &str) -> String {
    let s: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(8).collect();
    if s.is_empty() { "id".into() } else { s.to_ascii_lowercase() }
}

async fn valid_branch(dir: &Path, name: &str) -> bool {
    git::git_output(dir, &["check-ref-format", "--branch", name], &[], None)
        .await
        .is_ok_and(|o| o.status.success())
}

async fn branch_exists(dir: &Path, name: &str) -> bool {
    git(dir, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")]).await.is_ok()
}

async fn unique_branch(dir: &Path, base: &str) -> String {
    if !branch_exists(dir, base).await {
        return base.to_string();
    }
    for n in 2u32.. {
        let candidate = format!("{base}-{n}");
        if !branch_exists(dir, &candidate).await {
            return candidate;
        }
    }
    unreachable!("infinite range")
}

/// Derives an isolated linked worktree under `<home>/local-wt/<repo>-<hash>/<group>-<bot>-<suffix>` from a local Git
/// repository without touching `source`'s checked-out branch or working tree.
#[allow(clippy::too_many_arguments)]
pub async fn derive_local_worktree(
    home: &Path,
    store: &RepoStore,
    source: &Path,
    group_id: &str,
    bot_id: &str,
    names: &WorkspaceNames,
    custom_branch: Option<&str>,
    copy_env: bool,
) -> Result<PathBuf, String> {
    if !git::supports_worktree().await {
        return Err(t!("当前系统 Git 版本不支持工作树（需要 Git 2.30+）").into());
    }
    if !git::is_repo(source) {
        return Err(t!("所选目录不是 Git 仓库，无法派生工作树").into());
    }
    if git::head(source).await.is_none() {
        return Err(t!("仓库尚未有提交，无法派生工作树").into());
    }
    let head_commit = super::submodule::resolve_target_commit(source, "HEAD").await?;
    match super::submodule::inspect_commit(source, &head_commit).await? {
        super::submodule::TargetLayout::SingleRepo => {}
        super::submodule::TargetLayout::Submodules(_) => {
            return Err(t!("包含子模块的仓库暂不支持派生工作树，请直接使用原目录").into());
        }
    }

    let common = git::resolve_common_dir(source)
        .and_then(|c| c.canonicalize().ok())
        .unwrap_or_else(|| source.canonicalize().unwrap_or_else(|_| source.to_path_buf()));
    let common_hash = short_hash(&common.to_string_lossy());
    let repo_label = source
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| slug(n, "repo"))
        .unwrap_or_else(|| "repo".into());
    let sg = slug(&names.group, "");
    let sb = slug(&names.bot, "");
    let pair_slug = if !sg.is_empty() && !sb.is_empty() {
        format!("{sg}-{sb}")
    } else {
        format!("{}-{}", id_prefix(group_id), id_prefix(bot_id))
    };

    let dest = home
        .join("local-wt")
        .join(format!("{repo_label}-{common_hash}"))
        .join(format!("{pair_slug}-{}", unique_suffix()));

    let lock = store.repo_lock(&format!("local:{common_hash}"));
    let _guard = lock.lock().await;

    let branch = match custom_branch.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => {
            if !valid_branch(source, custom).await {
                return Err(t!("分支名称不合法：{branch}", branch = custom));
            }
            if branch_exists(source, custom).await {
                return Err(t!("分支 {branch} 已存在，请换一个分支名", branch = custom));
            }
            custom.to_string()
        }
        None => {
            let fallback = format!("gg/{}-{}", id_prefix(group_id), id_prefix(bot_id));
            let candidate = format!("gg/{pair_slug}");
            let base = if valid_branch(source, &candidate).await { candidate } else { fallback };
            unique_branch(source, &base).await
        }
    };

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| t!("无法创建工作树目录：{e}", e = e))?;
    }
    let dest_str = dest.to_string_lossy().into_owned();
    if let Err(err) = git(source, &["worktree", "add", "-b", &branch, &dest_str, "HEAD"]).await {
        let _ = std::fs::remove_dir_all(&dest);
        return Err(t!("派生工作树失败：{e}", e = err));
    }

    let src = source.to_path_buf();
    let dst = dest.clone();
    let _ = tokio::task::spawn_blocking(move || copy_ignored_files(&src, &dst, copy_env)).await;

    Ok(dest)
}

fn copy_ignored_files(source: &Path, dest: &Path, copy_env: bool) {
    let mut files = 0usize;
    let mut bytes = 0u64;
    if copy_env && let Ok(entries) = std::fs::read_dir(source) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else { continue };
            if name_str != ".env" && !name_str.starts_with(".env.") {
                continue;
            }
            let src = entry.path();
            if std::fs::symlink_metadata(&src).is_ok_and(|m| m.is_file()) {
                let dst = dest.join(name_str);
                copy_file_if_absent(&src, &dst, &mut files, &mut bytes);
            }
        }
    }

    let include_file = source.join(".worktreeinclude");
    if std::fs::symlink_metadata(&include_file).is_ok_and(|m| m.is_file())
        && let Ok(text) = std::fs::read_to_string(&include_file)
    {
        for raw in text.lines() {
            let line = raw.trim().trim_end_matches('/');
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some(rel) = safe_rel_path(line) else { continue };
            let src = source.join(&rel);
            let dst = dest.join(&rel);
            copy_tree_if_absent(&src, &dst, &mut files, &mut bytes);
            if files >= MAX_INCLUDE_FILES || bytes >= MAX_INCLUDE_BYTES {
                break;
            }
        }
    }
}

fn safe_rel_path(raw: &str) -> Option<PathBuf> {
    let p = Path::new(raw);
    if p.is_absolute() {
        return None;
    }
    let mut clean = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Normal(part) => {
                let s = part.to_str()?;
                if s == ".git" || s == "node_modules" {
                    return None;
                }
                clean.push(part);
            }
            Component::CurDir => {}
            _ => return None,
        }
    }
    (!clean.as_os_str().is_empty()).then_some(clean)
}

fn copy_file_if_absent(src: &Path, dst: &Path, files: &mut usize, bytes: &mut u64) {
    if *files >= MAX_INCLUDE_FILES || *bytes >= MAX_INCLUDE_BYTES || dst.exists() {
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(src) else { return };
    if !meta.is_file() || *bytes + meta.len() > MAX_INCLUDE_BYTES {
        return;
    }
    if let Some(parent) = dst.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::copy(src, dst).is_ok() {
        *files += 1;
        *bytes += meta.len();
    }
}

fn copy_tree_if_absent(src: &Path, dst: &Path, files: &mut usize, bytes: &mut u64) {
    if *files >= MAX_INCLUDE_FILES || *bytes >= MAX_INCLUDE_BYTES {
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(src) else { return };
    if meta.is_file() {
        copy_file_if_absent(src, dst, files, bytes);
        return;
    }
    if !meta.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(src) else { return };
    for entry in entries.flatten() {
        if entry.file_name() == ".git" || entry.file_name() == "node_modules" {
            continue;
        }
        copy_tree_if_absent(&entry.path(), &dst.join(entry.file_name()), files, bytes);
        if *files >= MAX_INCLUDE_FILES || *bytes >= MAX_INCLUDE_BYTES {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git_run(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn init_repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        git_run(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("README.md"), "hello\n").unwrap();
        std::fs::write(dir.join(".env.example"), "TRACKED=1\n").unwrap();
        git_run(dir, &["add", "."]);
        git_run(dir, &["commit", "-q", "-m", "init"]);
    }

    #[tokio::test]
    async fn derives_local_worktree_copies_env_and_worktreeinclude_without_touching_source() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let repo = tmp.path().join("pay-server");
        init_repo(&repo);
        // Untracked local secrets + .worktreeinclude + dirty edit on source repo
        std::fs::write(repo.join(".env"), "SECRET=abc\n").unwrap();
        std::fs::write(repo.join(".env.local"), "PORT=3001\n").unwrap();
        std::fs::write(repo.join(".env.example"), "MODIFIED_IN_SOURCE=1\n").unwrap();
        std::fs::create_dir_all(repo.join("config/local")).unwrap();
        std::fs::write(repo.join("config/local/dev.json"), "{\"ok\":true}").unwrap();
        std::fs::write(repo.join(".worktreeinclude"), "# local dev files\nconfig/local\n../escape.txt\nnode_modules\n")
            .unwrap();
        std::fs::write(repo.join("README.md"), "dirty-on-main\n").unwrap();

        let store = RepoStore::default();
        let names = WorkspaceNames { group: "支付研发".into(), bot: "Codex".into() };
        let derived =
            derive_local_worktree(&home, &store, &repo, "g1", "b1", &names, None, true).await.unwrap();

        assert!(derived.starts_with(home.join("local-wt")));
        assert!(git::is_linked_worktree(&derived));
        // Source repo stayed on main with its dirty edit untouched
        assert_eq!(git::branch(&repo).await.as_deref(), Some("main"));
        assert_eq!(std::fs::read_to_string(repo.join("README.md")).unwrap(), "dirty-on-main\n");
        // Derived worktree has clean HEAD + isolated gg/ branch + copied .env* + .worktreeinclude
        assert_eq!(std::fs::read_to_string(derived.join("README.md")).unwrap(), "hello\n");
        assert!(git::branch(&derived).await.unwrap().starts_with("gg/"));
        assert_eq!(std::fs::read_to_string(derived.join(".env")).unwrap(), "SECRET=abc\n");
        assert_eq!(std::fs::read_to_string(derived.join(".env.local")).unwrap(), "PORT=3001\n");
        // Tracked .env.example was NOT overwritten by source's dirty copy
        assert_eq!(std::fs::read_to_string(derived.join(".env.example")).unwrap(), "TRACKED=1\n");
        assert_eq!(
            std::fs::read_to_string(derived.join("config/local/dev.json")).unwrap(),
            "{\"ok\":true}"
        );

        // Custom branch + copy_env=false skips .env*
        let custom = derive_local_worktree(&home, &store, &repo, "g1", "b2", &names, Some("feat/p3"), false)
            .await
            .unwrap();
        assert_eq!(git::branch(&custom).await.as_deref(), Some("feat/p3"));
        assert!(!custom.join(".env").exists());
        // Duplicate custom branch is rejected cleanly
        let dup = derive_local_worktree(&home, &store, &repo, "g1", "b3", &names, Some("feat/p3"), false)
            .await
            .unwrap_err();
        assert!(dup.contains("已存在"), "{dup}");
    }

    #[tokio::test]
    async fn refuses_non_git_dir_and_submodule_repos() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let store = RepoStore::default();
        let names = WorkspaceNames { group: "g".into(), bot: "b".into() };

        let plain = tmp.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let err = derive_local_worktree(&home, &store, &plain, "g1", "b1", &names, None, true)
            .await
            .unwrap_err();
        assert!(err.contains("不是 Git 仓库"), "{err}");

        let lib = tmp.path().join("lib");
        init_repo(&lib);
        let sub = tmp.path().join("with-sub");
        init_repo(&sub);
        let out = std::process::Command::new("git")
            .args([
                "-C",
                &sub.to_string_lossy(),
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "-q",
                &lib.to_string_lossy(),
                "vendor/lib",
            ])
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        git_run(&sub, &["commit", "-q", "-m", "add sub"]);
        let err2 = derive_local_worktree(&home, &store, &sub, "g1", "b1", &names, None, true)
            .await
            .unwrap_err();
        assert!(err2.contains("子模块"), "{err2}");
    }
}
