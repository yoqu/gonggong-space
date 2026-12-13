//! Prevents macOS App Nap from throttling the in-process background daemon when the desktop window is hidden.
//! `NSActivityUserInitiatedAllowingIdleSystemSleep` exempts the process from App Nap CPU, timer and disk I/O
//! throttling while still allowing normal macOS idle system sleep.

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    pub struct Guard(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    impl Guard {
        #[cfg(test)]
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

    pub fn prevent() -> Guard {
        Guard
    }
}

pub use imp::prevent;

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn disables_macos_app_nap_in_bundle_plist_and_runtime_activity() {
        let plist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Info.plist");
        let text = std::fs::read_to_string(&plist).expect("src-tauri/Info.plist must exist for macOS bundle");
        assert!(
            text.contains("<key>NSAppSleepDisabled</key>") && text.contains("<true/>"),
            "Info.plist must set NSAppSleepDisabled = true"
        );
        let guard = super::prevent();
        assert!(guard.is_active(), "NSProcessInfo activity token must be held");
    }
}
