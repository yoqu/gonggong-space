//! Child processes. On Windows each console program started from the desktop app (a GUI process without a console)
//! would open a console window of its own; these start it without one.

use std::ffi::OsStr;
use std::io::Read;
use std::time::{Duration, Instant};

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Target soft open-file limit (`RLIMIT_NOFILE`). macOS GUI apps launched by launchd inherit a soft limit of 256,
/// which concurrent bot sessions and git scans exhaust; 10240 matches macOS `OPEN_MAX` and avoids slowing down child
/// processes that iterate up to `rlim_cur` when `rlim_max` is huge on Linux.
pub const NOFILE_TARGET: u64 = 10_240;

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn nofile_target(cur: u64, max: libc::rlim_t) -> Option<u64> {
    let ceiling = if max == libc::RLIM_INFINITY { NOFILE_TARGET } else { (max as u64).min(NOFILE_TARGET) };
    (cur < ceiling).then_some(ceiling)
}

/// Raises the process soft `RLIMIT_NOFILE` to at least `min(hard, NOFILE_TARGET)` without lowering a higher limit.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn raise_nofile_limit() -> std::io::Result<u64> {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: `limit` is a valid mutable pointer for `getrlimit`.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let Some(target) = nofile_target(limit.rlim_cur as u64, limit.rlim_max) else {
        return Ok(limit.rlim_cur as u64);
    };
    limit.rlim_cur = target as libc::rlim_t;
    // SAFETY: `limit` is valid and `target <= rlim_max`.
    if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(target)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn raise_nofile_limit() -> std::io::Result<u64> {
    Ok(0)
}

pub fn command(program: impl AsRef<OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, CREATE_NO_WINDOW);
    cmd
}

pub fn async_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    tokio::process::Command::from(command(program))
}

/// Stdout of a short-lived `cmd` (a `--version` probe), or None if it fails or outlives `limit`: then it is killed, so
/// a hung CLI cannot stall detection. Its output must fit the pipe buffer.
pub fn stdout_within(cmd: &mut std::process::Command, limit: Duration) -> Option<String> {
    run_within(cmd, limit, false)
}

/// Combined stdout + stderr of a short-lived `cmd` (e.g. `claude auth status` / `codex login status`), killed past
/// `limit`. Output must fit the pipe buffer.
pub fn output_within(cmd: &mut std::process::Command, limit: Duration) -> Option<String> {
    run_within(cmd, limit, true)
}

fn run_within(cmd: &mut std::process::Command, limit: Duration, with_stderr: bool) -> Option<String> {
    use std::process::Stdio;
    let stderr = if with_stderr { Stdio::piped() } else { Stdio::null() };
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(stderr).spawn().ok()?;
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut out = vec![];
    child.stdout.take()?.read_to_end(&mut out).ok()?;
    if with_stderr && let Some(mut err) = child.stderr.take() {
        let _ = err.read_to_end(&mut out);
    }
    Some(String::from_utf8_lossy(&out).into_owned())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_hung_program_is_killed_at_the_limit() {
        let mut echo = command("sh");
        echo.args(["-c", "echo 1.2.3"]);
        assert_eq!(stdout_within(&mut echo, Duration::from_secs(5)).as_deref(), Some("1.2.3\n"));
        let at = Instant::now();
        let mut hung = command("sleep");
        hung.arg("30");
        assert_eq!(stdout_within(&mut hung, Duration::from_millis(200)), None);
        assert!(at.elapsed() < Duration::from_secs(5));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn nofile_target_raises_low_limits_and_respects_ceiling() {
        assert_eq!(nofile_target(256, libc::RLIM_INFINITY), Some(NOFILE_TARGET));
        assert_eq!(nofile_target(256, 4096), Some(4096));
        assert_eq!(nofile_target(NOFILE_TARGET, libc::RLIM_INFINITY), None);
        assert_eq!(nofile_target(NOFILE_TARGET + 1, libc::RLIM_INFINITY), None);
        assert_eq!(nofile_target(256, 256), None);
    }
}
