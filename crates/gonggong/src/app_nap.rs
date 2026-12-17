//! Prevents macOS App Nap from throttling the background daemon when no GUI is visible.
//! `NSActivityUserInitiatedAllowingIdleSystemSleep` exempts the process from App Nap CPU, timer and disk I/O
//! throttling while still allowing normal macOS idle system sleep.

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    pub struct Guard(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // SAFETY: `NSProcessInfo` activity tokens are retained objective-c objects balanced by `endActivity` on drop;
    // the daemon holds the token across tasks/threads until shutdown.
    unsafe impl Send for Guard {}
    unsafe impl Sync for Guard {}

    impl Guard {
        pub fn is_active(&self) -> bool {
            !Retained::as_ptr(&self.0).is_null()
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
        }
    }

    pub fn prevent() -> Guard {
        let reason = NSString::from_str("Gonggong background daemon");
        let token = NSProcessInfo::processInfo()
            .beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, &reason);
        Guard(token)
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub struct Guard;

    impl Guard {
        pub fn is_active(&self) -> bool {
            true
        }
    }

    pub fn prevent() -> Guard {
        Guard
    }
}

pub use imp::{Guard, prevent};

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn acquires_macos_app_nap_activity_token() {
        let guard = super::prevent();
        assert!(guard.is_active(), "NSProcessInfo activity token must be held");
    }
}
