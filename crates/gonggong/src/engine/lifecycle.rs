//! Engine workload inspection, clean shutdown (closing active runs, PTYs, previews, and hosted services),
//! and unlocked login helpers for offline desktop flows.

use super::{Engine, EngineConfig};
use crate::protocol::AgentKind;
use crate::service::Handler;
use crate::status::WorkloadSummary;
use agent_client_protocol::AcpAgentConfig;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

pub(crate) struct StartingServiceGuard(Arc<super::Inner>);

impl Drop for StartingServiceGuard {
    fn drop(&mut self) {
        self.0.starting_services.fetch_sub(1, Ordering::Release);
    }
}

impl Engine {
    pub(crate) fn starting_service_guard(&self) -> StartingServiceGuard {
        self.0.starting_services.fetch_add(1, Ordering::AcqRel);
        StartingServiceGuard(Arc::clone(&self.0))
    }

    /// Counts preparing/queued/active runs, live terminals, starting/running hosted services, and open previews.
    pub fn workload_summary(&self) -> WorkloadSummary {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let terminals = self.0.terminals.live().len();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let terminals = 0;

        WorkloadSummary {
            runs: Handler::active_runs(self).len(),
            terminals,
            services: self.0.services.live().len() + self.0.starting_services.load(Ordering::Acquire),
            previews: self.0.previews.read().unwrap().len(),
        }
    }

    pub fn is_completely_idle(&self) -> bool {
        self.workload_summary().is_idle()
    }

    pub fn manage(&self) -> crate::manage::Manage {
        self.0.manage.clone()
    }

    /// Rejects new work, drains preparing runs/actors/agents, terminates live PTYs, and stops all hosted services.
    pub async fn shutdown(&self) {
        self.0.shutting_down.store(true, Ordering::Release);
        self.0.services.close();
        self.0.tunnel.send_replace(false);
        crate::tunnel::set_allowed(&self.0.previews, HashMap::new());
        self.0.agent_login.cancel_all();

        let preparing: Vec<_> = {
            let mut tasks = self.0.preparing_tasks.lock().unwrap();
            self.0.preparing.lock().unwrap().clear();
            self.0.cancelled_preparing.lock().unwrap().clear();
            std::mem::take(&mut *tasks).into_values().collect()
        };
        for h in &preparing {
            h.abort();
        }
        if !preparing.is_empty() {
            let _ = tokio::time::timeout(Duration::from_secs(3), futures_util::future::join_all(preparing)).await;
        }

        let actors: Vec<_> = std::mem::take(&mut *self.0.actors.lock().unwrap()).into_values().collect();
        let mut handles = Vec::with_capacity(actors.len());
        let mut aborts = Vec::with_capacity(actors.len());
        for actor in actors {
            for run_id in actor.shared.runs() {
                actor.shared.cancel(&run_id);
            }
            drop(actor.tx);
            aborts.push(actor.handle.abort_handle());
            handles.push(actor.handle);
        }
        if !handles.is_empty() {
            let wait_budget = self.0.config.cancel_grace + Duration::from_secs(5);
            if tokio::time::timeout(wait_budget, futures_util::future::join_all(handles)).await.is_err() {
                tracing::warn!("timed out waiting for session actors during shutdown; aborting stragglers");
                for h in aborts {
                    h.abort();
                }
                tokio::task::yield_now().await;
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
