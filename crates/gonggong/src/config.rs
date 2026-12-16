use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub fn file_lock(home: &Path, name: &str) -> Result<std::fs::File> {
    std::fs::create_dir_all(home)?;
    let file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(home.join(name))?;
    file.lock()?;
    Ok(file)
}

/// Transaction lock serializing bind/login/unbind/sweep transitions before `daemon.lock`.
pub fn bind_lock(home: &Path) -> Result<std::fs::File> {
    file_lock(home, "bind.lock")
}

/// Stable lowercase SHA-256 digest of a machine token for matching unbind intents against active bindings.
pub fn token_hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Root of all local state (`~/.gonggong`); `GONGGONG_HOME` overrides it so several daemons can share a machine in tests.
pub fn home() -> PathBuf {
    std::env::var_os("GONGGONG_HOME").map(PathBuf::from).unwrap_or_else(|| user_home().join(".gonggong"))
}

pub fn user_home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).expect("HOME is not set")
}

/// Where Claude Code keeps its user config when started plainly: `CLAUDE_CONFIG_DIR`, else `~/.claude`.
pub fn default_claude_dir() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .map_or_else(|| user_home().join(".claude"), PathBuf::from)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub server: String,
    pub token: String,
    pub machine_id: String,
    pub owner_name: String,
    /// The same trust choice is used by every HTTPS/WSS connection to this server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_trust: Option<Trust>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Trust {
    /// No explicit trust: any server certificate is accepted. The name is kept for configs already saved.
    System,
    Fingerprint {
        sha256: String,
    },
    CaFile {
        path: PathBuf,
    },
}

impl Trust {
    pub fn fingerprint(value: &str) -> Result<Self> {
        let value = value.trim();
        let value = value.get(..7).filter(|p| p.eq_ignore_ascii_case("sha256:")).map_or(value, |_| &value[7..]);
        let hex: String = value.chars().filter(|c| *c != ':').collect();
        if hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            anyhow::bail!(crate::t!("证书指纹格式错误，应为 sha256:AB:CD:…（64 位十六进制）"));
        }
        let hex = hex.to_ascii_uppercase();
        let sha256 = hex.as_bytes().chunks(2).map(|p| std::str::from_utf8(p).unwrap()).collect::<Vec<_>>().join(":");
        Ok(Trust::Fingerprint { sha256 })
    }

    pub fn ca_file(path: &Path) -> Result<Self> {
        let path =
            path.canonicalize().with_context(|| crate::t!("无法读取 CA 证书文件 {path}", path = path.display()))?;
        Ok(Trust::CaFile { path })
    }

    pub fn fingerprint_value(&self) -> Option<&str> {
        match self {
            Trust::Fingerprint { sha256 } => Some(sha256),
            _ => None,
        }
    }
}

/// How to (re)bind this computer; names the Web address when this computer already knows it.
pub fn bind_hint(server: Option<&str>) -> String {
    match server {
        Some(url) => {
            crate::t!("打开 {url}，在「电脑与 Bot → 绑定新电脑」复制接入链接，再执行 gg login '<接入链接>'", url = url)
        }
        None => crate::t!("在 Web 端「电脑与 Bot → 绑定新电脑」复制接入链接，再执行 gg login '<接入链接>'").into(),
    }
}

pub fn unbound_hint() -> String {
    crate::t!("尚未绑定：请{hint}", hint = bind_hint(None))
}

impl Config {
    pub fn load() -> Result<Option<Config>> {
        Self::load_from(&home())
    }

    pub fn load_from(home_dir: &Path) -> Result<Option<Config>> {
        let path = home_dir.join("config.json");
        match std::fs::read_to_string(&path) {
            Ok(s) => Ok(Some(serde_json::from_str(&s).with_context(|| {
                crate::t!("配置文件 {path} 格式损坏，请检查或重新登录后绑定", path = path.display())
            })?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn save(&self) -> Result<()> {
        self.save_to(&home())
    }

    pub fn save_to(&self, home_dir: &Path) -> Result<()> {
        std::fs::create_dir_all(home_dir)?;
        let path = home_dir.join("config.json");
        let bytes = serde_json::to_vec_pretty(self)?;
        let tmp = home_dir.join(format!("config.{}.tmp", uuid::Uuid::new_v4()));
        {
            use std::io::Write;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts.open(&tmp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        std::fs::rename(&tmp, &path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        restrict_permissions(&path)?;
        LastFatal::clear(home_dir)
    }

    pub fn remove() -> Result<()> {
        Self::remove_from(&home())
    }

    pub fn remove_from(home_dir: &Path) -> Result<()> {
        match std::fs::remove_file(home_dir.join("config.json")) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    pub fn remove_if_token_matches(home_dir: &Path, expected_token_hash: &str) -> Result<bool> {
        match Self::load_from(home_dir)? {
            Some(cfg) if token_hash(&cfg.token) == expected_token_hash => {
                Self::remove_from(home_dir)?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}

/// Terminal server rejection written right before exiting so the next GUI launch shows it even if the daemon is gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastFatal {
    pub reason: crate::protocol::RejectReason,
    pub message: String,
    pub server: String,
    pub version: String,
    pub at_ms: u64,
    #[serde(default)]
    pub wiped: Vec<String>,
}

impl LastFatal {
    pub fn path(home: &Path) -> PathBuf {
        home.join("last-fatal.json")
    }

    pub fn load(home: &Path) -> Result<Option<Self>> {
        let path = Self::path(home);
        match std::fs::read_to_string(&path) {
            Ok(s) => Ok(Some(serde_json::from_str(&s)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn save(&self, home: &Path) -> Result<()> {
        std::fs::create_dir_all(home)?;
        let path = Self::path(home);
        let bytes = serde_json::to_vec_pretty(self)?;
        let tmp = home.join(format!("last-fatal.{}.tmp", uuid::Uuid::new_v4()));
        {
            use std::io::Write;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts.open(&tmp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        std::fs::rename(&tmp, &path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        restrict_permissions(&path)
    }

    pub fn clear(home: &Path) -> Result<()> {
        match std::fs::remove_file(Self::path(home)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

impl Config {

    /// `http(s)://host` → `ws(s)://host/ws/daemon`
    pub fn ws_url(&self) -> String {
        format!("{}/ws/daemon", self.server.trim_end_matches('/').replacen("http", "ws", 1))
    }

    pub fn tunnel_url(&self) -> String {
        format!("{}/tunnel", self.ws_url())
    }
}

fn default_true() -> bool {
    true
}

/// Local preferences kept across unbinding, in `<home>/settings.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Off = the persistent form of `GONGGONG_NO_AUTO_UPGRADE=1`.
    pub auto_upgrade: bool,
    /// macOS: closing the window leaves only the menu-bar icon.
    pub hide_dock_on_close: bool,
    /// Default on: quitting the desktop client leaves the headless `gg` daemon connected.
    #[serde(default = "default_true")]
    pub keep_alive_on_quit: bool,
    /// Headless login startup preference (`None` until first bind or legacy migration decides).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_connect_at_login: Option<bool>,
    /// Legacy GUI autostart migration version (`0` unmigrated, `>= 1` migrated).
    #[serde(default)]
    pub autostart_migration_version: u32,
    /// True if reading the legacy OS autostart entry failed during upgrade migration.
    #[serde(default)]
    pub autostart_pending_verify: bool,
    /// Stable desktop installation identifier persisted per `<home>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_id: Option<String>,
    /// Where Node and the agent CLIs are downloaded from.
    pub mirror: Mirror,
    /// Extra environment of the agent processes and npm.
    pub env: BTreeMap<String, String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            auto_upgrade: true,
            hide_dock_on_close: false,
            keep_alive_on_quit: true,
            auto_connect_at_login: None,
            autostart_migration_version: 0,
            autostart_pending_verify: false,
            install_id: None,
            mirror: Mirror::default(),
            env: BTreeMap::new(),
        }
    }
}

/// Download source of the managed tools (npm registry and Node binaries); npmmirror by default since the official
/// ones are often unreachable in China.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Mirror {
    #[default]
    Npmmirror,
    Official,
    Custom {
        registry: String,
        node: String,
    },
}

impl Mirror {
    /// npm registry base URL, without a trailing slash.
    pub fn registry(&self) -> &str {
        match self {
            Mirror::Npmmirror => "https://registry.npmmirror.com",
            Mirror::Official => "https://registry.npmjs.org",
            Mirror::Custom { registry, .. } => registry.trim_end_matches('/'),
        }
    }

    /// Base URL of the Node distribution (`<base>/index.json`, `<base>/v<ver>/…`), without a trailing slash.
    pub fn node_dist(&self) -> &str {
        match self {
            Mirror::Npmmirror => "https://npmmirror.com/mirrors/node",
            Mirror::Official => "https://nodejs.org/dist",
            Mirror::Custom { node, .. } => node.trim_end_matches('/'),
        }
    }
}

impl Settings {
    pub fn load(home: &Path) -> Result<Settings> {
        let path = home.join("settings.json");
        match std::fs::read_to_string(&path) {
            Ok(s) => Ok(serde_json::from_str(&s)
                .with_context(|| crate::t!("设置文件 {path} 格式损坏，请检查文件内容", path = path.display()))?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(e.into()),
        }
    }

    pub fn save(&self, home: &Path) -> Result<()> {
        std::fs::create_dir_all(home)?;
        let path = home.join("settings.json");
        let tmp = home.join(format!("settings.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4()));
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, &path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        Ok(())
    }

    pub fn update(home: &Path, f: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
        let _lock = file_lock(home, "settings.lock")?;
        let mut settings = Settings::load(home)?;
        f(&mut settings)?;
        settings.save(home)?;
        Ok(settings)
    }

    pub fn effective_auto_connect(&self) -> bool {
        self.keep_alive_on_quit && self.auto_connect_at_login.unwrap_or(false)
    }

    /// The user's variables for child processes.
    pub fn child_env(&self) -> Vec<(String, String)> {
        self.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
    }
}

#[cfg(unix)]
fn restrict_permissions(path: &std::path::Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn restrict_permissions(_: &std::path::Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Mirror, Settings};

    #[test]
    fn settings_default_to_auto_upgrade_and_round_trip() {
        let home = tempfile::tempdir().unwrap();
        assert!(Settings::load(home.path()).unwrap().auto_upgrade);
        assert!(!Settings::load(home.path()).unwrap().hide_dock_on_close);
        Settings { auto_upgrade: false, ..Settings::default() }.save(home.path()).unwrap();
        assert!(!Settings::load(home.path()).unwrap().auto_upgrade);
    }

    #[test]
    fn dock_preference_round_trips_without_changing_other_settings() {
        let home = tempfile::tempdir().unwrap();
        Settings { hide_dock_on_close: true, ..Settings::default() }.save(home.path()).unwrap();
        let settings = Settings::load(home.path()).unwrap();
        assert!(settings.hide_dock_on_close);
        assert!(settings.auto_upgrade);
    }

    #[test]
    fn mirror_defaults_to_npmmirror_and_round_trips() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join("settings.json"), r#"{"autoUpgrade":false}"#).unwrap();
        let settings = Settings::load(home.path()).unwrap();
        assert_eq!(settings.mirror, Mirror::Npmmirror);
        assert_eq!(settings.mirror.registry(), "https://registry.npmmirror.com");
        assert_eq!(settings.mirror.node_dist(), "https://npmmirror.com/mirrors/node");
        assert_eq!(Mirror::Official.registry(), "https://registry.npmjs.org");
        assert_eq!(Mirror::Official.node_dist(), "https://nodejs.org/dist");

        let custom = Mirror::Custom { registry: "http://r.local/".into(), node: "http://n.local/node/".into() };
        assert_eq!(custom.registry(), "http://r.local");
        assert_eq!(custom.node_dist(), "http://n.local/node");
        Settings { mirror: custom.clone(), ..settings }.save(home.path()).unwrap();
        assert_eq!(Settings::load(home.path()).unwrap().mirror, custom);
    }

    #[test]
    fn child_env_carries_the_user_variables_and_ignores_a_former_global_proxy() {
        let home = tempfile::tempdir().unwrap();
        let old = r#"{"autoUpgrade":true,"proxy":{"url":"http://127.0.0.1:7890"},"env":{"FOO":"1"}}"#;
        std::fs::write(home.path().join("settings.json"), old).unwrap();
        let settings = Settings::load(home.path()).unwrap();
        assert_eq!(settings.child_env(), vec![("FOO".to_string(), "1".to_string())]);
    }

    #[test]
    fn settings_keep_alive_defaults_true_and_effective_auto_connect_follows_master() {
        let home = tempfile::tempdir().unwrap();
        let def = Settings::load(home.path()).unwrap();
        assert!(def.keep_alive_on_quit);
        assert_eq!(def.auto_connect_at_login, None);
        assert_eq!(def.autostart_migration_version, 0);
        assert!(!def.autostart_pending_verify);
        assert!(!def.effective_auto_connect());

        let updated = Settings::update(home.path(), |s| {
            s.auto_connect_at_login = Some(true);
            s.keep_alive_on_quit = false;
            Ok(())
        })
        .unwrap();
        assert!(!updated.effective_auto_connect(), "master off forces effective_auto_connect false");
        assert_eq!(updated.auto_connect_at_login, Some(true), "child preference must remain preserved");

        let restored = Settings::update(home.path(), |s| {
            s.keep_alive_on_quit = true;
            Ok(())
        })
        .unwrap();
        assert!(restored.effective_auto_connect(), "turning master back on restores child preference");
    }

    #[test]
    fn config_save_to_writes_atomically_with_private_permissions() {
        let home = tempfile::tempdir().unwrap();
        let cfg = super::Config {
            server: "https://gg.example".into(),
            token: "mt_atomic".into(),
            machine_id: "m1".into(),
            owner_name: "Tester".into(),
            tls_trust: None,
        };
        cfg.save_to(home.path()).unwrap();
        assert_eq!(super::Config::load_from(home.path()).unwrap(), Some(cfg));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(home.path().join("config.json")).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }
}
