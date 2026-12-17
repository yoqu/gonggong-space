//! Local control IPC types, discovery file management, and strict current-user permission enforcement.

pub mod auth;
pub mod client;
pub mod server;

use crate::ccswitch::CandidateView;
use crate::logs::{LogLevel, RingLine};
use crate::protocol::{AgentKind, AgentState, ContextUsage, ProvidersCmd, ProvidersResult};
use crate::providers::StoreView;
use crate::status::{ProcessPatch, Status, WorkloadSummary};
use crate::workspace::worktree::CacheEntry;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const CONTROL_PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_LEN: usize = 4 << 20;
pub const DEFAULT_COMPANION_GRACE: Duration = Duration::from_secs(15);
pub const MAX_UPGRADE_LEASE_MS: u64 = 120_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DaemonOrigin {
    DesktopManaged,
    CliRun,
    CliService,
    Unknown,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeMode {
    #[default]
    KeepAlive,
    Companion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ServerPhase {
    Starting,
    Ready,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryFile {
    pub port: u16,
    pub instance_id: String,
    pub protocol: u32,
    pub version: String,
    pub origin: DaemonOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_id: Option<String>,
    pub pid: u32,
    pub started_ms: u64,
    pub secret_hex: String,
}

impl fmt::Debug for DiscoveryFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DiscoveryFile")
            .field("port", &self.port)
            .field("instance_id", &self.instance_id)
            .field("protocol", &self.protocol)
            .field("version", &self.version)
            .field("origin", &self.origin)
            .field("install_id", &self.install_id)
            .field("pid", &self.pid)
            .field("started_ms", &self.started_ms)
            .field("secret_hex", &"[REDACTED]")
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum DiscoveryError {
    #[error("control discovery file not found")]
    NotFound,
    #[error("unsafe control discovery permissions: {0}")]
    PermissionUnsafe(String),
    #[error("invalid control discovery file: {0}")]
    Invalid(String),
    #[error("discovery i/o error: {0}")]
    Io(#[from] std::io::Error),
}

pub fn discovery_path(home: &Path) -> PathBuf {
    home.join("control.json")
}

/// Atomically writes `<home>/control.json` with current-user-only permissions verified from creation onward.
pub fn write_discovery(home: &Path, disc: &DiscoveryFile) -> anyhow::Result<()> {
    std::fs::create_dir_all(home)?;
    let path = discovery_path(home);
    let tmp = home.join(format!(".control.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
    let json = serde_json::to_vec(disc)?;

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true).mode(0o600);
        let mut file = opts.open(&tmp)?;
        // Set private permissions before writing secret; restrict_and_verify also checks uid/mode.
        file.write_all(&json)?;
        file.sync_all()?;
        drop(file);
        verify_private_permissions(&tmp).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            anyhow::anyhow!("{e}")
        })?;
        std::fs::rename(&tmp, &path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        verify_private_permissions(&path).map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(())
    }

    #[cfg(windows)]
    {
        use std::io::Write;
        // Create empty file, apply protected owner-only DACL BEFORE writing secret bytes, then persist atomically.
        {
            let _empty = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        }
        win_acl::set_owner_only_dacl(&tmp).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        verify_private_permissions(&tmp).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            anyhow::anyhow!("{e}")
        })?;
        let mut file = std::fs::OpenOptions::new().write(true).truncate(true).open(&tmp)?;
        file.write_all(&json)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        // Re-apply and verify ACL at final path in case NTFS inherited anything across rename.
        win_acl::set_owner_only_dacl(&path)?;
        verify_private_permissions(&path).map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(())
    }
}

pub fn read_discovery(home: &Path) -> Result<DiscoveryFile, DiscoveryError> {
    let path = discovery_path(home);
    match std::fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(DiscoveryError::PermissionUnsafe("control.json must not be a symlink".into()));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(DiscoveryError::NotFound),
        Err(e) => return Err(DiscoveryError::Io(e)),
    }
    verify_private_permissions(&path)?;
    let bytes = std::fs::read(&path)?;
    serde_json::from_slice(&bytes).map_err(|e| DiscoveryError::Invalid(e.to_string()))
}

pub fn remove_discovery_if_instance(home: &Path, instance_id: &str) {
    let path = discovery_path(home);
    let Ok(meta) = std::fs::symlink_metadata(&path) else { return };
    if meta.file_type().is_symlink() {
        return;
    }
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    let Ok(disc) = serde_json::from_str::<DiscoveryFile>(&text) else { return };
    if disc.instance_id == instance_id {
        let _ = std::fs::remove_file(&path);
    }
}

pub fn verify_private_permissions(path: &Path) -> Result<(), DiscoveryError> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            DiscoveryError::NotFound
        } else {
            DiscoveryError::Io(e)
        }
    })?;
    if meta.file_type().is_symlink() {
        return Err(DiscoveryError::PermissionUnsafe("control.json is a symlink".into()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no preconditions and cannot fail.
        let euid = unsafe { libc::geteuid() };
        if meta.uid() != euid {
            return Err(DiscoveryError::PermissionUnsafe(format!(
                "owner uid {} does not match current euid {euid}",
                meta.uid()
            )));
        }
        let mode = meta.mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(DiscoveryError::PermissionUnsafe(format!("mode {mode:04o} allows group or other access")));
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        win_acl::verify_owner_only_dacl(path).map_err(DiscoveryError::PermissionUnsafe)
    }
}

#[cfg(windows)]
mod win_acl {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER_CLASS: i32 = 1;
    const SE_FILE_OBJECT: i32 = 1;
    const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
    const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
    const PROTECTED_DACL_SECURITY_INFORMATION: u32 = 0x8000_0000;
    const ACL_REVISION: u32 = 2;
    const ACL_SIZE_INFORMATION_CLASS: i32 = 2;
    const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
    const FILE_ALL_ACCESS: u32 = 0x001F_01FF;
    const SE_DACL_PROTECTED: u16 = 0x1000;

    #[repr(C)]
    struct SidAndAttributes {
        sid: *mut c_void,
        attributes: u32,
    }

    #[repr(C)]
    struct TokenUser {
        user: SidAndAttributes,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Acl {
        acl_revision: u8,
        sbz1: u8,
        acl_size: u16,
        ace_count: u16,
        sbz2: u16,
    }

    #[repr(C)]
    #[derive(Default)]
    struct AclSizeInformation {
        ace_count: u32,
        acl_bytes_in_use: u32,
        acl_bytes_free: u32,
    }

    #[repr(C)]
    struct AceHeader {
        ace_type: u8,
        ace_flags: u8,
        ace_size: u16,
    }

    #[repr(C)]
    struct AccessAllowedAce {
        header: AceHeader,
        mask: u32,
        sid_start: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn LocalFree(hmem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(process_handle: *mut c_void, desired_access: u32, token_handle: *mut *mut c_void) -> i32;
        fn GetTokenInformation(
            token_handle: *mut c_void,
            token_information_class: i32,
            token_information: *mut c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn GetLengthSid(psid: *mut c_void) -> u32;
        fn EqualSid(sid1: *mut c_void, sid2: *mut c_void) -> i32;
        fn InitializeAcl(pacl: *mut Acl, acl_length: u32, acl_revision: u32) -> i32;
        fn AddAccessAllowedAce(pacl: *mut Acl, acl_revision: u32, access_mask: u32, psid: *mut c_void) -> i32;
        fn SetNamedSecurityInfoW(
            object_name: *const u16,
            object_type: i32,
            security_info: u32,
            psid_owner: *mut c_void,
            psid_group: *mut c_void,
            pdacl: *mut Acl,
            psacl: *mut Acl,
        ) -> u32;
        fn GetNamedSecurityInfoW(
            object_name: *const u16,
            object_type: i32,
            security_info: u32,
            ppsid_owner: *mut *mut c_void,
            ppsid_group: *mut *mut c_void,
            ppdacl: *mut *mut Acl,
            ppsacl: *mut *mut Acl,
            ppsecurity_descriptor: *mut *mut c_void,
        ) -> u32;
        fn GetSecurityDescriptorControl(
            sd: *mut c_void,
            pcontrol: *mut u16,
            lprevision: *mut u32,
        ) -> i32;
        fn GetAclInformation(
            pacl: *const Acl,
            info: *mut c_void,
            info_len: u32,
            info_class: i32,
        ) -> i32;
        fn GetAce(pacl: *const Acl, ace_index: u32, pace: *mut *mut c_void) -> i32;
    }

    struct LocalGuard(*mut c_void);
    impl Drop for LocalGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { LocalFree(self.0) };
            }
        }
    }

    struct HandleGuard(*mut c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    fn current_user_sid_buf() -> anyhow::Result<Vec<u8>> {
        let mut token = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            anyhow::bail!("OpenProcessToken failed: {}", std::io::Error::last_os_error());
        }
        let _token = HandleGuard(token);
        let mut needed = 0u32;
        unsafe { GetTokenInformation(token, TOKEN_USER_CLASS, std::ptr::null_mut(), 0, &mut needed) };
        if needed == 0 {
            anyhow::bail!("GetTokenInformation sizing failed: {}", std::io::Error::last_os_error());
        }
        let mut buf = vec![0u8; needed as usize];
        if unsafe { GetTokenInformation(token, TOKEN_USER_CLASS, buf.as_mut_ptr().cast(), needed, &mut needed) } == 0 {
            anyhow::bail!("GetTokenInformation failed: {}", std::io::Error::last_os_error());
        }
        let tu = unsafe { &*(buf.as_ptr().cast::<TokenUser>()) };
        let sid_len = unsafe { GetLengthSid(tu.user.sid) } as usize;
        let sid_bytes = unsafe { std::slice::from_raw_parts(tu.user.sid.cast::<u8>(), sid_len) }.to_vec();
        Ok(sid_bytes)
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn set_owner_only_dacl(path: &Path) -> anyhow::Result<()> {
        let mut sid = current_user_sid_buf()?;
        let sid_ptr = sid.as_mut_ptr().cast::<c_void>();
        let sid_len = unsafe { GetLengthSid(sid_ptr) } as usize;
        // ACL header (8) + ACCESS_ALLOWED_ACE_WITHOUT_SID (8) + SID length, rounded up to DWORD alignment.
        let acl_size = (std::mem::size_of::<Acl>() + std::mem::size_of::<AccessAllowedAce>() + sid_len + 3) & !3;
        let mut acl_buf = vec![0u8; acl_size];
        let acl_ptr = acl_buf.as_mut_ptr().cast::<Acl>();
        if unsafe { InitializeAcl(acl_ptr, acl_size as u32, ACL_REVISION) } == 0 {
            anyhow::bail!("InitializeAcl failed: {}", std::io::Error::last_os_error());
        }
        if unsafe { AddAccessAllowedAce(acl_ptr, ACL_REVISION, FILE_ALL_ACCESS, sid_ptr) } == 0 {
            anyhow::bail!("AddAccessAllowedAce failed: {}", std::io::Error::last_os_error());
        }
        let w = wide(path);
        let err = unsafe {
            SetNamedSecurityInfoW(
                w.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                acl_ptr,
                std::ptr::null_mut(),
            )
        };
        if err != 0 {
            anyhow::bail!("SetNamedSecurityInfoW failed with error {err}");
        }
        Ok(())
    }

    pub fn verify_owner_only_dacl(path: &Path) -> Result<(), String> {
        let mut user_sid = current_user_sid_buf().map_err(|e| e.to_string())?;
        let user_sid_ptr = user_sid.as_mut_ptr().cast::<c_void>();
        let w = wide(path);
        let mut owner = std::ptr::null_mut();
        let mut dacl: *mut Acl = std::ptr::null_mut();
        let mut sd = std::ptr::null_mut();
        let err = unsafe {
            GetNamedSecurityInfoW(
                w.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                &mut dacl,
                std::ptr::null_mut(),
                &mut sd,
            )
        };
        let _sd = LocalGuard(sd);
        if err != 0 {
            return Err(format!("GetNamedSecurityInfoW failed with error {err}"));
        }
        if owner.is_null() || unsafe { EqualSid(owner, user_sid_ptr) } == 0 {
            return Err("control.json owner does not match current user".into());
        }
        let mut control = 0u16;
        let mut rev = 0u32;
        if unsafe { GetSecurityDescriptorControl(sd, &mut control, &mut rev) } == 0 {
            return Err("GetSecurityDescriptorControl failed".into());
        }
        if control & SE_DACL_PROTECTED == 0 {
            return Err("control.json DACL is not protected against inheritance".into());
        }
        if dacl.is_null() {
            return Err("control.json has a null DACL (grants everyone access)".into());
        }
        let mut size_info = AclSizeInformation::default();
        if unsafe {
            GetAclInformation(
                dacl,
                std::ptr::addr_of_mut!(size_info).cast(),
                std::mem::size_of::<AclSizeInformation>() as u32,
                ACL_SIZE_INFORMATION_CLASS,
            )
        } == 0
        {
            return Err("GetAclInformation failed".into());
        }
        for i in 0..size_info.ace_count {
            let mut ace_ptr = std::ptr::null_mut();
            if unsafe { GetAce(dacl, i, &mut ace_ptr) } == 0 || ace_ptr.is_null() {
                return Err("GetAce failed".into());
            }
            let header = unsafe { &*(ace_ptr.cast::<AceHeader>()) };
            if header.ace_type != ACCESS_ALLOWED_ACE_TYPE {
                return Err(format!("unexpected ACE type {} in control.json DACL", header.ace_type));
            }
            let ace = unsafe { &*(ace_ptr.cast::<AccessAllowedAce>()) };
            let ace_sid = std::ptr::addr_of!(ace.sid_start).cast::<c_void>().cast_mut();
            if unsafe { EqualSid(ace_sid, user_sid_ptr) } == 0 {
                return Err("control.json DACL grants access to another principal".into());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonState {
    pub phase: ServerPhase,
    pub instance_id: String,
    pub protocol: u32,
    pub version: String,
    pub origin: DaemonOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_id: Option<String>,
    pub runtime_mode: RuntimeMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    pub workload: WorkloadSummary,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ControlRequest {
    Ping,
    GetState,
    SubscribeStatus {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        install_id: Option<String>,
        #[serde(default)]
        claim_controller: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        controller_id: Option<String>,
    },
    ProcessSince {
        run_id: String,
        after: Option<u64>,
        rev: Option<u64>,
    },
    Context {
        group_id: String,
        bot_id: String,
    },
    ReportAgents {
        agents: Vec<AgentState>,
    },
    ReprobeAgent {
        kind: AgentKind,
    },
    ReloadProviders,
    ProvidersCmd {
        cmd: ProvidersCmd,
    },
    CcSwitchPreview,
    CcSwitchApply {
        keys: Vec<String>,
    },
    SetAgentPath {
        kind: AgentKind,
        path: Option<PathBuf>,
    },
    RecentLogs {
        level: LogLevel,
        limit: usize,
        after: Option<u64>,
    },
    InspectRepoCache {
        path: PathBuf,
    },
    GcRepoCache {
        path: PathBuf,
    },
    DeleteRepoCache {
        path: PathBuf,
        seen_unpushed: Vec<String>,
        seen_stashes: bool,
    },
    SetRuntimeMode {
        install_id: String,
        mode: RuntimeMode,
    },
    AcquireUpgradeLease {
        install_id: String,
        ttl_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        controller_id: Option<String>,
        #[serde(default)]
        require_idle: bool,
    },
    CancelUpgradeLease {
        install_id: String,
    },
    PrepareCompanionQuit {
        install_id: String,
    },
    CancelCompanionQuit {
        install_id: String,
    },
    ConfirmCompanionQuit {
        install_id: String,
        instance_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prepare_token: Option<String>,
        force_if_busy: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seen_workload: Option<WorkloadSummary>,
    },
    RequestVersionSwitch {
        install_id: String,
        target_version: String,
    },
    ApproveCandidate {
        install_id: String,
        expected_version: String,
    },
    ShutdownForUnbind {
        allow_external: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        install_id: Option<String>,
        #[serde(default)]
        require_idle: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_instance_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_origin: Option<DaemonOrigin>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ControlResponse {
    Ok,
    Pong,
    State(DaemonState),
    Subscribed {
        seq: u64,
        status: Option<Status>,
        #[serde(default)]
        workload: WorkloadSummary,
    },
    StatusEvent {
        seq: u64,
        status: Status,
        #[serde(default)]
        workload: WorkloadSummary,
    },
    ProcessSince {
        patch: Option<ProcessPatch>,
    },
    Context {
        usage: Option<ContextUsage>,
    },
    RecentLogs {
        lines: Vec<RingLine>,
    },
    ProvidersResult(ProvidersResult),
    CcSwitchPreview {
        candidates: Vec<CandidateView>,
    },
    CcSwitchApply {
        imported: Vec<String>,
        view: Option<StoreView>,
    },
    RepoCacheEntry(CacheEntry),
    PreparedQuit {
        instance_id: String,
        workload: WorkloadSummary,
        #[serde(default)]
        prepare_token: String,
    },
    Error {
        code: ControlErrorCode,
        message: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlErrorCode {
    UnauthorizedOrigin,
    WrongInstance,
    WorkloadChanged,
    InvalidState,
    Failed,
}
