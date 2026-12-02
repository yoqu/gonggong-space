# 共工（Gonggong）开发约定

文档索引：`docs/README.md`（每份文档的用途与状态；`docs/archive/` 只在追溯来由时按路径读）。领域现行决定见 `docs/domains/`。

需求：`docs/AI 团队工作区指挥平台 需求规格说明书（v1.0） .md`；计划与决策：`docs/plan/P1-开发计划.md`；ACP 事实：`docs/plan/acp-research.md`；原型：`docs/原型UI-AI 对话 agent系统界面设计方案/*.dc.html`（界面以原型为准）。

## 结构
- `packages/protocol` 全部线上契约（zod）。`fixtures/*.json` 是 daemon 协议的共享样例，TS 与 Rust 都要能往返。
- `apps/server` Fastify + Drizzle + PostgreSQL。`src/modules/<domain>/` 按领域组织路由与服务；`src/db/schema.ts` 唯一表定义。
- `apps/web` React + Vite。`src/ui/` 设计系统组件；`src/features/<domain>/` 按领域组织页面与组件。
- `crates/gonggong` Rust daemon + `gg` CLI。
- `e2e/` Playwright 端到端（真实 server + web + daemon + agent）。

## 命令
- `pnpm db:up` 启动项目内 PostgreSQL（端口 54329，不碰系统服务）
- Rust 用 rustup 装：`rust-toolchain.toml` 固定的版本只对 rustup 的 `cargo` 生效，它的 `cargo` 要排在 Homebrew `rust` 前面（brew 装的 rustup 在 `$(brew --prefix rustup)/bin`，官方脚本装在 `~/.cargo/bin`；`cargo --version` 应是固定版本），否则用的是 Homebrew 版、与 Jenkins 不一致
- `pnpm check`（推送前自检：文件体积（`scripts/check-size.mjs`：新文件 ≤1000 行，超限旧文件记在 `scripts/size-baseline.json` 只许变小，变小后 `--update`）+ typecheck（增量）+ lint + 按改动文件名/所在模块选的测试文件，`--all` 跑全量）；`pnpm -r test`、`cargo test --workspace`、`pnpm typecheck`、`pnpm lint`（biome）
- HTTPS 开发：`bash scripts/dev-cert.sh` 生成自签证书并打印 `GONGGONG_TLS_CERT/GONGGONG_TLS_KEY`，daemon 默认接受任意服务器证书（绑定即用），要校验时 `gg login` 加 `--fingerprint <sha256>` 或 `--ca-file <pem>`（见 `docs/plan/安全说明.md`）
- 双机：`scripts/peer-setup.sh` 设置后，`pnpm check` 自动把一半测试交给对端 Mac 同时跑；TDD 时重的单测用 `scripts/peer.sh <命令>` 在对端跑（对端不可用退出码 75，改在本机跑）。见 `docs/domains/双机构建.md`
- `pnpm e2e`；迁移：改 `schema.ts` 后 `pnpm --filter @gonggong/server db:generate`

## 多语言（zh 默认 + en）
- Gettext 风格：**中文原文即 key**，只维护英文词典；缺词条时回退中文。同一中文需不同英文时加上下文后缀 `'关闭#off'`（中文输出自动去掉）；web 各领域词典会合并，同 key 只能一个英文。占位 `{name}`，英文复数 `{n:item|items}`。
- TS 核心 `packages/protocol/src/i18n.ts`（`createTranslator`、`resolveLocale`、`I18nText`）；`protocolEn`（`i18n-en.ts`）放群事件消息等跨端文案。
- web：`import { t } from '<rel>/i18n'`，词条写在所在领域的 `en.ts`（`features/<d>/en.ts`、`ui/en.ts`…），`t()` 的 key 类型即词典 key，漏词条 typecheck 报错。语言存 `localStorage['gg.locale']`，切换即刷新；模块级常量可直接调 `t()`。
- desktop：`src/i18n`（复用 web 的 locale）。server：`src/i18n`，按请求 `Accept-Language` 经 AsyncLocalStorage 取语言，`fail(code, '中文 {x}', { x })` 自动翻译；群事件 `postEvent(ctx, groupId, key, params)` 存中文 body + `meta.i18n`，客户端按本地语言渲染。
- Rust：`gonggong::t!("中文 {x}", x = v)`，词条在 `crates/gonggong/src/i18n/en.rs`，测试扫描保证全覆盖；语言取 `GG_LANG` → `LC_ALL` → `LC_MESSAGES` → `LANG`。
- 给 AI agent 看的文本（提示词、工具描述与结果）不翻译。测试默认中文（web/desktop setup 固定 `gg.locale=zh`，e2e `locale: 'zh-CN'`）。

## 发版与部署
- 步骤见 `docs/发版手册.md`（服务端推 `gitlab main` 由 Jenkins 自动测试并部署正式环境；客户端 `scripts/release/ship.sh <版本>` 触发 Jenkins 构建、发布、校验）。发版和带数据库迁移的改动先确认。
- 公开仓库（GitHub）不写内部域名、IP、主机、Jenkins 任务与凭据名称：这些只放 GitLab 内部仓库 `tools/gonggong-ops`（含完整发版手册），本机 `.env.release` / `.internal-patterns` 由那里复制，`pnpm check` 会拦截。

## 规则
- **TDD**：先写失败测试（验收 → 集成 → 单元），再实现。切片完成 = 本切片测试全绿 + 全量不回归 + typecheck + lint。
- **铁律：小改动默认直接推**（姜维川 2026-10-19 定）：反馈单、小 bug、小需求这类小改动，`pnpm check` 全绿后直接提交并推送 `gitlab main` 与 `origin main`，不用再问。涉及数据库迁移、发版、跨多端的大功能，推送前仍先确认。
- **完成即自检**：推送前跑 `pnpm check`（typecheck + lint + 按名选的测试，见 `scripts/check.sh`；`pnpm check --all` 跑全量），再审查一遍 diff 并修完问题。Jenkins 按包跑本次推送改到的测试（映射同 `scripts/check.sh`，判断不了的改动跑全量），每晚全量兜底；挂了由提交人立即修。并行子代理只跑本包测试，合并后由集成者跑一次 `pnpm check`。改 `apps/web/src/ui/` 等共享代码时，同时检查所有使用方（desktop 复用 web 组件）。机器负载高时并行测试会偶发超时，失败用例要单独重跑确认，不能直接忽略。
- daemon 集成测试写在 `crates/gonggong/tests/it/`（合成一个测试二进制）；只有改进程级状态（环境变量、全局 tracing）或用暂停时钟测全局 HTTP 客户端超时（tls）的测试才单独放 `tests/*.rs`。
- 服务端测试用 `test/support/db.ts` 的 `createTestDb()`（每个文件独立数据库），用 `test/support/app.ts` 的种子助手造数据，不要依赖其他切片的 HTTP 流程。
- 协议变化：先改 `packages/protocol`，daemon 消息同步加 fixture 并更新 `crates/gonggong/src/protocol/`。
- 代码、注释、标识符用英文；界面文案用中文，与原型一致。注释非必要不写，只解释「为什么」。
- 保持精简：不引入未使用的抽象、不加兜底分支掩盖错误、不改与需求无关的代码。
- 界面不写标语、辅助说明和次要标签；界面离开它们就看不懂时，改布局而不是补文字。
- 每个决定都选能同时提升用户体验（UX）、开发体验（DX）和 Agent 体验（AX）的方案，且不破坏现有功能。
- 引入新依赖前用 `npm view` / `cargo search` 核实最新版本并查官方文档，禁止凭记忆写 API。
- 文档站：`website/en/` 是中文站的英文镜像，已被 `.ignore` 排除在搜索外；改 `website/<路径>` 时同步改 `website/en/<同路径>`。
- 文档：方案做完即 `git mv` 到 `docs/archive/<年月>/` 并更新 `docs/README.md`；仍有效的结论写进 `docs/domains/`，过程留在提交记录。
- 不提交生成的迁移冲突：并行切片若都改了 schema，由集成者合并后重新生成。
