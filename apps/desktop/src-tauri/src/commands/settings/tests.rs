use super::*;
use gonggong::async_rt as tokio;
use gonggong::autostart::{Output, Runner};
use gonggong::config::Config;
use gonggong::control::DaemonOrigin;
use gonggong::control::client::ControlClient;
use gonggong::control::server::{ControlServer, ControlServerConfig};
use gonggong::daemon::{Daemon, Options};
use gonggong::desktop_autostart::{DESKTOP_LABEL, Platform, mode_tx_path};
use gonggong::lock::Lock;
use gonggong::protocol::{AgentKind, Approval, ContextMessage, RunBot, RunPrompt, RunStart, ServerToDaemon, Tier, WorkspaceSpec};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::net::TcpListener;

#[derive(Default)]
struct AdoptionRunner {
    calls: StdMutex<Vec<String>>,
    fail_disable: bool,
    fail_once_prefix: StdMutex<Option<(String, String)>>,
    fail_contains: Option<(String, String)>,
    remove_discovery_on_bootout: Option<std::path::PathBuf>,
    require_lock_free_on_external_bootstrap: Option<std::path::PathBuf>,
    saw_lock_held_on_external_bootstrap: StdMutex<bool>,
}

impl Runner for AdoptionRunner {
    fn run(&self, program: &str, args: &[&str]) -> std::io::Result<Output> {
        let line = format!("{program} {}", args.join(" "));
        self.calls.lock().unwrap().push(line.clone());
        if self
            .fail_once_prefix
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(prefix, _)| line.starts_with(prefix))
        {
            let (_, err) = self.fail_once_prefix.lock().unwrap().take().unwrap();
            return Ok(Output { ok: false, stdout: String::new(), stderr: err });
        }
        if self.fail_disable && (args.contains(&"bootout") || args.contains(&"disable")) {
            return Ok(Output { ok: false, stdout: String::new(), stderr: "os rollback denied".into() });
        }
        if let Some((ref needle, ref err)) = self.fail_contains
            && line.contains(needle)
        {
            return Ok(Output { ok: false, stdout: String::new(), stderr: err.clone() });
        }
        let is_external_start = (program == "launchctl"
            && args.first().copied() == Some("bootstrap")
            && line.contains("com.gonggong.daemon.plist"))
            || line.starts_with("systemctl --user enable --now gonggong.service");
        if is_external_start
            && let Some(home) = &self.require_lock_free_on_external_bootstrap
        {
            let lock_still_held = (0..15).all(|i| {
                let held = Lock::acquire(home).is_err();
                if held && i < 14 {
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
                held
            });
            if lock_still_held {
                *self.saw_lock_held_on_external_bootstrap.lock().unwrap() = true;
                return Ok(Output {
                    ok: false,
                    stdout: String::new(),
                    stderr: "daemon.lock still held during external service rollback!".into(),
                });
            }
        }
        if args.contains(&"bootout")
            && let Some(home) = &self.remove_discovery_on_bootout
        {
            let _ = std::fs::remove_file(gonggong::control::discovery_path(home));
        }
        if line.starts_with("systemctl --user show --property=LoadState,ActiveState") {
            return Ok(Output {
                ok: true,
                stdout: "LoadState=loaded\nActiveState=active\n".into(),
                stderr: String::new(),
            });
        }
        Ok(Output { ok: true, stdout: String::new(), stderr: String::new() })
    }
}

fn acquire_lock_retry(home: &Path) -> Lock {
    (0..25)
        .find_map(|_| {
            Lock::acquire(home).ok().or_else(|| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                None
            })
        })
        .expect("acquire daemon.lock after release")
}

fn test_spec(home: &Path, user_home: &Path) -> DesktopSpec {
    DesktopSpec {
        platform: Platform::Macos,
        home: home.to_path_buf(),
        user_home: user_home.to_path_buf(),
        desktop_exe: home.join("App"),
        path: "/usr/bin:/bin".into(),
        gonggong_home: None,
        uid: 501,
    }
}

fn test_cfg() -> Config {
    Config {
        server: "http://127.0.0.1:1".into(),
        token: "mt_1".into(),
        machine_id: "m1".into(),
        owner_name: "Tester".into(),
        tls_trust: None,
    }
}

fn sample_run(id: &str, cd_path: &Path) -> RunStart {
    RunStart {
        run_id: id.into(),
        group_id: "g1".into(),
        group_name: "Group".into(),
        thread_root_id: None,
        bot: RunBot {
            id: "b1".into(),
            name: "Bot".into(),
            agent_kind: AgentKind::Claude,
            system_prompt: String::new(),
            tier: Tier::Workspace,
            model: None,
            effort: None,
            approval: Approval::Ask,
            allowlist: vec![],
            always_allow: vec![],
            ai_review: false,
            git: None,
            agent_settings: Default::default(),
        },
        workspace: WorkspaceSpec {
            repo: None,
            cd_path: Some(cd_path.to_string_lossy().into_owned()),
            protect_base: false,
            extra_dirs: vec![],
            extra_repos: vec![],
            allow_worktree: None,
            ..Default::default()
        },
        resume_session_id: None,
        new_session_reason: None,
        mcp_servers: vec![],
        skills: vec![],
        plugins: vec![],
        hidden_tools: vec![],
        cli_profiles: vec![],
        artifacts: vec![],
        artifact_exclude: vec![],
        command: None,
        sync: None,
        env: Default::default(),
        prompt: RunPrompt {
            text: "hi".into(),
            triggered_by: "u".into(),
            context: vec![ContextMessage {
                seq: 1,
                author: "u".into(),
                kind: "user".into(),
                body: "hi".into(),
                at: "2026-12-16T00:00:00Z".into(),
                attachments: vec![],
            }],
            omitted: 0,
            fallback_context: vec![],
            attachments: vec![],
            quote: None,
        },
    }
}

#[test]
fn custom_mirrors_need_http_urls() {
    let home = tempfile::tempdir().unwrap();
    let custom = |registry: &str| Mirror::Custom { registry: registry.into(), node: "https://n.test/node/".into() };
    assert!(save_mirror(home.path(), custom("registry.test")).is_err());
    assert!(save_mirror(home.path(), custom("ftp://r.test")).is_err());
    assert_eq!(Settings::load(home.path()).unwrap().mirror, Mirror::Npmmirror);
    save_mirror(home.path(), custom(" https://r.test/ ")).unwrap();
    assert_eq!(Settings::load(home.path()).unwrap().mirror, custom("https://r.test/"));
    save_mirror(home.path(), Mirror::Official).unwrap();
    let settings = Settings::load(home.path()).unwrap();
    assert_eq!((settings.mirror, settings.auto_upgrade), (Mirror::Official, true), "other settings kept");
}

#[test]
fn env_needs_valid_names() {
    let home = tempfile::tempdir().unwrap();
    let env = |k: &str| BTreeMap::from([(k.to_string(), "1".to_string())]);
    assert!(save_env(home.path(), env("1BAD")).is_err());
    assert!(save_env(home.path(), env("A-B")).is_err());
    save_env(home.path(), env("GOOD_1")).unwrap();
    let settings = Settings::load(home.path()).unwrap();
    assert_eq!((settings.env, settings.auto_upgrade), (env("GOOD_1"), true), "other settings kept");
}

#[test]
fn dock_preference_is_saved_in_local_settings() {
    let home = tempfile::tempdir().unwrap();
    save_hide_dock_on_close(home.path(), true).unwrap();
    let settings = Settings::load(home.path()).unwrap();
    assert!(settings.hide_dock_on_close);
    assert!(settings.auto_upgrade, "other settings kept");
    save_hide_dock_on_close(home.path(), false).unwrap();
    assert!(!Settings::load(home.path()).unwrap().hide_dock_on_close);
}

#[tokio::test]
async fn set_keep_alive_commit_failure_rolls_back_runtime_mode_and_os_autostart() {
    let home = tempfile::tempdir().unwrap();
    let user_home = tempfile::tempdir().unwrap();
    let install_id = "app-1".to_string();
    Settings::update(home.path(), |s| {
        s.install_id = Some(install_id.clone());
        s.keep_alive_on_quit = false;
        s.auto_connect_at_login = Some(true);
        s.autostart_migration_version = 1;
        Ok(())
    })
    .unwrap();
    test_cfg().save_to(home.path()).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let lock = Lock::acquire(home.path()).unwrap();
    let server = ControlServer::bind(
        home.path(),
        ControlServerConfig {
            origin: DaemonOrigin::DesktopManaged,
            install_id: Some(install_id.clone()),
            initial_mode: RuntimeMode::Companion,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let daemon = Arc::new(
        Daemon::start_with_lock(
            lock,
            Options {
                home: home.path().to_path_buf(),
                config: Config::load_from(home.path()).unwrap().unwrap(),
                adapter_cmd: Some("true".into()),
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
                skip_agent_probe: true,
            },
        )
        .unwrap(),
    );
    server.attach_daemon(daemon.clone());

    let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
    let spec = test_spec(home.path(), user_home.path());

    let runner_ok = AdoptionRunner::default();
    let err = switch_mode_with_commit(&host, &spec, Some(true), None, &runner_ok, |_, _| {
        anyhow::bail!("simulated settings save failure")
    })
    .await
    .unwrap_err();
    assert!(err.contains("simulated settings save failure"), "{err}");

    let st = ControlClient::connect(home.path()).await.unwrap().get_state().await.unwrap();
    assert_eq!(st.runtime_mode, RuntimeMode::Companion, "runtime_mode must roll back to Companion");
    assert!(!spec.desktop_plist_path().exists(), "OS autostart plist must roll back");
    assert!(!Settings::load(home.path()).unwrap().keep_alive_on_quit);
    assert!(!mode_tx_path(home.path()).exists());

    let spec_linux = DesktopSpec { platform: Platform::Linux, ..spec.clone() };
    let unit_dir = spec_linux.desktop_unit_path();
    std::fs::create_dir_all(&unit_dir).unwrap();
    std::fs::write(unit_dir.join("locked"), b"x").unwrap();
    let runner_fail = AdoptionRunner { fail_disable: true, ..Default::default() };
    set_last_reg_error(None);
    let err2 = switch_mode_with_commit(&host, &spec_linux, Some(true), None, &runner_fail, |_, _| {
        anyhow::bail!("simulated commit fail 2")
    })
    .await
    .unwrap_err();
    assert!(err2.contains("simulated commit fail 2"), "{err2}");
    assert!(mode_tx_path(home.path()).is_file(), "mode-tx.json must remain when OS rollback fails");
    assert!(last_reg_error().is_some(), "rollback failure diagnostic must be recorded");
    set_last_reg_error(None);

    daemon.shutdown_handle().request();
    let _ = daemon.wait_shared().await;
    drop(server);
    drop(listener);
}

#[tokio::test]
async fn adopt_external_service_validates_idle_and_shuts_down_before_os_uninstall() {
    // Case A: Late workload arrives after initial probe -> abort BEFORE bootout; external daemon keeps running.
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        let gate = daemon.intake_gate();
        let gate_hook = gate.clone();
        let run = sample_run("r-late", home.path());
        let err = adopt_external_service_with_hook(&host, &spec, &runner, move || async move {
            // Pause briefly then enqueue RunStart so IntakeGate reports busy workload before atomic shutdown.
            gate_hook.pause();
            gate_hook.dispatch_or_defer(ServerToDaemon::RunStart(Box::new(run)), |_| {});
        })
        .await
        .unwrap_err();
        assert!(!err.is_empty());
        assert!(
            !runner.calls.lock().unwrap().iter().any(|c| c.contains("bootout") || c.contains("disable")),
            "OS uninstall MUST NOT run when workload arrives before atomic IPC shutdown: {:?}",
            *runner.calls.lock().unwrap()
        );
        assert!(spec.external_plist_path().is_file(), "external plist must stay intact");
        assert!(ControlClient::connect(home.path()).await.is_ok(), "external daemon must remain alive");
        assert!(Settings::load(home.path()).unwrap().auto_connect_at_login.is_none());

        gate.resume();
        daemon.shutdown_handle().request();
        let _ = daemon.wait_shared().await;
        drop(server);
    }

    // Case B: External instance replaced mid-adoption -> abort BEFORE bootout; replacement daemon survives.
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock1 = Lock::acquire(home.path()).unwrap();
        let server1 = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon1 = Arc::new(
            Daemon::start_with_lock(
                lock1,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server1.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server1.attach_daemon(daemon1.clone());

        let replacement_server = Arc::new(StdMutex::new(None::<ControlServer>));
        let replacement_daemon = Arc::new(StdMutex::new(None::<Arc<Daemon>>));
        let repl_s = Arc::clone(&replacement_server);
        let repl_d = Arc::clone(&replacement_daemon);
        let h_path = home.path().to_path_buf();

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        let err = adopt_external_service_with_hook(&host, &spec, &runner, move || async move {
            daemon1.shutdown_handle().request();
            let _ = daemon1.wait_shared().await;
            drop(server1);

            let lock2 = acquire_lock_retry(&h_path);
            let server2 = ControlServer::bind(
                &h_path,
                ControlServerConfig {
                    origin: DaemonOrigin::CliService,
                    install_id: None,
                    initial_mode: RuntimeMode::KeepAlive,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            let daemon2 = Arc::new(
                Daemon::start_with_lock(
                    lock2,
                    Options {
                        home: h_path,
                        config: test_cfg(),
                        adapter_cmd: Some("true".into()),
                        self_upgrade: false,
                        attach_gate: Some(server2.attach_gate()),
                        candidate_verify: false,
                        skip_agent_probe: true,
                    },
                )
                .unwrap(),
            );
            server2.attach_daemon(daemon2.clone());
            *repl_s.lock().unwrap() = Some(server2);
            *repl_d.lock().unwrap() = Some(daemon2);
        })
        .await
        .unwrap_err();
        assert!(!err.is_empty());
        assert!(
            !runner.calls.lock().unwrap().iter().any(|c| c.contains("bootout") || c.contains("disable")),
            "OS uninstall MUST NOT run after instance replacement: {:?}",
            *runner.calls.lock().unwrap()
        );
        assert!(ControlClient::connect(home.path()).await.is_ok(), "replacement instance B must stay alive");

        let d2 = replacement_daemon.lock().unwrap().take().unwrap();
        d2.shutdown_handle().request();
        let _ = d2.wait_shared().await;
        drop(replacement_server.lock().unwrap().take());
    }

    // Case C: Normal adoption where IPC vanishes during shutdown / bootout -> succeeds & removes external plist.
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner {
            remove_discovery_on_bootout: Some(home.path().to_path_buf()),
            ..Default::default()
        };
        adopt_external_service_with_hook(&host, &spec, &runner, || async {})
            .await
            .expect("normal adoption must succeed even if bootout removes discovery IPC");
        assert!(!spec.external_plist_path().exists());
        assert!(spec.desktop_plist_path().is_file());
        let saved = Settings::load(home.path()).unwrap();
        assert!(saved.keep_alive_on_quit);
        assert_eq!(saved.auto_connect_at_login, Some(true));
        let _ = daemon.wait_shared().await;
        drop(server);
        let calls = runner.calls.lock().unwrap().clone();
        assert!(calls.iter().any(|c| c.contains("bootout")));
        assert!(calls.iter().any(|c| c.contains(DESKTOP_LABEL)));
    }
}

#[tokio::test]
async fn concurrent_keep_alive_and_auto_connect_stay_consistent() {
    for first_master in [true, false] {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            s.keep_alive_on_quit = true;
            s.auto_connect_at_login = Some(false);
            s.autostart_migration_version = 1;
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::DesktopManaged,
                install_id: Some("app-1".into()),
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        if first_master {
            let (r1, r2) = tokio::join!(
                switch_mode_with_commit(&host, &spec, Some(false), None, &runner, gonggong::desktop_autostart::commit_mode_switch),
                switch_mode_with_commit(&host, &spec, None, Some(true), &runner, gonggong::desktop_autostart::commit_mode_switch),
            );
            r1.unwrap();
            r2.unwrap();
        } else {
            let (r2, r1) = tokio::join!(
                switch_mode_with_commit(&host, &spec, None, Some(true), &runner, gonggong::desktop_autostart::commit_mode_switch),
                switch_mode_with_commit(&host, &spec, Some(false), None, &runner, gonggong::desktop_autostart::commit_mode_switch),
            );
            r1.unwrap();
            r2.unwrap();
        }

        let st = ControlClient::connect(home.path()).await.unwrap().get_state().await.unwrap();
        let saved = Settings::load(home.path()).unwrap();
        assert!(!saved.keep_alive_on_quit, "master KeepAlive=false must persist");
        assert_eq!(saved.auto_connect_at_login, Some(true), "child AutoConnect=true must persist");
        assert_eq!(st.runtime_mode, RuntimeMode::Companion, "runtime_mode must match persisted KeepAlive=false");
        assert!(!spec.desktop_plist_path().exists(), "Companion mode must not leave login plist active");

        daemon.shutdown_handle().request();
        let _ = daemon.wait_shared().await;
        drop(server);
    }
}

#[tokio::test]
async fn adopt_external_service_rejects_non_service_origins_and_foreign_home() {
    // Part A: Stale external plist + running CliRun / Unknown / other DesktopManaged daemon must refuse adoption!
    for (origin, other_install_id) in [
        (DaemonOrigin::CliRun, None),
        (DaemonOrigin::Unknown, None),
        (DaemonOrigin::DesktopManaged, Some("other-desktop-app".to_string())),
    ] {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin,
                install_id: other_install_id,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        let err = adopt_external_service_with_hook(&host, &spec, &runner, || async {})
            .await
            .expect_err("must reject non-CliService running daemon");
        assert!(!err.is_empty());
        assert!(
            !runner.calls.lock().unwrap().iter().any(|c| c.contains("bootout") || c.contains("disable")),
            "must NOT run OS uninstall when origin is {origin:?}: {:?}",
            *runner.calls.lock().unwrap()
        );
        assert!(spec.external_plist_path().is_file(), "external plist must remain intact");
        assert!(ControlClient::connect(home.path()).await.is_ok(), "{origin:?} daemon must stay alive");

        daemon.shutdown_handle().request();
        let _ = daemon.wait_shared().await;
        drop(server);
    }

    // Part B: External plist pointing to a different GONGGONG_HOME must be rejected before stopping CliService daemon.
    {
        let home = tempfile::tempdir().unwrap();
        let other_home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        let foreign_cli_spec = gonggong::autostart::Spec {
            os: gonggong::autostart::Os::Macos,
            user_home: user_home.path().to_path_buf(),
            home: other_home.path().to_path_buf(),
            exe: PathBuf::from("/usr/local/bin/gg"),
            path: "/usr/bin:/bin".into(),
            gonggong_home: Some(other_home.path().to_string_lossy().into_owned()),
            uid: 501,
        };
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_plist_path(), gonggong::autostart::plist(&foreign_cli_spec)).unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        let err = adopt_external_service_with_hook(&host, &spec, &runner, || async {})
            .await
            .expect_err("must reject external plist pointing to another GONGGONG_HOME");
        assert!(!err.is_empty());
        assert!(spec.external_plist_path().is_file(), "foreign external plist must stay intact");
        assert!(ControlClient::connect(home.path()).await.is_ok(), "running daemon must not be stopped");

        // Server-side enforcement: direct shutdown_for_unbind_expected with CliService against a CliRun
        // daemon returns UnauthorizedOrigin even if instance_id matches or wasn't checked.
        let direct_err = ControlClient::connect(home.path())
            .await
            .unwrap()
            .shutdown_for_unbind_expected(true, None, true, None, Some(DaemonOrigin::CliRun))
            .await
            .unwrap_err();
        assert_eq!(direct_err.code(), Some(gonggong::control::ControlErrorCode::UnauthorizedOrigin));

        daemon.shutdown_handle().request();
        let _ = daemon.wait_shared().await;
        drop(server);
    }

    // Part C: Mid-probe replacement from CliService -> CliRun must fail shutdown check and keep CliRun alive.
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock1 = Lock::acquire(home.path()).unwrap();
        let server1 = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon1 = Arc::new(
            Daemon::start_with_lock(
                lock1,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server1.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server1.attach_daemon(daemon1.clone());

        let repl_server = Arc::new(StdMutex::new(None::<ControlServer>));
        let repl_daemon = Arc::new(StdMutex::new(None::<Arc<Daemon>>));
        let rs = Arc::clone(&repl_server);
        let rd = Arc::clone(&repl_daemon);
        let h_path = home.path().to_path_buf();
        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner::default();
        let err = adopt_external_service_with_hook(&host, &spec, &runner, move || async move {
            daemon1.shutdown_handle().request();
            let _ = daemon1.wait_shared().await;
            drop(server1);
            let lock2 = acquire_lock_retry(&h_path);
            let s2 = ControlServer::bind(
                &h_path,
                ControlServerConfig {
                    origin: DaemonOrigin::CliRun,
                    install_id: None,
                    initial_mode: RuntimeMode::KeepAlive,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            let d2 = Arc::new(
                Daemon::start_with_lock(
                    lock2,
                    Options {
                        home: h_path,
                        config: test_cfg(),
                        adapter_cmd: Some("true".into()),
                        self_upgrade: false,
                        attach_gate: Some(s2.attach_gate()),
                        candidate_verify: false,
                        skip_agent_probe: true,
                    },
                )
                .unwrap(),
            );
            s2.attach_daemon(d2.clone());
            *rs.lock().unwrap() = Some(s2);
            *rd.lock().unwrap() = Some(d2);
        })
        .await
        .expect_err("mid-probe replacement with CliRun must be rejected");
        assert!(!err.is_empty());
        assert!(ControlClient::connect(home.path()).await.is_ok(), "CliRun replacement must remain alive");

        let d2 = repl_daemon.lock().unwrap().take().unwrap();
        d2.shutdown_handle().request();
        let _ = d2.wait_shared().await;
        drop(repl_server.lock().unwrap().take());
    }
}

#[tokio::test]
async fn adopt_external_service_rolls_back_after_corrupt_settings_and_releases_daemon_lock_before_restore() {
    // Case A: Desktop bootstrap failure AFTER daemon.lock is held drops daemon.lock BEFORE restarting external service!
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner {
            fail_contains: Some((DESKTOP_LABEL.into(), "desktop bootstrap denied".into())),
            require_lock_free_on_external_bootstrap: Some(home.path().to_path_buf()),
            ..Default::default()
        };
        set_last_reg_error(None);
        let err = adopt_external_service_with_hook(&host, &spec, &runner, || async {})
            .await
            .expect_err("desktop bootstrap failure must abort adoption");
        assert!(err.contains("desktop bootstrap denied"), "{err}");
        assert!(
            !err.contains("daemon.lock still held") && !err.contains("恢复原服务失败"),
            "rollback must run AFTER releasing daemon.lock so external bootstrap can acquire it: {err}"
        );
        assert!(
            !*runner.saw_lock_held_on_external_bootstrap.lock().unwrap(),
            "daemon.lock MUST already be dropped before external service rollback runs"
        );
        assert_eq!(std::fs::read_to_string(spec.external_plist_path()).unwrap(), "<plist>external</plist>");
        assert!(
            runner
                .calls
                .lock()
                .unwrap()
                .iter()
                .any(|c| c.contains("launchctl bootstrap") && c.contains("com.gonggong.daemon.plist"))
        );
        assert!(last_reg_error().is_none(), "clean rollback must not record rollback failure: {:?}", last_reg_error());

        let _ = daemon.wait_shared().await;
        drop(server);
    }

    // Case B: Corrupt settings.json during adoption triggers rollback (and rollback failure is surfaced + recorded).
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let spec = test_spec(home.path(), user_home.path());
        std::fs::create_dir_all(spec.external_plist_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_plist_path(), "<plist>external</plist>").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let lock = Lock::acquire(home.path()).unwrap();
        let server = ControlServer::bind(
            home.path(),
            ControlServerConfig {
                origin: DaemonOrigin::CliService,
                install_id: None,
                initial_mode: RuntimeMode::KeepAlive,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let daemon = Arc::new(
            Daemon::start_with_lock(
                lock,
                Options {
                    home: home.path().to_path_buf(),
                    config: test_cfg(),
                    adapter_cmd: Some("true".into()),
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
                    skip_agent_probe: true,
                },
            )
            .unwrap(),
        );
        server.attach_daemon(daemon.clone());

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner {
            fail_contains: Some(("com.gonggong.daemon.plist".into(), "external restore bootstrap denied".into())),
            ..Default::default()
        };
        let h_path = home.path().to_path_buf();
        set_last_reg_error(None);
        let err = adopt_external_service_with_hook(&host, &spec, &runner, move || async move {
            // Corrupt settings after prepare_external_service_adoption so commit_desktop_side_of_adoption fails.
            std::fs::write(h_path.join("settings.json"), "{corrupt").unwrap();
        })
        .await
        .expect_err("corrupt settings + failed rollback must return explicit combined error");
        assert!(
            err.contains("external restore bootstrap denied") && last_reg_error().is_some(),
            "rollback failure must be surfaced and recorded in last_reg_error: {err}"
        );
        set_last_reg_error(None);

        let _ = daemon.wait_shared().await;
        drop(server);
    }

    // Case C: Linux NotRunning adoption holds daemon.lock, fails on initial daemon-reload -> drops daemon.lock
    // BEFORE restoring & re-enabling external systemd unit.
    {
        let home = tempfile::tempdir().unwrap();
        let user_home = tempfile::tempdir().unwrap();
        let mut spec = test_spec(home.path(), user_home.path());
        spec.platform = Platform::Linux;
        std::fs::create_dir_all(spec.external_unit_path().parent().unwrap()).unwrap();
        std::fs::write(&spec.external_unit_path(), "[Service]\n").unwrap();
        Settings::update(home.path(), |s| {
            s.install_id = Some("app-1".into());
            Ok(())
        })
        .unwrap();
        test_cfg().save_to(home.path()).unwrap();

        let host = Host::new(home.path().to_path_buf(), Arc::new(|_| {}));
        let runner = AdoptionRunner {
            fail_once_prefix: StdMutex::new(Some(("systemctl --user daemon-reload".into(), "transient reload fail".into()))),
            require_lock_free_on_external_bootstrap: Some(home.path().to_path_buf()),
            ..Default::default()
        };
        set_last_reg_error(None);
        let err = adopt_external_service_with_hook(&host, &spec, &runner, || async {})
            .await
            .expect_err("initial daemon-reload failure must abort adoption");
        assert!(err.contains("transient reload fail"), "{err}");
        assert!(
            !*runner.saw_lock_held_on_external_bootstrap.lock().unwrap(),
            "daemon.lock MUST be dropped before restarting restored Linux external service"
        );
        assert_eq!(std::fs::read_to_string(spec.external_unit_path()).unwrap(), "[Service]\n");
        let calls = runner.calls.lock().unwrap();
        assert!(calls.iter().any(|c| c == "systemctl --user enable --now gonggong.service"), "{calls:?}");
        assert!(last_reg_error().is_none(), "clean rollback must not leave registration error: {:?}", last_reg_error());
    }
}
