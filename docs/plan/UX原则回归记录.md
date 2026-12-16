# UX 原则回归记录

由「每晚 UX 原则回归」维护：对照 8 条用户体验原则全量核查 Web、Desktop（Tauri）、Server/Protocol 与 Rust CLI/Daemon，当轮以 TDD 优先修复高优问题并沉淀验收记录，遗留待办供后续跟进。

> 边界说明：另有动效回归任务负责动画与过渡检查，本记录不涉及 `motion.css`、`presence.ts` 及 CSS `transition`/`animation`/`@keyframes` 改动；本轮零数据库迁移（`schema.ts` 未变更），未发布客户端安装包。

---

## 2026-12-16（晚间轮次）每晚 UX 原则回归（共字君）

### 1. 基线与审查范围
- **基线提交**：`gitlab/main` `926b1b72`（分支 `ux/nightly-2026-12-16-pm`）
- **优先聚焦范围**（近 3 天高频新增且前序未覆检流程 + 遗留待办）：
  - **个人模式（Slice 1）**：`apps/server/src/modules/personal/projects.ts`、`apps/web/src/features/personal/`（`store.ts`、`ArchivedTasksModal`、`PersonalSidebar`、`PersonalSidebarRows`、`ProjectDialog`、`BotModelPickers`）与 `TaskShareDialog`
  - **作品、版本历史与设计系统（Slice 2）**：`ArtifactTab`、`PageRail`、`Canvas`、`VersionHistoryPanel`、`RestoreVersionDialog`、`SaveVersionDialog`、`versionTimeline`、`ImportDesignDialog`、`DesignSystemsView`、`PluginLayer`、`PluginList`（清零上午轮次遗留「同团队设计系统导入无重名提醒」待办）
  - **动态未读栏与弹窗确认一致性（Slice 3）**：`ActivityList`、`ActivityThreads`、`Sidebar`、`SidebarExtras`、`TakeoverDialog`、`TeamManagePage`、`SyncModeTab` 及全站删除确认标题统一
  - **Rust CLI 交互安全（Slice 4）**：`crates/gonggong/src/{main.rs,provider_cli.rs,i18n/en.rs}`（`gg logout` 确认提示与 `gg provider` 同名 Bot 消歧）
- **验证方式**：多路并查 → Gemini（`agy -p`）方案与文案顾问 → TDD 先行 4 切片修复 → 隔离库 `gonggong_ux1216_pm` 起真实 Server + Vite Web + Playwright（桌面 `1440×900` & 窄屏 `390×844` × 浅/深色）端到端走查 ＋ `gg` CLI 实测 → GPT（`codex exec -s read-only`）diff 审查及 TDD 二次修复 → `bash scripts/check.sh --all --local` & `rtk bypass pnpm lint` 全绿。

### 2. 统计总表
- **改动规模**：`76` 个代码与测试文件（`+3,248 / -641` 行）＋ 本记录文档；`4` 个源码修复切片 + `1` 个 GPT 审查二次修复提交 + `1` 个文档提交
- **分类修复覆盖（共 5 组模块，含 GPT 审查闭环）：**
  - 按 8 条原则分布：原则 #1（系统能判断的，不留给用户）4 组 · 原则 #2（此刻没用的，就不出现）6 组 · 原则 #3（能替人做的，就直接做）4 组 · 原则 #4（同一件事，处处一样）9 组 · 原则 #5（按下去有回应，再按能收回）8 组 · 原则 #6（不打断人手上的事）6 组 · 原则 #7（常用的好做，会丢东西的难误碰）7 组 · 原则 #8（界面自己说明自己）7 组
- **历史积压清零**：上午轮次遗留项「`设计系统页（DesignSystemsView）` 同名创建检测与覆盖引导」已在本轮清零
- **验证摘要**：
  - `pnpm -r typecheck`（7/7 包）、`rtk bypass pnpm lint`（Biome 0 errors）、`node --test tools/*.test.mjs`（37/37，含 `repo-hygiene` 7/7）全部通过
  - JS/TS 单测全绿（`638` 文件 / `6,816 passed, 1 skipped`）：`protocol` `33 文件 / 629 passed`、`desktop` `17 文件 / 136 passed`、`web` `354 文件 / 3,905 passed`、`server` `234 文件 / 2,146 passed, 1 skipped`；含 `tools` 共 `6,853 passed`
  - Cargo 全绿（`1,031 passed, 0 failed, 5 ignored`）：`gonggong` `1,007 passed / 5 预置 #[ignore]`（`--lib` 547、`--bin gg` 7、`tests/it` 418 等）、`gonggong-desktop` `24 passed`
  - Playwright 真实 Server + Web 走查（隔离库 `gonggong_ux1216_pm`，桌面 `1440×900` & 窄屏 `390×844` × 浅/深色）10 项全流程＋CLI `gg logout` / `gg login` 实测通过并目检 10 张截图
  - 边界与安全：`schema.ts` / `drizzle` / `motion.css` / `presence.ts` / `glide.ts` / `.css` 零改动，diff 无内网域名或凭据泄露

### 3. 已落地提交
- `01977ffb` — `fix(personal): include archived projects, harden project dialog and share guards`
- `bf08914c` — `fix(artifacts,works,plugins): single-step safe restore, dock rail reopen and duplicate design system guard`
- `e837ad4a` — `fix(web): unify unread bars, primary confirm variants and deletion dialog titles`
- `448af658` — `fix(cli): add logout confirmation prompt and duplicate bot name disambiguation`
- `b02c852e` — `fix(web,server): address codex review on overwrite guard, mention scope, archived sync and version labels`

### 4. 分切片问题清单、改法与验收结果

#### 一、个人模式与分享协作（Slice 1）

| 编号 | 级别 | 原则 | 位置 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `P-01` | **P1** | #1, #5, #8 | `personal/projects.ts` / `personal/store.ts` / `ArchivedTasksModal.tsx` | 服务端 `getBootstrap` 仅返回未归档项目，前端也无「已归档项目」入口且标题误作「已归档对话列表」；报错复用全局 `error`、`busyId` 期间可关闭弹窗 | `includeArchived=true` 时计入并下发已归档项目；拆 `archivedProjects` 与 `archivedError`；改标题为「已归档」，分「已归档项目 / 已归档对话」展示，加 `Loading`/`Alert` 重试与 `busyId` 关窗锁 | 打开「已归档」可同时恢复/永久删除项目与对话，计数字段一致 |
| `P-02` | **P1** | #2, #5, #6, #7 | `PersonalSidebar.tsx` / `PersonalSidebarRows.tsx` | 列表加载期显「没有进行中或待处理的对话」、报错复用空态无重试；筛选空态未隐藏空项目分组头；回车+失焦重命名重复发包、失败清草稿；「移至项目」空菜单项；归档无撤销且保留已失效筛选 | 加载态显示 `Spinner`、报错显 `Alert retrying`；空筛选态隐藏项目分组并给出「查看全部」；加 `savingRef` 锁、失败保留草稿、屏蔽 `aria-label` 与文案统一「对话名称」；归档加 `撤销#undo` Toast 并重置 `useShellMode` 选中项目；统一「要……吗？」删除标题 | 重命名失败草稿保留；归档弹窗可一键撤销；空子菜单不出现 |
| `P-03` | **P1** | #5, #6, #8 | `ProjectDialog.tsx` / `BotModelPickers.tsx` | WS 推送刷新机器/Bot 时 `[open, project, ...]` 依赖重置整表单草稿；关闭无脏草稿保护；IME 组字回车误提交；目录浏览器与主选区共享 `pickedMachine`、目录加载失败显「没有子目录」且缺重试；目录选择按钮禁用无原因说明 | 缩窄初始化依赖至 `[open, project?.id]`；接入 `useDiscardGuard`；`Enter` 过滤 `composing` / `keyCode === 229`；将 `pickedMachine` 下沉到 `SingleDirBrowser` 内部状态；目录失败直显 `<Alert retrying>` 而非空目录态；禁用目录按钮补 `title` 说明 | WS 推送不丢表单输入；中文输入法敲回车不误新建；目录报错可原地重试 |
| `P-04` | **P2** | #2, #4, #6 | `TaskShareDialog.tsx` / `en.ts` | 有备注未保存直接关闭无保护；仅有产物无 Bot 回复或仅 1 个产物时仍暴露无用分段切换与单选下拉；产物预览正文与下方说明重复 | 接入 `useDiscardGuard` 保护 `note` 草稿；`!botReplies.length && artifacts.length > 0` 隐藏分段器；单产物隐藏 `<Select>`；去除重复预览文本 | 关闭有备注分享弹窗先二次确认；单产物界面简洁无多余下拉 |

#### 二、作品、画布版本历史与设计系统（Slice 2）

| 编号 | 级别 | 原则 | 位置 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `A-01` | **P1** | #1, #5 | `ArtifactTab.tsx` / `PageRail.tsx` | 浮窗 AI 对话点「收回左侧栏（`dock()`）」时若右侧/左侧栏此前已收起，浮窗消失而栏未重新打开，AI 对话骤然不可见 | `dock()` 自动重新展开 `PageRail`，并将 `LOG_KEY` 同步切换至 `'chat'` | 收起侧栏后在浮窗点「收回左侧栏」，侧栏立即恢复并聚焦「AI 对话」 |
| `A-02` | **P1** | #4, #6, #7, #8 | `RestoreVersionDialog.tsx` / `SaveVersionDialog.tsx` / `versionTimeline.ts` / `ArtifactTab.tsx` / `en-versions.ts` | 无协作者与后续改动时仍强制两步弹窗；检测中展示「继续还原」禁用态误导；`SaveVersionDialog` 缺 `useDiscardGuard` 且编辑不消错；「还原前自动备份 / 还原自 xxx」硬编码中文 | 检测中展示禁用的「检测中…」加载主按钮；`!hasConflict` 时直入单步「要还原到{name}吗？」；`SaveVersionDialog` 接入丢弃保护与改字消错；新增 `localizeVersionText` 并在 `ArtifactTab` 只读横幅同步本地化 | 无冲突版本一步确认还原；有冲突保留两步保护；中英文历史标签一致 |
| `D-01` | **P1** | #1, #3, #7, #8 | `ImportDesignDialog.tsx` / `DesignSystemsView.tsx` / `plugins/en.ts` | 同团队可导入完全同名的设计系统且无重名提示或覆盖入口（上午轮次遗留待办）；编辑改名或老群升级冲突时无提示 | 提取并导出一套 `deriveDesignTitle`；基于 `useTeamDesignSystems` 大小写无关比对团队已有名称：高权限者提示并给出「覆盖同名设计系统」，低权限提示换名；详情重命名与群级升级同补重名提示 | 导入同团队重名设计系统立即提示并提供安全覆盖或改名指引 |
| `U-01` | **P2** | #4 | `PageRail.tsx` / `Canvas.tsx` / `removal.ts` / `PluginLayer.tsx` / `PluginList.tsx` / `en*.ts` | 画布删除页面/区域/连线与插件删除弹窗混用「移除 / 删除 xxx？」与无问句标题 | 全部统一为「要……吗？」问句标题并同步对应 `en*.ts` 词典 | 全画布与插件区删除确认框标题句式 100% 一致 |

#### 三、动态未读栏与弹窗语义统一（Slice 3）

| 编号 | 级别 | 原则 | 位置 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `N-01` | **P1** | #2, #4, #5 | `ActivityList.tsx` / `ActivityThreads.tsx` / `Sidebar.tsx` | 「动态 → 话题」的未读条放进滚动区内部导致下滑丢失；`定位未读` 与 `noteHref` 未映射个人任务 `/tasks/:id`，导致跳过当前页失灵；`Sidebar` 无未读（`unreadGroups.length === 0`）开启筛选时仍显无用「定位未读 / 全部已读」 | `ActivityThreads` 通过 `onUnreadStateChange` 复用 `ActivityList` 吸顶 `.sidebar__unreadbar`（共享 `bulk` 防重入锁），仅独立挂载时保留兜底工具栏；统一 `noteHref` 识别 `/tasks/:id`；`Sidebar` 零未读时隐藏操作按钮 | `话题` 吸顶栏与「全部」一致、`/tasks/:id` 下「定位未读」准确跳下一条 |
| `C-01` | **P1** | #4, #7 | `SidebarExtras.tsx` / `Sidebar.tsx` / `TakeoverDialog.tsx` / `TeamManagePage.tsx` / `SyncModeTab.tsx` | 非破坏操作「全部标为已读」「接管共享群」「移交团队」「切换同步模式」套用了危险红色确认按钮；`ReadAllDialog` 未传 `disabled` 在无未读时仍响应 `Shift+Esc` 弹窗 | 全部改用 `ConfirmActionDialog variant="primary"`；`ReadAllDialog` 在 `!hasAnyUnread` 时 `disabled` 忽略 `Shift+Esc` 且统一标题「要全部标为已读吗？」 | 4 类非破坏操作呈现主色蓝色按钮；无未读按 `Shift+Esc` 不误弹窗 |
| `U-02` | **P2** | #4 | `DeleteScheduleDialog.tsx` / `SkillLayer.tsx` / `CliConnect.tsx` / `GitAccessPanel.tsx` / `MyListings.tsx` / `MySecrets.tsx` / `SecretLayer.tsx` | 定时任务、技能、连接器、Git 访问、插件市场与密钥管理共 7 处破坏操作确认标题缺「要……吗？」问句前缀 | 全部统一为「要……吗？」并更新对应 `en.ts` 与测试断言 | 全站破坏操作确认标题句式与英文问句统一 |

#### 四、Rust CLI 交互安全与消歧（Slice 4）

| 编号 | 级别 | 原则 | 位置 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `R-01` | **P1** | #1, #7 | `crates/gonggong/src/main.rs` | `gg logout` 会静默解除本机与服务器绑定、令所有本地 Bot 立即离线且无确认；未绑定机器执行也会困惑用户 | `gg logout` 新增 `-y/--yes` 参数与 `[y/N]` 确认（非交互拒绝执行并提示 `--yes`）；未绑定机器直接输出 `当前未绑定任何服务器，无需退出登录` 并以 exit 0 退出 | 交互输入 `n` 中止解绑、非 TTY 必须带 `--yes`、未绑定直接友好返回 |
| `R-02` | **P1** | #1, #8 | `crates/gonggong/src/provider_cli.rs` / `i18n/en.rs` | 多个同名共享 Bot 共存时 `gg provider <名称>` 使用 `.find()` 静默命中第一个 | 抽 `resolve_provider_bot`：优先按 Bot ID 精确匹配，按名称匹配发现多条时报错列出全部候选 `Bot ID` 并提示可用 `gg bots` 查看 | 同名 Bot 不再静默错配，报错明确给出可复制 ID 与指引 |

### 5. Gemini（`agy -p`）顾问采纳与取舍
- **采纳项**：
  1. **个人模式细节**：`SingleDirBrowser` 隔离内部机器状态避免污染主选单、补充重命名与归档操作锁防止并发状态错乱、禁用目录选择按钮补充原生提示、无用 `移至项目` 子菜单空态隐藏、`TaskShareDialog` 对无 Bot 回复或单产物时的冗余控件收起。
  2. **版本历史与设计系统**：无冲突单步安全还原、检测中按钮态收敛为「检测中…」、`SaveVersionDialog` 脏草稿拦截与输入消错、团队设计系统大小写无关重名检查。
  3. **未读与确认细节**：`ReadAllDialog` 主色确认及零未读禁用 `Shift+Esc` 快捷键、`Sidebar` 空未读时收敛动作按钮、CLI `gg logout` 确认与 `gg provider` 重名消歧。
- **取舍说明**：
  1. 拒绝为 `ActivityList`「全部」Tab 强加二次确认弹窗：保持列表工具栏与吸顶栏高频批操作轻量无阻断（#6），仅在会永久丢状态或全局副作用较高的「侧栏全局全部已读」「CLI 退登」「设计系统覆盖」处设防。

### 6. GPT（`codex exec`）Diff 审查结论与闭环
- **审查范围**：`codex exec -s read-only` 审查 4 个源码切片全量 diff（75 文件）。
- **采纳修复并完成 TDD 闭环的真问题（提交 `b02c852e`）：**
  1. **P1 破坏性覆盖风险** (`ImportDesignDialog.tsx` + `designSystems.ts`): 点击「覆盖同名设计系统」直接发送 `PATCH` 无确认且会残留旧 `tokensCss` / `description`，同时底部主按钮「导入」在可覆盖时仍允许重复创建 → 接入 `AlertDialog`（「要覆盖团队设计系统「{name}」吗？」/「确认覆盖」），无新 `DESIGN.md` 时清空 `tokensCss: null` 与 `description: ''`（服务端同步清理失效旧 tokens），并禁用重复主提交。
  2. **P1 跨筛选范围误清未读** (`ActivityList.tsx`): 「@我」Tab 未读条显示筛选计数，原「全部已读」却调用全局 `/notifications/read-all` 误清普通通知与无关话题 → 新增 `readMentions` 仅按当前可见 `@我` 通知与折叠/被提及话题逐条标已读，不波及非 `@` 项与普通话题。
  3. **P2 远端归档计数漂移** (`personal/store.ts`): 尚未打开过「已归档」弹窗（`!archivedLoaded`）时，若另一端恢复/删除已归档项目或对话，本地 `archivedCount` 不递减 → 增加缺失 ID 的静默 `/personal/bootstrap` 同步校正计数。
  4. **P2 用户自定义名称误翻译** (`versionTimeline.ts` / `ArtifactTab.tsx`): 仅按字符串前缀翻译导致用户手动命名为「还原前自动备份」在英文 UI 被强行改译 → 限制仅 `kind !== 'manual'` 系统版本执行本地化，保留手动命名原样。
  5. **P3 文案与注释一致性** (`PersonalSidebarRows.tsx` / `RestoreVersionDialog.tsx`): 将项目归档提示从容易误解为解除关联的「其中对话已移至『最近』」校准为「其中对话可在『最近』查看」；同步更新 `RestoreVersionDialog` 注释以匹配安全单步还原逻辑。
- **取舍说明**：GPT 指出「`ActivityList` 全部 Tab 建议同侧栏加二次确认」——经评估「动态 → 全部」仅针对当前消息通知清单且本身已是动态汇总面板（高频查看/已读情景），侧栏与热键则是跨群全局未读清零（已通过 `ReadAllDialog` 加锁确认）；两者保留区分以兼顾 #6 效率与 #7 防误触，并在待办中留待产品侧拍板。

### 7. 待拍板事项
- 本轮**无**阻塞上线或涉及数据库迁移的改动（零 `schema.ts` / `drizzle` 变更，未发布客户端版本）。
- **2 项非阻塞交互一致性问题供群内确认**：
  1. （延续上午未决）`UsagePage` 在 `0 0 轮` 空态时，管理员端顶栏是否隐藏「`models.dev · N 模型定价`」入口并收敛至系统设置。
  2. `ActivityList`「全部」Tab 工具栏「全部已读」是否需要与侧栏 `ReadAllDialog` 统一为显式二次确认弹窗，还是保持列表内一键批处理。

### 8. 本轮更新后的遗留待办

| 页面 / 范围 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- |
| `用量页（UsagePage）` | 团队 `0 0 轮` 空态时管理员端顶栏仍暴露模型定价同步胶囊按钮 | 若群内拍板确认收敛，则在 `!totalRuns && !hasCost` 时折叠至系统设置菜单 | 空态顶部仅保留有效状态信息 |
| `动态面板（ActivityList）` | 「全部」Tab 全部已读直接执行，与侧栏 `ReadAllDialog` 确认方式存在差异 | 如确认需全局一致防误触，为「全部」与「话题」全部已读补统一轻量确认或撤销 Toast | 全部已读操作范围明确且交互一致 |
| `在线 Bot 实机与 Tauri 桌面窗体` | 隔离库演练尚无长期在线真实 Agent 对话流与原生 macOS/Windows Tauri 窗口点击走查 | 下轮结合在线测试 daemon 与真实客户端构建补充全链路桌面窗口走查 | 覆盖在线 Bot 运行回执与桌面原生壳体交互 |

---

## 2026-12-16 每晚 UX 原则回归（共字君）

### 1. 审查原则（8 条用户体验原则）
1. **#1 系统能判断的，不留给用户**
2. **#2 此刻没用的，就不出现**
3. **#3 能替人做的，就直接做**
4. **#4 同一件事，处处一样**（用词、按钮位置、确认方式、图标）
5. **#5 按下去有回应，再按能收回**（即时反馈、提交锁、错误重试、撤销）
6. **#6 不打断人手上的事**（少弹窗、少抢焦点、不清草稿、输入法保护）
7. **#7 常用的好做，会丢东西的难误碰**
8. **#8 界面自己说明自己**（对比度、空/加载/错误态、去内部术语）

### 2. 基线与审查范围
- **基线提交**：`gitlab/main` `37bc754d`（分支 `ux/nightly-2026-12-16`，已变基合入最新 `gitlab/main` `39e65944`）
- **重点范围**：
  - 近 3 天高频提交模块：作品治理与回收站（`works`/`artifacts`/`plugins`/`WorkMembersPage`）、飞书免审扫码与附件上传引导（`feishu`/`bots`）、独立工作区与 Git/同步冲突流（`workspaces`/`git`/`desktop`）、用量核算与动态列表（`usage`/`activity`）
  - 往期（`2026-11-30` 历史记录）4 项可执行遗留积压：`FilesTab` 全量文件树对比失败提示、冲突预览 `ConflictDialog` 错误重试、知识库回滚非破坏按钮配色、`usage/query.ts` 死代码清理
  - 首次系统性审校 `crates/gonggong` CLI/Daemon 与 `apps/server` 用户可见错误信息
- **验证方式**：四路并行审计 → Gemini（`agy -p`）方案与文案顾问 → TDD 先行四切片修复 → 隔离库 `gonggong_ux1216` 起真实 Server+Web + Playwright（桌面 `1440×900` & 窄屏 `390×844` × 浅/深色）走查 → GPT（`codex exec -s read-only`）diff 审查并二次 TDD 修复 → `pnpm check` & `rtk proxy pnpm lint` 全绿。

### 3. 统计总表
- **改动规模**：`194` 个代码与测试文件（`+8,173 / -2,393` 行）＋ 本记录文档；`4` 个源码修复切片 + `1` 个 GPT 审查二次修复提交 + `1` 个文档提交
- **分类修复覆盖（共 28 组修复模块：P0 1 组 · P1 23 组 · P2 3 组 · P3 1 组）：**
  - 按 8 条原则分布（多原则叠加计数）：原则 #1（系统能判断的，不留给用户）3 组 · 原则 #2（此刻没用的，就不出现）4 组 · 原则 #3（能替人做的，就直接做）2 组 · 原则 #4（同一件事，处处一样）10 组 · 原则 #5（按下去有回应，再按能收回）19 组 · 原则 #6（不打断人手上的事）11 组 · 原则 #7（常用的好做，会丢东西的难误碰）13 组 · 原则 #8（界面自己说明自己）13 组
- **历史积压清零**：`4 / 4` 全部清零（`FilesTab` 全量对比失败重试、`ConflictDialog` 预览错误重试、`KnowledgeHistory` 主色回滚、`usage/query.ts` 死表达式清理）
- **验证摘要**：
  - `pnpm -r typecheck`（7/7 包）、`rtk proxy pnpm lint`（2,507 文件 0 errors）、`node --test tools/*.test.mjs`（37/37，含 `repo-hygiene` 7/7）全部通过
  - 工作区 JS/TS 单测全绿（共 `6,689 passed, 1 skipped`）：`protocol` `32 文件 / 617 passed`、`desktop` `17 文件 / 136 passed`、`web` `350 文件 / 3,827 passed`、`server` `228 文件 / 2,109 passed`（1 项预置跳过为可选内部 `dw` 插件）；含 `tools` 共 `6,726 passed`
  - Cargo 工作区全绿（`RUST_TEST_THREADS=4 bash scripts/check.sh --all --jobs cargo`，共 `1,028 passed, 0 failed, 5 ignored`）：`gonggong` `1,004 passed / 5 预置 #[ignore]`（`--lib` 546、`--bin gg` 5、`tests/it` 418、`terminal` 14、`tls` 8、`terminal_acceptance` 3、`artifact_screens` 2、`git_calls`/`html_render`/`i18n`/`nofile`/`provider_logs`/`snapshot`/`workspace_cancel`/`workspace_submodules` 各通过）、`gonggong-desktop` `24 passed`
  - Playwright 真实 Server+Web 走查（隔离库 `gonggong_ux1216`，桌面 `1440×900` & 窄屏 `390×844` × 浅/深色）验证 9 张截图全中文渲染、对比度、弹窗锁定与主色/危险按钮状态
  - 边界确认：`schema.ts` / `drizzle` / `motion.css` / `presence.ts` / 动效文件零改动，diff 无内网域名或凭据泄露

### 4. 已落地提交
- `cd79ff22` — `fix(server,cli): localize user-facing errors, support bare workspaces --delete and prune worktrees on revoke`
- `c99d8213` — `fix(desktop): preserve loaded logs, surface workspace/overview sync retries and isolate workspace counts`
- `16002a3e` — `fix(web): harden works, git, isolated workspaces and knowledge UX flows`
- `404b2199` — `fix(web): add discard guards, retry states and primary confirms across bots, feishu and admin views`
- `80c73fbf` — `fix(cli,desktop,web): address codex review on empty delete target, level-switch logs and retry state`
- 本记录提交（分支最新 HEAD）— `docs(ux): record 2026-12-16 nightly UX regression audit and fixes`

### 5. 本轮已修清单

#### 一、作品、产物、设计系统与人员治理（Slice 1）

| 编号 | 级别 | 原则 | 页面/模块 | 现象 | 改法 | 验收标准 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `W-01` | P0 | #5, #8 | `share.tsx`（`ShareDialog` / `QrDialog`） | `loadShare` 失败时静默兜底为 `{ enabled: false }`，误导用户分享未开启且无重试 | 改为区分 `loading`/`error`/`share` 状态；首载显示 `<Spinner>`，失败显示 `<Alert onRetry retrying>` | 分享/扫码弹窗读取失败保留错误态并提供「重试」，单测通过 |
| `W-02` | P1 | #1, #5 | `WorksPage.tsx` | 恢复或移入回收站后侧栏 `回收站` 角标未刷新；`trash` 过滤未用多团队响应选择器 | 恢复/删除后同步更新 `trashCount`；`openTeamOf` 改响应式订阅 | 恢复或删除作品后侧栏角标实时更新 |
| `W-03` | P1 | #7 | `share.tsx` | 移交作品所有权无二次确认且进行中可误关弹窗 | 接入 `ConfirmActionDialog`（「要将所有权移交给 {name} 吗？」），`transferBusy`/保存期间锁定关闭，团队成员加载失败补 `<Alert onRetry>` | 移交需确认且在途不可关闭，团队成员加载失败可重试 |
| `W-04` | P1 | #4, #7 | `WorksPage.tsx` / `WorkTrashView.tsx` / `ArtifactTab.tsx` / `ArtifactShell.tsx` | 移入回收站提示与标题跨页不一致（仍写「删除产物」）；提示文案误写「团队可见」「创建人」 | 统一为「移入回收站」与「要将「{title}」移入回收站吗？」/「要彻底删除「{title}」吗？」；`WorkEditor` 与 `share.tsx` 统一用「公开」「所有者、文档管理员」 | 作品与画布菜单/确认弹窗文案与权限说明完全一致 |
| `W-05` | P1 | #5, #6 | `ArtifactShell.tsx` / `ArtifactTab.tsx` | 壳层重命名需双击、失焦丢改动、失败清草稿；「创建副本」无防连点锁；`SearchField` 回车缺 Safari IME 229 防护 | `ShellTitleField` 对齐单击/失焦自动保存/失败保留草稿；`duplicatingRef`+菜单禁用锁；`ui/form.tsx` 补 `e.keyCode === 229` | 标题重命名失败不丢输入、中文输入法回车不误触、副本请求不可重入 |
| `W-06` | P1 | #3, #5, #6, #7 | `DesignSystemsView.tsx` / `ImportDesignDialog.tsx` | 团队设计系统保存后仅部分字段同步、重载失败覆盖列表、无方案未填 URL 无自动补全 `https://`、编辑关闭缺草稿保护 | 抽 `syncFields` 全量同步、`!loaded && error` 才整页报错、`saveTeam` 空标题拦截、`normalizeDesignUrl` 失焦与提交自动补 `https://`、接入 `useDiscardGuard`、`sysadmin` 纳入可编辑权限 | 保存后卡片/详情同步、输入 `example.com` 自动补全、未保存关闭先确认 |
| `W-07` | P1 | #5, #7 | `DesignSystemPanel.tsx` / `DesignSystemPicker.tsx` / `MoveDialog.tsx` / `CreationSheet.tsx` | 「套用预设」「交给 AI」非破坏确认框误用红色按钮；预设加载失败静默；保存/套用/移动/新建均缺按钮转圈或关闭锁 | 非破坏 `ConfirmActionDialog` 改为 `variant="primary"`；预设加载失败补 `<Alert onRetry>`；细分 `busyKind` 与 `loading` 反馈 | 非破坏确认主按钮呈蓝色、所有在途按钮显示加载态并锁定关闭 |
| `W-08` | P1 | #5, #6, #7 | `WorkMembersPage.tsx` | `DocTypesDialog` 未改即可点「保存」且无丢稿确认；并发编辑不同成员共用单一 `busyId` | `dirty` 校验控制「保存」禁用并接入 `useDiscardGuard`；改 `Set<string>` `busyIds`；筛选空态补「清除筛选」 | 打开即点保存不可用、修改未保存关闭弹确认、并发改不同行互不阻塞 |

#### 二、工作区、Git、知识库与桌面端（Slice 3，含 3 项往期积压清零）

| 编号 | 级别 | 原则 | 页面/模块 | 现象 | 改法 | 验收标准 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `G-01` | P1 | #5, #8 | `FilesTab.tsx`（往期积压） | 全量文件树开对比失败时无错误条、且抹掉未提交标记（看似无改动）；子目录加载失败无重试 | `compare?.error` 在文件树顶部展示错误条与「重试」（`loading={compare.retrying}`）并保留 `<UncommittedMark />`；子目录错误条补「重试」(`reloadDir`) | 对比失败可见顶部重试条且不丢未提交标记，单测通过 |
| `G-02` | P1 | #5, #6, #7 | `ConflictDialog.tsx`（往期积压） | 冲突预览读取失败仅纯文本无重试；合并提交时可关弹窗、已选策略关闭无草稿确认、且正文重复标题 | `Preview` 升级 `<Alert onRetry retrying>` 且保留错误文本；`busy` 时锁定关闭、接入 `useDiscardGuard`；删去冗余正文 | 预览失败可原地重试，选完冲突策略关闭弹窗先确认 |
| `G-03` | P1 | #4, #5, #7 | `KnowledgeHistory.tsx` / `KnowledgeView.tsx`（往期积压） | 知识库可随时回滚却用红色危险按钮；加载失败仅纯文本按钮无 `retrying`；非满载常驻底部教程文字 | 回滚确认主按钮改 `variant="primary"`；`KnowledgeView` 错改 `<Alert retrying onRetry>`；删除统一「要删除「{title}」吗？」；仅 `full` 时提示上限 | 回滚按钮呈主色而非红色，知识库加载失败显示带转圈的重试条 |
| `G-04` | P1 | #2, #4, #5, #6 | `NewIsolatedWorkspaceDialog.tsx` / `IsolatedWorkspaces.tsx` / `WorkspacePicker.tsx` | 新建独立工作区未创建新分支仍露「基于分支或提交」、无子模块仍露联网选项、「选择此目录」易歧义；列表加载失败吞错、操作缺在途锁与恢复撤销、离线仍可新建 | `!newBranch` 隐藏基准 ref、`!hasSubmodules` 隐藏子模块联网项、目录按钮改「浏览…」、补 `busy` 关闭锁 + `useDiscardGuard` + IME 229；列表错改 `<Alert onRetry>`、逐行与切换独立 `loading`、离线禁用、移除改「移出列表」配 `撤销#undo` Toast | 表单随选项渐进披露，移出独立工作区可即时撤销恢复 |
| `G-05` | P1 | #5, #6, #7, #8 | `git/`（`BranchPopup`/`RefList`/`BranchesPane`/`CommitView`/`WorktreeView`/Dialogs）/`GitBar`/`GitTab` | 分支/Ref/改动/Worktree 重载失败缺重试或清掉已加载列表；提交/推送/新建分支/Worktree 缺在途锁与 IME 229 防护；`GitBar` 混写英文 `clone 中…`；`BotWorkspaceDialog` 常驻静态页脚 | 暴露 `fetching`/`reload` 并保留已加载数据；为提交/推送/清理/分支操作补 `loading`/`disabled` 与 `useDiscardGuard`；统一「要移除工作树…吗？」「克隆中…」「正在转为工作树…」；离线禁用工作区创建 | Git 各面板刷新失败不丢列表并可点击「重试」，弹窗支持 IME 与防丢确认 |
| `G-06` | P1 | #5, #8 | `apps/desktop`（`Workspaces.tsx`/`Overview.tsx`/`Logs.tsx`/`workspaces.rs`） | `Workspaces` 离线吞掉同步错误；`Overview` 拉取失败静默且 `Rebind` 无防连点；`Logs` 重试整块闪骨架屏并吞诊断卡片；Rust `summary` 未单独计数独立工作区 | `Workspaces` 非阻塞 `<Alert onRetry>`；`Overview` 暴露 `botsError`/`overviewError` 重试与 `Rebind` 锁；`Logs` 重试保留已加载条目；`workspaces.rs` 对 `isolated > 0` 独立显示 `独立 {n}` | 桌面端概览/工作区/日志断联均可见错误并原地重试，工作区摘要单列「独立」计数 |

#### 三、协议、服务端与 Rust CLI/Daemon（Slice 4，含 1 项积压清理）

| 编号 | 级别 | 原则 | 页面/模块 | 现象 | 改法 | 验收标准 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `S-01` | P1 | #8 | `packages/protocol/src/design-systems.ts` / `apps/server/src/modules/usage/query.ts`（往期积压） | 参考网站 URL 校验报错英文硬编码；`usage/query.ts` 遗留死表达式 `costUsdExpr`/`hasCostExpr` | `.url('参考网站地址格式不正确')` 配 `i18n-en`；删除无用表达式 | 协议校验支持中英双语，`usage/query.ts` 无死代码 |
| `S-02` | P1 | #1, #3, #4, #8 | `crates/gonggong`（`main.rs`/`revoke.rs`/`listing.rs`/`instance_prep.rs`/`cache.rs`/`submodule.rs`/`git_write.rs`/`tools.rs`/`en.rs`） | `gg workspaces --delete` 必须手动拼 `<GROUP/BOT>`，与 `gg doctor` 建议不符；吊销清理未删除 `local-wt` 且未剪枝过期 worktree；多处泄漏内部术语 `gitlink`/`args.onto`/`exit status` 与硬编码英文 | 无参 `--delete` 清理全部可删未用工作区（格式错给清晰例示）；`revoke` 清理并先执行 `git worktree prune`；内部术语本地化并配齐 `en.rs` 复数词条 | `gg workspaces --delete` 无参可执行，吊销彻底清理隔离工作区，Cargo/i18n 单测全绿 |
| `S-03` | P1 | #4, #8 | `apps/server/src/modules/`（`instances.ts`/`workspaces/*`/`works.ts`/`share.ts`/`move.ts`/`new-work.ts`/`designSystems.ts`/`feishu/*`/`webhooks/inbound.ts`/`bots/capabilities.ts`） | Daemon 透传英文/无参报错未随请求语言翻译；权限报错漏提「文档管理员」；「作品空间」「未命名作品」「自动选择」「我的设计」未本地化；飞书附件受限提示与链接粘连且缺操作引导 | 抽取 `translateKnown` 翻译已知 daemon 错误并保留动态 stderr；权限报错补「或文档管理员」；接入 `t()`/`zt()`/`zh()`；附件受限提示加空格并引导「更新权限」；统一「独立工作区目录」「正在运行或收尾」「当前群或私聊不支持共享工作树缓存」 | 英文头 `Accept-Language: en` 返回规范英文文案，飞书提示带空格与操作指引 |

#### 四、Bot 能力、飞书免审接入、用量与交互保护（Slice 2）

| 编号 | 级别 | 原则 | 页面/模块 | 现象 | 改法 | 验收标准 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `B-01` | P1 | #1, #2, #5, #6, #7, #8 | `BotPage.tsx` / `BotSettings.tsx` / `BotMemoryPanel.tsx` / `BotToolsPanel.tsx` / `BotSchedulePanel.tsx` | Bot 详情切页或切至「动态与用量」直接丢未保存设置；`usePlaces` 报错静默归为空列表；记忆与工具删除缺确认或防连点；禁用定时维护时仍显示只读表单 | 上报 `dirty` 并在切换 Tab/模式/弹窗前拦截提示；`usePlaces` 改 `<Spinner>` 与 `<Alert retrying onRetry>`；记忆/工具补在途锁、loading 及 `useDiscardGuard`；关闭维护时折叠频率与时区，时区默认取浏览器时区 `browserTimeZone` | 切换页面不丢未保存更改，`usePlaces` 报错支持重试，关闭维护折叠子表单 |
| `B-02` | P1 | #4, #5, #6 | `ShareRequest.tsx` / `NewBotDialog.tsx` / `BotInstallsView.tsx` | 申请或直接私聊多次点击重复建群，失败仍关闭弹窗；已装能力列表吞掉 `listInstallable` 错并用 `location.assign` 跳路由、移除无确认 | `useDm` 补并发锁、`opening` loading，失败返回 `false` 不关闭弹窗；`BotInstallsView` 改 React Router 导航、保留 `installableError` 重试、前置异步拉取 `secret-needs` 与删除 `AlertDialog` | 仅发一次私聊建群，移除能力先确认，报错保留可重试 |
| `B-03` | P1 | #2, #4, #5, #8 | `FeishuScanDialog.tsx` / `FeishuAppForm.tsx` / `FeishuAppSteps.tsx` / `FeishuOverview.tsx` / `FeishuAdminPage.tsx` | 扫码成功后仍显示扫码指引，且申请附件上传(`media=true`)与更新权限(`update`)步骤未区分；审核中仍可重复点「开通附件上传」；表单重填清错与脏检查缺失；控制台检查与后台重试无结果提示 | 成功后隐藏扫码副标题并区分 `media=true` 专属审核引导与 `update` `full={false}` 精简步；`review === 'pending'` 隐藏重复申请入口；`FeishuAppForm` 上报 `dirty` 且输入清错；`retry` 与「立即检查」补 loading 与 Toast；扫码会话失败加 `onRetry` 和「复制链接」 | 扫码后显示准确状态与审核指引，输入退出先确认，后台重试有反馈 |
| `B-04` | P1 | #4, #5, #6, #7 | `GroupFeishuTab.tsx` / `FeishuGroupDialog.tsx` / `FeishuIdentityRow.tsx` | 「创建飞书群」确认用红色危险态且正文重复标题，各类确认标题句式不一，多行操作共用 `busy`；`FeishuGroupDialog` 缺 `useDiscardGuard` 与去重提示 | 建群改蓝色 `primary` 主按钮；统一 7 处确认标题为「要……吗？」；拆分 `busyKey` 与 Switch `loading`；`FeishuGroupDialog` 补 `useDiscardGuard`、双击锁、去重 `.gs-note` | 建群不再呈危险红色，按钮独立转圈，关闭表单先问丢稿确认 |
| `B-05` | P1 | #2, #4, #8 | `UsageFilterBar.tsx` / `UsagePage.tsx` / `UsageRequestsTab.tsx` / `UsageSessionsTab.tsx` | 无费用且无同步权限时仍显示费率/币种胶囊；单类型组仍露「会话类型」筛选；`syncPricingError` 缺独立错误区；底栏 Codex 脚注与表头术语不够直白 | 按 `!hasCost && !canSyncPricing` 隐藏定价胶囊；按 `groups > 1` 显示类型筛选；`syncPricingError` 改 `<Alert>`；精简 Codex 脚注并统一「工具调用」与可读列头 | 无计费数据时隐藏定价入口，报错清晰展示 |
| `B-06` | P1 | #5, #6, #7 | `AdminPanels.tsx` / `ActivityList.tsx` / `ActivityThreads.tsx` / `ActivityLater.tsx` / `Picker.tsx` / `AddTabDialog.tsx` / `WebhookDialog.tsx` / `ConnectorDialog.tsx` / `ReasonDialog.tsx` / `ContextMeter.tsx` | 工作区批量清理失败清空选中项；动态/话题/稍后列表重试不转圈或掩盖已有内容；市场退回、连接器、群标签、Webhook 缺草稿防丢或报错反馈；`Picker` / `ContextMeter` 缺 IME 229 防护与防连点 | `removeSelected` 保留失败选中态；动态列表补 `retrying` 与 `root.seq` 翻页兜底；`AddTabDialog`/`WebhookDialog`/`ConnectorDialog`/`ReasonDialog` 统一接入 `useDiscardGuard`、`要……吗？` 与在途关闭锁；补 `e.keyCode === 229` 与 `ContextMeter` `sendingRef` 锁 | 清理部分失败可保留选中重试，各弹窗输入防误丢且支持中文输入法回车选词 |

#### 五、GPT（`codex exec`）审查二次修复（提交 `80c73fbf`）

| 编号 | 级别 | 原则 | 页面/模块 | 现象 | 改法 | 验收标准 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `C-01` | P1 | #7, #8 | `crates/gonggong/src/main.rs` | 无参 `--delete` 与显式 `--delete ""`/`"   "` 共用空串默认值，配 `--yes` 可能触发误删全部可删工作区 | 参数改用 `Option<Option<String>>` 严格区分省略与显式空串；显式空串/纯空格直接报错拒绝并引导省略参数用法 | `--delete "" --yes`、`--delete "   "` 均被拦截报错，`--delete` 无参正常选中全部可删条目 |
| `C-02` | P2 | #7, #8 | `crates/gonggong/src/main.rs` | `Entry::matches` 新增路径匹配后，`--reset-cd` 用 `.find()` 会对共享同目录的多 `/cd` 绑定静默命中第一条；多绑定同名 `--delete` 同理有歧义 | 提取 `resolve_reset_cd_target` 并在 `--delete`/`--reset-cd` 均拦截 `len > 1` 歧义，列出 `<群ID/BotID>` 要求明确指定 | 同路径多 `/cd` 绑定报错列出 `g1/b1, g2/b2`，传唯一 `<群ID/BotID>` 正常命中 |
| `C-03` | P2 | #5, #6 | `apps/desktop/src/pages/Logs.tsx` | 切换日志级别时仅重置 `logsLoaded` 未清 `lines`，请求在途或失败后会继续显示上一级别的旧日志 | 仅在同级别刷新/重试时保留已有 `lines`；当 `levelRef.current !== level` 切换级别时同步 `setLines([])` | 从 `info` 切至 `warn` 后不再显示 `INFO` 旧行，同级别重试仍保留已加载列表 |
| `C-04` | P2 | #5 | `apps/desktop/src/pages/Overview.tsx` | 点击「重试」在途期间若任务启动/结束引发 `runs.length` 变更，旧 effect 被清理导致 `retrying` 可能永久卡在转圈态 | 在 `useEffect` 初始化阶段（含 `kind !== 'ok'` 提前返回与新 effect 入口）先重置 `setRetrying(false)` | `runs.length` 在重试中途变化并再次报错时，「重试」按钮恢复可点不卡死 |
| `C-05` | P3 | #4, #8 | `ConflictDialog.tsx` / `sync/en.ts` / `main.rs` / `crates/.../en.rs` | 全量丢弃弹窗混用「整版丢弃 / 全部放弃 / 被放弃的文件」；CLI `--delete`/`--reset-cd` 参数占位符及帮助只写 `GROUP/BOT` | 冲突弹窗文案统一为「全部丢弃」「被丢弃的文件」配齐 `en.ts`；CLI 占位符升级为 `GROUP/BOT\|PATH`，帮助与报错注明支持 `/`、`×` 与工作区路径 | 弹窗文案无「放弃」混用，CLI 帮助与错提示同步覆盖工作区路径与 `×` |

### 6. Gemini（`agy`）方案/文案顾问采纳与取舍
- **采纳项**：
  1. `WorkEditor` 与 `ShareDialog` 可见性提示由「团队可见/创建人」校准为「公开/所有者、文档管理员」，同时保留 `WorkEditor` 放宽权限提醒。
  2. `FeishuAppForm` 在 `review === 'pending'` 审核中屏蔽「开通附件上传」重复触发，防反复提交审核。
  3. `NewIsolatedWorkspaceDialog` 渐进披露：`!newBranch` 时隐藏「基于分支或提交」，`!hasSubmodules` 时隐藏「允许子模块联网拉取」。
  4. `IsolatedWorkspaces` 移除按钮精简为「移出列表」并配「已移出列表（磁盘文件已保留）」`撤销#undo` Toast；「个人附加目录已暂停」补说明悬浮提示。
  5. `DesignSystemsView` `saveTeam`/`promoteLegacy` 同步全部返回字段、改 `openTeamOf` 为响应式、`isTeamAdmin` 放行 `sysadmin`；保留 `DesignSystemPanel`/`ImportDesignDialog`/`KnowledgeView`/`ConflictDialog` 关键功能与安全说明，不做过度删减。
  6. `ConflictDialog` 合并进行中锁定关闭、`KnowledgeView` 列表错误升级 `<Alert retrying onRetry>`。
- **取舍说明**：
  1. 拒绝英文译文改用 `"Trash"` 与弯引号：全站统一已有 `"recycle bin"` 术语，且弯引号会触发 `i18nPlaceholders.test.ts` 报错。
  2. 拒绝 `gg workspaces --delete` 强制要求参数：无参执行按约定清理全部可删未用工作区（带 `[y/N]` 确认），直接兑现 `gg doctor` 现有指引（原则 #1/#3）。

### 7. GPT（`codex exec`）Diff 审查结论
- **审查范围**：`codex exec -s read-only` 审查 `git diff gitlab/main...HEAD` 全量 4 个前置提交（194 个文件）。
- **审查指出问题与闭环情况（6 / 6 全部修复并补齐 TDD 回归测试）**：
  1. **P1 正确性与数据安全** (`main.rs`): `--delete ""` 与无参 `--delete` 共用默认值存在误删风险 → 已通过 `Option<Option<String>>` + 空目标报错修复（`C-01`）。
  2. **P2 功能回归** (`Logs.tsx`): 切换日志级别未清空上一级别 `lines` → 已改为仅同级别重试保留列表，切级别立即清旧行（`C-03`）。
  3. **P2 功能回归** (`Overview.tsx`): `runs.length` 在重试途变更会令 `retrying` 永久卡住 → 已在 effect 初始化重置 `setRetrying(false)`（`C-04`）。
  4. **P2 正确性** (`listing.rs` / `main.rs`): 多 `/cd` 绑定同目录路径时 `.find()` 静默择一 → 已统一改为多匹配显式报错并提示 `<群ID/BotID>`（`C-02`）。
  5. **P3 文案** (`ConflictDialog.tsx`): 丢弃弹窗混用「放弃」 → 已统一为「丢弃」（`C-05`）。
  6. **P3 文案** (`main.rs`): 帮助与错提示未列路径与 `×` → 已同步升级为 `GROUP/BOT|PATH` 与完整指引（`C-05`）。

### 8. 待拍板事项
- 本轮**无**阻塞发布或涉及数据库迁移的事项（零 `schema.ts` / `drizzle` 变更）。
- **1 项产品界面收敛建议待确认（非阻塞）**：在 `UsagePage` 用量页，当全平台最近范围 `0 0 轮` 且操作人是具备定价权限的管理员时，顶栏仍显示「`models.dev · N 模型定价`」入口（`06` 截图实测；非管理员与无费用权限侧已按原则 #2 隐藏）。是否连同管理员在 0 运行记录下也收敛至二级设置，留待群内拍板。

### 9. 遗留待办

| 页面 | 现象 | 改法 | 验收标准 |
| :--- | :--- | :--- | :--- |
| ~~`设计系统页（DesignSystemsView）`~~ | ~~同一团队可创建同标题「团队共享」设计系统，导入页无重名提醒~~（**已在 2026-12-16 晚间轮次清零**） | 见上方晚间轮次 `D-01` 与 GPT 审查闭环 | 导入页与详情重命名均检重并提供安全覆盖确认 |
| `用量页（UsagePage）` | 团队 `0 0 轮` 空态时管理员端顶栏仍暴露模型定价同步胶囊按钮 | 若群内拍板确认收敛，则在 `!totalRuns && !hasCost` 时折叠至「系统参数/菜单」 | 空态顶部仅保留有效状态信息 |
| `在线 Bot 实机运行与桌面端 Tauri 壳层` | 本轮隔离库环境无在线 Bot daemon 及真实飞书租户扫码会话，Tauri 原生窗口未在真实系统窗口中点击走查（仅跑过 Playwright Web 浏览器 + Vitest/JSDOM + Rust Cargo 单测） | 下轮接入在线测试 Bot 与飞书测试应用，补充扫码授权回调与 Tauri 窗口端到端人工/脚本走查 | 覆盖在线 Bot 运行与飞书扫码回执截图验证 |
