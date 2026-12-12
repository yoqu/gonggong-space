//! Linked-worktree stash tag parsing and ownership matching helpers.

/// Extracts `<wt_id>` from a `[gg:<wt_id>]` tag inside a stash reflog subject (`%gs`).
pub(crate) fn extract_stash_tag(subject: &str) -> Option<&str> {
    let (_, rest) = subject.split_once("[gg:")?;
    let (id, _) = rest.split_once(']')?;
    (!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).then_some(id)
}

/// Strips a leading `[gg:<wt_id>]` (and one optional space) so users never see internal worktree stash tags.
pub(crate) fn strip_stash_tag(message: &str) -> String {
    if let Some(rest) = message.strip_prefix("[gg:")
        && let Some((id, tail)) = rest.split_once(']')
        && !id.is_empty()
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return tail.strip_prefix(' ').unwrap_or(tail).to_string();
    }
    message.to_string()
}

/// Extracts the branch token from `On <branch>: ...` or `WIP on <branch>: ...` (including `(no branch)`).
pub(crate) fn stash_subject_branch(subject: &str) -> Option<&str> {
    if let Some((b, _)) = subject.strip_prefix("WIP on ").and_then(|r| r.split_once(": ")) {
        return Some(b);
    }
    subject.strip_prefix("On ").and_then(|r| r.split_once(": ")).map(|(b, _)| b)
}

/// True when a stash reflog subject belongs to the linked worktree (`wt_id`, `current_branch`).
/// `include_detached` includes untagged `(no branch)` entries for listing, while `stash_clear` sets it to `false`.
pub(crate) fn stash_matches_worktree(
    subject: &str,
    wt_id: &str,
    current_branch: Option<&str>,
    include_detached: bool,
) -> bool {
    match extract_stash_tag(subject) {
        Some(tag) => tag == wt_id,
        None => match stash_subject_branch(subject) {
            Some("(no branch)") => include_detached,
            Some(branch) => current_branch == Some(branch),
            None => false,
        },
    }
}
