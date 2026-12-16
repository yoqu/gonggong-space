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
    remove_discovery_on_bootout: Option<std::path::PathBuf>,
}

impl Runner for AdoptionRunner {
    fn run(&self, program: &str, args: &[&str]) -> std::io::Result<Output> {
        self.calls.lock().unwrap().push(format!("{program} {}", args.join(" ")));
        if self.fail_disable && (args.contains(&"bootout") || args.contains(&"disable")) {
            return Ok(Output { ok: false, stdout: String::new(), stderr: "os rollback denied".into() });
        }
        if args.contains(&"bootout")
            && let Some(home) = &self.remove_discovery_on_bootout
        {
            let _ = std::fs::remove_file(gonggong::control::discovery_path(home));
        }
        Ok(Output { ok: true, stdout: String::new(), stderr: String::new() })
    }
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
                adapter_cmd: None,
                self_upgrade: false,
                attach_gate: None,
                candidate_verify: false,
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
                    adapter_cmd: None,
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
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
                    adapter_cmd: None,
                    self_upgrade: false,
                    attach_gate: Some(server1.attach_gate()),
                    candidate_verify: false,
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

            let lock2 = Lock::acquire(&h_path).unwrap();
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
                        adapter_cmd: None,
                        self_upgrade: false,
                        attach_gate: Some(server2.attach_gate()),
                        candidate_verify: false,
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
                    adapter_cmd: None,
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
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
                    adapter_cmd: None,
                    self_upgrade: false,
                    attach_gate: Some(server.attach_gate()),
                    candidate_verify: false,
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
