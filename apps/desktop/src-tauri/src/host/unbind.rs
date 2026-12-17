use super::{Host, Snapshot};
use crate::i18n::tr;
use gonggong::async_rt as tokio;
use gonggong::config::{Config, LastFatal};
use gonggong::control::client::{ConnectError, ControlClient, RpcError};
use gonggong::control::{ControlErrorCode, DaemonOrigin, DaemonState, ServerPhase};
use gonggong::lock::Lock;
use std::path::Path;
use std::time::Duration;

fn count_dir_entries(dir: &Path) -> Result<usize, String> {
    match std::fs::read_dir(dir) {
        Ok(entries) => {
            let mut count = 0usize;
            for entry in entries {
                entry.map_err(|e| tr!("无法读取托管工作区目录：{e}", e = e))?;
                count += 1;
            }
            Ok(count)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(tr!("无法读取托管工作区目录：{e}", e = e)),
    }
}

pub(crate) fn acquire_lock_briefly(home: &Path) -> Option<Lock> {
    for attempt in 0..10 {
        if let Ok(lock) = Lock::acquire(home) {
            return Some(lock);
        }
        if attempt < 9 {
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    None
}

impl Host {
    /// Inspects daemon state fail-closed for unbind preview: distinguishes genuinely stopped (`Ok(None)`),
    /// running (`Ok(Some(state))`), and unreachable/starting/corrupt states (`Err`).
    pub async fn inspect_daemon_for_unbind(&self) -> Result<Option<DaemonState>, String> {
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => match client.get_state().await {
                Ok(st) if st.phase == ServerPhase::Ready => Ok(Some(st)),
                Ok(_) => Err(tr!("后台客户端未就绪，暂无法确认空闲状态").to_string()),
                Err(e) => Err(tr!("后台客户端启动中或暂不可达：{msg}", msg = e)),
            },
            Err(ConnectError::NotRunning) => {
                if acquire_lock_briefly(&self.home).is_none()
                    || !gonggong::revoke::UncleanShutdown::is_settled_readonly(&self.home)
                {
                    return Err(tr!("后台进程正在运行且暂不可达，无法安全停止").to_string());
                }
                Ok(None)
            }
            Err(ConnectError::StartingOrUnreachable(msg)) => {
                Err(tr!("后台客户端启动中或暂不可达：{msg}", msg = msg))
            }
            Err(ConnectError::PermissionUnsafe(msg)) => Err(tr!("本机控制通道权限异常：{msg}", msg = msg)),
            Err(ConnectError::IncompatibleProtocol { client, server }) => Err(tr!(
                "后台客户端协议版本（v{server}）与界面（v{client}）不兼容，请升级后重试",
                server = server,
                client = client
            )),
        }
    }

    pub fn count_managed_workspaces(&self) -> Result<usize, String> {
        Ok(count_dir_entries(&self.home.join("workspaces"))?
            + count_dir_entries(&gonggong::workspace::instance::isolated_root(&self.home))?)
    }

    /// Stops only a desktop-managed worker cleanly if running.
    pub async fn stop_desktop_managed(&self) {
        let install_id = self.install_id();
        if let Ok(mut client) = ControlClient::connect(&self.home).await
            && client.server_meta().origin == DaemonOrigin::DesktopManaged
        {
            let _ = client.shutdown_for_unbind(false, Some(install_id)).await;
        }
        self.0.publish(Snapshot::Unbound);
    }

    pub async fn unbind_stop_only(&self, allow_external: bool) -> Result<(), String> {
        self.unbind_stop_only_checked(allow_external, false, None).await
    }

    pub async fn unbind_stop_only_checked(
        &self,
        allow_external: bool,
        require_idle: bool,
        expected_instance_id: Option<String>,
    ) -> Result<(), String> {
        let install_id = self.install_id();
        let mut last_err = None;
        for attempt in 0..5 {
            match ControlClient::connect(&self.home).await {
                Ok(mut client) => {
                    return client
                        .shutdown_for_unbind_checked(
                            allow_external,
                            Some(install_id),
                            require_idle,
                            expected_instance_id,
                        )
                        .await
                        .map_err(|e| e.to_string());
                }
                Err(ConnectError::NotRunning) => {
                    if Lock::acquire(&self.home).is_err() {
                        if attempt < 4 {
                            tokio::time::sleep(Duration::from_millis(60)).await;
                            continue;
                        }
                        return Err(tr!("后台进程正在运行且暂不可达，无法安全停止").to_string());
                    }
                    if expected_instance_id.is_some() {
                        return Err(tr!("后台进程状态已变化，请确认后重试").to_string());
                    }
                    return Ok(());
                }
                Err(e) => {
                    last_err = Some(e.to_string());
                    if attempt < 4 && Lock::acquire(&self.home).is_err() {
                        tokio::time::sleep(Duration::from_millis(60)).await;
                        continue;
                    }
                    break;
                }
            }
        }
        Err(last_err.unwrap_or_else(|| tr!("后台进程正在运行且暂不可达，无法安全停止").to_string()))
    }

    pub async fn stop_matching_desktop(&self, install_id: &str, force: bool) -> Result<(), String> {
        if install_id.is_empty() {
            return Err(tr!("缺少安装标识，无法安全识别桌面端后台进程").to_string());
        }
        match ControlClient::connect(&self.home).await {
            Ok(mut client) => {
                let meta = client.server_meta().clone();
                if meta.origin == DaemonOrigin::DesktopManaged {
                    if meta.install_id.as_deref() != Some(install_id) {
                        return Err(tr!("运行中的后台进程不属于当前安装包，已保留").to_string());
                    }
                    let st = client.get_state().await.map_err(|_| {
                        tr!("后台仍有任务或终端运行中，请确认后再清理").to_string()
                    })?;
                    if !force && !st.workload.is_idle() {
                        return Err(tr!("后台仍有任务或终端运行中，请确认后再清理").to_string());
                    }
                    client
                        .shutdown_for_unbind_checked(
                            false,
                            Some(install_id.to_string()),
                            !force,
                            Some(st.instance_id),
                        )
                        .await
                        .map_err(|e| match e {
                            RpcError::Remote { code: ControlErrorCode::WorkloadChanged, .. } => {
                                tr!("后台仍有任务或终端运行中，请确认后再清理").to_string()
                            }
                            other => other.to_string(),
                        })?;
                    for _ in 0..30 {
                        if Lock::acquire(&self.home).is_ok() {
                            return Ok(());
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                    return Err(tr!("后台进程尚未释放文件锁，请稍后重试清理").to_string());
                }
            }
            Err(ConnectError::NotRunning) => {}
            Err(_) if Lock::acquire(&self.home).is_err() => {
                return Err(tr!("后台进程正在运行且暂不可达，无法安全清理").to_string());
            }
            Err(_) => {}
        }
        Ok(())
    }

    pub fn prepare_unbind(&self, allow_external: bool) -> Result<Option<String>, String> {
        let _bind = gonggong::config::bind_lock(&self.home).map_err(|e| e.to_string())?;
        let target_hash = gonggong::config::Config::load_from(&self.home)
            .ok()
            .flatten()
            .map(|c| gonggong::config::token_hash(&c.token));
        gonggong::supervisor::UnbindIntent::write_for_token(&self.home, allow_external, target_hash.clone())
            .map_err(|e| e.to_string())?;
        Ok(target_hash)
    }

    pub fn abort_unbind(&self, target_hash: &Option<String>) {
        if let Ok(_bind) = gonggong::config::bind_lock(&self.home)
            && let Ok(Some(intent)) = gonggong::supervisor::UnbindIntent::load(&self.home)
            && intent.target_token_hash == *target_hash
        {
            gonggong::supervisor::UnbindIntent::clear(&self.home);
        }
    }

    pub async fn finalize_unbind(&self, allow_external: bool, target_hash: Option<String>) -> Result<(), String> {
        self.finalize_unbind_with_hook(allow_external, target_hash, 50, || {}).await
    }

    pub async fn finalize_unbind_with_hook<F: FnOnce()>(
        &self,
        _allow_external: bool,
        target_hash: Option<String>,
        max_polls: usize,
        before_daemon_lock: F,
    ) -> Result<(), String> {
        for _ in 0..max_polls {
            let lock_ok = Lock::acquire(&self.home).is_ok();
            let settled = gonggong::revoke::UncleanShutdown::is_settled_readonly(&self.home);
            if lock_ok && settled {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let _bind = gonggong::config::bind_lock(&self.home).map_err(|e| e.to_string())?;
        let intent = gonggong::supervisor::UnbindIntent::load(&self.home).map_err(|e| e.to_string())?;
        let Some(intent) = intent else {
            return Err(tr!("已检测到新的绑定状态，已取消旧解绑清理").into());
        };
        if intent.target_token_hash != target_hash {
            return Err(tr!("已检测到新的绑定状态，已取消旧解绑清理").into());
        }
        let matching_cfg = match Config::load_from(&self.home) {
            Ok(Some(cfg)) => gonggong::config::token_hash(&cfg.token) == target_hash.as_deref().unwrap_or(""),
            Ok(None) => true,
            Err(e) => return Err(format!("{e:#}")),
        };
        if !matching_cfg {
            gonggong::supervisor::UnbindIntent::clear(&self.home);
            return Err(tr!("已检测到新的绑定状态，已取消旧解绑清理").into());
        }
        before_daemon_lock();
        let lock = acquire_lock_briefly(&self.home);
        let Some(_lock) = lock.filter(|l| gonggong::revoke::UncleanShutdown::settle_under_lock(&self.home, l)) else {
            if let Some(h) = target_hash.as_deref() {
                let _ = Config::remove_if_token_matches(&self.home, h);
            }
            self.0.publish(Snapshot::Unbound);
            self.wake.notify_one();
            return Err(tr!("后台进程尚未退出，已删除凭据，请先停止后台 gg 后重试清理工作区").to_string());
        };
        gonggong::hosted::Services::new(&self.home).sweep_orphans(&_lock);
        gonggong::revoke::wipe(&self.home);
        let _ = LastFatal::clear(&self.home);
        gonggong::supervisor::SupervisorPaused::clear(&self.home);
        gonggong::supervisor::UnbindIntent::clear(&self.home);
        self.0.publish(Snapshot::Unbound);
        self.wake.notify_one();
        Ok(())
    }
}
