//! Raising the process open-file soft limit (`RLIMIT_NOFILE`). Its own binary so temporarily lowering the soft limit
//! to macOS's GUI default (256) cannot affect other tests running in parallel.
#![cfg(any(target_os = "macos", target_os = "linux"))]

#[test]
fn raises_low_soft_limit_without_lowering_a_higher_one() {
    let mut orig = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: valid mutable rlimit pointer.
    assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut orig) }, 0);
    if orig.rlim_max <= 256 {
        return;
    }

    let low = libc::rlimit { rlim_cur: 256, rlim_max: orig.rlim_max };
    // SAFETY: 256 <= rlim_max, lowering soft limit never requires privileges.
    assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &low) }, 0);

    let expected = if orig.rlim_max == libc::RLIM_INFINITY {
        gonggong::proc::NOFILE_TARGET
    } else {
        (orig.rlim_max as u64).min(gonggong::proc::NOFILE_TARGET)
    };
    let raised = gonggong::proc::raise_nofile_limit().expect("raise_nofile_limit should succeed");
    assert_eq!(raised, expected);

    let mut after = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: valid mutable rlimit pointer.
    assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut after) }, 0);
    assert_eq!(after.rlim_cur as u64, expected);

    // A soft limit already above NOFILE_TARGET is never lowered.
    let higher = expected + 1024;
    if orig.rlim_max == libc::RLIM_INFINITY || (orig.rlim_max as u64) >= higher {
        let high = libc::rlimit { rlim_cur: higher as libc::rlim_t, rlim_max: orig.rlim_max };
        // SAFETY: higher <= rlim_max.
        if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &high) } == 0 {
            let kept = gonggong::proc::raise_nofile_limit().expect("raise_nofile_limit should keep higher limit");
            assert_eq!(kept, higher);
        }
    }
}
