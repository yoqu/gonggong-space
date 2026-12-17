use crate::protocol::{
    TERMINAL_IDLE_MS, TERMINAL_MAX_BUFFERED_BYTES, TERMINAL_MAX_PER_MACHINE, TERMINAL_REPLAY_BYTES,
    TERMINAL_REPLAY_CHUNKS, TerminalClientControl, TerminalEndReason, TerminalHead, TerminalLive, TerminalOpen,
    TerminalOpenAction, TerminalStatus,
};
use crate::workspace;
use hyper::body::Bytes;
use portable_pty::{CommandBuilder, ExitStatus, MasterPty, PtySize, native_pty_system};
use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak, mpsc as sync_mpsc};
use std::time::Duration;
use thiserror::Error;
use tokio::sync::{Mutex as AsyncMutex, mpsc};

const CHUNK_SIZE: usize = 16 * 1024;
/// Keystrokes waiting for the PTY; beyond it input is refused instead of waiting on a program that does not read.
const INPUT_QUEUE: usize = TERMINAL_MAX_BUFFERED_BYTES / CHUNK_SIZE / 4;
const OUTPUT_QUEUE: usize = TERMINAL_MAX_BUFFERED_BYTES / CHUNK_SIZE;
/// Ended sessions kept so a late attach still learns how the shell ended.
const ENDED_KEPT: usize = 16;
const POLL_MS: i32 = 100;

#[derive(Debug, Error)]
pub enum TerminalError {
    #[error("terminal_not_found")]
    NotFound,
    #[error("terminal_exists")]
    AlreadyExists,
    #[error("terminal_limit")]
    SessionLimit,
    #[error("invalid_replay_cursor")]
    InvalidCursor,
    #[error("terminal_not_running")]
    NotRunning,
    #[error("terminal_input_backlog")]
    InputBacklog,
    #[error("workspace_not_found")]
    WorkspaceUnavailable,
    #[error("invalid_terminal_size")]
    InvalidSize,
    #[error("terminal_spawn_failed: {0}")]
    Spawn(String),
    #[error("terminal_io: {0}")]
    Io(String),
    #[error("terminal_unavailable")]
    ShuttingDown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalOutput {
    pub seq: u64,
    pub data: Bytes,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalEvent {
    Output(TerminalOutput),
    Exit { next: u64, exit_code: Option<i32>, reason: TerminalEndReason },
}

/// A viewer of one session. Its events end without an `Exit` when it fell too far behind: it reattaches from its
/// last sequence instead of holding up the shell or the other viewers.
pub struct TerminalAttachment {
    pub head: TerminalHead,
    pub replay: Vec<TerminalOutput>,
    pub events: mpsc::Receiver<TerminalEvent>,
    subscription: Option<Subscription>,
}

impl Drop for TerminalAttachment {
    fn drop(&mut self) {
        if let Some(subscription) = self.subscription.take() {
            subscription.state.lock().unwrap().subscribers.remove(&subscription.id);
        }
    }
}

struct Subscription {
    id: u64,
    state: Arc<Mutex<State>>,
}

type Sessions = Arc<Mutex<HashMap<String, Arc<Session>>>>;

type PostSpawnHook = Box<dyn FnOnce(u32) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> + Send>;

#[derive(Default)]
struct Lifecycle {
    closed: bool,
    creating: usize,
}

struct CreateFlightGuard {
    lifecycle: Arc<Mutex<Lifecycle>>,
    notify: Arc<tokio::sync::Notify>,
    armed: bool,
}

impl CreateFlightGuard {
    fn disarm_locked(&mut self, lc: &mut Lifecycle) {
        if self.armed {
            self.armed = false;
            lc.creating -= 1;
        }
    }
}

impl Drop for CreateFlightGuard {
    fn drop(&mut self) {
        if self.armed {
            {
                let mut lc = self.lifecycle.lock().unwrap();
                lc.creating -= 1;
            }
            self.notify.notify_waiters();
        }
    }
}

#[derive(Clone)]
pub struct TerminalManager {
    home: PathBuf,
    sessions: Sessions,
    open_lock: Arc<AsyncMutex<()>>,
    lifecycle: Arc<Mutex<Lifecycle>>,
    creating_done: Arc<tokio::sync::Notify>,
    intake: Arc<Mutex<Option<crate::service::IntakeGate>>>,
    unclean_instance_id: Arc<Mutex<Option<String>>>,
    lingering_sids: Arc<Mutex<Vec<u32>>>,
    post_spawn_hook: Arc<Mutex<Option<PostSpawnHook>>>,
    _reaper: Arc<Reaper>,
}

impl TerminalManager {
    pub fn new(home: PathBuf) -> Self {
        Self::with_idle_timeout(home, Duration::from_millis(TERMINAL_IDLE_MS))
    }

    pub fn with_idle_timeout(home: PathBuf, idle: Duration) -> Self {
        let sessions = Sessions::default();
        let reaper = Reaper(tokio::spawn(reap_idle(Arc::downgrade(&sessions), idle)));
        Self {
            home,
            sessions,
            open_lock: Arc::default(),
            lifecycle: Arc::default(),
            creating_done: Arc::new(tokio::sync::Notify::new()),
            intake: Arc::default(),
            unclean_instance_id: Arc::default(),
            lingering_sids: Arc::default(),
            post_spawn_hook: Arc::default(),
            _reaper: Arc::new(reaper),
        }
    }

    pub fn set_intake_gate(&self, gate: crate::service::IntakeGate) {
        *self.intake.lock().unwrap() = Some(gate);
    }

    pub fn set_unclean_instance_id(&self, instance_id: String) {
        *self.unclean_instance_id.lock().unwrap() = Some(instance_id);
    }

    pub fn close(&self) {
        self.lifecycle.lock().unwrap().closed = true;
    }

    /// Counts in-flight PTY creations plus running sessions under `lifecycle -> sessions`.
    pub fn active_count(&self) -> usize {
        let lc = self.lifecycle.lock().unwrap();
        let running = self.sessions.lock().unwrap().values().filter(|s| s.running()).count();
        lc.creating + running
    }

    pub fn lingering_sids(&self) -> Vec<u32> {
        self.lingering_sids.lock().unwrap().clone()
    }

    #[doc(hidden)]
    pub fn set_post_spawn_hook<F, Fut>(&self, f: F)
    where
        F: FnOnce(u32) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        *self.post_spawn_hook.lock().unwrap() = Some(Box::new(move |pid| Box::pin(f(pid))));
    }

    fn begin_create(&self) -> Result<CreateFlightGuard, TerminalError> {
        let gate = self.intake.lock().unwrap().clone();
        let enter = || {
            let mut lc = self.lifecycle.lock().unwrap();
            if lc.closed {
                return Err(TerminalError::ShuttingDown);
            }
            lc.creating += 1;
            Ok(CreateFlightGuard {
                lifecycle: Arc::clone(&self.lifecycle),
                notify: Arc::clone(&self.creating_done),
                armed: true,
            })
        };
        match gate {
            Some(g) => g.try_begin_live_work(|| TerminalError::ShuttingDown, enter),
            None => enter(),
        }
    }

    /// Dropping the returned attachment only disconnects its web stream. An `after` older than the retained output
    /// resumes from the oldest retained chunk: the viewer sees the gap and redraws.
    pub async fn open(&self, open: TerminalOpen) -> Result<TerminalAttachment, TerminalError> {
        validate_size(open.cols, open.rows)?;
        match open.action {
            TerminalOpenAction::Create => {
                let mut flight = self.begin_create()?;
                let _guard = self.open_lock.lock().await;
                if self.lifecycle.lock().unwrap().closed {
                    return Err(TerminalError::ShuttingDown);
                }
                if open.after != 0 {
                    return Err(TerminalError::InvalidCursor);
                }
                {
                    let mut sessions = self.sessions.lock().unwrap();
                    if sessions.contains_key(&open.session_id) {
                        return Err(TerminalError::AlreadyExists);
                    }
                    forget_ended(&mut sessions);
                    if sessions.values().filter(|session| session.running()).count() >= TERMINAL_MAX_PER_MACHINE {
                        return Err(TerminalError::SessionLimit);
                    }
                }
                let cwd = match &open.cwd {
                    Some(dir) => PathBuf::from(dir),
                    None => workspace::workspace_dir(&self.home, &open.group_id, &open.bot_id, &open.workspace),
                };
                if !cwd.is_absolute() || !cwd.is_dir() {
                    return Err(TerminalError::WorkspaceUnavailable);
                }
                let session = Session::spawn(open.clone(), cwd).await?;
                let unclean_inst = self.unclean_instance_id.lock().unwrap().clone();
                if let Err(err) = crate::revoke::UncleanShutdown::register_active_sid(
                    &self.home,
                    unclean_inst.as_deref(),
                    std::process::id(),
                    session.root_pid,
                ) {
                    if session.terminate(TerminalEndReason::Error).await.is_err() {
                        let mut lingering = self.lingering_sids.lock().unwrap();
                        if !lingering.contains(&session.root_pid) {
                            lingering.push(session.root_pid);
                        }
                        crate::revoke::UncleanShutdown::poison(&self.home);
                    }
                    return Err(TerminalError::Io(format!("cannot persist terminal session marker: {err:#}")));
                }
                let hook = self.post_spawn_hook.lock().unwrap().take();
                if let Some(hook) = hook {
                    hook(session.root_pid).await;
                }
                let attachment = session.attach(0)?;
                {
                    let mut lc = self.lifecycle.lock().unwrap();
                    if !lc.closed {
                        self.sessions.lock().unwrap().insert(open.session_id, session);
                        flight.disarm_locked(&mut lc);
                        drop(lc);
                        self.creating_done.notify_waiters();
                        return Ok(attachment);
                    }
                }
                drop(attachment);
                // Keep CreateFlightGuard armed until terminate finishes so shutdown waits for the spawned PTY tree.
                if session.terminate(TerminalEndReason::Shutdown).await.is_err() {
                    let mut lingering = self.lingering_sids.lock().unwrap();
                    if !lingering.contains(&session.root_pid) {
                        lingering.push(session.root_pid);
                    }
                }
                Err(TerminalError::ShuttingDown)
            }
            TerminalOpenAction::Attach => {
                let _guard = self.open_lock.lock().await;
                self.session_in(&open)?.attach(open.after)
            }
            TerminalOpenAction::Terminate => unreachable!("terminate opens are answered by terminate_open"),
        }
    }

    /// Raw keyboard bytes: Ctrl+C/Ctrl+D are not lifecycle commands. Never waits for the PTY: input a program does
    /// not read fails with [`TerminalError::InputBacklog`] once the queue is full.
    pub async fn input(&self, session_id: &str, data: impl Into<Bytes>) -> Result<(), TerminalError> {
        let mut data = data.into();
        let session = self.session(session_id)?;
        if !session.running() {
            return Err(TerminalError::NotRunning);
        }
        while !data.is_empty() {
            let chunk = data.split_to(data.len().min(CHUNK_SIZE));
            session.input.try_send(chunk).map_err(|error| match error {
                sync_mpsc::TrySendError::Full(_) => TerminalError::InputBacklog,
                sync_mpsc::TrySendError::Disconnected(_) => TerminalError::NotRunning,
            })?;
        }
        touch(&session.state);
        Ok(())
    }

    pub async fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<TerminalHead, TerminalError> {
        validate_size(cols, rows)?;
        let session = self.session(session_id)?;
        if !session.running() {
            return Err(TerminalError::NotRunning);
        }
        session
            .master
            .lock()
            .unwrap()
            .resize(size(cols, rows))
            .map_err(|error| TerminalError::Io(error.to_string()))?;
        let mut state = session.state.lock().unwrap();
        state.head.cols = cols;
        state.head.rows = rows;
        drop(state);
        touch(&session.state);
        Ok(session.head())
    }

    async fn terminate_session(&self, session: Arc<Session>, reason: TerminalEndReason) -> Result<TerminalHead, TerminalError> {
        let root_pid = session.root_pid;
        let head = session.terminate(reason).await?;
        let unclean_inst = self.unclean_instance_id.lock().unwrap().clone();
        crate::revoke::UncleanShutdown::unregister_exited_sid(
            &self.home,
            unclean_inst.as_deref(),
            std::process::id(),
            root_pid,
        );
        Ok(head)
    }

    pub async fn terminate(&self, session_id: &str) -> Result<TerminalHead, TerminalError> {
        self.terminate_session(self.session(session_id)?, TerminalEndReason::User).await
    }

    /// Closes creation intake, waits for in-flight spawns, and terminates every running PTY session cleanly.
    pub async fn terminate_all(&self) -> bool {
        self.close();
        loop {
            let notified = self.creating_done.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.lifecycle.lock().unwrap().creating == 0 {
                break;
            }
            notified.await;
        }
        let running = self
            .sessions
            .lock()
            .unwrap()
            .values()
            .filter(|s| s.running())
            .cloned()
            .collect::<Vec<_>>();
        let results = futures_util::future::join_all(running.into_iter().map(|s| async move {
            let sid = s.root_pid;
            (sid, s.terminate(TerminalEndReason::Shutdown).await)
        }))
        .await;
        let mut lingering = self.lingering_sids.lock().unwrap();
        for (sid, res) in results {
            if res.is_err() && !lingering.contains(&sid) {
                lingering.push(sid);
            }
        }
        lingering.is_empty()
    }

    /// The `terminate` open action: the session must belong to the opener's group and bot, like an attach.
    pub async fn terminate_open(&self, open: &TerminalOpen) -> Result<TerminalHead, TerminalError> {
        self.terminate_session(self.session_in(open)?, TerminalEndReason::User).await
    }

    pub async fn control(&self, control: TerminalClientControl) -> Result<TerminalHead, TerminalError> {
        match control {
            TerminalClientControl::Resize { session_id, cols, rows } => self.resize(&session_id, cols, rows).await,
            TerminalClientControl::Terminate { session_id } => self.terminate(&session_id).await,
            TerminalClientControl::Ping { session_id } => self.head(&session_id).await,
        }
    }

    pub async fn head(&self, session_id: &str) -> Result<TerminalHead, TerminalError> {
        Ok(self.session(session_id)?.head())
    }

    /// Running shells, for hello.
    pub fn live(&self) -> Vec<TerminalLive> {
        self.sessions
            .lock()
            .unwrap()
            .values()
            .filter_map(|session| {
                let head = session.head();
                (head.status == TerminalStatus::Running).then(|| TerminalLive {
                    session_id: head.session_id,
                    group_id: session.group_id.clone(),
                    bot_id: session.bot_id.clone(),
                    cols: head.cols,
                    rows: head.rows,
                    created_at: head.created_at,
                })
            })
            .collect()
    }

    fn session(&self, id: &str) -> Result<Arc<Session>, TerminalError> {
        self.sessions.lock().unwrap().get(id).cloned().ok_or(TerminalError::NotFound)
    }

    fn session_in(&self, open: &TerminalOpen) -> Result<Arc<Session>, TerminalError> {
        let session = self.session(&open.session_id)?;
        if session.group_id != open.group_id || session.bot_id != open.bot_id {
            return Err(TerminalError::NotFound);
        }
        Ok(session)
    }
}

fn forget_ended(sessions: &mut HashMap<String, Arc<Session>>) {
    let mut ended = sessions
        .iter()
        .filter_map(|(id, session)| session.state.lock().unwrap().ended.map(|at| (at, id.clone())))
        .collect::<Vec<_>>();
    if ended.len() < ENDED_KEPT {
        return;
    }
    ended.sort();
    for (_, id) in &ended[..ended.len() + 1 - ENDED_KEPT] {
        sessions.remove(id);
    }
}

struct Reaper(tokio::task::JoinHandle<()>);

impl Drop for Reaper {
    fn drop(&mut self) {
        self.0.abort();
    }
}

async fn reap_idle(sessions: Weak<Mutex<HashMap<String, Arc<Session>>>>, idle: Duration) {
    let interval = (idle / 4).clamp(Duration::from_millis(25), Duration::from_secs(60));
    loop {
        tokio::time::sleep(interval).await;
        let now = tokio::time::Instant::now();
        let Some(sessions) = sessions.upgrade() else { return };
        let expired = sessions
            .lock()
            .unwrap()
            .values()
            .filter(|session| {
                session.running() && now.duration_since(session.state.lock().unwrap().last_active) >= idle
            })
            .cloned()
            .collect::<Vec<_>>();
        for session in expired {
            // A failed kill leaves the session running, so the next round tries again.
            tokio::spawn(async move { session.terminate(TerminalEndReason::IdleTimeout).await });
        }
    }
}

struct Session {
    group_id: String,
    bot_id: String,
    state: Arc<Mutex<State>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    input: sync_mpsc::SyncSender<Bytes>,
    root_pid: u32,
}

impl Session {
    async fn spawn(open: TerminalOpen, cwd: PathBuf) -> Result<Arc<Self>, TerminalError> {
        let session_id = open.session_id.clone();
        let spawned = tokio::task::spawn_blocking(move || spawn_pty(cwd, open.cols, open.rows))
            .await
            .map_err(|error| TerminalError::Spawn(error.to_string()))??;
        let head = TerminalHead {
            session_id,
            status: TerminalStatus::Running,
            cols: open.cols,
            rows: open.rows,
            next: 0,
            created_at: now(),
            last_active_at: now(),
            exit_code: None,
            reason: None,
        };
        let state = Arc::new(Mutex::new(State {
            head,
            last_active: tokio::time::Instant::now(),
            replay: VecDeque::new(),
            replay_bytes: 0,
            subscribers: HashMap::new(),
            next_subscriber: 0,
            terminating: false,
            exited: None,
            ended: None,
        }));
        let Spawned { master, input, root_pid, events, stop } = spawned;
        tokio::spawn(run_session(events, stop, state.clone()));
        Ok(Arc::new(Self { group_id: open.group_id, bot_id: open.bot_id, state, master, input, root_pid }))
    }

    fn running(&self) -> bool {
        self.state.lock().unwrap().head.status == TerminalStatus::Running
    }

    fn head(&self) -> TerminalHead {
        self.state.lock().unwrap().head.clone()
    }

    fn attach(&self, after: u64) -> Result<TerminalAttachment, TerminalError> {
        let (events, receiver) = mpsc::channel(OUTPUT_QUEUE);
        let mut state = self.state.lock().unwrap();
        if after > state.head.next {
            return Err(TerminalError::InvalidCursor);
        }
        let replay = state.replay.iter().filter(|chunk| chunk.seq > after).cloned().collect();
        let head = state.head.clone();
        let subscription = (head.status == TerminalStatus::Running).then(|| {
            state.next_subscriber += 1;
            let id = state.next_subscriber;
            state.subscribers.insert(id, events);
            Subscription { id, state: self.state.clone() }
        });
        Ok(TerminalAttachment { head, replay, events: receiver, subscription })
    }

    /// Kills the shell's whole process tree first; the session ends only once that worked.
    async fn terminate(&self, reason: TerminalEndReason) -> Result<TerminalHead, TerminalError> {
        {
            let mut state = self.state.lock().unwrap();
            if state.head.status != TerminalStatus::Running {
                return Ok(state.head.clone());
            }
            state.terminating = true;
        }
        let root_pid = self.root_pid;
        let killed = tokio::task::spawn_blocking(move || kill_session(root_pid))
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result);
        let mut state = self.state.lock().unwrap();
        state.terminating = false;
        if let Err(error) = killed {
            if let Some((status, exit_code, reason)) = state.exited.take() {
                end(&mut state, status, exit_code, reason);
            }
            return Err(TerminalError::Io(error));
        }
        end(&mut state, TerminalStatus::Closed, None, reason);
        Ok(state.head.clone())
    }
}

struct State {
    head: TerminalHead,
    last_active: tokio::time::Instant,
    replay: VecDeque<TerminalOutput>,
    replay_bytes: usize,
    subscribers: HashMap<u64, mpsc::Sender<TerminalEvent>>,
    next_subscriber: u64,
    /// Set while a terminate kills the process tree; only the terminate ends the session then.
    terminating: bool,
    /// The shell's own end, seen while terminating; reported if the kill fails.
    exited: Option<(TerminalStatus, Option<i32>, TerminalEndReason)>,
    ended: Option<std::time::Instant>,
}

struct Spawned {
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    input: sync_mpsc::SyncSender<Bytes>,
    root_pid: u32,
    events: mpsc::Receiver<IoEvent>,
    stop: Arc<AtomicBool>,
}

enum IoEvent {
    Output(Vec<u8>),
    Eof,
    Exit(ExitStatus),
    Error,
}

impl From<std::io::Error> for IoEvent {
    fn from(_: std::io::Error) -> Self {
        Self::Error
    }
}

/// Stops the PTY reader and writer threads once the session is over.
struct StopThreads(Arc<AtomicBool>);

impl Drop for StopThreads {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

async fn run_session(mut events: mpsc::Receiver<IoEvent>, stop: Arc<AtomicBool>, state: Arc<Mutex<State>>) {
    let _stop = StopThreads(stop);
    let mut child_exit = None;
    let mut reader_eof = false;
    let exit_grace = tokio::time::sleep(Duration::from_secs(1));
    tokio::pin!(exit_grace);
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Some(IoEvent::Output(data)) => publish(&state, data),
                Some(IoEvent::Eof) => {
                    reader_eof = true;
                    if let Some(status) = child_exit.take() {
                        return finish_exit(&state, status);
                    }
                }
                Some(IoEvent::Exit(status)) => {
                    if reader_eof {
                        return finish_exit(&state, status);
                    }
                    child_exit = Some(status);
                    exit_grace.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(1));
                }
                Some(IoEvent::Error) => return finish(&state, TerminalStatus::Exited, None, TerminalEndReason::Error),
                None => {
                    return match child_exit.take() {
                        Some(status) => finish_exit(&state, status),
                        None => finish(&state, TerminalStatus::Exited, None, TerminalEndReason::Error),
                    };
                }
            },
            _ = &mut exit_grace, if child_exit.is_some() => return finish_exit(&state, child_exit.take().unwrap()),
        }
    }
}

fn spawn_pty(cwd: PathBuf, cols: u16, rows: u16) -> Result<Spawned, TerminalError> {
    let pair =
        native_pty_system().openpty(size(cols, rows)).map_err(|error| TerminalError::Spawn(error.to_string()))?;
    let mut command = CommandBuilder::new_default_prog();
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    let mut child = pair.slave.spawn_command(command).map_err(|error| TerminalError::Spawn(error.to_string()))?;
    let root_pid = child.process_id().ok_or_else(|| TerminalError::Spawn("missing shell pid".into()))?;
    let writer = pair.master.take_writer().map_err(|error| TerminalError::Spawn(error.to_string()))?;
    let reader = clone_nonblocking(&*pair.master)?;
    let fd = pair.master.as_raw_fd().ok_or_else(|| TerminalError::Spawn("missing PTY fd".into()))?;
    let (events, receiver) = mpsc::channel(OUTPUT_QUEUE);
    let (input, queue) = sync_mpsc::sync_channel(INPUT_QUEUE);
    let stop = Arc::new(AtomicBool::new(false));
    spawn_writer(writer, fd, queue, stop.clone());
    spawn_reader(reader, events.clone(), stop.clone());
    std::thread::spawn(move || {
        let result = child.wait().map(IoEvent::Exit).unwrap_or_else(IoEvent::from);
        let _ = events.blocking_send(result);
    });
    Ok(Spawned { master: Arc::new(Mutex::new(pair.master)), input, root_pid, events: receiver, stop })
}

/// A duplicate of the PTY master for the reader thread. O_NONBLOCK belongs to the open file description, so every
/// handle on the master, the writer's too, stops blocking: both threads wait in poll() and can be stopped.
fn clone_nonblocking(master: &dyn MasterPty) -> Result<File, TerminalError> {
    let fd = master.as_raw_fd().ok_or_else(|| TerminalError::Spawn("missing PTY fd".into()))?;
    // CLOEXEC is set atomically so agents and git spawned meanwhile cannot inherit another group's terminal.
    let duplicate = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if duplicate < 0 {
        return Err(TerminalError::Io(std::io::Error::last_os_error().to_string()));
    }
    let owned = unsafe { OwnedFd::from_raw_fd(duplicate) };
    let flags = unsafe { libc::fcntl(duplicate, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(duplicate, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(TerminalError::Io(std::io::Error::last_os_error().to_string()));
    }
    Ok(File::from(owned))
}

/// Waits until `fd` is ready for `events` or [`POLL_MS`] passed; false once `stop` is set.
fn wait_ready(fd: RawFd, events: libc::c_short, stop: &AtomicBool) -> bool {
    let mut poll = libc::pollfd { fd, events, revents: 0 };
    unsafe { libc::poll(&mut poll, 1, POLL_MS) };
    !stop.load(Ordering::Relaxed)
}

fn spawn_reader(mut reader: File, events: mpsc::Sender<IoEvent>, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut buffer = vec![0; CHUNK_SIZE];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => {
                    let _ = events.blocking_send(IoEvent::Eof);
                    return;
                }
                Ok(size) => {
                    if events.blocking_send(IoEvent::Output(buffer[..size].to_vec())).is_err() {
                        return;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if !wait_ready(reader.as_raw_fd(), libc::POLLIN, &stop) {
                        return;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                #[cfg(target_os = "linux")]
                // Linux PTY masters report EIO after the slave closes; wait() supplies the real exit status.
                Err(error) if error.raw_os_error() == Some(libc::EIO) => {
                    let _ = events.blocking_send(IoEvent::Eof);
                    return;
                }
                Err(error) => {
                    let _ = events.blocking_send(IoEvent::from(error));
                    return;
                }
            }
        }
    });
}

/// Writes queued input on its own thread: a program that never reads stalls only this thread, never the session.
/// A write error is left to the reader and wait() to report.
fn spawn_writer(
    mut writer: Box<dyn Write + Send>,
    fd: RawFd,
    queue: sync_mpsc::Receiver<Bytes>,
    stop: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        while !stop.load(Ordering::Relaxed) {
            let Ok(data) = queue.recv_timeout(Duration::from_millis(POLL_MS as u64)) else {
                if matches!(queue.try_recv(), Err(sync_mpsc::TryRecvError::Disconnected)) {
                    return;
                }
                continue;
            };
            let mut rest = &data[..];
            while !rest.is_empty() {
                match writer.write(rest) {
                    Ok(written) => rest = &rest[written..],
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if !wait_ready(fd, libc::POLLOUT, &stop) {
                            return;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => return,
                }
            }
        }
    });
}

fn publish(state: &Mutex<State>, data: Vec<u8>) {
    let mut state = state.lock().unwrap();
    state.head.next += 1;
    state.head.last_active_at = now();
    state.last_active = tokio::time::Instant::now();
    let output = TerminalOutput { seq: state.head.next, data: Bytes::from(data) };
    state.replay_bytes += output.data.len();
    state.replay.push_back(output.clone());
    while state.replay_bytes > TERMINAL_REPLAY_BYTES || state.replay.len() > TERMINAL_REPLAY_CHUNKS {
        let removed = state.replay.pop_front().unwrap();
        state.replay_bytes -= removed.data.len();
    }
    // A viewer whose queue is full is dropped: its stream ends and it reattaches from its last sequence.
    state.subscribers.retain(|_, subscriber| subscriber.try_send(TerminalEvent::Output(output.clone())).is_ok());
}

fn finish_exit(state: &Mutex<State>, status: ExitStatus) {
    let exit_code = status.signal().is_none().then(|| status.exit_code() as i32);
    finish(state, TerminalStatus::Exited, exit_code, TerminalEndReason::Exited);
}

/// The shell ended on its own. During a terminate the exit is held back until the whole process tree is gone.
fn finish(state: &Mutex<State>, status: TerminalStatus, exit_code: Option<i32>, reason: TerminalEndReason) {
    let mut state = state.lock().unwrap();
    if state.terminating {
        state.exited = Some((status, exit_code, reason));
        return;
    }
    end(&mut state, status, exit_code, reason);
}

fn end(state: &mut State, status: TerminalStatus, exit_code: Option<i32>, reason: TerminalEndReason) {
    if state.head.status != TerminalStatus::Running {
        return;
    }
    state.head.status = status;
    state.head.exit_code = exit_code;
    state.head.reason = Some(reason);
    state.ended = Some(std::time::Instant::now());
    let next = state.head.next;
    for subscriber in std::mem::take(&mut state.subscribers).into_values() {
        let _ = subscriber.try_send(TerminalEvent::Exit { next, exit_code, reason });
    }
}

fn touch(state: &Mutex<State>) {
    let mut state = state.lock().unwrap();
    state.head.last_active_at = now();
    state.last_active = tokio::time::Instant::now();
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

fn validate_size(cols: u16, rows: u16) -> Result<(), TerminalError> {
    if (2..=500).contains(&cols) && (2..=500).contains(&rows) { Ok(()) } else { Err(TerminalError::InvalidSize) }
}

fn kill_session(root_pid: u32) -> Result<(), String> {
    use sysinfo::{ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};

    let root = i32::try_from(root_pid).map_err(|_| "invalid shell pid".to_string())?;
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let mut system = System::new();
    loop {
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
        let mut pids = system
            .processes()
            .values()
            .filter(|process| unsafe { libc::getsid(process.pid().as_u32() as i32) } == root)
            .filter(|process| process.status() != ProcessStatus::Zombie && process.status() != ProcessStatus::Dead)
            .map(|process| process.pid().as_u32() as i32)
            .collect::<Vec<_>>();
        // The root may already be a zombie: it is still a valid process-group target even when process enumeration
        // has stopped reporting it. Signal that group first, then reap descendants in their other job-control groups.
        pids.push(-root);
        if pids.len() == 1 {
            return Ok(());
        }
        pids.sort_by_key(|pid| *pid == root);
        for pid in pids {
            // Job control creates new process groups within the same PTY session.
            if unsafe { libc::kill(pid, libc::SIGKILL) } != 0 {
                let error = std::io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ESRCH) {
                    return Err(error.to_string());
                }
            }
        }
        if std::time::Instant::now() >= deadline {
            return Err("terminal processes did not exit".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
