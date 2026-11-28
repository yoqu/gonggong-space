// Right drawer = Gonggong's real RunTab + Group Workshop Inspector.
// Deeply aligned with apps/web/src/features/runs/* and apps/web/src/features/workbench/tabs/RunTab.tsx.

const ICON = {
  terminal: 'M3.5 4.8L7.7 9l-4.2 4.2 M9.5 13.5h5',
  'doc-text':
    'M5 2.5h5.2L14 6.3v8.1c0 .6-.5 1.1-1.1 1.1H5c-.6 0-1.1-.5-1.1-1.1V3.6c0-.6.5-1.1 1.1-1.1z M10 2.7v3.8h3.8 M6.5 9.5h5 M6.5 12.3h5',
  search: 'M8 13.2a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4z M11.8 11.8l3.7 3.7',
  folder:
    'M2.5 5.2c0-.9.7-1.7 1.7-1.7h3l1.6 1.6h5c.9 0 1.7.8 1.7 1.7v6.1c0 .9-.8 1.6-1.7 1.6H4.2c-1 0-1.7-.7-1.7-1.6z M2.5 7.3h13',
  textformat:
    'M2.8 14.5L6.4 4.5h.8l3.6 10 M4.1 11h5.4 M12.2 9.3c.4-.6 1-.9 1.7-.9 1 0 1.6.6 1.6 1.6v4.5 M15.5 11.8h-1.8c-1 0-1.6.5-1.6 1.3s.6 1.4 1.4 1.4c.9 0 2-.6 2-1.8',
  globe:
    'M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M2.5 9h13 M9 2.5c1.8 1.8 2.6 4 2.6 6.5s-.8 4.7-2.6 6.5 M9 2.5C7.2 4.3 6.4 6.5 6.4 9s.8 4.7 2.6 6.5',
  gear: 'M9 11.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z M9 2.3v1.9 M9 13.8v1.9 M2.3 9h1.9 M13.8 9h1.9 M4.3 4.3l1.3 1.3 M12.4 12.4l1.3 1.3 M4.3 13.7l1.3-1.3 M12.4 5.6l1.3-1.3',
  bot: 'M4.8 6.5h8.4c.9 0 1.6.7 1.6 1.6v5.3c0 .9-.7 1.6-1.6 1.6H4.8c-.9 0-1.6-.7-1.6-1.6V8.1c0-.9.7-1.6 1.6-1.6z M9 6.5V4.4 M9 4.4a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8z M6.8 10v1.3 M11.2 10v1.3 M1.8 9.8v2.4 M16.2 9.8v2.4',
  clock: 'M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M9 5.3V9l2.6 1.6',
  'chevron-right': 'M7 3.5L12.5 9 7 14.5',
  'chevron-down': 'M4.5 7L9 11.5 13.5 7',
  'chevron-up': 'M4.5 11L9 6.5 13.5 11',
  copy: 'M6.5 6.5h7.5c.6 0 1 .4 1 1v7c0 .6-.4 1-1 1H6.5c-.6 0-1-.4-1-1v-7c0-.6.4-1 1-1z M3.5 11.5v-8c0-.6.4-1 1-1h7',
  info: 'M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M9 8.3v4.2 M9 5.7h.01',
  cpu: 'M6 4.5h6c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5H6c-.8 0-1.5-.7-1.5-1.5V6c0-.8.7-1.5 1.5-1.5z M7.3 7.3h3.4v3.4H7.3z M7 2.3v2.2 M11 2.3v2.2 M7 13.5v2.2 M11 13.5v2.2 M2.3 7h2.2 M2.3 11h2.2 M13.5 7h2.2 M13.5 11h2.2',
  calendar:
    'M3.5 4.5h11c.6 0 1 .4 1 1v9c0 .6-.4 1-1 1h-11c-.6 0-1-.4-1-1v-9c0-.6.4-1 1-1z M2.5 8h13 M6 2.8v3.2 M12 2.8v3.2',
  'chart-bar': 'M3 3v12h12 M6.5 12V9 M9.5 12V5.5 M12.5 12V7.5',
  'shield-warning': 'M9 2.5l5.5 2.1v4.1c0 3.4-2.3 5.8-5.5 6.8-3.2-1-5.5-3.4-5.5-6.8V4.6z M9 6v3.8 M9 11.9h.01',
  'bubble-question':
    'M9 2.7c3.6 0 6.5 2.6 6.5 5.9s-2.9 5.9-6.5 5.9c-.9 0-1.7-.1-2.5-.4L3 15.3l.9-3.1c-.9-1-1.4-2.2-1.4-3.6 0-3.3 2.9-5.9 6.5-5.9z M7.3 7.2c.2-.9.9-1.4 1.8-1.4 1 0 1.8.7 1.8 1.6 0 1.4-1.9 1.4-1.9 2.8 M9 12h.01',
  'exclamation-circle': 'M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M9 5.5v4.2 M9 12.4h.01',
  checklist: 'M3 4.8l1.2 1.2 2.2-2.4 M3 10.3l1.2 1.2 2.2-2.4 M9 5h6 M9 10.5h6 M9 14h6',
  'checkmark-circle': 'M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M6.1 9.2l2 2 3.9-4.2',
  'arrow-clockwise': 'M15 9a6 6 0 1 1-1.8-4.3 M13.5 2.4v2.5H11',
  'arrow-turn': 'M4.5 4v6.5h9 M10.5 7.5l3 3-3 3',
  stop: 'M5.5 5.5h7v7h-7z',
  bolt: 'M10.2 2.5L4.5 10h4.3l-1 5.5L13.5 8H9.2z',
  person: 'M9 8.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M3.5 15.5c.5-3 2.7-4.5 5.5-4.5s5 1.5 5.5 4.5',
  check: 'M3.8 9.4l3.3 3.3 7.1-7.4',
  xmark: 'M4.5 4.5l9 9 M13.5 4.5l-9 9',
  more: 'M4.2 9h.2 M8.9 9h.2 M13.6 9h.2',
  layers: 'M9 2.8l6.2 3.4L9 9.6 2.8 6.2z M2.8 9.4L9 12.8l6.2-3.4 M2.8 12.4L9 15.8l6.2-3.4',
  pin: 'M9 15.5s4.5-4.2 4.5-7.8a4.5 4.5 0 1 0-9 0c0 3.6 4.5 7.8 4.5 7.8z M9 9.2a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
}

const icon = (name, size = 14, cls = '') =>
  `<svg viewBox="0 0 18 18" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls ? ` class="${cls}"` : ''}><path d="${ICON[name] || ICON.gear}"/></svg>`

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// Aligned 1:1 with apps/web/src/features/chat/TimelineItems.tsx + RunGraphics.tsx
const RUN_STATUS = {
  queued: ['排队中', 'gray'],
  offline_wait: ['等待上线', 'gray'],
  running: ['运行中', 'blue'],
  awaiting_approval: ['等待审批', 'orange'],
  awaiting_answer: ['等待回答', 'orange'],
  completed: ['已完成', 'green'],
  interrupted: ['已中断', 'red'],
  forbidden: ['无权触发', 'red'],
}

const PRE_START_STATUSES = new Set(['auth_expired', 'forbidden', 'queued', 'offline_wait'])
const LIVE_RUN_STATUSES = new Set(['running', 'awaiting_approval', 'awaiting_answer'])
const STOPPABLE_RUN_STATUSES = new Set(['queued', 'running', 'awaiting_approval', 'awaiting_answer'])

const runStatusOf = (s) =>
  s === 'approval'
    ? 'awaiting_approval'
    : s === 'question' || s === 'workspace_confirm'
      ? 'awaiting_answer'
      : s === 'queued'
        ? 'queued'
        : s === 'offline_wait'
          ? 'offline_wait'
          : s === 'done'
            ? 'completed'
            : s === 'forbidden'
              ? 'forbidden'
              : ['auth_expired', 'rate_limit', 'force_conflict', 'error', 'stopped'].includes(s)
                ? 'interrupted'
                : 'running'

const TOOL_KIND_LABEL = {
  execute: '执行命令',
  fetch: '访问网络',
  edit: '写入文件',
  delete: '删除文件',
  move: '移动文件',
  read: '读取文件',
  search: '搜索',
}

const REASON = {
  high_risk: '高危命令，必须由主人确认',
  protected_base: '可能修改受保护的基准分支',
  network: '需要访问网络',
  write: '需要写入或修改文件',
  unparsed: '命令较复杂，无法确认是否只读',
  not_allowed: '未被只读规则或已保存的允许规则覆盖',
}

const APPROVAL_DONE_TAG = {
  pending: ['待审批', 'orange'],
  approved: ['已批准', 'green'],
  rejected: ['已拒绝', 'red'],
  expired: ['已超时', 'gray'],
  void: ['已失效', 'gray'],
}

const AGENT_NAME = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  codebuddy: 'CodeBuddy',
  deepseek: 'DeepSeek',
  qwen: 'Qwen Code',
  pi: 'Pi',
}

const RING_CIRCUM = 2 * Math.PI * 7

// Per-drawer UI state retained across re-renders
const ui = {
  open: {},
  qOpen: {},
  tab: 'process',
  more: false,
  filter: 'all',
  pick: {},
  otherDraft: {},
  actAsOwner: {},
  busy: {},
  authLoggedIn: {},
  copyMenuOpen: false,
  approveMoreOpen: false,
  confirmStop: false,
  appendOpen: false,
  appendDraft: '',
  dockOpen: false,
  diffScope: 'turn',
  openDiffFile: null,
  ctxFilter: 'all',
  lastId: null,
}

const pad = (n) => String(n).padStart(2, '0')
const hm = (ms) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const hms = (ms) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
const fmtDuration = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mmss = `${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
  return h ? `${h}:${mmss}` : mmss
}
const fmtWorked = (ms) => {
  const s = Math.max(1, Math.round(ms / 1000))
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
  return [h && `${h} 小时`, m && `${m} 分`, (sec || (!h && !m)) && `${sec} 秒`].filter(Boolean).slice(0, 2).join(' ')
}
const fmtTokens = (n) => (n >= 999_950 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`)
const cleanName = (s) => String(s || '').replace(/\s*\(我\)\s*$/, '')
const AVATAR_BG_AA = {
  '#d97757': '#b54d2b',
  '#2a9d8f': '#1e7a6f',
  '#2f857a': '#236e64',
  '#c87d32': '#9a5a14',
  '#8e8e93': '#636366',
}
const avatarBg = (tint) => {
  const key = String(tint || '#636366').toLowerCase()
  return AVATAR_BG_AA[key] || tint || '#636366'
}

function hash(str) {
  let h = 2166136261
  for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return h >>> 0
}

function startedAt(sel) {
  if (!sel._startedAt) {
    const ms = sel.realDurationMs != null ? sel.realDurationMs : Number(sel.durationSec || 0) * 1000
    sel._startedAt = Date.now() - (ms > 0 ? ms : PRE_START_STATUSES.has(sel.status) ? 0 : 90_000)
  }
  return sel._startedAt
}

function isBackgroundTask(s) {
  return s?.kind === 'task' || /^Task\b/i.test(String(s?.task || '')) || /^tk-/i.test(String(s?.name || ''))
}

function copyText(text, successMsg, ctx) {
  const onOk = () => ctx.onToast?.(successMsg, { tone: 'ok' })
  const onErr = () => ctx.onToast?.('复制失败，请手动复制', { tone: 'err' })
  if (!navigator.clipboard?.writeText) {
    onErr()
    return
  }
  navigator.clipboard.writeText(String(text ?? '')).then(onOk).catch(onErr)
}

function cloneInstanceUndo(sel) {
  const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)))
  return clone({
    status: sel.status,
    step: sel.step,
    filesChanged: sel.filesChanged,
    changedFiles: sel.changedFiles,
    ctxUsed: sel.ctxUsed,
    ctx: sel.ctx,
    realUsageTokens: sel.realUsageTokens,
    todos: sel.todos,
    approvals: sel.approvals,
    questions: sel.questions,
    appends: sel.appends,
    stoppedBy: sel.stoppedBy,
    stoppedAt: sel.stoppedAt,
    interrupt: sel.interrupt,
    fullAccess: sel.fullAccess,
    _startedAt: sel._startedAt,
    _endedAt: sel._endedAt,
  })
}

function restoreInstanceUndo(sel, snap) {
  if (!snap) return
  Object.assign(sel, snap)
  if (!snap._endedAt) delete sel._endedAt
}

function ensureInstanceCollections(sel) {
  if (!Array.isArray(sel.approvals)) sel.approvals = []
  if (!Array.isArray(sel.questions)) sel.questions = []
  if (!Array.isArray(sel.appends)) sel.appends = []
  if (!Array.isArray(sel.todos)) sel.todos = []

  // Lazily create a pending approval / question when status was cycled into it by demo controls
  if (sel.status === 'approval' && !sel.approvals.some((a) => a.status === 'pending')) {
    const now = Date.now()
    const detail = sel.approvalCmd || sel.step || 'execute'
    const ruleToken = String(detail).trim().split(/\s+/).slice(0, 2).join(' ') || 'execute'
    sel.approvals.push({
      id: `appr-${sel.id}-${sel.approvals.length + 1}`,
      toolKind: 'execute',
      reason: sel.approvalReason || 'not_allowed',
      title: detail,
      detail,
      status: 'pending',
      mode: null,
      createdAt: now - 12_000,
      expiresAt: now + 288_000,
      totalMs: 300_000,
      decidedAt: null,
      decidedByName: null,
      rememberSession: [ruleToken],
      remember: [ruleToken],
    })
  }
  if (
    (sel.status === 'question' || sel.status === 'workspace_confirm') &&
    !sel.questions.some((q) => q.status === 'pending')
  ) {
    const now = Date.now()
    const confirm = sel.status === 'workspace_confirm'
    sel.questions.push({
      id: `q-${sel.id}-${sel.questions.length + 1}`,
      confirm,
      title: confirm
        ? `在本机工作区 ${sel.workspacePath || '~/workspace/gonggong'} 上运行？`
        : sel.questionText || '请确认该模块的实现方案：',
      options: confirm
        ? ['确认，在此工作区运行', '换一个工作区']
        : sel.questionOptions || ['按推荐方案执行', '保持现有实现'],
      recommended: 0,
      noOther: confirm,
      status: 'pending',
      createdAt: now - 15_000,
      expiresAt: now + 585_000,
      totalMs: 600_000,
      answeredAt: null,
      answeredByName: null,
      answer: null,
    })
  }
}

function repoArtifactsFor(sel) {
  if (sel.repoArtifacts?.readFiles?.length) return sel.repoArtifacts
  const r = String(sel.repo || '').toLowerCase()
  if (r.includes('settlement')) {
    return {
      readFiles: ['src/services/settlement/v4MallProductStat.ts', 'src/services/settlement/cashbackFormValidator.ts'],
      searches: ['validateCashbackForm', 'userMatchConfig'],
      commands: [{ cmd: 'pnpm --filter acme-settlement-server test', out: '✓ 34 passed (2.1s)' }],
    }
  }
  if (r.includes('fe-component') || r.includes('design-web') || r.includes('design-tokens')) {
    return {
      readFiles: ['packages/ui/src/campaign/MobileHeroBanner.tsx', 'packages/ui/src/theme/darkTokens.css'],
      searches: ['data-theme="dark"', 'ResponsiveGrid'],
      commands: [{ cmd: 'pnpm --filter fe-component-lib test', out: '✓ 14 passed (1.1s)' }],
    }
  }
  if (r.includes('ops-ticket') || r.includes('无绑定仓库')) {
    return {
      readFiles: ['scripts/feishu/sync_faq_wiki.py', 'scripts/tickets/reconcile_bonus_grant.sql'],
      searches: ['bonus_grant_ledger', 'lark-cli docs +fetch'],
      commands: [{ cmd: 'python3 scripts/tickets/reconcile_bonus_grant.py --readonly', out: 'Scanned 12,480 rows · OK' }],
    }
  }
  return {
    readFiles: ['apps/web/src/features/runs/ProcessView.tsx', 'apps/server/src/modules/runs/service.ts'],
    searches: ['runStatus', 'contextUsage'],
    commands: [{ cmd: 'pnpm --filter @gonggong/web test', out: '✓ 41 passed (3.2s)' }],
  }
}

function diffFilesForScope(sel, scope) {
  const base = Array.isArray(sel.changedFiles) ? sel.changedFiles : []
  if (scope === 'turn') return base
  if (scope === 'uncommitted') {
    const extra = Array.isArray(sel.uncommittedExtraFiles) ? sel.uncommittedExtraFiles : []
    return [...base, ...extra]
  }
  const branchExtra = Array.isArray(sel.branchExtraFiles) ? sel.branchExtraFiles : []
  return [...base, ...branchExtra]
}

function currentStep(sel) {
  const [tool, ...rest] = String(sel.step || '').split(' · ')
  const target = rest.join(' · ') || sel.taskTitle
  const k = tool.toLowerCase()
  const family = /edit|write|patch/.test(k)
    ? 'edit'
    : /read|query|grep|search/.test(k)
      ? /search|grep/.test(k)
        ? 'search'
        : 'file'
      : /think/.test(k)
        ? 'thought'
        : 'execute'
  return { family, target }
}

function approvalStatusSummary(a) {
  const at = a.decidedAt ? hm(a.decidedAt) : ''
  switch (a.status) {
    case 'pending':
      return '等待 Bot 主人审批'
    case 'approved': {
      const modeText =
        a.mode === 'session'
          ? '（本次会话不再问）'
          : a.mode === 'always'
            ? '（已记住允许规则）'
            : a.mode === 'full-access'
              ? '（本次运行免审批）'
              : ''
      return `${a.decidedByName ? `${a.decidedByName} ` : ''}已批准${modeText}${at ? ` · ${at}` : ''}`
    }
    case 'rejected':
      return `${a.decidedByName ? `${a.decidedByName} ` : ''}已拒绝${at ? ` · ${at}` : ''} · Bot 会换个方式继续`
    case 'expired':
      return `超时未处理，已自动拒绝${at ? ` · ${at}` : ''}`
    default:
      return a.voidReason === 'stopped' ? '运行已停止，请求已失效' : '运行已结束，请求已失效'
  }
}

function questionStatusSummary(q) {
  const at = q.answeredAt ? hm(q.answeredAt) : ''
  switch (q.status) {
    case 'pending':
      return '等待触发人或 Bot 主人回答'
    case 'answered':
      return `${q.answeredByName ? `${q.answeredByName} ` : ''}已回答${at ? ` · ${at}` : ''} · 已写入审计记录`
    case 'expired':
      return '无人回答，Agent 已按推荐项继续'
    default:
      return q.voidReason === 'stopped' ? '运行已停止，提问已失效' : '提问已失效'
  }
}

function answerSummaryText(q) {
  if (!q.answer) return '—'
  const parts = []
  for (const idx of q.answer.choices || []) {
    if (q.options?.[idx] !== undefined) parts.push(q.options[idx])
  }
  if (q.answer.text) parts.push(q.answer.text)
  return parts.join('、') || '—'
}

/**
 * Honest process timeline:
 * - Pre-start / blocked runs (auth_expired / forbidden / queued / offline_wait) NEVER fabricate reads, edits or tests!
 * - Active/completed runs use strictly repo-matched files & real changedFiles count (0 changes = no fake edits).
 */
function buildSteps(sel, end) {
  const t0 = startedAt(sel)
  const triggerUser = cleanName(sel.originUser || '团队成员')
  const steps = []
  let i = 0
  const push = (s) => steps.push({ key: s.key || `s${i++}`, ...s })

  push({ family: 'prompt', label: `${triggerUser} 的消息`, body: sel.taskTitle || sel.groupName, at: t0 })

  // 1. Pre-start / blocked / queued runs: ONLY trigger + actual blocking/queueing event
  if (sel.status === 'queued') {
    push({
      family: 'status',
      verb: '排队等待',
      target: sel.step || '等待可用工位后自动开始执行',
      at: t0,
    })
    return steps
  }
  if (sel.status === 'offline_wait') {
    push({
      family: 'status',
      verb: '等待上线',
      target: sel.step || '宿主机离线，已进入队列等待上线',
      at: t0,
    })
    return steps
  }
  if (sel.status === 'forbidden') {
    push({
      family: 'execute',
      verb: '未启动运行',
      target: '触发权限校验未通过',
      failed: true,
      at: t0,
      out: sel.step || '该 Bot 仅允许主人触发，未启动运行',
    })
    return steps
  }
  if (sel.status === 'auth_expired') {
    push({
      family: 'execute',
      verb: '建立会话失败',
      target: `${AGENT_NAME[sel.agentKind] || 'Agent'} 登录凭据缺失或已过期`,
      failed: true,
      at: end,
      out: sel.authDetail || sel.step || 'Authentication required ({"category":"auth"})',
    })
    return steps
  }

  // 2. Started runs: build strictly repo-aligned steps
  const h = hash(sel.id)
  const span = Math.max(20_000, end - t0)
  const at = (f) => t0 + Math.round(span * f)
  const arts = repoArtifactsFor(sel)
  const readFile = (n) => arts.readFiles[(h + n) % arts.readFiles.length]
  const cmdObj = arts.commands[h % arts.commands.length]
  const changed = Array.isArray(sel.changedFiles) ? sel.changedFiles : []

  push({
    family: 'thought',
    body: `先确认 ${sel.repo || '当前工作区'} 中与「${sel.taskTitle}」相关的代码与配置，再按步骤推进。`,
    at: at(0.04),
  })

  const readActions = [
    { family: 'file', verb: '已读取', target: readFile(0), at: at(0.08) },
    ...(arts.readFiles.length > 1 ? [{ family: 'file', verb: '已读取', target: readFile(1), at: at(0.12) }] : []),
    { family: 'search', verb: '已搜索', target: arts.searches[h % arts.searches.length], at: at(0.16), meta: `${3 + (h % 8)} 处` },
  ]
  push({ group: true, at: at(0.08), actions: readActions })

  if (changed.length > 0) {
    push({
      family: 'text',
      body: `已定位核心改动点：本次涉及 ${sel.filesChanged || changed.length} 个文件，按模块修改后运行定向验证。`,
      at: at(0.24),
    })
    const editActions = changed.slice(0, 2).map((f, j) => ({
      family: 'edit',
      verb: '已编辑',
      target: f.path,
      at: at(0.32 + j * 0.12),
      diff: [f.add, f.del],
    }))
    editActions.push({
      family: 'execute',
      verb: '已运行',
      target: cmdObj.cmd,
      at: at(0.56),
      meta: '1.2 秒',
      out: cmdObj.out,
    })
    push({ group: true, at: at(0.32), actions: editActions })
  } else {
    push({
      family: 'text',
      body: `已完成只读核查与上下文梳理（本轮未修改仓库文件）。`,
      at: at(0.36),
    })
  }

  for (const sa of sel.subagents || []) {
    const task = isBackgroundTask(sa)
    const st = sa.status === 'completed' ? 'done' : sa.status === 'failed' ? 'failed' : 'running'
    push({
      key: `work-${sa.name}`,
      family: task ? 'task' : 'subagent',
      verb: task
        ? st === 'running'
          ? '后台任务运行中'
          : '后台任务'
        : st === 'running'
          ? '子 Agent 运行中'
          : '派出子 Agent',
      name: sa.name,
      target: String(sa.task || '').replace(/^(Subagent|Task) · /, ''),
      state: st,
      calls: 2 + (hash(sa.name) % 6),
      readSample: readFile(hash(sa.name) % arts.readFiles.length),
      cmdSample: arts.commands[hash(sa.name) % arts.commands.length].cmd,
      at: at(0.62),
    })
  }

  // Persistent approvals (resolved ones render inline as resolved cards; pending ones keep a row pointing to top card)
  for (const a of sel.approvals || []) {
    push({
      key: `a-${a.id}`,
      family: 'approval',
      approval: a,
      label: `权限请求 · ${TOOL_KIND_LABEL[a.toolKind] || '执行命令'}`,
      mono: a.detail,
      body: approvalStatusSummary(a),
      running: a.status === 'pending',
      at: a.createdAt || at(0.84),
    })
  }

  // Persistent questions (resolved ones render inline as .question--brief summary cards)
  for (const q of sel.questions || []) {
    push({
      key: `q-${q.id}`,
      family: 'question',
      question: q,
      label: q.confirm ? '需要确认' : '向群成员提问 · 1 个问题',
      mono: q.title,
      body: questionStatusSummary(q),
      running: q.status === 'pending',
      at: q.createdAt || at(0.86),
    })
  }

  // Appended interrupt messages (打断并追加)
  for (const ap of sel.appends || []) {
    push({
      key: `ap-${ap.id}`,
      family: 'prompt',
      label: `${cleanName(ap.author)} · 打断并追加`,
      body: ap.body,
      at: ap.at,
    })
  }

  const status = sel.status
  if (status === 'stopped') {
    push({
      family: 'status',
      verb: '运行已停止',
      target: `${cleanName(sel.stoppedBy || '成员')} 手动停止了本轮运行`,
      at: sel.stoppedAt || end,
    })
  } else if (['rate_limit', 'error', 'force_conflict'].includes(status)) {
    const cur = currentStep(sel)
    push({
      family: cur.family === 'thought' ? 'execute' : cur.family,
      verb: '运行失败',
      target: cur.target,
      failed: true,
      at: at(0.97),
      out: sel.rateLimitDetail || (sel.conflictFiles ? `冲突文件：\n${sel.conflictFiles.join('\n')}` : sel.step),
    })
  } else if (status === 'done') {
    push({
      family: 'text',
      body:
        sel.filesChanged > 0
          ? `已完成：${sel.taskTitle}。本轮共改动 ${sel.filesChanged} 个文件，验证通过。`
          : `已完成：${sel.taskTitle}。`,
      at: end,
    })
  } else if (['typing', 'running', 'reading'].includes(status)) {
    const cur = currentStep(sel)
    const verb = { edit: '正在编辑', file: '正在读取', search: '正在搜索', execute: '正在运行', thought: '正在思考' }[cur.family]
    push({ family: cur.family, verb, target: cur.target, running: true, at: at(0.98) })
  }

  return steps
}

function serializeProcess(sel, steps, asMarkdown) {
  const lines = []
  if (asMarkdown) {
    lines.push(`## ${sel.botName} · ${sel.groupName}`)
    lines.push(`- 话题：${sel.taskTitle}`)
    lines.push(`- 触发人：${cleanName(sel.originUser)} · 仓库：${sel.repo || '—'}`)
    lines.push('')
  } else {
    lines.push(`${sel.botName} · ${sel.groupName} › ${sel.taskTitle}`)
    lines.push(`触发人：${cleanName(sel.originUser)} · 仓库：${sel.repo || '—'}`)
    lines.push('')
  }
  for (const s of steps) {
    if (s.group) {
      for (const a of s.actions) {
        const prefix = asMarkdown ? `- \`${hms(a.at)}\` ` : `[${hms(a.at)}] `
        lines.push(`${prefix}${a.verb} ${a.target || ''}${a.diff ? ` (+${a.diff[0]} -${a.diff[1]})` : ''}`.trim())
      }
    } else if (s.family === 'prompt') {
      lines.push(asMarkdown ? `> **${s.label}** (${hms(s.at)}): ${s.body}` : `[${hms(s.at)}] ${s.label}: ${s.body}`)
    } else if (s.family === 'text' || s.family === 'thought') {
      lines.push(asMarkdown ? `- \`${hms(s.at)}\` ${s.family === 'thought' ? '*思考* ' : ''}${s.body}` : `[${hms(s.at)}] ${s.body}`)
    } else if (s.family === 'approval' || s.family === 'question') {
      lines.push(asMarkdown ? `- \`${hms(s.at)}\` **${s.label}** \`${s.mono}\` — ${s.body}` : `[${hms(s.at)}] ${s.label} ${s.mono} — ${s.body}`)
    } else if (s.family === 'subagent' || s.family === 'task') {
      lines.push(asMarkdown ? `- \`${hms(s.at)}\` ${s.verb} **${s.name}** (${s.target})` : `[${hms(s.at)}] ${s.verb} ${s.name} (${s.target})`)
    } else {
      lines.push(asMarkdown ? `- \`${hms(s.at)}\` ${s.verb || ''} ${s.target || ''}`.trim() : `[${hms(s.at)}] ${s.verb || ''} ${s.target || ''}`.trim())
    }
  }
  return lines.join('\n')
}

const ROW_ICON = {
  file: 'doc-text',
  search: 'search',
  list: 'folder',
  execute: 'terminal',
  edit: 'textformat',
  thought: 'more',
  fetch: 'globe',
  status: 'info',
}
const GROUP_TITLE = { file: '读取了文件', search: '搜索了代码', list: '查看了目录', execute: '运行了命令', edit: '编辑了文件' }
const GROUP_ICON = { 读取了文件: 'doc-text', 搜索了代码: 'search', 查看了目录: 'folder', 运行了命令: 'terminal', 编辑了文件: 'textformat' }
const FILE_FAMILY = new Set(['file', 'edit'])

const when = (ms, to) =>
  `<time class="act-row__time" title="${to ? `${hms(ms)} – ${hms(to)}` : hms(ms)}">${to && to !== ms ? `${hms(ms)}–${hms(to)}` : hms(ms)}</time>`

function actionRow(sel, a, key) {
  const state = a.failed ? 'failed' : a.running ? 'running' : 'done'
  const target = a.target ? (FILE_FAMILY.has(a.family) ? a.target.split('/').at(-1) : a.target) : ''
  const isDiffLink = a.family === 'edit' && a.target && (sel.changedFiles || []).some((f) => f.path === a.target)
  const targetCls = FILE_FAMILY.has(a.family) ? 'act-row__target act-row__target--file' : 'act-row__target act-row__target--mono'
  const expandable = !!a.out
  const open = ui.open[`${sel.id}:${key}`] ?? (a.failed && expandable)
  const targetHtml = target
    ? isDiffLink
      ? `<button type="button" class="${targetCls} act-row__target--link" data-open-diff="${esc(a.target)}" title="查看 ${esc(a.target)} 改动">${esc(target)}</button>`
      : `<span class="${targetCls}" title="${esc(a.target)}">${esc(target)}</span>`
    : ''
  const head = `
    ${icon(ROW_ICON[a.family] || 'gear', 14, 'act-row__icon')}
    <span class="act-row__verb${state === 'running' ? ' ui-shimmer' : ''}">${esc(a.verb)}</span>
    ${targetHtml}
    ${a.diff ? `<span class="act-row__meta act-row__meta--diff"><span class="act-add">+${a.diff[0]}</span> <span class="act-del">−${a.diff[1]}</span></span>` : ''}
    ${a.meta && !a.diff && state === 'done' ? `<span class="act-row__meta">${esc(a.meta)}</span>` : ''}
    ${expandable ? icon('chevron-right', 12, 'act-row__chevron') : ''}
    ${when(a.at)}`
  const row = expandable
    ? `<button type="button" class="act-row act-row--head" aria-expanded="${open}" data-fold="${key}">${head}</button>`
    : `<div class="act-row">${head}</div>`
  const detail = open && a.out ? `<div class="act-detail act-detail--mono"><pre>${esc(a.out)}</pre></div>` : ''
  return `<li class="act-item" data-step="${esc(key)}" data-state="${state}" data-family="${a.family}">${row}${detail}</li>`
}

function resolvedApprovalCard(a) {
  const [tagLabel, tagTone] = APPROVAL_DONE_TAG[a.status] || APPROVAL_DONE_TAG.void
  const reason = REASON[a.reason] || REASON.not_allowed
  return `<div class="approval" data-resolved="true">
    <div class="approval__title">
      ${icon('shield-warning', 14)}
      <span class="approval__title-text">权限请求 · ${esc(TOOL_KIND_LABEL[a.toolKind] || '执行命令')}</span>
    </div>
    <div class="approval__cmd"><span class="approval__cmd-text">${esc(a.detail)}</span></div>
    <div class="approval__why">${esc(reason)}</div>
    <div class="approval__done">
      <span class="ui-tag ui-tag--${tagTone}">${esc(tagLabel)}</span>
      <span>${esc(approvalStatusSummary(a))}</span>
      <button type="button" class="link-mini" data-go-audit="a-${esc(a.id)}">在审批记录中查看</button>
    </div>
  </div>`
}

function resolvedQuestionCard(sel, q) {
  const qKey = `${sel.id}:${q.id}`
  const expanded = Boolean(ui.qOpen[qKey])
  const tagLabel = q.status === 'answered' ? (q.confirm ? '已确认' : '已回答') : q.status === 'expired' ? '已超时' : '已失效'
  const tagTone = q.status === 'answered' ? 'green' : 'gray'
  const answerLine = answerSummaryText(q)
  const detailOpts = expanded
    ? `<div class="question__item">
        <div class="question__q"><span class="question__type">单选</span><span>${esc(q.title)}</span></div>
        <div class="question__opts">
          ${(q.options || [])
            .map((o, idx) => {
              const on = Boolean(q.answer?.choices?.includes(idx))
              return `<div class="question__opt${on ? ' question__opt--on' : ''}">
                <span class="question__mark" aria-hidden="true">${on ? icon('check', 10) : ''}</span>
                <span class="question__label">${esc(o)}</span>
                ${idx === (q.recommended ?? 0) ? '<span class="question__rec">推荐</span>' : ''}
              </div>`
            })
            .join('')}
        </div>
        ${q.answer?.text ? `<div class="approval__why">补充说明：${esc(q.answer.text)}</div>` : ''}
      </div>`
    : ''

  return `<div class="question${expanded ? '' : ' question--brief'}">
    <div class="question__title">
      ${icon('bubble-question', 14)}
      <span>${q.confirm ? '需要确认' : '向群成员提问 · 1 个问题'}</span>
    </div>
    ${!expanded && q.status === 'answered' ? `<ul class="question__answers"><li title="${esc(q.title)}：${esc(answerLine)}">${esc(q.title)}：${esc(answerLine)}</li></ul>` : ''}
    ${detailOpts}
    <div class="question__done">
      <span class="ui-tag ui-tag--${tagTone}">${esc(tagLabel)}</span>
      <span>${esc(questionStatusSummary(q))}</span>
      <button type="button" class="link-mini" data-toggle-q="${esc(q.id)}" aria-expanded="${expanded}">
        ${expanded ? '收起' : q.confirm ? '查看详情' : '查看提问'}
      </button>
      <button type="button" class="link-mini" data-go-audit="q-${esc(q.id)}">审批记录</button>
    </div>
  </div>`
}

function itemRow(sel, s) {
  if (s.group) {
    const titles = [...new Set(s.actions.map((a) => GROUP_TITLE[a.family]))]
    const title = titles.join('、')
    const failed = s.actions.filter((a) => a.failed).length
    const running = s.actions.some((a) => a.running)
    const open = ui.open[`${sel.id}:${s.key}`] ?? (running || failed > 0)
    const last = s.actions.at(-1).at
    return `<li class="act-item act-item--group" data-step="${esc(s.key)}"${running ? ' data-state="running"' : ''}>
      <button type="button" class="act-row act-row--head" aria-expanded="${open}" data-fold="${s.key}">
        ${icon(GROUP_ICON[titles[0]] || 'gear', 14, 'act-row__icon')}
        <span class="act-row__verb">${title}</span>
        ${failed ? `<span class="act-row__fail">${failed} 个失败</span>` : ''}
        ${icon('chevron-right', 12, 'act-row__chevron')}
        ${when(s.actions[0].at, last)}
      </button>
      ${open ? `<ol class="act act--flat">${s.actions.map((a, j) => actionRow(sel, a, `${s.key}.${j}`)).join('')}</ol>` : ''}
    </li>`
  }
  if (s.family === 'prompt')
    return `<li class="act-item act-prompt" data-step="${esc(s.key)}">
      <div class="act-row">${icon('person', 14, 'act-row__icon')}<span class="act-row__verb">${esc(s.label)}</span>${when(s.at)}</div>
      <div class="act-prompt__body">${esc(s.body)}</div>
    </li>`
  if (s.family === 'text')
    return `<li class="act-item act-text" data-step="${esc(s.key)}">${when(s.at)}<p>${esc(s.body)}</p></li>`
  if (s.family === 'thought') {
    const open = !!ui.open[`${sel.id}:${s.key}`]
    return `<li class="act-item" data-step="${esc(s.key)}" data-state="done" data-family="thought">
      <button type="button" class="act-row act-row--head" aria-expanded="${open}" data-fold="${s.key}">
        ${icon('more', 14, 'act-row__icon')}<span class="act-row__verb">思考</span>
        <span class="act-row__target">${esc(s.body)}</span>
        ${icon('chevron-right', 12, 'act-row__chevron')}${when(s.at)}
      </button>
      ${open ? `<div class="act-detail act-detail--text">${esc(s.body)}</div>` : ''}
    </li>`
  }
  if (s.family === 'approval') {
    if (s.approval && s.approval.status !== 'pending') {
      return `<li class="act-item" data-step="${esc(s.key)}" data-family="approval">${resolvedApprovalCard(s.approval)}</li>`
    }
    return `<li class="act-item act-approval" data-step="${esc(s.key)}" data-state="running">
      <div class="act-row">
        ${icon('shield-warning', 14, 'act-row__icon')}
        <span class="act-row__verb">${esc(s.label)}</span>
        <span class="act-row__target act-row__target--mono">${esc(s.mono)}</span>
        ${when(s.at)}
      </div>
      <div class="act-approval__state">${esc(s.body)}</div>
    </li>`
  }
  if (s.family === 'question') {
    if (s.question && s.question.status !== 'pending') {
      return `<li class="act-item" data-step="${esc(s.key)}" data-family="question">${resolvedQuestionCard(sel, s.question)}</li>`
    }
    return `<li class="act-item act-approval" data-step="${esc(s.key)}" data-state="running">
      <div class="act-row">
        ${icon('bubble-question', 14, 'act-row__icon')}
        <span class="act-row__verb">${esc(s.label)}</span>
        <span class="act-row__target">${esc(s.mono)}</span>
        ${when(s.at)}
      </div>
      <div class="act-approval__state">${esc(s.body)}</div>
    </li>`
  }
  if (s.family === 'subagent' || s.family === 'task') {
    const open = ui.open[`${sel.id}:${s.key}`] ?? (s.state === 'running' || s.state === 'failed')
    const lane = avatarBg(sel.tint)
    const isTask = s.family === 'task'
    const leadHtml = isTask
      ? icon('bolt', 14, 'act-row__icon')
      : `<span class="act-face" data-state="${s.state}" style="width:18px;height:18px">
          <span class="act-face__img" style="background:${lane}">${esc(s.name.slice(0, 1).toUpperCase())}</span>
          ${s.state === 'running' ? '' : `<span class="act-face__badge">${icon(s.state === 'failed' ? 'xmark' : 'check', 8)}</span>`}
        </span>`
    return `<li class="act-item act-lane" data-step="${esc(s.key)}" data-state="${s.state}" data-family="${s.family}" style="--lane:${lane}">
      <button type="button" class="act-row act-row--head" aria-expanded="${open}" data-fold="${s.key}">
        ${leadHtml}
        <span class="act-row__verb${s.state === 'running' ? ' ui-shimmer' : ''}">${esc(s.name)}</span>
        <span class="act-row__target" title="${esc(s.target)}">${esc(s.target)}</span>
        <span class="act-row__state">${isTask ? '后台任务' : `${s.calls} 次调用`} · ${s.state === 'running' ? '运行中' : s.state === 'failed' ? '失败' : '完成'}</span>
        ${icon('chevron-right', 12, 'act-row__chevron')}
        ${when(s.at)}
      </button>
      ${
        open
          ? `<ol class="act act--nested">
              ${!isTask && s.readSample ? `<li class="act-item" data-state="done"><div class="act-row">${icon('doc-text', 14, 'act-row__icon')}<span class="act-row__verb">已读取</span><span class="act-row__target act-row__target--file">${esc(s.readSample.split('/').at(-1))}</span>${when(s.at + 4000)}</div></li>` : ''}
              <li class="act-item" data-state="${s.state === 'running' ? 'running' : s.state === 'failed' ? 'failed' : 'done'}"><div class="act-row">${icon('terminal', 14, 'act-row__icon')}<span class="act-row__verb${s.state === 'running' ? ' ui-shimmer' : ''}">${s.state === 'running' ? '正在运行' : s.state === 'failed' ? '执行失败' : '已运行'}</span><span class="act-row__target act-row__target--mono">${esc(s.cmdSample || s.target)}</span>${when(s.at + 9000)}</div></li>
            </ol>`
          : ''
      }
    </li>`
  }
  return actionRow(sel, s, s.key)
}

function processList(sel, steps, live) {
  const isPreStart = PRE_START_STATUSES.has(sel.status)
  const idle = live && !isPreStart && !steps.some((s) => s.running || s.actions?.some((a) => a.running))
  const flat = steps.flatMap((s) => (s.group ? s.actions : [s]))
  const count = {
    failed: flat.filter((s) => s.failed).length,
    ask: flat.filter((s) => s.family === 'approval' || s.family === 'question').length,
    command: flat.filter((s) => s.family === 'execute').length,
  }
  const filters = [
    ['all', '全部'],
    ['failed', '失败'],
    ['ask', '需处理'],
    ['command', '命令'],
  ]
  const match = {
    failed: (s) => s.failed,
    ask: (s) => s.family === 'approval' || s.family === 'question',
    command: (s) => s.family === 'execute',
  }
  const shown =
    ui.filter === 'all'
      ? steps.map((s) => itemRow(sel, s))
      : flat.filter(match[ui.filter]).map((s, j) => (s.group ? '' : itemRow(sel, s.key ? s : { ...s, key: `f${j}` })))
  return `
    <fieldset class="act-filters" aria-label="筛选过程">
      ${filters
        .map(
          ([v, label]) =>
            `<button type="button" class="act-filter" data-filter="${v}" aria-pressed="${ui.filter === v}">${label}${count[v] ? `<span class="act-filter__n">${count[v]}</span>` : ''}</button>`,
        )
        .join('')}
    </fieldset>
    <ol class="act act-root process-list"${live && !isPreStart ? ' data-live' : ''} aria-label="运行过程">
      ${shown.join('')}
      ${ui.filter !== 'all' && !shown.length ? '<li class="act-empty">没有符合条件的步骤</li>' : ''}
      ${
        idle && ui.filter === 'all'
          ? `<li class="act-item act-working" aria-live="polite">
              <span class="act-working__dot" aria-hidden="true"></span>
              <span class="ui-shimmer">正在处理</span>
              <span class="act-row__meta" data-elapsed="${startedAt(sel)}" data-format="worked">${fmtWorked(Date.now() - startedAt(sel))}</span>
            </li>`
          : ''
      }
    </ol>`
}

function runPlan(sel, live) {
  if (PRE_START_STATUSES.has(sel.status) || !Array.isArray(sel.todos) || sel.todos.length === 0) return ''
  const done = sel.todos.filter((x) => x.st === 2).length
  return `<div class="run-plan run-plan--panel">
    <div class="run-plan__head">
      ${icon('checklist', 12)}
      <span class="run-plan__title">计划</span>
      <span class="run-plan__count">${done}/${sel.todos.length}</span>
    </div>
    <ol class="run-plan__list">
      ${sel.todos
        .map((td) => {
          const status = td.st === 2 ? 'completed' : td.st === 1 ? 'in_progress' : 'pending'
          const mark =
            status === 'completed'
              ? icon('checkmark-circle', 13)
              : status === 'in_progress'
                ? icon('arrow-clockwise', 13, live ? 'run-plan__spin' : '')
                : '<span class="run-plan__dot" aria-hidden="true"></span>'
          return `<li class="run-plan__item" data-status="${status}">${mark}<span class="run-plan__text">${esc(td.text)}</span></li>`
        })
        .join('')}
    </ol>
  </div>`
}

/** IssueBanner: why the run stopped or is waiting, aligned with apps/web/src/features/runs/issue.ts */
function issueOf(sel) {
  const agent = AGENT_NAME[sel.agentKind] || 'Agent'
  switch (sel.status) {
    case 'queued':
      return {
        tone: 'info',
        title: '排队中',
        detail: sel.step || '等待该 Bot 空出并发工位后自动开始执行',
        mono: false,
        hint: '当前无需人工操作；如需取消，可点击下方「停止」。',
        retryId: null,
      }
    case 'offline_wait':
      return {
        tone: 'info',
        title: '等待 Bot 上线',
        detail: sel.step || 'Bot 所在宿主机离线，已进入离线队列',
        mono: false,
        hint: '宿主机恢复上线后将自动执行；超过等待窗口后本次请求将失效。',
        retryId: null,
      }
    case 'auth_expired':
      return {
        tone: 'error',
        kind: 'auth',
        agent,
        title: `${agent} 尚未登录`,
        detail: sel.authDetail || sel.step || 'Authentication required ({"category":"auth"})',
        mono: true,
        hint: '请先登录官方账号或在供应商中配置 API Key，完成后重新运行。',
        retryId: 'btn-reauth',
      }
    case 'rate_limit':
    case 'error':
      return {
        tone: 'error',
        title: '运行失败：Agent 异常',
        detail: sel.rateLimitDetail || sel.step || '未知错误',
        mono: true,
        hint: '看完错误信息后重新 @ Bot 再试；反复出现时检查 Bot 所在电脑上 Agent 的登录、额度与网络。',
        retryId: 'btn-reauth',
      }
    case 'force_conflict':
      return {
        tone: 'error',
        title: '运行已中断',
        detail: `强制同步时三方合并冲突：\n${(sel.conflictFiles || ['crates/gonggong/src/sync.rs']).join('\n')}`,
        mono: true,
        hint: '重新 @ Bot 再试一次；已改的文件见「改动」。',
        retryId: 'btn-resolve-conflict',
      }
    case 'forbidden':
      return {
        tone: 'error',
        title: '没有运行权限',
        detail: sel.step || '该 Bot 仅允许主人触发，未启动运行',
        mono: false,
        hint: '请联系 Bot 主人在设置中放开触发范围，或改用其他可用 Bot。',
        retryId: null, // Forbidden runs MUST NOT offer 重新运行
      }
    case 'stopped':
      return {
        tone: 'info',
        title: '运行已停止',
        detail: `${cleanName(sel.stoppedBy || '成员')} 停止了本轮运行`,
        mono: false,
        hint: null,
        retryId: 'btn-reauth',
      }
    default:
      return null
  }
}

function issueBanner(sel, rawOwnerName) {
  const issue = issueOf(sel)
  if (!issue) return ''
  const isErr = issue.tone === 'error'
  const loggedIn = Boolean(ui.authLoggedIn[sel.id])
  const authExtra =
    issue.kind === 'auth'
      ? loggedIn
        ? `<div class="run-auth__ready">
            <span class="run-auth__ready-text">${icon('checkmark-circle', 14)}<span>${esc(issue.agent)} 已登录</span></span>
            <button type="button" class="ui-btn ui-btn--primary ui-btn--small" id="btn-auth-rerun">${icon('arrow-clockwise', 13)}立即重新运行</button>
          </div>`
        : `<div class="run-auth__actions">
            <button type="button" class="ui-btn ui-btn--primary ui-btn--small" id="btn-auth-login">去登录 ${esc(issue.agent)}</button>
            <button type="button" class="ui-btn ui-btn--small" id="btn-auth-apikey">配置 API Key</button>
            <span class="approval__hint">电脑主人：${esc(rawOwnerName)}</span>
          </div>`
      : ''

  return `<div class="run-issue issue" data-tone="${issue.tone}" role="${isErr ? 'alert' : 'status'}">
    <div class="run-issue__head">
      ${icon(isErr ? 'exclamation-circle' : 'info', 14)}
      <span class="run-issue__title">${esc(issue.title)}</span>
      ${isErr && issue.detail ? `<button type="button" class="run-tab__copy" title="复制错误信息" aria-label="复制错误信息" data-copy-text="${esc(issue.detail)}" data-copy-label="已复制错误信息">${icon('copy', 12)}</button>` : ''}
      ${issue.retryId ? `<button type="button" class="ui-btn ui-btn--small" id="${issue.retryId}">${icon('arrow-clockwise', 14)}重新运行</button>` : ''}
    </div>
    ${issue.mono ? `<pre class="run-issue__detail run-issue__detail--mono">${esc(issue.detail)}</pre>` : `<div class="run-issue__detail">${esc(issue.detail)}</div>`}
    ${issue.hint ? `<div class="run-issue__hint">${esc(issue.hint)}</div>` : ''}
    ${authExtra}
  </div>`
}

function interruptBlock(sel) {
  if (sel.status !== 'stopped' || !sel.interrupt) return ''
  const force = sel.syncMode === 'force'
  const st = sel.interrupt
  const n = sel.filesChanged || 0
  const title =
    st === 'pending'
      ? force
        ? `已停止 · 强制同步：本轮改动 ${n} 个文件待处理，未提交`
        : `已停止 · 本轮改动 ${n} 个文件留在工作区`
      : st === 'kept'
        ? force
          ? '已保留本轮改动 · 提交为一版'
          : '已保留本轮改动 · 留在工作区，未提交'
        : force
          ? '已丢弃本轮改动 · 已备份并回滚到同步版本'
          : '已丢弃本轮改动 · 之前已有的未提交内容不动'
  const desc =
    st === 'pending'
      ? force
        ? '保留即提交为一版（标「中断」）；丢弃先备份，再回滚到同步版本。处理前该 Bot 在本群的新触发排队。'
        : '默认保留：不回滚、不自动提交。丢弃只还原本轮触及的文件，不影响此前已有的未提交改动。'
      : '下一轮上下文会告诉 Agent：上一轮已被停止，以及这些文件的当前状态。'

  return `<div class="run-interrupt">
    <div class="run-interrupt__title">${esc(title)}</div>
    <div class="run-interrupt__desc">${esc(desc)}</div>
    ${
      st === 'pending'
        ? `<div class="run-interrupt__actions">
            <button type="button" class="ui-btn ui-btn--small" id="btn-keep-changes">保留改动</button>
            <button type="button" class="ui-btn ui-btn--small ui-btn--danger" id="btn-discard-changes">丢弃本轮改动</button>
          </div>`
        : ''
    }
  </div>`
}

function runActionsBar(sel, runStatus, triggerRaw, isOwnerMe, meName) {
  if (!STOPPABLE_RUN_STATUSES.has(runStatus)) return ''
  const appendable = runStatus !== 'queued'
  const needConfirm = triggerRaw !== meName || !isOwnerMe
  return `<div class="run-actions">
    <div class="run-actions__bar">
      ${appendable ? `<button type="button" class="ui-btn ui-btn--small" id="btn-toggle-append" aria-expanded="${ui.appendOpen}">${icon('arrow-turn', 13)}打断并追加</button>` : ''}
      <button type="button" class="ui-btn ui-btn--small ui-btn--danger" id="btn-stop-run" data-need-confirm="${needConfirm}">${icon('stop', 12)}停止</button>
    </div>
    ${
      ui.appendOpen && appendable
        ? `<form class="run-actions__append" id="form-append">
            <input type="text" id="input-append" placeholder="输入补充要求，打断并追加到本轮…" value="${esc(ui.appendDraft)}" autocomplete="off" />
            <button type="submit" class="ui-btn ui-btn--primary ui-btn--small" id="btn-send-append"${ui.appendDraft.trim() ? '' : ' disabled'}>发送</button>
            <button type="button" class="ui-btn ui-btn--small" id="btn-cancel-append">取消</button>
          </form>`
        : ''
    }
    ${
      ui.confirmStop
        ? `<div class="run-actions__confirm" role="alertdialog" aria-label="确认停止运行">
            <div class="run-actions__confirm-title">要停止 ${esc(sel.botName)} 的当前运行吗？</div>
            <div class="run-actions__confirm-desc">${
              runStatus === 'queued'
                ? `这是 ${esc(triggerRaw)} 发起的任务，还在排队；停止后不会开始运行。`
                : `这是 ${esc(triggerRaw)} 发起的任务，停止后已产生的改动会留在工作区供选择保留或丢弃。`
            }</div>
            <div class="run-actions__confirm-btns">
              <button type="button" class="ui-btn ui-btn--small" id="btn-cancel-stop">取消</button>
              <button type="button" class="ui-btn ui-btn--small ui-btn--danger" id="btn-confirm-stop">确认停止</button>
            </div>
          </div>`
        : ''
    }
  </div>`
}

function countdownRingSvg(expiresAt, totalMs, leftMs) {
  const p = totalMs > 0 ? Math.min(1, Math.max(0, leftMs / totalMs)) : 0
  const urgent = leftMs <= 30_000
  return `<span class="approval__countdown${urgent ? ' countdown-ring--urgent' : ''}" title="剩余 ${fmtDuration(leftMs)}" aria-hidden="true">
    <svg viewBox="0 0 18 18" width="18" height="18">
      <circle class="sf-2" cx="9" cy="9" r="7" fill="none" stroke="currentColor" stroke-opacity="0.28" stroke-width="1.6" />
      <circle class="countdown-ring__arc" cx="9" cy="9" r="7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" transform="rotate(-90 9 9)" stroke-dasharray="${(p * RING_CIRCUM).toFixed(2)} ${RING_CIRCUM.toFixed(2)}" data-countdown-ring="${expiresAt}" data-total="${totalMs}" />
    </svg>
    <span class="countdown-ring__icon">${icon('shield-warning', 10)}</span>
  </span>`
}

function approvalCard(sel, owner, rawOwnerName, isOwnerMe) {
  const a = (sel.approvals || []).find((x) => x.status === 'pending')
  if (!a) return ''
  const left = Math.max(0, a.expiresAt - Date.now())
  const reason = REASON[a.reason] || REASON.not_allowed
  const actAs = Boolean(ui.actAsOwner[sel.id])
  const canOperate = isOwnerMe || actAs
  const busy = Boolean(ui.busy[sel.id])
  const policyLabel = sel.tier === 'full' ? '完全允许 · 红线确认' : '工作区权限 · 需审批'

  return `<div class="approval" data-pending-id="${esc(a.id)}">
    <div class="approval__title">
      ${countdownRingSvg(a.expiresAt, a.totalMs || 300_000, left)}
      <span class="approval__title-text">权限请求 · ${esc(TOOL_KIND_LABEL[a.toolKind] || '执行命令')}</span>
      <button type="button" class="approval__mode" id="btn-approval-policy" title="调整此 Bot 的权限与审批设置">
        <span>${esc(policyLabel)}</span>
        ${icon('gear', 12)}
      </button>
    </div>
    <div class="approval__cmd"><span class="approval__cmd-text">${esc(a.detail)}</span></div>
    <div class="approval__why">${esc(reason)} · <span data-countdown="${a.expiresAt}">${fmtDuration(left)}</span> 后自动拒绝，Bot 会换个方式继续</div>
    <div class="approval__actions">
      ${
        canOperate
          ? `
            <button type="button" class="ui-btn ui-btn--primary ui-btn--small" id="btn-approve"${busy ? ' disabled' : ''}>批准</button>
            <button type="button" class="ui-btn ui-btn--small" id="btn-reject"${busy ? ' disabled' : ''}>拒绝</button>
            <div class="approval__more">
              <button type="button" class="ui-btn ui-btn--small" id="btn-approve-more" aria-expanded="${ui.approveMoreOpen}"${busy ? ' disabled' : ''}>更多 ${icon('chevron-down', 11)}</button>
              ${
                ui.approveMoreOpen
                  ? `<div class="menu-pop" role="menu">
                      <button type="button" class="menu-pop__item" role="menuitem" data-approve-mode="session">本次会话不再问</button>
                      <button type="button" class="menu-pop__item" role="menuitem" data-approve-mode="always">批准，不再询问</button>
                      <button type="button" class="menu-pop__item" role="menuitem" data-approve-mode="full-access">本次运行免审批</button>
                    </div>`
                  : ''
              }
            </div>
            ${
              actAs && !isOwnerMe
                ? `<span class="approval__hint">演示视角：${esc(rawOwnerName)} · <button type="button" class="link-mini" id="btn-exit-act-as">切回我的视角</button></span>`
                : `<span class="approval__hint">Bot 主人 ${esc(rawOwnerName)} 可操作</span>`
            }
          `
          : `
            <span class="approval__hint">仅 Bot 主人 ${esc(rawOwnerName)} 可操作，你只能查看</span>
            <button type="button" class="link-mini" id="btn-act-as-owner">切换为 ${esc(rawOwnerName)} 演示操作</button>
          `
      }
    </div>
  </div>`
}

function questionCard(sel, rawOwnerName, isOwnerMe, meName) {
  const q = (sel.questions || []).find((x) => x.status === 'pending')
  if (!q) return ''
  const confirm = Boolean(q.confirm || sel.status === 'workspace_confirm')
  const opts = q.options || ['按推荐方案执行', '保持现有实现']
  const picked = ui.pick[sel.id]
  const otherText = ui.otherDraft[sel.id] || ''
  const left = Math.max(0, q.expiresAt - Date.now())
  const triggerRaw = cleanName(sel.originUser || rawOwnerName)
  const whoText =
    triggerRaw === rawOwnerName
      ? `${esc(rawOwnerName)}（触发人兼 Bot 主人）可回答`
      : `触发人 ${esc(triggerRaw)} 或 Bot 主人 ${esc(rawOwnerName)} 可回答`
  const actAs = Boolean(ui.actAsOwner[sel.id])
  const canAnswer = isOwnerMe || triggerRaw === meName || actAs
  const ready = picked !== undefined || (!q.noOther && otherText.trim().length > 0)
  const busy = Boolean(ui.busy[sel.id])

  return `<div class="question" data-pending-id="${esc(q.id)}">
    <div class="question__head">
      <div class="question__title">${icon('bubble-question', 14)}<span>${confirm ? '需要确认' : '向群成员提问 · 1 个问题'}</span></div>
      <div class="question__meta">
        <span>${whoText}</span>
        <span class="question__timeout"><span data-countdown="${q.expiresAt}">${fmtDuration(left)}</span> 后超时，按推荐项继续</span>
      </div>
    </div>
    <div class="question__item">
      <div class="question__q"><span class="question__type">单选</span><span>${esc(q.title)}</span></div>
      <div class="question__opts">
        ${opts
          .map((o, i) => {
            const on = picked === i
            return `<button type="button" class="question__opt${on ? ' question__opt--on' : ''}" data-answer-opt="${i}" aria-pressed="${on ? 'true' : 'false'}"${!canAnswer || busy ? ' disabled' : ''}>
              <span class="question__mark" aria-hidden="true">${on ? icon('check', 10) : ''}</span>
              <span class="question__label">${esc(o)}</span>
              ${i === (q.recommended ?? 0) ? '<span class="question__rec">推荐</span>' : ''}
            </button>`
          })
          .join('')}
      </div>
      ${
        !q.noOther
          ? `<textarea rows="1" class="question__other" id="question-other-input" placeholder="其他，我来补充"${!canAnswer || busy ? ' disabled' : ''}>${esc(otherText)}</textarea>`
          : ''
      }
    </div>
    <div class="question__actions">
      ${
        canAnswer
          ? `${actAs && !isOwnerMe && triggerRaw !== meName ? `<span class="approval__hint">演示视角：${esc(rawOwnerName)} · <button type="button" class="link-mini" id="btn-exit-act-as">切回我的视角</button></span>` : ''}
             <button type="button" class="ui-btn ui-btn--primary ui-btn--small question__submit" id="${confirm ? 'btn-confirm-ws' : 'btn-answer'}"${!ready || busy ? ' disabled' : ''}>${confirm ? '确认' : '提交回答'}</button>`
          : `<span class="approval__hint">仅触发人或 Bot 主人可回答</span>
             <button type="button" class="link-mini" id="btn-act-as-owner">切换为 ${esc(rawOwnerName)} 演示操作</button>`
      }
    </div>
  </div>`
}

function activityDock(sel) {
  const work = sel.subagents || []
  if (!work.length) return ''
  const running = work.filter((s) => s.status === 'running' || !['completed', 'failed'].includes(s.status))
  if (!running.length) {
    const failed = work.filter((s) => s.status === 'failed').length
    return `<div class="act-dock"><div class="act-dock__summary" role="status">${icon('checkmark-circle', 14)}${failed ? `已全部结束：${work.length - failed} 个完成，${failed} 个失败` : `已全部结束：${work.length} 个完成`}</div></div>`
  }

  const runningSubs = running.filter((s) => !isBackgroundTask(s))
  const runningTasks = running.filter((s) => isBackgroundTask(s))
  const chipLead = (s) =>
    isBackgroundTask(s)
      ? icon('bolt', 13, 'act-row__icon')
      : `<span class="act-face" data-state="${s.status === 'running' ? 'running' : 'done'}" style="width:16px;height:16px;--lane:${avatarBg(sel.tint)}"><span class="act-face__img" style="background:${avatarBg(sel.tint)}">${esc(s.name.slice(0, 1).toUpperCase())}</span></span>`

  const listHtml = ui.dockOpen
    ? `<ol class="act act-dock__list" aria-label="后台运行列表">
        ${work
          .map((s) => {
            const st = s.status === 'completed' ? 'done' : s.status === 'failed' ? 'failed' : 'running'
            return `<li class="act-item" data-state="${st}">
              <button type="button" class="act-row act-row--head" data-dock-locate="work-${esc(s.name)}">
                ${chipLead(s)}
                <span class="act-row__verb">${esc(s.name)}</span>
                <span class="act-row__target">${esc(String(s.task || '').replace(/^(Subagent|Task) · /, ''))}</span>
                <span class="act-row__meta">${st === 'running' ? '运行中' : st === 'failed' ? '失败' : '完成'}</span>
              </button>
            </li>`
          })
          .join('')}
      </ol>`
    : ''

  return `<div class="act-dock">
    ${listHtml}
    <div class="act-dock__bar">
      ${runningSubs.length ? `<span class="act-dock__count">${icon('bot', 14)}子 Agent ${runningSubs.length} 个运行中</span>` : ''}
      ${runningTasks.length ? `<span class="act-dock__count">${icon('bolt', 14)}后台任务 ${runningTasks.length} 个运行中</span>` : ''}
      <div class="act-dock__chips">
        ${running
          .slice(0, runningSubs.length && runningTasks.length ? 2 : 3)
          .map(
            (s) => `<button type="button" class="act-chip" data-state="running" data-dock-locate="work-${esc(s.name)}" title="在过程中定位 ${esc(s.name)}">
              ${chipLead(s)}
              <span class="act-chip__name">${esc(s.name)}</span>
              <span class="act-chip__when" data-elapsed="${startedAt(sel)}" data-format="duration">${fmtDuration(Date.now() - startedAt(sel))}</span>
            </button>`,
          )
          .join('')}
      </div>
      ${
        work.length > 1
          ? `<button type="button" class="ui-icon-btn act-dock__toggle" id="btn-dock-toggle" aria-expanded="${ui.dockOpen}" title="${ui.dockOpen ? '收起后台运行清单' : '展开全部后台运行'}">${icon(ui.dockOpen ? 'chevron-down' : 'chevron-up', 12)}</button>`
          : ''
      }
    </div>
  </div>`
}

function renderContextView(sel, live) {
  const size = Math.max(1, Number(sel.ctxSize || 200_000))
  const used = Math.max(0, Number(sel.ctxUsed || 0))
  if (used === 0 && PRE_START_STATUSES.has(sel.status)) {
    return `<div class="ctx-card">
      <div class="ctx-head">
        <div>
          <div class="ctx-caption">已用上下文 <span class="ui-tag ui-tag--gray">未建立会话</span></div>
          <div class="ctx-big">0 <span class="ctx-of">/ ${fmtTokens(size)} token</span></div>
        </div>
      </div>
      <div class="run-tab__empty">本次运行尚未建立上下文会话，无 token 消耗。</div>
    </div>`
  }

  const pct = Math.min(100, Math.round((used / size) * 100))
  const free = Math.max(0, size - used)
  const health = pct >= 90 ? ['将满', 'red'] : pct >= 70 ? ['偏高', 'orange'] : ['健康', 'green']
  const h = hash(sel.id)
  const sysRatio = 0.24 + (h % 9) * 0.01
  const toolRatio = sel.filesChanged > 0 ? 0.34 + (h % 11) * 0.01 : 0.28 + (h % 7) * 0.01
  const sysTokens = Math.round(used * sysRatio)
  const toolTokens = Math.round(used * toolRatio)
  const convTokens = Math.max(0, used - sysTokens - toolTokens)

  const cacheHitPct = 66 + (h % 22)
  const cacheTotal = Math.max(1, Math.round(used * 0.92))
  const cacheRead = Math.round((cacheTotal * cacheHitPct) / 100)
  const cacheFresh = Math.max(0, cacheTotal - cacheRead)

  const wPct = (v) => `${Math.max(0, (v / size) * 100).toFixed(2)}%`
  const items = [
    { group: 'sys', label: '系统提示词与工具定义', tokens: sysTokens, count: 1 },
    { group: 'tool', label: 'read_file', tokens: Math.round(toolTokens * 0.44), count: 3 + (h % 4) },
    ...(sel.filesChanged > 0
      ? [{ group: 'tool', label: 'edit_file', tokens: Math.round(toolTokens * 0.34), count: sel.filesChanged }]
      : []),
    { group: 'tool', label: 'run_command', tokens: Math.round(toolTokens * (sel.filesChanged > 0 ? 0.22 : 0.56)), count: 1 + (h % 3) },
    { group: 'conv', label: '第 1 轮对话与回复', tokens: Math.round(convTokens * 0.62), count: 1 },
    { group: 'conv', label: '第 2 轮上下文追问', tokens: Math.max(0, convTokens - Math.round(convTokens * 0.62)), count: 1 },
  ]
    .filter((e) => e.tokens > 0 && (ui.ctxFilter === 'all' || ui.ctxFilter === e.group))
    .sort((a, b) => b.tokens - a.tokens)

  const maxItem = Math.max(1, ...items.map((e) => e.tokens))
  const filters = [
    ['all', '全部'],
    ['sys', '系统'],
    ['tool', '工具调用'],
    ['conv', '会话内容'],
  ]

  return `<section class="ctx-card" aria-label="上下文窗口">
    <div class="ctx-head">
      <div>
        <div class="ctx-caption">
          <span>已用上下文</span>
          <span class="ui-tag ui-tag--${health[1]}">${health[0]}</span>
          <span class="ui-tag ui-tag--${live ? 'blue' : 'gray'}">${live ? '实时' : '已统计'}</span>
        </div>
        <div class="ctx-big">${fmtTokens(used)} <span class="ctx-of">/ ${fmtTokens(size)} token</span></div>
        <div class="ctx-sub">已用 ${pct}% · 剩余 ${fmtTokens(free)}</div>
      </div>
      <div class="ctx-cache">
        <div class="ctx-caption">提示词缓存</div>
        <div class="ctx-big">${cacheHitPct}% <span class="ctx-of">命中</span></div>
        <div class="ctx-sub">${fmtTokens(cacheRead)} 缓存 · ${fmtTokens(cacheFresh)} 新增</div>
      </div>
    </div>
    <div class="ctx-bar" role="img" aria-label="上下文构成">
      <div class="ctx-seg--sys" style="width:${wPct(sysTokens)}" title="系统提示词与工具定义 ${fmtTokens(sysTokens)}"></div>
      <div class="ctx-seg--tool" style="width:${wPct(toolTokens)}" title="工具调用 ${fmtTokens(toolTokens)}"></div>
      <div class="ctx-seg--conv" style="width:${wPct(convTokens)}" title="会话内容 ${fmtTokens(convTokens)}"></div>
      <div class="ctx-seg--free" style="width:${wPct(free)}" title="剩余空间 ${fmtTokens(free)}"></div>
    </div>
    <ul class="ctx-legend">
      <li><span class="ctx-seg--sys"></span>系统提示词与工具定义 <strong>${fmtTokens(sysTokens)}</strong></li>
      <li><span class="ctx-seg--tool"></span>工具调用 <strong>${fmtTokens(toolTokens)}</strong></li>
      <li><span class="ctx-seg--conv"></span>会话内容 <strong>${fmtTokens(convTokens)}</strong></li>
      <li><span class="ctx-seg--free"></span>剩余空间 <strong>${fmtTokens(free)}</strong></li>
    </ul>
    <div class="ctx-filter-head">
      <span>分项明细</span>
      <div class="ui-seg ui-seg--small" role="tablist">
        ${filters.map(([k, lbl]) => `<button type="button" class="ui-seg__item" data-ctx-filter="${k}"${ui.ctxFilter === k ? ' data-selected' : ''}>${lbl}</button>`).join('')}
      </div>
    </div>
    <ul class="ctx-rows">
      ${items
        .map(
          (e) => `<li class="ctx-row" data-group="${e.group}">
            <span class="ctx-row__name">${esc(e.label)}${e.count > 1 ? ` <em>×${e.count}</em>` : ''}</span>
            <span class="ctx-row__meter"><span class="ctx-seg--${e.group}" style="width:${Math.round((e.tokens / maxItem) * 100)}%"></span></span>
            <span class="ctx-row__val">${fmtTokens(e.tokens)}</span>
          </li>`,
        )
        .join('')}
    </ul>
  </section>`
}

function renderDiffView(sel) {
  const scopes = [
    ['turn', '本轮'],
    ['uncommitted', '未提交'],
    ['branch', '分支'],
  ]
  const files = diffFilesForScope(sel, ui.diffScope)
  const scopeNote =
    ui.diffScope === 'turn'
      ? `本轮改动 · ${sel.repo || '无绑定仓库'}`
      : ui.diffScope === 'uncommitted'
        ? `工作区未提交 · ${sel.repo || '无绑定仓库'}`
        : `当前分支对比 main · ${sel.repo || '无绑定仓库'}`

  const body =
    files.length === 0
      ? `<div class="run-tab__empty">${ui.diffScope === 'turn' ? '本轮暂无文件改动' : '该范围内暂无文件改动'}</div>`
      : `<ol class="run-diff">
          ${files
            .map((f) => {
              const open = ui.openDiffFile === f.path
              const fname = f.path.split('/').at(-1)
              const fdir = f.path.split('/').slice(0, -1).join('/')
              const hunkHtml = open
                ? `<div class="diff-hunk">
                    ${(f.hunks || [])
                      .map(
                        (hunk) => `<div class="diff-hunk__hdr">${esc(hunk.header)}</div>
                        ${hunk.lines
                          .map(
                            (l) => `<div class="diff-line diff-line--${l.type}">
                              <span class="diff-line__no">${l.oldNo ?? ''}</span>
                              <span class="diff-line__no">${l.newNo ?? ''}</span>
                              <span class="diff-line__mark">${l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                              <code>${esc(l.text)}</code>
                            </div>`,
                          )
                          .join('')}`,
                      )
                      .join('')}
                  </div>`
                : ''
              return `<li class="run-diff__item">
                <button type="button" class="diff-file run-diff__file" data-diff-file="${esc(f.path)}" aria-expanded="${open}">
                  ${icon('doc-text', 14)}
                  <span class="run-diff__name" title="${esc(f.path)}">${esc(fname)}</span>
                  <span class="run-diff__dir">${esc(fdir)}</span>
                  <span class="act-row__meta"><span class="act-add">+${f.add}</span> <span class="act-del">−${f.del}</span></span>
                  ${icon(open ? 'chevron-down' : 'chevron-right', 11, 'act-row__chevron')}
                </button>
                ${hunkHtml}
              </li>`
            })
            .join('')}
        </ol>`

  return `<div class="diff-scope">
    <div class="ui-seg ui-seg--small" role="tablist" aria-label="改动范围">
      ${scopes.map(([k, lbl]) => `<button type="button" class="ui-seg__item" data-diff-scope="${k}"${ui.diffScope === k ? ' data-selected' : ''}>${lbl}</button>`).join('')}
    </div>
    <span class="diff-scope__note">${esc(scopeNote)}</span>
  </div>
  ${body}`
}

function renderAuditView(sel) {
  const t0 = startedAt(sel)
  const triggerUser = cleanName(sel.originUser || '团队成员')
  const rows = [
    {
      at: t0,
      text: sel.hop > 1 ? `接力第 ${sel.hop} 跳 · 发起人 ${triggerUser}` : `${triggerUser} 触发运行`,
    },
    ...(sel.approvals || []).map((a) => ({
      at: a.createdAt || t0 + 10_000,
      key: `a-${a.id}`,
      text: `权限请求：${a.detail} · ${approvalStatusSummary(a)}`,
    })),
    ...(sel.questions || []).map((q) => ({
      at: q.createdAt || t0 + 12_000,
      key: `q-${q.id}`,
      text: `提问：${q.title} · ${questionStatusSummary(q)}`,
    })),
    ...(sel.appends || []).map((ap) => ({
      at: ap.at,
      key: `ap-${ap.id}`,
      text: `${cleanName(ap.author)} 打断并追加：${ap.body}`,
    })),
    ...(sel.stoppedBy
      ? [{ at: sel.stoppedAt || Date.now(), text: `${cleanName(sel.stoppedBy)} 停止了运行` }]
      : []),
  ].sort((a, b) => a.at - b.at)

  return `
    ${rows
      .map((r) =>
        r.key
          ? `<button type="button" class="run-audit run-audit--link" data-locate-step="${esc(r.key)}" title="在过程中查看">
              <span class="run-audit__time">${hms(r.at)}</span>
              <span class="run-audit__text">${esc(r.text)}</span>
            </button>`
          : `<div class="run-audit">
              <span class="run-audit__time">${hms(r.at)}</span>
              <span class="run-audit__text">${esc(r.text)}</span>
            </div>`,
      )
      .join('')}
    <div class="run-tab__empty">审批与提问记录永久保存；完整运行过程保留 30 天，过期后卡片只保留摘要。</div>
  `
}

const VIEWS = [
  ['process', '过程'],
  ['diff', '改动'],
  ['context', '上下文'],
  ['audit', '审批记录'],
]

function flashStep(root, stepKey) {
  const target = root.querySelector(`[data-step="${CSS.escape(stepKey)}"]`)
  if (!target) return
  target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  target.classList.remove('step-flash')
  void target.offsetWidth
  target.classList.add('step-flash')
  setTimeout(() => target.classList.remove('step-flash'), 1600)
}

/**
 * Renders the Run Detail drawer for `sel`; `ctx`:
 * { owner, owners, siblings, group, onClose, onChange, onFocusSibling, onBackToGroup, onToast }
 */
export function renderInspector(root, sel, ctx) {
  ensureInstanceCollections(sel)
  if (ui.lastId !== sel.id) {
    ui.lastId = sel.id
    ui.tab = 'process'
    ui.filter = 'all'
    ui.copyMenuOpen = false
    ui.approveMoreOpen = false
    ui.confirmStop = false
    ui.appendOpen = false
    ui.appendDraft = ''
    ui.dockOpen = false
    ui.diffScope = 'turn'
    ui.openDiffFile = null
    ui.ctxFilter = 'all'
  }

  const owner = ctx.owner || { rawName: '团队成员', name: '团队成员', isMe: false, machine: 'Build Node' }
  const rawOwnerName = owner.rawName || cleanName(owner.name || '团队成员')
  const isOwnerMe = Boolean(owner.isMe)
  const meOwner = (ctx.owners || []).find((o) => o.isMe)
  const meName = meOwner?.rawName || (isOwnerMe ? rawOwnerName : '陈工')
  const triggerRaw = cleanName(sel.originUser || rawOwnerName)

  const runStatus = runStatusOf(sel.status)
  const [label, tone] = RUN_STATUS[runStatus] || RUN_STATUS.running
  const live = LIVE_RUN_STATUSES.has(runStatus)
  const isPreStart = PRE_START_STATUSES.has(sel.status)
  const t0 = startedAt(sel)
  if (live || sel.status === 'queued') delete sel._endedAt
  const end = live || sel.status === 'queued' ? Date.now() : (sel._endedAt ??= t0 + (sel.realDurationMs || 0))

  const usageTokens = isPreStart
    ? 0
    : sel.realUsageTokens != null
      ? Number(sel.realUsageTokens)
      : Math.round((sel.ctxUsed || 0) * 1.18)

  const steps = buildSteps(sel, end)
  const bodyEl = root.querySelector('.run-tab__body')
  const scroll = bodyEl ? bodyEl.scrollTop : 0
  const pendingApproval = sel.status === 'approval' ? approvalCard(sel, owner, rawOwnerName, isOwnerMe) : ''
  const pendingQuestion =
    sel.status === 'question' || sel.status === 'workspace_confirm'
      ? questionCard(sel, rawOwnerName, isOwnerMe, meName)
      : ''
  const pendingHtml = pendingApproval || pendingQuestion

  const durationHtml =
    sel.status === 'forbidden' || sel.status === 'offline_wait'
      ? '—'
      : sel.status === 'queued'
        ? `<span class="run-tab__val" data-elapsed="${t0}" data-format="duration">${fmtDuration(Date.now() - t0)}</span>`
        : `<span class="run-tab__val"${live ? ` data-elapsed="${t0}" data-format="duration"` : ''}>${fmtDuration(end - t0)}</span>`

  const rangeText =
    sel.status === 'forbidden'
      ? '未启动'
      : sel.status === 'queued' || sel.status === 'offline_wait'
        ? `入队 ${hms(t0)} · 等待开始`
        : `${hms(t0)} – ${live ? '进行中' : hms(end)}`

  const usageText = isPreStart ? (sel.status === 'auth_expired' ? '0 tokens' : '—') : `${fmtTokens(usageTokens)} tokens`
  const diffCount = (sel.changedFiles || []).length

  root.innerHTML = `
    ${ctx.onBackToGroup && ctx.group ? `<button type="button" class="grp-insp__back" id="btn-back-group">← 返回 ${esc(ctx.group.name)}</button>` : ''}
    <div class="ui-toolbar run-tab__bar">
      <span class="bot-avatar" style="background:${avatarBg(sel.tint)}" aria-hidden="true">${esc(sel.botName.slice(0, 1))}</span>
      <div class="ui-toolbar__titles">
        <h2 class="ui-toolbar__title">${esc(sel.botName)}</h2>
        <span class="ui-toolbar__subtitle">${esc(triggerRaw)} 触发</span>
      </div>
      <span class="ui-tag ui-tag--${tone}">${esc(label)}</span>
      <div class="approval__more">
        <button type="button" class="ui-icon-btn" id="btn-copy-menu" title="复制过程" aria-label="复制过程" aria-expanded="${ui.copyMenuOpen}">${icon('copy', 16)}</button>
        ${
          ui.copyMenuOpen
            ? `<div class="menu-pop" role="menu">
                <button type="button" class="menu-pop__item" role="menuitem" data-copy-mode="text">复制纯文本</button>
                <button type="button" class="menu-pop__item" role="menuitem" data-copy-mode="markdown">复制 Markdown</button>
              </div>`
            : ''
        }
      </div>
      <button type="button" class="ui-icon-btn" title="电脑与会话" aria-label="电脑与会话" aria-pressed="${ui.more}" data-more>${icon('info', 16)}</button>
      <button type="button" class="ui-icon-btn" title="关闭" aria-label="关闭" id="insp-close">${icon('xmark', 16)}</button>
    </div>
    <div class="run-tab__head">
      <div class="run-tab__facts">
        <span class="run-tab__fact" title="模型">${icon('cpu', 14)}<span class="run-tab__val">${esc(sel.model || AGENT_NAME[sel.agentKind] || '默认')}</span></span>
        <span class="run-tab__fact" title="耗时">${icon('clock', 14)}${durationHtml}</span>
        <span class="run-tab__fact" title="开始 – 结束">${icon('calendar', 14)}<span class="run-tab__val run-tab__mono">${esc(rangeText)}</span></span>
        <span class="run-tab__fact" title="用量">${icon('chart-bar', 14)}<span class="run-tab__val">${esc(usageText)}</span></span>
      </div>
      ${
        ui.more
          ? `<div class="ui-group">
              <div class="ui-group__row"><span>电脑</span><span class="run-tab__val run-tab__mono">${esc(owner.machine || '—')}</span></div>
              <div class="ui-group__row"><span>Bot 主人</span><span class="run-tab__val">${esc(owner.name || rawOwnerName)}</span></div>
              <div class="ui-group__row"><span>会话</span><span class="run-tab__val run-tab__mono">${esc(sel.runId || sel.id)} <button type="button" class="run-tab__copy" data-copy-text="${esc(sel.runId || sel.id)}" data-copy-label="已复制会话 ID" title="复制会话 ID">${icon('copy', 11)}</button></span></div>
              <div class="ui-group__row"><span>群聊</span><span class="run-tab__val">${esc(sel.groupName)} › ${esc(sel.taskTitle)}</span></div>
              <div class="ui-group__row"><span>仓库</span><span class="run-tab__val run-tab__mono">${esc(sel.repo || '—')}</span></div>
              <div class="ui-group__row"><span>Agent</span><span class="run-tab__val run-tab__mono">${esc(sel.cli)}${sel.cliOutdated ? ' · 待升级' : ''}</span></div>
            </div>`
          : ''
      }
      ${
        (ctx.siblings || []).length > 1
          ? `<div class="ui-group run-siblings" aria-label="同一 Bot 的其他运行">
              ${ctx.siblings
                .map((sib) => {
                  const [sLbl, sTone] = RUN_STATUS[runStatusOf(sib.status)] || RUN_STATUS.running
                  return `<button type="button" class="ui-group__row ui-group__row--button" data-sib-id="${esc(sib.id)}" aria-current="${sib.id === sel.id}">
                    <span class="run-siblings__name">${esc(sib.groupName)} › ${esc(sib.taskTitle)}</span>
                    <span class="ui-tag ui-tag--${sTone}">${esc(sLbl)}</span>
                  </button>`
                })
                .join('')}
            </div>`
          : ''
      }
      ${issueBanner(sel, rawOwnerName)}
      ${interruptBlock(sel)}
      ${runActionsBar(sel, runStatus, triggerRaw, isOwnerMe, meName)}
      <div class="ui-seg ui-seg--small" role="tablist">
        ${VIEWS.map(([v, l]) => `<button type="button" role="tab" class="ui-seg__item" data-view="${v}" aria-selected="${ui.tab === v}"${ui.tab === v ? ' data-selected' : ''}>${l}${v === 'diff' && diffCount > 0 ? ` ${diffCount}` : ''}</button>`).join('')}
      </div>
    </div>
    ${ui.tab === 'process' ? runPlan(sel, live) : ''}
    <div class="run-tab__body">
      <div class="run-tab__column">
        ${
          ui.tab === 'process'
            ? `${pendingHtml ? `<section class="run-pending" aria-label="待处理">${pendingHtml}</section>` : ''}${processList(sel, steps, live)}`
            : ui.tab === 'context'
              ? renderContextView(sel, live)
              : ui.tab === 'diff'
                ? renderDiffView(sel)
                : renderAuditView(sel)
        }
      </div>
    </div>
    ${activityDock(sel)}`

  const newBody = root.querySelector('.run-tab__body')
  if (newBody) newBody.scrollTop = scroll
  wireInspector(root, sel, ctx, steps, { rawOwnerName, isOwnerMe, meName })
}

function wireInspector(root, sel, ctx, steps, meta) {
  const { rawOwnerName, isOwnerMe, meName } = meta
  const rerender = () => renderInspector(root, sel, ctx)

  const advanceTodo = () => {
    const active = (sel.todos || []).find((x) => x.st === 1)
    if (active) {
      active.st = 2
      const next = sel.todos.find((x) => x.st === 0)
      if (next) next.st = 1
    }
  }

  const applyApproval = (decision, mode = 'once') => {
    if (ui.busy[sel.id]) return
    const pending = (sel.approvals || []).find((a) => a.status === 'pending')
    if (!pending) return
    ui.busy[sel.id] = true
    const undoSnap = cloneInstanceUndo(sel)
    pending.status = decision
    pending.mode = decision === 'approved' ? mode : null
    pending.decidedAt = Date.now()
    pending.decidedByName = rawOwnerName
    ui.approveMoreOpen = false

    if (decision === 'approved') {
      if (mode === 'full-access') sel.fullAccess = true
      sel.status = 'typing'
      sel.step =
        mode === 'session'
          ? 'bash · 已批准（本次会话不再问），继续执行…'
          : mode === 'always'
            ? 'bash · 已批准并保存允许规则，继续执行…'
            : mode === 'full-access'
              ? 'bash · 本次运行免审批，继续执行…'
              : 'bash · 审批通过，继续执行脚本…'
      sel.celebrateUntil = performance.now() / 1000 + 1.4
      advanceTodo()
    } else {
      sel.status = 'thinking'
      sel.step = 'think · 命令已拒绝，正在换个方式继续'
    }

    ui.busy[sel.id] = false
    ctx.onChange?.()
    const actionLabel = decision === 'approved' ? '批准' : '拒绝'
    ctx.onToast?.(`已${actionLabel}权限请求`, {
      tone: decision === 'approved' ? 'ok' : 'info',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  }

  const submitAnswer = () => {
    if (ui.busy[sel.id]) return
    const pending = (sel.questions || []).find((q) => q.status === 'pending')
    if (!pending) return
    const picked = ui.pick[sel.id]
    const otherText = (ui.otherDraft[sel.id] || '').trim()
    if (picked === undefined && !otherText) return

    ui.busy[sel.id] = true
    const undoSnap = cloneInstanceUndo(sel)
    const choices = picked !== undefined ? [picked] : []
    pending.status = 'answered'
    pending.answeredAt = Date.now()
    pending.answeredByName = isOwnerMe ? rawOwnerName : ui.actAsOwner[sel.id] ? rawOwnerName : meName
    pending.answer = { choices, text: otherText || null }

    const chosenLabel = answerSummaryText(pending)
    sel.status = 'typing'
    sel.step = pending.confirm ? 'read · 工作区已确认，开始读取代码' : `edit · 已采纳「${chosenLabel}」`
    sel.celebrateUntil = performance.now() / 1000 + 1.4
    advanceTodo()
    delete ui.pick[sel.id]
    delete ui.otherDraft[sel.id]
    ui.busy[sel.id] = false
    ctx.onChange?.()
    ctx.onToast?.(pending.confirm ? '已确认工作区，Bot 开始运行' : '已提交回答，Bot 继续执行', {
      tone: 'ok',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  }

  const executeStopRun = () => {
    const undoSnap = cloneInstanceUndo(sel)
    const now = Date.now()
    for (const a of sel.approvals || []) {
      if (a.status === 'pending') {
        a.status = 'void'
        a.voidReason = 'stopped'
        a.decidedAt = now
      }
    }
    for (const q of sel.questions || []) {
      if (q.status === 'pending') {
        q.status = 'void'
        q.voidReason = 'stopped'
        q.answeredAt = now
      }
    }
    sel.status = 'stopped'
    sel.stoppedBy = meName
    sel.stoppedAt = now
    sel._endedAt = now
    sel.interrupt = (sel.filesChanged || 0) > 0 ? 'pending' : null
    sel.step = `${meName} 停止了运行`
    ui.confirmStop = false
    ui.appendOpen = false
    ctx.onChange?.()
    ctx.onToast?.(`已停止 ${sel.botName} 的当前运行`, {
      tone: 'info',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  }

  // Breadcrumb & Toolbar
  root.querySelector('#btn-back-group')?.addEventListener('click', () => {
    if (ctx.group) ctx.onBackToGroup?.(ctx.group.id)
  })
  root.querySelector('#insp-close')?.addEventListener('click', () => ctx.onClose?.())
  root.querySelector('[data-more]')?.addEventListener('click', () => {
    ui.more = !ui.more
    rerender()
  })

  // Copy dropdown menu
  root.querySelector('#btn-copy-menu')?.addEventListener('click', (e) => {
    e.stopPropagation()
    ui.copyMenuOpen = !ui.copyMenuOpen
    ui.approveMoreOpen = false
    rerender()
  })
  root.querySelectorAll('[data-copy-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      const md = b.dataset.copyMode === 'markdown'
      ui.copyMenuOpen = false
      const text = serializeProcess(sel, steps, md)
      copyText(text, md ? '已复制运行过程（Markdown）' : '已复制运行过程（纯文本）', ctx)
      rerender()
    }),
  )
  root.querySelectorAll('[data-copy-text]').forEach((b) =>
    b.addEventListener('click', () => copyText(b.dataset.copyText, b.dataset.copyLabel || '已复制', ctx)),
  )

  // Tabs, filters, folds
  root.querySelectorAll('[data-view]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.tab = b.dataset.view
      ui.copyMenuOpen = false
      ui.approveMoreOpen = false
      rerender()
    }),
  )
  root.querySelectorAll('[data-filter]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.filter = b.dataset.filter
      rerender()
    }),
  )
  root.querySelectorAll('[data-fold]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = `${sel.id}:${b.dataset.fold}`
      ui.open[k] = b.getAttribute('aria-expanded') !== 'true'
      rerender()
    }),
  )

  // Edit file in 过程 -> jump to 改动 tab & expand inline diff
  root.querySelectorAll('[data-open-diff]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      const filePath = b.dataset.openDiff
      ui.tab = 'diff'
      ui.diffScope = 'turn'
      ui.openDiffFile = filePath
      rerender()
      const el = root.querySelector(`[data-diff-file="${CSS.escape(filePath)}"]`)
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el.classList.add('step-flash')
        setTimeout(() => el.classList.remove('step-flash'), 1600)
      }
    }),
  )

  // Approval interactions + owner perspective toggle
  root.querySelector('#btn-act-as-owner')?.addEventListener('click', () => {
    ui.actAsOwner[sel.id] = true
    ctx.onToast?.(`已切换为 ${rawOwnerName} 演示视角（可体验审批与提问操作）`, { tone: 'info' })
    rerender()
  })
  root.querySelector('#btn-exit-act-as')?.addEventListener('click', () => {
    delete ui.actAsOwner[sel.id]
    ui.approveMoreOpen = false
    ctx.onToast?.('已切回我的视角', { tone: 'info' })
    rerender()
  })
  root.querySelector('#btn-approval-policy')?.addEventListener('click', () => {
    ctx.onToast?.(`可在「Bot 设置 › 权限与审批」中调整 ${sel.botName} 的审批策略`, { tone: 'info' })
  })
  root.querySelector('#btn-approve')?.addEventListener('click', () => applyApproval('approved', 'once'))
  root.querySelector('#btn-reject')?.addEventListener('click', () => applyApproval('rejected'))
  root.querySelector('#btn-approve-more')?.addEventListener('click', (e) => {
    e.stopPropagation()
    ui.approveMoreOpen = !ui.approveMoreOpen
    ui.copyMenuOpen = false
    rerender()
  })
  root.querySelectorAll('[data-approve-mode]').forEach((b) =>
    b.addEventListener('click', () => applyApproval('approved', b.dataset.approveMode)),
  )

  // Question interactions (option toggle + live 「其他」 input without losing focus)
  root.querySelectorAll('[data-answer-opt]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.pick[sel.id] = Number(b.dataset.answerOpt)
      ui.otherDraft[sel.id] = ''
      rerender()
    }),
  )
  const otherInput = root.querySelector('#question-other-input')
  if (otherInput) {
    otherInput.addEventListener('input', () => {
      const val = otherInput.value
      ui.otherDraft[sel.id] = val
      if (val.trim()) {
        delete ui.pick[sel.id]
        root.querySelectorAll('[data-answer-opt]').forEach((btn) => {
          btn.classList.remove('question__opt--on')
          btn.setAttribute('aria-pressed', 'false')
          const mark = btn.querySelector('.question__mark')
          if (mark) mark.innerHTML = ''
        })
      }
      const submitBtn = root.querySelector('#btn-answer, #btn-confirm-ws')
      if (submitBtn) submitBtn.disabled = !(ui.pick[sel.id] !== undefined || val.trim().length > 0)
    })
  }
  root.querySelector('#btn-answer')?.addEventListener('click', submitAnswer)
  root.querySelector('#btn-confirm-ws')?.addEventListener('click', submitAnswer)

  // Resolved question expand/collapse & jump to 审批记录
  root.querySelectorAll('[data-toggle-q]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = `${sel.id}:${b.dataset.toggleQ}`
      ui.qOpen[k] = !ui.qOpen[k]
      rerender()
    }),
  )
  root.querySelectorAll('[data-go-audit]').forEach((b) =>
    b.addEventListener('click', () => {
      const targetKey = b.dataset.goAudit
      ui.tab = 'audit'
      rerender()
      const row = targetKey && root.querySelector(`[data-locate-step="${CSS.escape(targetKey)}"]`)
      if (row) {
        row.scrollIntoView({ block: 'center', behavior: 'smooth' })
        row.classList.add('step-flash')
        setTimeout(() => row.classList.remove('step-flash'), 1600)
      }
    }),
  )

  // Audit locate -> switch to 过程 & flash step
  root.querySelectorAll('[data-locate-step]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = b.dataset.locateStep
      ui.tab = 'process'
      ui.filter = 'all'
      rerender()
      flashStep(root, key)
    }),
  )

  // AuthErrorActions & Retry
  root.querySelector('#btn-auth-login')?.addEventListener('click', () => {
    ui.authLoggedIn[sel.id] = true
    ctx.onToast?.(`已完成 ${AGENT_NAME[sel.agentKind] || 'Agent'} 登录授权（演示），可点击「立即重新运行」`, {
      tone: 'ok',
    })
    rerender()
  })
  root.querySelector('#btn-auth-apikey')?.addEventListener('click', () => {
    ctx.onToast?.(`请在「电脑设置 › Agent 供应商」中配置 ${AGENT_NAME[sel.agentKind] || 'Agent'} 的 API Key`, {
      tone: 'info',
    })
  })
  const rerunFromIssue = (stepText) => {
    const undoSnap = cloneInstanceUndo(sel)
    sel.status = 'typing'
    sel.step = stepText
    sel.stoppedBy = null
    sel.stoppedAt = null
    sel.interrupt = null
    if (!sel.ctxUsed) {
      sel.ctxUsed = 12000
      sel.ctx = Math.round((12000 / Math.max(1, sel.ctxSize || 200_000)) * 100)
    }
    if (!sel.realUsageTokens) sel.realUsageTokens = 14200
    sel._startedAt = Date.now() - 2000
    delete sel._endedAt
    sel.celebrateUntil = performance.now() / 1000 + 1.4
    ctx.onChange?.()
    ctx.onToast?.('已重新运行，Bot 恢复执行', {
      tone: 'ok',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  }
  root.querySelector('#btn-auth-rerun')?.addEventListener('click', () => rerunFromIssue('read · 鉴权恢复，已重新开始运行…'))
  root.querySelector('#btn-reauth')?.addEventListener('click', () => rerunFromIssue('bash · 已重新运行，继续执行…'))
  root.querySelector('#btn-resolve-conflict')?.addEventListener('click', () => rerunFromIssue('bash · 已重新运行，合并后运行验证'))

  // RunActions: Append & Stop
  root.querySelector('#btn-toggle-append')?.addEventListener('click', () => {
    ui.appendOpen = !ui.appendOpen
    ui.confirmStop = false
    rerender()
    if (ui.appendOpen) root.querySelector('#input-append')?.focus()
  })
  root.querySelector('#btn-cancel-append')?.addEventListener('click', () => {
    ui.appendOpen = false
    ui.appendDraft = ''
    rerender()
  })
  const appendInput = root.querySelector('#input-append')
  if (appendInput) {
    appendInput.addEventListener('input', () => {
      ui.appendDraft = appendInput.value
      const sendBtn = root.querySelector('#btn-send-append')
      if (sendBtn) sendBtn.disabled = !appendInput.value.trim()
    })
  }
  root.querySelector('#form-append')?.addEventListener('submit', (e) => {
    e.preventDefault()
    const text = (ui.appendDraft || '').trim()
    if (!text) return
    const undoSnap = cloneInstanceUndo(sel)
    sel.appends.push({ id: `${Date.now()}`, author: meName, body: text, at: Date.now() })
    sel.status = 'typing'
    sel.step = `think · 收到 ${meName} 的追加指令，重新规划中…`
    ui.appendOpen = false
    ui.appendDraft = ''
    ctx.onChange?.()
    ctx.onToast?.('已打断并追加指令到当前运行', {
      tone: 'ok',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  })
  root.querySelector('#btn-stop-run')?.addEventListener('click', (e) => {
    const needConfirm = e.currentTarget.dataset.needConfirm === 'true'
    if (needConfirm) {
      ui.confirmStop = !ui.confirmStop
      ui.appendOpen = false
      rerender()
    } else {
      executeStopRun()
    }
  })
  root.querySelector('#btn-cancel-stop')?.addEventListener('click', () => {
    ui.confirmStop = false
    rerender()
  })
  root.querySelector('#btn-confirm-stop')?.addEventListener('click', executeStopRun)

  // InterruptBlock: Keep / Discard
  root.querySelector('#btn-keep-changes')?.addEventListener('click', () => {
    const undoSnap = cloneInstanceUndo(sel)
    sel.interrupt = 'kept'
    ctx.onChange?.()
    ctx.onToast?.('已保留本轮改动在工作区', {
      tone: 'ok',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  })
  root.querySelector('#btn-discard-changes')?.addEventListener('click', () => {
    const undoSnap = cloneInstanceUndo(sel)
    sel.interrupt = 'discarded'
    sel.filesChanged = 0
    sel.changedFiles = []
    ctx.onChange?.()
    ctx.onToast?.('已丢弃本轮未提交改动', {
      tone: 'info',
      undoLabel: '撤销',
      onUndo: () => {
        restoreInstanceUndo(sel, undoSnap)
        ctx.onChange?.()
      },
    })
  })

  // ContextWindow filter
  root.querySelectorAll('[data-ctx-filter]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.ctxFilter = b.dataset.ctxFilter
      rerender()
    }),
  )

  // DiffPane scope & inline unified diff toggle
  root.querySelectorAll('[data-diff-scope]').forEach((b) =>
    b.addEventListener('click', () => {
      ui.diffScope = b.dataset.diffScope
      ui.openDiffFile = null
      rerender()
    }),
  )
  root.querySelectorAll('[data-diff-file]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = b.dataset.diffFile
      ui.openDiffFile = ui.openDiffFile === p ? null : p
      rerender()
    }),
  )

  // ActivityDock locate & expand toggle
  root.querySelector('#btn-dock-toggle')?.addEventListener('click', () => {
    ui.dockOpen = !ui.dockOpen
    rerender()
  })
  root.querySelectorAll('[data-dock-locate]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = b.dataset.dockLocate
      ui.tab = 'process'
      ui.filter = 'all'
      ui.open[`${sel.id}:${key}`] = true
      rerender()
      flashStep(root, key)
    }),
  )

  // Siblings switch
  root.querySelectorAll('[data-sib-id]').forEach((b) =>
    b.addEventListener('click', () => ctx.onFocusSibling?.(b.dataset.sibId)),
  )
}

/**
 * Renders the Group Workshop Overview drawer for `grp`; `ctx`:
 * { instances, owners, onClose, onSelectInstance, onFocusGroup, onDispatchToGroup, onToast }
 */
export function renderGroupInspector(root, grp, ctx) {
  if (!grp) return
  const ownersById = {}
  for (const o of ctx.owners || []) ownersById[o.id] = o
  const grpInsts = (ctx.instances || []).filter((x) => x.groupId === grp.id)
  const syncLabel = grp.syncMode === 'force' ? '强制同步' : '分区模式'
  const protectLabel = grp.protectBase === false ? '未开启' : '已开启（保护基准分支）'
  const repoDisplay =
    grp.extraRepoCount > 0 ? `${grp.repo} (+${grp.extraRepoCount} 附加仓库)` : grp.repo || '无绑定仓库 (纯对话群)'

  root.innerHTML = `
    <div class="ui-toolbar run-tab__bar">
      <span class="bot-avatar" style="background:var(--accent-fill, #0071e3)" aria-hidden="true">${icon('layers', 14)}</span>
      <div class="ui-toolbar__titles">
        <h2 class="ui-toolbar__title">${esc(grp.name)}</h2>
        <span class="ui-toolbar__subtitle">${esc(grp.section || '默认分区')} · 群聊工坊概览</span>
      </div>
      <span class="ui-tag ui-tag--${grp.syncMode === 'force' ? 'orange' : 'blue'}">${esc(syncLabel)}</span>
      <button type="button" class="ui-icon-btn" title="关闭" aria-label="关闭" id="insp-close">${icon('xmark', 16)}</button>
    </div>
    <div class="run-tab__head">
      <div class="ui-group grp-insp__meta">
        <div class="ui-group__row"><span>所属分区</span><span class="run-tab__val">${esc(grp.section || '默认分区')}</span></div>
        <div class="ui-group__row"><span>代码仓库</span><span class="run-tab__val run-tab__mono" title="${esc(repoDisplay)}">${esc(repoDisplay)}</span></div>
        <div class="ui-group__row"><span>同步模式</span><span class="run-tab__val">${esc(syncLabel)}</span></div>
        <div class="ui-group__row"><span>保护分支</span><span class="run-tab__val">${esc(protectLabel)}</span></div>
        <div class="ui-group__row"><span>近 7 天运行</span><span class="run-tab__val run-tab__mono">${Number(grp.runs7d || 0)} 次${grp.memberCount ? ` · ${grp.memberCount} 名成员` : ''}</span></div>
      </div>
      <div class="run-actions__bar">
        <button type="button" class="ui-btn ui-btn--small" id="btn-grp-focus">${icon('pin', 13)}定位此工坊</button>
        <button type="button" class="ui-btn ui-btn--primary ui-btn--small" id="btn-grp-dispatch">${icon('bolt', 13)}向此群派活</button>
      </div>
    </div>
    <div class="run-tab__body">
      <div class="run-tab__column grp-insp__runs">
        <div class="run-ctx__head">
          <span>活跃话题与运行</span>
          <span class="run-tab__mono">${grpInsts.length} 个工位</span>
        </div>
        ${
          grpInsts.length === 0
            ? '<div class="run-tab__empty">该群聊工坊当前暂无活跃运行，点击上方「向此群派活」即可从休闲区调派 Bot。</div>'
            : `<div class="ui-group">
                ${grpInsts
                  .map((inst) => {
                    const rs = runStatusOf(inst.status)
                    const [sLbl, sTone] = RUN_STATUS[rs] || RUN_STATUS.running
                    const owner = ownersById[inst.ownerId]
                    const ownerRaw = owner?.rawName || cleanName(owner?.name || '')
                    return `<button type="button" class="ui-group__row ui-group__row--button" data-grp-inst-id="${esc(inst.id)}">
                      <span class="bot-avatar" style="width:20px;height:20px;font-size:10px;background:${avatarBg(inst.tint)}" aria-hidden="true">${esc(inst.botName.slice(0, 1))}</span>
                      <span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
                        <span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(inst.taskTitle)}</span>
                        <span style="font-size:11px;color:var(--label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(inst.botName)}${ownerRaw ? ` · 主人 ${esc(ownerRaw)}` : ''}</span>
                      </span>
                      <span class="ui-tag ui-tag--${sTone}">${esc(sLbl)}</span>
                    </button>`
                  })
                  .join('')}
              </div>`
        }
      </div>
    </div>`

  root.querySelector('#insp-close')?.addEventListener('click', () => ctx.onClose?.())
  root.querySelector('#btn-grp-focus')?.addEventListener('click', () => ctx.onFocusGroup?.(grp))
  root.querySelector('#btn-grp-dispatch')?.addEventListener('click', () => {
    ctx.onDispatchToGroup?.(grp)
    ctx.onToast?.(`已向 ${grp.name} 派遣一名休闲区 Bot`, { tone: 'ok' })
  })
  root.querySelectorAll('[data-grp-inst-id]').forEach((b) =>
    b.addEventListener('click', () => ctx.onSelectInstance?.(b.dataset.grpInstId)),
  )
}

// Live clocks (耗时, 正在处理, countdowns, and SVG CountdownRing arc) tick smoothly every second without rebuilding the drawer.
setInterval(() => {
  const now = Date.now()
  document.querySelectorAll('#inspector [data-elapsed]').forEach((el) => {
    const ms = now - Number(el.dataset.elapsed)
    el.textContent = el.dataset.format === 'worked' ? fmtWorked(ms) : fmtDuration(ms)
  })
  document.querySelectorAll('#inspector [data-countdown]').forEach((el) => {
    el.textContent = fmtDuration(Math.max(0, Number(el.dataset.countdown) - now))
  })
  document.querySelectorAll('#inspector [data-countdown-ring]').forEach((arc) => {
    const left = Math.max(0, Number(arc.dataset.countdownRing) - now)
    const total = Math.max(1, Number(arc.dataset.total || 300_000))
    const p = Math.min(1, left / total)
    arc.setAttribute('stroke-dasharray', `${(p * RING_CIRCUM).toFixed(2)} ${RING_CIRCUM.toFixed(2)}`)
    const wrap = arc.closest('.approval__countdown')
    if (wrap) wrap.classList.toggle('countdown-ring--urgent', left <= 30_000)
  })
}, 1000)
