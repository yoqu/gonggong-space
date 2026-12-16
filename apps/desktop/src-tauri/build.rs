use std::path::{Path, PathBuf};

fn main() {
    ensure_external_sidecar();
    tauri_build::build();
}

fn ensure_external_sidecar() {
    let target = std::env::var("TARGET").expect("TARGET set by Cargo");
    let suffix = if target.contains("windows") { ".exe" } else { "" };
    let manifest_dir = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let sidecar = manifest_dir.join("binaries").join(format!("gg-{target}{suffix}"));
    println!("cargo:rerun-if-env-changed=GONGGONG_REQUIRE_SIDECAR");
    println!("cargo:rerun-if-changed={}", sidecar.display());

    if std::env::var("GONGGONG_REQUIRE_SIDECAR").as_deref() == Ok("1") {
        assert!(
            sidecar.is_file() && !is_stub(&sidecar),
            "GONGGONG_REQUIRE_SIDECAR=1 requires a non-stub gg binary at {}",
            sidecar.display()
        );
        return;
    }

    if !sidecar.exists() {
        if let Some(parent) = sidecar.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&sidecar, b"GONGGONG_DEV_STUB\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&sidecar, std::fs::Permissions::from_mode(0o755));
        }
    }
}

fn is_stub(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return true;
    };
    bytes.is_empty() || bytes.starts_with(b"GONGGONG_DEV_STUB")
}
