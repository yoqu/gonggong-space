//! Keeps the desktop App Nap test tied to `Info.plist` while runtime App Nap exemption lives in `gonggong::app_nap`.

#[allow(unused_imports)]
pub use gonggong::app_nap::{Guard, prevent};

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
