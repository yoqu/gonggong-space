//! Live model list fetching for provider endpoints (OpenAI, Anthropic, Gemini, CodeBuddy).
use super::{API_KEY, Store, mask_proxy, validate_proxy};
use crate::protocol::ApiProtocol;
use crate::t;
use anyhow::{Context, Result, bail};
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;
use url::Url;

pub const MAX_MODEL_OPTIONS: usize = 500;
const MAX_MODEL_LEN: usize = 128;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_PAGES: usize = 3;
const ANTHROPIC_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone)]
pub struct FetchModelsInput {
    pub id: Option<String>,
    pub protocol: ApiProtocol,
    pub base_url: String,
    pub api_key: Option<String>,
    pub proxy: Option<String>,
    pub api_key_field: Option<String>,
}

/// Deduplicates, trims, drops empty / oversized entries and caps the list at [`MAX_MODEL_OPTIONS`].
pub fn normalize_model_options(models: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in models {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_MODEL_LEN {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
            if out.len() >= MAX_MODEL_OPTIONS {
                break;
            }
        }
    }
    out
}

/// Fetches the model list offered by a provider endpoint from this machine. When `input.id` is set and the caller
/// omitted `api_key` (or sent back the masked proxy), the stored credentials from `<home>/providers.json` are reused.
pub async fn fetch_models(home: &Path, input: FetchModelsInput) -> Result<Vec<String>> {
    let base_url = input.base_url.trim();
    if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
        bail!(t!("Base URL 必须以 http:// 或 https:// 开头"));
    }
    let parsed_base = Url::parse(base_url).with_context(|| t!("Base URL 格式不正确"))?;

    let saved = match input.id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => Store::load(home)?.get(id).cloned(),
        None => None,
    };

    let api_key = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| saved.as_ref().map(|p| p.api_key.clone()).filter(|s| !s.is_empty()));

    let proxy = resolve_proxy(input.proxy.as_deref(), saved.as_ref().and_then(|p| p.proxy.as_deref()))?;

    let api_key_field = input
        .api_key_field
        .or_else(|| saved.as_ref().and_then(|p| p.endpoint(input.protocol)).and_then(|e| e.api_key_field.clone()));

    let client = build_client(&parsed_base, proxy.as_deref())?;
    let urls = candidate_urls(&parsed_base, input.protocol);
    let auths = auth_styles(input.protocol, api_key.as_deref(), api_key_field.as_deref());

    let mut last_status: Option<u16> = None;
    let mut last_invalid_body = false;

    for (idx, url) in urls.iter().enumerate() {
        let has_more_urls = idx + 1 < urls.len();
        let mut resp = send_with_auth(&client, url, input.protocol, api_key.as_deref(), &auths).await?;
        let status = resp.status();

        if status.is_success() {
            let body = read_bounded(&mut resp).await?;
            match serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| parse_models(input.protocol, &v).map(|m| (m, v)))
            {
                Some((mut models, first_json)) => {
                    if input.protocol == ApiProtocol::Anthropic {
                        fetch_anthropic_pages(&client, url, api_key.as_deref(), &auths, first_json, &mut models).await;
                    }
                    return Ok(normalize_model_options(models));
                }
                None => {
                    last_invalid_body = true;
                    if has_more_urls {
                        continue;
                    }
                    bail!(t!("供应商返回的内容不是有效的模型列表"));
                }
            }
        }

        let code = status.as_u16();
        last_status = Some(code);
        if matches!(code, 404 | 405) && has_more_urls {
            continue;
        }
        if matches!(code, 401 | 403) {
            bail!(t!("认证失败（HTTP {status}），请检查 API Key", status = code));
        }
        bail!(t!("拉取模型列表失败（HTTP {status}），该接口可能不支持查询模型列表", status = code));
    }

    if last_invalid_body {
        bail!(t!("供应商返回的内容不是有效的模型列表"));
    }
    let code = last_status.unwrap_or(404);
    bail!(t!("拉取模型列表失败（HTTP {status}），该接口可能不支持查询模型列表", status = code))
}

fn resolve_proxy(input: Option<&str>, saved: Option<&str>) -> Result<Option<String>> {
    match input {
        None => Ok(saved.map(str::to_string)),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if saved.is_some_and(|s| mask_proxy(s) == trimmed) {
                return Ok(saved.map(str::to_string));
            }
            validate_proxy(Some(trimmed))?;
            Ok(Some(trimmed.to_string()))
        }
    }
}

fn build_client(base: &Url, proxy: Option<&str>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT).timeout(REQUEST_TIMEOUT);
    if let Some(p) = proxy {
        builder = builder.proxy(reqwest::Proxy::all(p).with_context(|| t!("代理地址无效"))?);
    } else if is_loopback(base) {
        builder = builder.no_proxy();
    }
    builder.build().context("build http client")
}

fn is_loopback(url: &Url) -> bool {
    match url.host_str() {
        Some("localhost") | Some("127.0.0.1") | Some("::1") | Some("[::1]") => true,
        Some(h) => h.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback()),
        None => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthStyle {
    None,
    Bearer,
    AnthropicApiKey,
    GoogleApiKey,
}

fn auth_styles(protocol: ApiProtocol, api_key: Option<&str>, api_key_field: Option<&str>) -> Vec<AuthStyle> {
    if api_key.is_none() {
        return vec![AuthStyle::None];
    }
    match protocol {
        ApiProtocol::Anthropic => {
            if api_key_field == Some(API_KEY) {
                vec![AuthStyle::AnthropicApiKey, AuthStyle::Bearer]
            } else {
                vec![AuthStyle::Bearer, AuthStyle::AnthropicApiKey]
            }
        }
        ApiProtocol::Openai | ApiProtocol::Codebuddy => vec![AuthStyle::Bearer],
        ApiProtocol::Gemini => vec![AuthStyle::GoogleApiKey, AuthStyle::Bearer],
    }
}

fn build_headers(protocol: ApiProtocol, api_key: Option<&str>, style: AuthStyle) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    headers.insert(reqwest::header::ACCEPT, HeaderValue::from_static("application/json"));
    if protocol == ApiProtocol::Anthropic {
        headers.insert(HeaderName::from_static("anthropic-version"), HeaderValue::from_static(ANTHROPIC_VERSION));
    }
    if let Some(key) = api_key {
        match style {
            AuthStyle::None => {}
            AuthStyle::Bearer => {
                let val =
                    HeaderValue::from_str(&format!("Bearer {key}")).with_context(|| t!("API Key 包含不支持的字符"))?;
                headers.insert(AUTHORIZATION, val);
            }
            AuthStyle::AnthropicApiKey => {
                let val = HeaderValue::from_str(key).with_context(|| t!("API Key 包含不支持的字符"))?;
                headers.insert(HeaderName::from_static("x-api-key"), val);
            }
            AuthStyle::GoogleApiKey => {
                let val = HeaderValue::from_str(key).with_context(|| t!("API Key 包含不支持的字符"))?;
                headers.insert(HeaderName::from_static("x-goog-api-key"), val);
            }
        }
    }
    Ok(headers)
}

async fn send_with_auth(
    client: &reqwest::Client,
    url: &str,
    protocol: ApiProtocol,
    api_key: Option<&str>,
    styles: &[AuthStyle],
) -> Result<reqwest::Response> {
    let mut last: Option<reqwest::Response> = None;
    for (idx, &style) in styles.iter().enumerate() {
        let headers = build_headers(protocol, api_key, style)?;
        let resp = client
            .get(url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!(t!("无法连接供应商接口：{reason}", reason = concise_net_error(e))))?;
        let code = resp.status().as_u16();
        if matches!(code, 401 | 403) && idx + 1 < styles.len() {
            last = Some(resp);
            continue;
        }
        return Ok(resp);
    }
    Ok(last.expect("at least one auth style"))
}

fn concise_net_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        return t!("请求超时").to_string();
    }
    if e.is_connect() {
        return t!("连接失败").to_string();
    }
    e.without_url().to_string()
}

async fn read_bounded(resp: &mut reqwest::Response) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.with_context(|| t!("读取供应商响应失败"))? {
        if buf.len() + chunk.len() > MAX_BODY_BYTES {
            bail!(t!("供应商返回的内容过大"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn fetch_anthropic_pages(
    client: &reqwest::Client,
    base_url: &str,
    api_key: Option<&str>,
    styles: &[AuthStyle],
    mut prev: Value,
    models: &mut Vec<String>,
) {
    for _ in 1..MAX_PAGES {
        if models.len() >= MAX_MODEL_OPTIONS {
            break;
        }
        let has_more = prev.get("has_more").and_then(Value::as_bool).unwrap_or(false);
        let Some(last_id) = prev.get("last_id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            break;
        };
        if !has_more {
            break;
        }
        let Ok(mut next_url) = Url::parse(base_url) else { break };
        next_url.query_pairs_mut().append_pair("after_id", last_id);
        let Ok(mut resp) = send_with_auth(client, next_url.as_str(), ApiProtocol::Anthropic, api_key, styles).await
        else {
            break;
        };
        if !resp.status().is_success() {
            break;
        }
        let Ok(body) = read_bounded(&mut resp).await else { break };
        let Ok(json) = serde_json::from_slice::<Value>(&body) else { break };
        let Some(page) = parse_models(ApiProtocol::Anthropic, &json) else { break };
        if page.is_empty() {
            break;
        }
        models.extend(page);
        prev = json;
    }
}

fn has_version_suffix(path: &str) -> bool {
    let last = path.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let Some(rest) = last.strip_prefix('v').or_else(|| last.strip_prefix('V')) else {
        return false;
    };
    let mut chars = rest.chars();
    chars.next().is_some_and(|c| c.is_ascii_digit()) && chars.all(|c| c.is_ascii_alphanumeric())
}

fn join_path(base: &Url, suffix: &str) -> String {
    let mut url = base.clone();
    url.set_query(None);
    url.set_fragment(None);
    let prefix = url.path().trim_end_matches('/');
    url.set_path(&format!("{prefix}{suffix}"));
    url.to_string()
}

fn candidate_urls(base: &Url, protocol: ApiProtocol) -> Vec<String> {
    let path = base.path().trim_end_matches('/');
    if path.ends_with("/models") {
        return vec![join_path(base, "")];
    }
    let versioned = has_version_suffix(path);
    match protocol {
        ApiProtocol::Anthropic => {
            if versioned {
                vec![join_path(base, "/models")]
            } else {
                vec![join_path(base, "/v1/models"), join_path(base, "/models")]
            }
        }
        ApiProtocol::Openai | ApiProtocol::Codebuddy => {
            if versioned {
                vec![join_path(base, "/models")]
            } else {
                vec![join_path(base, "/models"), join_path(base, "/v1/models")]
            }
        }
        ApiProtocol::Gemini => {
            if versioned {
                vec![join_path(base, "/models")]
            } else {
                vec![join_path(base, "/v1beta/models"), join_path(base, "/models"), join_path(base, "/v1/models")]
            }
        }
    }
}

fn extract_id(protocol: ApiProtocol, item: &Value) -> Option<String> {
    if let Some(s) = item.as_str() {
        return Some(s.to_string());
    }
    let obj = item.as_object()?;
    let raw = match protocol {
        ApiProtocol::Gemini => obj.get("name").or_else(|| obj.get("id")).and_then(Value::as_str)?,
        _ => obj.get("id").or_else(|| obj.get("name")).and_then(Value::as_str)?,
    };
    let cleaned = if protocol == ApiProtocol::Gemini { raw.strip_prefix("models/").unwrap_or(raw) } else { raw };
    Some(cleaned.to_string())
}

fn parse_models(protocol: ApiProtocol, value: &Value) -> Option<Vec<String>> {
    let list = match value {
        Value::Array(arr) => arr,
        Value::Object(map) => {
            map.get("data").and_then(Value::as_array).or_else(|| map.get("models").and_then(Value::as_array))?
        }
        _ => return None,
    };

    let filter_gemini = protocol == ApiProtocol::Gemini
        && list.iter().any(|item| {
            item.get("supportedGenerationMethods").and_then(Value::as_array).is_some_and(|m| !m.is_empty())
        });

    let mut out = Vec::with_capacity(list.len());
    for item in list {
        if filter_gemini {
            let supports = item
                .get("supportedGenerationMethods")
                .and_then(Value::as_array)
                .is_some_and(|methods| methods.iter().any(|m| m.as_str() == Some("generateContent")));
            if !supports {
                continue;
            }
        }
        if let Some(id) = extract_id(protocol, item) {
            out.push(id);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::Provider;
    use http_body_util::Full;
    use hyper::body::Bytes;
    use hyper::service::service_fn;
    use hyper::{Request, Response, StatusCode};
    use hyper_util::rt::TokioIo;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    type Handler = Arc<dyn Fn(&str, &HeaderMap) -> (u16, String) + Send + Sync>;

    async fn mock_server(handler: Handler) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let handler = handler.clone();
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(move |req: Request<hyper::body::Incoming>| {
                        let handler = handler.clone();
                        async move {
                            let pq = req.uri().path_and_query().map(|x| x.as_str()).unwrap_or("/");
                            let (code, body) = handler(pq, req.headers());
                            let resp = Response::builder()
                                .status(StatusCode::from_u16(code).unwrap())
                                .header("content-type", "application/json")
                                .body(Full::new(Bytes::from(body)))
                                .unwrap();
                            Ok::<_, std::convert::Infallible>(resp)
                        }
                    });
                    let _ = hyper::server::conn::http1::Builder::new().serve_connection(io, svc).await;
                });
            }
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn fetches_openai_models_with_v1_fallback() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_c = seen.clone();
        let base = mock_server(Arc::new(move |pq, headers| {
            seen_c.lock().unwrap().push(pq.to_string());
            if pq == "/v1/models"
                && headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer sk-test")
            {
                (200, r#"{"data":[{"id":"gpt-5"},{"id":"gpt-5-mini"},{"id":"gpt-5"}]}"#.into())
            } else {
                (404, r#"{"error":"not found"}"#.into())
            }
        }))
        .await;

        let home = tempfile::tempdir().unwrap();
        let models = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Openai,
                base_url: base,
                api_key: Some("sk-test".into()),
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models, vec!["gpt-5", "gpt-5-mini"]);
        assert_eq!(*seen.lock().unwrap(), vec!["/models", "/v1/models"]);
    }

    #[tokio::test]
    async fn fetches_anthropic_models_with_auth_fallback_and_pagination() {
        let base = mock_server(Arc::new(|pq, headers| {
            assert_eq!(headers.get("anthropic-version").and_then(|v| v.to_str().ok()), Some("2023-06-01"));
            if headers.get("x-api-key").and_then(|v| v.to_str().ok()) != Some("sk-ant-123") {
                return (401, r#"{"error":"use x-api-key"}"#.into());
            }
            match pq {
                "/anthropic/v1/models" => {
                    (200, r#"{"data":[{"id":"claude-opus-4-6"}],"has_more":true,"last_id":"claude-opus-4-6"}"#.into())
                }
                "/anthropic/v1/models?after_id=claude-opus-4-6" => {
                    (200, r#"{"data":[{"id":"claude-sonnet-4-6"}],"has_more":false}"#.into())
                }
                _ => (404, "{}".into()),
            }
        }))
        .await;

        let home = tempfile::tempdir().unwrap();
        let models = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Anthropic,
                base_url: format!("{base}/anthropic"),
                api_key: Some("sk-ant-123".into()),
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models, vec!["claude-opus-4-6", "claude-sonnet-4-6"]);
    }

    #[tokio::test]
    async fn fetches_gemini_models_and_filters_non_generation() {
        let base = mock_server(Arc::new(|pq, headers| {
            if pq == "/v1beta/models" && headers.get("x-goog-api-key").and_then(|v| v.to_str().ok()) == Some("gem-key")
            {
                (
                    200,
                    r#"{"models":[
                        {"name":"models/gemini-2.5-pro","supportedGenerationMethods":["generateContent"]},
                        {"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]}
                    ]}"#
                    .into(),
                )
            } else {
                (404, "{}".into())
            }
        }))
        .await;

        let home = tempfile::tempdir().unwrap();
        let models = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Gemini,
                base_url: base,
                api_key: Some("gem-key".into()),
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models, vec!["gemini-2.5-pro"]);
    }

    #[tokio::test]
    async fn reuses_saved_api_key_when_editing_provider() {
        let base = mock_server(Arc::new(|pq, headers| {
            if pq == "/v1/models"
                && headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer sk-saved-secret-key")
            {
                (200, r#"{"data":[{"id":"qwen-3"}]}"#.into())
            } else {
                (401, "{}".into())
            }
        }))
        .await;

        let home = tempfile::tempdir().unwrap();
        let mut store = Store::default();
        let id = store
            .add(Provider::custom(
                ApiProtocol::Openai,
                "MyGW".into(),
                format!("{base}/v1"),
                "sk-saved-secret-key".into(),
            ))
            .unwrap();
        store.save(home.path()).unwrap();

        let models = fetch_models(
            home.path(),
            FetchModelsInput {
                id: Some(id),
                protocol: ApiProtocol::Openai,
                base_url: format!("{base}/v1"),
                api_key: None,
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models, vec!["qwen-3"]);
    }

    #[tokio::test]
    async fn falls_back_when_first_path_returns_html_200() {
        let base = mock_server(Arc::new(|pq, _| match pq {
            "/models" => (200, "<html><body>spa</body></html>".into()),
            "/v1/models" => (200, r#"{"data":[{"id":"llama3.3"}]}"#.into()),
            _ => (404, "{}".into()),
        }))
        .await;

        let home = tempfile::tempdir().unwrap();
        let models = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Openai,
                base_url: base,
                api_key: None,
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models, vec!["llama3.3"]);
    }

    #[tokio::test]
    async fn surfaces_auth_and_invalid_url_errors() {
        let base = mock_server(Arc::new(|_, _| (401, r#"{"error":"unauthorized"}"#.into()))).await;
        let home = tempfile::tempdir().unwrap();

        let err = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Openai,
                base_url: format!("{base}/v1"),
                api_key: Some("bad".into()),
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(err.contains("401"), "got {err}");

        let err = fetch_models(
            home.path(),
            FetchModelsInput {
                id: None,
                protocol: ApiProtocol::Openai,
                base_url: "ftp://bad.test".into(),
                api_key: None,
                proxy: None,
                api_key_field: None,
            },
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(err.contains("http://"), "got {err}");
    }
}
