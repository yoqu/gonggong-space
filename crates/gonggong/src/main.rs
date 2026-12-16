use anyhow::{Context, bail};
use clap::{Parser, Subcommand};
use gonggong::bind::machine_info;
use gonggong::config::{self, Config, Trust};
use gonggong::configure;
use gonggong::control::DaemonOrigin;
use gonggong::control::server::{ControlServer, ControlServerConfig};
use gonggong::daemon::{Daemon, Options};
use gonggong::diag::Status;
use gonggong::lock::Lock;
use gonggong::logs::LogLevel;
use gonggong::protocol::AgentKind;
use gonggong::protocol::RejectReason;
use gonggong::service::Fatal;
use gonggong::t;
use gonggong::workspace::{Entry, EntryKind, human_size};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "gg", version, about = "Gonggong client: runs your team bots on this computer")]
struct Cli {
    /// Output language for runtime messages: zh or en (defaults to GG_LANG, LC_ALL, LC_MESSAGES, LANG, or zh).
    #[arg(long, global = true, env = "GG_LANG", value_name = "zh|en")]
    lang: Option<String>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// List Agent CLIs and Node.js on this computer; install, upgrade, pick their download mirror or change settings.
    #[command(visible_alias = "agent")]
    Agents {
        #[command(subcommand)]
        cmd: Option<gonggong::tools::AgentsCmd>,
    },
    /// Bind this computer to your account with a connect link from the Web, or with --server and --code. An expired
    /// code, or --server alone, asks you to allow this computer on the Web instead.
    Login {
        /// The connect link copied from the Web.
        #[arg(conflicts_with_all = ["server", "code", "fingerprint", "ca_file"], required_unless_present = "server")]
        link: Option<String>,
        /// Server URL (http:// or https://).
        #[arg(long)]
        server: Option<String>,
        /// One-time bind code shown on the Web (e.g. XXXX-XXXX).
        #[arg(long, requires = "server")]
        code: Option<String>,
        /// Only accept the server certificate with this SHA-256 fingerprint (any certificate is accepted by default).
        #[arg(long, requires = "server", conflicts_with = "ca_file")]
        fingerprint: Option<String>,
        /// Only accept server certificates issued by the PEM CA at this path (any certificate is accepted by default).
        #[arg(long, requires = "server", conflicts_with = "fingerprint")]
        ca_file: Option<PathBuf>,
        /// Also have the server create a Bot of this Agent on this computer and open a direct chat with it
        /// (claude|codex|gemini|codebuddy|pi|deepseek|antigravity|opencode|qwen|kimi|goose|copilot).
        #[arg(long, value_name = "AGENT", value_parser = configure::parse_kind)]
        create_bot: Option<AgentKind>,
        /// Fail on an expired code instead of asking for confirmation on the Web (for unattended setups like Docker).
        #[arg(long)]
        code_only: bool,
    },
    /// Keep `gg run` running in the background and start it at login (macOS launchd, Linux systemd user unit).
    Service {
        #[command(subcommand)]
        cmd: ServiceCmd,
    },
    /// Remove this computer's local sign-in credentials (does not delete local workspaces).
    Logout {
        /// Skip confirmation when logging out this computer.
        #[arg(short = 'y', long)]
        yes: bool,
    },
    /// Show which server and owner this computer is bound to.
    Status,
    /// Connect to the server and run Bots dispatched to this computer.
    Run {
        /// Replace the ACP adapter command for every agent (debugging / tests).
        #[arg(long, env = "GONGGONG_ADAPTER_CMD", hide = true)]
        adapter_cmd: Option<String>,
        /// Process ownership origin passed by desktop launcher / service wrappers.
        #[arg(long, hide = true)]
        origin: Option<String>,
        /// Desktop installation identifier matched against control IPC lifecycle requests.
        #[arg(long, hide = true)]
        install_id: Option<String>,
        /// Initial runtime mode passed by desktop launcher (`persistent` or `companion`).
        #[arg(long, hide = true)]
        mode: Option<String>,
        /// Candidate verification mode set by desktop supervisor on a newly switched version.
        #[arg(long, hide = true)]
        candidate_verify: bool,
    },
    /// Watchdog supervisor for the desktop-managed headless `gg` worker.
    #[command(hide = true)]
    Supervise {
        #[arg(long)]
        install_id: String,
        #[arg(long)]
        desktop_exe: Option<PathBuf>,
        #[arg(long, env = "GONGGONG_ADAPTER_CMD")]
        adapter_cmd: Option<String>,
    },
    /// Stop a desktop-managed `gg` worker cleanly on app uninstall without touching user data or external CLI daemons.
    #[command(hide = true)]
    DesktopUninstallCleanup {
        #[arg(long)]
        check_busy: bool,
        #[arg(long)]
        force: bool,
        #[arg(long)]
        desktop_exe: Option<PathBuf>,
    },
    /// List the Bots bound to this computer (settings are managed on the Web).
    Bots,
    /// Measure latency and bandwidth to the server and report them (shown to admins only).
    Net,
    /// Check the server connection, Agents, Git credentials, disk space and line endings.
    Doctor,
    /// List this computer's workspaces and local backups.
    Workspaces {
        /// Delete removed / unused managed workspaces (all deletable when omitted, or `<group>/<bot>`, `<group> × <bot>`, or workspace path). /cd dirs are never deleted.
        #[arg(long, value_name = "GROUP/BOT|PATH")]
        delete: Option<Option<String>>,
        /// Skip confirmation when deleting workspaces.
        #[arg(short = 'y', long, requires = "delete")]
        yes: bool,
        /// Point a /cd-bound `<group>/<bot>`, `<group> × <bot>`, or workspace path back at its managed clone (same as `/cd @bot --reset`).
        #[arg(long, value_name = "GROUP/BOT|PATH", conflicts_with = "delete")]
        reset_cd: Option<String>,
    },
    /// Show recent client log lines, or export a redacted diagnostics bundle.
    Logs {
        /// Minimum log level to include.
        #[arg(long, value_enum, default_value = "info")]
        level: LogLevel,
        /// Number of recent log lines to print.
        #[arg(long, default_value_t = 200)]
        lines: usize,
        /// Write a diagnostics .zip (redacted logs, checks, versions, config without the token).
        #[arg(long, value_name = "PATH.zip", num_args = 0..=1, default_missing_value = "")]
        export: Option<PathBuf>,
    },
    /// Local settings on this computer (use `default` as the value to clear).
    Config {
        #[command(subcommand)]
        cmd: ConfigCmd,
    },
    /// Model providers on this computer (third-party endpoints and API keys stay local).
    Provider {
        #[command(subcommand)]
        cmd: gonggong::provider_cli::ProviderCmd,
    },
}

#[derive(Subcommand)]
enum ServiceCmd {
    /// Install (or update) and start the background service.
    Install,
    /// Stop and remove the background service.
    Uninstall,
    /// Print `service: running|installed|not-installed|unsupported`.
    Status,
}

#[derive(Subcommand)]
enum ConfigCmd {
    /// Path to an Agent CLI executable to use instead of PATH (pass `default` to auto-detect).
    Agent {
        /// Agent name (claude, codex, gemini, ...).
        #[arg(value_parser = configure::parse_kind)]
        kind: AgentKind,
        /// Executable path, or `default` to clear the override.
        #[arg(long)]
        path: String,
    },
}

fn config() -> anyhow::Result<Config> {
    Config::load()?.context(config::unbound_hint())
}

/// The first line of `gg status`: the computer by the name it shows on the Web, not its ID.
fn status_text(bound: Option<&Config>, machine_name: &str) -> String {
    match bound {
        Some(c) => t!(
            "已绑定：{server} · 电脑主人 {owner} · 电脑 {machine}",
            server = c.server,
            owner = c.owner_name,
            machine = machine_name
        ),
        None => config::unbound_hint(),
    }
}

fn workspaces(entries: &[Entry], backups: &[gonggong::workspace::Backup]) {
    if entries.is_empty() {
        println!("{}", t!("本机还没有工作区"));
    } else {
        let rows: Vec<_> = entries
            .iter()
            .map(|e| {
                vec![
                    format!("{} × {}", e.group_label(), e.bot_label()),
                    e.kind_label().to_string(),
                    e.path.display().to_string(),
                    e.state_label(),
                ]
            })
            .collect();
        for line in gonggong::format_columns(&rows) {
            println!("{line}");
        }
    }
    println!("\n{}", t!("本机备份 · 不上传"));
    if backups.is_empty() {
        println!("{}", t!("（无）"));
    } else {
        let rows: Vec<_> =
            backups.iter().map(|b| vec![b.name.clone(), human_size(b.size), b.path.display().to_string()]).collect();
        for line in gonggong::format_columns(&rows) {
            println!("{line}");
        }
    }
}

async fn list_workspaces(config: &Config) -> Vec<Entry> {
    let pairs = gonggong::workspace::fetch_pairs(config).await.unwrap_or_else(|e| {
        eprintln!("{}", t!("无法从服务器获取群与 Bot 信息（{e}），以下仅按本机目录列出", e = format!("{e:#}")));
        vec![]
    });
    gonggong::workspace::list(&config::home(), &pairs)
}

/// SIGTERM (service managers, `kill`) or Ctrl-C.
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = term.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

/// Double-clicked in Explorer: the console is gg's own and closes the moment it exits, so the usage would only flash
/// by. Explain how to run it instead and keep the window until Enter.
#[cfg(windows)]
fn explain_double_click() {
    let mut pids = [0u32; 2];
    // SAFETY: the buffer outlives the call, which writes at most its length.
    let alone = unsafe { windows::Win32::System::Console::GetConsoleProcessList(&mut pids) } == 1;
    if !alone || std::env::args_os().len() > 1 {
        return;
    }
    let _ = <Cli as clap::CommandFactory>::command().print_help();
    let exe = std::env::current_exe().ok();
    let exe = exe.as_ref().and_then(|p| p.file_name()).map_or("gg.exe".into(), |n| n.to_string_lossy());
    println!(
        "\n{}",
        t!(
            "{exe} 是命令行程序，双击不会启动。请在 PowerShell 或命令提示符中运行：先 {exe} login '<接入链接>' 绑定本机，再 {exe} run。\n按回车键关闭窗口",
            exe = exe
        )
    );
    let _ = std::io::stdin().read_line(&mut String::new());
    std::process::exit(0);
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let nofile = gonggong::proc::raise_nofile_limit();
    #[cfg(windows)]
    explain_double_click();
    let cli = Cli::parse();
    if let Some(lang) = &cli.lang {
        gonggong::i18n::set_locale(gonggong::i18n::resolve(lang));
    }
    // File logs are initialized only after daemon.lock / supervisor.lock succeeds, keeping early lock exits side-effect free.
    if !matches!(cli.cmd, Cmd::Run { .. } | Cmd::Supervise { .. }) {
        tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::from_env("GONGGONG_LOG")).init();
    }
    if let Err(e) = nofile {
        tracing::warn!("failed to raise open-file limit: {e}");
    }
    match cli.cmd {
        Cmd::Agents { cmd } => gonggong::tools::cli(&config::home(), cmd).await?,
        Cmd::Login { link, server, code, fingerprint, ca_file, create_bot, code_only } => {
            let (server, code, fingerprint, create_bot) = match (link, server) {
                (Some(link), _) => {
                    let link = gonggong::bind::parse_link(&link)?;
                    (link.server, Some(link.code), link.fingerprint, create_bot.or(link.create_bot))
                }
                (None, Some(server)) => (server, code, fingerprint, create_bot),
                _ => unreachable!("clap requires a link or --server"),
            };
            let trust = match (fingerprint, ca_file) {
                (Some(fingerprint), None) => Trust::fingerprint(&fingerprint)?,
                (None, Some(path)) => Trust::ca_file(&path)?,
                (None, None) => Trust::System,
                (Some(_), Some(_)) => unreachable!("clap makes the trust options exclusive"),
            };
            let machine = machine_info();
            let home = config::home();
            let opts = gonggong::bind::Connect { home: &home, code_only, open_browser: true };
            let config = gonggong::bind::connect(&server, code.as_deref(), machine.clone(), trust, create_bot, opts).await?;
            let gonggong::bind::Login { config, restored, bot } = config;
            {
                let _bind_lock = gonggong::config::bind_lock(&home)?;
                config.save()?;
                gonggong::supervisor::UnbindIntent::clear(&home);
            }
            if restored {
                println!(
                    "{}",
                    t!("绑定成功：已恢复原有电脑记录（{name}），原有 Bot 绑定保持不变", name = machine.name)
                );
            } else {
                println!(
                    "{}",
                    t!("绑定成功：这台电脑已归属 {owner}（{name}）", owner = config.owner_name, name = machine.name)
                );
            }
            match bot {
                Some(bot) => {
                    println!("{}", t!("已准备好 Bot「{name}」和与它的私聊，回到 Web 即可开始对话", name = bot.name))
                }
                None if create_bot.is_some() => {
                    println!("{}", t!("服务器版本较旧，未自动创建 Bot，请在 Web 端新建"))
                }
                None => {}
            }
        }
        Cmd::Service { cmd } => {
            let spec = gonggong::autostart::Spec::current()?;
            let spec = if matches!(cmd, ServiceCmd::Install) { spec.with_login_path() } else { spec };
            let run = gonggong::autostart::System;
            let notes = match cmd {
                ServiceCmd::Install => gonggong::autostart::install(&spec, &run)?,
                ServiceCmd::Uninstall => gonggong::autostart::uninstall(&spec, &run)?,
                ServiceCmd::Status => vec![],
            };
            for n in notes {
                println!("{n}");
            }
            println!("service: {}", gonggong::autostart::state(&spec, &run).as_str());
        }
        Cmd::Logout { yes } => {
            let Some(config) = Config::load()? else {
                println!("{}", t!("当前未绑定任何服务器，无需退出登录"));
                return Ok(());
            };
            let confirmed = confirm_logout(
                &config.server,
                &config.owner_name,
                yes,
                std::io::IsTerminal::is_terminal(&std::io::stdin()),
                std::io::stdin().lock(),
                std::io::stderr(),
            )?;
            if !confirmed {
                println!("{}", t!("已取消"));
                return Ok(());
            }
            if let Err(e) = gonggong::bind::logout(&config).await {
                eprintln!(
                    "{}",
                    t!(
                        "未能通知服务器（{e}），本机凭据仍会删除；如需解绑这台电脑请在 Web 端移除",
                        e = format!("{e:#}")
                    )
                );
            }
            Config::remove()?;
            println!("{}", t!("已退出登录；再次 gg login 会恢复这台电脑及其 Bot"));
        }
        Cmd::Status => {
            let bound = Config::load()?;
            println!("{}", status_text(bound.as_ref(), &machine_info().name));
            // Stable lines for scripts and agents (install.md checks them).
            println!("bound: {}", if bound.is_some() { "yes" } else { "no" });
            let spec = gonggong::autostart::Spec::current()?;
            println!("service: {}", gonggong::autostart::state(&spec, &gonggong::autostart::System).as_str());
        }
        Cmd::Run { adapter_cmd, origin, install_id, mode, candidate_verify } => {
            let cfg = config()?;
            let server_url = cfg.server.clone();
            let home = config::home();
            let daemon_origin = match origin.as_deref() {
                Some("desktop") => DaemonOrigin::DesktopManaged,
                Some("service") => DaemonOrigin::CliService,
                Some("cli") => DaemonOrigin::CliRun,
                _ if std::env::var_os("GONGGONG_SERVICE").is_some_and(|v| v == "1") => DaemonOrigin::CliService,
                _ => DaemonOrigin::CliRun,
            };
            let initial_mode = match mode.as_deref() {
                Some("companion") => gonggong::control::RuntimeMode::Companion,
                _ => gonggong::control::RuntimeMode::KeepAlive,
            };
            let lock = match Lock::acquire(&home) {
                Ok(lock) => lock,
                Err(gonggong::lock::LockError::Held { .. })
                    if daemon_origin == DaemonOrigin::DesktopManaged =>
                {
                    std::process::exit(gonggong::supervisor::EXIT_LOCK_HELD);
                }
                Err(e) => return Err(e.into()),
            };
            let (daemon_logs, _log_guard) = gonggong::logs::init(&home)?;
            if candidate_verify {
                tracing::info!("running candidate verification before promoting desktop-bin version");
            }
            let companion_grace = std::env::var("GONGGONG_COMPANION_GRACE_MS")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .map(std::time::Duration::from_millis)
                .unwrap_or(gonggong::control::DEFAULT_COMPANION_GRACE);
            let control = ControlServer::bind(
                &home,
                ControlServerConfig {
                    origin: daemon_origin,
                    install_id,
                    companion_grace,
                    initial_mode,
                    ..Default::default()
                },
            )
            .await?;
            control.set_logs(daemon_logs);
            let options = Options {
                home,
                config: cfg,
                adapter_cmd,
                self_upgrade: daemon_origin != DaemonOrigin::DesktopManaged,
            };
            let daemon = Arc::new(if daemon_origin == DaemonOrigin::DesktopManaged {
                Daemon::start_desktop_with_lock(lock, options)?
            } else {
                Daemon::start_with_lock(lock, options)?
            });
            if daemon_origin == DaemonOrigin::DesktopManaged {
                let d_switch = Arc::clone(&daemon);
                control.set_switch_handler(Arc::new(move |ver| d_switch.request_version_switch(ver)));
            }
            control.attach_daemon(Arc::clone(&daemon));
            let shutdown = daemon.shutdown_handle();
            let mut rx = daemon.subscribe();
            eprintln!("{}", t!("正在连接服务器 {server}…", server = server_url));
            tokio::spawn(async move {
                loop {
                    if matches!(rx.borrow_and_update().conn, gonggong::status::Conn::Online { .. }) {
                        eprintln!("{}", t!("已连接，共工客户端正在运行（Ctrl-C 退出）"));
                        break;
                    }
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            });
            tokio::spawn(async move {
                shutdown_signal().await;
                shutdown.request();
            });
            let Some(stopped) = daemon.wait_shared().await else {
                let switching = daemon.version_switch().is_some();
                drop(control);
                std::process::exit(if switching { gonggong::supervisor::EXIT_VERSION_SWITCH } else { 0 });
            };
            eprintln!("{}", stopped.fatal);
            let Fatal::Rejected { reason, .. } = &stopped.fatal;
            if *reason == RejectReason::Revoked {
                eprintln!("{}", t!("已清理本机托管/独立工作区、仓库缓存与登录凭据："));
                for path in &stopped.wiped {
                    eprintln!("  {}", t!("已删除 {path}", path = path.display()));
                }
            }
            let code = if daemon_origin == DaemonOrigin::DesktopManaged {
                match reason {
                    RejectReason::Protocol => gonggong::supervisor::EXIT_PROTOCOL_REJECTED,
                    RejectReason::Revoked | RejectReason::Unauthorized => gonggong::supervisor::EXIT_AUTH_REJECTED,
                }
            } else {
                1
            };
            drop(control);
            std::process::exit(code);
        }
        Cmd::Supervise { install_id, desktop_exe, adapter_cmd } => {
            let home = config::home();
            let Some(sup_lock) = gonggong::supervisor::acquire_supervisor_lock(&home)? else {
                std::process::exit(0);
            };
            let (_logs, _log_guard) = gonggong::logs::init_with_prefix(&home, "supervisor")?;
            let mut cfg = gonggong::supervisor::SuperviseConfig::for_home(home, install_id);
            cfg.desktop_exe = desktop_exe;
            if adapter_cmd.is_some() {
                cfg.adapter_cmd = adapter_cmd;
            }
            let code = gonggong::supervisor::run_supervisor_with_lock(cfg, sup_lock).await?;
            std::process::exit(code);
        }
        Cmd::DesktopUninstallCleanup { check_busy, force, desktop_exe } => {
            let exe = desktop_exe.unwrap_or_else(|| std::env::current_exe().unwrap_or_default());
            let code = gonggong::supervisor::uninstall_cleanup(&config::home(), exe, check_busy, force).await?;
            std::process::exit(code);
        }
        Cmd::Bots => gonggong::bots::list(&config()?).await?,
        Cmd::Net => {
            let r = gonggong::net::run(&config()?).await?;
            println!(
                "{}",
                t!(
                    "延迟 {ms} ms · 带宽 {mbps} Mbps（已上报服务器，仅管理员可见）",
                    ms = r.latency_ms,
                    mbps = r.bandwidth_mbps
                )
            );
        }
        Cmd::Doctor => {
            let checks = gonggong::diag::run(&config::home(), Config::load()?.as_ref()).await;
            let rows: Vec<_> = checks
                .iter()
                .map(|c| {
                    let mark = match c.status {
                        Status::Ok => "✓",
                        Status::Warn => "!",
                        Status::Error => "✗",
                        Status::Skipped => "-",
                    };
                    vec![format!("{mark} {}", c.label), c.detail.clone()]
                })
                .collect();
            for line in gonggong::format_columns(&rows) {
                println!("{line}");
            }
            if checks.iter().any(|c| c.status == Status::Error) {
                std::process::exit(1);
            }
        }
        Cmd::Workspaces { delete: None, reset_cd: None, .. } => {
            let config = config()?;
            workspaces(&list_workspaces(&config).await, &gonggong::workspace::backups(&config::home()));
        }
        Cmd::Workspaces { delete: Some(target), yes, .. } => {
            let entries = list_workspaces(&config()?).await;
            let doomed = select_deletable_workspaces(&entries, target.as_deref())?;
            let mut items = Vec::with_capacity(doomed.len());
            for e in &doomed {
                items.push((*e, gonggong::workspace::changes(e).await));
            }
            let confirmed = confirm_workspace_delete(
                &items,
                yes,
                std::io::IsTerminal::is_terminal(&std::io::stdin()),
                std::io::stdin().lock(),
                std::io::stderr(),
            )?;
            if !confirmed {
                println!("{}", t!("已取消"));
                return Ok(());
            }
            for e in doomed {
                gonggong::workspace::delete(&config::home(), e).map_err(anyhow::Error::msg)?;
                println!("{}", format_deleted_workspace(e));
            }
        }
        Cmd::Workspaces { reset_cd: Some(target), .. } => {
            let config = config()?;
            let entries = list_workspaces(&config).await;
            let e = resolve_reset_cd_target(&entries, &target)?;
            gonggong::workspace::reset_cd(&config, &e.group_id, &e.bot_id).await?;
            println!("{}", t!("已请求 {bot} 恢复托管工作区，结果见群消息", bot = e.bot_label()));
        }
        Cmd::Logs { level, lines, export: None } => {
            for l in gonggong::logs::read_recent(&config::home(), level, lines) {
                println!("{}", l.text);
            }
        }
        Cmd::Logs { export: Some(dest), .. } => {
            let dest = if dest.as_os_str().is_empty() { gonggong::diag::default_bundle_path() } else { dest };
            let config = Config::load()?;
            let checks = gonggong::diag::run(&config::home(), config.as_ref()).await;
            let names = gonggong::diag::bundle(&config::home(), config.as_ref(), &checks, &dest)?;
            println!("{}", t!("已导出诊断包 {path}（{files}）", path = dest.display(), files = names.join(t!("、"))));
        }
        Cmd::Config { cmd: ConfigCmd::Agent { kind, path } } => configure::agent(&config::home(), kind, path)?,
        Cmd::Provider { cmd } => gonggong::provider_cli::run(&config::home(), cmd).await?,
    }
    Ok(())
}

fn format_ambiguous_matches(entries: &[&Entry]) -> String {
    entries.iter().map(|e| format!("{}/{}", e.group_id, e.bot_id)).collect::<Vec<_>>().join(", ")
}

fn select_deletable_workspaces<'a>(entries: &'a [Entry], target: Option<&str>) -> anyhow::Result<Vec<&'a Entry>> {
    let Some(raw) = target else {
        let doomed: Vec<_> = entries.iter().filter(|e| e.deletable()).collect();
        if doomed.is_empty() {
            bail!(t!("没有可删除的工作区（只能删除已移出或未使用的托管工作区）"));
        }
        return Ok(doomed);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!(t!("工作区目标不能为空；如需删除全部可删工作区，请直接执行 gg workspaces --delete"));
    }
    if !trimmed.contains('/') && !trimmed.contains('×') && !entries.iter().any(|e| e.path == Path::new(trimmed)) {
        bail!(t!(
            "目标格式不正确，请使用 <群名/Bot名>（支持 / 或 ×）、工作区路径，或直接执行 gg workspaces --delete"
        ));
    }
    let doomed: Vec<_> = entries.iter().filter(|e| e.matches(trimmed) && e.deletable()).collect();
    if doomed.is_empty() {
        bail!(t!("「{target}」没有可删除的工作区（只能删除已移出或未使用的托管工作区）", target = trimmed));
    }
    if doomed.len() > 1 {
        let matches = format_ambiguous_matches(&doomed);
        bail!(t!(
            "「{target}」匹配到多个可删工作区（{matches}），请改用 <群ID/BotID> 指定，或直接执行 gg workspaces --delete",
            target = trimmed,
            matches = matches
        ));
    }
    Ok(doomed)
}

fn resolve_reset_cd_target<'a>(entries: &'a [Entry], target: &str) -> anyhow::Result<&'a Entry> {
    let trimmed = target.trim();
    let found: Vec<_> = entries.iter().filter(|e| e.matches(trimmed) && e.kind == EntryKind::Cd).collect();
    match found.as_slice() {
        [] => bail!(t!("「{target}」不是 /cd 绑定的工作区", target = target)),
        [single] => Ok(single),
        many => {
            let matches = format_ambiguous_matches(many);
            bail!(t!(
                "「{target}」匹配到多个 /cd 工作区（{matches}），请改用 <群ID/BotID> 指定",
                target = trimmed,
                matches = matches
            ));
        }
    }
}

fn format_deleted_workspace(e: &Entry) -> String {
    match e.size {
        Some(size) => t!("已删除 {path}（{size}）", path = e.path.display(), size = human_size(size)),
        None => t!("已删除 {path}", path = e.path.display()),
    }
}

fn prompt_yes_no<R: std::io::BufRead, W: std::io::Write>(
    yes: bool,
    is_tty: bool,
    non_tty_err: &str,
    prompt: &str,
    mut input: R,
    mut output: W,
) -> anyhow::Result<bool> {
    if yes {
        return Ok(true);
    }
    if !is_tty {
        bail!("{non_tty_err}");
    }
    write!(output, "{prompt}")?;
    output.flush()?;
    let mut line = String::new();
    input.read_line(&mut line)?;
    let ans = line.trim().to_ascii_lowercase();
    Ok(ans == "y" || ans == "yes")
}

fn confirm_logout<R: std::io::BufRead, W: std::io::Write>(
    server: &str,
    owner: &str,
    yes: bool,
    is_tty: bool,
    input: R,
    output: W,
) -> anyhow::Result<bool> {
    let prompt = t!(
        "确认退出登录（{server} · {owner}）？不会删除本机工作区，重新使用需再次 gg login [y/N]：",
        server = server,
        owner = owner
    );
    prompt_yes_no(yes, is_tty, t!("退出登录需要交互确认，非交互环境请加 --yes"), &prompt, input, output)
}

fn confirm_workspace_delete<R: std::io::BufRead, W: std::io::Write>(
    items: &[(&gonggong::workspace::Entry, std::result::Result<Option<gonggong::workspace::Changes>, String>)],
    yes: bool,
    is_tty: bool,
    input: R,
    mut output: W,
) -> anyhow::Result<bool> {
    for (e, ch) in items {
        let size = e.size.map(|s| format!(" ({})", human_size(s))).unwrap_or_default();
        let note = match ch {
            Ok(Some(c)) if c.uncommitted > 0 || c.unpushed > 0 => {
                format!(" — {}", t!("有 {u} 处未提交改动、{p} 个未推送提交", u = c.uncommitted, p = c.unpushed))
            }
            Err(_) => format!(" — {}", t!("无法检查 Git 状态")),
            _ => String::new(),
        };
        writeln!(output, "  {}{}{}", e.path.display(), size, note)?;
    }
    let prompt = t!("确认删除以上 {n} 个工作区目录？此操作不可撤销 [y/N]：", n = items.len());
    prompt_yes_no(yes, is_tty, t!("删除工作区需要交互确认，非交互环境请加 --yes"), &prompt, input, output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gonggong::workspace::{Changes, Entry, EntryState};

    fn sample_entry() -> Entry {
        Entry {
            group_id: "g1".into(),
            group_name: Some("支付".into()),
            dm: false,
            bot_id: "b1".into(),
            bot_name: Some("Claude".into()),
            kind: EntryKind::Managed,
            path: PathBuf::from("/tmp/ws/pay/claude"),
            size: Some(2048),
            state: EntryState::Removed,
            last_used_at: None,
            changes: None,
            backing: None,
            cache_key: None,
        }
    }

    #[test]
    fn status_names_the_computer_and_says_how_to_bind() {
        let c = Config {
            server: "https://gg.example".into(),
            token: "t".into(),
            machine_id: "8f2c0d6e-uuid".into(),
            owner_name: "王磊".into(),
            tls_trust: None,
        };
        let bound = status_text(Some(&c), "wl-mbp");
        assert!(bound.contains("电脑 wl-mbp") && bound.contains("电脑主人 王磊"), "{bound}");
        assert!(!bound.contains("8f2c0d6e"), "{bound}");
        let unbound = status_text(None, "wl-mbp");
        assert_eq!(
            unbound,
            "尚未绑定：请在 Web 端「电脑与 Bot → 绑定新电脑」复制接入链接，再执行 gg login '<接入链接>'"
        );
    }

    #[test]
    fn workspace_delete_prints_dirty_status_and_requires_confirmation_or_yes() {
        let entry = sample_entry();
        let items = vec![(&entry, Ok(Some(Changes { uncommitted: 2, unpushed: 1 })))];

        let mut out = Vec::new();
        assert!(confirm_workspace_delete(&items, false, false, &b""[..], &mut out).is_err());
        let printed = String::from_utf8(out).unwrap();
        assert!(printed.contains("/tmp/ws/pay/claude"), "{printed}");
        assert!(printed.contains("有 2 处未提交改动、1 个未推送提交"), "{printed}");

        let mut out = Vec::new();
        assert!(!confirm_workspace_delete(&items, false, true, &b"n\n"[..], &mut out).unwrap());
        assert!(!confirm_workspace_delete(&items, false, true, &b"\n"[..], &mut out).unwrap());
        assert!(confirm_workspace_delete(&items, false, true, &b"y\n"[..], &mut out).unwrap());
        assert!(confirm_workspace_delete(&items, true, false, &b""[..], &mut out).unwrap());
    }

    #[test]
    fn workspaces_delete_parses_without_value_and_with_yes() {
        use clap::Parser;
        let cli = Cli::try_parse_from(["gg", "workspaces", "--delete"]).unwrap();
        assert!(matches!(cli.cmd, Cmd::Workspaces { delete: Some(None), yes: false, .. }));

        let cli_yes = Cli::try_parse_from(["gg", "workspaces", "--delete", "--yes"]).unwrap();
        assert!(matches!(cli_yes.cmd, Cmd::Workspaces { delete: Some(None), yes: true, .. }));

        let cli_yes_first = Cli::try_parse_from(["gg", "workspaces", "--yes", "--delete"]).unwrap();
        assert!(matches!(
            cli_yes_first.cmd,
            Cmd::Workspaces { delete: Some(None), yes: true, .. }
        ));

        let cli_empty = Cli::try_parse_from(["gg", "workspaces", "--delete", "", "--yes"]).unwrap();
        assert!(matches!(
            cli_empty.cmd,
            Cmd::Workspaces { delete: Some(Some(ref d)), yes: true, .. } if d.is_empty()
        ));

        let cli_target = Cli::try_parse_from(["gg", "workspaces", "--delete=支付/Claude", "--yes"]).unwrap();
        assert!(matches!(
            cli_target.cmd,
            Cmd::Workspaces { delete: Some(Some(ref d)), yes: true, .. } if d == "支付/Claude"
        ));
    }

    #[test]
    fn select_deletable_handles_bare_and_rejects_empty_and_ambiguous_target() {
        let removed = sample_entry();
        let active = Entry {
            group_id: "g2".into(),
            group_name: Some("研发".into()),
            bot_id: "b2".into(),
            bot_name: Some("Codex".into()),
            path: PathBuf::from("/tmp/ws/rd/codex"),
            size: None,
            state: EntryState::Idle,
            ..sample_entry()
        };
        let entries = vec![removed, active];

        assert_eq!(select_deletable_workspaces(&entries, None).unwrap().len(), 1);
        assert_eq!(select_deletable_workspaces(&entries, Some("支付 × Claude")).unwrap().len(), 1);
        assert_eq!(select_deletable_workspaces(&entries, Some("/tmp/ws/pay/claude")).unwrap().len(), 1);
        assert!(select_deletable_workspaces(&entries, Some("")).is_err());
        assert!(select_deletable_workspaces(&entries, Some("   ")).is_err());
        let bad = select_deletable_workspaces(&entries, Some("支付")).unwrap_err().to_string();
        assert!(bad.contains("gg workspaces --delete") && bad.contains("×"), "{bad}");

        let no_size = Entry { size: None, ..sample_entry() };
        assert_eq!(format_deleted_workspace(&no_size), "已删除 /tmp/ws/pay/claude");
    }

    #[test]
    fn reset_cd_target_rejects_ambiguous_shared_path_and_accepts_unique_ids() {
        let shared = PathBuf::from("/tmp/shared-cd");
        let e1 = Entry {
            group_id: "g1".into(),
            group_name: Some("群A".into()),
            bot_id: "b1".into(),
            bot_name: Some("Claude".into()),
            kind: EntryKind::Cd,
            path: shared.clone(),
            ..sample_entry()
        };
        let e2 = Entry {
            group_id: "g2".into(),
            group_name: Some("群B".into()),
            bot_id: "b2".into(),
            bot_name: Some("Codex".into()),
            kind: EntryKind::Cd,
            path: shared,
            ..sample_entry()
        };
        let entries = vec![e1, e2];

        let err = resolve_reset_cd_target(&entries, "/tmp/shared-cd").unwrap_err().to_string();
        assert!(err.contains("g1/b1") && err.contains("g2/b2"), "{err}");
        assert_eq!(resolve_reset_cd_target(&entries, "g2/b2").unwrap().group_id, "g2");
    }

    #[test]
    fn logout_parses_with_and_without_yes() {
        use clap::Parser;
        let cli = Cli::try_parse_from(["gg", "logout"]).unwrap();
        assert!(matches!(cli.cmd, Cmd::Logout { yes: false }));

        let cli_yes = Cli::try_parse_from(["gg", "logout", "--yes"]).unwrap();
        assert!(matches!(cli_yes.cmd, Cmd::Logout { yes: true }));

        let cli_short = Cli::try_parse_from(["gg", "logout", "-y"]).unwrap();
        assert!(matches!(cli_short.cmd, Cmd::Logout { yes: true }));
    }

    #[test]
    fn logout_requires_confirmation_or_yes() {
        let mut out = Vec::new();
        let err =
            confirm_logout("https://gg.example", "王磊", false, false, &b""[..], &mut out).unwrap_err().to_string();
        assert!(err.contains("--yes"), "{err}");
        assert!(out.is_empty());

        let mut out = Vec::new();
        assert!(confirm_logout("https://gg.example", "王磊", true, false, &b""[..], &mut out).unwrap());
        assert!(out.is_empty());

        let mut out = Vec::new();
        assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"n\n"[..], &mut out).unwrap());
        assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"\n"[..], &mut out).unwrap());
        assert!(!confirm_logout("https://gg.example", "王磊", false, true, &b"no\n"[..], &mut out).unwrap());

        let mut out = Vec::new();
        assert!(confirm_logout("https://gg.example", "王磊", false, true, &b"y\n"[..], &mut out).unwrap());
        let prompt = String::from_utf8(out).unwrap();
        assert!(prompt.contains("https://gg.example") && prompt.contains("王磊"), "{prompt}");
        assert!(!prompt.ends_with('\n'), "{prompt}");

        let mut out = Vec::new();
        assert!(confirm_logout("https://gg.example", "王磊", false, true, &b" YES \n"[..], &mut out).unwrap());
    }
}
