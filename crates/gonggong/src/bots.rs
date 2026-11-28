//! `gg bots`: the bots bound to this machine via the server's machine-token REST API, read-only: they are managed on
//! the Web (plan J11).
use crate::config::Config;
use crate::protocol::{AgentKind, Tier};
use crate::t;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

/// Subset of the server's `BotDto` that the CLI and the desktop app need.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub agent_kind: AgentKind,
    pub binding: Binding,
    pub presence: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub concurrency: u32,
    #[serde(default = "default_tier")]
    pub tier: Tier,
    /// 帮我审批 when in the workspace tier; older servers send neither.
    #[serde(default)]
    pub ai_review: bool,
    #[serde(default)]
    pub always_allow: Vec<String>,
    /// Role key of the avatar (`role-gong`, …); the desktop app draws it like the Web.
    #[serde(default = "default_avatar")]
    pub avatar: String,
    /// Wears its agent's figure; `avatar` then holds the fallback for clients before it. Older servers send none.
    #[serde(default)]
    pub follow_agent: bool,
    /// The bot's team; a machine may serve several (plan D20). Servers before teams send neither.
    #[serde(default)]
    pub team_id: Option<String>,
    #[serde(default)]
    pub team_name: Option<String>,
    /// The bot's own model; `None` = the default (servers before bot models send none).
    #[serde(default)]
    pub model: Option<String>,
}

fn default_tier() -> Tier {
    Tier::Workspace
}

/// 审批方式, as the Web names it.
pub fn approval_label(bot: &Bot) -> &'static str {
    match (bot.tier, bot.ai_review) {
        (Tier::Full, _) => t!("完全允许"),
        (Tier::ReadOnly, _) => t!("只读"),
        (Tier::Workspace, true) => t!("帮我审批"),
        (Tier::Workspace, false) => t!("每次问我"),
    }
}

fn default_avatar() -> String {
    "role-gong".into()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Binding {
    PendingBind,
    PendingConfirm,
    Bound,
}

/// The server's machine-token REST API.
pub struct Client {
    pub(crate) http: reqwest::Client,
    pub(crate) base: String,
    pub(crate) token: String,
}

impl Client {
    pub fn new(config: &Config) -> Result<Self> {
        Ok(Self {
            http: crate::tls::http(config)?,
            base: config.server.trim_end_matches('/').to_owned(),
            token: config.token.clone(),
        })
    }

    pub async fn list(&self) -> Result<Vec<Bot>> {
        let res = self.http.get(format!("{}/api/daemon/bots", self.base)).bearer_auth(&self.token).send().await?;
        Ok(ok(res).await?.json().await?)
    }
}

/// Turns a non-2xx response into an error carrying the server's `{ message }`.
pub(crate) async fn ok(res: reqwest::Response) -> Result<reqwest::Response> {
    if res.status().is_success() {
        return Ok(res);
    }
    let status = res.status();
    let body: serde_json::Value = res.json().await.unwrap_or_default();
    bail!(t!(
        "服务器返回 {status}: {message}",
        status = status,
        message = body["message"].as_str().unwrap_or(t!("未知错误"))
    ))
}

/// Where the bot is managed: the Web opens its settings from `?bot=<id>`.
pub fn web_url(server: &str, id: &str) -> String {
    format!("{}/?bot={id}", server.trim_end_matches('/'))
}

pub fn agent_label(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::Claude => "Claude Code",
        AgentKind::Codex => "Codex",
        _ => crate::adapters::get(kind).map_or("?", |a| &a.spec.title),
    }
}

pub fn state_label(bot: &Bot) -> String {
    match bot.binding {
        Binding::PendingBind => t!("待绑定").into(),
        Binding::PendingConfirm => t!("待确认 · 请在 Web 中确认").into(),
        Binding::Bound => match bot.presence.as_str() {
            "online" => t!("在线"),
            "running" => t!("运行中"),
            "agent_missing" => t!("未安装该 Agent"),
            _ => t!("离线"),
        }
        .into(),
    }
}

pub async fn list(config: &Config) -> Result<()> {
    let bots = Client::new(config)?.list().await?;
    if bots.is_empty() {
        println!("{}", t!("这台电脑还没有 Bot，可在 Web 端新建"));
    }
    let rows: Vec<_> = bots
        .iter()
        .map(|b| {
            vec![
                b.name.clone(),
                agent_label(b.agent_kind).to_string(),
                state_label(b),
                t!("审批方式 {label}", label = approval_label(b)),
            ]
        })
        .collect();
    for (line, b) in crate::format_columns(&rows).into_iter().zip(&bots) {
        println!("{line}");
        println!("  {}", t!("在 Web 中管理：{url}", url = web_url(&config.server, &b.id)));
    }
    Ok(())
}
