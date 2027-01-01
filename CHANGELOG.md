# 变更记录

本文件由 `pnpm run release` 维护：条目机械取自 `git log`（上一版 tag 之后），
不做摘要、不调用模型——"这一版改了什么"必须能一条条核对到提交。

## [0.9.27] - 2027-01-02

**验证**：`pnpm run check + build:web` 全绿（**3389** 条测试，0 失败）。

- fix: cover collaboration conversation boundaries
- fix: allow work directory for collaboration
- feat: create collaboration conversations
- fix: reuse drafting view for experiments
- feat: create experiment conversations
- fix: keep chat side tabs visible
- feat: add experiment runtime control
- docs: defer commits until design is settled
- docs: support goal-driven experiment records
- docs: simplify experiment workspace workflow
- docs: redesign experiment demo as a chat workspace
- docs: move experiment directory to page footer
- docs: add work directory tree to experiment demo
- docs: open experiment reports in FileViewer
- docs: simplify experiment demo to generic list and links
- docs: annotate experiment and platform display ownership
- docs: show experiment flow adjustments in demo
- docs: add experiment preparation handoff to demo
- docs: add experiment loop interface demo
- fix: answer chat questions before making changes
- fix: do not label empty files as too large

## [0.9.26] - 2027-01-01

**验证**：`pnpm run check + build:web` 全绿（**3357** 条测试，0 失败）。

- fix: expose file viewer API bases for release checks
- feat: keep chat command output compact and save full logs
- fix: stop chat commands only after 30 minutes without output
- feat: move work directory actions into chat header and add terminal button
- fix: make modal height ownership enforceable
- fix: render markdown in standalone file viewer

## [0.9.25] - 2027-01-01

**验证**：`pnpm run check + build:web` 全绿（**3336** 条测试，0 失败）。

- fix: align command process UI with style rules
- docs: show installed LAN share command
- docs: clarify LAN remote directory sharing
- fix: restrict LAN peers to remote directory
- feat: share remote directory on LAN
- feat: namespace skill-pack slash commands
- feat: group installed skills by skill pack
- feat: remove authorized external chat paths
- feat: validate external chat paths before authorizing
- feat: support Windows UNC paths in chat access
- feat: authorize external paths mentioned in chat
- feat: add task isolation hooks for codex
- fix: allow platform manager to read referenced material
- fix: migrate legacy platform manager guidance
- feat: centralize team guidance behind template tag
- fix: finish voice input before sending chat
- feat: manage chat command processes globally
- fix: place chat command action inside code block
- fix: compact install catalog rows

## [0.9.24] - 2026-12-31

**验证**：`pnpm run check + build:web` 全绿（**3300** 条测试，0 失败）。

- test: stabilize codex concurrency gate
- fix: restore release validation gate
- feat: add installable skill packs
- fix: restore line numbers in editable file viewer
- fix: render file links with line one normally
- fix: disable dev triggers and preserve html anchors
- docs: require local web UI builds
- fix: expose FileViewer edit action
- feat: improve chat and editor workflows
- docs: remove optional install variant
- feat: publish stable install package name
- docs: simplify user-facing README

## [0.9.23] - 2026-12-31

**验证**：`pnpm run check + build:web` 全绿（**3272** 条测试，0 失败）。

- feat: unify local and remote install catalogs
- feat: bundle agent skills for remote installs
- fix: sync skills with remote agent installs
- fix: simplify remote directory error copy
- feat: integrate remote catalog with daemon profiles
- docs: require approval for API version bumps
- feat: version trigger service protocol
- feat: isolate trigger service dependencies

## [0.9.22] - 2026-12-30

**验证**：`pnpm run check + build:web` 全绿（**3379** 条测试，0 失败）。

- fix: stabilize Windows release checks
- refactor: remove trigger service simulation
- refactor: simplify trigger service details
- refactor: redesign trigger request task association
- fix: accept execution agentId in trigger requests
- refactor: move trigger agent selection into service config
- fix: pass trigger workdirs at request time
- feat: declare trigger executor slots in service manifest
- fix: expose trigger concurrency on trigger page
- feat: use global trigger concurrency limit
- fix: simplify trigger service routing
- fix: unify trigger service save action
- style: tighten trigger service layout
- feat: add programmatic trigger services
- docs: commit completed features by default
- docs: record platform compatibility guardrails
- test: lock supported platform matrix
- test: isolate git fixtures from host line endings
- fix: centralize cross-platform path containment

## [0.9.21] - 2026-12-29

**验证**：`pnpm run check + build:web` 全绿（**3354** 条测试，0 失败）。

- feat: protect macOS task CLI sessions from throttling
- fix: retry transient GitHub release failures

## [0.9.20] - 2026-12-28

**验证**：`pnpm run check + build:web` 全绿（**3332** 条测试，0 失败）。

- fix: isolate team MCP configs per daemon
- fix: satisfy release checks
- test: skip generated cache in safety scan
- chore: remove unused team copy keys
- feat: add multi-agent team collaboration

## [0.9.19] - 2026-12-27

**验证**：`pnpm run lint`、根 `tsconfig.json` 类型检查、`pnpm run build:web` 通过；`process-tree` / `codex-backend` / `jsonrpc-transport` 共 **46** 条测试全过。全量 `pnpm run check` 被既有未跟踪 WIP `apps/web/src/lib/team.test.ts` 的类型错误挡住（与本版无关）。

- fix: 大帧切行改为 O(n)，修 codex thread/resume 大历史超时

## [0.9.18] - 2026-12-27

**验证**：`pnpm run check + build:web` 全绿（**3249** 条测试，0 失败）。

- ci: annotate failed test details

## [0.9.17] - 2026-12-27

**验证**：`pnpm run check + build:web` 全绿（**3249** 条测试，0 失败）。

- test: stabilize Windows directory watch assertions

## [0.9.16] - 2026-12-27

**验证**：`pnpm run check + build:web` 全绿（**3249** 条测试，0 失败）。

- feat: improve recovery flows and file viewer usability

## [0.9.15] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3245** 条测试，0 失败）。

- feat: improve settings recovery and sign-in flow

## [0.9.14] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3242** 条测试，0 失败）。

- feat: improve skill workflow and interaction recovery

## [0.9.13] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3231** 条测试，0 失败）。

- perf: bound long chat rendering and incremental sync
- perf: reduce chat polling and storage overhead

## [0.9.12] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3208** 条测试，0 失败）。

- test: stabilize Windows Node 22 suite

## [0.9.11] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3208** 条测试，0 失败）。

- test: relax Windows directory watch polling budget

## [0.9.10] - 2026-12-26

**验证**：`pnpm run check + build:web` 全绿（**3208** 条测试，0 失败）。

- fix: include target path when no file manager opener exists
- fix: unblock remaining Windows checks
- fix: stabilize Windows release checks

## [0.9.9] - 2026-12-25

**验证**：`pnpm run check + build:web` 全绿（**3207** 条测试，0 失败）。

- test: make daemon log timestamps timezone-safe

## [0.9.8] - 2026-12-25

**验证**：`pnpm run check + build:web` 全绿（**3207** 条测试，0 失败）。

- test: stabilize runWithLimit ordering check
- fix: unblock release gate

## [0.9.7] - 2026-12-25

**验证**：`pnpm run check + build:web` 全绿（**3204** 条测试，0 失败）。

- fix: improve form and dialog accessibility
- fix: register relocated daemon probes
- refactor: extract daemon voice routes
- feat: unify health diagnostics and daemon routes
- refactor: extract daemon maintenance routes
- feat: sign release manifests
- feat: add verified full data backup and restore
- perf: cache long chat rendering and trace triggers
- ci: add stable browser and Windows gates

## [0.9.6] - 2026-12-24

**验证**：`pnpm run check + build:web` 全绿（**3171** 条测试，0 失败）。

- fix: harden FileViewer and Windows file handling

## [0.9.5] - 2026-12-24

**验证**：`pnpm run check + build:web` 全绿（**3166** 条测试，0 失败）。

（这一版没有新提交）

## [0.9.4] - 2026-12-24

**验证**：`pnpm run check + build:web` 全绿（**3164** 条测试，0 失败）。

- fix: render local file assets and widen FileViewer

## [0.9.3] - 2026-12-23

**验证**：`pnpm run check + build:web` 全绿（**3158** 条测试，0 失败）。

- feat: consolidate built-in generators under platform manager

## [0.9.2] - 2026-12-22

**验证**：`pnpm run check + build:web` 全绿（**3138** 条测试，0 失败）。

- feat: harden triggers, paths, layouts, and chat scrolling

## [0.9.1] - 2026-12-20

**验证**：`pnpm run check + build:web` 全绿（**3099** 条测试，0 失败）。

- feat: load long chat conversations by recent-turn pages

## [0.9.0] - 2026-12-20

**验证**：`pnpm run check + build:web` 全绿（**3089** 条测试，0 失败）。

- feat: complete trigger workflow and optimize long chats

## [0.8.0] - 2026-12-20

**验证**：按使用者要求本次升版未重新运行测试。

- feat: unify trigger settings and directory watching
- refactor: make directory trigger setup intuitive
- feat: derive directory trigger workdirs from event directory
- fix: start new task line when trigger workdir changes
- fix: hide triggered badge in trigger list
- fix: refresh tasks after trigger

## [0.7.10] - 2026-12-20

**验证**：`pnpm run check + build:web` 全绿（**3027** 条测试，0 失败）。

- fix: use semantic trigger section headings
- style: compact trigger form layout
- feat: configure directory trigger actions
- fix: show trigger variables only in prompt editor
- fix: keep prompt editor footer visible
- fix: show trigger variables inline
- fix: simplify trigger template variables
- feat: fold script collectors into scheduled triggers
- fix: guard compact field headings globally
- fix: compact field labels and hints
- fix: default trigger titles to trigger time
- refactor: simplify trigger task routing
- refactor: keep trigger routing internal
- refactor: organize trigger configuration by stage
- fix: tidy scheduled trigger form layout
- fix: pin trigger work directories
- feat: add unified trigger center
- fix: make focused FileViewer line numbers readable
- feat: support all highlight.js languages
- fix: render source files and preserve viewer lines
- fix: keep code files on highlighted view for line jumps
- fix: open linked files on source view when line is specified
- docs: document direct release installation

## [0.7.9] - 2026-12-19

**验证**：`pnpm run check + build:web` 全绿（**2984** 条测试，0 失败）。

- feat: add app updates and release management
- fix: stabilize task workbench layout probe
- feat: add agent workbench for tasks
- fix: align settings type icon size
- feat: render task runs as chat timeline

## [0.7.8] - 2026-12-18

**验证**：`pnpm run check + build:web` 全绿（**2891** 条测试，0 失败）。

- fix: gate ASR model proxy behind --github-proxy
- fix: allow FileViewer to read outside workdirs

## [0.7.7] - 2026-12-18

**验证**：`pnpm run check + build:web` 全绿（**2883** 条测试，0 失败）。

- fix: guard form label layout
- fix: align large file jump controls
- fix: align large file toolbar controls
- feat: load large text files by line
- fix: guard persisted nullability semantics
- fix: preserve read state across daemon restarts
- fix: use dedicated work root for dev profile
- test: verify FileViewer default-open button in browser
- feat: add configurable file open policies

## [0.7.6] - 2026-12-17

**验证**：`pnpm run check + build:web` 全绿（**2843** 条测试，0 失败）。

- 护栏：脚本命令统一走跨平台执行入口
- 修复 Windows 安装脚本的 .cmd 执行问题
- feat(chat): 在聊天栏头显示工作目录
- feat(chat): 在对话列表显示执行和未读状态
- fix(ui): centralize native select sizing
- fix(chat): keep memory type options fully visible
- feat(memory): add evidence-based memory tidy directions

## [0.7.5] - 2026-12-16

**验证**：`pnpm run check + build:web + probe:layout` 全绿（**2793** 条测试，0 失败）；`probe:layout` **537/537**。

- 修复布局探针的过期定位假设
- 修复发版探针在构建前运行
- 智能体详情展示代码发送任务说明
- 中文输入句首顿号自动转为斜杠命令
- 补充护栏分层设计文档
- 修复 running 状态初期取消被误报 409

## [0.7.4] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2787** 条测试，0 失败）。

- 修复时间格式测试依赖系统 locale
- 聊天列表支持置顶

## [0.7.3] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2781** 条测试，0 失败）。

- 文件查看器原文填满浮层且行号随正文滚动
- 页面写动作收口到领域命令并加 lint 护栏

## [0.7.2] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2749** 条测试，0 失败）。

- codex 的 thread/resume 必须带策略字段（D542）——修「第 2 轮起 .git 只读、提交失败」
- 文档里的 pnpm run 必须存在（D541）
- 候选入库统一由 adoptCandidate 重拉列表

## [0.7.1] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2742** 条测试，0 失败）。

- install:app 不再硬依赖 git：没有 git 就装当前工作区（D539 订正）
- README：安装一节改成表格化（前置条件/两条路/开发版三步/安装版一条命令/频道/日常操作）
- README：修正安装一节的顺序，并补两个版本各自的日常命令
- 频道 --profile：开发版与安装版默认不撞（D540）

## [0.7.0] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2724** 条测试，0 失败）。

- 一条命令装：pnpm run install:app（默认最新 tag，--tag 指定版本）（D539）
- 改成官方安装做法：bundle 单包 + npm pack → npm i -g（D538）
- 本机安装一份独立运行的副本（D537）

## [0.6.0] - 2026-12-14

**验证**：`pnpm run check + build:web` 全绿（**2707** 条测试，0 失败）。

- 审查一遍：需求归用户、格式归生成者（D536 订正）
- 撤掉「从现成的东西搬」：格式留在资料里，怎么搬是用户自己提的要求（D536 订正）
- 生成者身份收口：只讲格式，不枚举「两条来路」（D536 订正）
- 生成者能造多技能智能体（D536）
- 修「智能体」标签被压成一字一行（D535 订正）
- 引用挑选器加宽 + 按智能体过滤 + 全选（D535）
- 引用挑选器显示智能体名、撤掉 5 段上限（D534）

## [0.5.2] - 2026-12-13

**验证**：`pnpm run check + build:web` 全绿（**2699** 条测试，0 失败）。

- 撤掉「对话常驻技能」（D533）+ 默认模版移除技能段

## [0.5.1] - 2026-12-13

**验证**：`pnpm run check + build:web` 全绿（**2701** 条测试，0 失败）。

- 关停测试改为轮询等待 run 启动（修并行全量时的偶发红）
- 覆盖重装复用旧记录 id（D532）——修「点覆盖后没有真正覆盖」
- 检查更新 → 覆盖重装用「检查实际读的来源」，修「覆盖了但没真正覆盖」
- git 下载/更新也走加速器（D531，前缀模式）
- git 直连 GitHub 降级 HTTP/1.1：HTTP2 framing 错误的修复
- 检查更新纳入 agents/（D530 subagent 定义）——"来源加了 subagent 定义"不再误报已最新
- pstack 实体补上自带 subagent 定义（D530）：poteto-agent + comment-sicko 转成 codex .toml
- 编辑页警告：智能体自带的 subagent 定义与所选 CLI 不匹配（D530 界面）
- 智能体自带 subagent 定义（D530）：随包携带、run 时按扩展名注入受管 home 的 agents/
- git 部分检出直连（订正 D525）：加速器只用于清单抓取，git 路不挂 http.proxy
- GitHub 抓取改 git 部分检出（D525）：智能体与技能下载共用一套 code

## [0.5.0] - 2026-12-13

**验证**：`pnpm run check + build:web` 全绿（**2686** 条测试，0 失败）。

- 2026-12：智能体安装对齐技能（「可统一的都统一」）
- 2026-12：智能体实体包「检查更新」（来源可追溯）
- 2026-12：安装独立页 + catalog v2 实体安装 + pstack 收录
- docs：会话交接摘要（D522–D524 + 版本 0.4.0→0.4.2 + 可选后续两条）

## [0.4.2] - 2026-12-13

**验证**：`pnpm run check + build:web` 全绿（**2659** 条测试，0 失败）。

- D524 内置与技能命令收成同一个 SlashCommand 接口 + 同一张命令表（commandsFor），展开一条调用路径

## [0.4.1] - 2026-12-12

**验证**：`pnpm run check + build:web` 全绿（**2659** 条测试，0 失败）。

- D523 不落地技能的 runtime 不再假装可用：不列命令、不展开、不许钉住（纪律句挪进 {{#skillRoot}}）

## [0.4.0] - 2026-12-12

**验证**：`pnpm run check + build:web` 全绿（**2658** 条测试，0 失败）。

- D522 技能正文不进消息：点名 + 任务标前缀，第一句话给出正文根目录与「读完再动手」的纪律
- D521 技能清单带上「一句话说明」（名字 — 首句，只对可自动启用的）
- D520 斜杠菜单加高度上限并让键盘高亮跟着滚
- D519（追加）原文面真正铺满：压过 .fv-pre 上限 + 去掉 inline-block 基线间隙
- D519 可编辑的原文面填满浮层（原来只有 192px，内容在里面自己滚）
- D518 技能正文改用 FileViewer 打开（不再自造编辑器）
- D517 独有技能编辑器搬进浮层（内联在半格里必然溢出）
- D516 独有技能列表改成两列（与共享技能同一套网格）
- D515 撤掉装技能包与检查更新（界面与命令行都不留），只保留单条技能写接口
- D514 独有技能列表自己滚：60 条技能的智能体不再把详情页撑出界面
- D513（第三、四步）技能即命令 + 常驻 + 更新检查
- D513（第二步）只许点名启用的技能不进第一句话的清单
- D513（第一步）技能包装进智能体：install 接口 + 列表瘦身 + 装包入口
- D512（追加）查看器标题栏改成单行：路径只留目录，头高 84→61px
- D512 查看器的工具栏搬进标题栏（路径改成副标题，正文从内容开始）
- D511 撤掉支持文件的目录层数上限，改成总文件数安全阀
- D510 一条深分支不该掐死整次技能扫描；maxHits 50→200

## [0.3.0] - 2026-12-12

**验证**：`pnpm run check + build:web` 全绿（**2647** 条测试，0 失败）。

- D509 只给作者写的链接加缺失批注：自动识别的路径不存在就原样显示
- D508 行内代码里的命令不再被当成文件路径
- D507 不存在的路径不再可点：存在性判据铺到查看器，/exists 三处共用一条路
- D506 ~ 开头的路径是主目录，不再拼成 pstack-zh/~/.claude/…
- D505 查看器里顺着文档走：相对链接就地打开，返回把文件与滚动位置一起带回来
- D504 没有结尾斜杠的目录链接也认（并回落到查看器），修掉点开是一页 JSON
- D503 PDF 的 iframe 去掉 sandbox 属性（响应 CSP 不动），并给探针补一条判据
- 删掉文件预览正文的 80ch 行宽上限（ch 不是字符数，实测只有 ~560px，导致提前换行）（D502）
- 文件预览：Markdown / 纯文本改用最宽档浮层，正文给 80ch 行宽上限（D502）
- 目录链接（[pstack-zh/](pstack-zh/)）不再降级成纯文字：渲染认结尾斜杠，点击在系统里打开该子目录（D501）

## [0.2.0] - 2026-12-11

**验证**：`pnpm run check + build:web` 全绿（**2619** 条测试，0 失败）。

- 「打开」挪到刷新旁边、去掉路径那一行（显示不全，改用 title）（D500）
- 右栏搬进正文内部：输入条回到整行宽，不再被右侧推动（D500）
- D500 补记：「打开」搬到路径那一行（右端）
- 「打开」搬到路径那一行（右端），栏底只留三颗附件入口（D500）
- 聊天页「工作目录的文件」改成右侧一列（照任务页），可收可展，附件三颗在栏底（D500）
- 目录选择框：位置回到左侧栏，并把它做成一条有底的轨道（分组 + 上次用过贴底）（D499）
- 目录选择框：去掉侧栏改单列（位置变顶部 chips、列表两列网格），高度放宽到 62vh/34rem（D499）
- D499 补记落地后按反馈改的那一轮（收窄去空白 + 只数子目录）
- 目录选择框：收窄尺寸去空白、条目数只数子目录（D499）
- 目录选择框重做：侧栏是位置、面包屑可点即改、搜索兼跳转、列表只列目录、高度恒定（D499）
- 「浏览…」用系统对话框：评估后不改，理由记在 DirPicker 文件头
- 修 release 两处自己的毛病：CHANGELOG 段间缺空行、"工作区有改动"量到了自己的写入（D498）

## [0.1.1] - 2026-12-10

**验证**：`pnpm run check + build:web` 全绿（**2616** 条测试，0 失败）。

- 改版本号之前必须跑过完整验证：release 第一步就是 check + build:web，不绿不放行（D498）
- 把发版节奏写进 CLAUDE.md 与 D497：手动发版，agent 收尾时提议（不加 pre-push 守卫）

## [0.1.0] - 2026-12-10

第一版。功能清单与来龙去脉见 `docs/README.md` 与 `docs/srs/requirements.md` §16 的决策记录，
不在这里重复一遍（两份清单必然漂）。
