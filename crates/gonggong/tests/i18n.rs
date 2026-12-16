//! Its own binary: the locale is process-wide, and tests/it sets it to Chinese from tests running alongside.
use gonggong::i18n::{Locale, set_locale};
use gonggong::t;

#[test]
fn renders_english() {
    set_locale(Locale::En);
    assert_eq!(gonggong::i18n::tag(), "en");
    assert_eq!(t!("未绑定"), "Not bound");
    assert_eq!(t!("每次问我"), "Ask me every time");
    assert_eq!(t!("已从 CC Switch 导入 {n} 个供应商", n = 1), "Imported 1 provider from CC Switch");
    assert_eq!(t!("等待回答：{n} 个问题", n = 3), "Awaiting answers: 3 questions");
    assert_eq!(t!("独立工作区"), "Isolated workspace");
    assert_eq!(
        t!("已清理本机托管/独立工作区、仓库缓存与登录凭据："),
        "Cleaned up managed/isolated workspaces, repository caches, and local credentials:"
    );
    assert_eq!(
        t!("仍有 {n} 个关联工作区在使用，无法清理", n = 1),
        "1 linked workspace still uses this cache; cannot delete"
    );
    assert_eq!(
        t!("仍有 {n} 个关联工作区在使用，无法清理", n = 2),
        "2 linked workspaces still use this cache; cannot delete"
    );
    assert_eq!(
        t!("工作区有 {n} 个未推送提交，请先推送后再转为工作树", n = 1),
        "Workspace has 1 unpushed commit; push it before converting to a worktree"
    );
    assert_eq!(
        t!("工作区有 {n} 个未推送提交，请先推送后再转为工作树", n = 2),
        "Workspace has 2 unpushed commits; push them before converting to a worktree"
    );
    assert_eq!(t!("缺少 HEAD 文件"), "Missing HEAD file");
    assert_eq!(t!("缺少 objects 目录"), "Missing objects directory");
    assert_eq!(t!("缺少 config 配置文件"), "Missing config file");
    assert_eq!(t!("缓存仓库不是裸仓库（bare）"), "Cache repository is not bare");
    assert_eq!(t!("无法创建独立工作区目录：{e}", e = "perm"), "Can't create isolated workspace directory: perm");
    assert_eq!(t!("git 执行失败（退出码 {code}）", code = 128), "git failed (exit code 128)");
    assert_eq!(t!("git 执行被信号中断"), "git terminated by signal");
    let sub_err = t!("子模块 {path} 在 .gitmodules 中声明，但仓库中缺少对应的子模块版本记录", path = "lib");
    assert!(!sub_err.to_lowercase().contains("gitlink"), "{sub_err}");
    assert_eq!(
        t!("{program} 执行失败（退出码 {code}）：{output}", program = "claude", code = 1, output = "boom"),
        "claude failed (exit code 1): boom"
    );
    assert_eq!(t!("新名称"), "New name");
    assert_eq!(t!("目标基准分支或提交"), "Target base branch or commit");
    assert_eq!(t!("目标提交"), "Target commit");
    assert_eq!(t!("贮藏编号"), "Stash index");
    assert_eq!(t!("文件路径"), "File path");
    assert_eq!(t!("保留方向"), "Keep side");
    assert_eq!(t!("分支名称"), "Branch name");
    assert_eq!(t!("远程仓库"), "Remote");
    set_locale(Locale::Zh);
    assert_eq!(t!("等待回答：{n} 个问题", n = 3), "等待回答：3 个问题");
}
