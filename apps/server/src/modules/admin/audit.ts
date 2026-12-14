import {
  type AuditDto,
  type AuditQuery,
  type I18nText,
  SYSTEM_PARAM_VIEW,
  type Tier,
} from '@gonggong/protocol'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import { auditLogs, bots, groups, runs, users } from '../../db/schema.js'
import { t as defaultT, type MessageKey } from '../../i18n/index.js'
import { idParam } from '../../lib/ids.js'
import { TIER_LABEL } from '../bots/tier.js'

type Row = typeof auditLogs.$inferSelect
type Detail = Record<string, unknown>
interface Names {
  user: (id: unknown) => string
  bot: (id: unknown) => string
  runBot: (id: unknown) => string
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)

const APPROVAL: Record<string, MessageKey> = {
  approved: '批准 {bot} 执行 {title}',
  // Old daemons' AI pre-review.
  ai_approved: 'AI 预审批准 {bot} 执行 {title}',
  rule_approved: '按规则自动批准 {bot} 执行 {title}',
  rejected: '拒绝 {bot} 执行 {title}',
  expired: '超时自动拒绝 {bot} 执行 {title}',
}
const VOID_REASON: Record<string, MessageKey> = {
  stopped: '已 /stop',
  chain_stopped: '接力链已终止',
  ended: '运行已结束',
}
const QUESTION: Record<string, MessageKey> = {
  answered: '回答 {bot} 的 {n} 个问题',
  expired: '{bot} 的 {n} 个问题超时未答',
}
const MCP: Record<string, MessageKey> = { 'mcp.create': '添加', 'mcp.update': '修改', 'mcp.delete': '删除' }
const LAYER: Record<string, MessageKey> = { platform: '平台层', team: '团队层', group: '群层' }
const SECRET: Record<string, MessageKey> = {
  'secret.define': '添加',
  'secret.update': '修改',
  'secret.delete': '删除',
  'secret.set': '设置统一值',
  'secret.clear': '清除统一值',
  'secret.fill': '填写',
  'secret.request': '请求填写',
}
const ROLE: Record<string, MessageKey> = { sysadmin: '系统管理员', member: '普通成员' }
const TOOL: Record<string, string> = {
  node: 'Node.js',
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  codebuddy: 'CodeBuddy（WorkBuddy）',
  pi: 'pi',
  deepseek: 'DeepSeek Harness',
  antigravity: 'Antigravity CLI',
  opencode: 'OpenCode',
  qwen: 'Qwen Code',
  kimi: 'Kimi Code',
  goose: 'Goose',
  copilot: 'GitHub Copilot CLI',
}
const WEBHOOK: Record<string, MessageKey> = {
  'webhook.create': '新建 Webhook「{name}」',
  'webhook.update': '修改 Webhook「{name}」',
  'webhook.enable': '启用 Webhook「{name}」',
  'webhook.disable': '停用 Webhook「{name}」',
  'webhook.rotate': '重置 Webhook「{name}」的令牌',
  'webhook.delete': '删除 Webhook「{name}」',
  'webhook.call': '触发 Webhook「{name}」',
}
const PROVIDERS: Record<string, MessageKey> = {
  'machine.providers.save': '保存电脑的供应商',
  'machine.providers.remove': '删除电脑的供应商',
  'machine.providers.default': '修改电脑的默认供应商',
  'machine.providers.official': '修改电脑的官方登录设置',
  'machine.providers.import': '导入电脑的供应商',
  'machine.providers.agentSettings': '修改电脑的 Agent 设置',
}

const SCHEDULE: Record<string, MessageKey> = {
  'schedule.create': '新建定时任务「{name}」',
  'schedule.update': '修改定时任务「{name}」',
  'schedule.pause': '暂停定时任务「{name}」',
  'schedule.resume': '恢复定时任务「{name}」',
  'schedule.delete': '删除定时任务「{name}」',
}
const TERMINAL: Record<string, MessageKey> = {
  'session.create': '打开 {target}',
  'session.attach': '连接 {target}',
  'session.detach': '断开 {target}',
  'session.terminate': '结束 {target}',
  'session.exit': '{target}已退出',
  'session.revoke': '{target}因权限收回而关闭',
}
const PLUGIN: Record<string, MessageKey> = {
  'plugin.create': '新增{layer}插件 {name}',
  'plugin.update': '更新{layer}插件 {name} 到 r{n}',
  'plugin.delete': '删除{layer}插件 {name}',
  'skill.create': '新建{layer} Skill {name}',
  'skill.update': '修改{layer} Skill {name}（v{n}）',
  'skill.delete': '删除{layer} Skill {name}',
  'skill.rollback': '将{layer} Skill {name} 回滚到 v{n}',
}
const TOGGLE: Record<string, [MessageKey, MessageKey]> = {
  'plugin.group_toggle': ['在本群启用插件 {name}', '在本群停用插件 {name}'],
  'mcp.group_toggle': ['在本群启用 MCP {name}', '在本群停用 MCP {name}'],
  'skill.group_toggle': ['在本群启用 Skill {name}', '在本群停用 Skill {name}'],
}
const PLUGIN_TRUST: Record<string, MessageKey> = {
  'plugin.trust_allow': '允许在电脑上运行插件 {plugin} {version}',
  'plugin.trust_deny': '拒绝在电脑上运行插件 {plugin} {version}',
  'plugin.trust_revoke': '撤销插件 {plugin} {version} 的运行授权',
}
const MARKET: Record<string, MessageKey> = {
  'market.publish': '上传市场条目 {name} 的新版本',
  'market.update': '修改市场条目 {name}',
  'market.submit': '提交市场条目 {name} r{n} 审核',
  'market.approve': '通过市场条目 {name} r{n} 的审核',
  'market.reject': '驳回市场条目 {name} r{n}',
  'market.unban': '恢复上架市场条目 {name}',
  'install.delete': '卸载市场条目 {name}',
}
const FEISHU_CHAT: Record<string, MessageKey> = {
  'feishu.chat.create_group': '从飞书群 {name} 创建群',
  'feishu.chat.bind': '关联飞书群 {name}',
  'feishu.chat.create': '创建并关联飞书群 {name}',
  'feishu.chat.sync': '修改飞书群同步设置',
  'feishu.chat.unbind': '取消关联飞书群',
}
const GIT_STATUS: Record<string, MessageKey> = { succeeded: '成功', failed: '失败' }

const TEAM_ROLE: Record<string, MessageKey> = { owner: '所有者', admin: '管理员', member: '成员' }
const teamRole = (v: unknown, t = defaultT) =>
  TEAM_ROLE[str(v)] ? t(TEAM_ROLE[str(v)] as MessageKey) : str(v)
const role = (v: unknown, t = defaultT) => (ROLE[str(v)] ? t(ROLE[str(v)] as MessageKey) : str(v))

function paramChanges(d: Detail, t = defaultT) {
  const changes = (d.changes ?? {}) as Record<string, [unknown, unknown]>
  const numeric = SYSTEM_PARAM_VIEW.filter((p) => p.key in changes).map(({ key, label, unit }) => {
    const [from, to] = changes[key] as [unknown, unknown]
    const unitText = t(unit as MessageKey)
    return `${t(label as MessageKey)} ${from} → ${to}${unitText ? ` ${unitText}` : ''}`
  })
  const reg = changes.registrationOpen
    ? [t(changes.registrationOpen[1] ? '开放自助注册' : '关闭自助注册')]
    : []
  const single = changes.singleTeamMode
    ? [t(changes.singleTeamMode[1] ? '开启单团队模式' : '关闭单团队模式')]
    : []
  const creation = changes.teamCreation
    ? [t(changes.teamCreation[1] === 'all' ? '建团队权限改为所有人' : '建团队权限改为仅系统管理员')]
    : []
  const feishu = changes.feishuAutoSignup
    ? [t(changes.feishuAutoSignup[1] ? '开启飞书自动开户' : '关闭飞书自动开户')]
    : []
  const webApp = changes.feishuWebApp
    ? [t(changes.feishuWebApp[1] ? '开启在飞书内打开共工链接' : '关闭在飞书内打开共工链接')]
    : []
  const url = changes.publicUrl
    ? [t('对外地址改为 {url}', { url: str(changes.publicUrl[1]) || t('未设置') })]
    : []
  const demo = changes.demoMode ? [t(changes.demoMode[1] ? '开启演示模式' : '关闭演示模式')] : []
  return [...reg, ...single, ...creation, ...feishu, ...webApp, ...url, ...demo, ...numeric].join(t('；'))
}

/** One-line description of an audit row (prototype 审计记录); unknown actions fall back to the action id. */
export function summarize(
  row: Pick<Row, 'category' | 'action'>,
  d: Detail,
  n: Names,
  t: typeof defaultT = defaultT,
): string {
  const bot = n.runBot(d.runId)
  switch (row.category) {
    case 'approval': {
      const title = str(d.title)
      if (row.action === 'void') {
        const reason = VOID_REASON[str(d.reason)]
        return t('{bot} 的审批请求已失效：{title}（{reason}）', {
          bot,
          title,
          reason: reason ? t(reason) : str(d.reason),
        })
      }
      const approval = APPROVAL[row.action]
      return approval ? t(approval, { bot, title }) : `${row.action} ${bot} ${title}`
    }
    case 'question':
      if (row.action === 'actions.answer')
        return t('点选 Bot 回复中的按钮（{block}）', { block: str(d.blockId) })
      return t(QUESTION[row.action] ?? '{bot} 的 {n} 个问题已失效', { bot, n: count(d.questions) })
    case 'run':
      switch (row.action) {
        case 'command.stop': {
          const names = ids(d.botIds).map(n.bot)
          return names.length
            ? t('/stop 中断 {bots}', { bots: names.join(t('、')) })
            : t('/stop 中断本群全部轮次')
        }
        case 'run.stop':
          return t('/stop 中断 {bots}', { bots: bot })
        case 'run.stop_chain':
          return t('终止 {bot} 所在的整条接力链', { bot })
        case 'run.keep':
          return t('保留 {bot} 被中断轮次的改动', { bot })
        case 'run.discard':
          return d.ok === false
            ? t('丢弃 {bot} 被中断轮次的改动（失败：{error}）', { bot, error: str(d.error) })
            : t('丢弃 {bot} 被中断轮次的改动', { bot })
        case 'command.cd':
          return d.path
            ? `/cd ${n.bot(d.botId)} → ${str(d.path)}`
            : t('/cd {bot} 恢复托管工作区', { bot: n.bot(d.botId) })
        case 'command.new':
          return t('/new {bot} 开新会话', { bot: n.bot(d.botId) })
        case 'run.retry':
          return t('重试 {bot} 的轮次', { bot })
        case 'run.task_stop':
          return t('中断 {bot} 的后台任务', { bot })
        case 'tool.cross_group_read':
          return t('{bot} 跨群读取 {n} 个群的内容', { bot, n: count(d.groups) })
      }
      break
    case 'admin':
      if (row.action in PROVIDERS) return t(PROVIDERS[row.action] as MessageKey)
      if (row.action in MCP)
        return t('{verb}{layer} MCP：{state} {name} · {forced}强制新会话', {
          verb: { key: MCP[row.action] as MessageKey },
          layer: { key: LAYER[str(d.layer)] ?? '平台层' },
          state: { key: d.enabled === false ? '停用' : '启用' },
          name: str(d.name),
          forced: { key: d.forceNewSession ? '已勾选' : '未勾选' },
        })
      if (row.action in SECRET)
        return t('{verb}{layer}密钥 {name}', {
          verb: { key: SECRET[row.action] as MessageKey },
          layer: { key: str(d.layer) === 'personal' ? '个人' : (LAYER[str(d.layer)] ?? '平台层') },
          name: Array.isArray(d.names) ? ids(d.names).join(t('、')) : str(d.name),
        })
      if (row.action in PLUGIN)
        return t(PLUGIN[row.action] as MessageKey, {
          layer: { key: LAYER[str(d.layer)] ?? '平台层' },
          name: str(d.name),
          n: Number(d.revision ?? d.version),
        })
      if (row.action in TOGGLE)
        return t((TOGGLE[row.action] as [MessageKey, MessageKey])[d.enabled ? 0 : 1], { name: str(d.name) })
      if (row.action in PLUGIN_TRUST)
        return t(PLUGIN_TRUST[row.action] as MessageKey, { plugin: str(d.plugin), version: str(d.version) })
      if (row.action in MARKET)
        return t(MARKET[row.action] as MessageKey, { name: str(d.name), n: Number(d.revision) })
      if (row.action in FEISHU_CHAT) return t(FEISHU_CHAT[row.action] as MessageKey, { name: str(d.name) })
      switch (row.action) {
        case 'bot.create':
          return t('为 {user} 新建 Bot {name}', { user: n.user(d.ownerId), name: str(d.name) })
        case 'bot.update':
          return t('修改 {user} 的 Bot {name}', { user: n.user(d.ownerId), name: str(d.name) })
        case 'bot.delete':
          return t('删除 {user} 的 Bot {name}', { user: n.user(d.ownerId), name: str(d.name) })
        case 'bot.confirm':
          return t('确认 Bot {name}', { name: str(d.name) })
        case 'bot.approval':
          return t('修改 Bot {name} 的审批设置', { name: str(d.name) })
        case 'bot.share':
          return t('修改 {user} 的 Bot {name} 的共享', { user: n.user(d.ownerId), name: str(d.name) })
        case 'run.full_access':
          return t('Bot {name} 本次运行免审批（完全访问）', { name: str(d.name) })
        case 'bot.always_allow':
          return t('Bot {name} 始终允许：{rules}', {
            name: str(d.name),
            rules: (Array.isArray(d.added) ? d.added : []).join(t('、')),
          })
        case 'feishu.app.save':
          return d.kind === 'main'
            ? t('接入飞书主应用 {appId}', { appId: str(d.appId) })
            : t('为 Bot {bot} 接入飞书应用 {appId}', { bot: n.bot(d.botId), appId: str(d.appId) })
        case 'feishu.app.remove':
          return d.kind === 'main'
            ? t('移除飞书主应用 {appId}', { appId: str(d.appId) })
            : t('移除 Bot {bot} 的飞书应用 {appId}', { bot: n.bot(d.botId), appId: str(d.appId) })
        case 'feishu.project.create_group':
          return t('由飞书项目自动创建群 {name}', { name: str(d.name) })
        case 'user.create':
          return t('新建账号 {account}（{role}）', { account: str(d.account), role: role(d.role, t) })
        case 'user.update': {
          const parts = [
            d.name === undefined ? '' : t('姓名改为 {name}', { name: str(d.name) }),
            d.role === undefined ? '' : t('角色改为 {role}', { role: role(d.role, t) }),
          ].filter(Boolean)
          return t('修改账号 {user}：{changes}', { user: n.user(d.userId), changes: parts.join(t('，')) })
        }
        case 'user.password.reset':
          return t('重置 {account} 的密码', { account: str(d.account) })
        case 'user.register':
          return d.via === 'feishu'
            ? t('飞书登录新建账号 {account}', { account: str(d.account) })
            : t('自助注册账号 {account}', { account: str(d.account) })
        case 'user.feishu.link':
          return t('绑定飞书账号 {name}', { name: str(d.feishu) })
        case 'user.feishu.unlink':
          return t('解绑飞书账号')
        case 'user.disable':
          return t('停用账号 {account}', { account: str(d.account) })
        case 'team.create':
          return t('新建团队 {name}', { name: str(d.name) })
        case 'team.update':
          return t(d.params === undefined ? '修改团队名称与头像' : '修改团队参数')
        case 'team.onboarding':
          return t('修改新手群设置')
        case 'team.archive':
          return t('归档团队 {name}', { name: str(d.name) })
        case 'team.unarchive':
          return t('恢复团队 {name}', { name: str(d.name) })
        case 'team.owner':
          return t('指定 {name} 为团队所有者', { name: str(d.name) })
        case 'team.member.add':
          return t('将 {name} 加入团队（{role}）', { name: str(d.name), role: teamRole(d.role, t) })
        case 'team.member.role':
          return t('将 {name} 的团队角色改为{role}', { name: str(d.name), role: teamRole(d.role, t) })
        case 'work_member.update':
          return t('调整 {name} 的文档权限为{role}', {
            name: str(d.name),
            role: d.role === 'admin' ? t('文档管理员') : d.role === 'reader' ? t('阅读者') : t('协作者'),
          })
        case 'artifact.archive':
          return t('删除作品「{title}」至回收站', { title: str(d.title) })
        case 'artifact.unarchive':
          return t('从回收站恢复作品「{title}」', { title: str(d.title) })
        case 'artifact.delete':
          return t('彻底删除作品「{title}」', { title: str(d.title) })
        case 'artifact.transfer_owner':
          return t('将作品「{title}」的所有权移交给 {name}', {
            title: str(d.title),
            name: str(d.toUserName),
          })
        case 'team.member.remove':
          return t('将 {name} 移出团队', { name: str(d.name) })
        case 'team.leave':
          return t('退出团队')
        case 'team.transfer':
          return t('将团队所有权转让给 {name}', { name: str(d.name) })
        case 'team.invite.create':
          return t('创建团队邀请链接（{role}）', { role: teamRole(d.role, t) })
        case 'team.invite.revoke':
          return t('撤销团队邀请链接')
        case 'team.invite.accept':
          return t('通过邀请链接加入团队（{role}）', { role: teamRole(d.role, t) })
        case 'user.enable':
          return t('启用账号 {account}', { account: str(d.account) })
        case 'daemon.release':
          return t('发布客户端 {version}（{platforms}）', {
            version: str(d.version),
            platforms: (d.platforms as string[]).join(t('、')),
          })
        case 'daemon.release.upload':
        case 'daemon.release.remove':
          return t(
            row.action.endsWith('upload')
              ? '上传 {kind} {version}（{platform}）'
              : '移除 {kind} {version}（{platform}）',
            {
              kind:
                {
                  cast: 'gg-cast',
                  desktop: t('桌面端'),
                  update: t('桌面端更新包'),
                  signature: t('桌面端更新签名'),
                }[str(d.kind)] ?? t('共工客户端'),
              version: str(d.version),
              platform: str(d.platform),
            },
          )
        case 'machine.revoke':
          return t('解绑 {user} 的电脑 {name}', { user: n.user(d.ownerId), name: str(d.name) })
        case 'machine.transfer':
          return t('将 {user} 的电脑 {name} 转移到名下', { user: n.user(d.fromOwnerId), name: str(d.name) })
        case 'machine.tools.install':
        case 'machine.tools.upgrade':
          return t(row.action.endsWith('install') ? '安装 {tool}' : '升级 {tool}', {
            tool: TOOL[str(d.kind)] ?? str(d.kind),
          })
        case 'machine.upgrade':
          return t('升级共工客户端到 {version}', { version: str(d.version) })
        case 'machine.tools.settings':
          return t('修改 Agent 工具的镜像源')
        case 'bot.provider':
          return t('设置 Bot {bot} 的供应商', { bot: n.bot(d.botId) })
        case 'params.update':
          return t('修改系统参数：{changes}', { changes: paramChanges(d, t) })
        case 'group.update':
          return t('修改群名称与公告')
        case 'group.notice.remove':
          return t('删除群公告')
        case 'group.params':
          return t(
            '修改群级参数：审批等待 {approval} 分钟，接力链长上限 {hops} 跳，离线等待 {offline} 分钟',
            {
              approval: String(d.approvalTimeoutMin),
              hops: String(d.chainMaxHops),
              offline: String(d.offlineWaitMin),
            },
          )
        case 'group.admin.grant':
          return t('设 {user} 为群管理员', { user: str(d.userName) })
        case 'group.admin.revoke':
          return t('取消 {user} 的群管理员', { user: str(d.userName) })
        case 'group.dissolve':
          return t('解散群')
        case 'group.takeover':
          return t('以团队管理员身份接管群')
        case 'group.member.add':
          return t('邀请 {name} 入群', { name: str(d.name) })
        case 'group.member.remove':
          return t('将 {name} 移出群', { name: str(d.name) })
        case 'group.bot.add':
          return t('拉入 Bot {name}', { name: str(d.name) })
        case 'group.bot.remove':
          return t('移出 Bot {name}', { name: str(d.name) })
        case 'group.repo.change':
          return t(d.previous ? '更换仓库 {url} · 基准分支 {branch}' : '绑定仓库 {url} · 基准分支 {branch}', {
            url: str(d.url),
            branch: str(d.branch),
          })
        case 'group.repo.workBranch':
          return d.workBranch
            ? t('将工作分支设为 {workBranch}', { workBranch: str(d.workBranch) })
            : t('取消固定工作分支')
        case 'group.repo.unbind':
          return t('解绑仓库 {url}', { url: str((d.previous as Detail | undefined)?.url) })
        case 'group.repo.extra.add':
          return t('添加仓库 {url} · 分支 {branch}', { url: str(d.url), branch: str(d.branch) })
        case 'group.repo.extra.remove':
          return t('移除仓库 {url}', { url: str(d.url) })
        case 'group.member.join':
          return t('加入群')
        case 'group.join_request.approve':
          return t('同意 {name} 的入群申请', { name: str(d.name) })
        case 'group.team_section':
          return d.section
            ? t('将群移到团队分区 {section}', { section: str(d.section) })
            : t('将群移出团队分区')
        case 'group.sync.enable':
          return t('开启同步模式，以 {name} 为基准', { name: str(d.name) })
        case 'group.sync.disable':
          return t('切回分区模式')
        case 'team.section.create':
          return t('新建团队分区 {name}', { name: str(d.name) })
        case 'team.section.rename':
          return t('将团队分区 {before} 重命名为 {name}', { before: str(d.before), name: str(d.name) })
        case 'team.section.delete':
          return t('删除团队分区 {name}', { name: str(d.name) })
        case 'bot.groupTier':
          return d.tier
            ? t('将 Bot {name} 在群内的审批方式设为「{tier}」', {
                name: str(d.name),
                tier: TIER_LABEL[d.tier as Tier] ? { key: TIER_LABEL[d.tier as Tier] } : str(d.tier),
              })
            : t('将 Bot {name} 在群内的审批方式恢复为跟随全局', { name: str(d.name) })
        case 'bot.share_request.approve':
          return t('同意 {user} 使用 Bot {name} 的申请', { user: n.user(d.userId), name: str(d.name) })
        case 'daemon.release.notes':
          return t('更新客户端 {version} 的版本说明', { version: str(d.version) })
        case 'machine.link.approve':
          return t('允许电脑 {name} 接入（{ip}）', { name: str(d.name), ip: str(d.ip) })
        case 'machine.git.key':
          return t('为电脑生成 Git SSH 密钥')
        case 'machine.git.token':
          return t('保存电脑的 Git 访问令牌（{host}）', { host: str(d.host) })
        case 'machine.git.trust':
          return t('信任电脑的 Git 主机 {host}', { host: str(d.host) })
        case 'workspace.open':
          return t('用 {app} 打开 {bot} 的工作区', { app: str(d.app), bot: n.bot(d.botId) })
        case 'git.request':
          return t('请求在 {bot} 的工作区执行 git {action}', { bot: n.bot(d.botId), action: str(d.action) })
        case 'git.decide':
          return t(d.approve ? '批准 {bot} 的 git {action}' : '拒绝 {bot} 的 git {action}', {
            bot: n.bot(d.botId),
            action: str(d.action),
          })
        case 'git.run':
          return t('在 {bot} 的工作区执行 git {action}（{status}）', {
            bot: n.bot(d.botId),
            action: str(d.action),
            status: GIT_STATUS[str(d.status)]
              ? { key: GIT_STATUS[str(d.status)] as MessageKey }
              : str(d.status),
          })
        case 'market.ban':
          return t('下架市场条目 {name}：{reason}', { name: str(d.name), reason: str(d.reason) })
        case 'install.put':
          return t('安装市场条目 {name}（{state}）', {
            name: str(d.name),
            state: { key: d.enabled === false ? '停用' : '启用' },
          })
      }
      break
    case 'schedule':
      if (row.action === 'schedule.auto_pause')
        return t('定时任务「{name}」自动停用：{reason}', {
          name: str(d.name),
          reason: typeof d.reason === 'object' && d.reason ? (d.reason as I18nText) : str(d.reason),
        })
      if (row.action in SCHEDULE) return t(SCHEDULE[row.action] as MessageKey, { name: str(d.name) })
      break
    case 'machine':
      if (row.action === 'workspace.delete' || row.action === 'workspace.gc')
        return t(
          row.action === 'workspace.delete' ? '删除 {bot} 的工作区 {path}' : '清理 {bot} 的工作区 {path}',
          {
            bot: n.bot(d.botId),
            path: str(d.path),
          },
        )
      break
    case 'terminal':
      if (row.action in TERMINAL)
        return t(TERMINAL[row.action] as MessageKey, {
          target: d.botId ? { key: '{bot} 的终端', params: { bot: n.bot(d.botId) } } : { key: '电脑终端' },
        })
      break
    case 'preview':
      switch (row.action) {
        case 'share.create':
          return t('生成预览「{title}」的公开链接，有效 {n} 天', { title: str(d.title), n: Number(d.days) })
        case 'share.revoke':
          return t('收回预览「{title}」的公开链接', { title: str(d.title) })
        case 'share.extend':
          return t('预览「{title}」的公开链接有效期改到 {at}', {
            title: str(d.title),
            at: str(d.expiresAt).slice(0, 16).replace('T', ' '),
          })
        case 'share.visit':
          return t('通过公开链接访问预览「{title}」', { title: str(d.title) })
      }
      break
    case 'webhook':
      if (row.action === 'webhook.auto_disable')
        return t('Webhook「{name}」已自动停用（创建人已离群）', { name: str(d.name) })
      if (row.action in WEBHOOK) return t(WEBHOOK[row.action] as MessageKey, { name: str(d.name) })
      break
  }
  return row.action
}

/** Newest first; `before` pages by id. Actor / group / bot names are resolved in batch. */
export async function listAudit(ctx: Ctx, q: z.infer<typeof AuditQuery>): Promise<AuditDto[]> {
  const rows = await ctx.db
    .select({ log: auditLogs, actorName: users.name, groupName: groups.name })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .leftJoin(groups, eq(groups.id, auditLogs.groupId))
    .where(
      and(
        q.category ? eq(auditLogs.category, q.category) : undefined,
        q.teamId ? eq(auditLogs.teamId, idParam(q.teamId, '团队不存在')) : undefined,
        q.before ? lt(auditLogs.id, q.before) : undefined,
      ),
    )
    .orderBy(desc(auditLogs.id))
    .limit(q.limit)
  const details = rows.map((r) => r.log.detail as Detail)
  const userIds = [...new Set(details.flatMap((d) => ids([d.userId, d.ownerId, d.fromOwnerId])))]
  const runIds = [...new Set(details.flatMap((d) => ids([d.runId])))]
  const botIds = [...new Set(details.flatMap((d) => ids([d.botId, ...ids(d.botIds)])))]
  const [userRows, runRows, botRows] = await Promise.all([
    userIds.length
      ? ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
      : [],
    runIds.length
      ? ctx.db
          .select({ id: runs.id, name: bots.name })
          .from(runs)
          .innerJoin(bots, eq(bots.id, runs.botId))
          .where(inArray(runs.id, runIds))
      : [],
    botIds.length
      ? ctx.db.select({ id: bots.id, name: bots.name }).from(bots).where(inArray(bots.id, botIds))
      : [],
  ])
  const lookup = (list: { id: string; name: string }[]) => {
    const map = new Map(list.map((x) => [x.id, x.name]))
    return (id: unknown) => map.get(str(id)) ?? ''
  }
  const names: Names = { user: lookup(userRows), bot: lookup(botRows), runBot: lookup(runRows) }
  return rows.map(({ log, actorName, groupName }) => {
    const summary = summarize(log, log.detail as Detail, names)
    return {
      id: log.id,
      at: log.createdAt.toISOString(),
      category: log.category,
      actorName,
      action: log.action,
      groupName,
      summary: groupName ? `${summary} · ${groupName}` : summary,
      detail: log.detail as Detail,
    }
  })
}
