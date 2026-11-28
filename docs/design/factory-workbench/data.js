import { getLoungeLayout } from './animations.js?v=c3'

/**
 * Gonggong 3D Factory Workbench — Real Production Data Loader, Infinite Group Layout & Living Lounge State
 */

export const LOUNGE_MAX_SEATS = 12
export const LOUNGE_ORIGIN = [-8.6, 2.0]
export const LOUNGE_LAYOUT = getLoungeLayout(LOUNGE_ORIGIN)
export const LOUNGE_BOUNDS = LOUNGE_LAYOUT.bounds
export const LOUNGE_DOOR_POS = LOUNGE_LAYOUT.doorPos
export const HIDDEN_SPAWN_POS = LOUNGE_LAYOUT.hiddenSpawnPos
export const LOUNGE_SEATS = LOUNGE_LAYOUT.seats

export const EDGE_STATUS_META = {
  typing: { label: '编码中', short: '编码', tone: 'running', isAlert: false, action: 'typing' },
  running: { label: '执行中', short: '执行', tone: 'running', isAlert: false, action: 'typing' },
  thinking: { label: '思考中', short: '思考', tone: 'thinking', isAlert: false, action: 'thinking' },
  queued: { label: '排队中', short: '排队', tone: 'queued', isAlert: false, action: 'thinking' },
  offline_wait: { label: '等待上线', short: '离线', tone: 'queued', isAlert: false, action: 'thinking' },
  reading: { label: '查阅中', short: '查阅', tone: 'running', isAlert: false, action: 'reading' },
  subagent_swarm: { label: '子代理协同', short: '子代理', tone: 'running', isAlert: false, action: 'subagent_swarm' },
  approval: { label: '待审批', short: '待审', tone: 'approval', isAlert: true, action: 'approval_raise' },
  question: { label: '待回答', short: '提问', tone: 'approval', isAlert: true, action: 'question_ask' },
  workspace_confirm: { label: '确认工作区', short: '工作区', tone: 'approval', isAlert: true, action: 'workspace_confirm' },
  auth_expired: { label: '登录过期', short: '鉴权', tone: 'error', isAlert: true, action: 'auth_expired' },
  rate_limit: { label: '限流 429', short: '限流', tone: 'error', isAlert: true, action: 'error_spark' },
  force_conflict: { label: '同步冲突', short: '冲突', tone: 'error', isAlert: true, action: 'error_spark' },
  forbidden: { label: '无触发权限', short: '受限', tone: 'error', isAlert: true, action: 'error_spark' },
  error: { label: '运行异常', short: '异常', tone: 'error', isAlert: true, action: 'error_spark' },
  stopped: { label: '已停止', short: '已停', tone: 'queued', isAlert: false, action: 'thinking' },
  done: { label: '已完成', short: '完成', tone: 'done', isAlert: false, action: 'celebrate_done' },
}

const PRE_START_STATUSES = new Set(['auth_expired', 'forbidden', 'queued', 'offline_wait'])

const OWNER_RING_PALETTE = [
  { ring: [1.55, 0.98, 0.12], hex: '#d97706' },
  { ring: [0.12, 1.25, 0.92], hex: '#0d9488' },
  { ring: [0.35, 0.68, 1.65], hex: '#2563eb' },
  { ring: [0.85, 0.52, 1.55], hex: '#7c3aed' },
  { ring: [1.45, 0.42, 0.62], hex: '#db2777' },
  { ring: [0.32, 1.32, 0.48], hex: '#16a34a' },
  { ring: [1.35, 0.65, 0.25], hex: '#ea580c' },
  { ring: [0.22, 0.95, 1.45], hex: '#0284c7' },
]

const AGENT_TINTS = {
  claude: '#d97757',
  'claude-code': '#d97757',
  codex: '#3b66d4',
  antigravity: '#2f857a',
  gemini: '#2a9d8f',
  codebuddy: '#7c5cbf',
  pi: '#c87d32',
}

const EXTRA_GROUP_POOL = [
  { name: '插件与 Skill 市场', section: '生态 › 市场', repo: 'gonggong/skills-hub:main', syncMode: 'partition', taskTitle: 'Skill 签名校验流水线与发布门禁', step: 'edit_file · src/skills/verify.ts' },
  { name: '团队密钥管理二期', section: '安全 › 凭据', repo: 'gonggong/vault:main', syncMode: 'partition', taskTitle: 'KMS 轮转告警钩子与审计日志', step: 'run_command · pnpm --filter @gonggong/server test' },
  { name: '幻灯片产物容器', section: '研发 › 产物', repo: 'gonggong/slides-runtime:main', syncMode: 'partition', taskTitle: 'PDF 矢量导出清晰度与字体子集化', step: 'read_file · src/export/pdf-renderer.ts' },
  { name: '双机编译加速', section: '研发 › 基建', repo: 'gonggong/peer-build:main', syncMode: 'force', taskTitle: 'Peer Mac 增量缓存同步脚本', step: 'run_command · scripts/peer.sh cargo test' },
  { name: '桌面端自动升级', section: '研发 › 客户端', repo: 'gonggong/desktop:main', syncMode: 'partition', taskTitle: 'macOS 公证签名与差分回滚校验', step: 'think · 排查差分包回滚路径' },
  { name: '每日 UX 走查', section: '设计 › 体验', repo: 'fe-component-lib:main', syncMode: 'partition', taskTitle: '弹窗圆角与 Pane 毛玻璃阴影审计', step: 'edit_file · packages/ui/src/primitives/Dialog.tsx' },
  { name: '安全合规审计', section: '安全 › 合规', repo: 'gonggong/audit-log:main', syncMode: 'force', taskTitle: '高危执行命令白名单拦截规则', step: 'run_command · pnpm check' },
  { name: '实时协作白板', section: '研发 › 协作', repo: 'gonggong/canvas-crdt:main', syncMode: 'partition', taskTitle: 'CRDT 多人光标同步延迟优化', step: 'edit_file · packages/crdt/src/cursor.ts' },
]

// Strictly repo-scoped file catalogs & unified diff hunks — zero cross-repo file contamination!
const REPO_CATALOGS = {
  settlement: {
    searches: ['v4MallFilter', 'userMatchConfig', 'validateCashbackForm', 'memberTierCardCount'],
    commands: [
      { cmd: 'pytest tests/settlement/test_cashback_form.py -q', out: '✓ 18 passed in 1.42s\nAll cashback validation rules verified.' },
      { cmd: 'python3 scripts/verify_form_rules.py --dry-run', out: 'Checked 14 form fields · 0 ordering conflicts' },
      { cmd: 'pnpm --filter acme-settlement-server test', out: '✓ 34 passed (2.1s)\nTest Files  4 passed (4)' },
    ],
    readFiles: [
      'src/services/settlement/v4MallProductStat.ts',
      'src/services/settlement/cashbackFormValidator.ts',
      'src/services/coupon/userMatchConfig.ts',
      'src/repositories/memberTierCardRepo.ts',
    ],
    files: [
      {
        path: 'src/services/settlement/v4MallProductStat.ts',
        add: 19,
        del: 6,
        hunks: [
          {
            header: '@@ -84,9 +84,14 @@ export async function countMallCardProducts(mallId: string, filter: V4Filter)',
            lines: [
              { type: 'ctx', oldNo: 84, newNo: 84, text: '  const baseWhere = buildMallVisibilityClause(mallId)' },
              { type: 'del', oldNo: 85, newNo: null, text: '  const cardCount = await repo.countActiveSkus(mallId)' },
              { type: 'del', oldNo: 86, newNo: null, text: '  const list = await repo.queryV4Products(baseWhere, filter)' },
              { type: 'add', oldNo: null, newNo: 85, text: '  const unifiedWhere = mergeV4Filter(baseWhere, filter, { excludeSoldOut: true })' },
              { type: 'add', oldNo: null, newNo: 86, text: '  const [cardCount, list] = await Promise.all([' },
              { type: 'add', oldNo: null, newNo: 87, text: '    repo.countV4Products(unifiedWhere),' },
              { type: 'add', oldNo: null, newNo: 88, text: '    repo.queryV4Products(unifiedWhere, filter.paging),' },
              { type: 'add', oldNo: null, newNo: 89, text: '  ])' },
              { type: 'ctx', oldNo: 87, newNo: 90, text: '  return { cardCount, items: list }' },
            ],
          },
        ],
      },
      {
        path: 'src/services/settlement/cashbackFormValidator.ts',
        add: 28,
        del: 9,
        hunks: [
          {
            header: '@@ -42,8 +42,15 @@ export function validateCashbackForm(payload: CashbackFormInput): FieldError[]',
            lines: [
              { type: 'ctx', oldNo: 42, newNo: 42, text: '  const errors: FieldError[] = []' },
              { type: 'del', oldNo: 43, newNo: null, text: '  if (payload.thresholdAmount <= 0) throw new BadRequestError("满返门槛必须大于 0")' },
              { type: 'add', oldNo: null, newNo: 43, text: '  for (const rule of ORDERED_CASHBACK_RULES) {' },
              { type: 'add', oldNo: null, newNo: 44, text: '    const msg = rule.check(payload)' },
              { type: 'add', oldNo: null, newNo: 45, text: '    if (msg) errors.push({ field: rule.field, code: rule.code, message: msg })' },
              { type: 'add', oldNo: null, newNo: 46, text: '  }' },
              { type: 'ctx', oldNo: 44, newNo: 47, text: '  return errors' },
            ],
          },
        ],
      },
      {
        path: 'tests/settlement/cashbackFormValidator.test.ts',
        add: 34,
        del: 2,
        hunks: [
          {
            header: '@@ -18,5 +18,12 @@ describe("validateCashbackForm", () => {',
            lines: [
              { type: 'ctx', oldNo: 18, newNo: 18, text: '  it("returns field errors in exact form display order", () => {' },
              { type: 'add', oldNo: null, newNo: 19, text: '    const errs = validateCashbackForm({ title: "", thresholdAmount: 0, rewardRate: 1.5 })' },
              { type: 'add', oldNo: null, newNo: 20, text: '    expect(errs.map((e) => e.field)).toEqual(["title", "thresholdAmount", "rewardRate"])' },
              { type: 'add', oldNo: null, newNo: 21, text: '    expect(errs[0].message).toContain("活动标题")' },
              { type: 'ctx', oldNo: 19, newNo: 22, text: '  })' },
            ],
          },
        ],
      },
      {
        path: 'src/services/coupon/userMatchConfig.ts',
        add: 15,
        del: 5,
        hunks: [
          {
            header: '@@ -112,7 +112,11 @@ export function matchesUserBadges(user: MemberProfile, cfg: UserMatchConfig)',
            lines: [
              { type: 'ctx', oldNo: 112, newNo: 112, text: '  const required = cfg.badgeIds ?? []' },
              { type: 'del', oldNo: 113, newNo: null, text: '  return required.some((id) => user.badges.includes(id))' },
              { type: 'add', oldNo: null, newNo: 113, text: '  const userSet = new Set(user.activeBadges.map((b) => b.id))' },
              { type: 'add', oldNo: null, newNo: 114, text: '  return cfg.matchMode === "ALL"' },
              { type: 'add', oldNo: null, newNo: 115, text: '    ? required.every((id) => userSet.has(id))' },
              { type: 'add', oldNo: null, newNo: 116, text: '    : required.some((id) => userSet.has(id))' },
            ],
          },
        ],
      },
      {
        path: 'src/repositories/memberTierCardRepo.ts',
        add: 11,
        del: 3,
        hunks: [
          {
            header: '@@ -63,6 +63,9 @@ export async function countV4Products(where: SqlCondition)',
            lines: [
              { type: 'ctx', oldNo: 63, newNo: 63, text: '  return db.select({ total: countDistinct(mallSku.spuId) })' },
              { type: 'del', oldNo: 64, newNo: null, text: '    .from(mallSku).where(where)' },
              { type: 'add', oldNo: null, newNo: 64, text: '    .from(mallSku)' },
              { type: 'add', oldNo: null, newNo: 65, text: '    .innerJoin(spuChannel, eq(mallSku.spuId, spuChannel.spuId))' },
              { type: 'add', oldNo: null, newNo: 66, text: '    .where(and(where, eq(spuChannel.v4Visible, true)))' },
            ],
          },
        ],
      },
      {
        path: 'tests/coupon/userMatchConfig.test.ts',
        add: 22,
        del: 0,
        hunks: [
          {
            header: '@@ -1,4 +1,9 @@ import { matchesUserBadges } from "../../src/services/coupon/userMatchConfig"',
            lines: [
              { type: 'add', oldNo: null, newNo: 1, text: 'test("respects ALL badge match mode and ignores expired badges", () => {' },
              { type: 'add', oldNo: null, newNo: 2, text: '  const profile = { activeBadges: [{ id: "vip-gold" }] }' },
              { type: 'add', oldNo: null, newNo: 3, text: '  expect(matchesUserBadges(profile, { matchMode: "ALL", badgeIds: ["vip-gold", "new-user"] })).toBe(false)' },
              { type: 'add', oldNo: null, newNo: 4, text: '})' },
            ],
          },
        ],
      },
    ],
  },

  frontend: {
    searches: ['data-theme="dark"', 'prefers-color-scheme', '@media (max-width:', 'contrastRatio'],
    commands: [
      { cmd: 'pnpm --filter fe-component-lib test -- darkTheme', out: '✓ 14 passed (1.1s)\nWCAG AA contrast >= 4.5:1 verified' },
      { cmd: 'pnpm --filter fe-component-lib typecheck', out: '✓ tsc --noEmit passed (0 errors)' },
    ],
    readFiles: [
      'packages/ui/src/campaign/MobileHeroBanner.tsx',
      'packages/ui/src/theme/darkTokens.css',
      'packages/ui/src/layout/ResponsiveGrid.tsx',
      'packages/ui/src/primitives/ActionSheet.tsx',
    ],
    files: [
      {
        path: 'packages/ui/src/campaign/MobileHeroBanner.tsx',
        add: 21,
        del: 7,
        hunks: [
          {
            header: '@@ -28,7 +28,12 @@ export function MobileHeroBanner({ title, ctaLabel }: Props)',
            lines: [
              { type: 'ctx', oldNo: 28, newNo: 28, text: '  return (' },
              { type: 'del', oldNo: 29, newNo: null, text: '    <section className="hero-banner" style={{ height: 320 }}>' },
              { type: 'add', oldNo: null, newNo: 29, text: '    <section className="hero-banner hero-banner--fluid">' },
              { type: 'add', oldNo: null, newNo: 30, text: '      <div className="hero-banner__safe-area">' },
              { type: 'ctx', oldNo: 30, newNo: 31, text: '        <h1 className="hero-banner__title">{title}</h1>' },
              { type: 'add', oldNo: null, newNo: 32, text: '      </div>' },
              { type: 'ctx', oldNo: 31, newNo: 33, text: '    </section>' },
            ],
          },
        ],
      },
      {
        path: 'packages/ui/src/theme/darkTokens.css',
        add: 14,
        del: 4,
        hunks: [
          {
            header: '@@ -12,6 +12,10 @@',
            lines: [
              { type: 'ctx', oldNo: 12, newNo: 12, text: '[data-theme="dark"] {' },
              { type: 'del', oldNo: 13, newNo: null, text: '  --surface-card: #1b1c20;' },
              { type: 'del', oldNo: 14, newNo: null, text: '  --text-muted: rgba(255, 255, 255, 0.42);' },
              { type: 'add', oldNo: null, newNo: 13, text: '  --surface-card: #1e2026;' },
              { type: 'add', oldNo: null, newNo: 14, text: '  --surface-border: rgba(255, 255, 255, 0.14);' },
              { type: 'add', oldNo: null, newNo: 15, text: '  --text-muted: rgba(255, 255, 255, 0.64);' },
              { type: 'ctx', oldNo: 15, newNo: 16, text: '}' },
            ],
          },
        ],
      },
      {
        path: 'packages/ui/src/layout/ResponsiveGrid.tsx',
        add: 16,
        del: 5,
        hunks: [
          {
            header: '@@ -19,5 +19,9 @@ export function ResponsiveGrid({ children, minCardWidth = 280 }: GridProps)',
            lines: [
              { type: 'del', oldNo: 19, newNo: null, text: '  const cols = `repeat(3, minmax(0, 1fr))`' },
              { type: 'add', oldNo: null, newNo: 19, text: '  const cols = `repeat(auto-fit, minmax(min(100%, ${minCardWidth}px), 1fr))`' },
              { type: 'ctx', oldNo: 20, newNo: 20, text: '  return <div className="resp-grid" style={{ gridTemplateColumns: cols }}>{children}</div>' },
            ],
          },
        ],
      },
      {
        path: 'packages/ui/src/__tests__/darkThemeContrast.test.tsx',
        add: 24,
        del: 0,
        hunks: [
          {
            header: '@@ -1,3 +1,8 @@',
            lines: [
              { type: 'add', oldNo: null, newNo: 1, text: 'it("keeps muted labels above 4.5:1 contrast on dark card surface", () => {' },
              { type: 'add', oldNo: null, newNo: 2, text: '  expect(contrastRatio("#b5b8c2", "#1e2026")).toBeGreaterThanOrEqual(4.5)' },
              { type: 'add', oldNo: null, newNo: 3, text: '})' },
            ],
          },
        ],
      },
    ],
  },

  ops: {
    searches: ['bonus_grant_ledger', 'lark-cli docs +fetch', 'faq_wiki_node', 'ticket_reconcile'],
    commands: [
      { cmd: 'python3 scripts/tickets/reconcile_bonus_grant.py --readonly --window 7d', out: 'Scanned 12,480 ledger rows · 3 discrepancy candidates exported' },
      { cmd: 'lark-cli docs +fetch --api-version v2 --as user --doc <wiki-token>', out: 'Fetched 18 FAQ sections (42.6 KB markdown)' },
    ],
    readFiles: [
      'scripts/feishu/sync_faq_wiki.py',
      'scripts/tickets/reconcile_bonus_grant.sql',
      'config/feishu_wiki_mapping.yaml',
      'scripts/tickets/export_audit_diff.py',
    ],
    files: [
      {
        path: 'scripts/feishu/sync_faq_wiki.py',
        add: 18,
        del: 4,
        hunks: [
          {
            header: '@@ -52,6 +52,11 @@ def sync_faq_document(doc_token: str, target_path: Path) -> int:',
            lines: [
              { type: 'ctx', oldNo: 52, newNo: 52, text: '    raw = fetch_lark_doc_markdown(doc_token, api_version="v2")' },
              { type: 'del', oldNo: 53, newNo: null, text: '    target_path.write_text(raw, encoding="utf-8")' },
              { type: 'add', oldNo: null, newNo: 53, text: '    cleaned = normalize_callout_blocks(strip_expired_banners(raw))' },
              { type: 'add', oldNo: null, newNo: 54, text: '    if target_path.exists() and target_path.read_text("utf-8") == cleaned:' },
              { type: 'add', oldNo: null, newNo: 55, text: '        return 0' },
              { type: 'add', oldNo: null, newNo: 56, text: '    target_path.write_text(cleaned, encoding="utf-8")' },
              { type: 'ctx', oldNo: 54, newNo: 57, text: '    return len(cleaned)' },
            ],
          },
        ],
      },
      {
        path: 'config/feishu_wiki_mapping.yaml',
        add: 7,
        del: 1,
        hunks: [
          {
            header: '@@ -8,4 +8,9 @@ sync_targets:',
            lines: [
              { type: 'ctx', oldNo: 8, newNo: 8, text: '  - id: ops-faq-v2' },
              { type: 'del', oldNo: 9, newNo: null, text: '    schedule: "0 9 * * *"' },
              { type: 'add', oldNo: null, newNo: 9, text: '    schedule: "0 */4 * * *"' },
              { type: 'add', oldNo: null, newNo: 10, text: '    notify_on_diff: true' },
            ],
          },
        ],
      },
      {
        path: 'scripts/tickets/reconcile_bonus_grant.sql',
        add: 12,
        del: 2,
        hunks: [
          {
            header: '@@ -14,5 +14,9 @@ SELECT g.user_id, g.activity_id, SUM(g.amount) AS granted',
            lines: [
              { type: 'ctx', oldNo: 14, newNo: 14, text: 'FROM bonus_grant_ledger g' },
              { type: 'add', oldNo: null, newNo: 15, text: 'LEFT JOIN bonus_backfill_batch b ON b.batch_id = g.batch_id' },
              { type: 'add', oldNo: null, newNo: 16, text: 'WHERE g.created_at >= NOW() - INTERVAL \'7 days\' AND g.status = \'SETTLED\'' },
              { type: 'ctx', oldNo: 15, newNo: 17, text: 'GROUP BY g.user_id, g.activity_id;' },
            ],
          },
        ],
      },
    ],
  },

  gonggong: {
    searches: ['runStatus', 'contextUsage', 'approval.reason', 'offline_wait'],
    commands: [
      { cmd: 'pnpm --filter @gonggong/web test', out: '✓ 41 passed (3.2s)\nTest Files  6 passed (6)' },
      { cmd: 'pnpm typecheck', out: '✓ @gonggong/protocol, @gonggong/server, @gonggong/web passed' },
      { cmd: 'cargo test -p gonggong reconnect', out: 'running 9 tests\ntest result: ok. 9 passed; 0 failed' },
    ],
    readFiles: [
      'apps/web/src/features/runs/ProcessView.tsx',
      'apps/web/src/features/workbench/tabs/RunTab.tsx',
      'apps/server/src/modules/runs/service.ts',
      'crates/gonggong/src/sync.rs',
    ],
    files: [
      {
        path: 'apps/web/src/features/runs/ProcessView.tsx',
        add: 24,
        del: 8,
        hunks: [
          {
            header: '@@ -142,7 +142,12 @@ export function locateStep(root: HTMLElement | null, key: string)',
            lines: [
              { type: 'ctx', oldNo: 142, newNo: 142, text: '  const el = root?.querySelector<HTMLElement>(`[data-step="${CSS.escape(key)}"]`)' },
              { type: 'ctx', oldNo: 143, newNo: 143, text: '  if (!el) return' },
              { type: 'del', oldNo: 144, newNo: null, text: '  el.scrollIntoView({ block: "nearest" })' },
              { type: 'add', oldNo: null, newNo: 144, text: '  el.scrollIntoView({ block: "center", behavior: "smooth" })' },
              { type: 'add', oldNo: null, newNo: 145, text: '  el.classList.remove("step-flash")' },
              { type: 'add', oldNo: null, newNo: 146, text: '  void el.offsetWidth' },
              { type: 'add', oldNo: null, newNo: 147, text: '  el.classList.add("step-flash")' },
            ],
          },
        ],
      },
      {
        path: 'apps/web/src/features/workbench/tabs/RunTab.tsx',
        add: 17,
        del: 5,
        hunks: [
          {
            header: '@@ -295,6 +295,10 @@ export function RunTab({ tab, tabKey, active }: TabProps<"run">)',
            lines: [
              { type: 'ctx', oldNo: 295, newNo: 295, text: '  const canRetry =' },
              { type: 'ctx', oldNo: 296, newNo: 296, text: '    !!run && run.hop === 1 &&' },
              { type: 'del', oldNo: 297, newNo: null, text: '    (run.status === "interrupted" || run.status === "forbidden")' },
              { type: 'add', oldNo: null, newNo: 297, text: '    (run.status === "interrupted" || run.status === "expired") &&' },
              { type: 'add', oldNo: null, newNo: 298, text: '    !!me && (me === run.originUserId || me === bot?.ownerId)' },
            ],
          },
        ],
      },
      {
        path: 'crates/gonggong/src/sync.rs',
        add: 31,
        del: 9,
        hunks: [
          {
            header: '@@ -218,7 +218,12 @@ pub async fn drain_offline_queue(conn: &mut DaemonConn) -> Result<usize>',
            lines: [
              { type: 'ctx', oldNo: 218, newNo: 218, text: '    let mut restored = 0usize;' },
              { type: 'del', oldNo: 219, newNo: null, text: '    while let Some(job) = conn.queue.pop_front() {' },
              { type: 'add', oldNo: null, newNo: 219, text: '    while let Some(job) = conn.queue.pop_ready(Instant::now()) {' },
              { type: 'add', oldNo: null, newNo: 220, text: '        if job.is_expired() { conn.report_expired(&job).await?; continue; }' },
              { type: 'ctx', oldNo: 220, newNo: 221, text: '        conn.dispatch_run(job).await?;' },
              { type: 'ctx', oldNo: 221, newNo: 222, text: '        restored += 1;' },
              { type: 'ctx', oldNo: 222, newNo: 223, text: '    }' },
            ],
          },
        ],
      },
      {
        path: 'apps/server/src/modules/runs/service.ts',
        add: 19,
        del: 4,
        hunks: [
          {
            header: '@@ -410,6 +410,11 @@ export async function enqueueRun(ctx: AppCtx, input: EnqueueRunInput)',
            lines: [
              { type: 'ctx', oldNo: 410, newNo: 410, text: '  const active = await countActiveRunsForBot(ctx.db, bot.id)' },
              { type: 'add', oldNo: null, newNo: 411, text: '  const status = !bot.online ? "offline_wait" : active >= bot.concurrency ? "queued" : "running"' },
              { type: 'del', oldNo: 411, newNo: null, text: '  const status = active >= bot.concurrency ? "queued" : "running"' },
              { type: 'ctx', oldNo: 412, newNo: 412, text: '  return insertRunRecord(ctx.db, { ...input, status })' },
            ],
          },
        ],
      },
      {
        path: 'packages/protocol/src/run.ts',
        add: 9,
        del: 2,
        hunks: [
          {
            header: '@@ -12,5 +12,8 @@ export const RunStatusSchema = z.enum([',
            lines: [
              { type: 'ctx', oldNo: 12, newNo: 12, text: '  "queued",' },
              { type: 'add', oldNo: null, newNo: 13, text: '  "offline_wait",' },
              { type: 'ctx', oldNo: 13, newNo: 14, text: '  "running",' },
              { type: 'ctx', oldNo: 14, newNo: 15, text: '  "awaiting_approval",' },
            ],
          },
        ],
      },
      {
        path: 'apps/server/src/db/schema.ts',
        add: 13,
        del: 1,
        hunks: [
          {
            header: '@@ -194,5 +194,9 @@ export const runs = pgTable("runs", {',
            lines: [
              { type: 'ctx', oldNo: 194, newNo: 194, text: '  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),' },
              { type: 'add', oldNo: null, newNo: 195, text: '}, (t) => [' },
              { type: 'add', oldNo: null, newNo: 196, text: '  index("runs_status_created_idx").on(t.status, t.createdAt),' },
              { type: 'add', oldNo: null, newNo: 197, text: '])' },
            ],
          },
        ],
      },
    ],
  },
}

function resolveRepoCatalogKey(repoLabel, groupId = '') {
  const r = String(repoLabel || '').toLowerCase()
  const g = String(groupId || '').toLowerCase()
  if (r.includes('settlement') || r.includes('member-common') || g.includes('core-api')) return 'settlement'
  if (r.includes('fe-component') || r.includes('design-web') || r.includes('design-tokens') || g.includes('frontend')) return 'frontend'
  if (r.includes('ops-ticket') || r.includes('无绑定仓库') || g.includes('ops-triage') || r === '') return 'ops'
  return 'gonggong'
}

function buildInstanceRepoData(repoLabel, groupId, filesChanged, seedIdx = 0) {
  const key = resolveRepoCatalogKey(repoLabel, groupId)
  const cat = REPO_CATALOGS[key] || REPO_CATALOGS.gonggong
  const count = Math.max(0, Number(filesChanged || 0))
  const rotated = cat.files.map((_, i) => cat.files[(i + seedIdx) % cat.files.length])
  const changedFiles = count > 0
    ? rotated.slice(0, Math.min(count, rotated.length)).map((f) => ({
        path: f.path,
        add: f.add,
        del: f.del,
        hunks: f.hunks.map((h) => ({ header: h.header, lines: h.lines.map((l) => ({ ...l })) })),
      }))
    : []
  const uncommittedExtra = rotated
    .filter((f) => !changedFiles.some((c) => c.path === f.path))
    .slice(0, 1)
    .map((f) => ({
      path: f.path,
      add: Math.max(2, Math.round(f.add * 0.4)),
      del: Math.max(0, Math.round(f.del * 0.5)),
      hunks: f.hunks.map((h) => ({ header: h.header, lines: h.lines.map((l) => ({ ...l })) })),
    }))
  const branchExtra = rotated
    .filter((f) => !changedFiles.some((c) => c.path === f.path))
    .slice(0, 2)
    .map((f) => ({
      path: f.path,
      add: f.add,
      del: f.del,
      hunks: f.hunks.map((h) => ({ header: h.header, lines: h.lines.map((l) => ({ ...l })) })),
    }))

  return {
    repoCatalogKey: key,
    changedFiles,
    uncommittedExtraFiles: uncommittedExtra,
    branchExtraFiles: branchExtra,
    repoArtifacts: {
      readFiles: [...cat.readFiles],
      searches: [...cat.searches],
      commands: cat.commands.map((c) => ({ ...c })),
    },
  }
}

export function snapVal(v, step = 0.5) {
  return Math.round(v / step) * step
}

function pickTint(agentKind, idx) {
  const key = String(agentKind || '').toLowerCase()
  if (AGENT_TINTS[key]) return AGENT_TINTS[key]
  const palette = ['#d97757', '#3b66d4', '#2f857a', '#7c5cbf', '#c56444']
  return palette[idx % palette.length]
}

function mapRunToStatus(run) {
  const s = String(run.status || 'running').toLowerCase()
  const err = String(run.errorKind || '').toLowerCase()
  const step = String(run.step || '').toLowerCase()

  if (err === 'auth' || s === 'auth_expired') return 'auth_expired'
  if (err === 'rate_limit') return 'rate_limit'
  if (s === 'awaiting_approval' || s === 'approval') return 'approval'
  if (s === 'awaiting_answer' || s === 'question') return 'question'
  if (s === 'workspace_confirm') return 'workspace_confirm'
  if (s === 'force_conflict') return 'force_conflict'
  if (s === 'forbidden') return 'forbidden'
  if (s === 'queued') return 'queued'
  if (s === 'offline_wait') return 'offline_wait'
  if (s === 'stopped') return 'stopped'
  if (s === 'interrupted' || s === 'failed' || s === 'error') return 'error'
  if (s === 'completed' || s === 'done') return 'done'

  // Running sub-modes based on real tool step & delegation
  const subCount = run.delegation?.subagents ? Object.keys(run.delegation.subagents).length : 0
  if (subCount >= 2) return 'subagent_swarm'
  if (step.includes('read') || step.includes('query')) return 'reading'
  if (step.includes('think')) return 'thinking'
  return 'typing'
}

function normalizePlan(plan, status) {
  if (Array.isArray(plan) && plan.length > 0) {
    return plan.map((item) => {
      if (typeof item.st === 'number') return { text: String(item.text || item.content), st: item.st }
      const st = item.status === 'completed' ? 2 : item.status === 'in_progress' ? 1 : 0
      return { text: String(item.content || item.text || '待办项'), st }
    })
  }
  // Never fabricate a fake plan for pre-start / blocked / queued runs!
  if (PRE_START_STATUSES.has(status)) return []
  return []
}

function normalizeSubagents(delegation) {
  if (!delegation || typeof delegation !== 'object') return []
  const list = []
  if (delegation.subagents && typeof delegation.subagents === 'object') {
    for (const [k, st] of Object.entries(delegation.subagents)) {
      list.push({
        name: k,
        kind: 'subagent',
        task: `Subagent · ${st === 'completed' ? '已完成' : st === 'running' ? '并行执行中' : st === 'failed' ? '失败' : st}`,
        status: st,
      })
    }
  }
  if (delegation.tasks && typeof delegation.tasks === 'object') {
    for (const [k, st] of Object.entries(delegation.tasks)) {
      list.push({
        name: k,
        kind: 'task',
        task: `Task · ${st === 'completed' ? '已完成' : st === 'running' ? '运行中' : st === 'failed' ? '失败' : st}`,
        status: st,
      })
    }
  }
  return list
}

function formatStepText(run) {
  const step = String(run.step || 'typing')
  const map = {
    edit_file: 'edit · 正在编辑源码文件',
    read_file: 'read · 正在查阅代码与配置',
    run_command: 'bash · 正在执行验证命令',
    query_readonly: 'read · 只读查询线上核对数据',
  }
  return map[step] || step
}

function initApprovals(run, status, nowMs, startedAtMs) {
  if (status !== 'approval') return []
  const detail = run.approval?.detail || run.approval?.title || run.step || 'execute'
  const title = run.approval?.title || detail
  const ruleToken = String(title).trim().split(/\s+/).slice(0, 2).join(' ') || 'execute'
  const ageMs = Math.min(24_000, Math.max(6_000, Math.round(Number(run.durationSec || 20) * 200)))
  const totalMs = 300_000
  const createdAt = Math.min(nowMs, Math.max((startedAtMs ?? nowMs - ageMs) + 2_000, nowMs - ageMs))
  const elapsed = Math.max(0, nowMs - createdAt)
  return [
    {
      id: `appr-${run.id || Date.now()}-1`,
      toolKind: run.approval?.toolKind || 'execute',
      reason: run.approval?.reason || 'not_allowed',
      title,
      detail,
      status: 'pending',
      mode: null,
      createdAt,
      expiresAt: nowMs + Math.max(30_000, totalMs - elapsed),
      totalMs,
      decidedAt: null,
      decidedByName: null,
      rememberSession: [ruleToken],
      remember: [ruleToken],
    },
  ]
}

function initQuestions(run, status, workspacePath, nowMs, startedAtMs) {
  if (status !== 'question' && status !== 'workspace_confirm') return []
  const confirm = status === 'workspace_confirm'
  const ageMs = Math.min(35_000, Math.max(8_000, Math.round(Number(run.durationSec || 20) * 250)))
  const totalMs = 600_000
  const createdAt = Math.min(nowMs, Math.max((startedAtMs ?? nowMs - ageMs) + 2_000, nowMs - ageMs))
  const elapsed = Math.max(0, nowMs - createdAt)
  return [
    {
      id: `q-${run.id || Date.now()}-1`,
      confirm,
      title: confirm
        ? `在本机工作区 ${workspacePath || '~/workspace/gonggong'} 上运行？`
        : run.question?.prompt || '请确认该模块的实现方案：',
      options: confirm
        ? ['确认，在此工作区运行', '换一个工作区']
        : Array.isArray(run.question?.options) && run.question.options.length
          ? [...run.question.options]
          : ['按推荐方案执行', '保持现有实现'],
      recommended: 0,
      noOther: confirm,
      status: 'pending',
      createdAt,
      expiresAt: nowMs + Math.max(60_000, totalMs - elapsed),
      totalMs,
      answeredAt: null,
      answeredByName: null,
      answer: null,
    },
  ]
}

/**
 * Load real_data_snapshot.json produced by @data-scout, with safe fallback.
 */
export async function loadWorkbenchSnapshot() {
  try {
    const res = await fetch('./real_data_snapshot.json', { cache: 'no-store' })
    if (res.ok) {
      const json = await res.json()
      if (json && (json.dataset || json.groups)) {
        return { data: json, isReal: true }
      }
    }
  } catch {
    // Fallback if snapshot unavailable
  }
  return { data: createFallbackSnapshot(), isReal: false }
}

function createFallbackSnapshot() {
  return {
    source: 'fallback',
    aggregates: { bots: { totalActive: 48 }, groups: { activeNotArchived: 18 } },
    dataset: {
      teams: [{ id: 'team-1', name: '研发效能团队', sections: [{ id: 'sec-iter', name: '需求迭代开发' }] }],
      owners: [
        { id: 'u-1', name: '陈工', initials: 'CG', role: 'sysadmin', machineOs: 'macos' },
        { id: 'u-2', name: '林工', initials: 'LG', role: 'member', machineOs: 'macos' },
      ],
      groups: [
        {
          id: 'grp-fallback',
          teamId: 'team-1',
          sectionId: 'sec-iter',
          name: '交易结算与会员中台',
          mode: 'partition',
          protectBase: true,
          repos: [{ name: 'acme-settlement-server', baseBranch: 'main', isPrimary: true }],
          active: true,
          threads: [{ threadRootId: 'th-1', title: '异步回调幂等锁改造' }],
        },
      ],
      bots: [
        { id: 'bot-c1', name: 'Claude-主力架构师', agentKind: 'claude', ownerId: 'u-1', ownerName: '陈工', tier: 'full', concurrency: 4, model: 'claude-opus-5-5', daemonVersion: '0.4.35', zone: 'workbench' },
        { id: 'bot-x1', name: 'Codex-结算后端', agentKind: 'codex', ownerId: 'u-2', ownerName: '林工', tier: 'workspace', concurrency: 2, model: 'gpt-6-astra', daemonVersion: '0.4.35', zone: 'lounge' },
      ],
      runs: [
        { id: 'run-1', groupId: 'grp-fallback', threadRootId: 'th-1', botId: 'bot-c1', originUser: '陈工', status: 'running', step: 'edit_file', filesChanged: 3, durationSec: 96, contextUsage: { used: 180000, size: 1000000, pct: 18 } },
      ],
    },
  }
}

/**
 * Normalize real_data_snapshot.json into full workbench runtime state.
 */
export function buildWorkbenchState(rawSnapshot, teamFilter = 'all') {
  const ds = rawSnapshot?.dataset || rawSnapshot || createFallbackSnapshot().dataset
  const aggr = rawSnapshot?.aggregates || {}

  // 1. Teams & Sections map
  const sectionNameById = {}
  const teams = (ds.teams || []).map((t, i) => {
    for (const sec of t.sections || []) {
      sectionNameById[sec.id] = sec.name
    }
    return {
      id: String(t.id || `team-${i + 1}`),
      name: String(t.name || `团队 ${i + 1}`),
      memberCount: t.memberCount || 0,
    }
  })

  // 2. Owners — keep rawName (pure name without ' (我)'), name, and isMe
  const ownersMap = {}
  const ownersList = (ds.owners || []).map((o, i) => {
    const pal = OWNER_RING_PALETTE[i % OWNER_RING_PALETTE.length]
    const id = String(o.id || `owner-${i}`)
    const rawName = String(o.name || `成员 ${i + 1}`).replace(/\s*\(我\)\s*$/, '')
    const isMe = i === 0 || o.role === 'sysadmin'
    const osLabel = o.machineOs === 'windows' ? 'Windows Workstation' : o.machineOs === 'linux' ? 'Linux Build Node' : i === 0 ? 'Mac Studio M4 Max' : 'MacBook Pro M4'
    const owner = {
      id,
      rawName,
      name: isMe ? `${rawName} (我)` : rawName,
      short: isMe ? `★ ${rawName}` : `@${rawName}`,
      isMe,
      machine: osLabel,
      ring: pal.ring,
      hex: pal.hex,
    }
    ownersMap[id] = owner
    return owner
  })

  // 3. Bot Catalog
  const botById = {}
  const botCatalog = (ds.bots || []).map((b, i) => {
    const ownerId = ownersMap[b.ownerId] ? b.ownerId : ownersList[i % ownersList.length]?.id || 'u-1'
    const agentKind = String(b.agentKind || 'claude')
    const bot = {
      id: String(b.id),
      name: String(b.name),
      ownerId,
      agentKind,
      tint: pickTint(agentKind, i),
      concurrency: Number(b.concurrency || 2),
      tier: String(b.tier || 'workspace'),
      model: String(b.model || 'default'),
      cli: `${agentKind}${b.daemonVersion ? ` · gg ${b.daemonVersion}` : ''}`,
      daemonVersion: b.daemonVersion || null,
      cliOutdated: Boolean(b.versionWarning),
      presence: String(b.presence || 'online'),
      zone: String(b.zone || 'lounge'),
    }
    botById[bot.id] = bot
    return bot
  })

  // 4. Active Groups & Runs -> Group Workshops & Workstation Instances
  const allRuns = Array.isArray(ds.runs) ? ds.runs : []
  const rawGroups = (ds.groups || []).filter((g) => {
    if (teamFilter && teamFilter !== 'all' && g.teamId && g.teamId !== teamFilter) return false
    const hasLiveRun = allRuns.some((r) => r.groupId === g.id && r.status !== 'completed' && r.status !== 'offline_wait')
    return g.active || hasLiveRun
  })

  const groups = []
  const instances = []
  let instSeq = 1
  const nowSec = performance.now() / 1000
  const nowMs = Date.now()

  rawGroups.forEach((rg) => {
    const primaryRepo = (rg.repos || []).find((r) => r.isPrimary) || (rg.repos || [])[0]
    const repoLabel = primaryRepo ? `${primaryRepo.name}:${primaryRepo.baseBranch || 'main'}` : '无绑定仓库 (纯对话群)'
    const grp = {
      id: String(rg.id),
      teamId: String(rg.teamId || teams[0]?.id || 'team-1'),
      name: rg.name.startsWith('#') || rg.kind === 'dm' ? rg.name : `# ${rg.name}`,
      kind: rg.kind || 'group',
      visibility: rg.visibility || 'private',
      section: sectionNameById[rg.sectionId] || (rg.kind === 'dm' ? '私聊工作区' : '默认分区'),
      repo: repoLabel,
      repos: Array.isArray(rg.repos) ? rg.repos.map((r) => ({ ...r })) : [],
      extraRepoCount: Math.max(0, (rg.repos || []).length - 1),
      syncMode: rg.mode === 'force' ? 'force' : 'partition',
      protectBase: rg.protectBase !== false,
      memberCount: Number(rg.memberCount || 0),
      runs7d: rg.runs7d || 0,
      cx: 0,
      cz: 0,
      w: 4.5,
      d: 3.5,
      repoPos: [0, 0],
      tasks: [],
    }

    const grpRuns = allRuns.filter((r) => r.groupId === rg.id && r.status !== 'completed')
    const threadTitleMap = {}
    for (const th of rg.threads || []) {
      threadTitleMap[th.threadRootId] = th.title
    }

    const runsByThread = new Map()
    for (const run of grpRuns) {
      const thKey = run.threadRootId || `main-${run.id}`
      if (!runsByThread.has(thKey)) runsByThread.set(thKey, [])
      runsByThread.get(thKey).push(run)
    }

    if (runsByThread.size === 0) {
      const fallbackBot = botById[rg.botIds?.[0]] || botCatalog[0]
      runsByThread.set(`${rg.id}-main`, [
        {
          id: `run-synth-${rg.id}`,
          groupId: rg.id,
          botId: fallbackBot.id,
          originUser: ownersMap[fallbackBot.ownerId]?.rawName || '陈工',
          status: 'running',
          step: 'read_file',
          filesChanged: 0,
          durationSec: 42,
          contextUsage: { used: 42000, size: 475000, pct: 8.8 },
        },
      ])
    }

    let tIdx = 0
    for (const [thKey, thRuns] of runsByThread.entries()) {
      const taskId = `${grp.id}-${thKey}`
      const taskTitle = threadTitleMap[thKey] || (thKey.startsWith('main-') ? '群主线任务' : `话题 #${tIdx + 1}`)
      const roundTable = thRuns.length > 1
      grp.tasks.push({
        id: taskId,
        title: taskTitle,
        roundTable,
        pos: [0, 0],
      })

      thRuns.forEach((run, bIdx) => {
        const meta = botById[run.botId] || botCatalog[instSeq % botCatalog.length]
        const status = mapRunToStatus(run)
        const subagents = normalizeSubagents(run.delegation)
        const isPreStart = PRE_START_STATUSES.has(status)
        const ctxPct = isPreStart ? 0 : Number(run.contextUsage?.pct ?? 18)
        const ctxUsed = isPreStart ? 0 : Number(run.contextUsage?.used ?? Math.round(ctxPct * 2000))
        const ctxSize = Number(run.contextUsage?.size ?? 200000)
        const realFilesChanged = Number(run.filesChanged || 0)
        const durationSec = Number(run.durationSec || 0)
        const realDurationMs = Math.round(durationSec * 1000)
        const startedAtMs = nowMs - (realDurationMs > 0 ? realDurationMs : isPreStart ? 0 : 90_000)
        const realUsageTokens = isPreStart
          ? 0
          : run.usageTokens != null
            ? Number(run.usageTokens)
            : ctxUsed > 0
              ? Math.round(ctxUsed * 1.18)
              : 0
        const workspacePath = status === 'workspace_confirm' ? `~/workspace/${primaryRepo?.name || 'gonggong'}` : null
        const repoData = buildInstanceRepoData(grp.repo, grp.id, realFilesChanged, instSeq - 1)
        const originUser = String(run.originUser || ownersMap[meta.ownerId]?.rawName || '团队成员').replace(/\s*\(我\)\s*$/, '')

        instances.push({
          id: `inst-${instSeq++}`,
          runId: run.id,
          hop: Number(run.hop || 1),
          botId: meta.id,
          botName: meta.name,
          ownerId: meta.ownerId,
          agentKind: meta.agentKind,
          model: meta.model,
          tint: meta.tint,
          concurrency: meta.concurrency,
          tier: meta.tier,
          cli: meta.cli,
          cliOutdated: meta.cliOutdated,
          groupId: grp.id,
          groupName: grp.name,
          repo: grp.repo,
          syncMode: grp.syncMode,
          taskId,
          taskTitle,
          roundTable,
          seatIndex: bIdx,
          deskPos: [0, 0],
          pos: [0, 0],
          facing: Math.PI,
          status,
          originUser,
          filesChanged: realFilesChanged,
          realFilesChanged,
          durationSec,
          realDurationMs,
          _startedAt: startedAtMs,
          realUsageTokens,
          ctx: Math.round(ctxPct),
          ctxUsed,
          ctxSize,
          step: formatStepText(run),
          subagents,
          approvals: initApprovals(run, status, nowMs, startedAtMs),
          questions: initQuestions(run, status, workspacePath, nowMs, startedAtMs),
          appends: [],
          stoppedBy: null,
          stoppedAt: null,
          interrupt: null,
          fullAccess: false,
          approvalCmd: run.approval ? (run.approval.detail || run.approval.title) : null,
          approvalReason: run.approval?.reason || null,
          questionText: run.question?.prompt || null,
          questionOptions: run.question?.options ? [...run.question.options] : null,
          authDetail: status === 'auth_expired' ? run.step : null,
          rateLimitDetail: status === 'rate_limit' ? run.step : null,
          workspacePath,
          conflictFiles: null,
          todos: normalizePlan(run.plan, status),
          ...repoData,
          celebrateUntil: 0,
          walk: null,
        })
      })
      tIdx++
    }

    computeGroupDimensions(grp)
    placeGroupNonOverlapping(grp, groups)
    groups.push(grp)
    syncGroupLayout(grp, instances)
  })

  // 5. Living Lounge (max 12 visible) + Hidden Idle Pool (ZERO Standby Plaza!)
  const activeBotIds = new Set(instances.map((x) => x.botId))
  const idleCandidates = []

  const datasetIdle = botCatalog
    .filter((b) => !activeBotIds.has(b.id))
    .sort((a, b) => (a.zone === 'lounge' ? -1 : 1) - (b.zone === 'lounge' ? -1 : 1))
  for (const b of datasetIdle) {
    idleCandidates.push({ ...b, botId: b.id })
  }

  const targetTotalFleet = Math.max(28, Number(aggr.bots?.totalActive || 48))
  const targetIdleCount = Math.max(LOUNGE_MAX_SEATS + 8, targetTotalFleet - activeBotIds.size)
  const roleTemplates = [
    { name: 'Codex-单测助手', kind: 'codex', model: 'gpt-6.1-terra' },
    { name: 'Claude-代码审查', kind: 'claude', model: 'claude-sonnet-4-5' },
    { name: 'Codex-接口联调', kind: 'codex', model: 'gpt-6-astra' },
    { name: 'Claude-重构工匠', kind: 'claude', model: 'opus' },
    { name: 'AGY-构建守护', kind: 'antigravity', model: 'gemini-4-neon' },
    { name: 'CodeBuddy-文档同步', kind: 'codebuddy', model: 'default' },
    { name: 'Codex-日志诊断', kind: 'codex', model: 'gpt-6-luna' },
    { name: 'Claude-性能分析', kind: 'claude', model: 'claude-opus-5-5' },
  ]
  let seq = 1
  while (idleCandidates.length < targetIdleCount) {
    const tpl = roleTemplates[seq % roleTemplates.length]
    const owner = ownersList[seq % ownersList.length]
    idleCandidates.push({
      id: `pool-bot-${seq}`,
      botId: `pool-bot-${seq}`,
      name: `${tpl.name} #${seq}`,
      ownerId: owner.id,
      agentKind: tpl.kind,
      model: tpl.model,
      tint: pickTint(tpl.kind, seq),
      cli: `${tpl.kind} · gg ${seq % 3 === 0 ? '0.4.32' : '0.4.35'}`,
      cliOutdated: seq % 3 === 0,
      tier: seq % 4 === 0 ? 'full' : 'workspace',
      concurrency: 2,
      presence: 'online',
    })
    seq++
  }

  const loungeBots = []
  const hiddenIdlePool = []

  idleCandidates.forEach((bot) => {
    if (loungeBots.length < LOUNGE_MAX_SEATS) {
      const seatIdx = loungeBots.length
      const seat = LOUNGE_SEATS[seatIdx]
      loungeBots.push({
        ...bot,
        seatIdx,
        pos: [seat.x, seat.z],
        facing: seat.facing,
        activity: seat.defaultAction,
        seatType: seat.seatType,
        enteredAt: nowSec - (LOUNGE_MAX_SEATS - seatIdx) * 18,
        walk: null,
        leavingToPool: false,
      })
    } else {
      hiddenIdlePool.push(bot)
    }
  })

  return {
    teams,
    owners: ownersList,
    ownersMap,
    ownersList,
    botCatalog,
    groups,
    instances,
    loungeBots,
    hiddenIdlePool,
    aggregates: aggr,
    instSeq,
    extraGroupCursor: 0,
  }
}

function deepClone(obj) {
  if (typeof structuredClone === 'function') return structuredClone(obj)
  return JSON.parse(JSON.stringify(obj))
}

/**
 * Capture a clean deep snapshot of mutable workbench state for Undo / Reset.
 */
export function captureDemoState(state) {
  return deepClone({
    groups: state.groups || [],
    instances: state.instances || [],
    loungeBots: state.loungeBots || [],
    hiddenIdlePool: state.hiddenIdlePool || [],
    instSeq: state.instSeq ?? 1,
    extraGroupCursor: state.extraGroupCursor ?? 0,
    lastEventText: state.lastEventText || '',
    selectedInstanceId: state.selectedInstanceId ?? null,
    selectedGroupId: state.selectedGroupId ?? null,
    loungeDoorPulseUntil: state.loungeDoorPulseUntil ?? 0,
  })
}

/**
 * Restore a previously captured demo state snapshot cleanly onto `state`.
 */
export function restoreDemoState(state, snap) {
  if (!state || !snap) return false
  const restored = deepClone(snap)
  state.groups = restored.groups
  state.instances = restored.instances
  state.loungeBots = restored.loungeBots
  state.hiddenIdlePool = restored.hiddenIdlePool
  state.instSeq = restored.instSeq
  state.extraGroupCursor = restored.extraGroupCursor
  state.lastEventText = restored.lastEventText
  if ('selectedInstanceId' in restored) state.selectedInstanceId = restored.selectedInstanceId
  if ('selectedGroupId' in restored) state.selectedGroupId = restored.selectedGroupId
  state.loungeDoorPulseUntil = restored.loungeDoorPulseUntil
  return true
}

export function computeGroupDimensions(grp) {
  const taskCols = Math.max(1, Math.min(2, grp.tasks.length))
  const taskRows = Math.max(1, Math.ceil(grp.tasks.length / 2))
  grp.w = snapVal(1.8 + taskCols * 2.5, 0.5)
  grp.d = snapVal(1.2 + taskRows * 2.2, 0.5)
}

export function syncGroupLayout(grp, instances) {
  grp.repoPos = [grp.cx - grp.w * 0.5 + 0.85, grp.cz]
  grp.tasks.forEach((task, tIdx) => {
    const tc = tIdx % 2
    const tr = Math.floor(tIdx / 2)
    const tx = grp.cx - grp.w * 0.5 + 2.6 + tc * 2.5
    const tz = grp.cz - grp.d * 0.5 + 1.4 + tr * 2.2
    task.pos = [tx, tz]

    const taskInsts = instances.filter((x) => x.taskId === task.id)
    taskInsts.forEach((inst, bIdx) => {
      const angle = task.roundTable
        ? bIdx === 0
          ? Math.PI * 0.5
          : -Math.PI * 0.5
        : Math.PI
      const bx = task.roundTable ? tx + (bIdx === 0 ? -0.68 : 0.68) : tx
      // Align single-desk Bot standing z to tz + 0.50 so chairZ = 0.98 sits cleanly behind with zero clipping
      const bz = task.roundTable ? tz + 0.08 : tz + 0.50
      inst.deskPos = [tx, tz]
      inst.facing = angle
      if (!inst.walk) {
        inst.pos = [bx, bz]
      } else if (inst.walk.waypoints && inst.walk.waypoints.length > 0) {
        inst.walk.waypoints[inst.walk.waypoints.length - 1] = [bx, bz]
        inst.walk.finalFacing = angle
      }
    })
  })
}

export function rectsOverlap(ax, az, aw, ad, bx, bz, bw, bd, pad = 0.9) {
  return Math.abs(ax - bx) < (aw + bw) * 0.5 + pad && Math.abs(az - bz) < (ad + bd) * 0.5 + pad
}

export function isGroupPlacementValid(grp, groups) {
  if (rectsOverlap(grp.cx, grp.cz, grp.w, grp.d, LOUNGE_BOUNDS.cx, LOUNGE_BOUNDS.cz, LOUNGE_BOUNDS.w, LOUNGE_BOUNDS.d, 0.8)) {
    return false
  }
  for (const other of groups) {
    if (other.id === grp.id) continue
    if (rectsOverlap(grp.cx, grp.cz, grp.w, grp.d, other.cx, other.cz, other.w, other.d, 0.5)) {
      return false
    }
  }
  return true
}

/**
 * Finds a clean non-overlapping position on the infinite floor for a new Group Workshop.
 * Column stride 9.4m gives a crisp 2.25–2.5m courtyard walkway between Col 1 and Col 2 (eliminating the old 8m dead gap).
 */
export function placeGroupNonOverlapping(grp, existingGroups) {
  const colStep = 9.4
  const rowStep = 6.5
  const startX = -1.5
  const startZ = -5.5

  const maxCols = existingGroups.length < 6 ? 2 : Math.max(3, Math.ceil(Math.sqrt(existingGroups.length + 2)))
  for (let ring = 0; ring < 100; ring++) {
    for (let r = 0; r <= ring; r++) {
      for (let c = 0; c < maxCols + Math.floor(ring / 4); c++) {
        const cx = snapVal(startX + c * colStep + grp.w * 0.5, 0.5)
        const cz = snapVal(startZ + r * rowStep + grp.d * 0.5, 0.5)
        if (rectsOverlap(cx, cz, grp.w, grp.d, LOUNGE_BOUNDS.cx, LOUNGE_BOUNDS.cz, LOUNGE_BOUNDS.w, LOUNGE_BOUNDS.d, 1.3)) {
          continue
        }
        let hit = false
        for (const other of existingGroups) {
          if (rectsOverlap(cx, cz, grp.w, grp.d, other.cx, other.cz, other.w, other.d, 0.95)) {
            hit = true
            break
          }
        }
        if (!hit) {
          grp.cx = cx
          grp.cz = cz
          return
        }
      }
    }
  }
  grp.cx = snapVal(startX + existingGroups.length * colStep, 0.5)
  grp.cz = startZ
}

/**
 * Pull one bot from hiddenIdlePool to walk in through the Lounge sliding glass door into `seatIdx`.
 */
export function refillLoungeSeatFromPool(state, seatIdx, nowSec) {
  if (!state.hiddenIdlePool.length) return null
  const nextBot = state.hiddenIdlePool.shift()
  const seat = LOUNGE_SEATS[seatIdx % LOUNGE_SEATS.length]
  const entered = {
    ...nextBot,
    seatIdx,
    pos: [...HIDDEN_SPAWN_POS],
    facing: Math.atan2(seat.x - HIDDEN_SPAWN_POS[0], seat.z - HIDDEN_SPAWN_POS[1]),
    activity: seat.defaultAction,
    seatType: seat.seatType,
    enteredAt: nowSec,
    leavingToPool: false,
    walk: {
      waypoints: [[...HIDDEN_SPAWN_POS], [...LOUNGE_DOOR_POS], [seat.x, seat.z]],
      t: 0,
      dur: 2.3,
      finalFacing: seat.facing,
      kind: 'enter_lounge',
    },
  }
  state.loungeBots.push(entered)
  state.loungeDoorPulseUntil = nowSec + 2.4
  return entered
}

/**
 * Dispatch a visible Lounge bot to a workstation inside `targetGrp`, and immediately
 * spawn a replacement bot from `hiddenIdlePool` walking in through the Lounge sliding door!
 */
export function dispatchLoungeBotToGroup(state, targetGrp, taskOpts, nowSec) {
  const candidates = state.loungeBots.filter((lb) => !lb.leavingToPool)
  const picked = candidates.length > 0 ? candidates[0] : null

  let botMeta
  let startPos = [...LOUNGE_DOOR_POS]
  let vacatedSeatIdx = -1

  if (picked) {
    botMeta = picked
    startPos = [...picked.pos]
    vacatedSeatIdx = picked.seatIdx
    const idx = state.loungeBots.indexOf(picked)
    if (idx >= 0) state.loungeBots.splice(idx, 1)
    refillLoungeSeatFromPool(state, vacatedSeatIdx, nowSec)
  } else {
    botMeta = state.botCatalog[state.instSeq % state.botCatalog.length]
  }

  const tIdx = targetGrp.tasks.length
  const taskId = `${targetGrp.id}-t${Date.now()}-${tIdx}`
  const taskTitle = taskOpts?.title || `话题 #${30 + state.instSeq} · 自动化研发任务`
  targetGrp.tasks.push({
    id: taskId,
    title: taskTitle,
    roundTable: false,
    pos: [0, 0],
  })

  computeGroupDimensions(targetGrp)
  syncGroupLayout(targetGrp, state.instances)
  const taskObj = targetGrp.tasks[targetGrp.tasks.length - 1]
  const destPos = [taskObj.pos[0], taskObj.pos[1] + 0.50]
  const status = taskOpts?.status || 'typing'
  const filesChanged = Number(taskOpts?.filesChanged || 0)
  const repoData = buildInstanceRepoData(targetGrp.repo, targetGrp.id, filesChanged, state.instSeq)

  const newInst = {
    id: `inst-${++state.instSeq}`,
    runId: `run-live-${state.instSeq}`,
    hop: 1,
    botId: botMeta.botId || botMeta.id,
    botName: botMeta.name,
    ownerId: botMeta.ownerId,
    agentKind: botMeta.agentKind || 'claude',
    model: botMeta.model || 'default',
    tint: botMeta.tint,
    concurrency: botMeta.concurrency || 2,
    tier: botMeta.tier || 'workspace',
    cli: botMeta.cli || 'claude · gg 0.4.35',
    cliOutdated: Boolean(botMeta.cliOutdated),
    groupId: targetGrp.id,
    groupName: targetGrp.name,
    repo: targetGrp.repo,
    syncMode: targetGrp.syncMode,
    taskId,
    taskTitle,
    roundTable: false,
    seatIndex: 0,
    deskPos: [...taskObj.pos],
    pos: [...startPos],
    facing: Math.atan2(destPos[0] - startPos[0], destPos[1] - startPos[1]),
    status,
    originUser: state.ownersMap[botMeta.ownerId]?.rawName || '陈工',
    filesChanged,
    realFilesChanged: filesChanged,
    durationSec: 1,
    realDurationMs: 1000,
    realUsageTokens: 28000,
    ctx: taskOpts?.ctx ?? 14,
    ctxUsed: 28000,
    ctxSize: 200000,
    step: taskOpts?.step || 'edit · 从休闲区出工就位，开始施工',
    subagents: [],
    approvals: [],
    questions: [],
    appends: [],
    stoppedBy: null,
    stoppedAt: null,
    interrupt: null,
    fullAccess: false,
    approvalCmd: null,
    approvalReason: null,
    questionText: null,
    questionOptions: null,
    authDetail: null,
    rateLimitDetail: null,
    workspacePath: null,
    conflictFiles: null,
    todos: normalizePlan(
      taskOpts?.todos || [
        { content: '拉取工作区上下文与分支状态', status: 'completed' },
        { content: '编写核心代码与边界单测', status: 'in_progress' },
        { content: '执行自检并整理变更摘要', status: 'pending' },
      ],
      status,
    ),
    ...repoData,
    celebrateUntil: 0,
    walk: {
      waypoints: [[...startPos], [...destPos]],
      t: 0,
      dur: 2.35,
      finalFacing: Math.PI,
      kind: 'dispatch_to_desk',
    },
  }
  state.instances.push(newInst)
  state.lastEventText = `${botMeta.name} 已从休闲区出工 · 候场隐藏池自动推门补位`
  return newInst
}

/**
 * Append a brand-new Group Workshop infinitely onto the floor and dispatch a Lounge bot into it!
 */
export function appendNewGroupWorkshop(state, nowSec) {
  const tpl = EXTRA_GROUP_POOL[state.extraGroupCursor % EXTRA_GROUP_POOL.length]
  const num = state.groups.length + 1
  state.extraGroupCursor++

  const [repoName, baseBranch] = String(tpl.repo || '').split(':')
  const grp = {
    id: `grp-inf-${Date.now()}-${num}`,
    teamId: state.teams[0]?.id || 'team-1',
    name: state.extraGroupCursor > EXTRA_GROUP_POOL.length ? `# ${tpl.name} #${num}` : `# ${tpl.name}`,
    kind: 'group',
    visibility: 'private',
    section: tpl.section,
    repo: tpl.repo,
    repos: repoName ? [{ name: repoName, baseBranch: baseBranch || 'main', isPrimary: true }] : [],
    extraRepoCount: 0,
    syncMode: tpl.syncMode,
    protectBase: true,
    memberCount: 6,
    runs7d: 1,
    cx: 0,
    cz: 0,
    w: 4.5,
    d: 3.5,
    repoPos: [0, 0],
    tasks: [],
  }

  placeGroupNonOverlapping(grp, state.groups)
  state.groups.push(grp)

  const inst = dispatchLoungeBotToGroup(
    state,
    grp,
    {
      title: tpl.taskTitle,
      step: tpl.step,
      status: 'typing',
      ctx: 12,
      filesChanged: 1,
    },
    nowSec,
  )
  return { group: grp, instance: inst }
}

/**
 * Finish a working Bot's task and send it back to the Living Lounge ONLY when this was the bot's
 * last active workstation instance (preventing the same bot from working & sipping coffee simultaneously!).
 * If Lounge already has 12 visible bots, the longest-resting Lounge bot strolls out into `hiddenIdlePool`.
 */
export function completeAndReturnToLounge(state, instId, nowSec) {
  const idx = state.instances.findIndex((x) => x.id === instId)
  if (idx < 0) return null
  const [inst] = state.instances.splice(idx, 1)

  const grp = state.groups.find((g) => g.id === inst.groupId)
  if (grp && !state.instances.some((x) => x.taskId === inst.taskId)) {
    const tIdx = grp.tasks.findIndex((t) => t.id === inst.taskId)
    if (tIdx >= 0 && grp.tasks.length > 1) {
      grp.tasks.splice(tIdx, 1)
      computeGroupDimensions(grp)
      syncGroupLayout(grp, state.instances)
    }
  }

  // Only return to Lounge if this bot has NO remaining active instances on any desk
  const remainingActive = state.instances.filter((x) => x.botId === inst.botId)
  if (remainingActive.length > 0) {
    state.lastEventText = `${inst.botName} 完工释放工位 · 仍有 ${remainingActive.length} 个并发运行进行中`
    return null
  }
  if (state.loungeBots.some((lb) => lb.botId === inst.botId && !lb.leavingToPool)) {
    return null
  }

  const activeLounge = state.loungeBots.filter((lb) => !lb.leavingToPool)
  let seatIdx = -1
  if (activeLounge.length >= LOUNGE_MAX_SEATS) {
    activeLounge.sort((a, b) => a.enteredAt - b.enteredAt)
    const oldest = activeLounge[0]
    seatIdx = oldest.seatIdx
    oldest.leavingToPool = true
    oldest.walk = {
      waypoints: [[...oldest.pos], [...LOUNGE_DOOR_POS], [...HIDDEN_SPAWN_POS]],
      t: 0,
      dur: 2.3,
      finalFacing: -Math.PI * 0.5,
      kind: 'exit_to_pool',
    }
    state.loungeDoorPulseUntil = nowSec + 2.6
  } else {
    const used = new Set(activeLounge.map((lb) => lb.seatIdx))
    for (let s = 0; s < LOUNGE_MAX_SEATS; s++) {
      if (!used.has(s)) {
        seatIdx = s
        break
      }
    }
    if (seatIdx < 0) seatIdx = 0
  }

  const seat = LOUNGE_SEATS[seatIdx % LOUNGE_SEATS.length]
  const returningBot = {
    id: `lounge-ret-${Date.now()}`,
    botId: inst.botId,
    name: inst.botName,
    ownerId: inst.ownerId,
    agentKind: inst.agentKind,
    model: inst.model,
    tint: inst.tint,
    cli: inst.cli,
    cliOutdated: inst.cliOutdated,
    tier: inst.tier,
    concurrency: inst.concurrency,
    seatIdx,
    pos: [...inst.pos],
    facing: Math.atan2(seat.x - inst.pos[0], seat.z - inst.pos[1]),
    activity: seat.defaultAction,
    seatType: seat.seatType,
    enteredAt: nowSec,
    leavingToPool: false,
    walk: {
      waypoints: [[...inst.pos], [seat.x, seat.z]],
      t: 0,
      dur: 2.4,
      finalFacing: seat.facing,
      kind: 'return_to_lounge',
    },
  }
  state.loungeBots.push(returningBot)
  state.lastEventText = `${inst.botName} 完工回休闲区 · 最久休憩 Bot 已退入候场池`
  return returningBot
}

function sampleWaypoints(waypoints, u) {
  if (waypoints.length === 2) {
    const [a, b] = waypoints
    return {
      x: a[0] + (b[0] - a[0]) * u,
      z: a[1] + (b[1] - a[1]) * u,
      dx: b[0] - a[0],
      dz: b[1] - a[1],
    }
  }
  const seg = u < 0.42 ? 0 : 1
  const localU = seg === 0 ? u / 0.42 : (u - 0.42) / 0.58
  const a = waypoints[seg]
  const b = waypoints[seg + 1]
  return {
    x: a[0] + (b[0] - a[0]) * localU,
    z: a[1] + (b[1] - a[1]) * localU,
    dx: b[0] - a[0],
    dz: b[1] - a[1],
  }
}

/**
 * Advance all walking choreography transitions (dispatched bots, returning bots, hidden-pool door swaps).
 */
export function tickChoreography(state, dt, nowSec) {
  let changed = false

  for (const inst of state.instances) {
    if (!inst.walk) continue
    inst.walk.t += dt / inst.walk.dur
    const u = Math.min(1, inst.walk.t)
    const ease = 1 - Math.pow(1 - u, 3)
    const pt = sampleWaypoints(inst.walk.waypoints, ease)
    inst.pos[0] = pt.x
    inst.pos[1] = pt.z
    if (Math.hypot(pt.dx, pt.dz) > 0.01) inst.facing = Math.atan2(pt.dx, pt.dz)
    if (u >= 1) {
      const last = inst.walk.waypoints[inst.walk.waypoints.length - 1]
      inst.pos = [...last]
      inst.facing = inst.walk.finalFacing
      inst.walk = null
      inst.celebrateUntil = nowSec + 1.0
    }
  }

  for (let i = state.loungeBots.length - 1; i >= 0; i--) {
    const lb = state.loungeBots[i]
    if (!lb.walk) continue
    lb.walk.t += dt / lb.walk.dur
    const u = Math.min(1, lb.walk.t)
    const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2
    const pt = sampleWaypoints(lb.walk.waypoints, ease)
    lb.pos[0] = pt.x
    lb.pos[1] = pt.z
    if (Math.hypot(pt.dx, pt.dz) > 0.01) lb.facing = Math.atan2(pt.dx, pt.dz)
    if (u >= 1) {
      if (lb.leavingToPool) {
        state.loungeBots.splice(i, 1)
        state.hiddenIdlePool.push({
          id: lb.id,
          botId: lb.botId,
          name: lb.name,
          ownerId: lb.ownerId,
          agentKind: lb.agentKind,
          model: lb.model,
          tint: lb.tint,
          cli: lb.cli,
          cliOutdated: lb.cliOutdated,
          tier: lb.tier,
          concurrency: lb.concurrency,
        })
        changed = true
      } else {
        const last = lb.walk.waypoints[lb.walk.waypoints.length - 1]
        lb.pos = [...last]
        lb.facing = lb.walk.finalFacing
        lb.walk = null
      }
    }
  }

  return changed
}
