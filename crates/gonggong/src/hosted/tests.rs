use super::*;

#[tokio::test]
async fn lines_are_cut_at_the_cap_and_lose_their_endings() {
    let long = "x".repeat(LINE_MAX + 100);
    let input = format!("a\r\n{long}\nb");
    let mut reader = BufReader::with_capacity(1000, input.as_bytes());
    let mut buf = Vec::new();
    let mut got = vec![];
    while read_line(&mut reader, &mut buf).await.unwrap() {
        got.push(String::from_utf8(buf.clone()).unwrap());
    }
    assert_eq!(got, ["a".to_string(), "x".repeat(LINE_MAX), "b".to_string()]);
}

#[tokio::test]
async fn the_log_file_rotates_past_its_cap() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("web.log");
    let (tx, rx) = mpsc::channel(8);
    let writer = tokio::spawn(write_log(rx, path.clone(), tokio::fs::File::create(&path).await.unwrap()));
    let line = "y".repeat(1 << 20);
    for _ in 0..4 {
        tx.send(line.clone()).await.unwrap();
    }
    tx.send("last".into()).await.unwrap();
    drop(tx);
    writer.await.unwrap();
    assert_eq!(std::fs::metadata(path.with_extension("log.1")).unwrap().len(), 4 * ((1 << 20) + 1));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "last\n");
}

#[test]
fn sweep_orphans_skips_recycled_pid_with_mismatched_start_time() {
    let home = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    let mut child = {
        use std::os::unix::process::CommandExt;
        let mut cmd = crate::proc::command("sh");
        cmd.arg("-c").arg("sleep 30").process_group(0).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd.spawn().unwrap()
    };
    #[cfg(windows)]
    let mut child = crate::proc::command("cmd")
        .args(["/C", "timeout /t 30 >nul"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let pid = child.id();
    std::fs::write(home.path().join("services.pids"), format!("{pid}:999999999999\n")).unwrap();

    let services = Services::new(home.path());
    let lock = crate::lock::Lock::acquire(home.path()).unwrap();
    services.sweep_orphans(&lock);

    assert!(!home.path().join("services.pids").exists(), "services.pids must be removed after sweep");
    assert!(child.try_wait().unwrap().is_none(), "recycled PID with mismatched start time must not be killed");
    #[cfg(unix)]
    kill_group(pid, true);
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
#[tokio::test]
async fn concurrent_service_start_during_close_kills_entire_process_group() {
    let home = tempfile::tempdir().unwrap();
    let ws = tempfile::tempdir().unwrap();
    let pid_file = ws.path().join("grandchild.pid");
    let services = Services::new(home.path());

    let entered = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    {
        let pid_file = pid_file.clone();
        let entered = entered.clone();
        let resume = resume.clone();
        services.set_post_spawn_hook(move || async move {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if let Ok(raw) = std::fs::read_to_string(&pid_file)
                    && raw.trim().parse::<u32>().is_ok()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            entered.notify_one();
            resume.notified().await;
        });
    }

    let (out, _rx) = Outbox::channel();
    let scope = Scope {
        group_id: "g1".into(),
        bot_id: "b1".into(),
        run_id: Some("r1".into()),
        root: ws.path().to_path_buf(),
        out,
    };
    let args = StartArgs {
        name: "race".into(),
        command: format!("sleep 30 & echo $! > '{}'; wait", pid_file.display()),
        cwd: None,
        port: None,
        env: HashMap::new(),
    };

    let svc_start = services.clone();
    let start_task = tokio::spawn(async move { svc_start.start(scope, args).await });
    tokio::time::timeout(Duration::from_secs(5), entered.notified())
        .await
        .expect("service start should reach post-spawn hook after grandchild forked");

    let stop_finished = Arc::new(AtomicBool::new(false));
    let svc_stop = services.clone();
    let stop_finished_flag = stop_finished.clone();
    let stop_task = tokio::spawn(async move {
        svc_stop.stop_all().await;
        stop_finished_flag.store(true, Ordering::SeqCst);
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let stopped_while_start_in_flight = stop_finished.load(Ordering::SeqCst);

    resume.notify_one();
    let (stop_res, start_res) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(stop_task, start_task)
    })
    .await
    .expect("close + aborted start must finish promptly");
    stop_res.unwrap();
    let start_res = start_res.unwrap();

    let grandchild_pid: u32 = std::fs::read_to_string(&pid_file)
        .expect("grandchild pid file must exist")
        .trim()
        .parse()
        .expect("grandchild pid must parse");
    let check_alive = |pid: u32| {
        crate::proc::command("kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    let grandchild_alive = check_alive(grandchild_pid);
    if grandchild_alive {
        kill_group(grandchild_pid, true);
        let _ = crate::proc::command("kill").args(["-KILL", &grandchild_pid.to_string()]).status();
    }

    assert!(
        !stopped_while_start_in_flight,
        "stop_all() must wait for in-flight start() before returning"
    );
    assert!(start_res.is_err(), "concurrent start during close must return Err");
    assert!(
        !grandchild_alive,
        "entire process group including forked grandchild pid {grandchild_pid} must be reaped"
    );
}

#[tokio::test]
async fn start_fails_closed_when_job_object_unavailable() {
    let home = tempfile::tempdir().unwrap();
    let ws = tempfile::tempdir().unwrap();
    let marker = ws.path().join("must-not-run");
    let services = Services::with_job_error_for_test(home.path(), "simulated CreateJobObjectW failure");
    let (out, _rx) = Outbox::channel();
    let scope = Scope {
        group_id: "g1".into(),
        bot_id: "b1".into(),
        run_id: Some("r1".into()),
        root: ws.path().to_path_buf(),
        out,
    };
    let err = services
        .start(
            scope,
            StartArgs {
                name: "svc".into(),
                command: format!("touch '{}'", marker.display()),
                cwd: None,
                port: None,
                env: HashMap::new(),
            },
        )
        .await
        .expect_err("service start must fail closed when Job Object creation failed");
    assert!(err.contains("无法创建托管服务作业对象"), "unexpected error: {err}");
    assert!(!marker.exists(), "command must not spawn when Job Object creation failed");
}
