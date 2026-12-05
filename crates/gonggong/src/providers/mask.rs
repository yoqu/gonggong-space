//! Masking and host helpers for provider credentials and URLs.
use crate::agent_settings;
use std::collections::BTreeMap;

/// Keys leave the machine as their last 4 characters at most; short ones not at all.
pub fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        return "****".into();
    }
    format!("****{}", chars[chars.len() - 4..].iter().collect::<String>())
}

/// Secret-looking variables ([`agent_settings::secret_env`]) masked like the key.
pub fn mask_env(env: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    env.iter().map(|(k, v)| (k.clone(), if agent_settings::secret_env(k) { mask_key(v) } else { v.clone() })).collect()
}

/// `input` as sent back from a view: a secret variable still carrying its masked value keeps the stored one.
pub fn unmask_env(input: BTreeMap<String, String>, stored: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    input
        .into_iter()
        .map(|(k, v)| match stored.get(&k) {
            Some(old) if agent_settings::secret_env(&k) && v == mask_key(old) => (k, old.clone()),
            _ => (k, v),
        })
        .collect()
}

pub fn env_name(k: &str) -> bool {
    k.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A proxy leaves the machine with its password masked.
pub fn mask_proxy(proxy: &str) -> String {
    match url::Url::parse(proxy) {
        Ok(mut u) if u.password().is_some() => {
            let _ = u.set_password(Some("****"));
            u.to_string().trim_end_matches('/').to_string()
        }
        _ => proxy.to_string(),
    }
}

/// The host (and explicit port) of a URL, what tells one vendor from another; the URL itself when unparsable.
pub fn host(url: &str) -> String {
    match url::Url::parse(url.trim()) {
        Ok(u) => match (u.host_str(), u.port()) {
            (Some(h), Some(p)) => format!("{}:{p}", h.to_ascii_lowercase()),
            (Some(h), None) => h.to_ascii_lowercase(),
            _ => url.trim().to_string(),
        },
        Err(_) => url.trim().trim_end_matches('/').to_string(),
    }
}
