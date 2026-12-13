//! What a run's agent process starts with, its Node runtime / ACP adapter resolution, and the PATH the CLI
//! connectors give it.
use super::{ADAPTERS, Inner};
use crate::config::Settings;
use crate::protocol::AgentKind;
use crate::{t, tools};
use agent_client_protocol::AcpAgentConfig;
use agent_client_protocol::schema::v1 as acp;
use anyhow::{Context, bail};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// What a run's agent process starts with besides the bot and its provider (read by the manifest agents).
#[derive(Default)]
pub(crate) struct Process<'a> {
    /// The (group, bot) pair `<group>-<bot>` (its `{state}`), or [`crate::adapters::PROBE`].
    pub key: &'a str,
    /// The team skills folder and the group's plugins (`skills.via: arg`).
    pub plugin_dirs: &'a [PathBuf],
    /// The workspace (`chdir`, and the launch script's `cwd`).
    pub cwd: Option<&'a Path>,
    /// The run's MCP servers and the built-in gonggong one (`mcp.via: env`, the launch script).
    pub mcp_servers: &'a [crate::protocol::McpServer],
    pub ask: Option<&'a acp::McpServer>,
    /// The turn originator's CLI connector profiles.
    pub cli_profiles: &'a [crate::protocol::RunCliProfile],
}

impl Inner {
    /// The agent's PATH with the originator's CLI connector profiles shimmed in front, the managed connector CLIs
    /// behind.
    pub(super) async fn cli_path(
        &self,
        config: AcpAgentConfig,
        profiles: &[crate::protocol::RunCliProfile],
    ) -> anyhow::Result<AcpAgentConfig> {
        let base = config.environment().get("PATH").map(std::ffi::OsString::from).or_else(|| std::env::var_os("PATH"));
        let mut real = HashMap::new();
        for p in profiles.iter().filter(|p| !p.profile.is_default()) {
            if let Some(cli) = self.connectors.locate(p.driver).await {
                real.insert(p.driver, cli);
            }
        }
        let path = crate::connectors::run_path(&self.config.home, &base.unwrap_or_default(), profiles, |d| {
            real.get(&d).cloned()
        })?;
        Ok(config.env("PATH", path.to_string_lossy()))
    }

    /// Installs a manifest agent's pinned ACP adapter under `<home>/adapters/<id>/` once; returns (node, its entry).
    pub(super) async fn ensure_manifest_adapter(
        &self,
        a: &crate::adapters::Adapter,
    ) -> anyhow::Result<(tools::Node, PathBuf)> {
        let crate::adapters::Acp::Adapter { npm, version, entry } = &a.spec.acp else {
            bail!("{} has no ACP adapter", a.spec.id);
        };
        let dir = self.config.home.join("adapters").join(&a.spec.id);
        let pkg = dir.join("node_modules").join(npm);
        let node = self.node().await?;
        let (p, want) = (pkg.clone(), version.clone());
        if tokio::task::spawn_blocking(move || installed_version(&p).as_deref() == Some(want.as_str())).await? {
            return Ok((node, pkg.join(entry)));
        }
        let _guard = self.install.lock().await;
        if installed_version(&pkg).as_deref() != Some(version.as_str()) {
            let settings = Settings::load(&self.config.home)?;
            let registry = settings.mirror.registry();
            let log = |line: &str| tracing::info!("{line}");
            tokio::fs::create_dir_all(&dir).await?;
            tracing::info!("installing {npm}@{version} into {} from {registry}", dir.display());
            let mut cmd = node.npm().context(t!("无法安装 Agent 适配器"))?;
            cmd.args(["install", "--no-audit", "--no-fund", "--registry", registry, "--prefix"])
                .arg(&dir)
                .arg(format!("{npm}@{version}"))
                .envs(settings.child_env());
            tools::run(cmd, &log).await.context(t!("安装 Agent 适配器失败"))?;
        }
        Ok((node, pkg.join(entry)))
    }

    /// The Node the manifest agents, their adapters and launch scripts run on (the managed one installed when there
    /// is none ≥ the adapters' minimum). Cached once verified until the managed runtime changes.
    pub(super) async fn node(&self) -> anyhow::Result<tools::Node> {
        let home = &self.config.home;
        let cached = self.runtime_node.lock().unwrap().clone();
        if let Some((key, node)) = cached {
            let (h, exe) = (home.clone(), node.path.clone());
            let (now, alive) = tokio::task::spawn_blocking(move || (tools::runtime_bin(&h), exe.is_file())).await?;
            if alive && now == key {
                return Ok(node);
            }
        }
        let _guard = self.install.lock().await;
        let log = |line: &str| tracing::info!("{line}");
        let node = tools::ensure_node(home, &log)
            .await
            .context(t!("Agent 启动需要 Node.js ≥ {v}", v = tools::MIN_NODE_MAJOR))?;
        let h = home.clone();
        let key = tokio::task::spawn_blocking(move || tools::runtime_bin(&h)).await?;
        *self.runtime_node.lock().unwrap() = Some((key, node.clone()));
        Ok(node)
    }

    /// Installs the pinned adapters once (and the managed Node when no Node ≥ 22 is found), from the configured
    /// mirror; returns (node, adapter script). Once verified, later starts skip probing Node and the install lock
    /// until the managed runtime changes (a Node install or upgrade switches it).
    pub(super) async fn ensure_adapter(&self, kind: AgentKind) -> anyhow::Result<(tools::Node, PathBuf)> {
        let home = &self.config.home;
        let modules = home.join("adapters").join("node_modules");
        let (_, name, _) = ADAPTERS.iter().find(|(k, ..)| *k == kind).expect("Claude and Codex have an adapter");
        let script = modules.join(name).join("dist/index.js");
        let cached = self.adapter_node.lock().unwrap().clone();
        if let Some((key, node)) = cached {
            let (h, exe) = (home.clone(), node.path.clone());
            let probe = move || (tools::runtime_bin(&h), exe.is_file());
            let (now, alive) = tokio::task::spawn_blocking(probe).await?;
            if alive && now == key {
                return Ok((node, script));
            }
        }
        let _guard = self.install.lock().await;
        let log = |line: &str| tracing::info!("{line}");
        let node = tools::ensure_node(home, &log)
            .await
            .context(t!("部分 Agent 需要 Node.js ≥ {v}", v = tools::MIN_NODE_MAJOR))?;
        let m = modules.clone();
        let installed =
            move || ADAPTERS.iter().all(|(_, name, ver)| installed_version(&m.join(name)).as_deref() == Some(*ver));
        if !tokio::task::spawn_blocking(installed).await? {
            let dir = home.join("adapters");
            let settings = Settings::load(home)?;
            let registry = settings.mirror.registry();
            tokio::fs::create_dir_all(&dir).await?;
            tracing::info!("installing ACP adapters into {} from {registry}", dir.display());
            let mut npm = node.npm().context(t!("无法安装 Agent 适配器"))?;
            npm.args(["install", "--no-audit", "--no-fund", "--registry", registry, "--prefix"])
                .arg(&dir)
                .args(ADAPTERS.iter().map(|(_, name, ver)| format!("{name}@{ver}")))
                .envs(settings.child_env());
            tools::run(npm, &log).await.context(t!("安装 Agent 适配器失败"))?;
        }
        let h = home.clone();
        let key = tokio::task::spawn_blocking(move || tools::runtime_bin(&h)).await?;
        *self.adapter_node.lock().unwrap() = Some((key, node.clone()));
        Ok((node, script))
    }
}

fn installed_version(pkg: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(pkg.join("package.json")).ok()?;
    serde_json::from_str::<serde_json::Value>(&raw).ok()?["version"].as_str().map(String::from)
}
