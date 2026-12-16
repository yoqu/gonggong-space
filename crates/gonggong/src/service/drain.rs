//! RFC 6455 close-drain handshake and desktop-bin switching state for lossless desktop sidecar upgrades.

use crate::config::{Config, LastFatal};
use crate::desktop_bin::{self, HandoffTarget};
use crate::protocol::{ServerToDaemon, UpgradeInfo};
use crate::service::{Fatal, Handler, IntakeGate, Outbox};
use crate::tls::Ws;
use crate::upgrade::{CURRENT, Upgrader};
use futures_util::{SinkExt, StreamExt};
use std::path::PathBuf;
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

#[derive(Clone, Default)]
pub struct DesktopSwitch {
    home: Option<PathBuf>,
    requested: Arc<Mutex<Option<String>>>,
    notify: Arc<Notify>,
}

impl DesktopSwitch {
    pub fn disabled() -> Self {
        Self::default()
    }

    pub fn enabled(home: PathBuf) -> Self {
        Self { home: Some(home), requested: Arc::new(Mutex::new(None)), notify: Arc::new(Notify::new()) }
    }

    pub fn is_enabled(&self) -> bool {
        self.home.is_some()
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

    pub fn pending_target(&self, upgrader: Option<&Upgrader>) -> Option<(String, bool)> {
        if !self.is_enabled() {
            return None;
        }
        if let Some(target) = self.requested.lock().unwrap().clone() {
            return Some((target, true));
        }
        upgrader.and_then(Upgrader::peek_desktop_staged).map(|v| (v, false))
    }

    pub fn commit_handoff(
        &self,
        upgrader: Option<&Upgrader>,
        explicit: bool,
        target_version: String,
        protocol_reject: bool,
    ) -> HandoffTarget {
        if explicit {
            self.requested.lock().unwrap().take();
        } else if let Some(u) = upgrader {
            u.take_desktop_staged();
        }
        let handoff = HandoffTarget { target_version, protocol_reject, rejected_version: None };
        if let Some(ref home) = self.home
            && let Err(e) = desktop_bin::write_handoff(home, &handoff)
        {
            tracing::warn!("failed to write desktop-bin handoff: {e:#}");
        }
        handoff
    }

    pub fn on_welcome(&self) -> anyhow::Result<()> {
        let Some(ref home) = self.home else { return Ok(()) };
        if let Err(e) = LastFatal::clear(home) {
            tracing::warn!("cannot clear last-fatal.json after Welcome: {e:#}");
        }
        desktop_bin::commit_verified(home, CURRENT)
    }

    pub async fn try_protocol_upgrade(
        &self,
        _config: &Config,
        upgrader: Option<&Upgrader>,
        info: &UpgradeInfo,
    ) -> Option<HandoffTarget> {
        let home = self.home.as_ref()?;
        let up = upgrader?;
        if !up.is_desktop_bin() {
            return None;
        }
        match up.stage_desktop_protocol_upgrade(info).await {
            Ok(version) => {
                let handoff = HandoffTarget {
                    target_version: version,
                    protocol_reject: true,
                    rejected_version: Some(CURRENT.to_string()),
                };
                if let Err(e) = desktop_bin::write_handoff(home, &handoff) {
                    tracing::error!("cannot write protocol handoff.json: {e:#}");
                    return None;
                }
                Some(handoff)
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
