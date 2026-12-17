//! The daemon as one handle, shared by `gg run` and the desktop app: single-instance lock, `Service` + `Engine`,
//! the revocation wipe (spec §9) and live status.
use crate::bind::machine_info;
use crate::config::Config;
use crate::desktop_bin::HandoffTarget;
use crate::engine::{Engine, EngineConfig};
use crate::hosted::Services;
use crate::local::{CachedCatalog, LocalSettings, save_catalog};
use crate::lock::Lock;
use crate::protocol::{AgentCatalog, AgentKind, AgentState, RejectReason};
use crate::service::drain::{DesktopSwitch, ServiceExit};
use crate::service::{Fatal, IntakeGate, Service};
use crate::status::{Monitor, ProcessPatch, Status, WorkloadSummary};
use crate::tools::ToolKind;
use crate::upgrade::{GithubSource, Upgrader};
use futures_util::StreamExt;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Notify, watch};
use tokio::task::{AbortHandle, JoinHandle};

const IDLE_REAP: Duration = Duration::from_secs(10 * 60);
const CONVERSATION_REAP: Duration = Duration::from_secs(30 * 60);
/// A stopped turn whose agent ignores the cancel this long has its adapter killed, so the run ends.
const CANCEL_GRACE: Duration = Duration::from_secs(5);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
/// Picks up agents installed or paths changed by the CLI while running.
const REDETECT: Duration = Duration::from_secs(60);
const LATEST_CHECK: Duration = Duration::from_secs(6 * 3600);

pub struct Options {
    pub home: PathBuf,
    pub config: Config,
    /// Replaces the ACP adapter command for every agent (debugging / tests).
    pub adapter_cmd: Option<String>,
    /// Replace and re-exec the running executable when the server (or, without a server build, GitHub) offers a newer
    /// build. Only the `gonggong` CLI does this; the desktop app is upgraded as an app bundle.
    pub self_upgrade: bool,
    /// Optional startup barrier released once `ControlServer::attach_daemon` has applied pre-attach shutdown state.
    pub attach_gate: Option<watch::Receiver<bool>>,
    /// Require supervisor candidate approval via IPC before opening business run intake / dialing server WS.
    pub candidate_verify: bool,
    /// Skips host CLI detection, npm latest checks, and background catalog probing (for lifecycle tests).
    pub skip_agent_probe: bool,
}

/// Returns true when host CLI detection and background catalog probing are disabled via `GONGGONG_NO_AGENT_PROBE=1`.
pub fn agent_probe_disabled() -> bool {
    std::env::var_os("GONGGONG_NO_AGENT_PROBE").is_some_and(|v| v == "1")
}

pub struct Stopped {
    pub fatal: Fatal,
    /// What a revocation removed from this machine.
    pub wiped: Vec<PathBuf>,
}

#[derive(Clone)]
pub struct ShutdownHandle(watch::Sender<bool>);

impl ShutdownHandle {
    pub fn request(&self) {
        let _ = self.0.send(true);
    }
}

pub struct Daemon {
    home: PathBuf,
    monitor: Monitor,
    agents: watch::Sender<Vec<AgentState>>,
    engine: Engine,
    bg_aborts: Vec<AbortHandle>,
    task: Mutex<Option<JoinHandle<Option<Stopped>>>>,
    services: Services,
    intake: IntakeGate,
    report_notify: Arc<Notify>,
    shutdown: watch::Sender<bool>,
    exited: watch::Receiver<bool>,
    nap: Arc<Mutex<Option<crate::app_nap::Guard>>>,
    lock: Arc<Mutex<Option<Lock>>>,
    switch: DesktopSwitch,
    version_switch: Arc<Mutex<Option<HandoffTarget>>>,
    candidate_approved: watch::Sender<bool>,
    candidate_failed: Arc<AtomicBool>,
}

impl Daemon {
    /// Takes the machine lock and starts connecting in the background. Must be called inside a tokio runtime.
    pub fn start(opts: Options) -> anyhow::Result<Daemon> {
        let lock = Lock::acquire(&opts.home)?;
        Self::start_with_lock(lock, opts)
    }

    /// Starts the daemon using an already-acquired `daemon.lock` (used by control IPC after `Starting` bind).
    pub fn start_with_lock(lock: Lock, opts: Options) -> anyhow::Result<Daemon> {
        Self::start_impl(lock, opts, false)
    }

    /// Starts a desktop-managed daemon with `DesktopBin` upgrader and lossless version-switch support.
    pub fn start_desktop_with_lock(lock: Lock, opts: Options) -> anyhow::Result<Daemon> {
        Self::start_impl(lock, opts, true)
    }

    fn start_impl(lock: Lock, opts: Options, desktop: bool) -> anyhow::Result<Daemon> {
        let nap = Arc::new(Mutex::new(Some(crate::app_nap::prevent())));
        let lock = Arc::new(Mutex::new(Some(lock)));
        if let Err(e) = crate::providers::Store::migrate_file(&opts.home) {
            tracing::warn!("providers.json migration failed: {e:#}");
        }
        let upgrader = if desktop {
            Upgrader::for_desktop_bin(opts.home.clone(), &opts.config)?
        } else if opts.self_upgrade {
            Upgrader::from_env(opts.home.clone(), &opts.config)?
        } else {
            None
        };
        let switch = if desktop { DesktopSwitch::enabled(opts.home.clone()) } else { DesktopSwitch::disabled() };
        let version_switch = Arc::new(Mutex::new(None));
        let monitor = Monitor::default();
        let skip_probe = opts.skip_agent_probe || agent_probe_disabled();
        let (agents, rx) = watch::channel(if skip_probe { Vec::new() } else { detect(&opts.home)? });
        let engine = Engine::new(EngineConfig {
            home: opts.home.clone(),
            user_home: crate::config::user_home(),
            adapter_cmd: opts.adapter_cmd,
            idle: IDLE_REAP,
            reap: CONVERSATION_REAP,
            cancel_grace: CANCEL_GRACE,
            continuation: Default::default(),
            api: Some(opts.config.clone()),
        });
        engine.watch_agents(agents.clone());
        let services = engine.services();
        let unclean_instance_id = uuid::Uuid::new_v4().to_string();
        // Hold `daemon.lock` before cleaning up any crashed predecessor's hosted services and pre-persist this worker's
        // running marker before accepting any runs, services, or PTY descendants.
        {
            let lock_guard = lock.lock().unwrap();
            if let Some(lock_ref) = lock_guard.as_ref() {
                services.sweep_orphans(lock_ref);
                crate::revoke::UncleanShutdown::register_running_instance(
                    &opts.home,
                    &unclean_instance_id,
                    lock_ref,
                )?;
            }
        }
        let intake = IntakeGate::default();
        if opts.candidate_verify {
            intake.set_candidate_paused(true);
        }
        intake.set_previews_allow(engine.previews());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            engine.terminals().set_intake_gate(intake.clone());
            engine.terminals().set_unclean_instance_id(unclean_instance_id.clone());
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let tunnel = crate::tunnel::run(
            opts.config.clone(),
            engine.previews(),
            opts.home.clone(),
            engine.tunnel_offered(),
            engine.terminals(),
        );
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let tunnel =
            crate::tunnel::run(opts.config.clone(), engine.previews(), opts.home.clone(), engine.tunnel_offered());
        let mut background = vec![
            tokio::spawn(tunnel),
            tokio::spawn(crate::janitor::run_with_store(opts.home.clone(), opts.config.clone(), engine.store())),
        ];
        if !skip_probe {
            background.push(tokio::spawn(redetect(opts.home.clone(), agents.clone())));
            background.push(tokio::spawn(probe_catalogs(opts.home.clone(), engine.clone(), agents.clone())));
            background.push(tokio::spawn(probe_profiles(opts.home.clone(), engine.clone(), agents.clone())));
        }
        if let Some(up) = &upgrader
            && let Some(source) = GithubSource::from_env()
        {
            background.push(tokio::spawn(up.clone().watch_github(source)));
        }
        let bound_token_hash = crate::config::token_hash(&opts.config.token);
        let attach_gate = opts.attach_gate;
        let service = Service {
            config: opts.config,
            machine: machine_info(),
            agents: rx,
            handler: engine.clone(),
            max_backoff: MAX_BACKOFF,
            upgrader,
            monitor: monitor.clone(),
        };
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let (exited_tx, exited_rx) = watch::channel(false);
        let (candidate_approved, mut candidate_approved_rx) = watch::channel(!opts.candidate_verify);
        let candidate_failed = Arc::new(AtomicBool::new(false));
        let candidate_approve_timeout = std::env::var("GONGGONG_CANDIDATE_APPROVE_TIMEOUT_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or(Duration::from_secs(15));
        let report_notify = Arc::new(Notify::new());
        let bg_aborts: Vec<AbortHandle> = background.iter().map(JoinHandle::abort_handle).collect();
        let (home, m, bg_engine) = (opts.home.clone(), monitor.clone(), engine.clone());
        let (task_intake, task_report) = (intake.clone(), report_notify.clone());
        let (task_lock, task_nap) = (lock.clone(), nap.clone());
        let (task_switch, task_version_switch) = (switch.clone(), Arc::clone(&version_switch));
        let task_candidate_failed = Arc::clone(&candidate_failed);
        let candidate_verify = opts.candidate_verify;
        let task_unclean_id = unclean_instance_id;
        let task = tokio::spawn(async move {
            // Complete startup turn-pin sweep, git version probe, and control attach gate BEFORE connecting so live turns
            // and pre-attach unbind/uninstall shutdown requests cannot race.
            let mut boot_shutdown = shutdown_rx.clone();
            let cancelled_at_boot = tokio::select! {
                biased;
                _ = async {
                    while !*boot_shutdown.borrow_and_update() {
                        if boot_shutdown.changed().await.is_err() {
                            std::future::pending::<()>().await;
                        }
                    }
                } => true,
                _ = async {
                    crate::janitor::sweep_all_turn_pins(&home).await;
                    let _ = crate::git::supports_worktree().await;
                    if let Some(mut gate) = attach_gate {
                        let _ = gate.wait_for(|ready| *ready).await;
                    }
                } => false,
            };
            let cancelled_at_boot = cancelled_at_boot || *boot_shutdown.borrow();
            let exit = if cancelled_at_boot {
                ServiceExit::Shutdown
            } else if candidate_verify && !*candidate_approved_rx.borrow_and_update() {
                let approved = tokio::select! {
                    biased;
                    _ = async {
                        while !*boot_shutdown.borrow_and_update() {
                            if boot_shutdown.changed().await.is_err() {
                                std::future::pending::<()>().await;
                            }
                        }
                    } => None,
                    res = tokio::time::timeout(candidate_approve_timeout, candidate_approved_rx.wait_for(|ok| *ok)) => {
                        Some(res.is_ok())
                    }
                };
                match approved {
                    None => ServiceExit::Shutdown,
                    Some(false) => ServiceExit::CandidateVerifyFailed,
                    Some(true) => {
                        service.run_with_desktop_controls(shutdown_rx, task_intake, task_report, task_switch).await
                    }
                }
            } else {
                service.run_with_desktop_controls(shutdown_rx, task_intake, task_report, task_switch).await
            };
            background.iter().for_each(JoinHandle::abort);
            // Stop active runs, PTYs, previews, tracked tasks and hosted services before releasing daemon.lock.
            let clean_shutdown = bg_engine.shutdown().await;
            if !clean_shutdown {
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                let lingering = bg_engine.terminals().lingering_sids();
                #[cfg(not(any(target_os = "macos", target_os = "linux")))]
                let lingering = Vec::new();
                if let Err(e) = crate::revoke::UncleanShutdown::record_unclean_instance(&home, &task_unclean_id, lingering)
                {
                    tracing::error!("cannot persist unclean-shutdown.json: {e:#}");
                    crate::revoke::UncleanShutdown::poison(&home);
                    // Fail closed only when no persisted protection (pre-registered marker or poison) remains on disk.
                    if crate::revoke::UncleanShutdown::is_settled_readonly(&home) {
                        std::mem::forget(task_lock.lock().unwrap().take());
                    }
                }
            } else if let Some(ref lock_ref) = *task_lock.lock().unwrap() {
                crate::revoke::UncleanShutdown::complete_clean_instance(&home, &task_unclean_id, lock_ref);
            }
            // Release daemon.lock and App Nap guard BEFORE acquiring bind.lock inside revocation/fatal persistence,
            // preserving the global `bind.lock -> daemon.lock` acquisition order.
            *task_lock.lock().unwrap() = None;
            *task_nap.lock().unwrap() = None;
            let result = match exit {
                ServiceExit::Shutdown => None,
                ServiceExit::CandidateVerifyFailed => {
                    task_candidate_failed.store(true, Ordering::Release);
                    None
                }
                ServiceExit::VersionSwitch(handoff) => {
                    *task_version_switch.lock().unwrap() = Some(handoff);
                    None
                }
                ServiceExit::Fatal(fatal) => {
                    let Fatal::Rejected { reason, message, server } = &fatal;
                    let wiped = if *reason == RejectReason::Revoked {
                        crate::revoke::finalize_revocation(
                            &home,
                            &bound_token_hash,
                            clean_shutdown,
                            message,
                            server,
                            crate::upgrade::CURRENT,
                            now_ms(),
                        )
                    } else {
                        let record = crate::config::LastFatal {
                            reason: *reason,
                            message: message.clone(),
                            server: server.clone(),
                            version: crate::upgrade::CURRENT.into(),
                            at_ms: now_ms(),
                            wiped: vec![],
                        };
                        crate::revoke::record_fatal_if_current(&home, &bound_token_hash, &record);
                        vec![]
                    };
                    m.rejected(*reason, message.clone(), &wiped);
                    Some(Stopped { fatal, wiped })
                }
            };
            let _ = exited_tx.send(true);
            result
        });
        Ok(Daemon {
            home: opts.home,
            monitor,
            agents,
            engine,
            bg_aborts,
            task: Mutex::new(Some(task)),
            services,
            intake,
            report_notify,
            shutdown: shutdown_tx,
            exited: exited_rx,
            nap,
            lock,
            switch,
            version_switch,
            candidate_approved,
            candidate_failed,
        })
    }

    pub fn approve_candidate(&self) {
        let _ = self.candidate_approved.send(true);
    }

    pub fn candidate_verification_failed(&self) -> bool {
        self.candidate_failed.load(Ordering::Acquire)
    }

    pub fn request_version_switch(&self, target_version: String) -> Result<(), String> {
        self.switch.request(target_version)
    }

    pub fn version_switch(&self) -> Option<HandoffTarget> {
        self.version_switch.lock().unwrap().clone()
    }

    pub fn subscribe_exit(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

    pub fn intake_gate(&self) -> IntakeGate {
        self.intake.clone()
    }

    pub fn engine_workload_summary(&self) -> WorkloadSummary {
        self.engine.workload_summary()
    }

    pub fn workload_summary(&self) -> WorkloadSummary {
        let mut w = self.engine.workload_summary();
        self.intake.add_pending_counts(&mut w);
        w
    }

    pub async fn reload_providers(&self) {
        crate::providers::load_overlay(&self.home);
        republish(&self.home, &self.agents).await;
        self.engine.profile_probes().notify_one();
        self.report_notify.notify_one();
    }

    pub fn ccswitch_preview(&self) -> Result<Vec<crate::ccswitch::CandidateView>, String> {
        self.engine.manage().ccswitch_preview_sync().map_err(|e| format!("{e:#}"))
    }

    pub async fn run_providers_cmd(&self, cmd: crate::protocol::ProvidersCmd) -> crate::protocol::ProvidersResult {
        let m = self.engine.manage();
        let changes = matches!(
            cmd.action,
            crate::protocol::ProvidersAction::Save
                | crate::protocol::ProvidersAction::Remove
                | crate::protocol::ProvidersAction::Use
                | crate::protocol::ProvidersAction::ImportLink
        );
        let res = m.run_providers_async(cmd).await;
        if res.ok && changes {
            self.reload_providers().await;
        }
        res
    }

    pub fn ccswitch_apply_local(&self, keys: Vec<String>) -> Result<(Vec<String>, crate::providers::StoreView), String> {
        self.engine.manage().ccswitch_apply_sync(keys, false).map_err(|e| format!("{e:#}"))
    }

    pub async fn set_agent_path(&self, kind: AgentKind, path: Option<PathBuf>) -> Result<(), String> {
        let home = self.home.clone();
        let res = tokio::task::spawn_blocking(move || {
            if let Some(p) = &path
                && !p.is_file()
            {
                return Err(crate::t!("找不到 {path}", path = p.display()).to_string());
            }
            crate::local::LocalStore::open(home)
                .and_then(|store| {
                    store.update(|s| {
                        s.agents.entry(kind).or_default().path = path.map(|p| p.to_string_lossy().into_owned())
                    })
                })
                .map(drop)
                .map_err(|e| format!("{e:#}"))
        })
        .await
        .map_err(|e| e.to_string())?;
        if res.is_ok() {
            self.reload_providers().await;
            self.reprobe(kind);
        }
        res
    }

    pub fn shutdown_handle(&self) -> ShutdownHandle {
        ShutdownHandle(self.shutdown.clone())
    }

    pub fn status(&self) -> Status {
        self.monitor.snapshot()
    }

    pub fn process_since(&self, run_id: &str, after: Option<u64>, rev: Option<u64>) -> Option<ProcessPatch> {
        self.monitor.process_since(run_id, after, rev)
    }

    pub fn subscribe(&self) -> watch::Receiver<Status> {
        self.monitor.subscribe()
    }

    pub fn context(&self, group_id: &str, bot_id: &str) -> Option<crate::protocol::ContextUsage> {
        self.monitor.context(group_id, bot_id)
    }

    /// A fresh local detection (the desktop's 重新检测, a changed path); reported to the server if it differs.
    pub fn set_agents(&self, agents: Vec<AgentState>) {
        publish_agents(&self.agents, agents);
    }

    pub fn engine(&self) -> Engine {
        self.engine.clone()
    }

    /// Re-probes `kind`'s model catalog in the background (e.g. after desktop interactive login succeeds).
    pub fn reprobe(&self, kind: AgentKind) {
        let engine = self.engine.clone();
        tokio::spawn(async move {
            if let Err(e) = engine.reprobe(kind).await {
                tracing::warn!("reprobe of {kind:?} failed: {e:#}");
            }
        });
    }

    /// Runs until the server rejects this machine for good.
    pub async fn wait(self) -> Stopped {
        self.wait_for_exit().await.expect("daemon exited cleanly via shutdown without wait_for_exit")
    }

    /// Runs until either a fatal rejection (`Some`) or a clean shutdown (`None`), releasing `daemon.lock` on return.
    pub async fn wait_for_exit(self) -> Option<Stopped> {
        self.wait_shared().await
    }

    /// Waits on the daemon task when held behind an `Arc` (releasing `daemon.lock` as soon as the task exits).
    pub async fn wait_shared(&self) -> Option<Stopped> {
        let handle = self.task.lock().unwrap().take();
        let res = match handle {
            Some(mut h) => (&mut h).await,
            None => return None,
        };
        self.bg_aborts.iter().for_each(AbortHandle::abort);
        match res {
            Ok(stopped) => stopped,
            Err(e) => std::panic::resume_unwind(e.into_panic()),
        }
    }

    /// Hosted services, for stopping them before the process exits.
    pub fn services(&self) -> Services {
        self.services.clone()
    }

    /// Disconnects, ends hosted services and releases the machine lock.
    pub fn stop(self) {
        self.services.kill_now();
        self.bg_aborts.iter().for_each(AbortHandle::abort);
        if let Some(h) = self.task.lock().unwrap().take() {
            h.abort();
        }
        *self.lock.lock().unwrap() = None;
        *self.nap.lock().unwrap() = None;
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// Publishes `agents` when they differ from the last detection; true if they did.
pub fn publish_agents(tx: &watch::Sender<Vec<AgentState>>, agents: Vec<AgentState>) -> bool {
    tx.send_if_modified(|current| {
        let changed = *current != agents;
        if changed {
            *current = agents;
        }
        changed
    })
}

async fn redetect(home: PathBuf, tx: watch::Sender<Vec<AgentState>>) {
    let mut tick = tokio::time::interval(REDETECT);
    tick.tick().await;
    // The latest versions reported as `AgentState.latest`, refreshed from the mirror now and then.
    let mut checked: Option<std::time::Instant> = None;
    loop {
        tick.tick().await;
        if checked.is_none_or(|at| at.elapsed() >= LATEST_CHECK) {
            checked = Some(std::time::Instant::now());
            for kind in [ToolKind::Claude, ToolKind::Codex] {
                if let Err(e) = crate::tools::latest(&home, kind, false).await {
                    tracing::warn!("{} latest version check failed: {e:#}", kind.label());
                }
            }
        }
        republish(&home, &tx).await;
    }
}

fn detect(home: &Path) -> anyhow::Result<Vec<AgentState>> {
    Ok(crate::agents::detect(home, &LocalSettings::load(home)?))
}

async fn republish(home: &Path, tx: &watch::Sender<Vec<AgentState>>) {
    let home = home.to_path_buf();
    match tokio::task::spawn_blocking(move || detect(&home)).await {
        Ok(Ok(agents)) => {
            publish_agents(tx, agents);
        }
        Ok(Err(e)) => tracing::warn!("agent detection skipped: {e:#}"),
        Err(e) => tracing::warn!("agent detection failed: {e}"),
    }
}

/// Probes each detected agent without a catalog for its builds (once per build and daemon process once it succeeds,
/// again every PROBE_RETRY while it fails, e.g. until the agent is logged in), then publishes the detection again so
/// the server gets the catalog.
async fn probe_catalogs(home: PathBuf, engine: Engine, tx: watch::Sender<Vec<AgentState>>) {
    let mut rx = tx.subscribe();
    let mut done = HashSet::new();
    loop {
        let missing: Vec<_> = rx
            .borrow_and_update()
            .iter()
            .filter(|a| a.available && a.catalog.is_none())
            .map(|a| (a.kind, crate::agents::catalog_key(a.kind, a.version.as_deref())))
            .filter(|k| !done.contains(k))
            .collect();
        // Checked again on each retry: probing resumes once the agent is logged in.
        let (out, missing): (Vec<_>, Vec<_>) = missing.into_iter().partition(|(kind, _)| {
            crate::agents::logged_out(*kind, &crate::config::user_home(), &|n| std::env::var(n).ok())
        });
        let mut failed = !out.is_empty();
        let mut probed = std::pin::pin!(probe_each(missing, |kind| engine.probe(kind)));
        while let Some((kind, key, result)) = probed.next().await {
            match result {
                Ok(catalog) => {
                    done.insert((kind, key.clone()));
                    if let Err(e) = save_catalog(&home, kind, CachedCatalog { key, catalog }) {
                        tracing::warn!("saving the {kind:?} catalog failed: {e:#}");
                    }
                    republish(&home, &tx).await;
                }
                Err(e) => {
                    failed = true;
                    tracing::warn!("probing {kind:?} failed: {e:#}");
                }
            }
        }
        let retry = async {
            match failed {
                true => tokio::time::sleep(PROBE_RETRY).await,
                false => std::future::pending().await,
            }
        };
        tokio::select! {
            changed = rx.changed() => if changed.is_err() { return },
            () = retry => {}
        }
    }
}

/// Agents probed at once: each probe starts an adapter process.
const PROBE_PARALLEL: usize = 4;

/// Probes `missing` a few at a time, each yielded as it finishes: one agent that hangs until the probe timeout must
/// not hold back the others' catalogs.
fn probe_each<F, Fut>(
    missing: Vec<(AgentKind, String)>,
    probe: F,
) -> impl futures_util::Stream<Item = (AgentKind, String, anyhow::Result<AgentCatalog>)>
where
    F: Fn(AgentKind) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<AgentCatalog>>,
{
    futures_util::stream::iter(missing)
        .map(move |(kind, key)| {
            let probe = probe(kind);
            async move { (kind, key, probe.await) }
        })
        .buffer_unordered(PROBE_PARALLEL)
}

/// Probes each local Claude profile (a provider's own `CLAUDE_CONFIG_DIR`) without a catalog for the detected Claude
/// build and its settings: its login may offer other models than the official one. Woken when Claude is detected again
/// and when providers change or a catalog is asked for; a failed probe is retried after PROBE_RETRY.
async fn probe_profiles(home: PathBuf, engine: Engine, tx: watch::Sender<Vec<AgentState>>) {
    let (mut rx, wanted) = (tx.subscribe(), engine.profile_probes());
    // Failed probes wait for the retry instead of running again on every catalog asked for.
    let (mut failed, mut retry_at) = (HashSet::new(), None::<tokio::time::Instant>);
    loop {
        let claude = rx.borrow_and_update().iter().find(|a| a.kind == AgentKind::Claude && a.available).cloned();
        let pending = match &claude {
            Some(c) => {
                let (home, version) = (home.clone(), c.version.clone());
                tokio::task::spawn_blocking(move || crate::agents::unprobed_profiles(&home, version.as_deref()))
                    .await
                    .map_err(anyhow::Error::from)
                    .and_then(|r| r)
                    .unwrap_or_else(|e| {
                        tracing::warn!("listing Claude profiles failed: {e:#}");
                        vec![]
                    })
            }
            None => vec![],
        };
        let pending = pending.into_iter().filter_map(|(s, key)| Some((s.provider()?.0.id.clone(), key, s)));
        let pending: Vec<_> = pending.filter(|(id, k, _)| !failed.contains(&(id.clone(), k.clone()))).collect();
        for (id, key, selection) in pending {
            match engine.probe_with(AgentKind::Claude, &selection).await {
                Ok(catalog) => {
                    if let Err(e) = crate::local::save_profile_catalog(&home, &id, CachedCatalog { key, catalog }) {
                        tracing::warn!("saving the catalog of Claude profile {id} failed: {e:#}");
                    }
                    republish(&home, &tx).await;
                }
                Err(e) => {
                    failed.insert((id.clone(), key));
                    retry_at.get_or_insert_with(|| tokio::time::Instant::now() + PROBE_RETRY);
                    tracing::warn!("probing Claude profile {id} failed: {e:#}");
                }
            }
        }
        let retry = async {
            match retry_at {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            changed = rx.changed() => if changed.is_err() { return },
            () = wanted.notified() => {}
            () = retry => (failed, retry_at) = (HashSet::new(), None),
        }
    }
}

const PROBE_RETRY: Duration = Duration::from_secs(5 * 60);

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_slow_probe_does_not_hold_back_the_others() {
        let missing = vec![(AgentKind::Codebuddy, "c".to_string()), (AgentKind::Antigravity, "a".to_string())];
        let start = tokio::time::Instant::now();
        let probe = |kind| async move {
            let wait = if kind == AgentKind::Codebuddy { 90 } else { 2 };
            tokio::time::sleep(Duration::from_secs(wait)).await;
            Ok::<_, anyhow::Error>(AgentCatalog::default())
        };
        let mut done = probe_each(missing, probe);
        let (kind, key, _) = done.next().await.unwrap();
        assert_eq!((kind, key.as_str()), (AgentKind::Antigravity, "a"));
        assert_eq!(start.elapsed(), Duration::from_secs(2));
        assert_eq!(done.next().await.unwrap().0, AgentKind::Codebuddy);
        assert!(done.next().await.is_none());
    }
}
