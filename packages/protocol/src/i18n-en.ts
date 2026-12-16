/** English for protocol-level texts shared by server and clients: group event messages, notifications, labels. */
export const protocolEn = {
  // Group events
  '{user} 创建了私聊 · 仅你和你的 Bot': '{user} started a direct chat · only you and your Bots',
  '{user} 创建了私聊 · 使用 {owner} 共享的 Bot':
    '{user} started a direct chat · with a Bot shared by {owner}',
  '{bot} · 使用独立的托管工作区': '{bot} · using a managed workspace of its own',
  '{bot} · 指定的工作目录 {path} 暂不可用，已自动改用其他工作区':
    '{bot} · The directory {path} it was given is not available; another workspace was picked automatically',
  '{bot} · 使用托管工作区，主人可在聊天区更换':
    '{bot} · using a managed workspace; its owner can change it from the chat',
  '{bot} 默认工作区不可用：{error}，改用托管工作区':
    '{bot} default workspace unavailable: {error}; using a managed workspace instead',
  '{user} 取消了 {bot} 的共享 · 私聊转为只读': '{user} stopped sharing {bot} · this chat is now read-only',
  '{user} 重新共享了 {bot}': '{user} shared {bot} again',
  '{user} 创建了群 · 成为群管理员': '{user} created the group · now group admin',
  '{user} 创建了群 · 成为群管理员 · 邀请 {invited}':
    '{user} created the group · now group admin · invited {invited}',
  '群绑定仓库 {url} · 基准分支 {branch} · 分区模式':
    'Group bound to repo {url} · base branch {branch} · partition mode',
  '群更换仓库 {url} · 基准分支 {branch} · 各 Bot 重建托管工作区':
    'Group switched to repo {url} · base branch {branch} · Bots are rebuilding managed workspaces',
  '群将工作分支设为 {workBranch}': 'Group work branch set to {workBranch}',
  群取消了固定工作分支: 'Group fixed work branch cleared',
  '{user} 添加了附加仓库 {url} · 默认分支 {branch}':
    '{user} added the extra repo {url} · default branch {branch}',
  '{user} 将附加仓库 {url} 的默认分支改为 {branch}':
    '{user} set the default branch of the extra repo {url} to {branch}',
  '{user} 将附加仓库地址 {old} 改为 {url} · 默认分支 {branch}':
    '{user} changed the extra repo URL {old} to {url} · default branch {branch}',
  '{user} 移除了附加仓库 {url}': '{user} removed the extra repo {url}',
  '{bot} 的回复未同步到飞书：它的飞书应用不在飞书群，请群管理员在群设置 · 飞书中点「拉入飞书群」':
    '{bot}\'s replies did not reach Feishu: its Feishu app is not in the chat. A group admin can click "Add to chat" in group settings · Feishu',
  '{bot} 的回复没有同步到飞书群：{what}{todo}': "{bot}'s reply did not reach the Feishu chat: {what} {todo}",
  '{bot} 没能自动拉入飞书群：{what}{todo}': '{bot} could not be added to the Feishu chat: {what} {todo}',
  // Feishu errors in plain words (feishu-errors.ts)
  '机器人不在飞书群里。': 'The bot is not in the Feishu chat.',
  '请群管理员把它拉入飞书群，或在飞书群设置里添加该机器人。':
    'A group admin can add it to the chat, or add the bot in the Feishu chat settings.',
  '共工机器人不在飞书群里，无法替你拉入成员或机器人。':
    'The Gonggong bot is not in the Feishu chat, so it cannot add members or bots for you.',
  '请在飞书群设置 › 群机器人里添加共工机器人后重试。':
    "Add the Gonggong bot under the chat's settings › Bots, then try again.",
  '飞书应用没有开启机器人能力。': 'The Feishu app has no bot capability.',
  '请应用管理员在飞书开放平台的「应用能力」里添加机器人，并发布新版本。':
    'Ask the app admin to add the Bot capability on the Feishu open platform and publish a new version.',
  '飞书应用还没发布，或相关成员不在它的可用范围内。':
    'The Feishu app is not published yet, or the people involved are outside its availability range.',
  '请应用管理员在飞书开放平台发布应用版本，并在飞书管理后台把可用范围设为需要的成员。':
    'Ask the app admin to publish a version on the Feishu open platform and set its availability to the people who need it in the Feishu admin console.',
  '飞书群设置了仅群主和管理员可添加成员。': 'The Feishu chat only lets its owner and admins add members.',
  '请飞书群主在群设置里改为所有人可添加，或把共工机器人设为群管理员。':
    'Ask the chat owner to let everyone add members in the chat settings, or make the Gonggong bot a chat admin.',
  '飞书群开启了禁言或仅部分成员可发言，机器人发不了消息。':
    'The Feishu chat is muted or only some members may speak, so the bot cannot post.',
  '请飞书群主在群设置里允许机器人发言。': 'Ask the chat owner to let the bot speak in the chat settings.',
  '飞书群已解散。': 'The Feishu chat was disbanded.',
  '请在群设置 · 飞书里取消关联，再关联或新建飞书群。':
    'Unlink it under group settings · Feishu, then link or create another Feishu chat.',
  '飞书应用缺少所需权限，或新开通的权限还没生效。':
    'The Feishu app lacks a required permission, or a newly granted one has not taken effect yet.',
  '请应用管理员在飞书开放平台开通所需权限（或在共工里点「更新权限」扫码确认），并发布版本。':
    'Ask the app admin to grant the permissions on the Feishu open platform (or click "Update permissions" in Gonggong and scan), then publish a version.',
  '飞书应用的凭证已失效。': "The Feishu app's credentials are no longer valid.",
  '请系统管理员检查 App Secret 是否被重置，并在共工里重新填写该飞书应用。':
    'Ask the system admin to check whether the App Secret was reset and enter the app again in Gonggong.',
  '你的飞书授权已过期。': 'Your Feishu authorization expired.',
  '请在个人设置里重新绑定飞书账号。': 'Link your Feishu account again in personal settings.',
  '调用飞书太频繁，被临时限流。': 'Feishu is rate limiting the calls for now.',
  '稍等片刻再试。': 'Wait a moment and try again.',
  '飞书返回了错误。': 'Feishu returned an error.',
  '请稍后重试；仍然失败时，把错误码发给系统管理员。':
    'Try again later; if it keeps failing, send the error code to the system admin.',
  '未绑定仓库 · 各 Bot 使用主人绑定的目录，仅分区模式':
    "No repo bound · each Bot uses its owner's directory, partition mode only",
  '{user} 邀请 {member} 加入群': '{user} invited {member} to the group',
  '{user} 加入了频道': '{user} joined the channel',
  '{admin} 同意 {user} 加入群': '{admin} let {user} join the group',
  '{user} 将本群归入团队分区「{section}」': '{user} filed this group under the team section "{section}"',
  '{user} 将本群移出团队分区': '{user} removed this group from its team section',
  入群申请: 'Join request',
  待处理入群申请: 'Join request to review',
  '{by} 申请加入群：{reason}': '{by} asked to join: {reason}',
  '{by} 申请加入群': '{by} asked to join',
  入群申请已通过: 'Join request approved',
  '{by} 同意你加入群': '{by} approved your join request',
  入群申请被拒绝: 'Join request declined',
  '{by} 拒绝了你的入群申请': '{by} declined your join request',
  '{user} 将本群设为公开频道': '{user} made this group a public channel',
  '{user} 将本群设为私有': '{user} made this group private',
  '{user} 将 {member} 移出群': '{user} removed {member} from the group',
  '{member} 随飞书群加入群': '{member} joined along with the Feishu chat',
  '欢迎 {member} 加入团队': 'Welcome {member} to the team',
  '欢迎 {member} 加入团队，有问题直接 @{bot}': 'Welcome {member} to the team. Got a question? Just @{bot}',
  '{member} 已退出飞书群，移出群': '{member} left the Feishu chat and was removed from the group',
  '飞书群里的消息现在会全部同步到本群（不触发 Bot），群管理员可在「群设置 · 飞书」关闭':
    'All messages of the Feishu chat now come into this group (without running Bots); group admins can turn this off in Group settings · Feishu',
  '未能将 {member} 拉入飞书群：{reason}': 'Could not add {member} to the Feishu chat: {reason}',
  '{owner} 作为 {bot} 的主人一并加入群': "{owner} joined the group as {bot}'s owner",
  '{bot} 被移出 · 工作区保留': '{bot} was removed · workspace kept',
  '{bot} 被移出 · {user} 的账号已停用': "{bot} was removed · {user}'s account was disabled",
  '{user} 将同步模式切换为强制同步，基准 Bot：{bot}':
    '{user} switched the group to force sync; base Bot: {bot}',
  '{user} 将同步模式切回分区模式，各 Bot 保留当前文件':
    '{user} switched the group back to partition mode; each Bot keeps its current files',
  '切换为强制同步失败，仍为分区模式：{reason}':
    'Switching to force sync failed; still in partition mode: {reason}',
  '基准 Bot 未能在 10 分钟内完成首版，已退回分区模式':
    'The base Bot did not submit the first version within 10 minutes; switched back to partition mode',
  '基准 Bot 已离开群': 'the base Bot left the group',
  '基准 Bot 所在电脑离线超过 10 分钟': "the base Bot's computer has been offline for over 10 minutes",
  '基准 Bot 所在机器离线超过 10 分钟': "the base Bot's computer has been offline for over 10 minutes",
  '{user} 修改了名称': '{user} changed the name',
  '{user} 修改了群名称与公告': '{user} changed the group name and notice',
  '{user} 开启了「仅群管理员可拉人」': '{user} turned on "Only admins can invite"',
  '{user} 关闭了「仅群管理员可拉人」': '{user} turned off "Only admins can invite"',
  '{user} 开启了「禁止直推基准分支」': '{user} turned on "No direct pushes to the base branch"',
  '{user} 关闭了「禁止直推基准分支」': '{user} turned off "No direct pushes to the base branch"',
  '{user} 把话题改名为「{title}」': '{user} renamed the thread to "{title}"',
  '{user} 恢复了话题的默认名称': '{user} reset the thread name',
  '{user} 开启了「Bot 回复进话题」': '{user} turned on "Bot replies in threads"',
  '{user} 关闭了「Bot 回复进话题」': '{user} turned off "Bot replies in threads"',
  '{user} 移除了群公告': '{user} removed the group notice',
  '{user} 将 {member} 设为群管理员': '{user} made {member} a group admin',
  '{user} 取消了 {member} 的群管理员': '{user} revoked group admin from {member}',
  '{user} 退出了群': '{user} left the group',
  '{user} 退出了团队': '{user} left the team',
  '{user} 被移出团队': '{user} was removed from the team',
  '{member} 接任群管理员': '{member} took over as group admin',
  '{user} 以团队管理员身份加入并成为群管理员': '{user} joined as team admin and is now group admin',
  '{user} 以团队管理员身份成为群管理员': '{user} is now group admin as team admin',
  '{user} 将 {bot} 在本群的审批方式设为「{tier}」':
    '{user} set {bot}\'s approval mode in this group to "{tier}"',
  '{user} 将 {bot} 在本群的审批方式恢复为跟随全局（{tier}）':
    "{user} reset {bot}'s approval mode in this group to follow the global setting ({tier})",
  // legacy
  '{user} 将 {bot} 在本群的档位设为「{tier}」': '{user} set {bot}\'s approval mode in this group to "{tier}"',
  '{user} 将 {bot} 在本群的档位恢复为跟随全局（{tier}）':
    "{user} reset {bot}'s approval mode in this group to follow the global setting ({tier})",
  '{user} 将 {bot} 在本群的模型设为 {model}': '{user} set the model of {bot} in this group to {model}',
  '{user} 将 {bot} 在本群的模型设为 {model} · {effort}':
    '{user} set the model of {bot} in this group to {model} · {effort}',
  '{user} 将 {bot} 在本群的附加目录设为 {dirs}':
    '{user} set the additional directories of {bot} in this group to {dirs}',
  '{user} 清空了 {bot} 在本群的附加目录': '{user} cleared the additional directories of {bot} in this group',
  '{user} 将 {bot} 在本群的自带目录设为 {dirs}': "{user} set {bot}'s own directories in this group to {dirs}",
  '{user} 清空了 {bot} 在本群的自带目录': "{user} cleared {bot}'s own directories in this group",
  '{user} 让 {bot} 在本群改用本机的 {repo}：{path}':
    '{user} switched {bot} to the local clone of {repo} in this group: {path}',
  '{user} 让 {bot} 在本群改回自动克隆的 {repo}':
    '{user} switched {bot} back to an automatic clone of {repo} in this group',
  '{user} 将 {bot} 在本群的模型恢复为跟随 Bot 默认':
    "{user} reset the model of {bot} in this group to follow the Bot's default",
  '{user} /stop · 停止 {bots} 的 {n} 个运行{chain}':
    '{user} /stop · stopped {n} {n:run|runs} of {bots}{chain}',
  '{user} /stop · 未 @ Bot，停止本群全部 {n} 个运行{chain}':
    '{user} /stop · no Bot mentioned, stopped all {n} {n:run|runs} in this group{chain}',
  '（含接力链，整条链终止）': ' (including relays; the whole chain was ended)',
  没有进行中的运行: 'Nothing is running',
  // legacy
  '{user} /stop · 停止 {bots} 的 {n} 个轮次{chain}':
    '{user} /stop · stopped {n} {n:run|runs} of {bots}{chain}',
  '{user} /stop · 未 @ Bot，停止本群全部 {n} 个轮次{chain}':
    '{user} /stop · no Bot mentioned, stopped all {n} {n:run|runs} in this group{chain}',
  没有运行中的轮次: 'Nothing is running',
  '/new 需要同时 @ 一个 Bot，如 /new @{bot}': '/new needs a Bot mention, e.g. /new @{bot}',
  '{bot} 下一轮将开新会话': '{bot} will start a new session next turn',
  '{bot} 已自动压缩上下文：{pre} → {post}': '{bot} compacted its context automatically: {pre} → {post}',
  '{bot} 已压缩上下文：{pre} → {post}': '{bot} compacted its context: {pre} → {post}',
  '{bot} 已自动压缩上下文': '{bot} compacted its context automatically',
  '{bot} 已压缩上下文': '{bot} compacted its context',
  '{bot} 压缩上下文失败：{error}': '{bot} failed to compact its context: {error}',
  '{user} 将 {bot} 切换到 {branch}{approval}': '{user} switched {bot} to {branch}{approval}',
  '{user} 为 {bot} 拉取了更新{approval}': '{user} pulled updates for {bot}{approval}',
  '{user} 提交了 {bot} 的改动：{subject}{approval}':
    '{user} committed the changes of {bot}: {subject}{approval}',
  '{user} 将 {bot} 的 {branch} 推送到 {remote}{approval}':
    '{user} pushed {branch} of {bot} to {remote}{approval}',
  '{user} 将 {bot} 的 {repo} 切换到 {branch}{approval}':
    '{user} switched {repo} of {bot} to {branch}{approval}',
  '{user} 为 {bot} 的 {repo} 拉取了更新{approval}': '{user} pulled updates for {repo} of {bot}{approval}',
  '{user} 提交了 {bot} 的 {repo} 改动：{subject}{approval}':
    '{user} committed the changes of {repo} of {bot}: {subject}{approval}',
  '{user} 将 {bot} 的 {repo} 的 {branch} 推送到 {remote}{approval}':
    '{user} pushed {branch} of {repo} of {bot} to {remote}{approval}',
  '{user} 在 {bot} 的工作区执行了 {summary}{approval}':
    '{user} ran {summary} in the workspace of {bot}{approval}',
  '{user} 在 {bot} 的 {repo} 执行了 {summary}{approval}': '{user} ran {summary} in {repo} of {bot}{approval}',
  '（{owner} 批准）': ' (approved by {owner})',
  正在压缩上下文: 'Compacting context',
  '/cd 仅分区模式可用；强制同步群里非托管工作区的 Bot 为「不参与」':
    '/cd is only available in partition mode; in force-sync groups, Bots without a managed workspace sit out',
  '/cd 需要 @ 一个 Bot，如 /cd @{bot} /本机/绝对路径，或 /cd @{bot} --reset 回到托管':
    '/cd needs one Bot mention, e.g. /cd @{bot} /absolute/local/path, or /cd @{bot} --reset to go back to managed',
  '只有 Bot 主人可以使用 /cd': "Only the Bot's owner can use /cd",
  '/cd 需要本机绝对路径，如 /Users/me/code/repo':
    '/cd needs an absolute local path, e.g. /Users/me/code/repo',
  '{bot} 离线，无法执行 /cd': '{bot} is offline and cannot run /cd',
  '{bot} 绑定工作区失败：{error}': '{bot} failed to bind the workspace: {error}',
  '✓ {bot} 已使用托管工作区': '✓ {bot} now uses the managed workspace',
  '✓ {bot} 已绑定到 {path}（本机目录）': '✓ {bot} is bound to {path} (local folder)',
  '已请求 {bot} 使用托管工作区，等待所在电脑确认…':
    'Asked {bot} to use the managed workspace; waiting for its computer to confirm…',
  '已请求 {bot} 使用托管工作区，等待本机确认…':
    'Asked {bot} to use the managed workspace; waiting for this computer to confirm…',
  '已请求 {bot} 绑定到 {path}，等待所在电脑校验…':
    'Asked {bot} to bind to {path}; waiting for its computer to check…',
  '已请求 {bot} 绑定到 {path}，等待本机校验…':
    'Asked {bot} to bind to {path}; waiting for this computer to check…',
  '{bot} 加入': '{bot} joined',
  '{bot} · 使用托管工作区，等待所在电脑克隆…':
    '{bot} · using a managed workspace; waiting for its computer to clone…',
  '{bot} · 使用托管工作区，等待本机克隆…':
    '{bot} · using a managed workspace; waiting for this computer to clone…',
  '{bot} · 所在电脑离线，上线后克隆托管工作区':
    "{bot} · its computer is offline; the managed workspace will be cloned once it's back",
  '{bot} · 客户端离线，上线后克隆托管工作区':
    '{bot} · client offline; the managed workspace will be cloned once it is back',
  '{bot} · daemon 离线，上线后克隆托管工作区':
    '{bot} · client offline; the managed workspace will be cloned once it is back',
  '{bot} · 等待 {owner} 绑定工作区': '{bot} · waiting for {owner} to bind a workspace',
  '群解绑仓库 · 各 Bot 改用默认工作区或本机目录，自动克隆保留在本机':
    'The group repo was unbound · Bots switch to their default or local folders; automatic clones stay on their computers',
  '{bot} · 等待 {owner} 确认工作区：自动克隆或使用本机已有目录':
    '{bot} · waiting for {owner} to choose a workspace: an automatic clone or an existing local folder',
  '{bot} 等待 {owner} 确认工作区，本次未执行；确认后重新发起即可':
    '{bot} is waiting for {owner} to choose a workspace, so this did not run; resend once it is chosen',
  '{bot} · 所在电脑离线，上线后使用默认工作区':
    "{bot} · its computer is offline; the default workspace will be used once it's back",
  '{bot} · 客户端离线，上线后使用默认工作区':
    '{bot} · client offline; the default workspace will be used once it is back',
  '{bot} · daemon 离线，上线后使用默认工作区':
    '{bot} · client offline; the default workspace will be used once it is back',
  '{bot} 默认工作区不可用：{error}，等待 {owner} 绑定工作区':
    '{bot} default workspace unavailable: {error}; waiting for {owner} to bind a workspace',
  '{bot} · 使用默认工作区 {path}（主人可改绑）':
    '{bot} · using the default workspace {path} (the owner can rebind it)',
  '{bot} · 已克隆到托管工作区': '{bot} · cloned into the managed workspace',
  '{bot} · 已创建托管工作树': '{bot} · created a managed worktree',
  '{bot} · 客户端已克隆到托管工作区': '{bot} · client cloned into the managed workspace',
  '{bot} · daemon 已 clone 到托管工作区': '{bot} · client cloned into the managed workspace',
  '{bot} 工作区创建失败：{error}': '{bot} failed to create the workspace: {error}',
  '{bot} 还没有工作区，本次未执行；{owner} 绑定工作区后重新发起即可':
    '{bot} has no workspace yet, so this did not run; resend after {owner} binds one',
  '{bot} 所在的电脑连不上仓库（{reason}），本次未执行；{owner} 配置后点「重新检查」':
    '{bot}\'s computer cannot reach the repo ({reason}), so this run didn\'t start; {owner} can configure it and click "Recheck"',
  // legacy
  '{bot} 所在机器无法访问仓库（{reason}），本次未执行；{owner} 配置后点「重新检查」':
    '{bot}\'s computer cannot reach the repo ({reason}), so this was not run; {owner} can fix it and click "Recheck"',
  '丢弃本轮改动失败：{error}': 'Failed to discard the changes of this turn: {error}',
  未知错误: 'Unknown error',
  'Bot 离线': 'Bot offline',

  // Run steps
  'Bot 离线，等待上线': 'Bot offline; waiting for it to come online',
  '这台电脑的共工客户端版本过旧，升级后才能运行这种 Agent 的 Bot':
    "This computer's Gonggong client is too old for this Bot's Agent; upgrade it to run this Agent",
  '执行机器的共工客户端版本过低，升级后才能运行这种 Agent 的 Bot':
    "This computer's Gonggong client is too old for this Bot's Agent; upgrade it to run this Agent",
  工作区准备中: 'Preparing the workspace',
  等待切换为强制同步: 'Waiting for the switch to force sync',
  等待同步对齐: 'Waiting for the workspace to align with force sync',
  等待处理本地改动: 'Waiting for local changes to be resolved',
  等待处理同步冲突: 'Waiting for the sync conflict to be resolved',
  '本群上一轮未结束，排第 {n}': 'Previous turn in this group still running; #{n} in line',
  '本话题上一轮未结束，排第 {n}': 'Previous turn in this thread still running; #{n} in line',
  '该 Bot 忙，排第 {n}': 'This Bot is busy; #{n} in line',
  '共工客户端重启，本轮已中断': 'The Gonggong client restarted; this turn was interrupted',
  'daemon 重启，本轮已中断': 'The Gonggong client restarted; this turn was interrupted',
  '{user} 的账号已停用，本轮中断': "{user}'s account was disabled; this turn was interrupted",
  '触发消息已撤回，请求已失效': 'The triggering message was recalled; request expired',
  '触发消息已撤回，已作废': 'The triggering message was recalled; request expired',
  '消息已编辑，已重新运行': 'Message edited; run again',
  '等待回答：{n} 个问题': 'Awaiting answers: {n} {n:question|questions}',
  '{who} 已回答': '{who} answered',
  '无人回答，Agent 按推荐项继续': 'No answer; the Agent continues with the recommended options',
  '无人回答，agent 按推荐项继续': 'No answer; the agent continues with the recommended options',
  '已回答，等待 Bot 电脑重连后继续…': "Answered; waiting for the Bot's computer to reconnect…",
  '提问超时，等待 Bot 电脑重连后继续…': "Question timed out; waiting for the Bot's computer to reconnect…",
  '等待审批：{title}': 'Awaiting approval: {title}',
  '已批准：{title}': 'Approved: {title}',
  '请求被拒绝，agent 自行绕路': 'Request denied; the Agent will try another way',
  '已批准，等待 Bot 电脑重连后继续…': "Approved; waiting for the Bot's computer to reconnect…",
  '已拒绝，等待 Bot 电脑重连后继续…': "Denied; waiting for the Bot's computer to reconnect…",
  '审批超时，等待 Bot 电脑重连后继续…': "Approval timed out; waiting for the Bot's computer to reconnect…",
  '正在停止，等待电脑响应…': 'Stopping; waiting for the computer to respond…',
  '{user} 停止了运行': '{user} stopped the run',
  '{user} 终止了整条接力链': '{user} ended the whole relay',
  '{user} 停止了运行 · Bot 所在电脑 {n} 秒内未响应，已强制结束':
    "{user} stopped the run · The Bot's computer didn't respond within {n}s; ended anyway",
  '{step} · 分区模式：已改的 {n} 个文件留在工作区，未提交':
    '{step} · partition mode: {n} changed {n:file stays|files stay} in the workspace, uncommitted',
  '{step} · 强制同步：已改的 {n} 个文件待处理，未提交':
    '{step} · force sync: {n} changed {n:file awaits|files await} a decision, not submitted',
  // Steps of runs stopped before the wording change.
  '整条链已被 {user} /stop 终止': 'The whole relay was ended by {user} with /stop',
  '{user} 执行了 /stop': '{user} ran /stop',
  'Bot 离线超过 {n} 分钟，已失效并通知 {user}':
    'Bot offline for over {n} {n:minute|minutes}; expired and {user} was notified',
  'Bot 离线超过 {n} 分钟，已作废并通知 {user}':
    'Bot offline for over {n} {n:minute|minutes}; expired and {user} was notified',
  '运行出错：{error}': 'Run error: {error}',
  '运行出错：{agent} 尚未登录或登录已过期': 'Run error: {agent} is not signed in or its session has expired',
  '{agent} 尚未登录或登录已过期，请先登录官方账号或在供应商中配置 API Key':
    '{agent} is not signed in or its session has expired; sign in with an official account or configure an API key provider',
  账号登录: 'Account login',
  'agent 异常：{error}': 'Run error: {error}',
  'Bot 未绑定或未确认，不能被触发': "The Bot isn't bound or confirmed and can't be triggered",
  '只有 Bot 主人可以触发，未启动运行': 'Only its owner can trigger this Bot; no run started',
  '只有指定成员可以触发，未启动运行': 'Only its allowlist can trigger this Bot; no run started',
  '该 Bot 仅允许主人触发，未启动运行': 'Only its owner can trigger this Bot; no run started',
  '该 Bot 仅允许指定名单触发，未启动运行': 'Only its allowlist can trigger this Bot; no run started',

  // Group list previews
  你撤回了一条消息: 'You recalled a message',
  '{user} 撤回了一条消息': '{user} recalled a message',

  // Tier labels
  只读: 'Read-only',
  工作区写入: 'Workspace write',
  完全访问: 'Full access',
  需要审批: 'Needs approval',
  完全允许: 'Allow everything',

  // Repo access reasons
  无权限或仓库不存在: 'no permission or the repo does not exist',
  分支不存在: 'branch does not exist',
  网络或证书问题: 'network or certificate problem',
  连接超时: 'connection timed out',
  工作区元数据损坏: 'workspace metadata is broken',

  // Notifications
  审批请求: 'Approval request',
  待审批: 'Pending approval',
  '{bot} 请求执行 {title}': '{bot} asks to run {title}',
  提问: 'Question',
  待回答: 'Awaiting answer',
  '{bot} 向你提了 {n} 个问题': '{bot} asked you {n} {n:question|questions}',
  'Bot 离线超时': 'Expired: Bot offline',
  'Bot 离线作废': 'Expired: Bot offline',
  '你 @{bot} 的请求等待 {n} 分钟未上线，已失效':
    'Your request to @{bot} expired after {n} {n:minute|minutes} waiting for it to come online',
  '你 @{bot} 的请求等待 {n} 分钟未上线，已作废':
    'Your request to @{bot} expired after {n} {n:minute|minutes} waiting for it to come online',
  接力链结束: 'Relay finished',
  '{n} 跳完成': '{n} {n:hop|hops} completed',
  '{n} 跳 · 已手动停止': '{n} {n:hop|hops} · stopped manually',
  'Bot 无法访问仓库': 'Bot cannot reach the repo',
  '{bot} 所在的电脑连不上 {repo}（{reason}），配置后在群里点「重新检查」':
    '{bot}\'s computer cannot reach {repo} ({reason}); fix it, then click "Recheck" in the group',
  '{bot} 所在机器无法访问 {repo}（{reason}），配置后在群里点「重新检查」':
    '{bot}\'s computer cannot reach {repo} ({reason}); fix it, then click "Recheck" in the group',
  '待确认 Bot': 'Bot to confirm',
  插件运行授权: 'Plugin authorization',
  电脑接入申请: 'Computer connect request',
  待确认的电脑接入: 'Computer waiting to be allowed',
  机器接入申请: 'Computer connect request',
  待确认的机器接入: 'Computer waiting to be allowed',
  '{machine} 请求接入': '{machine} asks to connect',
  待授权的插件: 'Plugin to authorize',
  连接即将过期: 'Connection expiring',
  '你的 {connector} 登录在 {machine} 上将在两天内过期，请重新连接':
    'Your {connector} login on {machine} expires within 2 days; connect again',
  // legacy
  '{connector}在 {machine} 上的登录两天内过期，请重新连接':
    'Your {connector} login on {machine} expires within 2 days; connect again',
  '插件 {plugin} {version} 要在 {machine} 上运行代码，请确认':
    'Plugin {plugin} {version} wants to run code on {machine}. Please confirm',
  '{by} 为你创建了 {bot}，请确认绑定': '{by} created {bot} for you; please confirm the binding',
  '共享 Bot': 'Shared Bot',
  '有人@我': 'Mentioned',
  'Bot 回复了我': 'Bot replied to me',
  '{bot} 在话题里回复了你：{text}': '{bot} replied to you in a thread: {text}',
  稍后处理提醒: 'Reminder',
  共享申请: 'Share request',
  待处理共享申请: 'Share request to review',
  'Git 操作申请': 'Git request',
  '待审批 Git 操作': 'Git request to review',
  '{by} 申请让 {bot} {action}': '{by} asks {bot} to {action}',
  '{by} 申请使用 {bot}：{reason}': '{by} asks to use {bot}: {reason}',
  '{by} 申请使用 {bot}': '{by} asks to use {bot}',
  共享申请已通过: 'Share request approved',
  '{by} 同意共享 {bot}，已为你打开私聊': '{by} shared {bot} with you; a direct chat is open',
  共享申请被拒绝: 'Share request declined',
  '{by} 拒绝共享 {bot}': '{by} declined to share {bot}',
  '{by} 将 {bot} 共享给你，可以和它私聊': '{by} shared {bot} with you, you can now chat with it directly',

  // Agent config
  默认模型: 'Default model',
  关闭: 'Off',
  极低: 'Minimal',
  低: 'Low',
  中: 'Medium',
  高: 'High',
  超高: 'Extra high',
  最高: 'Max',

  // Messages
  该消息已撤回: 'This message was recalled',

  // Validation
  '请填写 Token': 'Enter a token',
  填写群名称: 'Enter a group name',
  填写分区名称: 'Enter a section name',
  填写项目名称: 'Enter a project name',
  填写对话标题: 'Enter a chat title',
  选择要分享的回复: 'Choose a reply to share',
  选择要分享的作品: 'Choose a work to share',
  'sha256 需为 64 位十六进制': 'sha256 must be 64 hex characters',
  '版本号需为 x.y.z': 'Version must be x.y.z',
  工作分支名格式无效: 'Invalid work branch name',
  工作分支不能与基准分支相同: 'Work branch cannot be the same as the base branch',
  '工作分支不能使用保留前缀 gg/': 'Work branch cannot use the reserved prefix gg/',

  // System parameters
  '会话恢复失败时补送的群聊上下文（token 上限）':
    'Group chat context replayed when a session cannot resume (max tokens)',
  '每轮随消息附带的群聊上下文（token 上限）': 'Group chat context sent with each turn (max tokens)',
  完整运行过程保留: 'Keep full run details for',
  'Bot 闲置后下次对话自动开新会话': 'Start a new Bot session after idle for',
  预览无人访问后自动关闭: 'Close previews after no visits for',
  预览公开链接最长有效期: 'Longest validity of a public preview link',
  单个附件大小上限: 'Max size of one attachment',
  每条消息附件数: 'Attachments per message',
  提问卡片每张题数上限: 'Max questions per question card',
  电脑心跳间隔: 'Computer heartbeat interval',
  '电脑离线判定（连续未收到心跳）': 'Computer offline after (missed heartbeats in a row)',
  机器心跳间隔: 'Computer heartbeat interval',
  '机器离线判定（连续未收到心跳）': 'Computer offline after (missed heartbeats in a row)',
  '服务器备份（每日）保留': 'Keep daily server backups for',
  删群后存档保留: 'Keep archives of deleted groups for',
  '权限审批等待 · 群默认': 'Approval wait · group default',
  '接力链长上限 · 群默认': 'Max relay length · group default',
  'Bot 离线时请求等待上线 · 群默认': 'Wait for an offline Bot · group default',
  'Bot 并发上限 · 新建默认': 'Bot concurrency limit · default for new Bots',
  秒: 'sec',
  条: 'messages',
  天: 'days',
  小时: 'hours',
  个: '',
  题: 'questions',
  次: 'times',
  分钟: 'min',
  跳: 'hops',
  // Scheduled tasks
  '仅一次 · {at}': 'Once · {at}',
  '每天 {time}': 'Every day at {time}',
  '每个工作日 {time}': 'Every weekday at {time}',
  '每{day} {time}': 'Every {day} at {time}',
  '每月 {d} 日 {time}': 'Monthly on day {d} at {time}',
  '每 {n} 分钟': 'Every {n} min',
  '每小时第 {m} 分': 'Every hour at minute {m}',
  '每 {n} 小时': 'Every {n} hours',
  'cron {expr}': 'cron {expr}',
  周日: 'Sunday',
  周一: 'Monday',
  周二: 'Tuesday',
  周三: 'Wednesday',
  周四: 'Thursday',
  周五: 'Friday',
  周六: 'Saturday',
  'cron 表达式无效': 'Invalid cron expression',
  '执行间隔不能小于 {n} 分钟': 'Runs must be at least {n} min apart',
  执行时间已过: 'That time has passed',
  '{who} 创建了定时任务「{name}」': '{who} created the scheduled task "{name}"',
  '定时任务「{name}」上次尚未结束，本次跳过':
    'Scheduled task "{name}": the last run is still going, skipped this time',
  '定时任务「{name}」的候选 Bot 都不可用（{bots}），本次跳过':
    'Scheduled task "{name}": no candidate Bot is available ({bots}), skipped this time',
  '定时任务「{name}」为 {bot} 设置的模型已不可用（{pick}），本次按默认运行':
    'Scheduled task "{name}": the model set for {bot} is no longer available ({pick}), running with the defaults this time',
  'Webhook「{name}」为 {bot} 设置的模型已不可用（{pick}），本次按默认运行':
    'Webhook "{name}": the model set for {bot} is no longer available ({pick}), running with the defaults this time',
  '{bot} 请 {user} 填写 MCP「{name}」的密钥：{keys}':
    '{bot} asks {user} to fill in the secrets of MCP "{name}": {keys}',
  '{bot} 请 {user} 填写自己的密钥：{names}': '{bot} asks {user} to fill in their own secrets: {names}',
  '{bot} 请管理员填写密钥：{names}': '{bot} asks an admin to fill in the secrets: {names}',
  '{bot} 请管理员按 Skill「{skill}」的声明创建密钥：{names}':
    '{bot} asks an admin to create the secrets skill "{skill}" declares: {names}',
  '已填写密钥，{bot} 继续处理': 'Secrets filled, {bot} carries on',
  '已填写密钥，重新 @{bot} 即可继续': 'Secrets filled, @{bot} again to carry on',
  '{bot} 请 {user} 连接{title}': '{bot} asks {user} to connect {title}',
  '已连接{title}，{bot} 继续处理': '{title} connected, {bot} carries on',
  '已连接{title}，重新 @{bot} 即可继续': '{title} connected, @{bot} again to carry on',
  '{bot} 的进度：{title}': "{bot}'s progress: {title}",
  '产物「{title}」': 'Artifact "{title}"',
  '托管网页「{title}」': 'Hosted site "{title}"',
  '产物「{title}」从群「{group}」移入': 'Artifact "{title}", moved here from "{group}"',
  '产物「{title}」已移到群「{group}」': 'Artifact "{title}" moved to "{group}"',
  '产物「{title}」已关联到本群': 'Artifact "{title}" linked to this group',
  '产物「{title}」已取消关联本群': 'Artifact "{title}" unlinked from this group',
  '{user} 分享了作品「{title}」': '{user} shared the work "{title}"',
  '{bot} 提议用「{plugin}」创作，等群成员确认':
    '{bot} proposes a {plugin} creation, waiting for a member to confirm',
  '{user} 置顶了一条消息：{text}': '{user} pinned a message: {text}',
  '{user} 把「{title}」设为仅创建人可见': '{user} made "{title}" visible to its creator only',
  '{user} 把「{title}」设为仅所有者可见': '{user} made "{title}" visible to its owner only',
  '{user} 把「{title}」设为本群可见': '{user} made "{title}" visible to this group',
  '{user} 把「{title}」设为团队可见': '{user} made "{title}" visible to the team',
  '{user} 把「{title}」的所有者转让给 {owner}': '{user} transferred ownership of "{title}" to {owner}',
  // Historical events written before cross-team `all` visibility was retired.
  '{user} 把「{title}」设为全员可见': '{user} made "{title}" visible to everyone',
  '{user} 取消置顶了一条消息：{text}': '{user} unpinned a message: {text}',
  '{user} 添加了标签：{title}': '{user} added the tab: {title}',
  '{user} 删除了标签：{title}': '{user} deleted the tab: {title}',
  '{who} 新建了知识库条目「{title}」': '{who} added the knowledge entry "{title}"',
  '{who} 更新了知识库条目「{title}」': '{who} updated the knowledge entry "{title}"',
  '{who} 删除了知识库条目「{title}」': '{who} deleted the knowledge entry "{title}"',
  '{who} 将知识库条目「{title}」回滚到 v{version}':
    '{who} rolled the knowledge entry "{title}" back to v{version}',
  '{who} 置顶了知识库条目「{title}」': '{who} pinned the knowledge entry "{title}"',
  '{who} 取消置顶了知识库条目「{title}」': '{who} unpinned the knowledge entry "{title}"',
  '定时任务「{name}」已停用：{reason}': 'Scheduled task "{name}" was turned off: {reason}',
  仅一次的任务已执行: 'it was a one-off and has run',
  '连续 {n} 次失败': 'it failed {n} times in a row',
  '候选 Bot 都已不在群内': 'none of its Bots are in the group anymore',
  主人已不在群内: 'its owner left the group',
  '错过执行时间超过 24 小时': 'it missed its time by over 24 hours',
  定时任务已停用: 'Scheduled task turned off',
  本地有改动: 'Local changes',
  '{bot} 的工作区有 {n} 个文件被本地修改，强制同步已暂停，请提交或丢弃':
    "{n} {n:file|files} in {bot}'s workspace changed locally; force sync is paused until they are submitted or discarded",
  同步冲突: 'Sync conflict',
  '@{bot} 的改动与 v{version} 冲突：{n} 个文件':
    "@{bot}'s changes conflict with v{version}: {n} {n:file|files}",
  // Force sync failure reasons: the daemon's `reason!` templates (crates/gonggong) and the server's own
  '{path} 不是冲突文件': '{path} is not a conflicting file',
  '{path} 不能交给 Bot 合并': '{path} cannot be merged by the Bot',
  '{path} 与 {other} 只有大小写不同，在 macOS 与 Windows 上会冲突':
    '{path} and {other} differ only in case and clash on macOS and Windows',
  '{path} 在 Windows 上是非法文件名': "{path} isn't a valid file name on Windows",
  '{path} 是符号链接，不能同步': "{path} is a symbolic link and can't be synced",
  '{path} 有 {size} MB，超过单文件上限 {max} MB，请加入 .gitignore':
    '{path} is {size} MB, over the {max} MB per-file limit; add it to .gitignore',
  '{path} 的文件名不是 UTF-8 编码': "The name of {path} isn't UTF-8",
  '{path} 路径超过 260 个字符': '{path} is longer than 260 characters',
  '上传同步内容失败：{e}': "Couldn't upload sync content: {e}",
  '下载同步内容失败：{e}': "Couldn't download sync content: {e}",
  '同步提交被拒绝：与权威版本冲突': 'Sync submission rejected: it conflicts with the authoritative version',
  '同步提交被拒绝：基准版本无效': 'Sync submission rejected: its base version is invalid',
  '同步提交被拒绝：文件内容未上传完整': 'Sync submission rejected: not all file contents were uploaded',
  '同步提交被拒绝：该副本未参与强制同步':
    'Sync submission rejected: this replica does not take part in force sync',
  '同步提交被拒绝：超过单版体积上限': 'Sync submission rejected: over the per-version size limit',
  强制同步还没有版本: 'Force sync has no version yet',
  找不到待处理的同步冲突: 'No held sync conflict found',
  '找不到待处理的同步冲突，无法合并': 'No held sync conflict found; cannot merge',
  '无法读取 {path}：{e}': "Couldn't read {path}: {e}",
  无法连接服务器同步接口: "Can't reach the server's sync API",
  '本机同步状态丢失，正在重新对齐': 'This computer lost its sync state; realigning',
  '这台电脑同步状态丢失，正在重新对齐': 'This computer lost its sync state; realigning',
  '本版改动共 {size} MB，超过单版上限 {max} MB（最大的是 {path}），请把大文件加入 .gitignore':
    "This version's changes total {size} MB, over the {max} MB per-version limit (largest: {path}); add large files to .gitignore",
  '本版改动共 {n} 个文件，超过单版上限 {max} 个（最多的是 {path}），请把生成的文件加入 .gitignore':
    'This version changes {n} files, over the {max}-file per-version limit (most in {path}); add generated files to .gitignore',
  '本轮异常结束，改动未提交，待 Bot 主人处理':
    'The turn ended abnormally; its changes were not submitted and await the Bot owner',
  '疑似密钥文件 {path}，未被 git 跟踪，请加入 .gitignore 或移出工作区':
    "{path} looks like a secret file and isn't tracked by git; add it to .gitignore or move it out of the workspace",
  等待服务器确认同步提交超时: 'Timed out waiting for the server to confirm the sync submission',
  '副本内容与 v{version} 不一致': 'The replica does not match v{version}',
  '共工客户端版本过旧，请升级': 'The Gonggong client is too old to sync; please upgrade',
  'daemon 版本过旧，请升级': 'The Gonggong client is too old to sync; please upgrade',
  '分支自「{group}」，以下是分支点之前的对话：\n{summary}':
    'Branched from "{group}"; the conversation before the branch point:\n{summary}',
  '分支自「{group}」，分支点之前没有对话':
    'Branched from "{group}"; there was no conversation before the branch point',
  引入申请: 'Install request',
  待处理的引入申请: 'Install request to handle',
  '{by} 申请把 {listing} 引入到 {target}': '{by} asks to install {listing} into {target}',
  引入申请结果: 'Install request decided',
  '{listing} 已引入到 {target}': '{listing} was installed into {target}',
  '引入 {listing} 到 {target} 的申请被拒绝': 'Your request to install {listing} into {target} was declined',
  审核结果: 'Review result',
  '{listing} r{revision} 审核通过': '{listing} r{revision} was approved',
  '{listing} r{revision} 被驳回': '{listing} r{revision} was rejected',
  '{text}：{reason}': '{text}: {reason}',
  审核请求: 'Review request',
  待审核: 'Awaiting review',
  '{by} 提交了 {listing} r{revision}，等你审核': '{by} submitted {listing} r{revision} for your review',
  封禁通知: 'Ban notice',
  '{listing} 已被封禁': '{listing} was banned',
  '{listing} 已解除封禁': '{listing} was unbanned',
  引入申请已撤回: 'Install request withdrawn',
  '{by} 撤回了把 {listing} 引入到 {target} 的申请':
    '{by} withdrew the request to install {listing} into {target}',
  版本更新: 'New version',
  '我的 Skill': 'My Skills',
  '、': ', ',
  '{targets} 引入的 {listing} 已自动升级到 r{revision}':
    '{listing} installed in {targets} was upgraded to r{revision}',
  '{targets} 引入的 {listing} 已被封禁，下一轮起停止加载，建议移除':
    '{listing} installed in {targets} was banned and stops loading from the next turn; consider removing it',
  '{targets} 引入的 {listing} 已解除封禁，恢复加载':
    '{listing} installed in {targets} was unbanned and loads again',
  // Agent registry (agents.ts)
  腾讯: 'Tencent',
  阿里巴巴: 'Alibaba',
  月之暗面: 'Moonshot AI',
  'OpenCode 使用它自己的登录：在这台电脑上运行 opencode auth login 登录或填写 API Key':
    'OpenCode keeps its own login: run opencode auth login on this computer to sign in or enter an API key',
  '需要 Node.js ≥ 22.19': 'Needs Node.js ≥ 22.19',
  深度求索: 'DeepSeek',
  '需要 Node.js ≥ 24.9': 'Needs Node.js ≥ 24.9',
  'pi 使用它自己的登录：在这台电脑上运行 pi，输入 /login 登录或填写 API Key':
    'pi keeps its own login: run pi on this computer and type /login, or enter an API key',
  'Antigravity CLI 使用它自己的登录：在这台电脑上运行 agy，用 Google 账号登录':
    'Antigravity CLI keeps its own login: run agy on this computer and sign in with Google',
  '审批方式已切换为「完全允许」，自动批准：{title}':
    'Approval mode switched to "Allow everything"; auto-approved: {title}',
  // Plugin market redesign & bot assembled capabilities
  平台: 'Platform',
  已就绪: 'Ready',
  开箱即用: 'Ready to use',
  已连接: 'Connected',
  已停用: 'Disabled',
  已封禁: 'Banned',
  待填凭据: 'Needs credentials',
  待连接账号: 'Account needed',
  待电脑主人授权: 'Awaiting computer owner approval',
  待电脑主人确认: 'Awaiting computer owner confirmation',
  '有更新 r{n}': 'Update r{n}',
  '等 {owner} 在 {machine} 上授权': 'Waiting for {owner} to approve on {machine}',
  '等 {owner} 在 {machine} 上连接': 'Waiting for {owner} to connect on {machine}',
  官方插件: 'Official plugin',
  官方创作插件: 'Official creation plugin',
  团队统一开启: 'Enabled for team',
  本群已开启: 'Enabled in group',
  仓库统一开启: 'Enabled for repository',
  '我的个人插件 · 仅你 @ 时生效': 'My personal plugin · active when you @ it',
  '随你进入全部 {n} 个群': 'Follows you across all {n} {n:group|groups}',
  '使用 {account} 的{title}账号': "Using {account}'s {title} account",
  '使用 {owner} 的{title}账号': "Using {owner}'s {title} account",
  缺少你的凭据: 'Missing your credentials',
  缺少凭据: 'Missing credentials',
  客户端版本过低: 'Client version too old',
  电脑离线: 'Computer offline',
  当前引擎暂不支持: 'Not supported by this engine',
  未开启本机程序权限: 'Local execution disabled',
  '你还没有填写 {names}；填完后即可使用':
    'You have not filled {names} yet; fill them to start using this plugin',
  '缺少共享凭据 {names}，请联系管理员填写': 'Missing shared credentials {names}; ask an admin to fill them',
  '含本机程序，需要在你的电脑「{machine}」允许运行': 'Runs locally; allow it on your computer "{machine}"',
  '含本机程序，需要 {owner} 在「{machine}」点一次允许运行':
    'Runs locally; ask {owner} to allow it on "{machine}"',
  '{machine} 当前客户端版本为 {current}，升级到 v{min} 后自动启用':
    '{machine} is on client {current}; upgrade to v{min} to enable automatically',
  '当前电脑客户端版本过低，请升级到 v{min} 以上':
    'Client version on this computer is too old; upgrade to v{min} or later',
  '运行电脑「{machine}」当前离线，上线后自动恢复':
    'Computer "{machine}" is offline; it will recover automatically once online',
  '该 Bot 尚未绑定运行电脑': 'This Bot is not bound to a computer yet',
  '该插件暂不支持此 Bot 使用的引擎': "This plugin does not support this Bot's engine",
  '管理员尚未开启「插件运行本机程序」系统开关': 'An administrator has not enabled local plugin execution yet',
  '需要在你的电脑「{machine}」上连接{title}账号': 'Connect your {title} account on your computer "{machine}"',
  '需要 {owner} 在「{machine}」上连接{title}账号': 'Ask {owner} to connect {title} on "{machine}"',
  '请先在「{machine}」上连接{title}账号，群里就能直接使用了':
    'Please connect {title} on "{machine}" so the group can use it',
  未授权: 'Not authorized',
  该插件不需要本机运行授权: 'This plugin does not require local execution approval',
  该插件不是外部账号连接插件: 'This plugin does not use an external account connection',
  这台电脑不在当前范围内: 'This computer is not in the selected scope',
  版本未知: 'unknown',
  未知电脑: 'Unknown computer',
  电脑主人: 'the owner',
  '已请求 {bot} 从 {path} 派生工作树，等待所在电脑创建…':
    'Requested {bot} to derive a worktree from {path}; waiting for its computer…',
  '{bot} 已从本机仓库派生工作树：{path}': '{bot} derived a worktree from the local repo: {path}',
  '这台电脑的共工客户端版本过旧，升级后才能使用当前独立工作区':
    'Client version on this computer is too old; upgrade to use the active isolated workspace',
  '{bot} · 独立工作区已就绪（{branch}）': '{bot} · Isolated workspace ready ({branch})',
  '{bot} · 独立工作区准备失败：{error}': '{bot} · Isolated workspace preparation failed: {error}',
  '{bot} · 已切换工作区（{label}），下次将开启新会话':
    '{bot} · Switched workspace ({label}); next turn will start a new session',
  '{user} 将 {bot} 切换到独立工作区 {branch}，下次将开启新会话':
    '{user} switched {bot} to isolated workspace {branch}; next turn will start a new session',
  '{user} 将 {bot} 切回默认托管工作区，下次将开启新会话':
    '{user} switched {bot} back to the managed workspace; next turn will start a new session',
  '分支 {branch} 已被其他工作区占用': 'Branch {branch} is already in use by another workspace',
  '操作失败（详细信息仅 Bot 主人可见）': 'Operation failed (details are visible only to the Bot owner)',
  无效的修订: 'Invalid revision',
  '不能将共工托管目录或独立工作区目录作为 /cd 目录':
    'Cannot use a Gonggong managed or isolated directory as a /cd target',
  '{bot} 当前正在运行或收尾，等运行结束后再执行 /cd':
    '{bot} is running or finalizing; wait for it to finish before running /cd',
  '上次排查尚未结束，本次不触发 Bot。':
    'The previous run has not finished yet, so the Bot was not triggered this time.',
  '{bot} 当前独立工作区未就绪，本次未执行；请等待完成或切换回其他工作区':
    "{bot}'s active isolated workspace is not ready, so this turn did not run; wait for it to finish or switch workspaces",
} satisfies Record<string, string>
export type ProtocolKey = keyof typeof protocolEn
