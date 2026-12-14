use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceInstanceSourceKind {
    GroupRepo,
    LocalPath,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceInstancePhase {
    Preparing,
    Verifying,
    Ready,
    Attention,
    Removed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceBacking {
    Clone,
    Worktree,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSubmoduleFailure {
    pub path: String,
    pub expected_oid: String,
    pub actual_oid: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceRecord {
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
    pub repo_key: Option<String>,
    pub source_kind: WorkspaceInstanceSourceKind,
    pub source_path: Option<String>,
    pub path: Option<String>,
    pub branch: String,
    pub base_ref: String,
    pub target_commit: Option<String>,
    pub backing: Option<WorkspaceBacking>,
    pub state: WorkspaceInstancePhase,
    pub attempt: u32,
    pub revision: u32,
    pub verified_top: u32,
    pub total_top: u32,
    pub failures: Vec<WorkspaceSubmoduleFailure>,
    pub git: Option<GitStatus>,
    pub error: Option<String>,
    pub error_code: Option<String>,
    pub allow_network: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceCreate {
    pub request_id: String,
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
    pub source_kind: WorkspaceInstanceSourceKind,
    pub repo: Option<RepoSpec>,
    pub local_path: Option<String>,
    pub base_ref: String,
    pub branch: String,
    pub new_branch: bool,
    pub allow_worktree: bool,
    pub allow_network: bool,
    pub force: bool,
    pub attempt: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub names: Option<WorkspaceNames>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceRetry {
    pub request_id: String,
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
    pub repo: Option<RepoSpec>,
    pub allow_network: bool,
    pub attempt: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceCancel {
    pub request_id: String,
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceList {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceBindCheck {
    pub request_id: String,
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
    pub lease_id: String,
    pub ttl_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstanceRemove {
    pub request_id: String,
    pub workspace_id: String,
    pub group_id: String,
    pub bot_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore: Option<bool>,
}
