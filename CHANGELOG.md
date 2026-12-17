# Changelog

## v0.4.40 — 2026-12-17

- 新增「个人 / 协作」双模式：个人模式按项目组织自己的对话，可指定 Bot、模型与本机工作目录，并支持一键分享到群、按范围搜索与归档管理。 / Add a Personal / Collaboration mode switch: Personal mode organizes your own chats by project with a chosen Bot, model and local working directory, plus one-click sharing to a group, scoped search and archive management.
- 桌面端支持「退出客户端后保持连接」与「登录系统后自动连接」：关闭或退出窗口不再中断任务、网页终端与托管服务，退出前明确列出将被中断的工作，也可接管从命令行启动的后台服务。 / Desktop adds "Keep connected after quitting" and "Auto-connect at login": closing or quitting the window no longer interrupts tasks, web terminals or hosted services, quitting lists the work that will be interrupted, and desktop can take over a background service started from the CLI.
- 作品新增「公开 / 项目组可见 / 部分人员可见」可见范围、成员文档权限与管理员回收站，卡片一眼看清归属人、可见人员与常用操作。 / Works gain Public / Project group / Selected people visibility scopes, member document permissions and a document-admin recycle bin, with work cards showing owner, people with access and key actions at a glance.
- 设计系统升级为团队共享库：原型创作可选内置、团队或群内设计系统，群内设计系统可复制或升级为团队共享并实时预览视觉令牌。 / Design systems become a team-shared library: pick built-in, team or group design systems when creating prototypes, and copy or promote group design systems to the team with live token preview.
- 原型画布新增版本记录：可手动保存并命名版本、自动保存编辑会话，还原前自动备份当前版本并提示协作成员与后续更新冲突；AI 对话栏可拖出独立显示与自由调整大小，Bot 选择器汇总团队全部 Bot 并标注可用状态。 / Prototype canvases gain version history with manual named saves, auto-saved edit sessions and an automatic backup before restoring that flags collaborators and later updates; the canvas AI chat panel can be popped out and resized, and the Bot picker lists every team Bot with availability labels.
- 飞书接入更省事：新建 Bot 应用默认只申请免审权限、扫码即用，图文消息合并为一条发送，在共工话题内回复不再新建飞书话题，需求群建群可绑定 Git 工作树与工作分支。 / New Bot Feishu apps request only review-free permissions and work right after scanning, image-and-text messages merge into a single post, replying inside a Gonggong thread no longer opens a new Feishu topic, and requirement-group creation can bind a Git worktree and working branch.
- 同一条消息里重名的附件不再互相覆盖；修复桌面端版本切换时的排空与重连竞态。 / Same-named attachments in one message no longer overwrite each other, and drain/reconnect races during a desktop version switch are fixed.

## v0.4.39 — 2026-12-13

- 工作树体验全面升级：选择工作区弹窗、群顶栏 Git 状态与 `⋯` 菜单显性化工作树标识，并支持独立克隆一键迁移为工作树。 / Make Git worktrees visible across the workspace picker, group Git bar, and overflow menu, with one-click migration for legacy clones.
- Git 面板新增「工作树」视图与工作树管理 RPC：支持查看同仓工作树状态、新建/切换/移除/清理工作树，并在分支弹窗中脱敏展示分支占用归属。 / Add the Worktrees view and full worktree management RPCs to the Git panel, including privacy-redacted branch checkout holder tags.
- 支持从本机 Git 仓库零网络一键派生独立工作树至受管 `local-wt/` 目录（不改当前分支），支持自定义分支名与 `.env*` / `.worktreeinclude` 复制。 / Support zero-network local Git worktree derivation into the managed `local-wt/` directory without touching the current branch, with custom branch names and optional `.env*` / `.worktreeinclude` copying.
- 修复桌面端在 macOS 下触发 App Nap 节流以及工作区重复扫描风暴问题。 / Prevent macOS App Nap throttling of the background daemon and eliminate workspace listing scan storms.

## v0.4.38 — 2026-12-13

- 修复引入 Git Worktree 后 Git 面板偶发消失或无法进入的问题：瞬态错误或超时不再清空已有 Git 状态，状态缺失时自动刷新恢复。 / Fix cases where the Git panel disappeared or became unreachable with Git worktrees: keep the last known Git status on transient errors or timeouts and auto-refresh to recover when missing.
- 深度适配仓内嵌套 / orphan worktree 及 bare 仓库容器（含 `.git -> .bare` 与直 bare 仓库），确保状态读取、快照、全量提交与贮藏正常执行且不污染工作区状态。 / Support nested/orphan worktrees and bare worktree containers (both `.git -> .bare` and direct bare repos) across status, snapshots, commit, stash, `/cd`, and local repo discovery without polluting clean status.
- 完善工作树分支占用体验：分支弹窗禁用对其他工作区占用分支的更新、删除与检出变基，识别 `fetch` 更新占用分支的报错，并对同仓多 worktree 的远程 fetch 去重。 / Disable update, delete, and checkout-and-rebase on branches occupied by another worktree, classify fetch-into-checked-out-branch errors as branch-in-use, and deduplicate fetches by shared common git dir.

## v0.4.37 — 2026-12-12

- 群聊绑定仓库支持共享 bare 缓存与独立 Git Worktree，减少重复克隆并隔离多群、多 Bot 的分支现场。 / Group-bound repositories support shared bare caches and independent Git worktrees, reducing duplicate clones and isolating branches across groups and bots.
- 支持群级工作分支、工作区损坏修复、独立克隆迁移为工作树，以及跨协议仓库缓存访问。 / Add group work branches, workspace repair, clone-to-worktree migration, and cross-protocol repository cache access.
- 完善工作区状态提示、缓存安全清理和客户端工作树管理。 / Improve workspace state reporting, safe cache cleanup, and client worktree management.

## v0.4.36 — 2026-12-11

- 提高 daemon 的文件描述符上限，避免工作区检查失败时误删目录并重新克隆。合并重复的 Git 读取并加上超时，并行列举工作区，限制工作区快照中暂存的未跟踪文件数量。 / The daemon raises its open-file limit and preserves workspace directories when a check fails. It combines duplicate Git reads, applies timeouts, lists workspaces in parallel, and limits how many untracked files it stages for workspace snapshots.
- 兼容旧版 lark-cli，扫码授权成功后及时更新飞书连接状态。gg 请求被拒时会说明原因，并在需要绑定时给出绑定入口。 / Feishu works with older lark-cli versions and updates its connection status after authorization. When a gg request is denied, it explains why and shows where to link your account when needed.
- 已创建的 Bot 可以切换 Agent 框架，供应商编辑页可以拉取并保存模型列表。 / Switch the agent framework on an existing bot, and fetch and save model lists from the provider editor.
- 通知和话题收件箱合并为「动态」，仅「消息」和「动态」显示未读角标。左侧消息区整合常用入口，新建群流程更简洁。 / Notifications and the thread inbox are now grouped under Activity, with unread badges on Messages and Activity. The message sidebar groups common entry points, and creating a group takes fewer steps.
- 内置阿里云连接器，授权后可让 Bot 查询日志和监控。插件列表已整合，共工角色形象更新至 IP 2.0。 / The built-in Alibaba Cloud connector lets authorized bots query logs and monitoring data. The plugin lists are consolidated, and Gonggong's characters have a refreshed look.
- 获得访问权限的 Bot 可以跨群直接读取作品，并可按需只读检出到工作区。 / Bots with access can read works across groups and check out read-only copies into their workspaces.

## v0.4.35 — 2026-11-27

- Codex Bot 在「工作区」和「帮我审批」模式下可以访问数仓等联网服务，不放宽文件沙箱；越界写入仍走原有审批。「只读」模式不变 / Codex bots can reach network services in Workspace and Approve-for-me modes without relaxing filesystem sandboxing. Writes outside permitted paths still follow the existing approval flow; Read-only is unchanged
- 修复多个 Bot 同时下载同一附件时互相抢占临时文件的问题 / Fix temporary-file collisions when multiple bots download the same attachment
- CodeBuddy 支持登录状态检测和授权引导；话题支持搜索、分栏和原地改名 / CodeBuddy adds sign-in detection and authorization guidance; threads support search, split view, and inline renaming
- 作品按类型分区，原型编辑器支持就地编辑，并更新工具栏、图层和属性面板 / Works are grouped by type, and the prototype editor adds inline editing and refreshes its toolbar, layers, and properties panel

## v0.4.34 — 2026-11-27

- Claude 配置目录供应商的模型探测会应用各自的 `--settings`，并在需要时重新探测；同时上报实际使用的模型与缓存 Token 用量 / Claude config-directory providers now probe with their own `--settings` and reprobe when needed; the daemon also reports the served model and cache-token usage
- 同目录并行写入选择等待时显示正在等待的运行；取消等待更快 / Shared-workspace write prompts identify the runs being waited on, and cancelling a wait is faster

## v0.4.33 — 2026-11-26

- 多个 Bot 共用一个工作区时，只读不打扰；需要写入且有其他写者时，才确认并行还是等待 / Bots can read a shared workspace without interruption. A write prompts for confirmation only when another run may also write
- 话题入口显示本群未读数，Bot 在话题中的附件、卡片和提示留在原话题 / The Threads button shows the group's unread count, and bot attachments, cards, and prompts stay in their originating thread
- 原型画布可直接选择执行的 AI，编辑范围限于选中的页面 / Choose an AI directly in the prototype canvas; edits are scoped to the selected screens
- 飞书项目需求群可归入团队分区，并配置主仓库、Bot 和回复方式 / Feishu Project work-item groups can be organized into team sections and configured with a primary repository, bots, and reply behavior
- 下线微信小程序预览和桌面实时画面及远程控制 / WeChat mini program previews, desktop live streaming, and remote control have been retired

## v0.4.32 — 2026-11-25

- Claude 供应商可以使用默认配置目录 `~/.claude`，复用登录、MCP 和 Skill；同目录的供应商仍可使用各自的设置 / Claude providers can use the default `~/.claude` directory to share sign-in, MCP, and skills while keeping provider-specific settings
- 飞书和飞书项目连接器由 Bot 所在电脑的主人授权；群成员可查看连接状态，不用在别人的电脑上登录 / The bot computer's owner authorizes Feishu and Feishu Project. Group members can check connection status without signing in on someone else's computer
- 私聊可把 Bot 回复收进话题；Bot 异常结束且没有发出消息时，话题入口仍会保留；@ 候选列表显示成员和 Bot 头像 / Direct chats can put bot replies in threads. Threads stay accessible when a bot ends with an error before sending a message, and mentions show member and bot avatars
- 网页和桌面端简化常用操作，保护未保存草稿，为高风险操作增加确认；发送失败的消息可重发或放回输入框 / Web and desktop simplify common actions, protect unsaved drafts, and confirm high-risk actions. Failed messages can be retried or returned to the composer
- 从「作品」直接打开编辑器或交给自己的 Bot 创作，无需先建群；可分享到群、授权团队成员查看或协作，协作者可在作品内和 AI 对话 / Open the editor or create with your own bot from Works without making a group first. Share to a chat, grant teammates view or edit access, and let collaborators chat with AI in the work
- 原型画布支持多级子页面、拖拽调整层级和单页查看，滚轮和触控板缩放更快；在作品页点页面或批注不再误报标签页已满 / The prototype canvas supports nested screens, drag-to-reparent, and single-screen view, with faster wheel and trackpad zoom. Opening screens or comments from Works no longer shows a false tab-limit warning
- 接入飞书项目插件后，需求关联的飞书群可自动创建对应的共工群，并归入默认分区 / With the Feishu Project integration enabled, a work item's Feishu chat can automatically get a matching Gonggong group in the default sidebar section
- 自动审批只直接拒绝命中高危规则的操作；其他不能自动放行的请求交给 Bot 主人审批 / Automatic approval rejects only actions that hit high-risk rules. Other requests that cannot be auto-approved go to the bot owner for review

## v0.4.31 — 2026-11-24

- 更新 24 个角色的骨骼动画，运行卡片加入角色走步交互 / Refined animations for 24 characters and added walking interactions to run cards
- 连接器弹窗显示每台电脑上哪些 Bot 能用你的登录 / The connector dialog shows which bots on each computer can use your sign-in
- 修复 lark-cli 1.0.100 起连接飞书时直接报错：未创建飞书应用时会先给出创建链接，再进入登录授权 / Fixed an error when connecting Feishu with lark-cli 1.0.100 or later: if no Feishu app exists yet, you now get a link to create one before signing in
- 桌面客户端下载好新版本后，本机任务结束且空闲 1 分钟会自动重启完成升级 / The desktop app restarts to finish updating once a new version is downloaded, local tasks have finished, and it has been idle for 1 minute

## v0.4.30 — 2026-11-24

- 飞书和飞书项目支持在连接器弹窗内安装工具、扫码授权和查看连接状态 / Install the Feishu and Feishu Project tools, scan to authorize, and check connection status in the connector dialog
- Bot 运行使用发起人的连接器配置，授权按成员和电脑隔离 / Bot runs use the requester's connector profile, with authorization isolated per member and machine
- Bot 接力支持任务完成后自动交回发起 Bot / Bot handoffs can automatically return results to the originating bot
- daemon 默认不校验服务器 TLS 证书；可通过 `--fingerprint` 或 `--ca-file` 显式启用校验 / The daemon no longer verifies server TLS certificates by default; use `--fingerprint` or `--ca-file` to opt in

## v0.4.29 — 2026-11-23

- Bot 可以报告飞书、飞书项目的登录状态和账号，连接器菜单会显示是否已连接或已过期 / Bots can report Feishu and Feishu Project sign-in status and account; the connector menu shows whether the connection is active or expired

## v0.4.28 — 2026-11-20

- 静态网页可托管到服务器，在「作品」里查看或分享，Bot 电脑离线也能访问 / Host static sites on the server and open or share them from Works even when the bot's computer is offline
- 原型画布支持手机双指缩放；页面选择与左侧列表同步，标记或直接编辑时可按住 Alt 点击操作页面 / Pinch to zoom on mobile; screen selection stays in sync with the page list, and Alt-click interacts with the page in markup or edit mode
- 原型画布新增「交互」工具，支持点击和触屏操作，切回编辑模式后保留页面状态 / The canvas Interaction tool supports mouse and touch input and preserves page state when switching back to edit mode
- Webhook 部署通知支持飞书原生卡片 / Deployment webhooks support native Feishu cards

## v0.4.27 — 2026-11-19

- 话题与群主会话可并行运行，仍受 Bot 并发上限约束，同一会话仍按顺序执行 / Threads and the main conversation can run in parallel within the bot's concurrency limit; each conversation still runs one turn at a time
- 话题里的 Bot 可通过 `hand_off` 的 `thread: 'main'` 参数把任务交到群主会话，包括交给主会话里的自己 / Bots in threads can use `hand_off` with `thread: 'main'` to delegate to the main conversation, including to themselves

## v0.4.26 — 2026-11-19

- 原型画布标出 AI 正在改的页面，改完播放过渡；daemon 上报本轮写过的文件 / The prototype canvas marks the screens an AI is editing and plays a transition when done; the daemon reports the files each run writes
- 原型画布左侧新增固定栏：页面多级分类、拖拽移动、重命名与删除，以及命令记录 / A fixed left rail on the prototype canvas: nested page groups, drag to move, rename and delete, plus a command log
- 网页可以看到 Antigravity 的子 Agent 与后台任务，agy 改在 Bot 工作区里启动 / Antigravity sub-agents and background tasks show on the web, and agy now starts in the Bot workspace
- 补齐计划块、Antigravity 的 MCP 卡片、Codex 改文件路径，CodeBuddy、OpenCode 的工具调用接入网页 / Plan blocks, Antigravity MCP cards and Codex file paths fixed; CodeBuddy and OpenCode tool calls show on the web
- 群消息附件同步到飞书，手机端工作台与话题层级统一，画布缩放更细 / Group message attachments sync to Feishu, unified phone workbench and thread layering, and finer canvas zoom

## v0.4.25 — 2026-11-18

- 修复 Claude 独立配置目录的模型切换与官方登录识别，刷新模型时重新探测各配置目录 / Fix model switching and official sign-in detection for separate Claude config directories, and reprobe those directories when refreshing models
- 「帮我审批」改用规则判断，不再使用 AI 预审 / Assisted approvals now use rules instead of AI pre-screening
- 统一 `gg` 和 `gg-cast` 的中英文术语与提示 / Standardize Chinese and English terminology and prompts in `gg` and `gg-cast`

## v0.4.24 — 2026-11-17

- daemon 上报主 Agent 的 ACP 计划，运行时可随计划更新 / The daemon reports the main agent's ACP plan as it changes
- 修复 Antigravity 命令审批无法识别命令，Agent 模型并行探测并及时上报 / Fix Antigravity command recognition in approvals and report agent models as parallel probes finish
- Antigravity CLI 最低建议版本提升至 1.5.9 / Raise the recommended minimum Antigravity CLI version to 1.5.9

## v0.4.23 — 2026-11-17

- 子 Agent 角色头像、独立泳道与可展开汇总栏，运行页上下文实时更新 / Sub-agent personas, lanes and an expandable activity dock, with live context updates
- 发起会话可同时创建并关联飞书群，成员选择器显示头像，创作面板与稍后处理的状态和预览更准确 / Create and link a Feishu group with a new chat, member avatars in pickers, and clearer creation and Later states
- Claude Code 本机配置目录的模型探测、Gemini 登录提示与桌面 Agent 页崩溃修复 / Model probing for local Claude Code configs and fixes for Gemini sign-in prompts and the desktop Agent page crash
- 新建 Bot 默认选择在线机器，Agent 详情适配窄屏长命令 / New Bots default to online machines, and Agent details handle long commands on narrow screens
- 市场不再把只作用于机器的 Agent 和供应商预设插件列为可引入 / The market no longer lists machine-only Agent and provider-preset plugins as importable

## v0.4.22 — 2026-11-16

- Agent 管理重构：网页端与桌面端共用 Agent 页，供应商改为「厂商 + 按协议端点」，Agent 注册表统一名称、图标、安装与登录方式 / Agent management overhaul: a shared web and desktop Agent page, vendors with per-protocol endpoints, and one registry for names, icons, installation and sign-in
- 新增 GitHub Copilot CLI、Goose、Kimi Code、OpenCode 与 Qwen Code 5 个 Agent / Adds 5 agents: GitHub Copilot CLI, Goose, Kimi Code, OpenCode and Qwen Code
- daemon 不再缓存空模型列表，探测失败后每 5 分钟重试 / The daemon no longer caches an empty model list and retries failed probes every 5 minutes
- 新 logo「对眼 gg」：应用、桌面端图标、文档站统一更换，共字君、登录页与启动屏随之换上品牌蓝和琥珀 / New "gg" logo across the app, desktop icons and docs site, with 共字君, the sign-in page and the splash screen in the new brand blue and amber
- 网页体验：Bot 在线状态角标、一键「新对话」、通知堆叠、上传与进度完成动效、数字滚动、分段控件滑动、消息正文 14px及多轮 UX 修复 / Web experience: Bot presence badges, one-click New chat, stacked notifications, upload and progress completion motion, rolling numbers, sliding segmented controls, 14px chat text and several UX fixes

## v0.4.21 — 2026-11-14

- 新增 Antigravity CLI（`agy`）内置 Agent 插件，经 ACP 原生接入 / Adds the built-in Antigravity CLI (`agy`) agent plugin over native ACP
- MCP 授权卡片显示工具自带的标题、说明与风险标注 / MCP approval cards show the tool's own title, description and risk annotations
- 飞书易用性改版：用词统一、接入清单、群设置与 Bot 设置「飞书」页、进群卡片关联已有群、管理后台接入进度 / Feishu usability overhaul: consistent wording, a setup checklist, Feishu pages in group and Bot settings, join cards that link existing groups, and admin setup progress

## v0.4.20 — 2026-11-13

- 接入码过期或已用时 `gg` 不再退出，改为网页确认（附 4 位核对码）/ `gg` no longer exits on an expired or used link code; it asks for web confirmation with a 4-digit check code
- 运行里的联网搜索合成一行，显示查询词与来源 / Web searches in runs collapse into one line with the query and sources
- 原型分享支持密码访问与锁定版本，列表支持拼音检索，发消息乐观插入 / Prototype shares get passwords and pinned versions, pickers support pinyin search, and messages appear instantly on send

## v0.4.19 — 2026-11-12

- 新增 Intel Mac 桌面端安装包，与 Apple 芯片版分别签名公证、各自更新 / Adds the Intel Mac desktop app, signed, notarized and updated separately from the Apple silicon build
- 绑定新机器改为「发给你的 Agent」：Agent 自己装 gg、绑定、常驻，自动建好 Bot 与私聊；新增 `gg service` / Binding becomes Send to your Agent: the Agent installs gg, binds and stays running, with the Bot and direct chat created for you; adds `gg service`
- Gemini CLI、CodeBuddy、pi、DeepSeek Harness 改为内置 Agent 插件，市场按用途分类 / Gemini CLI, CodeBuddy, pi and DeepSeek Harness become built-in Agent plugins, and the market filters by purpose
- Bot 头像可「跟随 Agent」/ Bot avatars can follow their Agent
- 手机端滑动时收起顶部条与输入框 / On phones, scrolling hides the top bars and shrinks the composer
- 修复桌面端从 Dock 启动找不到 nvm 等装的 Agent CLI、提示词字面量被替换、建 Bot 失败丢令牌 / Fix Agent CLIs from nvm and others not found when launched from the Dock, prompt literals being replaced, and the token lost on a failed Bot creation

## v0.4.18 — 2026-11-12

- Bot 进会话默认使用托管工作区，第一条 @ 即可执行；Bot 栏可更换工作区 / Bots use a managed workspace by default so the first @ can run, with Change workspace in the Bot menu
- 插件可带 MCP 服务、斜杠命令、画布指令与供应商预设；插件代码须开启系统开关并由机器主人逐版本授权，上传按路径白名单收紧 / Plugins can contribute MCP servers, slash commands, canvas commands and provider presets; plugin code needs the system switch and per-version machine-owner approval, with upload path allowlisting
- 运行详情新增「上下文」页签：上下文窗口用量、提示词缓存命中与构成估算 / Run details add Context: window usage, prompt-cache hits and an estimated breakdown
- 内置 MCP 新增市场工具 / The built-in MCP adds market tools
- `thread_create` 支持私聊，不再仅限群聊 / `thread_create` now works in direct chats, not just groups
- 输入框 Ctrl/Cmd/Alt+Enter 改为换行，群聊新增表情面板 / Ctrl/Cmd/Alt+Enter inserts a newline in composers, and group chats get an emoji picker
- 修复多文件冲突解决后白屏与新用户上手断点 / Fix blank screens after resolving multi-file conflicts and new-user onboarding dead ends

## v0.4.17 — 2026-11-11

- 新增 Agent：pi（共工扩展接入共工工具、MCP 与审批）、DeepSeek Harness（机器供应商支持 DeepSeek API Key） / New agents: pi (Gonggong's extension brings the Gonggong tools, MCP and approvals) and DeepSeek Harness (DeepSeek API keys as machine providers)
- 运行卡片摘要过长时限三行，进度清单内部滚动 / Long run card summaries are clipped to three lines and progress lists scroll inside

## v0.4.16 — 2026-11-10

- 「帮我审批」内置审核优先：官方供应商下 Claude 用 auto、Codex 用 agent 模式，运行注明由谁审 / Review for me prefers the built-in review: Claude auto and Codex agent mode on official services, and each run says who reviews
- AI 预审默认关闭，在 Bot 里选模型开启 / AI pre-review is off by default; pick its model in the Bot to turn it on
- 审批规则更严、卡片显示完整命令，恢复「本次运行免审批」 / Stricter approval rules, whole commands on cards, and Skip approvals for this run is back
- 新增 Agent：Gemini CLI、CodeBuddy / New agents: Gemini CLI and CodeBuddy
- gonggong MCP 新增 `thread_create`：Bot 可开话题并指派 Bot 在话题里接手（每轮最多 3 个，仅群聊，发起人自动关注） / The gonggong MCP adds `thread_create`: Bots open threads and assign a Bot to take them over (up to 3 per turn, group chats only, the requester follows)
- Bot 闲置 6 小时后自动开新会话 / Bots start a new session after 6 idle hours

## v0.4.15 — 2026-11-09

- 命令审批收成一个「审批方式」：每次问我 / 帮我审批 / 完全允许 / Command approval becomes one choice: Ask me every time, Review for me, or Allow everything
- 「帮我审批」的 AI 预审改用最小模型、空目录、无工具的精简会话，每次约几千 token / AI review for Review for me runs on the smallest model in a lean, tool-less session in an empty directory, costing a few thousand tokens each
- 产物单版上限放大到 200MB / Artifact versions may be up to 200MB
- 群里最终回复只留最后一次工具调用之后的正文 / The final group reply keeps only the text after the last tool call
- 桌面端久开跨多版时一次升到最新 / The desktop app updates straight to the latest when left open across several releases

## v0.4.14 — 2026-11-06

- 托管工作区搬到可见的 `~/gonggong/workspaces/<群名>/<Bot名>/<仓库名>`，旧克隆下次运行或绑定时自动搬迁并保留未提交改动 / Managed workspaces move to a visible `~/gonggong/workspaces/<group>/<bot>/<repo>`; existing clones move on the next run or bind, keeping uncommitted changes
- 目录选择器可进隐藏文件夹，不再能选共工托管的工作区 / The directory picker can open hidden folders and no longer offers managed workspaces
- Docker 机器可在网页一键升级，重建容器不丢 / Docker machines can be upgraded from the web, surviving container rebuilds
- 画布可拖动屏幕自由摆放，工具栏新增刷新 / Screens can be dragged freely on the canvas, and the toolbar adds a refresh button

## v0.4.13 — 2026-11-05

- 机器「Git 访问」里的 HTTPS 令牌同时用于同主机的 `http://` 仓库地址，修复自建 GitLab 克隆认证失败 / HTTPS tokens in machine Git access settings also work for `http://` repository URLs on the same host, fixing self-hosted GitLab clone authentication
- 多屏画布仅绘制可视区域，交互时以截图提升流畅度；跳转连线默认隐藏 / Multi-screen canvases render visible screens only and use screenshots during interaction; jump links are hidden by default
- 数据库备份保留最新 7 份及最近 7 天每天最新一份 / Database backups retain the newest seven plus the newest backup from each of the last seven days

## v0.4.12 — 2026-11-05

- Linux 命令行 daemon 可在网页机器管理中一键升级，下载后在空闲时自动重启 / Linux CLI daemons can be upgraded from the web machine page; they restart once idle after downloading
- 机器管理重组为「机器与 Bot」，新增三步绑定、Git 访问与网页自检 / Machine management reorganized as Machines & Bots, with three-step binding, Git access and web self-checks
- 支持 Docker 机器首次启动自动绑定 / Docker machines bind automatically on first start
- 提问中 @ 的群成员也可作答 / Group members @-mentioned in a question can answer it

## v0.4.11 — 2026-11-04

- 桌面端「Skill」页改为「市场」：搜索、刷新、只读详情、版本与封禁状态，可在网页中直接打开条目 / The desktop Skill page becomes Market: search, refresh, read-only details, version and ban status, and opening a listing in the web app
- 市场体验迭代：已引入状态、条目链接、待审核页、新版本与封禁提示、同名冲突与重复申请预警、发布前预检、上游更新提醒、市场通知推送；解封恢复封禁前状态 / Market usability: installed status, listing links, a review queue, update and ban notices, conflict and duplicate-request warnings, pre-publish checks, upstream update hints and pushed notices; unbanning restores the previous status
- 群内一个 Bot 可用多个仓库与自带目录，附加仓库可改用本机克隆并显示分支与改动状态 / A Bot can use several repositories and its own directories in a group, with local clones for extra repositories and their branch and change status
- 拉 Bot 分组排序；普通成员可只读查看群设置并填写自己的密钥 / The Bot picker is grouped and sorted; regular members can view group settings read-only and fill in their own secrets

## v0.4.10 — 2026-11-04

- 新增 Skill 市场：上传或从 ZIP、SKILL.md、GitHub 导入 Skill，审核后引入到个人、群、仓库或团队，可跟随最新或锁定版本；成员可申请引入，审核可看版本差异与封禁 / Add the Skill market: upload or import Skills from ZIP, SKILL.md or GitHub, and after review install them for yourself, a group, a repository or a team, following the latest or pinning a version; members can request installs, and reviewers see version diffs and can ban listings
- 「我的 Skill」只在自己发起的运行里生效，优先于群、仓库、团队的同名 Skill / Personal Skills apply only to runs you start and take precedence over same-named group, repository and team Skills
- 桌面端新增只读「Skill」页，查看我的个人 Skill 与市场，可跳转网页操作 / The desktop app adds a read-only Skill page listing your personal Skills and the market, with a link to the web app
- 本机空间管理：空间 Tab、瘦身、删除加固与自动清理 / Local storage management: a Storage tab, slimming, safer deletion and automatic cleanup
- 支持在服务器上用容器运行成员机器（daemon） / Run member machines (the daemon) in containers on a server
- 本机 Claude 配置目录的新增流程更顺，不再残留模型映射 / Smoother setup of the local Claude config directory, with no leftover model mappings

## v0.4.9 — 2026-11-02

- 所有 Claude Code 供应商都可设置命令行参数，输入框移到「其他环境变量」前面 / All Claude Code providers accept command-line arguments, now placed above the other environment variables
- 本机 Claude 配置目录可通过「浏览…」选择，支持隐藏目录 / Pick the local Claude config directory with Browse…, including hidden directories
- 按发起人身份精简 Bot 的管理类工具，新增飞书卡片内置 Skill / Trim Bot management tools by the requester's role and add a built-in Feishu card Skill

## v0.4.8 — 2026-11-02

- Claude Code 供应商可使用本机 Claude 配置目录，沿用目录自己的登录与 settings.json，并可选指定 Claude 可执行文件 / Claude Code providers can use a local Claude config directory, reusing its own login and settings.json, with an optional Claude executable
- Claude Code 官方登录设置支持自定义命令行参数；--settings 与共工生成的设置合并，冲突时共工管理项优先 / Claude Code official-login settings accept custom CLI arguments; --settings is merged with Gonggong-generated settings, with Gonggong-managed values taking precedence

## v0.4.7 — 2026-10-30

- 群支持一个主仓库和多个附加仓库，各自指定默认分支；daemon 将附加仓库克隆到主仓库旁并交给 Bot，Git 状态、提交、推送与基准分支保护按仓库执行 / Groups support a primary repository and extra repositories with individual default branches; the daemon clones extras beside the primary for Bots, with per-repository Git status, commits, pushes and base-branch protection
- 新增托管产物与多屏画布：版本、批注、参考素材、设计系统、原型连接与直接编辑，可交给 AI 修改整屏或元素，并导出或分享 / Add hosted artifacts and a multi-screen canvas with versions, annotations, references, design systems, prototype links and direct editing, AI screen or element edits, export and sharing
- 运行过程显示触发消息、打断追加和提问回答；已处理的提问卡片默认折叠为简要结果 / Show trigger messages, interruptions and question answers in run details; handled question cards collapse to concise results
- Git 仓库切换并入分支弹窗，子仓库分支按可用空间在旁边展开 / Merge repository switching into the branch popup and expand subrepository branches beside it when space allows

## v0.4.6 — 2026-10-29

- 新增「我的机器管理」，按机器分组管理 Bot，支持工作区清理、daemon 日志和版本提示；机器主人可在任意目录创建独立终端会话 / Add machine management with Bots grouped by machine, workspace cleanup, daemon logs and version notices; owners can create standalone terminal sessions in machine directories
- 群聊与私聊合并为按最新消息排序的列表，顶部「+」按所选成员创建群聊或私聊 / Combine groups and direct chats in a latest-message list; the top plus button creates the right conversation type from selected members
- HTML 页面可直接嵌入 Bot 回复，图片点击后使用宿主查看器打开 / Embed HTML pages directly in Bot replies and open images in the host viewer
- 群 Bot 的附加目录改为在所在机器上直接选择，不再手输路径 / Choose extra Bot directories on its machine instead of entering paths manually
- 客户端发布支持 Jenkins 分机构建与统一发布，内部环境配置移出公开仓库 / Support distributed Jenkins builds and unified client publication, with internal environment settings kept out of the public repository

## v0.4.5 — 2026-10-28

- 定时任务支持立即执行，不受启停与时间影响；审批卡新增「本次运行免审批」，本次运行临时切为完全访问，结束后自动恢复 / Scheduled tasks can run immediately regardless of enabled state or timing; approval cards add "allow for this run", which temporarily switches to full access and restores when the run ends
- Agent 看到的消息时间加「 UTC」后缀，避免被误当本地时间 / Times the agent sees carry a " UTC" suffix so they are not mistaken for local time
- 精简 Bot 系统提示词与内置工具描述，减少每轮上下文占用；未绑定飞书或未启用插件的群不再向 Bot 列出相应工具 / Trimmed the Bot system prompt and built-in tool descriptions to cut per-turn context; groups without a Feishu binding or enabled plugins no longer list the matching tools to Bots
- 修复终端大粘贴导致断流、刷新后无法重连的问题；重连从保留的输出恢复 / Fix large terminal pastes breaking the stream and terminals failing to reconnect after a refresh; resume from retained output on reconnect
- Bot 可用 HTML 预览与渲染工具，将网页截图及按宽度排版的页面直接发到群聊 / Bots can use HTML preview and rendering tools to send webpage screenshots and width-fitted pages directly to the chat
- Git 历史并入 Git 面板，提交、日志、贮藏集中管理，移除记录与控制台并精简操作入口；顶部改动统计可点击直达代码审查 / Merge Git history into the Git panel with commit, log and stash together, remove operations and console views, streamline actions, and click chat change counts to review code
- 子 Agent 进度会显示在运行过程里；不带托管仓库的本地 Git 工作区也能识别状态 / Show sub-agent progress in run details and recognize Git status in local workspaces without a managed repository

## v0.4.4 — 2026-10-28

- 工作台新增「终端」标签：机器主人可在 Bot 工作区打开交互式 Shell（macOS/Linux），空闲会话自动回收；输出中的网址与工作区路径可点击 / The workbench adds a Terminal tab: machine owners open an interactive shell in the Bot's workspace (macOS/Linux), idle sessions are reaped, and URLs and workspace paths in the output are clickable
- daemon 校验服务器 HTTPS 证书；旧配置默认按系统 CA 校验，自签服务器需 `gg login --fingerprint` 或 `--ca-file` 重新绑定；非本机服务器必须用 `https://` / The daemon verifies the server's HTTPS certificate; older configs use the system CAs, self-signed servers need `gg login --fingerprint` or `--ca-file`, and non-local servers must use `https://`
- 修复终端 PTY 描述符被其他子进程继承、大量输出时输入与结束卡死、粘贴两次的问题，修复 Windows daemon 编译 / Fix PTY descriptors leaking into other child processes, input and terminate hanging under heavy output, and double paste; fix the Windows daemon build
- 对话中可直接刷新模型列表；修复 `@Bot /new` 被改写；群聊顶部显示未提交改动的增删行数；切换会话保持列表滚动位置 / Refresh models from chat; fix `@Bot /new` being rewritten; show added/removed lines of uncommitted changes in the chat header; keep the conversation list's scroll position

## v0.4.3 — 2026-10-27

- 切换工作目录立即取消同一 Bot 的旧 clone，不再等待卡住的 Git；旧请求的迟到回包不会覆盖新目录 / Switching a workspace cancels its Bot's previous clone immediately instead of waiting behind a stuck Git command; late replies cannot overwrite the new directory
- 取消 clone 时终止其 SSH/HTTPS 子进程，并清理托管 `.partial` 目录；本机目录不删除 / Cancelling a clone terminates its SSH/HTTPS children and removes the managed `.partial` directory without deleting local directories
- HTTP(S) Git 传输连续 30 秒低于每秒 1 字节时明确报网络问题，大仓库仍不受总 clone 时长限制 / HTTP(S) Git transfers stalled below one byte per second for 30 seconds report a network problem; large repositories still have no total clone deadline
- 修复 daemon 重连与新入群目录选择竞态，避免自动 clone 覆盖等待确认或刚选择的工作区 / Fix daemon reconnect racing new workspace choices, so automatic cloning cannot replace an unconfirmed or newly selected directory

## v0.4.2 — 2026-10-26

- Codex 的「工作区写入」档改用 `workspace-write`，不再与「只读」档混用；升级 Codex ACP 适配器到 2.2.2，要求 Codex CLI ≥ 0.160.1 / Codex workspace mode now uses `workspace-write` instead of sharing the read-only mapping; Codex ACP is pinned to 2.2.2 and requires Codex CLI 0.160.1 or later
- 扩充只读命令与工作区内读取/搜索工具的免审范围，同时保留写入、命令执行、网络、越界路径、高危命令和基准分支保护审批 / Expand automatic approval for read-only commands and in-workspace read/search tools while retaining approval for writes, command execution, network access, out-of-scope paths, dangerous commands and protected base branches
- 审批卡展示具体原因；服务端迁移 `0081` 给 `approvals` 新增 `reason` 列，旧 daemon 与旧服务端缺少该字段时保持兼容 / Approval cards explain the request reason; server migration `0081` adds `approvals.reason`, with backward-compatible defaults for older daemons and servers

## v0.4.1 — 2026-10-26

- macOS 新增「关闭窗口后隐藏程序坞图标」设置：开启后关闭窗口仅保留菜单栏图标，可从菜单栏重新打开；后台 daemon 继续运行，默认保持原行为 / macOS adds "Hide the Dock icon when the window closes": leave only the menu-bar icon after closing, reopen it from there, and keep the daemon running; the previous behavior remains the default
- 包含已在 main 的 Git 管理第二期 R1–R5：提交与差异查看、检出/拉取/推送、交互式变基、三栏冲突解决、文件注解与贮藏、受控 Git 操作控制台 / Includes the Git-management phase two R1–R5 work already on main: commit and diff views, checkout/pull/push, interactive rebase, three-way conflict resolution, file annotations and stashes, and a guarded Git command console
- 服务端部署自动执行迁移 `0080`，给 `git_operations` 新增 `detail` 列；需要配套的 daemon 与桌面端才能使用新的 Git 协议能力 / Server deployment automatically runs migration `0080`, adding `git_operations.detail`; matching daemon and desktop clients are required for the new Git protocol capabilities

## v0.4.0 — 2026-10-23

- Git 管理对标 IntelliJ IDEA：Commit 窗口、完整差异视图、带提交图的 Git Log、比较、分支弹窗、合并冲突三方解决、贮藏、注解和文件历史 / IDEA-style Git management: Commit window, full diff viewer, Git Log with commit graph, compare, branch popup, three-way conflict resolution, stashes, blame and file history
- Git 写操作扩到 23 种：分支、合并、变基、优选、还原、重置、贮藏、标签与冲突解决；新增 `gitOps3` 协议能力、`git_operations.args` 迁移，以及所有 Git 读写的仓库选择 / Git writes expand to 23 actions including branch, merge, rebase, cherry-pick, revert, reset, stash, tags and conflict resolution, with the `gitOps3` capability, `git_operations.args` migration and repository selection on every Git read and write
- 受控写操作沿用主人直执行、成员审批、运行中拒绝与基准分支保护；危险操作二次确认，非基准分支只允许 `--force-with-lease`；提交类操作显式使用 Bot 身份 / Guarded writes keep owner-direct execution, member approval, refusal during runs and base-branch protection; dangerous actions ask again, non-base force pushes use only `--force-with-lease`, and commit-oriented actions use the Bot identity explicitly

## v0.3.9 — 2026-10-23

- 后台任务跑完后 Bot 自主续跑单独开一轮运行（「后台任务完成后继续」），回复、审批、改动与用量照常记录，不再丢失或被自动拒绝；有后台任务时不再回收空闲的 agent 进程 / A Bot's own continuation after a background task runs as a new run ("Continued after background task") with its reply, approvals, changes and usage recorded instead of dropped or refused; idle agent processes are no longer recycled while background tasks run
- 新增 Bot 工具 `plugin_catalog` 与 `creation_propose`：对话里的创作需求由 Bot 发「创作确认卡」，成员开始、改参数或不用了 / New Bot tools `plugin_catalog` and `creation_propose`: Bots answer creation requests in the chat with a proposal card members start, edit or dismiss

## v0.3.8 — 2026-10-22

- 子仓库与嵌套仓库并入 Git 分支下拉，按「仓库 → 分支」两级树展示，可直接切换或拉取主仓库和子仓库分支；执行位置、Git 操作与文件入口合并到统一的工作区菜单 / Subrepositories and nested repositories join the Git branch picker as a two-level repository → branch tree; switch or pull branches in the main repository and subrepositories, and use one workspace menu for location, Git, and files
- `git.refs` / `git.action` 支持可选 `repo` 参数，daemon 拒绝越出工作区或附加目录的路径，并上报新的 `gitRepos` 能力 / `git.refs` / `git.action` accept an optional `repo` parameter; the daemon rejects paths outside the workspace or extra folders and advertises the new `gitRepos` capability
- 托管目录 / 本机目录标签与基准分支说明收进菜单，去掉重复的当前分支、未提交数量与独立子仓库入口 / Workspace kind and base-branch details move into the menu; duplicate current-branch, uncommitted-count, and standalone subrepository entries are removed

## v0.3.7 — 2026-10-22

- 手动 Git 第一期：Git 状态实时刷新、「获取远程更新」，提交可只选部分文件（成员申请同样），提交历史与文件对比显示差异，推送说明与被拒提示，切换分支、提交、推送进群事件 / Manual Git, phase one: live status and "Fetch remote updates", commits of selected files only (member requests too), diffs in the history and file compare, clearer push, and group events for switch, commit and push
- 定时任务每次在独立的新会话中运行，不续接群内会话 / Scheduled tasks run in a fresh session each time and no longer resume the group's session
- `client_release_publish` 支持 `dir` 一次上传整个发布目录，审批一次 / `client_release_publish` takes `dir` to upload a whole release directory with one approval

## v0.3.6 — 2026-10-21

- 手动 Git 操作：Git 状态条切换分支、拉取、提交、推送，非主人发起需 Bot 主人审批，运行中禁止写操作，推送基准分支需二次确认 / Manual Git: switch branches, pull, commit and push from the Git bar; non-owners' requests need the Bot owner's approval, writes are refused during runs, pushing the base branch asks again
- 提交历史与按分支/提交查看、对比文件树 / Commit history, and file trees at any branch or commit with a compare mode
- 客户端更新提示显示具体更新说明，后台可上传或编辑 / Client update prompts show the release notes, uploaded or edited in the admin

## v0.3.5 — 2026-10-21

- 插件：配置中心/团队/群上传与启用插件，「✦ 创作」面板把创作任务交给 Bot，内置「网页原型」插件；系统参数总开关，默认关闭 / Plugins: upload and enable plugins per platform, team and group, hand creative work to Bots from the "✦ Create" panel, official "Web prototype" plugin; behind a system switch, off by default
- 密钥管理：平台/团队/群/个人四层，运行时只以环境变量注入并按值打码，MCP 用 `${secret:NAME}` 引用，「填写密钥」卡片 / Secrets: platform, team, group and personal layers, injected only as environment variables and masked by value, referenced from MCP as `${secret:NAME}`, "Fill in secret" cards
- 输入框上方「待处理」区；Bot 进度卡片（飞书同步）；图片预览多图切换；手机端多处布局修复 / Pending dock above the composer; Bot progress cards (mirrored to Feishu); multi-image preview; mobile layout fixes

- 刷新模型：Bot 设置页「刷新模型」让所在机器立即重新探测 agent 的可选模型；`~/.codex/config.toml`、`~/.claude/settings.json` 改动后，机器自动重新探测，不必重启 / Refresh models: a "Refresh models" button in Bot settings makes the machine probe the agent's models again now; editing `~/.codex/config.toml` or `~/.claude/settings.json` triggers a re-probe automatically, no restart needed

## v0.3.4 — 2026-10-19

- 上下文与压缩：圆环按 Claude Code 实际压缩点（窗口 − 输出预留 − 13k）标记与变色，关闭自动压缩时提示停下点；压缩开始/结束上报，群里显示「已自动压缩 167k → 12k」，运行过程可看压缩摘要；压缩可附保留重点；上下文占用不再计入用量；桌面端工作区与概览显示占用圆环 / Context & compaction: the ring marks and colours by where Claude Code really compacts (or where it stops when auto-compaction is off); compactions are reported in the group and the run process with their summary; manual compaction takes instructions; occupancy no longer counts as usage; context rings in the desktop app
- 群聊上下文按 token 预算附带（默认 8000，恢复失败补送 16000），不再限条数 / Group context is attached within a token budget instead of a message count
- 群知识库：群内 markdown 条目所有 Bot 可读，成员手动维护、Bot 用 kb_* 工具维护，版本历史与回滚，管理员置顶/删除，消息「存入知识库」 / Group knowledge base: markdown entries every Bot of the group reads, maintained by members and Bots (kb_* tools), versioned with rollback, pinned by admins, "Save to knowledge base" on messages
- 运行详情：过程带时间点、可按失败/需处理/命令筛选，命令输出可搜可复制；直接审批与回答提问；失败原因横幅（含桌面端）与「重新运行」 / Run details: timestamps, filters, searchable output, approve and answer in place, failure banners (desktop too) and Re-run
- 定时任务可按候选 Bot 选模型与思考程度；群已读时清掉对应「被 @」通知；搜索、未读、实时推送与 daemon 多项性能优化 / Per-Bot model and effort for scheduled tasks; reading a group clears its mention notifications; many performance improvements

## v0.3.3 — 2026-10-17

- Agent 设置：供应商常用配置改为控件（上下文窗口按模型带出、自动压缩、输出上限、思考、beta、工具搜索、API 超时）；机器级「Agent 设置」（语言、思考、署名、git 指令、自动记忆、自动压缩、Bash 超时、非必要流量、继承本机 CLI 配置），Bot 可覆盖语言/思考/署名；每项标来源，下一轮生效；圆环标压缩点、运行详情显示设置来源、`gg agents settings`、环境变量密钥打码 / Agent settings: provider controls (context window from the model, auto-compact, output limit, thinking, betas, tool search, API timeout); per-machine Agent settings with per-Bot overrides; sources shown, applied from the next turn; compaction point on the context ring, settings in run details, `gg agents settings`, masked secrets
- 撤回 5 分钟内可重新编辑；Bot 回复里的文件路径可点击；分支到新聊天；引用 Bot 消息不再触发它 / Edit after recall, clickable file paths, branch into a new chat, quoting a Bot no longer triggers it
- 会话列表按最新消息排序并显示运行状态；⌘K 搜会话名；「执行位置」面板 / Conversations sorted by latest message with run status; ⌘K finds conversations; execution location panel
- 飞书：单聊 Bot 的飞书应用即可对话；审批与提问合进运行卡片；可关闭网页消息同步 / Feishu: direct chats with a Bot's app, approvals in the run card, optional web sync
- `hand_off` 跨群；成员只读查看群 MCP / Skill；自装 Codex、Claude Code 一键升级；更少的只读命令审批 / Cross-group `hand_off`, read-only MCP / Skill view, upgrades for self-installed CLIs, fewer approvals

## v0.3.2 — 2026-10-15

- 桌面端私服优先更新：先向已绑定的服务器检查更新（`GET /api/desktop-update/:target/:arch/:current`），服务器发布了本平台的更新包与签名就从服务器下载，否则照旧检查 GitHub；「客户端发布」接受 `Gonggong_*.app.tar.gz(.sig)` 与 `*-setup.exe.sig`，新增「桌面端自动更新」列 / Server-first desktop updates: the app asks its server first and downloads from it once the platform's update package and signature are published, else GitHub as before; Client releases take `Gonggong_*.app.tar.gz(.sig)` and `*-setup.exe.sig`, with a new "Desktop auto update" column
- Bot 通过内置 MCP 管理平台/团队/群三层 MCP，密钥经「填写密钥」卡片由发起人填写 / Bots manage platform, team and group MCP servers through the built-in MCP; secrets are filled in by the requester on a card
- 群可单独关闭继承的 Skill 与 MCP / Groups can switch off inherited Skills and MCP servers
- 飞书：Bot 发自定义卡片（`feishu_send_card`）、从飞书群创建共工群或反向创建、同步群成员、飞书通知 / Feishu: custom cards from Bots, create groups either way, member sync, notifications
- 会话列表右键菜单（置顶、免打扰、标记、完成）、被 @ 提醒、聊天顶栏可点击、悬停名片一键 @ / Conversation context menu (pin, mute, mark, complete), mention alerts, clickable chat header, @ from hover cards
- Bot 可在多个附加目录工作；入群不再静默克隆、等主人确认；群可解绑仓库、禁止直推基准分支 / Extra folders for Bots; joining no longer clones silently; unbind repos, block direct pushes to the base branch
- 文件工作区「用本地应用打开」：由 Bot 所在机器用访达、Cursor、VS Code、终端等打开工作区 / "Open with" in the files workspace: the Bot's machine opens the workspace in Finder, Cursor, VS Code, a terminal…
- 头像上传与裁剪、申请共享他人的 Bot、会话统计、Codex 启动前检查 CLI、手机端输入框与布局修复 / Avatar upload and crop, requesting shared Bots, conversation stats, Codex CLI check, mobile composer and layout fixes

## v0.3.1 — 2026-10-10

- Bot 共享 / Bot sharing：主人可把 Bot 共享给团队成员，对方能私聊它（每个私聊独立托管工作区，命令审批仍归主人，主人可在通知里直接批准）并查看配置；取消共享后私聊转为只读 / Owners share a Bot with teammates, who can DM it (each DM in its own managed workspace; approvals stay with the owner, who can decide right from the notification) and see its settings; unsharing turns those DMs read-only
- Bot 详情页按编辑表单分组展示全部配置，宽屏双栏 / The Bot page shows every setting, grouped like the editor, in two columns on wide screens
- 团队 Skill：上传、在线编辑、版本历史与回滚，随运行下发给 Claude Code / Codex，Agent 也能通过内置 MCP 管理 / Team Skills: upload, edit online, version history and rollback, delivered to Claude Code / Codex with each run, manageable by agents through the built-in MCP
- 群成员批量添加、普通成员可拉人（可设为仅管理员）、私聊可改名；输入栏上方显示运行中的 Agent / Add several members at once, members may invite (or admins only), rename DMs; running agents pinned above the composer
- 工作区 diff 与 Git 状态按仓库拆分（子模块 / 嵌套仓库）；中文文件名不再显示为转义 / Diffs and git status split per repo (submodules, nested repos); Chinese file names no longer escaped
- 审批降频：只读命令免审、「始终允许」记为最小前缀并跨群生效、高危命令始终询问 / Fewer approvals: read-only commands run unasked, 始终允许 remembers the smallest prefix across groups, dangerous commands always ask
- 内置 MCP 新增 `client_release_publish`：系统管理员可让 Bot 把本机构建的客户端直接发布到当前空间 / New built-in MCP tool `client_release_publish`: a sysadmin can have a Bot publish client builds made on its machine straight to the current space
- 飞书：客户端内静默登录、群成员双向同步 / Feishu: silent sign-in inside the Feishu client, two-way group member sync

## v0.3.0 — 2026-10-07

- 绑定即用 / Binding just works：`gg` 与桌面端不再校验或固定服务器 HTTPS 证书指纹（自签证书直接可用，换证书无需重新绑定），`http://` 可连接任意服务器；旧服务器生成的 `--fingerprint` / `fp=` 仍可粘贴，会被忽略 / `gg` and the desktop app no longer verify or pin the server's HTTPS certificate (self-signed works as is, no re-binding after a certificate change) and accept `http://` for any server; `--fingerprint` / `fp=` from older servers are still accepted and ignored
- 默认演示环境 / Default demo environment：[http://gg.uyoqu.com](http://gg.uyoqu.com/)，注册即可体验 / sign up and try it without deploying
- Windows 桌面端 / Windows desktop app：NSIS 安装包（内置 daemon、托盘、自动更新），由 GitHub Actions 在发布时构建并加入更新源 / NSIS installer (built-in daemon, tray, auto update), built by GitHub Actions on release and added to the update feed
- Windows：双击 `gg.exe` 不再一闪而过，改为说明用法并等待回车；桌面端启动的 git、node 等子进程不再弹出控制台窗口；首次运行不再打印日志目录错误 / Double-clicking `gg.exe` explains how to run it instead of flashing; child processes of the desktop app open no console windows; no log-directory error on first run
- Windows 目录选择器可切换磁盘，「上一级」停在盘符根目录 / The Windows folder picker switches between drives, and Up stops at the drive root
- 仓库统一 LF 换行（`.gitattributes`），修复 Windows 检出后 Docker 部署的服务端无法启动 / LF line endings everywhere (`.gitattributes`): the Docker server failed to start from a Windows checkout

## v0.2.0 — 2026-10-05

- 强制同步 / Force sync：同一个群里多台机器上的 Bot 共享一份工作区——乐观并发替代群锁，逐路径提交，冲突时自动三方合并，合并不了交给管理员或 Bot 主人逐文件处理；群顶部状态栏与同步面板显示版本与各副本状态；离线补齐、本地改动保留或丢弃、疑似密钥文件拦截；已在两台机器间跨机验证（10 万文件仓库）
  Bots on different machines share one workspace per group: optimistic concurrency instead of a group lock, per-path commits, automatic three-way merges, manual per-file resolution by the admin or Bot owner when needed; status bar and sync panel; offline catch-up, keep-or-discard for local edits, secret-file guard; tested across two machines (100k-file repo)
- 定时任务 / Scheduled tasks：群与私聊可挂定时任务，到点 @ 最合适的 Bot 执行；Agent 也能通过内置 MCP 创建 / Groups and DMs run tasks on a schedule, picking the best-suited Bot; agents can create them through the built-in MCP
- 团队层级 / Teams：多团队切换，Bot 归团队、机器归个人 / Switch between teams; Bots belong to teams, machines to people
- 飞书联动 / Feishu (Lark)：扫码一键创建应用、飞书登录、群绑定；运行卡片流式打字机上屏、状态表情回复、预览卡片同步到飞书 / One-scan app setup, Feishu login, group binding; streaming run cards, status reactions, preview cards in Feishu
- 演示模式 / Demo mode：后台一键开启，限制公开链接、远程操作、完全访问档位与改密码 / One switch in the admin console limits public links, remote control, full access and password changes
- 自动更新 / Auto update：`gg` 在服务器未发布版本时每 6 小时检查 GitHub Releases 并在空闲时自升级；macOS 桌面端后台下载新版本，提示「立即重启」/ `gg` checks GitHub Releases every 6 hours when the server publishes no build and upgrades itself when idle; the macOS app downloads updates in the background and offers a restart
- 帮助手册新增视频介绍（宣传片与功能讲解）/ Video intro (promo and walkthrough) in the docs

## v0.1.0 — 2026-10-01

首个公开版本 / First public release.

- 群聊协作：在群里 @ Bot，成员机器上的 Claude Code / Codex 开工；追加、打断、`/stop`，Bot 之间接力
- 自托管：server（Fastify + PostgreSQL）只做路由、中继与审计；daemon `gg`（Rust）只向外连接，模型 Key 与 git 凭据留在成员机器
- 过程与改动：思考、工具调用、命令输出实时回传；diff、Git 状态、文件树、token 与上下文用量
- 结果预览：网页、接口、静态报告、桌面应用窗口、微信小程序模拟器在群里打开，可生成限时公开链接
- 权限与审批：只读 / 工作区可写 / 完全访问三档，越档操作由 Bot 主人审批；Bot 可在群里向成员提问
- 国内开箱即用：默认 npmmirror，一键安装 Node、Claude Code、Codex，内置模型厂商预设，可导入 CC Switch 配置
- macOS 桌面端（内置 daemon，已签名公证）；`gg` 支持 macOS / Linux / Windows
- Docker Compose 一键部署
- 中文 / English 界面
