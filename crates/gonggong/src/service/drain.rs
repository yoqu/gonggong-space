//! RFC 6455 close-drain handshake and desktop-bin switching state for lossless desktop sidecar upgrades.

use crate::config::LastFatal;
use crate::desktop_bin::{self, HandoffTarget};
use crate::protocol::{ServerToDaemon, UpgradeInfo};
use crate::service::{Fatal, Handler, IntakeGate, Outbox};
use crate::tls::Ws;
use crate::upgrade::{CURRENT, Upgrader};
use futures_util::{SinkExt, StreamExt};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::Message;

pub enum DrainResult {
    /// Clean idle WS close echoed with zero pending/active work; safe to exit and switch binary.
    ReadyToSwitch,
    /// Work arrived or link failed before clean idle close; reconnect on the current binary.
    AbortAndReconnect,
}

#[derive(Debug)]
pub enum ServiceExit {
    Fatal(Fatal),
    Shutdown,
    VersionSwitch(HandoffTarget),
    CandidateVerifyFailed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PendingSwitchKind {
    Explicit,
    StagedOffer,
    ProtocolReject { rejected_version: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingSwitch {
    pub target_version: String,
    pub kind: PendingSwitchKind,
}

impl PendingSwitch {
    pub fn is_protocol_reject(&self) -> bool {
        matches!(self.kind, PendingSwitchKind::ProtocolReject { .. })
    }
}

#[derive(Clone)]
pub(super) struct StagedProtocol {
    pub(super) target_version: String,
    pub(super) rejected_version: String,
    pub(super) fallback_fatal: Fatal,
}

#[derive(Debug)]
pub enum WelcomeError {
    CommitVerified(anyhow::Error),
    ClearRequeue(anyhow::Error),
}

#[derive(Clone, Default)]
pub struct DesktopSwitch {
    home: Option<PathBuf>,
    requested: Arc<Mutex<Option<String>>>,
    pub(super) protocol_staged: Arc<Mutex<Option<StagedProtocol>>>,
    welcomed: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl DesktopSwitch {
    pub fn disabled() -> Self {
        Self::default()
    }

    pub fn enabled(home: PathBuf) -> Self {
        Self {
            home: Some(home),
            requested: Arc::new(Mutex::new(None)),
            protocol_staged: Arc::new(Mutex::new(None)),
            welcomed: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn hello_requeue_runs(&self) -> anyhow::Result<Vec<String>> {
        let Some(ref home) = self.home else {
            return Ok(Vec::new());
        };
        if self.welcomed.load(Ordering::Acquire) {
            return Ok(Vec::new());
        }
        desktop_bin::load_requeue_runs(home)
    }

    pub fn is_enabled(&self) -> bool {
        self.home.is_some()
    }

    pub fn has_protocol_staged(&self) -> bool {
        self.protocol_staged.lock().unwrap().is_some()
    }

    pub fn notify(&self) -> &Notify {
        &self.notify
    }

    pub fn request(&self, target_version: String) -> Result<(), String> {
        let Some(ref home) = self.home else {
            return Err("version switching is only available in desktop-managed mode".into());
        };
        if desktop_bin::is_version_disallowed(home, &target_version).map_err(|e| format!("{e:#}"))? {
            return Err(format!("target desktop binary {target_version} is refused or protocol-rejected"));
        }
        let path = desktop_bin::checked_bin_path(home, &target_version).map_err(|e| format!("{e:#}"))?;
        if !path.is_file() || desktop_bin::is_stub_binary(&path) {
            return Err(format!("target desktop binary {target_version} is missing or stub at {}", path.display()));
        }
        *self.requested.lock().unwrap() = Some(target_version);
        self.notify.notify_waiters();
        Ok(())
    }

    pub fn pending_target(&self, upgrader: Option<&Upgrader>) -> Option<PendingSwitch> {
        if !self.is_enabled() {
            return None;
        }
        if let Some(staged) = self.protocol_staged.lock().unwrap().clone() {
            return Some(PendingSwitch {
                target_version: staged.target_version,
                kind: PendingSwitchKind::ProtocolReject { rejected_version: staged.rejected_version },
            });
        }
        if let Some(target_version) = self.requested.lock().unwrap().clone() {
            return Some(PendingSwitch { target_version, kind: PendingSwitchKind::Explicit });
        }
        upgrader
            .and_then(Upgrader::peek_desktop_staged)
            .map(|target_version| PendingSwitch { target_version, kind: PendingSwitchKind::StagedOffer })
    }

    pub fn take_protocol_fallback_fatal(&self) -> Option<Fatal> {
        self.protocol_staged.lock().unwrap().take().map(|s| s.fallback_fatal)
    }

    /// Writes `requeue-runs.json` (if any) and `handoff.json` BEFORE clearing staged state; caller must invoke only
    /// after `IntakeGate` commit succeeds.
    pub fn commit_handoff(
        &self,
        upgrader: Option<&Upgrader>,
        pending: PendingSwitch,
        requeue_run_ids: &[String],
    ) -> anyhow::Result<HandoffTarget> {
        let (protocol_reject, rejected_version) = match &pending.kind {
            PendingSwitchKind::ProtocolReject { rejected_version } => (true, Some(rejected_version.clone())),
            PendingSwitchKind::Explicit | PendingSwitchKind::StagedOffer => (false, None),
        };
        let handoff = HandoffTarget { target_version: pending.target_version, protocol_reject, rejected_version };
        if let Some(ref home) = self.home {
            desktop_bin::write_handoff_with_requeue(home, &handoff, requeue_run_ids)?;
        }
        match pending.kind {
            PendingSwitchKind::ProtocolReject { .. } => {
                self.protocol_staged.lock().unwrap().take();
            }
            PendingSwitchKind::Explicit => {
                self.requested.lock().unwrap().take();
            }
            PendingSwitchKind::StagedOffer => {
                if let Some(u) = upgrader {
                    u.take_desktop_staged();
                }
            }
        }
        Ok(handoff)
    }

    pub fn on_welcome(&self, is_candidate: bool) -> std::result::Result<(), WelcomeError> {
        let Some(ref home) = self.home else { return Ok(()) };
        if let Err(e) = LastFatal::clear(home) {
            tracing::warn!("cannot clear last-fatal.json after Welcome: {e:#}");
        }
        if let Err(e) = desktop_bin::commit_verified(home, CURRENT) {
            if is_candidate {
                return Err(WelcomeError::CommitVerified(e));
            }
            tracing::warn!("cannot commit desktop-bin verified state after Welcome: {e:#}");
        }
        desktop_bin::clear_requeue_runs(home).map_err(WelcomeError::ClearRequeue)?;
        self.welcomed.store(true, Ordering::Release);
        Ok(())
    }

    /// Downloads & verifies a protocol-rejected upgrade binary without writing `handoff.json`; commit is gated by
    /// `IntakeGate::try_commit_protocol_switch` so concurrent upgrade leases / quit tokens remain atomic.
    pub async fn stage_protocol_upgrade(
        &self,
        upgrader: Option<&Upgrader>,
        info: &UpgradeInfo,
        fallback_fatal: Fatal,
    ) -> Option<String> {
        self.home.as_ref()?;
        let up = upgrader?;
        if !up.is_desktop_bin() {
            return None;
        }
        match up.stage_desktop_protocol_upgrade(info).await {
            Ok(version) => {
                *self.protocol_staged.lock().unwrap() = Some(StagedProtocol {
                    target_version: version.clone(),
                    rejected_version: CURRENT.to_string(),
                    fallback_fatal,
                });
                self.notify.notify_waiters();
                Some(version)
            }
            Err(e) => {
                tracing::error!(version = info.version, "desktop-bin protocol upgrade failed: {e}");
                None
            }
        }
    }
}

/// Sends WebSocket `Close` and reads remaining server frames until `Message::Close` echoes or timeout elapses.
/// If any work message arrives before the peer's close echoes, it is handled normally and the switch aborts!
pub async fn close_drain<H: Handler>(
    ws: &mut Ws,
    handler: &H,
    outbox: &Outbox,
    intake: &IntakeGate,
    timeout: Duration,
) -> DrainResult {
    if !matches!(tokio::time::timeout(timeout, ws.send(Message::Close(None))).await, Ok(Ok(()))) {
        return DrainResult::AbortAndReconnect;
    }
    let deadline = tokio::time::Instant::now() + timeout;
    let mut saw_work = false;
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return DrainResult::AbortAndReconnect;
        }
        match tokio::time::timeout(deadline - now, ws.next()).await {
            Ok(Some(Ok(Message::Text(t)))) => {
                if let Ok(msg) = serde_json::from_str::<ServerToDaemon>(&t) {
                    saw_work = true;
                    intake.dispatch_or_defer(msg, |m| handler.handle(m, outbox));
                }
            }
            Ok(Some(Ok(Message::Close(_)))) => {
                if saw_work
                    || intake.has_pending()
                    || intake.is_paused()
                    || intake.is_shutting_down()
                    || !handler.is_completely_idle()
                {
                    return DrainResult::AbortAndReconnect;
                }
                return DrainResult::ReadyToSwitch;
            }
            Ok(Some(Ok(_))) => {}
            Ok(Some(Err(_))) | Ok(None) | Err(_) => return DrainResult::AbortAndReconnect,
        }
    }
}
