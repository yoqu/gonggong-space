use super::Result;
use crate::host::{Host, Snapshot};
use crate::i18n::tr;
use gonggong::config::Config;
use gonggong::protocol::{AgentKind, MachineInfo, PROTOCOL_VERSION};
use serde::Serialize;
use tauri::{AppHandle, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    protocol: u32,
    machine: MachineInfo,
    /// `None` until bound.
    owner_name: Option<String>,
    server: Option<String>,
    workspaces_dir: String,
    backups_dir: String,
    adapters: Vec<Adapter>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Adapter {
    kind: AgentKind,
    package: &'static str,
    version: &'static str,
}

#[tauri::command]
pub fn app_info(host: State<'_, Host>) -> Result<AppInfo> {
    let config = Config::load().map_err(|e| e.to_string())?;
    Ok(build_app_info(&host.home, config.as_ref()))
}

fn build_app_info(home: &std::path::Path, config: Option<&Config>) -> AppInfo {
    AppInfo {
        version: gonggong::upgrade::CURRENT,
        protocol: PROTOCOL_VERSION,
        machine: gonggong::bind::machine_info(),
        owner_name: config.map(|c| c.owner_name.clone()),
        server: config.map(|c| c.server.clone()),
        workspaces_dir: gonggong::layout::root(home).display().to_string(),
        backups_dir: home.join("backups").display().to_string(),
        adapters: gonggong::engine::ADAPTERS
            .iter()
            .map(|&(kind, package, version)| Adapter { kind, package, version })
            .collect(),
    }
}

/// The frontend's language (`gg.locale`), sent at startup: native texts and the in-process daemon follow it.
#[tauri::command]
pub fn set_locale(locale: String, app: AppHandle) -> Result<()> {
    gonggong::i18n::set_locale(gonggong::i18n::resolve(&locale));
    crate::localize(&app).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn snapshot(host: State<'_, Host>) -> Snapshot {
    host.snapshot()
}

/// 已连接 pill: the bound server's web app in the default browser (its own sign-in, no token handed over).
#[tauri::command]
pub fn open_web(app: AppHandle) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let config = Config::load().map_err(|e| e.to_string())?.ok_or(tr!("尚未绑定"))?;
    app.opener().open_url(format!("{}/", config.server.trim_end_matches('/')), None::<&str>).map_err(|e| e.to_string())
}

fn validate_external_url(url: &str) -> Result<String> {
    gonggong::agent_login::validate_http_url(url).ok_or_else(|| tr!("仅支持打开 http/https 链接").to_string())
}

/// Opens an external `http://` or `https://` URL (e.g. an agent OAuth login page) in the system browser.
#[tauri::command]
pub fn open_external_url(url: String, app: AppHandle) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let valid = validate_external_url(&url)?;
    app.opener().open_url(valid, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::validate_external_url;

    #[test]
    fn external_url_rejects_non_http_and_malformed_inputs() {
        assert_eq!(
            validate_external_url("https://copilot.tencent.com/oauth?state=1").as_deref(),
            Ok("https://copilot.tencent.com/oauth?state=1")
        );
        assert!(validate_external_url("http://127.0.0.1:8080/cb").is_ok());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://example.com/\r\ncalc").is_err());
        assert!(validate_external_url("https://example.com/\"&calc").is_err());
    }

    #[test]
    fn app_info_uses_layout_root_for_workspaces_and_keeps_backups_in_home() {
        use std::path::Path;

        let user = Path::new("/Users/wl");
        let default_home = user.join(".gonggong");
        let info = super::build_app_info(&default_home, None);
        assert_eq!(info.workspaces_dir, user.join("gonggong").join("workspaces").display().to_string());
        assert_eq!(info.backups_dir, default_home.join("backups").display().to_string());

        let custom_home = Path::new("/tmp").join("gg-custom-home");
        let custom_info = super::build_app_info(&custom_home, None);
        assert_eq!(custom_info.workspaces_dir, custom_home.join("named").display().to_string());
        assert_eq!(custom_info.backups_dir, custom_home.join("backups").display().to_string());
    }
}
