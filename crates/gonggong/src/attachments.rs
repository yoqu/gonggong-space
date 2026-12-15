//! Message attachments in the workspace (spec §8.7): `.gonggong/attachments/<messageId>/<name>`, kept out of git.
use crate::config::Config;
use crate::git;
use crate::protocol::Attachment;
use crate::t;
use crate::tls;
use agent_client_protocol::schema::v1::{ContentBlock, ImageContent, TextContent};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime};
use tokio::io::AsyncWriteExt;

const DIR: &str = ".gonggong/attachments";
const EXCLUDE: &str = ".gonggong/";
/// Larger images are only written to disk; the agent reads them by path.
const IMAGE_INLINE_MAX: u64 = 5 * 1024 * 1024;
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// Message folders none of whose files was fetched or reused for this long are removed when attachments are next
/// fetched into the workspace; the agent can fetch them again.
const UNUSED: Duration = Duration::from_secs(7 * 24 * 3600);
const DOWNLOAD_ATTEMPTS: usize = 3;
const RETRY_DELAYS: [Duration; 2] = [Duration::from_millis(250), Duration::from_millis(750)];

fn last(s: &str) -> String {
    Path::new(s).file_name().map_or_else(|| "file".into(), |n| n.to_string_lossy().into_owned())
}

/// Workspace-relative path. Names come sanitized from the server; only their last component is used regardless.
pub fn rel_path(a: &Attachment) -> String {
    format!("{DIR}/{}/{}", last(&a.message_id), last(&a.name))
}

/// Whether an attachment also goes to the agent as ACP image content.
pub fn inline_image(a: &Attachment, supported: bool) -> bool {
    supported && a.size <= IMAGE_INLINE_MAX && IMAGE_TYPES.contains(&a.mime.as_str())
}

/// Downloads the attachments missing from `cwd`, then removes those unused for long; in a repo workspace `.gonggong/`
/// goes into `.git/info/exclude`.
pub async fn fetch<'a>(api: &Config, cwd: &Path, list: impl IntoIterator<Item = &'a Attachment>) -> Result<(), String> {
    let (mut seen, mut folders, mut reused) = (HashSet::new(), HashSet::new(), vec![]);
    let mut http = None;
    for a in list.into_iter().filter(|a| seen.insert(&a.id)) {
        folders.insert(last(&a.message_id));
        let path = cwd.join(rel_path(a));
        if tokio::fs::metadata(&path).await.is_ok_and(|m| m.len() == a.size) {
            reused.push(path);
            continue;
        }
        let client = match &http {
            Some(c) => c,
            None => http.insert(tls::http(api).map_err(|e| format_download_err(a, &e))?),
        };
        download(client, api, a, &path).await.map_err(|e| format_download_err(a, &e))?;
    }
    if folders.is_empty() {
        return Ok(());
    }
    let root = cwd.join(DIR);
    if let Err(e) = tokio::task::spawn_blocking(move || prune(&root, &folders, &reused)).await {
        tracing::warn!("pruning attachments failed: {e}");
    }
    if git::is_repo(cwd) {
        git::exclude(cwd, EXCLUDE).await.map_err(|e| t!("无法写入 .git/info/exclude：{e}", e = e))?;
    }
    Ok(())
}

fn format_download_err(a: &Attachment, err: &anyhow::Error) -> String {
    let detail = format!("{err:#}");
    tracing::warn!("attachment {} ({}) download failed: {detail}", a.name, a.id);
    t!("附件下载失败：{name}：{e}", name = a.name, e = detail)
}

fn is_retryable(err: &reqwest::Error) -> bool {
    err.is_connect()
        || err.is_timeout()
        || err.is_request()
        || err.is_body()
        || err.is_decode()
        || err.status().is_some_and(|s| {
            s.is_server_error()
                || s == reqwest::StatusCode::REQUEST_TIMEOUT
                || s == reqwest::StatusCode::TOO_MANY_REQUESTS
        })
}

/// Marks the `reused` files used now, then removes the message folders under `root` but `keep` unused for `UNUSED`.
fn prune(root: &Path, keep: &HashSet<String>, reused: &[std::path::PathBuf]) {
    let now = SystemTime::now();
    for path in reused {
        if let Err(e) = std::fs::File::options().write(true).open(path).and_then(|f| f.set_modified(now)) {
            tracing::debug!("touching {} failed: {e}", path.display());
        }
    }
    let Ok(folders) = std::fs::read_dir(root) else { return };
    let cutoff = now - UNUSED;
    let modified = |m: std::io::Result<std::fs::Metadata>| m.and_then(|m| m.modified()).ok();
    for folder in folders.flatten().filter(|f| !keep.contains(&*f.file_name().to_string_lossy())) {
        let files = std::fs::read_dir(folder.path()).into_iter().flatten().flatten();
        // An empty folder may be one a download is about to fill.
        let newest = files.filter_map(|f| modified(f.metadata())).max().or_else(|| modified(folder.metadata()));
        if newest.is_some_and(|t| t < cutoff)
            && let Err(e) = std::fs::remove_dir_all(folder.path())
        {
            tracing::warn!("removing {} failed: {e}", folder.path().display());
        }
    }
}

async fn download(http: &reqwest::Client, api: &Config, a: &Attachment, path: &Path) -> anyhow::Result<()> {
    let url = format!("{}/api/daemon/attachments/{}", api.server.trim_end_matches('/'), a.id);
    for attempt in 1..=DOWNLOAD_ATTEMPTS {
        match download_once(http, &url, &api.token, path).await {
            Ok(()) => return Ok(()),
            Err(err)
                if attempt < DOWNLOAD_ATTEMPTS && err.downcast_ref::<reqwest::Error>().is_some_and(is_retryable) =>
            {
                let delay = RETRY_DELAYS[attempt - 1];
                tracing::warn!(
                    "attachment {} ({}) download attempt {attempt}/{DOWNLOAD_ATTEMPTS} failed, retrying in {:?}: {err:#}",
                    a.name,
                    a.id,
                    delay
                );
                tokio::time::sleep(delay).await;
            }
            Err(err) => return Err(err),
        }
    }
    unreachable!()
}

async fn download_once(http: &reqwest::Client, url: &str, token: &str, path: &Path) -> anyhow::Result<()> {
    let mut res = http.get(url).bearer_auth(token).send().await?.error_for_status()?;
    tokio::fs::create_dir_all(path.parent().expect("attachment paths have a parent")).await?;
    // Written aside and renamed, so a cut-off download is never taken for the file. Unique per download: bots on one
    // machine may fetch the same attachment into one workspace at once.
    let mut part = path.as_os_str().to_owned();
    part.push(format!(".{}.part", uuid::Uuid::new_v4().simple()));
    let written = async {
        let mut file = tokio::fs::File::create(&part).await?;
        while let Some(chunk) = res.chunk().await? {
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        tokio::fs::rename(&part, path).await?;
        anyhow::Ok(())
    }
    .await;
    if written.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    written
}

/// The prompt text, then the trigger's images when the agent accepts image content.
pub async fn prompt_blocks(cwd: &Path, text: String, attachments: &[Attachment], image: bool) -> Vec<ContentBlock> {
    let mut blocks = vec![ContentBlock::Text(TextContent::new(text))];
    for a in attachments.iter().filter(|a| inline_image(a, image)) {
        let path = cwd.join(rel_path(a));
        // Up to 5 MB read and base64-encoded: off the async workers.
        let encoded = tokio::task::spawn_blocking(move || std::fs::read(path).map(|b| BASE64_STANDARD.encode(b))).await;
        match encoded {
            Ok(Ok(data)) => blocks.push(ContentBlock::Image(ImageContent::new(data, a.mime.clone()))),
            Ok(Err(e)) => tracing::warn!("{}: {e}", a.name),
            Err(e) => tracing::warn!("{}: {e}", a.name),
        }
    }
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn att(name: &str, mime: &str, size: u64) -> Attachment {
        Attachment { id: "a".into(), name: name.into(), size, mime: mime.into(), message_id: "m1".into() }
    }

    #[test]
    fn paths_keep_only_the_last_component() {
        assert_eq!(rel_path(&att("shot.png", "image/png", 1)), ".gonggong/attachments/m1/shot.png");
        assert_eq!(rel_path(&att("../../etc/passwd", "text/plain", 1)), ".gonggong/attachments/m1/passwd");
    }

    #[test]
    fn only_supported_small_raster_images_are_inlined() {
        assert!(inline_image(&att("a.png", "image/png", IMAGE_INLINE_MAX), true));
        assert!(!inline_image(&att("a.png", "image/png", 10), false));
        assert!(!inline_image(&att("a.png", "image/png", IMAGE_INLINE_MAX + 1), true));
        assert!(!inline_image(&att("a.svg", "image/svg+xml", 10), true));
        assert!(!inline_image(&att("a.log", "text/plain", 10), true));
    }
}
