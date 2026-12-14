import {
  AUTO_DESIGN_SYSTEM,
  createsArtifacts,
  type DesignSystemDto,
  type GONGGONG_TOOLS,
  groupDesignSystemKey,
  type PluginBlocker,
  type PluginManifest,
  teamDesignSystemKey,
  templateInputs,
  usesDesignSystem,
} from '@gonggong/protocol'
import type { z } from 'zod'
import type { Ctx } from '../../context.js'
import { proposeCreation } from '../plugins/creations.js'
import {
  type GroupDesignSystem,
  listDesignSystems,
  listTeamDesignSystems,
  teamIdOfGroup,
} from '../plugins/designSystems.js'
import { botStates, groupPluginList, pluginBlocker, pluginsOn } from '../plugins/service.js'
import type { Run } from './layers.js'
import { asTool, refuse, type ToolOutput } from './service.js'

type Args<N extends 'plugin_catalog' | 'creation_propose'> = z.infer<(typeof GONGGONG_TOOLS)[N]['input']>

/** In the system prompt of a turn that got plugins (agent-facing: not translated). */
export const pluginHint = (names: string[]) =>
  `Creation plugins enabled here: ${names.join(', ')}. When members ask for such work in the chat (not a formal 「请用插件…创作」 request), pick a template and design system with plugin_catalog, then post a confirmation card with creation_propose; a member clicking 「开始」 sends you the formal request, and you create it following the plugin's skill. Without those two tools, follow the skill directly.`

const BLOCKER: Record<PluginBlocker, string> = {
  agent: '不支持本 Bot 的 agent',
  offline: '机器离线',
  daemon: '机器版本过低',
  secret: '缺少所需密钥',
  code: '插件代码未开启',
  trust: '等待机器主人授权运行',
}

/** The group's enabled plugins with why the run's bot cannot use each, or none with the reason. */
async function enabled(ctx: Ctx, run: Run) {
  if (!(await pluginsOn(ctx.db))) return refuse('插件功能未开启')
  // Creation plugins only: tool plugins reach the agent as MCP servers.
  const list = (await groupPluginList(ctx.db, run.groupId)).filter(
    (r) => r.enabledInGroup && createsArtifacts(r.version.manifest),
  )
  if (!list.length) return refuse('本群没有启用插件，请群管理员在群设置「插件」里打开')
  const [bot] = await botStates(ctx, run.groupId, run.originUserId, run.botId)
  return list.map((r) => ({
    id: r.plugin.id,
    m: r.version.manifest,
    blocker: bot ? pluginBlocker(r.version.manifest, bot.state, r.version.id) : ('agent' as const),
  }))
}

const named = async (ctx: Ctx, run: Run, name: string) =>
  (await enabled(ctx, run)).find((p) => p.m.name === name) ??
  refuse(`本群没有启用插件 ${name}，先用 plugin_catalog 查看`)

function detail(m: PluginManifest, imported: GroupDesignSystem[], teamDs: DesignSystemDto[]) {
  const input = (i: PluginManifest['inputs'][number]) =>
    `- ${i.id}｜${i.label}｜${i.type}${i.required ? '｜必填' : ''}${i.options.length ? `｜可选：${i.options.join(' / ')}` : ''}${i.default === null ? '' : `｜默认：${i.default}`}`
  return [
    `${m.name}（${m.title} v${m.version}）：${m.description}`,
    `模板（${m.templates.length}）：id｜标题｜分组｜说明｜输入项`,
    ...m.templates.map(
      (tp) =>
        `- ${tp.id}｜${tp.title}｜${tp.group ?? '—'}｜${tp.description || '—'}｜${templateInputs(m, tp)
          .map((i) => i.id)
          .join(', ')}${usesDesignSystem(m, tp) ? '' : '｜自带视觉，不用设计系统'}`,
    ),
    ...(m.designSystems.length
      ? [
          `设计系统（${m.designSystems.length}）：id｜标题｜分类｜说明｜色板`,
          ...m.designSystems.map(
            (d) =>
              `- ${d.id}｜${d.title}｜${d.category ?? '—'}｜${d.description || '—'}｜${d.swatches.join(' ')}`,
          ),
        ]
      : ['没有设计系统。']),
    ...(m.composer && m.designSystems.length
      ? [
          '也可以用 auto（按需求自动挑预设）。',
          ...(teamDs.length
            ? [
                `团队设计系统（${teamDs.length}）：id｜标题｜来源`,
                ...teamDs.map(
                  (d) =>
                    `- ${teamDesignSystemKey(d.id)}｜${d.title}｜${[d.designMd && 'DESIGN.md', d.url, d.repo].filter(Boolean).join(' / ')}`,
                ),
              ]
            : []),
          ...(imported.length
            ? [
                `本群导入的设计系统（${imported.length}）：id｜标题｜来源`,
                ...imported.map(
                  (d) =>
                    `- ${groupDesignSystemKey(d.id)}｜${d.title}｜${[d.designMd && 'DESIGN.md', d.url, d.repo].filter(Boolean).join(' / ')}`,
                ),
              ]
            : []),
        ]
      : []),
    '输入项：id｜名称｜类型',
    ...m.inputs.map(input),
  ].join('\n')
}

export async function pluginCatalog(ctx: Ctx, run: Run, a: Args<'plugin_catalog'>): Promise<ToolOutput> {
  if (a.plugin) {
    const { m } = await named(ctx, run, a.plugin)
    const teamId = await teamIdOfGroup(ctx, run.groupId)
    const [imported, teamDs] = await Promise.all([
      listDesignSystems(ctx, run.groupId),
      teamId ? listTeamDesignSystems(ctx, teamId) : Promise.resolve([]),
    ])
    return { text: detail(m, imported, teamDs), groups: [] }
  }
  const lines = (await enabled(ctx, run)).map(
    ({ m, blocker }) =>
      `- ${m.name}（${m.title}）：${m.description} 模板 ${m.templates.length} 个，设计系统 ${m.designSystems.length} 套；${blocker ? `本 Bot 现在用不了：${BLOCKER[blocker]}` : '可用'}`,
  )
  return { text: ['本群启用的插件：', ...lines, '用 plugin 参数查看模板和设计系统。'].join('\n'), groups: [] }
}

export async function creationPropose(ctx: Ctx, run: Run, a: Args<'creation_propose'>): Promise<ToolOutput> {
  const p = await named(ctx, run, a.plugin)
  if (p.blocker) return refuse(`本 Bot 现在用不了插件 ${a.plugin}：${BLOCKER[p.blocker]}`)
  const tpl = a.template ? p.m.templates.find((x) => x.id === a.template) : undefined
  const ds =
    a.designSystem ??
    (usesDesignSystem(p.m, tpl) ? (p.m.composer ? AUTO_DESIGN_SYSTEM : p.m.designSystems[0]?.id) : undefined)
  const { id, missing } = await asTool(() =>
    proposeCreation(
      ctx,
      run,
      {
        pluginId: p.id,
        templateId: a.template ?? null,
        designSystemId: ds ?? null,
        inputs: a.inputs ?? {},
        directions: a.directions ?? false,
      },
      a.note ?? null,
    ),
  )
  return {
    text: [
      `已发出创作确认卡（id：${id}）。群成员点「开始」后你会收到正式的创作请求，在那之前不要出稿。`,
      ...(missing.length ? [`卡片会提示成员补充：${missing.join('、')}`] : []),
    ].join('\n'),
    groups: [],
  }
}
