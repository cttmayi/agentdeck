# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 这是什么

AgentDeck：跑在本机的 AI 工作台。你写一句话建一条任务，平台把它交给本机的一个 agent（claude / codex / generic）去做，全程看得到实时日志与工作目录里的产出；多智能体的流程由**编排**用代码写死（`workflows`），把关者就是流程里的又一次普通 run。

> ⚠️ 2026-11（D122–D129）：**报告摄取、审核 run、结构化判决、动作/工具包、返工、智能体组、执行-审核角色**整条产品链已经退场。上面那句「收报告 → 按标准审核 → 判决 → 有界动作 → 返工」不再成立——留着它是因为本仓库大量文档与注释是在那套概念下写的，读历史时需要对得上号。现在的心智模型只有三件事：**任务 → run → 产出**（+ 编排 = 用代码把多次 run 串起来）。

**开发者文档入口是 [`docs/README.md`](docs/README.md)**（代码结构、命令、技术选型、不变量、当前进行中的工作）。使用者文档是根 [`README.md`](README.md)。本文件只放高频操作与必须记住的硬约束——**深度细节一律去 docs，不要在这里堆。**

## 常用命令

后端**没有构建步骤**——`.ts` 由 Node 的类型擦除直接执行。前端是构建产物，不进版本库。
⚠️ **例外只有一处**（D538）：`pnpm run bundle:package` 会把 daemon 与全部内部包 bundle 成
单文件，用来 `npm pack` 成可安装的包（`npm i -g ./agentdeck-<版本>.tgz`）。**开发路径不受影响**
（`pnpm run daemon` 照旧直接跑 `.ts`）——不许把 bundle 变成日常运行的前提。

```bash
pnpm install
pnpm run build:web        # clone 后必做一次：界面是构建产物，daemon 起时会明确提示而不是发空白页

pnpm run daemon           # 本机 daemon（核心，必起）→ http://127.0.0.1:4517
pnpm run daemon:dev       # 开发频道（D540）：4519 + ~/.agentdeck/dev/** + ~/agentdeck-workspace-dev
                          # 与安装版同时跑时用它——两边的数据/工作区/技能根/端口全分开
pnpm run remote           # 远端服务（可选）→ http://127.0.0.1:4518（根路径即管理页）
pnpm run mcp              # 对外 MCP server（可选，stdio）
pnpm run cli status       # CLI（可选，daemon 的客户端，daemon 要在跑）
pnpm run sync-skills      # 推荐技能目录同步工具（可选，跑一次就退出）

pnpm run lint             # 规则判据（秒级；ESLint 9 + 自写规则 + 棘轮，见 docs/design/lint-rules.md）
pnpm run check            # lint + typecheck + 全量测试（提交前跑这个）
pnpm run typecheck        # 只类型检查（含 svelte-check）
pnpm run test             # 只跑测试
pnpm run test:watch       # 监听模式
pnpm run dev:web          # 界面开发模式：Vite(5173) 把 /api 代理到 daemon(4517)，改代码热更新

pnpm run probe:core       # PR / 发布门禁：真 Chrome 下的稳定核心界面冒烟
pnpm run windows:smoke    # PR / 发布门禁：Windows 真 OS 目录列表、监听与 Explorer 冒烟
pnpm run probe:layout     # daemon 界面完整布局检查（每日定时 / 手动，不进 PR 门禁）
pnpm run probe:remote     # 远端管理页完整检查（每日定时 / 手动，不进 PR 门禁）
pnpm run verify:release -- --tarball <tgz> --version <版本>  # 临时安装并启动发布包

pnpm run release patch    # 发一版：改 18 个 package.json 的版本号 + 写 CHANGELOG + 提交 + 打 tag vX.Y.Z（D497）
                          # 先跑 check + build:web；--with-probe 可加浏览器探针；--dry-run / --no-git 可选
```

**完整发版（硬规则）**：使用者说「升版本 / 发版 / 发布」或同意版本建议时，指的是**完整
GitHub Release 流程**，不是只改本地版本号。`pnpm run release ...` 只完成本地的验证、改号、
提交与 tag；之后必须继续：

1. `git push origin main` 推送版本提交；
2. `git push origin vX.Y.Z` 推送 tag，触发 `.github/workflows/release.yml`；
3. 等待并确认 release workflow 成功；
4. 确认 GitHub Release 已发布（不是 draft）且资产齐全。

任一步失败都要如实报告停在哪一步并按仓库的 retry 策略处理，不能把本地改号或本地提交说成
“已发版”。`--no-git` 只用于使用者明确要求“只改号、不提交、不打 tag”的情形，不能用于正常
发版。

**发版节奏（2026-12 使用者拍板）：手动，且 agent 要在每批改动收尾时提议。**
不是"每次提交都涨"：版本号是**发布信号**，自动涨等于没有信号（每次变 = 每次都没意义）。
所以每批交付结束时说一句「建议发 `0.x.0`（minor）/ `0.x.y`（patch）」，**使用者点头才跑**
`pnpm run release`。也不加 pre-push 的 tag 守卫（同一批拍板：靠约定，不靠钩子）。
⚠️ 界面上那半行 `提交 abc1234` 是现读 `.git` 的，**不需要发版**就会跟着提交变——
`vX.Y.Z` 只在"决定算一版"时才动。

**跑单个测试**：`node scripts/node-entry.mjs --test packages/domain/src/state/state.test.ts`（测试用 `node:test`，文件 glob 见 `package.json` 的 `test` 脚本；也可传多个路径/glob）。直接 `node --test …` 只在默认开类型擦除的 node（≥22.18 / ≥23.6 / 24）上等价。

**Node 版本要求 ≥ 22.6**（推荐 24）。类型擦除（把 `.ts` 直接交给 node 跑）是 22.6 加进来的、22.18 起默认开（23.x 那条线要 23.6）。所有 `pnpm run <入口>` 命令与 `pnpm run test` 前面套了一层普通 JS 版本守卫 `scripts/node-entry.mjs`（写成 `.mjs` 是必须的——写在 `.ts` 里 node 连文件都加载不了）：**22.6–22.17（含 23.0–23.5）它自动补 `--experimental-strip-types` 重跑一层**，低于 22.6 才把堆栈换成一句能照做的话。直接 `node apps/…/cli.ts` 会**绕过**这层守卫。

**`--` 是个坑**：不要写 `pnpm run daemon -- --port 4599`——pnpm 会把 `--` 一并传进来，后面所有选项都被当位置参数而**静默失效**。daemon 与 CLI 遇到 `--` 会**直接报错**，而不是静默回落。同理，`remote` 会**点名拒绝**它不认识的参数（从前会"若无其事地把服务起起来"，看起来像成功）。

## 架构大图

**三个进程 + 一个静态产物。浏览器是唯一的远端通道，daemon 不向 agentdeck 远端服务发请求**（唯一例外：从本地路径 / GitHub 装 skill 时 daemon 自己下载，边界写死在 `packages/skill-source/src/skill-source.ts`）。

```
浏览器（页面由 daemon 托管 ⇒ 同源）
  ├─ 同源 →  http://127.0.0.1:4517/api/*   全部权威数据与操作（daemon）
  └─ 跨源 →  http://127.0.0.1:4518/api/*   账号/设定/目录/统计（remote）
daemon ──spawn──▶ agent CLI（claude / codex / generic），工作目录 ~/agentdeck-workspace/
apps/cli、apps/mcp 是 daemon 的 HTTP 客户端，不共享生命周期
```

- **`apps/daemon`** 是唯一的装配点：认识所有包，其他 app 都不认识 daemon 内部模块。它持有全部权威数据（默认 `store-file`）、调度与执行 run（执行 / 聊天 / 沉淀起草 / 编排 / 定时任务）、SSE 实时流。（⚠️ 2026-11：审核收口与工具包动作已退场，见上面 D122–D129。）
- **`apps/web`**（Svelte 5 + Vite 6）产物是纯静态文件，**不能单独跑**。**`apps/remote`** 只存账号/设定/公共目录/统计，不存使用者 payload（prompt/报告/日志只上报摘要）。
- **CLI / MCP / 页面走同一套 HTTP 接口**，因此权限边界一致：都**不提供"提交任意 run"**——那接受任意 `workDir` 并 spawn 子进程，等于开放代码执行入口。

**依赖方向单向无环**：`protocol ← domain ←（store-* / agent-core ← agent-*）`，apps 在最上层。`protocol` 不依赖任何内部包；`domain` 只依赖 `protocol`，不认识任何存储实现（存储是端口 `packages/domain/src/ports/store.ts`）。`agent-core` 依赖 `protocol` 但**不依赖 `domain`**（脱敏只能有一份：适配器只如实上报命令行，脱敏由调用方用 domain 的 `redactArgv` 做）。

**所有 run 都是同构的**（执行 / 聊天 / 沉淀起草 / 编排的每个节点 / 定时任务）："起一个 CLI、喂第一句话、收产出"，共用同一套 argv 组装、工作目录规则、收尾。差别只有三处：谁发起、用哪个目录、第一句话里装什么。（⚠️ 2026-11 之前这里叫"run 的两次"——"审核"那一半随 D125 退场，把关者现在就是流程里的又一次普通 run。）按生命周期读代码的路线是 [`docs/runtime/pipeline.md`](docs/runtime/pipeline.md)（每节标了对应文件 + 末尾代码索引），比从目录树进快。

**多 runtime 是可插拔的**：claude / codex / generic 三个适配器。加一个 runtime 要做三件事（D31）：`packages/agent-core/src/runtime-table.ts` 描述表加一行（`cli` 形态必填 `managedFlags`/`resume`，`service` 形态必填 `baseArgs`，按 kind 校验，缺了当场报错）+ 写适配器包 + `apps/daemon/src/runtime-registry.ts` 装配表加一行。造完跑 `apps/daemon/src/runtime-agnostic.test.ts`（整条跑在非 claude runtime 上，专抓"还有东西写死了 claude"）。

## 改代码前必须知道的硬约束

1. **测试里绝不调用真实 CLI**（NFR-T-01）。会烧真实额度、可能让 agent 改文件。注入假的 `AgentBackend`（`DaemonOptions.backend`），GitHub 相关的注入 `fetchImpl`。
   **探针（`pnpm run probe:layout`）同理**：它起的是一个**真的 daemon**（没有测试进程那道护栏），
   所以夹具智能体必须钉 `runtimeKey: 'generic'`（**假 CLI**）——不钉就跟随那个一次性 daemon 的
   全局默认，而那是**真的 claude**（D377：实测每个探针 4 条 run × ~22k prompt token，配置隔离
   目录每次重造 ⇒ 事后查不到，使用者是在自己网关的监控里发现的）。判据 `probe.realCliRuns`
   机器检查着：审计流水里任何一条 run 的 runtime 不是 generic 就红。
   ⚠️ **2026-11（D304）起这有机器护栏**：测试进程里适配器一旦要跑真 CLI 就当场抛错（`packages/agent-core/src/real-cli-guard.ts`）——给 `executablePath`（测试自己造的假 CLI，`makeFakeCli`）一律放行。另外 `/api/identity` 会报**每个已验证 runtime** 的可用性，夹具 daemon（注入了 `backend`）**不再探测**它们；要断言别的 runtime 可用，显式注入 `DaemonOptions.backends[key]`（桩在 `apps/daemon/src/testing/stub-runtime.ts`）。
2. **测试临时目录建在仓库内 `.cache/test-tmp`**，不用系统 tmp。有一条自动检查（`tests/test-safety.test.ts`）：测试文件里**不许出现 `tmpdir()`**，也不许对危险目录做递归删除——来自一次真实事故。
3. **注释与测试名写"为什么"，用中文**，包括踩过的坑（哪一版错了、错在哪、怎么发现的）。这是本仓库最主要的防复发手段——只写结论的注释留不住教训。
4. **`erasableSyntaxOnly: true`**：不能用 TS 的 `enum` / `namespace` / 构造函数参数属性（`constructor(readonly x: string)` 这类需要 tsc 生成代码的写法被禁）。后端直接跑 `.ts`，没有编译步骤。
5. **不要留死接口**：本仓库最常见的缺陷是"字段/接口/界面都在，就是没有代码路径让它发生"。留一处死接口，早晚有人以为它生效了。
6. **交给 CLI 的只有「第一句话」**（D29）：由 `packages/agent-core/src/first-sentence.ts` 一处组装（**两块**：① 设定（框架+身份）/ ② 任务 —— ★ D360 起三块并成两块，块边界 = 投递通道），整块进 run 日志。要往里面加东西就加在那一个函数里——**不要另开投递通道**，也不要写 CLI 认识的项目记忆文件名。
7. **界面改动要过 `svelte-check`**（`pnpm run check` 已含，`tsc` 看不见 `.svelte` 模板）；改布局至少过 PR 门禁的 `pnpm run probe:core`，涉及旧夹具或深层交互再跑完整 `pnpm run probe:layout`。
8. **改界面之前的四件事**（详见 [`docs/README.md`](docs/README.md)；样式规则见
   [`docs/design/ui-style.md`](docs/design/ui-style.md)——**控件长什么样只有一处定义**
   （`packages/ui/src/styles/app.css`），页面只决定"放什么、放在哪"）：
   - Markdown 渲染器是自己写的（`apps/web/src/lib/markdown.ts`），渲染的是 agent 产出的文本，顺序是硬规则：**先摘结构 → 再转义剩余文字 → 最后拼自己的标签**。原始 HTML 一律不认。
   - 工作目录文件响应**必须带 `Content-Security-Policy: sandbox allow-scripts`**，**绝不要加 `allow-same-origin`**（加上等于把"agent 写的 html 能读 run 日志"这条路接回去）。测试里钉着。
   - 布局类缺陷类型检查看不见（"两栏有没有真并排"之类），只有浏览器量得出来。
   - **样式别开小灶**：按钮/输入/徽标/面板的类名从 `ui-style.md` §2 挑，
     不写裸 `px`/`#hex`、不在组件里重定义全局控件——`tests/ui-style.test.ts` 会拦。
9. **平台差异有纪律与检查**（Windows 咬过一次：沉淀总报 infra_error，见
   [`docs/design/platform-compat.md`](docs/design/platform-compat.md)）：
   适配器**自己 terminate 之后不许读进程退出码**（Windows 上 `taskkill /T /F`
   留下 exitCode=1，把成功误判成失败，提交 f79ee99）；适配器不许读
   `process.platform`、不许自己 spawn `taskkill`（收进程只许在
   `process-tree.ts` 一处）——`tests/platform-compat.test.ts` 与
   `agentdeck/platform-read` 机器检查着这些边界。HTTP、配置、CLI、文件内容里的外部路径
   先经 `apps/daemon/src/path-input.ts`，不要在入口各自解释盘符、`~` 或绝对性；
   `agentdeck/path-input-boundary` 机器检查着。
10. **界面改动的沟通与布局纪律**（使用者拍板写入，见
    [`docs/design/operations-discipline.md`](docs/design/operations-discipline.md) §8）：
    - 用户描述现状 / 问「为什么」时，先复述理解或先解释，**不默认动手改**；
    - 删界面元素 ≠ 删功能（先确认功能去留）；显示逻辑默认与同类一致；
    - 改布局对照旧探针判据的**意图清单**逐条重量——意图没变，判据不能删；
    - UI 文案默认不加解释文字，要加先问「这句必要吗」；
    - 被问数据/行为先查代码；移动样式搜该元素**所有**相关规则（简写 + 单属性分散都要看）；
    - 写动作成功后界面必须跟着数据走：立即重拉受影响的 store（列表/视图状态
      不刷新 = 使用者看到旧数据，以为没生效——已第三次）。

## 规则与强制点

只列**已有机器强制点**的高频规则。判断类规则仍写在上面；这张表回答“下次怎么不再犯”，
不替代读文档。分层与选层方法见 [`docs/design/guardrails.md`](docs/design/guardrails.md)。

| 规则 | 强制点 |
|---|---|
| 三张候选卡片入库成功后界面跟着数据走 | `apps/web/src/lib/adopt.ts` 的 `RELOAD_AFTER_ADOPT`（三张卡片唯一的入库入口）；`apps/web/src/lib/adopt.test.ts` 三条默认映射用例 |
| 文档里的 `pnpm run` 必须存在 | `tools/lint/checks/docs-pnpm-script.mjs`，由 `pnpm run lint` 执行；历史/反例必须写在同一行的理由里 |
| 测试临时目录只用仓库内 `.cache/test-tmp` | `tests/test-safety.test.ts`（不许 `tmpdir()`，不许递归删危险目录） |
| 适配器不读 `process.platform`、不自己 `taskkill`、terminate 后不读退出码 | `tests/platform-compat.test.ts` |
| 外部路径输入统一经 `apps/daemon/src/path-input.ts` 解释 | `agentdeck/path-input-boundary` 拦 daemon 入口绕过统一入口（含 `node:path` 默认/命名空间导入）；`tests/path-input-boundary.test.ts` 用 D482/D484/D506/D545 的真实旧写法红检；`apps/daemon/src/path-input.test.ts` 钉住跨平台行为 |
| 触发器创建的任务来源与 run trigger 必须来自同一次 `triggerOriginOf()` 判断 | `apps/daemon/src/trigger-origin.ts` 对 `IssueSource` / `RunTrigger` 做穷尽映射；`schedules.test.ts`、`workflow-from-task.test.ts` 覆盖三类触发的落盘；`trigger-origin.test.ts`、`startup-reconcile.test.ts` 覆盖旧数据启动修复；前端 `task-run.ts` 的闭合映射随协议枚举变化而报错 |
| `scripts/` 的外部命令不直连 `child_process` | `agentdeck/portable-command`（禁止脚本绕过 `scripts/run-command.mjs`）；`tests/portable-command.test.ts` 用真实历史错误验证规则 |
| 控件样式不走令牌之外的自定义 | `tests/ui-style.test.ts`、`pnpm run lint` 的样式规则 |
| 表单标签的竖排间距只归 `.field`，全局裸 `label` 不拥有外边距 | `tools/lint/checks/label-layout.mjs`（`pnpm run lint`）禁止共享 CSS 给裸 `label` / `label > 控件` 写竖排 margin；`tests/label-layout-guard.test.ts` 用 FileViewer 事故原写法红检；布局探针 `chat.fileViewerLargeToolbarAligned` 实测工具栏中线 |
| FileViewer 里需要撑满的正文只走 `.fv-fillable` 统一机制，Modal 没有 footer 插槽时不许渲染空 `.modal-foot` | `FileKind` 到 `FILLS_RENDERED_VIEWER` 的穷尽 `Record` 让新类型必须明确表态；`tools/lint/checks/file-viewer-fill.mjs`（`pnpm run lint`）锁定 `fillBody` / `fillHeight` 同源、代码 / JSON / iframe / 图片 / 视频 / CSV / 十六进制与超大文件只读行都带类、共享高度规则完整、Modal 底栏受 `$$slots.foot` 保护，并禁止回退到 `fv-code-fill` / `fv-frame-fill`；`tests/file-viewer-fill-guard.test.ts` 用 HTML iframe 固定 `62vh`、空底栏与只读行绕开 `.fv-fillable` 的历史写法红检；布局探针 `chat.fileViewerHtmlFillsViewer` / `chat.fileViewerPdfFrame` / `chat.fileViewerFillableSurfaces` 在真浏览器量弹窗整链、无空底栏以及所有撑满承载面与正文余量的最终像素 |
| 带说明的表单字段必须用 `.field-head`：标签与说明同一行、控件下一行，不能竖排成三行 | `agentdeck/field-head`（`pnpm run lint` 扫描所有 `.svelte` 模板）禁止 `.field` 里直接写 `<label>` + 控件 + 说明；`tests/field-head-guard.test.ts` 用触发器旧写法与条件分支写法红检；布局探针 `schedules.compactFieldHeads` 实测标签与说明齐平 |
| 并排字段只用共享 `.pair-field`：两列等宽、同一行等高、窄屏单列、单字段占整行，PromptField 拉伸填满 | `tools/lint/checks/pair-field.mjs`（随 `pnpm run lint`）禁止组件复制字段栅格、另写 flex 两列或覆盖等高/间距/PromptField 契约，并锁定 `app.css` 的共享规则；`tests/pair-field-guard.test.ts` 用历史写法红检；布局探针 `schedules.taskTemplatesSideBySide`、`schedules.denseLayout` 实测等宽等高和窄栏退化 |
| 列表副行直接子项必须声明收缩契约：固定块不收缩，长文本用 `.ellipsis`，复合元信息用 `.list-row-sub-group` | `agentdeck/list-row-sub`（ESLint + `pnpm run lint` 附加检查）检查每个 `.list-row-sub` 及其条件分支、复合分组的直接子项，并锁定 `app.css` 的固定块/分组规则、禁止组件覆盖；`tests/list-row-sub-guard.test.ts` 用 D142/D190 与触发器窄栏重叠的真实旧写法红检；布局探针 `schedules.narrowSubItems` 实测 240px 下不越界、不重叠、徽标不收缩且截断使用省略号 |
| 原生下拉的宽度只由共享控件规则决定 | `packages/ui/src/styles/app.css` 默认 `max-content`；`tools/lint/checks/select-sizing.mjs`（`pnpm run lint`）禁止组件局部定宽并锁住基础默认；`tests/select-sizing-guard.test.ts` 用 D535 与 `5.2em` 两起历史事故红检 |
| 持久化实体不许把“缺字段”和 `null` 同时声明为合法空值 | `agentdeck/persisted-nullable-optional`（`pnpm run lint`）禁止无登记地写 `.nullable().optional()`；缺键有独立语义时由 store 打开边界迁移并改为必填 `nullable()`，同义例外必须写理由、审批人与到期日；`tests/persisted-nullable-optional-guard.test.ts` 用未读状态事故原写法红检 |
| 文档相对链接与决策编号必须存在 | `agentdeck/docs-relative-link`、`agentdeck/docs-d-number`、`agentdeck/docs-pnpm-script`（附加检查，随 `pnpm run lint` 跑） |
| 发版必须过稳定门禁，且安装包必须真实可装可启动 | `.github/workflows/release.yml` 通过 `gate` 复用 `check.yml`（含真 Chrome `probe:core` 与 Windows 真 OS `windows:smoke`），并在创建 Release 前运行 `scripts/verify-release.mjs`；完整历史探针由 `.github/workflows/probes.yml` 每天定时运行；`scripts/ci-workflows.test.mjs` 锁定这些接线 |
| 页面/组件只读，写动作和写后刷新归领域命令 | `agentdeck/web-command-boundary`（禁止页面导入 `api` 或直连浏览器网络 API）；`tests/web-command-boundary.test.ts` |

## 文档与现状

- **改哪段代码 → 去哪几个文件**：`docs/design/architecture.md` §13「代码索引」与 §13.1「谁钉住了什么」。
- **不变量清单**：`docs/srs/requirements.md` §8；落到实现的映射与「已知的边界与开口」见 `docs/design/architecture.md` §4.3 与 §14。
- **决策记录**：`docs/srs/requirements.md` §16（按编号顺序追加，**最新一条在表末**——这里不写死范围，写死了必然过期）。决定改了就把编号写进去——决策只活在代码里就会漂。
- **当前进行中的工作 / 新对话从哪接**：`docs/README.md` 的「当前进行中的工作」一节。
- **安全边界是必读**（不做沙箱隔离 NG7 是明确的范围决定，不是待办）：根 `README.md` 的「安全边界」与 `docs/design/design.md` §14。
- **`ref/` 是上游行为分析材料，不是本项目文档，且已 gitignore**。实现必须 **clean-room**——**不得从 `ref/multica/`（上游源码 checkout）复制任何源码**。
