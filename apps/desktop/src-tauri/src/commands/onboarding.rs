use super::Result;
use crate::host::Host;
use gonggong::bind::Link;
use gonggong::config::Trust;
use tauri::{AppHandle, State};

/// The 接入链接 or `gg login` command pasted, opened or found on the clipboard; binding waits for 绑定 (plan J3).
#[tauri::command]
pub fn parse_link(input: String) -> Result<Link> {
    gonggong::bind::parse_link(&input).map_err(|e| format!("{e:#}"))
}

/// Exchanges the bind code for this machine's token, like `gg login`.
#[tauri::command]
pub async fn login(app: AppHandle, host: State<'_, Host>, server: String, code: String, fingerprint: Option<String>) -> Result<()> {
    let machine = gonggong::bind::machine_info();
    let trust = fingerprint.map_or(Ok(Trust::System), |fp| Trust::fingerprint(&fp)).map_err(|e| format!("{e:#}"))?;
    let (config, _) = gonggong::bind::login(&server, &code, machine, trust).await.map_err(|e| format!("{e:#}"))?;
    {
        let _bind = gonggong::config::bind_lock(&host.home).map_err(|e| e.to_string())?;
        config.save_to(&host.home).map_err(|e| e.to_string())?;
        gonggong::supervisor::SupervisorPaused::clear(&host.home);
        gonggong::supervisor::UnbindIntent::clear(&host.home);
        let _ = gonggong::config::LastFatal::clear(&host.home);
    }
    if let Ok(spec) = super::settings::desktop_spec() {
        let legacy = super::settings::TauriLegacyAutostart(&app);
        if let Ok(outcome) = gonggong::desktop_autostart::apply_after_first_bind(&spec, &legacy, &gonggong::autostart::System) {
            super::settings::set_last_reg_error(outcome.registration_error);
        }
    }
    crate::quit::refresh_tray_quit(&app);
    Ok(())
}

/// Connecting reports the detected agents in hello. Async so it runs inside the runtime the daemon needs.
#[tauri::command]
pub async fn start_daemon(host: State<'_, Host>) -> Result<()> {
    host.start()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_links_for_the_page() {
        let link = parse_link("gonggong://bind?server=https%3A%2F%2Fg.corp&code=k7qm-4x2p".into()).unwrap();
        let json = serde_json::to_value(link).unwrap();
        assert_eq!(json, serde_json::json!({ "server": "https://g.corp", "code": "K7QM-4X2P" }));
        assert!(parse_link("K7QM-4X2P".into()).is_err());
    }
}
