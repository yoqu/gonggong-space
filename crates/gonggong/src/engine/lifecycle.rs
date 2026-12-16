//! Engine workload inspection, clean shutdown (closing active runs, PTYs, previews, and hosted services),
//! and unlocked login helpers for offline desktop flows.

use super::{Engine, EngineConfig};
use crate::protocol::AgentKind;
use crate::service::Handler;
use crate::status::WorkloadSummary;
use agent_client_protocol::AcpAgentConfig;
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

impl Engine {
    /// Counts preparing/queued/active runs, live terminals, starting/running hosted services, and open previews.
    pub fn workload_summary(&self) -> WorkloadSummary {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let terminals = self.0.terminals.live().len();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let terminals = 0;

        WorkloadSummary {
            runs: Handler::active_runs(self).len(),
            terminals,
            services: self.0.services.live().len(),
            previews: self.0.previews.read().unwrap().len(),
        }
    }

    pub fn is_completely_idle(&self) -> bool {
        self.workload_summary().is_idle()
    }

    pub fn manage(&self) -> crate::manage::Manage {
        self.0.manage.clone()
    }

    /// Disables previews/tunnel, cancels active runs, terminates live PTYs, and stops all hosted services.
    pub async fn shutdown(&self) {
        self.0.tunnel.send_replace(false);
        crate::tunnel::set_allowed(&self.0.previews, HashMap::new());
        let to_cancel: Vec<_> = {
            let actors = self.0.actors.lock().unwrap();
            actors.values().map(|a| (a.shared.clone(), a.shared.runs())).collect()
        };
        for (shared, runs) in to_cancel {
            for run_id in runs {
                shared.cancel(&run_id);
            }
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            tokio::join!(self.0.terminals.terminate_all(), self.0.services.stop_all());
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            self.0.services.stop_all().await;
        }
    }

    /// Builds an interactive ACP login launch config without holding locks or registering background workers.
    pub async fn standalone_login_config(
        home: &Path,
        user_home: &Path,
        kind: AgentKind,
    ) -> anyhow::Result<AcpAgentConfig> {
        let engine = Engine::new(EngineConfig {
            home: home.to_path_buf(),
            user_home: user_home.to_path_buf(),
            adapter_cmd: None,
            idle: Duration::from_secs(60),
            reap: Duration::from_secs(60),
            cancel_grace: Duration::from_secs(5),
            continuation: Default::default(),
            api: None,
        });
        engine.login_config(kind).await
    }
}
