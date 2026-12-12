//! Bare repository cache management, per-protocol fetch, corruption recovery, idle sweep, and Desktop cache helpers.
use super::*;
use crate::repo::{self, Failure};
/// Checks that a bare cache has intact Git metadata (`HEAD`, `objects/`, valid `config`, bare repository).
/// Returns `Err(reason)` when structurally broken (re-checking once on git error to rule out transient races).
pub(super) async fn verify_cache_structure(cache: &Path) -> Result<(), String> {
    let check_once = || async {
        if !cache.join("HEAD").is_file() {
            return Err("missing HEAD".to_string());
        }
        if !cache.join("objects").is_dir() {
            return Err("missing objects directory".to_string());
        }
        if !cache.join("config").is_file() {
            return Err("missing config".to_string());
        }
        let bare = git(cache, &["rev-parse", "--is-bare-repository"]).await?;
        if bare.trim() != "true" {
            return Err("repository is not bare".to_string());
        }
        git(cache, &["config", "--list"]).await?;
        Ok(())
    };
    match check_once().await {
        Ok(()) => Ok(()),
        Err(_) => {
            tokio::time::sleep(Duration::from_millis(50)).await;
            check_once().await
        }
    }
}

/// Fetches into `refs/remotes/origin/*` using the caller's preferred protocol candidates in order without mutating
/// shared `remote.origin.url` in `<cache>/config`.
/// Note (X-S2): Daemon fetches respect each bot's `repo.protocol` via explicit candidate URLs, while agent-initiated
/// `git push` inside a linked worktree continues to use the bare cache's shared `remote.origin.url` (set by the first
/// bot that created the cache).
async fn fetch_with_candidates(
    cache: &Path,
    repo: &RepoSpec,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), WorktreeError> {
    let mut first_err: Option<Failure> = None;
    for url in repo::candidates(&repo.url, repo.protocol) {
        let args = ["fetch", "--prune", "--", &url, "+refs/heads/*:refs/remotes/origin/*"];
        let res = tokio::select! {
            _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
            res = repo::remote_git(cache, &args, None) => res,
        };
        match res {
            Ok(_) => return Ok(()),
            Err(f) => {
                first_err.get_or_insert(f);
            }
        }
    }
    Err(WorktreeError::Access(first_err.expect("candidates is never empty")))
}

/// Clones a fresh bare cache into `partial` and applies our verified bare-cache init sequence (git 2.54: no
/// `extensions.worktreeConfig`, clear local heads, unborn sentinel under `refs/heads/`, populate `refs/remotes/origin/*`).
async fn clone_fresh_bare(
    root: &Path,
    partial: &Path,
    repo: &RepoSpec,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), WorktreeError> {
    tokio::fs::create_dir_all(root).await.map_err(|e| WorktreeError::Other(e.to_string()))?;
    let partial_str = partial.to_string_lossy().into_owned();
    let mut first_err: Option<Failure> = None;
    let mut winning_url: Option<String> = None;
    for url in repo::candidates(&repo.url, repo.protocol) {
        if partial.exists() {
            let _ = tokio::fs::remove_dir_all(partial).await;
        }
        let args = ["clone", "--bare", "-q", "-c", "core.autocrlf=false", "--", &url, &partial_str];
        let res = tokio::select! {
            _ = cancelled(cancel) => {
                let _ = tokio::fs::remove_dir_all(partial).await;
                return Err(WorktreeError::Cancelled);
            }
            res = repo::remote_git(root, &args, None) => res,
        };
        match res {
            Ok(_) => {
                winning_url = Some(url);
                break;
            }
            Err(f) => {
                first_err.get_or_insert(f);
            }
        }
    }
    let Some(url) = winning_url else {
        let _ = tokio::fs::remove_dir_all(partial).await;
        return Err(WorktreeError::Access(first_err.expect("candidates is never empty")));
    };

    let init_res: Result<(), WorktreeError> = async {
        git(partial, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]).await?;
        git(partial, &["config", "core.autocrlf", "false"]).await?;
        let heads = git(partial, &["for-each-ref", "--format=%(refname)", "refs/heads/"]).await?;
        for r in heads.lines().map(str::trim).filter(|s| !s.is_empty()) {
            git(partial, &["update-ref", "-d", r]).await?;
        }
        git(partial, &["symbolic-ref", "HEAD", CACHE_HEAD_SENTINEL]).await?;
        let fetch_args = ["fetch", "--prune", "--", &url, "+refs/heads/*:refs/remotes/origin/*"];
        let fetched = tokio::select! {
            _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
            res = repo::remote_git(partial, &fetch_args, None) => res,
        };
        fetched.map_err(WorktreeError::Access)?;
        Ok(())
    }
    .await;

    if let Err(e) = init_res {
        let _ = tokio::fs::remove_dir_all(partial).await;
        return Err(e);
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if ty.is_file() {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Extracts `repositoryformatversion` and `[extensions]` lines from an existing (possibly broken) git config so
/// targeted config repair never downgrades SHA-256 or reftable repositories.
fn extract_format_and_extensions(raw: &str) -> (String, String) {
    let mut format_ver = "0".to_string();
    let mut ext_lines = Vec::new();
    let mut in_core = false;
    let mut in_ext = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            let lower = trimmed.to_ascii_lowercase();
            in_core = lower == "[core]";
            in_ext = lower == "[extensions]";
            continue;
        }
        if in_core
            && let Some((k, v)) = trimmed.split_once('=')
            && k.trim().eq_ignore_ascii_case("repositoryformatversion")
        {
            let v = v.trim();
            if v == "0" || v == "1" {
                format_ver = v.to_string();
            }
        } else if in_ext && trimmed.contains('=') && !trimmed.starts_with('#') && !trimmed.starts_with(';') {
            ext_lines.push(format!("\t{trimmed}"));
        }
    }
    let ext_section =
        if ext_lines.is_empty() { String::new() } else { format!("[extensions]\n{}\n", ext_lines.join("\n")) };
    (format_ver, ext_section)
}

/// Collects local ref names (`refs/heads/*` and `refs/stash`) directly from filesystem `refs/` and `packed-refs`,
/// working even when `objects/` or `config` is damaged so recovery can prove zero unpushed refs are lost.
fn list_local_refs_on_disk(cache: &Path) -> Vec<String> {
    let mut out = std::collections::BTreeSet::new();
    fn walk_heads(base: &Path, prefix: &str, out: &mut std::collections::BTreeSet<String>) {
        let Ok(rd) = std::fs::read_dir(base) else { return };
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let full = format!("{prefix}/{name}");
            if p.is_dir() {
                walk_heads(&p, &full, out);
            } else if p.is_file() {
                out.insert(full);
            }
        }
    }
    walk_heads(&cache.join("refs/heads"), "refs/heads", &mut out);
    if cache.join("refs/stash").is_file() {
        out.insert("refs/stash".to_string());
    }
    if let Ok(packed) = std::fs::read_to_string(cache.join("packed-refs")) {
        for line in packed.lines().map(str::trim) {
            if line.is_empty() || line.starts_with('#') || line.starts_with('^') {
                continue;
            }
            if let Some((_, name)) = line.split_once(' ') {
                let name = name.trim();
                if name.starts_with("refs/heads/") || name == "refs/stash" {
                    out.insert(name.to_string());
                }
            }
        }
    }
    out.into_iter().collect()
}

fn atomic_write_file(path: &Path, content: &str) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, path)
}

/// Explicit owner-triggered recovery for a structurally broken bare cache (NEVER called from hot-path `ensure_cache`).
/// Calls `hold_siblings` ONLY right before Stage 2's directory swap so fast-path & Stage 1 never block on sibling turns
/// (X2-M2). Never deletes the old cache: preserves it at `<cache>.corrupt.<ts>` and surfaces it on the 空间 page (X2-B1).
pub(crate) async fn recover_corrupted_cache_for_repair<G>(
    home: &Path,
    store: &RepoStore,
    key: &str,
    cache: &Path,
    repo: &RepoSpec,
    cancel: &mut watch::Receiver<bool>,
    hold_siblings: impl FnOnce() -> Result<G, String>,
) -> Result<PathBuf, WorktreeError> {
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();

    // Stage 1: in-place config/HEAD repair when objects and refs remain intact.
    if cache.join("objects").is_dir() && (cache.join("refs").is_dir() || cache.join("reftable").is_dir()) {
        let lock = store.repo_lock(key);
        let guard = tokio::select! {
            _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
            g = lock.lock() => g,
        };
        let cfg_path = cache.join("config");
        if git(cache, &["config", "--list"]).await.is_ok() {
            // Config is parseable: edit only targeted keys, preserving format version, extensions, lfs, sshCommand.
            let _ = git(cache, &["config", "core.bare", "true"]).await;
            let _ = git(cache, &["config", "core.autocrlf", "false"]).await;
            let _ = git(cache, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]).await;
        } else {
            let old_raw = std::fs::read_to_string(&cfg_path).unwrap_or_default();
            if cfg_path.exists() {
                let _ = std::fs::copy(&cfg_path, cache.join(format!("config.corrupt.{ts}")));
            }
            let (fmt_ver, ext_section) = extract_format_and_extensions(&old_raw);
            let minimal_cfg = format!(
                "[core]\n\trepositoryformatversion = {fmt_ver}\n\tbare = true\n\tautocrlf = false\n{ext_section}"
            );
            let _ = atomic_write_file(&cfg_path, &minimal_cfg);
            let primary_url =
                repo::candidates(&repo.url, repo.protocol).into_iter().next().unwrap_or_else(|| repo.url.clone());
            let _ = git(cache, &["config", "remote.origin.url", &primary_url]).await;
            let _ = git(cache, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]).await;
        }
        let head_ok = std::fs::read_to_string(cache.join("HEAD"))
            .map(|s| s.trim().starts_with("ref: refs/heads/"))
            .unwrap_or(false);
        if !head_ok {
            let _ = atomic_write_file(&cache.join("HEAD"), &format!("ref: {CACHE_HEAD_SENTINEL}\n"));
        }
        drop(guard);

        let verify_ref = format!("refs/remotes/origin/{}^{{commit}}", repo.branch);
        if verify_cache_structure(cache).await.is_ok()
            && fetch_with_candidates(cache, repo, cancel).await.is_ok()
            && git(cache, &["rev-parse", "--verify", &verify_ref]).await.is_ok()
        {
            return Ok(cache.to_path_buf());
        }
    }

    // Stage 2: fresh bare clone outside repo_lock + fail-closed salvage verification + non-destructive swap.
    let root = repos_root(home);
    let mut partial_os = cache.as_os_str().to_owned();
    partial_os.push(".partial");
    let partial = PathBuf::from(partial_os);
    clone_fresh_bare(&root, &partial, repo, cancel).await?;

    // Acquire sibling worktree holds ONLY right before Stage 2's swap (X2-M2).
    let _sibling_guards = match hold_siblings() {
        Ok(g) => g,
        Err(e) => {
            let _ = tokio::fs::remove_dir_all(&partial).await;
            return Err(WorktreeError::Other(e));
        }
    };

    let lock = store.repo_lock(key);
    let _guard = tokio::select! {
        _ = cancelled(cancel) => {
            let _ = tokio::fs::remove_dir_all(&partial).await;
            return Err(WorktreeError::Cancelled);
        }
        g = lock.lock() => g,
    };

    // Fail closed if reftable storage cannot be inspected on disk or if any local ref/stash cannot be verified salvaged.
    if cache.join("reftable").is_dir() {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(WorktreeError::Other(t!(
            "共享缓存使用 reftable 格式且已损坏，为避免丢失本地引用已中止重建，请手动备份后清理：{path}",
            path = cache.display()
        )));
    }
    let local_refs = list_local_refs_on_disk(cache);
    if !local_refs.is_empty() {
        let old_str = cache.to_string_lossy().into_owned();
        let _ = git(&partial, &["fetch", "--no-tags", "--", &old_str, "+refs/heads/*:refs/heads/*"]).await;
        let _ = git(&partial, &["fetch", "--no-tags", "--", &old_str, "+refs/stash:refs/stash"]).await;
        let mut missing = Vec::new();
        for r in &local_refs {
            if git(&partial, &["rev-parse", "--verify", &format!("{r}^{{commit}}")]).await.is_err() {
                missing.push(r.strip_prefix("refs/heads/").unwrap_or(r).to_string());
            }
        }
        if !missing.is_empty() {
            let _ = tokio::fs::remove_dir_all(&partial).await;
            return Err(WorktreeError::Other(t!(
                "共享缓存损坏且存在无法自动挽回的本地引用（{refs}），为避免丢失数据已中止重建，请手动备份后清理：{path}",
                refs = missing.join("、"),
                path = cache.display()
            )));
        }
    }

    let old_wts = cache.join("worktrees");
    if old_wts.is_dir()
        && let Ok(rd) = std::fs::read_dir(&old_wts)
    {
        for entry in rd.flatten() {
            let src = entry.path();
            if src.is_dir() && src.join("gitdir").is_file() && src.join("HEAD").is_file() {
                let head_raw = std::fs::read_to_string(src.join("HEAD")).unwrap_or_default();
                let target = head_raw.trim().strip_prefix("ref:").map(str::trim).unwrap_or(head_raw.trim());
                if !target.is_empty()
                    && git(&partial, &["rev-parse", "--verify", &format!("{target}^{{commit}}")]).await.is_ok()
                {
                    let dst = partial.join("worktrees").join(entry.file_name());
                    let _ = copy_dir_recursive(&src, &dst);
                }
            }
        }
    }

    // X2-B1: NEVER delete the old cache; rename it to `<cache>.corrupt.<ts>` so older stashes, local tags, notes, or
    // detached commits remain recoverable and the entry is surfaced on the Desktop 空间 page for explicit cleanup.
    let mut backup_os = cache.as_os_str().to_owned();
    backup_os.push(format!(".corrupt.{ts}"));
    let mut backup = PathBuf::from(backup_os);
    if backup.exists() {
        let mut n = 1u32;
        loop {
            let mut os = cache.as_os_str().to_owned();
            os.push(format!(".corrupt.{ts}.{n}"));
            let cand = PathBuf::from(os);
            if !cand.exists() {
                backup = cand;
                break;
            }
            n += 1;
        }
    }

    tokio::fs::rename(cache, &backup).await.map_err(|e| {
        let _ = std::fs::remove_dir_all(&partial);
        WorktreeError::Other(e.to_string())
    })?;
    if let Err(e) = tokio::fs::rename(&partial, cache).await {
        let _ = tokio::fs::rename(&backup, cache).await;
        let _ = tokio::fs::remove_dir_all(&partial).await;
        return Err(WorktreeError::Other(e.to_string()));
    }

    for (_, rec) in read_records(home) {
        if rec.cache_key == key && rec.path.is_dir() {
            let p = rec.path.to_string_lossy().into_owned();
            let _ = git(cache, &["worktree", "repair", &p]).await;
        }
    }

    Ok(cache.to_path_buf())
}

/// Ensures the bare cache is healthy for explicit repair (runs `recover_corrupted_cache_for_repair` if structurally
/// broken, else `ensure_cache`). Used when repairing a workspace whose directory has not been created yet (X2-M1).
pub(crate) async fn ensure_or_recover_cache_for_repair<G>(
    home: &Path,
    store: &RepoStore,
    repo: &RepoSpec,
    cancel: &mut watch::Receiver<bool>,
    hold_siblings: impl FnOnce() -> Result<G, String>,
) -> Result<PathBuf, WorktreeError> {
    let key = cache_key(&repo.url);
    let cache = cache_dir(home, &repo.url);
    if cache.exists() && verify_cache_structure(&cache).await.is_err() {
        recover_corrupted_cache_for_repair(home, store, &key, &cache, repo, cancel, hold_siblings).await
    } else {
        ensure_cache(home, store, repo, cancel).await
    }
}

/// Ensures the daemon-owned bare cache for `repo` exists and is fetched (singleflight with 5s per-protocol TTL,
/// outside `repo_lock`). Fails closed (`CacheBroken`) if an existing cache is structurally corrupted so hot-path
/// operations never overwrite config or pull a cache out from under live turns.
pub async fn ensure_cache(
    home: &Path,
    store: &RepoStore,
    repo: &RepoSpec,
    cancel: &mut watch::Receiver<bool>,
) -> Result<PathBuf, WorktreeError> {
    let key = cache_key(&repo.url);
    let cache = cache_dir(home, &repo.url);
    let _lease = store.lease(&key);
    let flight = store.fetch_flight(&key);
    let mut last_fetch = tokio::select! {
        _ = cancelled(cancel) => return Err(WorktreeError::Cancelled),
        guard = flight.lock() => guard,
    };

    if cache.exists() {
        if let Err(why) = verify_cache_structure(&cache).await {
            return Err(WorktreeError::CacheBroken(why));
        }
        if last_fetch.is_some_and(|(t, proto)| t.elapsed() < FETCH_TTL && proto == repo.protocol) {
            return Ok(cache);
        }
        fetch_with_candidates(&cache, repo, cancel).await?;
        *last_fetch = Some((Instant::now(), repo.protocol));
        return Ok(cache);
    }

    let root = repos_root(home);
    let mut partial_os = cache.as_os_str().to_owned();
    partial_os.push(".partial");
    let partial = PathBuf::from(partial_os);
    clone_fresh_bare(&root, &partial, repo, cancel).await?;

    if let Err(e) = tokio::fs::rename(&partial, &cache).await {
        let _ = tokio::fs::remove_dir_all(&partial).await;
        if let Err(why) = verify_cache_structure(&cache).await {
            return Err(WorktreeError::Other(format!("{e} ({why})")));
        }
    }
    *last_fetch = Some((Instant::now(), repo.protocol));
    Ok(cache)
}


/// Sweeps bare caches under `<home>/repos` that have 0 linked worktrees for at least `ttl`.
/// Skips leased caches and any cache with unpushed local branch commits or stashes (safety invariant D3).
pub async fn sweep_idle_caches(home: &Path, store: &RepoStore, ttl: Duration, now: SystemTime) -> Vec<PathBuf> {
    let root = repos_root(home);
    let Ok(rd) = std::fs::read_dir(&root) else { return vec![] };
    let mut removed = vec![];
    for entry in rd.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if !path.is_dir() || !name.ends_with(".git") || name.ends_with(".partial") {
            continue;
        }
        let Some(key) = cache_key_from_dir(&path) else { continue };
        if store.is_leased(&key) {
            continue;
        }
        let lock = store.repo_lock(&key);
        let _guard = lock.lock().await;
        if store.is_leased(&key) {
            continue;
        }
        let _ = git(&path, &["worktree", "prune"]).await;
        let Ok(entries) = git::worktree_list(&path).await else { continue };
        let linked = entries.iter().filter(|e| !e.bare && !e.prunable).count();
        let marker = path.join(IDLE_MARKER);
        if linked > 0 {
            let _ = std::fs::remove_file(&marker);
            continue;
        }
        if !marker.is_file() {
            write_idle_since(&path, now);
            continue;
        }
        let Ok(secs) = std::fs::read_to_string(&marker).ok().and_then(|s| s.trim().parse::<u64>().ok()).ok_or(())
        else {
            write_idle_since(&path, now);
            continue;
        };
        let since = UNIX_EPOCH + Duration::from_secs(secs);
        if now.duration_since(since).unwrap_or_default() < ttl {
            continue;
        }
        // Safety invariant: never auto-delete a cache holding unpushed local commits or stashes.
        let unpushed = git(&path, &["rev-list", "--count", "--branches", "--not", "--remotes"]).await;
        let has_unpushed = !matches!(unpushed.ok().and_then(|s| s.trim().parse::<u64>().ok()), Some(0));
        if has_unpushed || git(&path, &["rev-parse", "--verify", "-q", "refs/stash"]).await.is_ok() {
            continue;
        }
        if std::fs::remove_dir_all(&path).is_ok() {
            removed.push(path);
        }
    }
    removed
}

/// Summary of one daemon-owned shared bare cache under `<home>/repos/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheEntry {
    pub key: String,
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub linked_count: usize,
    pub unpushed_branches: Vec<String>,
    pub has_stashes: bool,
}

const CACHE_SIZE_MAX_ENTRIES: usize = 200_000;

fn cache_display_name(file_name: &str) -> String {
    let corrupt = is_corrupt_cache_name(file_name);
    let stem = file_name
        .strip_suffix(".git")
        .or_else(|| file_name.split_once(".git.corrupt.").map(|(base, _)| base))
        .unwrap_or(file_name);
    let base = match stem.split_once('-') {
        Some((key, rest)) if key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit()) && !rest.is_empty() => {
            rest.to_string()
        }
        _ => stem.to_string(),
    };
    if corrupt { t!("{name}（损坏备份）", name = base) } else { base }
}

/// Ensures `cache_path` is a direct `.git` bare cache (or `.git.corrupt.<ts>` backup) child inside `<home>/repos/`.
fn verify_cache_dir(home: &Path, cache_path: &Path) -> Result<(String, PathBuf, bool), String> {
    let root = real_path(&repos_root(home));
    let real = real_path(cache_path);
    let rel = real
        .strip_prefix(&root)
        .map_err(|_| t!("不是共享仓库缓存目录：{path}", path = cache_path.display()))?;
    if rel.components().count() != 1 || !real.is_dir() {
        return Err(t!("不是共享仓库缓存目录：{path}", path = cache_path.display()));
    }
    let name = real.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let corrupt = is_corrupt_cache_name(name);
    if (!name.ends_with(".git") && !corrupt) || name.ends_with(".partial") {
        return Err(t!("不是共享仓库缓存目录：{path}", path = cache_path.display()));
    }
    let key = cache_key_from_dir(&real).ok_or_else(|| t!("不是共享仓库缓存目录：{path}", path = cache_path.display()))?;
    Ok((key, real, corrupt))
}

async fn unpushed_local_branches(cache: &Path) -> Result<Vec<String>, String> {
    let raw = git(cache, &["for-each-ref", "--format=%(refname:short)", "refs/heads/"]).await?;
    let mut out = Vec::new();
    for branch in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        // Use full `refs/heads/<branch>` so a same-named tag or remote ref can never make rev-list ambiguous.
        let full_ref = format!("refs/heads/{branch}");
        let cnt = git(cache, &["rev-list", "--count", &full_ref, "--not", "--remotes"]).await?;
        let n: u64 = cnt.trim().parse().map_err(|e| format!("git rev-list: {e}"))?;
        if n > 0 {
            out.push(branch.to_string());
        }
    }
    out.sort();
    Ok(out)
}

pub(super) async fn has_stash_ref(cache: &Path) -> Result<bool, String> {
    // Distinguish "ref missing" (rc=1, empty stderr) from git/config/EMFILE failures so we always fail closed.
    let raw = git(cache, &["for-each-ref", "--format=%(refname)", "refs/stash"]).await?;
    Ok(raw.lines().any(|l| l.trim() == "refs/stash"))
}

/// Inspects a single bare cache (or `.git.corrupt.<ts>` backup) under `<home>/repos/`. Fails closed on any git error.
pub async fn inspect_cache(home: &Path, cache_path: &Path) -> Result<CacheEntry, String> {
    let (key, real, corrupt) = verify_cache_dir(home, cache_path)?;
    let file_name = real.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let name = cache_display_name(&file_name);
    let size_path = real.clone();
    let size = tokio::task::spawn_blocking(move || crate::workspace::listing::dir_size(&size_path, CACHE_SIZE_MAX_ENTRIES))
        .await
        .unwrap_or(0);
    if corrupt {
        return Ok(CacheEntry {
            key,
            name,
            path: real,
            size,
            linked_count: 0,
            unpushed_branches: vec![],
            has_stashes: false,
        });
    }
    let linked_count = git::worktree_list(&real).await?.iter().filter(|e| !e.bare && !e.prunable).count();
    let unpushed_branches = unpushed_local_branches(&real).await?;
    let has_stashes = has_stash_ref(&real).await?;
    Ok(CacheEntry { key, name, path: real, size, linked_count, unpushed_branches, has_stashes })
}

/// Lists every shared bare cache (and `.git.corrupt.<ts>` backup) under `<home>/repos/` for display, sorted by name.
/// Skips per-branch `rev-list` scans on page load (`inspect_cache` computes them right before delete).
pub async fn list_caches(home: &Path) -> Vec<CacheEntry> {
    let root = repos_root(home);
    let Ok(rd) = std::fs::read_dir(&root) else { return vec![] };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().into_owned();
        let corrupt = is_corrupt_cache_name(&file_name);
        if !path.is_dir() || (!file_name.ends_with(".git") && !corrupt) || file_name.ends_with(".partial") {
            continue;
        }
        let Ok((key, real, corrupt)) = verify_cache_dir(home, &path) else { continue };
        let name = cache_display_name(&file_name);
        let size_path = real.clone();
        let size = tokio::task::spawn_blocking(move || crate::workspace::listing::dir_size(&size_path, CACHE_SIZE_MAX_ENTRIES))
            .await
            .unwrap_or(0);
        let linked_count = if corrupt {
            0
        } else {
            // Fail closed when worktree_list fails: omit from cleanable caches so UI never enables delete on error.
            let Ok(entries) = git::worktree_list(&real).await else { continue };
            entries.iter().filter(|e| !e.bare && !e.prunable).count()
        };
        out.push(CacheEntry {
            key,
            name,
            path: real,
            size,
            linked_count,
            unpushed_branches: vec![],
            has_stashes: false,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.key.cmp(&b.key)));
    out
}

/// Runs a safe `git gc --prune=1.hour.ago` on a daemon-owned bare cache under `repo_lock`.
pub async fn gc_cache(home: &Path, store: &RepoStore, cache_path: &Path) -> Result<(), String> {
    let (key, real, corrupt) = verify_cache_dir(home, cache_path)?;
    if corrupt {
        return Err(t!("损坏备份不支持压缩，请确认无需恢复后清理").into());
    }
    let lock = store.repo_lock(&key);
    let _guard = lock.lock().await;
    git(&real, &["gc", "--prune=1.hour.ago", "--quiet"]).await.map(drop)
}

/// Deletes an unused bare cache (or `.git.corrupt.<ts>` backup) under `<home>/repos/`: fails closed on any git error,
/// lease, or remaining worktree.
pub async fn delete_cache(home: &Path, store: &RepoStore, cache_path: &Path) -> Result<(), String> {
    let (key, real, corrupt) = verify_cache_dir(home, cache_path)?;
    if store.is_leased(&key) {
        return Err(t!("缓存正在拉取或使用中，请稍后再试").into());
    }
    let lock = store.repo_lock(&key);
    let _guard = lock.lock().await;
    if store.is_leased(&key) {
        return Err(t!("缓存正在拉取或使用中，请稍后再试").into());
    }
    if !corrupt {
        git(&real, &["worktree", "prune"]).await?;
        let linked = git::worktree_list(&real).await?.iter().filter(|e| !e.bare && !e.prunable).count();
        if linked > 0 {
            return Err(t!("仍有 {n} 个关联工作区在使用，无法清理", n = linked));
        }
    }
    std::fs::remove_dir_all(&real).map_err(|e| t!("清理缓存失败：{e}", e = e))
}
