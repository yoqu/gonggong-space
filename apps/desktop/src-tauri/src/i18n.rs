//! Texts of the desktop shell (tray, dialogs, command errors). The locale follows the frontend's choice
//! (`set_locale`), which also switches the in-process daemon.

const EN: &[(&str, &str)] = &[
    ("打开", "Open"),
    ("退出", "Quit"),
    ("共工空间", "Gonggong Space"),
    ("尚未绑定", "Not bound yet"),
    ("环境变量名不合法：{name}", "Invalid environment variable name: {name}"),
    ("不是有效的 http(s) 地址：{url}", "Not a valid http(s) URL: {url}"),
    ("工作区不存在或已变化，请刷新", "The workspace is gone or has changed. Refresh and try again"),
    ("无法确认工作区是否有未保存的改动", "Couldn't tell whether the workspace has unsaved changes"),
    ("工作区有新的改动，请重新确认", "The workspace has new changes. Review and confirm again"),
    ("托管 {managed} · 本机目录 {cd} · {size}", "Managed {managed} · local folders {cd} · {size}"),
    ("独立 {n}", "{n} isolated"),
    ("托管 {managed} · {isolated} · 本机目录 {cd} · {size}", "Managed {managed} · {isolated} · local folders {cd} · {size}"),
    ("共工客户端没有响应，请稍后重试", "The Gonggong client didn't answer. Try again later"),
    ("选择配置目录", "Choose the configuration directory"),
    ("找不到 {path}", "Not found: {path}"),
    ("选择 {agent} 可执行文件", "Choose the {agent} executable"),
    ("仅支持打开 http/https 链接", "Only http/https links are supported"),
    ("缓存中新增了未推送分支或暂存记录，请重新确认", "New unpushed branches or stashes appeared in this cache. Review and confirm again"),
    ("后台客户端正在启动或忙碌中，为保护共享仓库缓存暂不可清理，请稍后重试：{e}", "The background client is starting or busy. Repository cache cleanup is paused for safety; try again shortly: {e}"),
    ("后台客户端启动中或暂不可达，无法检查仓库缓存：{e}", "The background client is starting or temporarily unreachable; cannot inspect repository cache: {e}"),
    ("后台进程尚未退出，已删除凭据，请先停止后台 gg 后重试清理工作区", "Background process has not exited yet. Credentials were removed; stop background gg and retry cleanup"),
    ("后台客户端启动中或暂不可达：{msg}", "Background client is starting or unreachable: {msg}"),
    ("后台客户端协议版本（v{server}）与界面（v{client}）不兼容，请升级后重试", "Background client protocol (v{server}) is incompatible with the desktop UI (v{client}); please upgrade and retry"),
    ("本机控制通道权限异常：{msg}", "Local control channel permissions are unsafe: {msg}"),
    ("找不到后台客户端可执行文件 gg", "Could not locate the background client executable gg"),
    ("找不到内置后台客户端可执行文件 gg", "Could not locate the bundled background client executable gg"),
    ("启动后台客户端失败：{e}", "Failed to start background client: {e}"),
    ("退出客户端（后台保持连接）", "Quit client (keep running in background)"),
    ("退出并断开连接", "Quit and disconnect"),
    ("退出客户端（外部服务保持运行）", "Quit client (external service keeps running)"),
    ("后台仍有任务或终端运行中，请空闲后再接管外部服务", "Tasks or terminals are still running; wait until idle before adopting the external service"),
    ("后台仍有任务或终端运行中，请确认后再清理", "Tasks or terminals are still running; confirm before cleaning up"),
    ("已检测到新的绑定状态，已取消旧解绑清理", "A new binding was detected; cancelled cleanup for the previous unbind"),
    (
        "后台客户端连续异常退出 {failures} 次（退出码 {code}），已暂停自动重启，请排查后点击重试",
        "Background client crashed {failures} times in a row (exit code {code}); auto-restart is paused. Troubleshoot and click Retry",
    ),
    ("缺少安装标识，无法安全识别桌面端后台进程", "Missing install ID; cannot safely identify desktop background daemon"),
    ("运行中的后台进程不属于当前安装包，已保留", "Running background daemon belongs to another installation; left untouched"),
    ("后台进程尚未释放文件锁，请稍后重试清理", "Background daemon has not released file lock yet; retry cleanup shortly"),
    ("后台进程正在运行且暂不可达，无法安全清理", "Background daemon is running and unreachable; cannot safely clean up"),
    ("后台仍有任务或终端运行中，暂不自动更新", "Tasks or terminals are still running; deferring automatic update"),
    ("后台客户端未就绪，暂无法确认空闲状态", "Background client is not ready; cannot confirm idle state yet"),
    ("后台进程正在运行且暂不可达，无法安全停止", "Background daemon is running and unreachable; cannot safely stop"),
    ("后台进程状态已变化，请确认后重试", "Background daemon state changed; confirm and retry"),
    ("后台进程正在运行且暂不可达，请稍后重试接管", "Background daemon is running and unreachable; retry service takeover shortly"),
    ("写入配置失败且回滚未完成（{err}）", "Failed to save settings and rollback remained incomplete ({err})"),
    ("无法读取托管工作区目录：{e}", "Cannot read managed workspaces directory: {e}"),
    ("原外部后台进程尚未退出，已恢复原服务，请稍后重试", "External background daemon has not exited yet; restored previous service, retry shortly"),
    (
        "当前运行的后台进程并非系统服务（gg service），请先手动停止后再接管",
        "The running background daemon was not started by gg service; stop it manually before adopting",
    ),
    (
        "原外部后台进程尚未退出，且恢复原服务失败：{err}",
        "Previous external daemon has not exited yet, and restoring the external service failed: {err}",
    ),
    (
        "接管外部服务失败（{err}），且恢复原服务失败：{rollback}",
        "Failed to adopt external service ({err}), and restoring the external service also failed: {rollback}",
    ),
];

pub fn text(zh: &'static str) -> &'static str {
    gonggong::i18n::tr_in(EN, zh)
}

/// Like `gonggong::t!`: a Chinese literal, then `name = value` params; `&'static str` without params, `String` with.
macro_rules! tr {
    ($zh:literal) => {
        $crate::i18n::text($zh)
    };
    ($zh:literal, $($k:ident = $v:expr),+ $(,)?) => {
        gonggong::i18n::fill($crate::i18n::text($zh), &[$((stringify!($k), ($v).to_string())),+])
    };
}
pub(crate) use tr;

#[cfg(test)]
mod tests {
    use super::EN;
    use std::path::Path;

    fn literals(dir: &Path, out: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                literals(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let src = std::fs::read_to_string(&path).unwrap();
                for part in src.split("tr!(\"").skip(1) {
                    out.push(part[..part.find('"').unwrap()].to_string());
                }
            }
        }
    }

    #[test]
    fn every_text_has_english() {
        let mut found = Vec::new();
        literals(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut found);
        assert!(!found.is_empty());
        let missing: Vec<_> = found.iter().filter(|zh| !EN.iter().any(|(k, _)| k == zh)).collect();
        assert!(missing.is_empty(), "no English for {missing:?}");
    }
}
