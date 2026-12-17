//! Engine workload inspection, clean shutdown (closing active runs, PTYs, previews, and hosted services),
//! and unlocked login helpers for offline desktop flows.

use super::{Engine, EngineConfig, Inner};
use crate::protocol::AgentKind;
use crate::service::Handler;
use crate::status::WorkloadSummary;
use agent_client_protocol::AcpAgentConfig;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

pub(crate) struct StartingServiceGuard(Arc<Inner>);

impl Drop for StartingServiceGuard {
    fn drop(&mut self) {
        self.0.starting_services.fetch_sub(1, Ordering::Release);
    }
}

struct TrackedBgGuard {
    inner: Arc<Inner>,
    id: u64,
}

impl Drop for TrackedBgGuard {
    fn drop(&mut self) {
        self.inner.bg_tasks.lock().unwrap().remove(&self.id);
    }
}

impl Inner {
    /// Spawns a background engine task registered in `bg_tasks`, skipped if shutdown already started.
    pub(crate) fn spawn_tracked<F>(self: &Arc<Self>, fut: F)
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let mut tasks = self.bg_tasks.lock().unwrap();
        if self.shutting_down.load(Ordering::Acquire) {
            return;
        }
        let id = self.next_bg_id.fetch_add(1, Ordering::Relaxed) + 1;
        let inner = Arc::clone(self);
        let handle = tokio::spawn(async move {
            let _guard = TrackedBgGuard { inner, id };
            fut.await;
        });
        tasks.insert(id, handle);
    }
}

impl Engine {
    pub(crate) fn starting_service_guard(&self) -> StartingServiceGuard {
        self.0.starting_services.fetch_add(1, Ordering::AcqRel);
        StartingServiceGuard(Arc::clone(&self.0))
    }

    /// Counts preparing/queued/active runs, in-flight/live terminals, starting/running hosted services, and open previews.
    pub fn workload_summary(&self) -> WorkloadSummary {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let terminals = self.0.terminals.active_count();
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

    /// Rejects new work, drains preparing runs/actors/agents/tracked tasks, terminates PTYs, and stops hosted services.
    /// Returns `true` when every tracked task terminated cleanly, `false` if any exceeded its budget and had to abort.
    pub async fn shutdown(&self) -> bool {
        let actor_budget = self.0.config.cancel_grace + Duration::from_secs(5);
        self.shutdown_with_budgets(
            Duration::from_secs(3),
            actor_budget,
            Duration::from_secs(5),
            Duration::from_secs(2),
        )
        .await
    }

    async fn shutdown_with_budgets(
        &self,
        prep_budget: Duration,
        actor_budget: Duration,
        bg_budget: Duration,
        abort_confirm_budget: Duration,
    ) -> bool {
        self.0.shutting_down.store(true, Ordering::Release);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        self.0.terminals.close();
        self.0.services.close();
        self.0.tunnel.send_replace(false);
        crate::tunnel::set_allowed(&self.0.previews, HashMap::new());
        self.0.agent_login.cancel_all();

        let mut clean = true;

        let preparing: Vec<_> = {
            let mut tasks = self.0.preparing_tasks.lock().unwrap();
            self.0.preparing.lock().unwrap().clear();
            self.0.cancelled_preparing.lock().unwrap().clear();
            std::mem::take(&mut *tasks).into_values().collect()
        };
        if !preparing.is_empty() {
            let prep_results = futures_util::future::join_all(preparing.into_iter().map(|mut h| async move {
                h.abort();
                tokio::time::timeout(prep_budget, &mut h).await.is_ok()
            }))
            .await;
            clean &= prep_results.into_iter().all(|ok| ok);
        }

        let actors: Vec<_> = std::mem::take(&mut *self.0.actors.lock().unwrap()).into_values().collect();
        let mut handles = Vec::with_capacity(actors.len());
        for actor in actors {
            for run_id in actor.shared.runs() {
                actor.shared.cancel(&run_id);
            }
            drop(actor.tx);
            handles.push(actor.handle);
        }
        if !handles.is_empty() {
            let actor_results = futures_util::future::join_all(handles.into_iter().map(|mut h| async move {
                if tokio::time::timeout(actor_budget, &mut h).await.is_ok() {
                    true
                } else {
                    tracing::warn!("timed out waiting for session actor during shutdown; aborting straggler");
                    h.abort();
                    let _ = tokio::time::timeout(abort_confirm_budget, h).await;
                    false
                }
            }))
            .await;
            clean &= actor_results.into_iter().all(|ok| ok);
        }

        let bg: Vec<_> = std::mem::take(&mut *self.0.bg_tasks.lock().unwrap()).into_values().collect();
        if !bg.is_empty() {
            let bg_results = futures_util::future::join_all(bg.into_iter().map(|mut h| async move {
                if tokio::time::timeout(bg_budget, &mut h).await.is_ok() {
                    true
                } else {
                    tracing::warn!("timed out waiting for tracked background task during shutdown; aborting straggler");
                    h.abort();
                    let _ = tokio::time::timeout(abort_confirm_budget, h).await;
                    false
                }
            }))
            .await;
            clean &= bg_results.into_iter().all(|ok| ok);
        }

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            let (pty_clean, ()) = tokio::join!(self.0.terminals.terminate_all(), self.0.services.stop_all());
            clean &= pty_clean;
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            self.0.services.stop_all().await;
        }
        clean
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn test_engine(home: &Path) -> Engine {
        Engine::new(EngineConfig {
            home: home.to_path_buf(),
            user_home: home.to_path_buf(),
            adapter_cmd: None,
            idle: Duration::from_secs(60),
            reap: Duration::from_secs(60),
            cancel_grace: Duration::from_secs(1),
            continuation: Default::default(),
            api: None,
        })
    }

    #[tokio::test]
    async fn shutdown_waits_for_tracked_bg_tasks_and_rejects_late_spawns() {
        let home = tempfile::tempdir().unwrap();
        let engine = test_engine(home.path());
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let finished = Arc::new(AtomicBool::new(false));

        {
            let entered = entered.clone();
            let release = release.clone();
            let finished = finished.clone();
            engine.0.spawn_tracked(async move {
                entered.notify_one();
                release.notified().await;
                finished.store(true, Ordering::SeqCst);
            });
        }
        entered.notified().await;

        let engine_ref = engine.clone();
        let shutdown_task = tokio::spawn(async move { engine_ref.shutdown().await });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!finished.load(Ordering::SeqCst));

        // New tasks spawned after shutdown started must be skipped.
        let late_ran = Arc::new(AtomicBool::new(false));
        let late_flag = late_ran.clone();
        engine.0.spawn_tracked(async move {
            late_flag.store(true, Ordering::SeqCst);
        });
        assert!(!late_ran.load(Ordering::SeqCst));

        release.notify_one();
        let clean = tokio::time::timeout(Duration::from_secs(3), shutdown_task).await.unwrap().unwrap();
        assert!(clean, "tracked background task finishing in budget must yield clean shutdown");
        assert!(finished.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn shutdown_reports_unclean_when_tracked_task_times_out() {
        let home = tempfile::tempdir().unwrap();
        let engine = test_engine(home.path());
        let started = Arc::new(tokio::sync::Notify::new());
        let started_tx = started.clone();
        engine.0.spawn_tracked(async move {
            started_tx.notify_one();
            std::future::pending::<()>().await;
        });
        started.notified().await;

        let clean = engine
            .shutdown_with_budgets(
                Duration::from_millis(50),
                Duration::from_millis(50),
                Duration::from_millis(30),
                Duration::from_millis(50),
            )
            .await;
        assert!(!clean, "aborted straggler background task must make shutdown report unclean=false");
        assert!(engine.0.bg_tasks.lock().unwrap().is_empty(), "bg_tasks must be cleared after abort");
    }
}
