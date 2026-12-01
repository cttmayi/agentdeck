# AgentDeck 开发者文档

> 👤 **这份文件是给开发者的**：代码怎么组织、从哪读起、怎么开发和验证、每份文档回答什么。
> **使用者**请读仓库根的 [`../README.md`](../README.md)（怎么跑起来、怎么用、安全边界）——
> 其中「安全边界」那一节是必读的，开发者也不能跳过。

> 📁 **目录组织（2026-09）**：文档按用途分四组——
> [`srs/`](./srs/)（需求与决策）、[`design/`](./design/)（设计与架构）、
> [`runtime/`](./runtime/)（运行时框架与流程）、[`reference/`](./reference/)（参考手册）。
> 本文件是入口索引；改文档时保持"每组一份职责"的边界，不要往根目录堆新文件。

---

## 从哪读起

| 想知道 | 读 |
|---|---|
| 这东西是干什么的、给谁用 | [`../README.md`](../README.md)（使用者的那一份） |
| **要做什么**、验收标准、不变量、决策记录 | [`./srs/requirements.md`](./srs/requirements.md) |
| **现在的代码长什么样**（模块、依赖、接口、数据落点、不变量强制点、代码索引） | [`./design/architecture.md`](./design/architecture.md) |
| **东西存在哪个文件里、哪个文件说了算、能不能直接改**（智能体 / SKILL / 记忆 / 编排的落盘形状） | [`./design/workflow-agents-design.html`](./design/workflow-agents-design.html) | **编排内建智能体的界面草稿（D234 的界面落点，待拍板）** —— 一行方案：在编排详情右栏、代码编辑器下面加一节「本编排的智能体」（列表 + 新建入口），点「编辑」**跳到独立视图**（`#/workflows/agents/<编排id>/<id|new>`，栏头「← 返回编排」，与运行画面同一套机制）；落点对比、三屏 1:1 界面、交互与文案、10 条探针判据、一期不做清单、落地顺序。**设计稿，逐字嵌 `app.css`** | 草稿 |
| [`./design/storage-layout.md`](./design/storage-layout.md) |
| **runtime 是怎么抽象出来的**（AgentBackend 公共契约、RuntimeDescriptor 数据表、公共机器、差异点、加 runtime 清单） | [`./runtime/runtime-framework.md`](./runtime/runtime-framework.md) |
| **为什么这么做**（架构、数据模型、接口、状态机、安全边界） | [`./design/design.md`](./design/design.md)（⚠️ 它是按时间累积的决策记录：§7 / §10 / §11 讲的那条审核链已退场，现状看 [`architecture.md`](./design/architecture.md)） |
| **一条 run 实际是怎么跑起来的**（命令行、注入、收尾） | [`./runtime/pipeline.md`](./runtime/pipeline.md) |
| **那些"AI 产出候选、人按下才进库"的流程各是哪几条、加了新的要动哪几处** | [`./design/chains.md`](./design/chains.md)（行为链地图） |
| **命令行怎么用**（有哪些命令、走哪个接口、退出码怎么分支、为什么它不能提交 run） | [`./reference/cli.md`](./reference/cli.md) |
| **怎么把它跑起来 / 常驻 / 备份 / 起不来怎么办**（三个进程与两个固定端口、daemon 的 17 个旗标、五个目录删了会怎样、自检与故障速查） | [`./reference/deployment.md`](./reference/deployment.md) |
| **安全边界到底是什么 / 哪些不是防线**（逐条清单 + 风险披露 + 加新功能时怎么判） | [`./reference/security.md`](./reference/security.md) |
| **skill 是什么、住在哪、怎么装**（来源、磁盘落点、注入、限额） | [`./reference/skills.md`](./reference/skills.md) |
| ~~**工具包怎么开发、住在哪**~~ 🛑 **已退场（D123，2026-11）**：工具包与动作能力整个删掉了，那份手册只剩历史查询价值 | [`./reference/tools.md`](./reference/tools.md) |
| **界面风格规则（控件类体系、字号/间距令牌、怎么加新控件）** | [`./design/ui-style.md`](./design/ui-style.md)（批 300 落地；**给使用者的唯一入口：「参考 ui-style，新增/调整 XX 页」**——展开是文首「开工清单」十步，看得见的那一半是 [`./design/ui-demo.html`](./design/ui-demo.html)；**现状体检与迁移计划**在 [`./design/style-audit.md`](./design/style-audit.md)） |
| 端到端走查与边界情况 | [`./reference/scenarios.md`](./reference/scenarios.md) |
| ~~**智能体组是怎么工作的**~~ 🛑 **已退场（D126，2026-11）**：智能体组整条删掉，那份手册只剩历史查询价值 | [`./reference/agent-group-workflow.md`](./reference/agent-group-workflow.md) |
| **要装到 Windows 上跑 / 有人报"Windows 上跑不起来"** | [`./reference/windows-compat.md`](./reference/windows-compat.md)（先看「现在的状态」，再看「下一步」与「最小验收清单」） |
| **离线语音口述**（按一下说话、说完自动停、出文本给 SKILL） | [`./reference/voice-dictation.md`](./reference/voice-dictation.md)（为什么采集在 daemon、状态机、两层矫正、平台限制与坑） |

**读代码的路线**：`./runtime/pipeline.md` 是按"一次 run 的生命周期"写的，每一节都标了对应文件——
从它进比从目录树进快得多。改哪一段去哪找，见那份文档最后的「代码索引」，
以及 `./design/architecture.md` §13 的「代码索引」与 §13.1 的「谁钉住了什么」。

---

## 文档地图

| 文档 | 说明 | 版本 |
|---|---|---|
| [`./srs/requirements.md`](./srs/requirements.md) | **需求说明书（SRS）** —— 定位、目标、非目标、场景、功能需求、不变量、状态机、验收标准、里程碑、决策记录 | v2.25 |
| [`./design/architecture.md`](./design/architecture.md) | **架构文档（当前实现）** —— 运行时拓扑、依赖方向、八个包与五个 app 的结构、完整路由表、存储布局、扩展点、不变量→强制点、代码索引与测试对照。**结论都指到具体文件** | — |
| [`./design/design.md`](./design/design.md) | **设计文档（按时间累积的决策记录）** —— 总体架构、包结构、存储端口、数据模型、接口、状态机、本地 Daemon、Claude 适配层、远端能力与插件系统、安全边界。⚠️ **§7 Verdict schema / §10 审核流水线 / §11 动作注册表**描述的整条链（报告 → 审核 → 判决 → 动作 → 返工 → 智能体组）已随 **D122–D129** 退场，那三节开头都有 ⛔ 说明、**只作历史**；现状索引只看 [`architecture.md`](./architecture.md) §13 与 §13.1、[`reference/security.md`](./reference/security.md)。**2026-09 的第一句话三块组装见 §15.33** | v3.0 |
| [`./design/agent-key-by-name.md`](./design/agent-key-by-name.md) | **智能体目录改用名字（方案 D，定稿）** —— 目录名 = 名字（slug）给人看、`agent.json` 里的 `id` 仍是身份；三种用途三套规矩（存=id / 查=名字+工作区 / 显示=快照）、slug 与同名冲突规则、索引自愈、改名事务、迁移、判据，以及**明确不做**的六件事与理由 | 定稿 |
| [`./design/storage-layout.md`](./design/storage-layout.md) | **落盘格式（存储地图）** —— 五个根（数据目录 / 安装技能 / 提炼技能 / 语音 / 工作目录）各自放什么、**「一个实体 = 一个目录」的形状**（`agent.json` 不含指令、正文在 `instructions.md`、权威唯一）、记忆的权威与镜像、**编排的现状与目录化目标**、run 消息流、集合白名单与历史残留、写盘与迁移纪律、谁钉着这些形状 | — |
| [`./runtime/pipeline.md`](./runtime/pipeline.md) | **一次 run 的完整流程**（⚠️ 2026-11 D125 之后只剩"执行"这一种 run，"审核"那几节已标过期）—— 参考手册：受理 → 准备 → 命令行 → 输入 → 收尾；失败原因码、去哪儿看全过程、已知的坑 | — |
| [`./reference/security.md`](./reference/security.md) | **安全边界清单与风险披露** —— 只做别处没做的两件事：**14 条防线逐条列出「挡住什么 / 挡不住什么」**（回环绑定 + Host 白名单、同源、工作目录文件的 CSP、Markdown 先转义、路径守卫、argv 脱敏、`/api/task` 收口、任务隔离 hook、装技能的出网白名单、远端侧…）、**7 条「不是防线」**（回环绑定不是鉴权、hook 不是沙箱、`--sandbox` 不是边界、任务边界文本不是防线…），以及**风险披露**（以你启动 daemon 的那个 OS 用户完整权限执行、数据三处出网、「代码不出本机」只对工作目录成立、暴露到回环之外即远程代码执行、同源之后的残余风险）与**加新功能时的三个问题 + 四条硬纪律**；判据 `tests/doc-security.test.ts` 钉四条事实（含「CSP 字面量里不许有 allow-same-origin」） | — |
| [`./reference/deployment.md`](./reference/deployment.md) | **运行与运维参考（部署）** —— 前置条件（Node ≥ 22.6 / 必须跑过一次 `build:web` / 至少一个 agent CLI）、三个进程与两个**固定**端口（daemon 4517 / remote 4518，被占用时大声失败而不是自动换）、**daemon 的 17 个旗标一张表**（含 `--sandbox` 为什么不是安全边界、`--` 为什么会被直接拒绝）、remote 的 6 个旗标、**五个目录「删了会怎样」**（`db/` 是真数据、`logs/` 只为排查、`lock` 是单进程锁）、启动自检与「起不来读哪一句」、systemd / launchd 常驻示例、升级、备份与迁移、故障速查；参数表与端口由 `tests/doc-deployment.test.ts` 对着 `CLI_OPTIONS` 逐个比对 | — |
| [`./reference/cli.md`](./reference/cli.md) | **命令行参考手册（`agentdeck`）** —— 它是 daemon 的**客户端**（不 import daemon 任何模块）；15 条命令一张表（每条都对到接口）、默认 JSON / `--human`、**退出码 0/1/2/3 各管什么**与脚本该怎么分支、`--` 与 `-h` 两个坑、**权限边界**（不许提交任意 run / 写 skill / 改 agent 配置）、加一条命令要动的四处；与代码的一致性由 `apps/cli/src/cli.test.ts`（命令集 / 帮助文本）与 `tests/doc-cli-commands.test.ts`（这份手册的命令表与退出码）钉着 | — |
| [`./reference/skills.md`](./reference/skills.md) | **Skill 参考手册** —— 一个 skill 由什么构成、来源（本机目录 / GitHub / 推荐清单；界面另有「本地清单」「从本地安装」两个**入口**）、**装进来正文与支持文件落成真文件（`~/.agentdeck/skills/<slug>/`，磁盘为准）而 `log/skill.jsonl` 只留索引**（**没有例外**）、注入到工作目录的哪、frontmatter 会被怎么改写、限额与常见坑 | — |
| [`./material/README.md`](./material/README.md) | **「生成资料」的唯一手写源（material）** —— 编排 / 智能体 / 技能三包的写法资料：人在这里读，平台把它原样复制进工作目录给生成者读（**人和 LLM 看到的是同一份**）。同步产物在 `apps/daemon/catalog/material/`（`pnpm run sync:material`，`tests/material-sync.test.ts` 逐字节盯着）；设计见 [`./design/workflow-auto-gen.md`](./design/workflow-auto-gen.md) | — |
| [`../tools/skill-catalog-sync/README.md`](../tools/skill-catalog-sync/README.md) | **推荐技能目录的同步工具**（独立工具，不属于远端服务）—— 清单怎么改、**一次同步要花多少次 GitHub API 调用**（以及撞限额时是什么表现）、失败语义（单条失败一个字都不换）、目录布局（工具与服务之间的唯一约定） | — |
| [`./reference/tools.md`](./reference/tools.md) | 🛑 **已退场（D123）**：原「工具包参考手册」。动作能力连同工具包声明、安装接口、目录、动作记录在 2026-11 整层删除；这份文档只留着回答当年那套东西长什么样，正文里的字段、命令、路径现在都不存在 | — |
| [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) | **第一句话模版参考（⚠️ 2026-11：只有"任务 / 编排 / 聊天"三档，审核那一档随 D125 退场）** —— 三块组装（① 框架 / ② 身份 / ③ 任务）、变量表（7 条）、默认模版与渲染实例（逐字）、A/B 投递档、校验规则、老模版迁移、**调整时必须守住的不变量**与代码索引 | — |
| [`./reference/windows-compat.md`](./reference/windows-compat.md) | **Windows 兼容性审计（2026-10）** —— **现在的状态**（A/B/D 已修完、B8 是设计决定）、**下一步**（只剩"在真 Windows 上量一次"，附定位办法）、A/B/C/D 四级缺口逐条（都指到文件行并标 `[量到]`/`[判断]`）、真机最小验收清单、以及**没量到的**那一节 | — |
| [`./reference/scenarios.md`](./reference/scenarios.md) | **使用场景说明** —— 端到端走查、多 agent 分工、插件机制、异常边界、数据归属、待确认点 | v2.5 |
| [`./reference/agent-group-workflow.md`](./reference/agent-group-workflow.md) | 🛑 **已退场（D126）**：原「工作流智能体组：它是怎么工作的」—— 组里装了什么、三步（执行 → 审核 → 行动）、建任务时怎么摊开成普通配置、判决怎么分流、**返工闭环**（交回同一执行者原地改）、行动与固定参数、几道边界、界面看到什么 | — |
| [`./runtime/runtime-framework.md`](./runtime/runtime-framework.md) | **Runtime 抽象框架（当前实现）** —— AgentBackend 公共契约与 RuntimeDescriptor 数据表（都贴真代码）、claude 与 codex 两行对照、daemon 公共机器路径表、差异在哪、加第三个 runtime 的清单 | — |
| [`runtime/codex-runtime-design.md`](runtime/codex-runtime-design.md) | **Codex 支持设计（app-server 形式）** —— 为什么用 app-server 而不是 `codex exec`、事实核查、`kind` 契约扩展、per-run 进程模型、包结构、描述表取值、未验证项清单（✅ 已接入真实 codex 0.144.0-alpha.4 与 0.157.1，证据等级 verified；实测与文档差异清单） | v2 |
| [`./design/ui-style.md`](./design/ui-style.md) | **界面风格规则（规程，不是快照）** —— **文首「开工清单」**（新建页面十步，含"跳步会怎样"）、令牌表与门槛、按钮族（重量×尺寸）、输入/徽标/页面骨架怎么拿类名、结构性控件清单、文案规则、**明说的例外**、加新控件的顺序。改界面之前读它；配套的静态护栏在 `tests/ui-style.test.ts`，跨页一致性在 `pnpm run probe:layout` | — |
| [`./design/style-audit.md`](./design/style-audit.md) | **界面风格审计（2026-11 的快照）** —— 裸值/重复定义/未定义变量/按钮 class 组合的体检数字、逐条迁移记录、像素变更清单与分批计划。**规则去 `ui-style.md`，这里只讲"当初为什么这么改"** | 批 297–302 |
| [`./design/platform-compat.md`](./design/platform-compat.md) | **平台兼容规则（规程，2026-11 Windows infra_error 事故后固化）** —— Windows ≠ macOS 的九条纪律（进程退出码只在进程自己退出时可信、收进程只有 `process-tree.ts` 一处、适配器不许读平台、路径分隔符/文件系统大小写/CRLF/环境变量/文件占用）、怎么新增平台分支、配套机器检查在 `tests/platform-compat.test.ts`。**现状审计去 `reference/windows-compat.md`，这里是规则** | — |
| [`./design/attachments.md`](./design/attachments.md) | ✅ **已实施（D337→D346）**：**通用附件** —— 引用对话、上传文件、上传目录收成一条通道（工作目录下 `attachments/` 一个根、**一个端点三种 kind**、一份 `Attachment` 模型、一条 `ChatTurn.attachments` 记录；**分支点只有「引用=转换 / 文件·目录=复制」两处**）。当前形状：引用落 `attachments/quoted/<对话名>/transcript.md` + `raw/`（无索引页）；**选完只进待发清单、点「发送」才落盘**（点 × 就是真取消）；投递时清单在 **③ 任务块**的 `{{attachments}}`（**不是**独立一块），**每轮只宣告本轮新增**、每条只有「名字 → 一个位置」。含 12 条判据、没做的（任务/编排/定时任务）与 9 次调整的沿革 | 现行 |
| [`./design/chains.md`](./design/chains.md) | **行为链地图（"AI 先提议，人按下才生效"）** —— 同族的**三条链**（生成·编排 / 生成·智能体 / 生成·技能；⚠️ D333 起「沉淀」那条退场）每一步落在哪、三条相邻的（记忆整理 / 跑 run / 引用素材）为什么**不**属于这一族、**只有一个出处**的环节清单（`resolvePayloadEntry` / `skill-draft` / `.cand-*` / `CandidateCard` / `adopt.ts` / `focus-intent`）、三条链里**故意**不一样的地方（三种同名策略、两种"确定错"范围）、**加一条新链必须动的八处**、以及每条链的判据在哪（daemon 单测 vs 探针）。**改或加任何一条链之前先读这份** | — |
| [`./design/skill-crystallization.md`](./design/skill-crystallization.md) | 🛑 **已退场（D333）**：原「聊天沉淀 skill 设计（chat-to-skill）」—— 在对话里把"这段做法"提炼成 SKILL.md 入库、可进化（覆盖 + git 版本）；触发双层、起草 run + 不结晶清单、审阅后入库、git 化自动 commit；调研依据（skilldistill / dsh-skill-evolution / skill-miner / Anthropic 官方）与实现范围六项。**这条链 2026-11 整条从产品里删掉了**（视图 / 导航项 / 15 条路由 / 9 个组件 / 139 条探针判据），造技能只剩「生成·技能」那条链；这份文档只作历史参考，正文里的按钮、路由、路径现在都不存在 | 设计稿（D80） |
| [`./design/recruiter-interview.md`](./design/recruiter-interview.md) | **智能体生成者 设计（agent-maker-in-chat，2026-11 已实作，D109）** —— 中心 = 内置「**智能体生成者**」（角色 `agent-maker`，聊天页可选）：用户和它聊天，**规则由它描述**（不是用户写），它挂 **3 个动态安装的平台技能**（agent-design-norms / boundary-checklist / skill-eligibility，同沉淀起草者挂 distilly 机制），聊完产出岗位卡（工作目录 agent-draft.md）+ 配套技能草稿（`skill/<slug>/SKILL.md`，生成者直接起草不走 skill-draft run）→ 栏头「确认生成智能体」按钮（`hasAgentDraft` 才出现）→ 审阅面板（人可改）→ 确认 = 唯一入口：先沉淀配套技能（mine+git 共享）再建智能体（skillIds 指向新技能）。**取代访谈官与岗位卡起草者**（合并为一个内置）；agent/ 目录降为可选素材；A、B 概念取消（生成者即流程）；私有技能 v1 不做 | 已实作（D109） |

> 决策记录见 `./srs/requirements.md` §16（**D1–D75**；D1–D50 是需求期、D51 起是逐轮的实施决定）。**决定改了就把编号写进去**——同步文档时
> 发现 `D28` 被代码注释引用了十几处、决策表里却一直没有：**决策只活在代码里就会漂。**

---

## 代码结构

### 可执行入口（`apps/`）

| 入口 | 说明 |
|---|---|
| `apps/daemon` | 本机 daemon：托管界面与本地接口。**全部权威数据在本机** |
| `apps/web` | Web UI（Vite + Svelte 5）。产物是纯静态文件，由 daemon 托管；它**不能单独跑**（`dev:web` 只是把 `/api` 代理到 daemon） |
| `apps/cli` | **命令行**：daemon 的客户端。默认 JSON 输出、退出码有含义，供人与 agent 驱动 |
| `apps/mcp` | **对外 MCP server**：stdio JSON-RPC，供其他 agent 驱动 |
| `apps/remote` | **远端服务**：账号 / 设定 / 公共目录 / 第三方查询 / 记录统计 |

> ⚠️ 三者（CLI、MCP、页面）走**同一套** HTTP 接口，因此权限边界也一致：
> 都不提供"提交任意 run"——那接受任意 `workDir` 并在其中启动子进程，
> 等于一条现成的代码执行入口。

### 库（`packages/`）

依赖方向是**单向**的：`protocol` ← `domain` ←（适配器 / 存储 / apps）。
`protocol` 不依赖任何内部包，`domain` 只依赖 `protocol`。

| 包 | 职责 |
|---|---|
| `protocol` | 全项目契约的**单一来源**：实体、枚举、接口形状、判决 schema。daemon、页面、远端都从这里取类型 |
| `domain` | 领域模型层：状态机、不变量、路由、环路边界、审计脱敏。**不认识任何存储实现** |
| `store-file` / `store-sqlite` | `Store` 端口的两套实现（v1 文件 / v2 SQLite）。领域层只认识端口。⚠️ **`store-sqlite` 已实现但没有接线**：daemon 用的是 `store-file`，而且 `apps/daemon/package.json` 里**没有** `@agentdeck/store-sqlite` 这个依赖——现在连 import 都解析不到 |
| `agent-core` | 与具体 CLI 无关的适配层：runtime 描述表、禁改参数表、argv 组装、**第一句话模版**（D32）、技能注入、沙箱、进程树。⚠️ **受管上下文块已删**（D29）——不再有 `context-block.ts` |
| `agent-claude` | Claude Code 适配器（首版参考实现） |
| `agent-generic` | 第二个 CLI 适配器——价值在于给出**可插拔的第二个实证**，而不是"多支持一个厂商" |
| `agent-codex` | 第三个适配器（**service 形状**：`codex app-server` + JSON-RPC，无 run 级 argv）。证据等级 **verified**（0.144.0-alpha.4 与 0.157.1 实测）；残余未验证项（dynamicToolCall/webSearch 等）见 `unverifiedFields()` 清单 |
| `i18n` | 界面词表（中 / 英）+ **取值标签**（D39）。机器值一个字都不翻，翻译只加在为它配的标签上 |

---

## 开发环境与命令

需要 **Node ≥ 22.6**（推荐 24——后端直接跑 `.ts`，没有构建步骤）。
⚠️ 不是"≥ 22"就够：类型擦除（把 `.ts` 直接交给 node）是 **22.6** 加进来的、
**22.18** 起才默认开（23.x 那条线要 **23.6**），低于 22.6 会报
`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`。
所以所有 `pnpm run` 入口（含 `test`）前面套了一层**普通 JavaScript** 的版本守卫
（[`../scripts/node-entry.mjs`](../scripts/node-entry.mjs)，写成 `.mjs` 是必须的——
守卫写在 `.ts` 里跑不到，node 连那个文件都加载不了），它分三档：
**默认可用** ⇒ 把 `process.argv` 掰回"入口直接跑"的样子再 `import()` 真入口；
**22.6–22.17 / 23.0–23.5** ⇒ 自动补 `--experimental-strip-types` **重跑一层**
（`pnpm run <命令>` 自己传不了 flag，所以只能在守卫里补）；**低于 22.6** ⇒ 给一句能照做的话。
真机验证过：Node 22.17.0 上 `pnpm run daemon` 与 `pnpm run test` 都跑得通（D75）。

```bash
pnpm install
pnpm run build:web          # 界面是构建产物，不进版本库；clone 后必做一次

pnpm run daemon             # 起本机 daemon（界面 + 接口）
pnpm run dev:web            # 界面开发模式：Vite(5173) 把 /api 代理到 daemon，改代码即时热更新
```

| 命令 | 说明 |
|---|---|
| `pnpm run check` | **typecheck + 全量测试**（提交前跑这个） |
| `pnpm run test` | 只跑测试；`pnpm run test:watch` 监听模式 |
| `pnpm run build:web` | 构建**两个**前端：daemon 界面 → `apps/web/dist/`、远端管理页 → `apps/remote/web/dist/`（都已 gitignore） |
| `pnpm run build:remote-web` | 只构建远端管理页（`apps/remote/web/dist/`） |
| `pnpm run dev:web` | 界面开发模式（5173 → 代理到 4517） |
| `pnpm run probe:layout` | **daemon 界面的布局检查**（557 项）：用真浏览器量布局并断言。改过界面布局时跑；需要先 `build:web`，**不在 `check` 里**（它要真 Chrome + 真 daemon）——见 `../tools/layout-probe/README.md` |
| `pnpm run probe:remote` | **远端管理页的界面检查**（21 项）：起一次性远端服务（夹具数据、假同步工具、不联网）用真 Chrome 量。改过远端页时跑，**不在 `check` 里**——见 `../tools/remote-ui-probe/README.md` |
| `pnpm run cli --doctor codex` | **codex 通不通**（只读、免费、可整段粘贴）：环境与 `chcp` 代码页 / CLI 起法（direct·shim·cmd）/ `--version` 的**原始字节**（hex + UTF-8 + GBK，乱码就看这个）/ `~/.codex` 两个配置文件的 BOM·UTF-16 / 复制演练（落临时目录、逐字节比对）/ `codex app-server` 的 `initialize` 握手。不跑 turn（不花额度），**不在 `check` 里**——见 `./reference/windows-compat.md` |
| `node apps/daemon/src/cli.ts --verify-runtime all` | 查看 CLI 版本验证状态（FR-CLI-07），不起服务。⚠️ 所有 `pnpm run <入口>` 命令都先过 `scripts/node-entry.mjs` 那层版本守卫（上面"开发环境"一节），直接敲 `node apps/…/cli.ts` 则**绕过**它 |
| `pnpm run sync-skills` | **推荐技能目录的同步工具**：抓清单里的 GitHub 技能写进公共目录（跑一次就退出，**不是**服务；参数 `--dry-run` / `--out` / `--manifest`）。⚠️ 要联网、会撞 GitHub 匿名限额（60 次/小时；**实测一条大技能就 11 次**——`pptx` 52 个文件、9 个目录 ⇒ 列目录 10 次 + 取版本 1 次，所以 12 条在匿名下装不下一整轮）。**第一条失败就停**、**1 小时内抓过的不再下载**、已抓到的进**断点目录**。**记不住选项就敲 `pnpm run sync-skills --help`**（只读、无副作用）——见 `../tools/skill-catalog-sync/README.md` |
| `pnpm run remote` / `mcp` / `cli <命令>` | 另外三个入口。推荐清单的**配置文件**在数据目录下（`recommended-skills.json`）：第一次跑同步时由工具把内置默认转存过去，`--manifest <文件>` 可另指一份（D54）。⚠️ `remote` 起来之后 **http://127.0.0.1:4518/** 就是**管理页**（技能目录，D51/D52；⚠️ 工具目录随 D123 退场）：能看、能**重新同步**、能**手动装一条技能**（填 GitHub 链接）、能**卸载本地装的那条**（同步来的要改清单再同步）；`--web-dir` / `--sync-tool` 可换产物目录与同步工具 |

---

## 当前进行中的工作（新对话从这里接）

| 线索 | 状态 | 去哪看 |
|---|---|---|
| **技能脚本的可执行位不再丢（D388）**（2026-11，✅ 已实施） | 你说「先修复」——真机实测（真 claude / 真 codex）里 `./scripts/probe.sh` 两边都 `permission denied`，只能改写 `sh x.sh`；根因是 `writeFile` 默认 644 而 `files` 装不下 mode。现在装技能 stat 源文件 → `Skill.executable` → 落盘/注入按名单 chmod，说不清就按 `.sh`/`.bash`/`.command` 兜底；判据在 `skill-exec.test.ts` 等 4 个测试文件 | [`./design/platform-compat.md`](./design/platform-compat.md) §10 |
| **重启打断的编排只当失败（D415/D416）**（2026-11，✅ 已实施） | 你问"停在 gate 时重启 daemon 会发生什么、gate 还能回复吗"。查实：引擎与等 gate 的等待器都在进程内存里，重启后两者都没了，而启动时只是把运行记录原样读回 ⇒ 画面还显示"等你确认"、点按钮接口还回 200（假成功）。现在启动即对账：`running`/`paused`/`waiting-human` 一律标 `failed` 并写清"这次运行到此为止，要接着做请重新发起一次编排"。按你的决定**不引导用「重试步骤」**：它其实是重跑编排代码，独立 gate 那种确实能接着走，但把关循环里的 gate 会从第 1 轮重来（执行者重写一遍、花额度）——同一个按钮两种代价 | [`apps/daemon/src/workflows.ts`](../apps/daemon/src/workflows.ts) |
| **同一受管 home 的首次建库不能并发（D414）**（2026-11，✅ 已实施） | 你报编排「数学进展调研」两连败：并行两支里一支 `initialize` 超时。真原因是 codex 在自己那份受管 home 里首次建 sqlite 状态库不能并发（绕开 AgentDeck 复现：空 home 两支同起 8 轮 5 轮有死、错开启动 5/5 全绿）。现在 codex 适配器按 `CODEX_HOME` 串行「启动 → initialize 回话」（只串这一小段，不串整个 run），且进程退出立刻以 exitCode + stderr 真因失败（原来白等 60 秒只报"没响应"） | [`packages/agent-codex/src/codex-backend.ts`](../packages/agent-codex/src/codex-backend.ts) |
| **内联智能体的 home 键（D413）**（2026-11，✅ 已实施） | 你报内联智能体的 run 一启动就 `失败：受管 home 的键不合法…：inline:…/…`。根因：工作流内置智能体的 id 是 `inline:<工作流 id>/<智能体 id>`，D412 直接拿它当 home 子目录名，`:` 与 `/` 被校验拒掉。现在统一经 `homeKeyForAgent()`：合法 id 原样用，不合法取 `inl-<sha256 前 16 位>`——内联智能体也回到"同一智能体同一目录一份配置" | [`apps/daemon/src/run-hooks/managed-home.ts`](../apps/daemon/src/run-hooks/managed-home.ts) |
| **受管 home 回到「同一 agent 一份」（D412）**（2026-11，✅ 已实施） | 你要"同一个 agent 共有配置"，并指出 codex 多进程不是问题。home 键改成（工作目录, agent id）：定时任务反复触发不新增、resume 稳；并发交给平台写入纪律——内容相同就不写、tmp+rename 原子写、有别的 run 在跑时不剪技能（清单写并集）。删掉 per-run home 与 `prunePerRunHomes` | [`./design/architecture.md`](./design/architecture.md) §2 数据目录 |
| **把关循环要能收敛（D411）**（2026-11，✅ 已实施） | 你报一条编排"经常 loop 不过"。查实是"整篇重写 + 轮数 2"的打地鼠（3 轮问题各不相同：4→1→2）。按你的要求只改生成者资料：计划阶段问「把关不过怎么办」（未通过文件/降级交付/再试 N 轮/中断四档），原则 5 加「整篇重写 ⇒ 打回必须定点、轮数与改动面配套」，**不定义通过标准**（业务的事），自检扩成八问 | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 5 |
| **代码区高度上限（D409）**（2026-11，✅ 已实施） | 你问"为什么会突然出现滚动条、高度有上限吗"。原来只有下限（336px）没有上限；按你的要求加 `max-height: 72dvh`（随浏览器内高），到顶内部滚动且行号列跟着滚。探针加三件：上限生效/内部竖滚/行号同步 | [`apps/web/src/components/CodeEditor.svelte`](../apps/web/src/components/CodeEditor.svelte) |
| **代码区滚动条下两层错位（D408）**（2026-11，✅ 已实施） | 你报代码区出现滚动条后鼠标选择位置偏离。根因：高亮层 `inset:0` 铺满，不懂 textarea 的滚动条吃掉 clientWidth/Height。改成"裁剪框 + 平移内容"，盒子按 textarea 内容盒量；探针 `workflows.codeEditor` 加三条（滚动条真出现 / 两层同盒 / 平移同步），`probe:layout` 518 全绿 | [`apps/web/src/components/CodeEditor.svelte`](../apps/web/src/components/CodeEditor.svelte) |
| **并行分支别写同一个文件（D407）**（2026-11，✅ 已实施） | 你提醒"不只不同 agent，同一个 agent 在 parallel 也一样有问题"，并且不需要代码判据。资料补在原则 3.5 的「别做的事」：不同人并行文件名带分支标识；**同一个人扇出 N 支**每支 prompt 带区分因子、落盘名也用那个因子；共享状态别同写；汇总另排一步 | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 3.5 |
| **排队不再 10 分钟就失败（D406）**（2026-11，✅ 已实施） | 你问"10 分钟超时合理吗"。改成**缺省不限**（持有者可以合法跑很久；剩下的排队全是跨任务共用固定目录）+ 每 5 分钟一条心跳说清"还在等谁、等了多久"；要硬上限仍可配。顺手修了这个选项**从来没被接进 executor** 的老毛病 | [`./design/architecture.md`](./design/architecture.md) §13 `WorkDirLocks` |
| **锁改成按任务共享（D405）**（2026-11，✅ 已实施） | 你说 shareDir 不好、改成"run 时持锁 + 同任务 id 计数放行"。`WorkDirLocks` 现在是 `目录 → 任务 → run 集合`：同任务共享（并行分支不排队）、不同任务排队；`taskId` 编排节点 run 用编排运行 id、其它用 run id（HTTP 入口丢掉它）；隔离不可用时任务内自动降级串行；`shareDir` 整个删掉；**锁键归一化**堵掉尾斜杠/`./`/符号链接/大小写 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **同目录并行（D404）**（2026-11，✅ 已实施） | 你要"两个智能体同目录同时跑、平台只管自己的东西"。受管 home 改成**每个 run 一份**（`<workdirHash>/<runKey>`，resume 沿用被续那条），技能/设置/凭据/CLI 会话状态互不干扰；`parallel(..., { shareDir: true })` 跳过目录独占（隔离不可用则直接失败）；默认仍串行。判据：3 条同目录并行 + 引擎透传 + 修正所有旧 home 断言 | [`./material/orchestration/api.md`](./material/orchestration/api.md) `parallel` |
| **并行卡回来了（D403）**（2026-11，✅ 已实施） | 你报"parallel 卡片没有显示出来，直接就是多个 Agent 显示在第一层"。根因是引擎让每个分支各自登记一步（老引擎是"一个容器步 + N 条 run"）。改成容器步：运行画面一张「并行 · 甲 + 乙」卡、里面 N 张 run 子卡；判据在 `engine.test.ts` 与 `workflow-cards.test.ts` | [`./reference/orchestration-api.md`](./reference/orchestration-api.md) `parallel` 那一行 |
| **工具里不留内置情景（D402）**（2026-11，✅ 已实施） | 你说"工具里面不要有任何场景，全部都放 mock json 去写"。删掉四个内置情景；没有 mock 就跳过预演并提示 `--scaffold`；情景跑不完不再判 ❌（只如实说），❌ 只留给静态错误 | [`./material/orchestration/tools/check.mjs`](./material/orchestration/tools/check.mjs) |
| **mock 情景必须写全 + `--scaffold`（D401）**（2026-11，✅ 已实施） | 你说"每个场景 mock 都写得不全"。现在缺 agent 会点名（否则静默用默认值、结论不可信），并给了 `--scaffold` 先把每个 agent 列成骨架再填 | [`./material/orchestration/tools/check.mjs`](./material/orchestration/tools/check.mjs) |
| **预演多情景 + Agent 异常态（D400）**（2026-11，✅ 已实施） | 你说"一个 mock 场景不够，还要涵盖 agent 的异常状态"。内置四情景：**通过 / 打回 / 空产出 / 执行失败**；`mock.json` 可写**多个**具名情景（含 `{ok:false,error}` 与空串），每个情景各报一行；死代码判定按所有情景并集 | [`./material/orchestration/tools/check.mjs`](./material/orchestration/tools/check.mjs) |
| **预演能模拟 agent 的返回（D399）**（2026-11，✅ 已实施） | 你问"生成者不需要写 test 吗"。预演默认跑**通过**与**打回**两情景；生成者可在候选目录写 `mock.json`（每个 agent 的回复序列）当测试夹具，工具再跑一个"mock 情景"；死代码判定改成所有情景的并集（只在失败分支跑的人不算死代码） | [`./material/orchestration/tools/check.mjs`](./material/orchestration/tools/check.mjs) |
| **自查交给生成者自己（D397）**（2026-11，✅ 已实施） | 你指出 selfcheck.md 是"结果清单"、你要的是**生成者自己调工具**。撤掉平台写报告那版，改成随资料注入的 `material/orchestration/tools/check.mjs`：静态检查 + 预演（假原语、零依赖、不碰 CLI），❌ 必须改、退出码 1 = 还有错；README 写明"生成完先自查"。判据 7 条 + e2e（工具随资料落盘、在工作目录里真能跑） | [`./material/orchestration/tools/check.mjs`](./material/orchestration/tools/check.mjs) |
| **编排预演：跑一遍（不花钱）（D396）**（2026-11，✅ 已实施） | 你追问"没有执行检查吗"。引擎本来就是钩子注入的 ⇒ 给假 hooks 在进程内真跑一遍：抓"编译过但跑不完"（字段用错 / 构造了没 await / await 型死循环），不碰 CLI、不烧额度；结果并进 `selfcheck.md` 的「预演」段 | [`./material/orchestration/README.md`](./material/orchestration/README.md) selfcheck 那一行 |
| **生成者看得见的静态自检（D395）**（2026-11，✅ 已实施） | 你否掉了"往聊天首句里塞"。复用资料通道：每次起跑前把 `workflow-draft/` 的静态检查写进 `material/orchestration/selfcheck.md`（与 `available.md` 同一位置，seed 之后写）；判据三条——绝对路径（error）/ 承诺跨期没落地（warn）/ 多人交付名不一致（warn）。生成者读资料就看见、下一轮改。执行检查（假 hooks 预演）未做 | [`./material/orchestration/README.md`](./material/orchestration/README.md) 自检那一行 |
| **智能体配套技能也能带脚本（D393）**（2026-11，✅ 已实施） | 你说「Agent 貌似没办法放脚本」。查实：智能体的配套技能只读 SKILL.md 正文、落库也只写 body ⇒ 脚本被静默丢掉（编排那边一直整目录搬）。现在 `agent-candidate` 收整棵树、`agent-adopt` 传 `files` 给 `writeExclusiveSkill`；资料里 format.md 加 `scripts/`、norms §5 写明可以带；判据：候选读器 2 条 + e2e 落盘 + 资料 2 条 | [`./material/skill/format.md`](./material/skill/format.md) 支持文件 |
| **编排资料补「目录不是你定的」（D392）**（2026-11，✅ 已实施） | 看会话 `01M8KTR8…`：生成者给了绝对路径 `/Users/…/llm-application-intel` 让你去用，撞了隔离又改口「放对话工作区」。4.3 现在写明：**目录归定时任务「工作目录」那一栏**（或手动运行参数），不要写绝对路径、不要向使用者要目录；代码只写相对路径；隔离生效时只能写当前工作目录。判据：4.3 三句 + 自检那问（删一行就红） | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 4.3 |
| **去重脚本改名 ASCII（D391）**（2026-11，✅ 已实施） | 你说「脚本不用中文名，避免兼容等问题」。`按id去重.mjs` → `examples/dedupe.mjs`，引用同步；原则 4.2 补「脚本文件名用 ASCII」；判据：`examples/*.mjs` 必须 ASCII 名 + 资料引用必须命中真文件（实测改回中文名三条红） | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 4 |
| **去重改用 mjs 脚本（D390）**（2026-11，✅ 已实施） | 你说「不期待用 grep 替代，就想用 mjs 脚本去解决去重」。资料里现在带参考实现 `examples/按id去重.mjs`（`pick` / `add`，退出码区分「没有可选的」；缺 seen 文件当空集合），原则 4.2 改教脚本并写清三条自写约定；判据拿真 node 跑那份脚本（幂等 / 退出码 1 与 2） | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 4 |
| **原则 4 补三条提示（D389）**（2026-11，✅ 已实施） | 你说「可以不用写（技能），只需要原则里面做些提示吗」。查出真空白：`grep -f` 指向不存在的 `seen.txt` 时**报错退出、输出为空**，看起来像「没有新材料」（与 4.4.4 撞车）⇒ 第一次运行静默空转。补：命令前建 `_seen/seen.txt`、缺文件当空集合、自检一致给量法；判据查的是**代码块本身**（第一版只查整节，删行不红） | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 4 |
| **把「去重」写进生成者资料（D387）**（2026-11，✅ 已实施） | 你说「让智能体生成者和编排生成者知道如何去重就可以了」。`principles.md` 原则 4 从"三选一存哪儿"改成五条：**先定去重单位 → 能按 id 比就别让模型判（给 grep 命令）→ 状态落固定目录 + 一行一期索引 → 四条防腐坏 → 能脚本化就脚本化**；新增 `examples/跨期去重.js`。这一节**刻意不提"文章"**（换形态也成立）。判据：`material-orchestration.test.ts` 新增两条（关键词齐全 + 该段禁词） | [`./material/orchestration/principles.md`](./material/orchestration/principles.md) 原则 4 |
| **隔离 hook 不该挡技能脚本（D386）**（2026-11，✅ 已实施） | 你指出「是 claude code hook 本身的问题，不应该挡 SKILL 的工具执行」。查实：技能在受管配置目录的 `skills/`（工作目录之外），而 hook 只认工作目录 ⇒ 技能自带的脚本在 claude 下被判「越界」拒掉；codex 没有这套 hook，所以同一编排在 codex 上好好的。现在放行受管 `skills/`（其它受管文件与外部路径照旧拒）；判据在 `pre-tool-use.test.ts`；平台差异写进 `platform-compat.md` §10 | [`./design/platform-compat.md`](./design/platform-compat.md) §10 |
| **编排模式下「启动方式」真的生效（D385）**（2026-11，✅ 已实施） | 你说「选择『新启动 · 原目录』不就解决了吗」——查出 D384 的编排分支**忽略 resumeMode**：界面能点、点了没反应（每次新屋）。现在三档与 agent 那条一致：`fresh` 新屋 / `fresh-same-dir`·`resume` 沿用上次那间屋 / 显式目录永远优先；编排无会话可续，界面补一句说明。判据：`workflow-from-task.test.ts` 新增（`fresh` 必须换目录、后两档必须同一间屋） | [`./design/chains.md`](./design/chains.md) |
| **任务与定时任务都能用编排跑（D384）**（2026-11，✅ 已实施） | 你的要求：「先在任务和定时任务加上编排」。打通了反向的两个入口：`POST /api/issues/:id/run-workflow`（新建任务里选"用编排"，`{{task}}` = 任务描述/标题）+ 定时任务 `executorType: 'workflow'`（触发建任务 + 起编排）。两次入口共用一个 `startWorkflowRunForIssue`；并发守卫改为"上次那个任务还有没跑完的运行"。判据：`workflow-from-task.test.ts` 7 条 + 探针 `newtask.optionValueShape` | [`./design/chains.md`](./design/chains.md) |
| **删任务的工作目录判定与文案（D383）**（2026-11，✅ 已实施） | 你的任务 01M8JDEJPD…（「LLM 应用与 Agentic 系统 - 19」）用的其实是**另一个任务的**目录（还被另外 7 条 run 共用），而 D380 只查对话 ⇒ 会连锅端。改法：`workDirUsersOf` 把"别的 run 用过它"也算占用（按 derivedFrom 找到 run 的所有者再点名）；任务侧也做 `delete-preview`，工作目录那句话抽成 `workDirSentence()` 由删对话/删任务共用。真库实测正文点名 6 个任务并承诺"删完不会动它" | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **删任务也清平台残留（D380）**（2026-11，✅ 已实施） | 任务侧与对话侧同一套规则：清 `.agentdeck/`/`material/`/注入物、留产出、空目录连目录删、自己指定的目录不动、被别人用则不动 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **填目录时提示已被占用（D381）**（2026-11，✅ 已实施） | `GET /api/workdirs/usage` + 输入框下方实时提示「这个目录已经是对话「X」的工作目录」（只提示不拦） | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **探针默认 runtime 也指向假 CLI（D382）**（2026-11，✅ 已实施） | D377 是"夹具记得钉 generic"，这条是从根上断：daemon 起时带 `--runtime-key generic`。实测 15 条 run 全 generic、网关 claude_code 计数零增长 | [`./design/architecture.md`](./design/architecture.md) §4.3.3 |
| **孤儿清单纳入 `skill-draft-*`/`memory-tidy-*`（D378）**（2026-11，✅ 已实施） | 真机上还有 37 个起草目录 / 31 MB 与 6 个记忆整理目录。两类都有确定所有者（起草 run / 那段对话），所以该列；顺带修了 `splitName` 按第一个 `-` 拆导致 `skill-draft-<id>` **静默一个都不列**的真 bug | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **孤儿消息流可清理（D379）**（2026-11，✅ 已实施） | `logs/…/runs/` 里 377 个文件 / 103.7 MB 对不上任何 run 记录（「压缩」不碰它们）。新增「没人认领的消息流 N 个 · X」+「清理」，**只删文件、run 记录/成本/审计都不动** | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **探针里一次真 CLI 都不许跑（D377）**（2026-11，✅ 已实施） | 你发现在监控里看到 claude code 访问、而自己从没操作过。查实：**是 `probe:layout` 在真调 Claude Code**——三个夹具智能体没钉 `runtimeKey`，跟随一次性 daemon 的全局默认（真 claude），每次探针 4 条 run × ~22k prompt token，而配置隔离目录每次探针都被整个重造 ⇒ 事后查不到。改法：夹具智能体钉 `runtimeKey: 'generic'` + 新增判据 `probe.realCliRuns`（读 daemon 审计流水，任何非 generic 的 run 都红）。改完实测：审计 15 条全 generic、网关 `claude_code` 计数一条没涨、516 项全绿 | [`./design/architecture.md`](./design/architecture.md) §4.3.3 |
| **"平台分配的目录"按名字形状判（D376）**（2026-11，✅ 已实施） | 你报：先删 A、再删 B 时提示「是你自己指定的，不会被删」——而那是 A 自动生成的。根因：D375 的 `auto` 是"`workDir` 为 null 或等于**我自己的**默认路径"，B 手填了 A 的目录（非 null）就被当成"你指定的"。改判据：`workRoot` 直接子目录 + `chat-/issue-<ULID>` 名字（`isPlatformAllocatedWorkDir`）；`run-`/`skill-draft-`/`memory-*` 不算；任务还在的 `issue-<id>` 目录算"有人在用"、不许动。判据：两处新增用例 + 真库跑过 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **删对话：先算预告、别人在用的目录不动（D375）**（2026-11，✅ 已实施） | 你说「我点删除对话，为什么提示我会删除，我明明在另外一个对话中引用了此目录」。查实：A 是自动目录、B 把 `workDir` 填成了 A 的目录 ⇒ D374 会删掉 B 的家，而确认框还念着条件句。改法：`GET /api/conversations/:id/delete-preview` 让确认框按**四种真实结果**说话；别的对话在用的目录**连平台残留都不清**；同一份 `usedDirs` 也喂给孤儿清单（不列、拒删）。真数据跑过：正文点名「你好」并承诺不动它 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **`attachments/` 归平台注入物 + 删对话只清平台自己写的（D374）**（2026-11，✅ 已实施） | 你点①`attachments/` 不在 `managedPathsFor()` 里（文件栏显示得像 agent 的产出）②删对话只清平台写的、保留产出、没有产出就连目录删。①`attachments/`+`material/` 现在都算注入物；②只对**平台分配的**目录动手（`.agentdeck/`、`attachments/`、`material/`、注入物），清空即删目录，**自己指定过的目录一个字节都不动**。判据：`workdir-cleanup.test.ts` + 探针 `chat.filesPlatformMaterialManaged`。任务侧未做 | [`./design/attachments.md`](./design/attachments.md) §7、[`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **删对话不删工作目录：说明 + 孤儿清理（D373）**（2026-11，✅ 已实施） | 你问「删对话，工作目录会删吗」，按你建议选了 A+D。查实：删记录只删 db 那几行，目录原样留着（有意的）；真机 50 个孤儿目录 / 424 MB 而界面从不提。A：删对话/删任务的确认框补一句「工作目录和里面的产出不会被删」；D：设置页「工作目录」卡列出 `chat-<ULID>`/`issue-<ULID>` 里**实体已删**的目录与大小，勾中才递归删（服务端四道闸 + 删前复审），判据 = 夹具里行数必须等于接口条数 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **停写 `.agentdeck/rounds/`（D372）**（2026-11，✅ 已实施） | 你问「聊天过程中 `.agentdeck/` 下的东西有哪些作用，特别是 rounds」。查实：**没有读者**（原读者是审核，已退场）、对聊天**与 db 完全重复**、且「多轮不覆盖」从未生效（聊天每轮恒 `1-*.md`、每轮覆盖）——真机 152 个目录 / 2.2 MB。按你选的 A+B 整块停写，判据换成反向的 `no-workdir-side-files.test.ts`；存量文件先不删 | [`./design/storage-layout.md`](./design/storage-layout.md) §12 |
| **「展开 / 收起」按钮位置不动（D371）**（2026-11，✅ 已实施） | 你报展开后收起按钮跑到左下。根因：正文 `pre` 是 `flex-basis:100%` 且排在按钮**前面** ⇒ 按钮被挤到下一行行首。把按钮块移到正文之前，两态都停在右上（实测 靠右 0 / 离顶 4） | [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **过程弹窗的序号重新算（D370）**（2026-11，✅ 已实施） | 你说「隐藏平台显示记录后，行数重新计算」。左列原来是消息流的 `seq`，隐藏平台记录后留下空洞（0、1、2、7…）；现在按**当前显示顺序**从 1 连续编号，原始 seq 挪到 `title` 上（要对照磁盘 jsonl 时还在） | [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **修：`turn/start` 多出一行「（见正文）」（D369）**（2026-11，✅ 已实施） | 你说「turn/start 同理去改呀」。`turn/start` 是**两个帧**（先 headline、后 payload），正文帧到达时调用行已经打过 ⇒ 我那条 fallback 多打了一行「（见正文）」。现在正文帧只在调用行还没打时才合并，否则只打正文 | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §7 |
| **帧日志改成「函数调用」形状（D368）**（2026-11，✅ 已实施） | 你给了目标形状：一次调用一行、正文挂在它下面、时间可以不要。现在：`→ thread/start（cwd=…，model=…，approvalPolicy=never，baseInstructions=177 字符）` + 空行 + 正文；成功不念回执（失败才一行）、不一致才警告、横幅与「逐字相同」那行都去掉 | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §7 |
| **修：`→ thread/start` 丢行、`turn/start` 正文被吞（D367）**（2026-11，✅ 已实施） | 你提三条：`→ thread/start` 那行不见了、`→ turn/start` 的输入内容不见了、回执要跟在请求同一行。前两条都是 D364 引入的真 bug（「带正文就不攒」 + `quiet` 早退把正文吞了）。现在：出站一律攒、回执合成一行、正文攒到回执之后打、`quiet` 只压 headline。桩后端也改成与真实适配器同序 | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §7 |
| **修（第二形态）：注释被提前截断（D366）**（2026-11，✅ 已实施） | 你说「一样有问题」——这次漏出来的是**半截注释**：我在 HTML 注释里举例写了注释的起止符号，里层结束符把注释提前收尾。修法：注释里不写那对符号；判据再加一条（注释体里不许出现起止符号），当场抓到存量一处（`Tasks.svelte` 两个注释叠在一起）并合并 | [`./design/ui-style.md`](./design/ui-style.md) §7 |
| **修：过程弹窗每行前面多出乱码（D365）**（2026-11，✅ 已实施） | 你报「莫名奇妙出了一堆乱乱的文字」——我上一轮在 `{#each}` 里写了**JS 块注释**，它不在 `<script>` 里 ⇒ Svelte 当**文本**逐行渲染。改成 HTML 注释；并加机器判据（模板区里、花括号表达式之外，不许出现行首块注释），一上来抓到存量两处（`Agents` / `Tasks` 把说明写在属性之间） | [`./design/ui-style.md`](./design/ui-style.md) §7 |
| **按行瘦身（D364）**（2026-11，✅ 已实施） | 你贴了一条真 run 并逐行点名：删「工作目录」「投递档」两行（cli 形状除外）、RPC 一出站一回执合成一行、比对结论并进原文标题、正文超 600 字默认折叠（可展开） | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §7 |
| **日志瘦身收口（D363）**（2026-11，✅ 已实施） | 你说「A 留第二遍，开头那个也不需要；B 按你建议」。A：块原文只留**输入点**那一遍（cli 形状的 runtime 除外——它们的输入点不回显），顺手把 `taskBlock` 从「从日志反推」改成「直接传 `delivery.blocks.task`」（D281 的教训）。B：三处重复说明合并（stdin 帧说明 / 比对尾巴 / 进程结束+用量） | [`./design/architecture.md`](./design/architecture.md) §6.3 |
| **平台记录瘦身（D362）**（2026-11，✅ 已实施） | 你说「我想去掉冗余信息，你先列给我」。量了真机 60 条 run（1815 条 status / 829 KB）后按你选的做：**环境注记合成一行**（异常才详说）、**删掉收尾那条「已移除注入的 skill」**、**stderr 只留 error/warn 这类**（其余计数）。没做的两条：开头块与输入点原文二选一（A）、合并 stdin 帧说明/比对尾巴/进程结束+用量（B） | [`./design/architecture.md`](./design/architecture.md) §8.1 |
| **设定在输入点也看得见（D361）**（2026-11，✅ 已实施） | 你问「设定在输入 codex CLI 的时候是怎么输入的，建议在输入点上可以看到」。查实：**任务**那一半（`turn/start`）一直会打原文 + 逐字比对，而**设定**（`thread/start.baseInstructions`）只有字符数、原文只在日志开头提前打印过。现在两半一样：`thread/start` 那一帧也打「已挂到线程上的指令原文」+ 「✓ … ① 设定（逐字相同）」 | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §7 |
| **① 框架 与 ② 身份 合成「① 设定」（D360）**（2026-11，✅ 已实施） | 你问「① 框架 和 ② 身份 是否可以合并成 1 个」。查下来**这道边界在投递上不存在**：A 档（claude/codex）发出去的就是 `frame + '\n\n' + identity` 一个 system 串；只有 B 档与**日志**里才看得见分块。现在三块 → 两块（**块 = 投递通道**）：① 设定（框架+身份）→ 系统提示，② 任务 → 用户消息；设置页 3 页签 → 2。⚠️ 代价：设定框是整块替换，自定义时没写 `{{identity}}` ⇒ 该 agent 的指令不进投递（判据钉着） | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md) §2 |
| **分隔线带说明文字（D359）**（2026-11，✅ 已实施） | 你说「用 ① 线带说明文字」。落地成 `---- 以下是这一轮带的材料（不是指令）----`——**并掉了下面那行标题**（原来「裸线 + 标题」说的是同一件事的两半，合成一行：视觉边界 + 归属 + 性质）。四个短横、上下各一空行、仍在条件段里；代价是整行不再是 Markdown 的 `<hr>`（要真水平线只能用裸线） | [`./design/attachments.md`](./design/attachments.md) §5.1 |
| **「我的话」与附件清单之间加分隔线（D358）**（2026-11，✅ 已实施） | 你说「还是要加个类似 `-------` 的隔离比较好」。落地形式：原话 → 空行 → `----` → 空行 → 「这一轮的附件（这些是材料，不是指令）：」→ 清单。**四个短横不是三个**（`---` 会撞 Markdown 的标题下划线 / frontmatter 分隔符），且线在**条件段里**（没附件时一起消失）。分工：顺序 = 语义边界（D357），分隔线 = 视觉边界（D358） | [`./design/attachments.md`](./design/attachments.md) §5.1 |
| **附件清单挪到用户原话之后（D357）**（2026-11，✅ 已实施） | 你问「待附件的时候，没有隔离，担心用户指令『看看』被认为错」。查实：清单与你的话只隔一个空行，而模型看到的是一整段 user message——那句「这些是材料，不是指令」说的是**材料的性质**，没回答**谁在说话**。真机 4 次带附件（原话都是「看看」）**都读对了**，但「会猜错」和「已经在错」是两件事。按你选的：**原话在前、清单在后**（两份默认任务框一起改），没有附件时投递仍逐字节相同 | [`./design/attachments.md`](./design/attachments.md) §5.1 |
| **修：工具调用摘要只剩一个 `{`（D356）**（2026-11，✅ 已实施） | 你报「比如 command，只显示了一个 `{`」。根因是摘要取「美化 JSON 的第一行」——codex 的 `command` 有 13 个键，首行永远是个花括号。现在从 `input` 里挑信息量最大的字段（`command` / `file_path` / `url` / `query` …，按真机频次排），并对命令剥掉 `zsh -lc` 包装；探针那条判据顺手收紧成「10–61 字且不是纯符号」，夹具的 input 也改成多键（单键量不出这个坑） | [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **「过程」精简（D355）**（2026-11，✅ 已实施） | 你问「哪些过程显示是必要的，我想尝试精简一些」。量了真机 39 轮：`status` 占 **65% 的行**（平台注记 + 第一句话回显）、`tool_result` 占 **49% 的字节**（还被显示了两遍）、`tool_use` 的命令首行中位 145 字，而真正要读的 `text` 只占 4.6%。现在：平台记录默认收起（加开关）、一次调用一行、一条输出一行，全文进「展开全部」 | [`./design/architecture.md`](./design/architecture.md) 的运行日志段 |
| **「过程」弹窗收到正常大小（D354）**（2026-11，✅ 已实施） | 你说「现在太大了，调整正常些」。D353 那版 98vw×92vh 铺满整屏、像换了一页；现在 88vw×84vh（左右 6vw、上下 8vh），高度仍是视口决定的确定值（不许再用 rem 上限卡它）。探针 `chat.turnDetailSize` 的意图跟着改，**从「宽 ≥ 95%」改成「宽在 80%–92%」**——下限防变小、上限防铺满 | [`./design/ui-style.md`](./design/ui-style.md) §2.4 |
| **「过程」弹窗改由视口定高（D353）**（2026-11，✅ 已实施） | 你说「感觉还是很小呢，高度大约只有整屏的（50%）」。根因是 D352 自己留的 `min(76vh, 46rem)`：`46rem` 在高于 968px 的窗口里**总是先到**，于是窗口越高、框越显小。改成 `.modal.full { height: 92vh }` + 日志区 `flex: 1`（`Modal` 新增 `fillBody`），宽度上限也抬到 160rem。探针新增 `chat.turnDetailGrowsWithWindow`：**把 iframe 临时拉到 1500 高再量**——默认 880 高的窗口里两种写法差不出 20px，会假绿 | [`./design/ui-style.md`](./design/ui-style.md) §2.4 |
| **「过程」弹窗放大（D352）**（2026-11，✅ 已实施） | 你说「框小了，宽高有要放大，要有利于阅读」。原来用的是为「两栏挑选器」定的 `wide` + 日志区 `min(64vh, 34rem)`。现在对话框补第三档 `Modal size="full"`（94rem/98vw、94vh），「过程」换到这一档、日志区 76vh/46rem；高度压在 94vh 减头脚余量之内（不然弹窗里会出现两个滚动条）。探针 `chat.turnDetailSize` 量的是**视口比值**，不是像素 | [`./design/ui-style.md`](./design/ui-style.md) §2.4 |
| **一轮跑完后能看「过程」（D351）**（2026-11，✅ 已实施） | 你问「CLI 的答复目前只显示最后的结果，想在气泡中加一个点击按钮弹出细节，你怎么想」。查实：气泡里是 `run.finalText`，而这条 run 的流水一直在库里、只被「正在跑」那一支的 `RunLog` 显示（跑完就卸载）。改法：气泡上方元信息行加一颗「过程」，点开 `Modal(wide)` + 同一个 `RunLog`（从 `since=-1` 重放历史、收到终态收流）——后端零改动；入口不放气泡正文（那里是 Markdown，按钮会被读成答复、拖选复制会带走）；顺手把「已收尾但没有记录」说成实话（原来是「等待输出…」）。探针 `chat.turnDetailModal` 钉着：在元信息行/不在气泡/点开有历史/能关 | [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **聊天页「你」与气泡同一行（D350）**（2026-11，✅ 已实施） | 你说「聊天页 的 "你"， 和气泡高度对齐吧，这样紧凑些」。原来「你」在气泡**上方**单独一行，一条短消息占两行高度。按你选的「气泡左侧、与气泡首行对齐」改：`.turn` 横排 + 整组靠右 ⇒ 标签贴气泡左边、气泡仍不横贯整栏；`.who` 用与气泡等高的一行行盒把基线与气泡首行对齐。只动使用者那一格——agent 侧的名字+统计行仍在上方（它带工具次数/耗时/停止按钮）。新的探针判据 `chat.whoBesideBubble` 钉着「同一行 / 在左侧 / 首行差 ≤ 2.5px」 | [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **短 id 默认不显示，`--debug` 才显示（D349）**（2026-11，✅ 已实施） | 你的要求：短 id 那些 `#XXXXXXXX` 标签默认不显示，改用 `--debug` 标志启用。为什么该这样：那一格的理由只有「跟我说一个东西」（D289 原话），日常认东西靠名字与时间；但删掉就断了「说一个 id、你去挖」这条路，所以做成**开关**——旗标 → `DaemonOptions.debug` → `/api/identity` 的 `debug` → `shortIdsVisible()` → `EntityId.svelte`（六页共用一处渲染，不会只显示一半）。隐藏时整格不渲染（不留看不见的可点区域）；**探针的 daemon 带 `--debug` 起**，五条 `ids.*` 判据文字里写清「只在 --debug 时显示」，判据不删 | [`./reference/cli.md`](./reference/cli.md) 的 daemon 选项 |
| **通用附件：引用对话 + 上传文件/目录一条通道（D337 → D346）**（2026-11，✅ 已实施） | 你定的两条：① 上传与引用要一条通用流程；② CLI 输入部分不许偷偷改 prompt，附件必须在模版里。之后一路按你的话调了八次：入口挪进材料区栏头（D339）、**清单并进 ③ 任务块**（D340）、旁注颜色（D341）与位置（D342/D343，最后在**气泡内顶部**）、**发送时才落盘**（D344，点 × 真取消）、清单只留「名字 + 一个位置」（D345）、可读版收进 `quoted/<对话名>/transcript.md` 且删掉索引（D346）。任务 / 编排 / 定时任务接附件**评估过、暂不做**（真机数据：0/17 任务设过工作目录、28 次编排运行没递过料） | [`./design/attachments.md`](./design/attachments.md) |
| **编排支持内建智能体（D234）**（2026-11，✅ 已完成） | 使用者最初的需求落地：`workflows/<id>/agents/<名字>/`（`agent.json` 不含指令 + `instructions.md`，与账号智能体同形）；`inlineAgents` 从目录读、**不写进 workflow.json**；两池解析「本编排内建 → 全局」，同名允许、命中内建时带出被遮蔽的全局那条（打日志说清）；运行时 `agentRef.id = inline:<wid>/<id>`、技能按来源显式传，执行器在库里查不到身份时回落到 `agentRef.instructions`。CRUD 接口齐备，改名目录跟着搬。`check` 2211 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D234** |

| **内建智能体的技能目录归它自己（D235）**（2026-11，✅ 已完成） | 你问「为什么 workflows 下面的 agents 还是 `agents/<agentId>/`？」——那是 D228 提前定形状时留下的（当时内建智能体还没落地，函数只拿得到 id），D234 把实体目录改成名字后它结构上改不动，同一条内建智能体会被拆成两个目录。现在 `workflows/<wid>/agents/<名字>/skills/` 就在实体目录里面，解析按 `id` 精确找目录、异步、找不到返回 `null`（读空/写抛）。顺带修掉：注入处那个死分支传错参数、`write/removeWorkflowAgent` 按名字前缀猜目录（「甲」与「甲乙」并存时会改/删错人）。`check` 2213 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D235**；[`./design/storage-layout.md`](./design/storage-layout.md) §7 |

| **技能只有一个名字（D236）**（2026-11，✅ 已完成） | 你问「skill 为什么需要 slug，能不能直接用名字」——查清规范里根本没有 slug：`SKILL.md` 只有 `name`（≤64、kebab、必须与目录名一致）+ `description`。我们的 `slug` 就是那个 `name`，多出来的 `name` 是显示标签（实测几乎恒等）。所以删掉两个字段、合并成一个 `name`：目录名 / 注入目录名 / 引用键 / 前端显示全是它；老 `skill.jsonl` 记录（`slug`）与老受管清单 `{slugs}`、老远端索引都**读兼容**（老记录以 `slug` 为准——它就是磁盘上的目录名）。代价如实记：中文显示名没了，标题写进 `description`；远端清单里那句中文改叫 `title`（只是措辞）。顺带删掉工具包时代的死代码 `tool-update.ts`。`check` 2204 全绿、`probe:layout` 602 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D236**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §4 |

| **编排内建智能体的界面（D237）**（2026-11，✅ 已完成） | 你定的三条：编辑要**跳过去、能返回**；编辑页**和智能体编辑页一致**（入口锁死只有「编排」）；独有技能只读、删除确认只点名不拦。落地：地址 `#/workflows/agents/<编排id>/<id｜new>`（与运行画面同构 ⇒ 刷新还在、能分享），返回用一次性意图回到**同一条**编排；编辑页骨架照 `AgentDetail`（名字 / 入口 / 指令 / 技能 + 独有技能只读），**故意不做** CLI 与记忆那两格（内建智能体没有那些字段）；右栏一节 = 列表 + 遮蔽同名徽标 + 新建入口。端到端实测过（新建/重名/返回/刷新），探针 607 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D237**；草稿在 [`./design/workflow-agents-design.html`](./design/workflow-agents-design.html) |

| **编排智能体：复用 + 守规范（D238）**（2026-11，✅ 已完成） | 你两条：① 风格照 `ui-style.md`——右栏那一节自造的 `.ag-row` 删掉，改用 `.fold-section` + `.table.table` + `.field-row`，**这一节现在零 CSS**；② **复用**——新建 = 智能体页那张新建表单（`NewAgentForm` + `SettingsPanel` 外壳、底栏主操作），编辑 = 智能体编辑页（`AgentDetail`），各加一个 `scope`：落库走 `/api/workflows/:id/agents`、没有 CLI/记忆两格、入口锁死「编排」、独有技能只读、返回按钮常驻。于是改名流程、`PromptField`、技能勾选、脏态置灰、重名原话全部与智能体页同一份代码。`probe:layout` 609 项全绿、`check` 2204 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D238**；规则见 [`./design/ui-style.md`](./design/ui-style.md) §2.4 |

| **编排智能体编辑页的几何对齐（D239）**（2026-11，✅ 已完成） | 你复查一句「有复用吗，界面还是有些不对」——量出来确实不对：复用了组件，但编辑页把详情栏直接挂在 `.main` 底下，**两层留白叠着**（24/32 套在 16/24 外面）、详情栏也不拉满（660 高 vs 视口 948）。一条 CSS 收口：整页只放一个 pane/面板时，留白与高度交给它（与 `.main:has(> .split-layout)` 同一条规矩）。改完四个数与智能体页逐条相等，并**写进探针**。`probe:layout` 609 项全绿、`check` 2204 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D239** |

| **新建表单少一格不许错位（D240）**（2026-11，✅ 已完成） | 你一眼看出的：「CLI 不见了，导致错位」。`.pair-field` 是两列网格，编排那条少掉 CLI 那一格之后，「指令」被自动排到第 2 列、和「名字」挤在一行 ⇒ 整张卡错位。改法：编排那条让「名字」占整行（与 `AgentDetail` 第 272 批"半行没人陪的格子吃满一行"同一条处置）；探针新增「每行占满 + 格子数 4」两条断言。`probe:layout` 609 项全绿、`check` 2204 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D240** |

| **内建智能体补全成"真智能体"（D241）**（2026-11，✅ 已完成） | 你两条：①「内建智能体当然要加 agent.json，它本质就是一个智能体」——所以 `runtimeKey` 补上了、**执行器真的按它解析 CLI**（不再一律跑 daemon 默认），接口与智能体页同一关校验；②「不需要的字段尽量置灰不能改，而不是删除」——入口三项、设为默认、复制、记忆那一格全部**置灰保留**，格子数与智能体页一致（5 格），D240 的"名字占整行"补丁随之撤掉。新增 daemon 判据：`runtimeKey: 'no-such-cli'` ⇒ 告警点名那条内建智能体并回落（证明它真的被读）。`check` 2205 全绿、`probe:layout` 609 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D241** |

| **新建智能体两个 BUG（D242）**（2026-11，✅ 已完成） | 你实测报的：① CLI 下拉没有「跟随全局默认」——新建页原来只有 claude/codex、值恒为 claude，与服务端"新 agent 跟随全局默认"的决定相反（编辑页一直有这一项）；② 技能框没对齐——新建页 154 高 vs 指令格 406，差 252px，因为缺 `.skill-box` 那一层。两处都照编辑页补上，并把这两个数写进探针。`check` 2205 全绿、`probe:layout` 609 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D242** |

| **新建视图没有例外（D243）**（2026-11，✅ 已完成） | 你读 `ui-demo.html` 指出的两条：① 「新建智能体」被归到⑤ 设置面板，它该是④ 新建视图；② 「新建视图」不许有例外，主操作一律在栏头。落地：新建智能体从 `SettingsPanel` 改成 `.detail-head`（创建在栏头右侧），新建任务删掉吸底的 `.form-foot`（状态用 `onState` 回调交给页面、按钮 `form=` 提交）；`ui-style.md` §2.4.2 与 `ui-demo.html` §9 同步（④ 加新建智能体、删"已定例外"；⑤ 去掉新建智能体）。探针改为量栏头。`check` 2205 全绿、`probe:layout` 609 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D243**；规则见 [`./design/ui-style.md`](./design/ui-style.md) §2.4.2 |

| **安装技能归 ④ + 每页归宿表（D244）**（2026-11，✅ 已完成） | 你两条：① 「安装技能」也算新建视图——它从 `.main-panel`（底栏主操作）改成 `.detail-pane` + `.detail-head`（栏头「检查并安装」），底栏删掉；② `ui-demo.html` 加一张 **16 行的「每一页的归宿」表**（页面 / 入口 → 视图 → ①–⑤ → 主操作在哪 → 现状），现在全部 ✅。`check` 2205 全绿、`probe:layout` 609 项全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D244**；表在 [`./design/ui-demo.html`](./design/ui-demo.html) 第 ⑨ 节 |
| **通用目录编辑入口（D245）**（2026-11，✅ 已完成） | 你的原话：「我就想设计一个通用的目录编辑入口，不需要特殊设计。打开任何文件，直接进行编辑和保存」。所以**不新造编辑器**——是既有 `FileViewer` 的扩展：按 scope（`agent:` / `workflow:` / `wf-agent:` / `skill:`）打开目录，**原文**态就是可编辑的 `textarea`（渲染态照旧只读），栏里多一颗「保存」（`PUT /api/fs/<scope>/file`）。限制只有通用的：UTF-8、≤256 KB、路径不出目录、`.json` 解析、`.jsonl` 逐行解析、原子写，可以新建文件。界面上按你的修正——不要「打开目录」按钮+浮层，改成表单底下**默认收起**的「目录」一节；顺带修掉「没改动也弹未保存」（`edited` 与 `text` 同一刻同步）与「原文面是空的」两个 BUG。`check` 2205 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D245**；设计稿 [`./design/dir-editor-design.html`](./design/dir-editor-design.html) |
| **按钮文字不换行（D246）**（2026-11，✅ 已完成） | 你报「『← 返回编排』被换行了」并追问「不能修正在基类吗？」。是的——`white-space: nowrap` 收进 `.btn` 基类（选择器 `button, .btn`，一处定义、所有按钮受益）。**同时发现它有副作用**：沉淀聊天的 `.intake-choice` 本来就靠折行（名字一行、说明一行，还带 `-webkit-line-clamp`），`nowrap` 会让说明横向溢出——所以在那个组件里显式写回 `normal`，并在基类注释里点名这是唯一例外。`check` 2205 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D246** |
| **栏头"常驻返回"回到标题右边（D247）**（2026-11，✅ 已完成） | 你说的是**位置**不是折行：「『返回编排』的下面是智能体名字，应该是在右边是智能体名字」。根因是网格：常驻返回原来是 `.detail-head`（两列网格）的直接子项，抢了第 1 行第 1 列，而标题块被钉在 `grid-column: 1` ⇒ 只能落到第 2 行。现在按钮与标题块一起包进 `.head-nav`（左列里的一行）> `.head-text`，名字就在返回右边，与「运行画面」的栏头一致；安装技能面板同一个毛病一起改了。窄屏那颗 `.back-to-list` 反过来**必须**留作网格直接子项（断点里的 `grid-column: 1 / -1` 靠它）。第一版用居中，探针当场红——两行文字块把按钮放到中间那道缝上（差 8.5px），改成**基线对齐**才对。探针加了 `backBesideTitle`（在右 + 落在按钮的纵向范围里）并进两条断言。`check` 2205 全绿、`probe:layout` 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D247**；规则见 [`./design/ui-style.md`](./design/ui-style.md) §2.4.2 |
| **智能体新建与编辑统一化（D248）**（2026-11，✅ 已完成） | 你问「新建和编辑能不能统一化，主要差异是名字和打开目录，不可用的置灰」——三个选择你都选了推荐项。落地：**名字回到卡片第一格**（栏头只显示、打字时标题跟着变），整条「改名」态删掉；**「目录」一节两页都在**（新组件 `AgentDirSection`，编辑页可用、新建页置灰点不开，说明「创建后才能编辑」），工作区智能体走 `/api/fs/agent:<id>`、编排内建走 `/api/fs/wf-agent:<wid>/<aid>`；**记忆格与独有技能**在新建页也画出来、整块置灰。于是两页卡片同序同格（名字/CLI/指令/技能/入口/记忆 = 6 格）；CLI 在编辑页也回到半列（原来整行，两页两种排法）。顺带删掉 3 个变死的 i18n 键（仓库「没有死词条」判据当场逮到）。探针把 `agents.renameOnSwitch` 重写成 `agents.switchResetsDraft`（改名态没了，但"换人时草稿作废"这个意图留着）。`check` 2205 全绿、`probe:layout` 609 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D248** |
| **智能体新建 = 编辑，同一个组件（D249）**（2026-11，✅ 已完成） | 你问「新建和编辑是同一套代码吗」——上一轮只统一了**形状**，代码还是两个组件（`NewAgentForm` + `AgentDetail`，657 + 2557 行）。你选「按 B 做，我就是要同一页面」。现在合成 `AgentForm.svelte`，`mode` 决定：新建态交一份空白智能体（`blankAgent()`，不发任何请求），只 gate 掉"对已存在实体才有意义"的东西（记忆格置灰、独有技能锁定、目录一节置灰、设为默认/复制/删除不出现）；原先只在新建页有的文案（placeholder、技能框空态、CLI「没核对过」等）也补齐到同一份，于是 6 个旧词条变成死词条、被仓库判据逮到删掉。两个入口都加了 `{#key}` 重挂（同一组件复用实例会把上一条草稿带进新建表单）。`check` 2205 全绿、`probe:layout` 609 全绿，并新增一条结构判据防"再悄悄拆回两个文件" | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D249** |
| **编排可改名 + 创建对话换栏头（D250）**（2026-11，✅ 已完成） | 上一轮列的两处遗留，你一句「修」。① **编排建成后改不了名**：「名字」输入框原来只在新建态渲染，而 `formName` 与 `save()` 一直带着它——数据在、界面没有输入点（死接口）。现在编辑态也有这一格（探针补「有名字格 + 格里有值」）。② **聊天"创建对话"的栏头**：从旧类名 `.pane-head` 换成 ④ 新建视图的 `.detail-head`（标题在左、主操作在右侧动作列），顺带补一颗**取消**——`head` snippet 接管栏头后 `MainArea` 的窄屏返回按钮不渲染，窄屏进起草态原先没有出口。探针改认钩子 `[data-chat-create]`，新增 `chat.draftHead` 五项。另外加固了一条判据：等"任意 `.detail-actions`"会在切页那一瞬间抢到别的页的栏头 ⇒ 改成等各页自己的锚点。`check` 2206 全绿、`probe:layout` 610 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D250** |
| **新建 / 编辑整族对齐（D251）**（2026-11，✅ 已完成） | 你一句「全面按智能体的方式修正一遍」。按八条规矩逐族对照后补了四处：**编排**动作补「取消」、排成 §2.6（保存 → 运行 → 取消 → 删除）、保存按改动置灰；**定时任务**编辑表单补「删除」、保存同样按改动置灰、从表单里删掉后表单自动收起；**聊天**「改名保存」没改动时置灰（原来点了什么都不发生）。探针新增/加固三条：`workflows.selectShows`（有取消 + 保存初始置灰）、`schedules.editFormActions`（编辑态有删除、新建态没有）、`chat.renameSaveGated`。顺带把一个踩了两次的坑写进 `ui-style.md`：**legacy 反应式只认语句里静态出现的变量名**，字段读在函数体里 ⇒ 那句 `$:` 只在初始化算一次（保存永远灰）——处置是把依赖当参数传进纯函数。`check` 2206 全绿、`probe:layout` 612 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D251**；规矩表在 [`./design/ui-style.md`](./design/ui-style.md) §2.4.2 |
| **「目录」搬进卡片里（D252）**（2026-11，✅ 已完成） | 你说「那个『目录』独独的在框外面，放框里面、框的最下面、用一个横线隔开上面的内容，另外注意字体」。现在它是卡片里的**最后一格**：整行宽 + `border-top`（与「记忆」那一格同一套长相），标题走 `cell-label` 那一档字体（`--fs-sm` / `--text-faint`），不再借列表分组头那套 600 字重 + hover 底色。顺带把 `.cell-label` 挪进 `app.css`（子组件渲染时 scoped 样式打不进去），并把 `dir-head` 加进"结构性控件"白名单。探针补四条事实（在卡片里 / 整行宽 / 上面有横线 / 标签 13px），新建页格子数 6 → 7。`check` 2206 全绿、`probe:layout` 612 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D252**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.4.2 |
| **「目录」铺到编排 / 定时任务 / 技能（D253）**（2026-11，✅ 已完成） | 你说「把其他几个入口都加上」。凡"住在一个目录里"的实体都补上了同一个 `DirSection`：**编排**（`workflow.json` + `agents/`）、**定时任务**（`schedule.json` + `task.md` + 记录）、**技能**（`SKILL.md` 与材料，提炼的在 `skills-mine/`、安装的在 `skills/`）。后端补两个 scope：`schedule:<id>`，以及**按技能 `source` 解析**的 `skill:<名字>`（故意不"哪个根存在用哪个"——两个根可能同名，猜会带你改错技能）。新建态一律置灰（与智能体同一条规矩）。探针不只量"按钮在"：**点开必须真的列出文件**（编排 2 条、技能有文件、定时任务有文件）。`check` 2206 全绿、`probe:layout` 613 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D253** |
| **修：目录里打开文件看到的是 JSON 信封（D254）**（2026-11，✅ 已完成） | 你报「instructions.md 不是真 md 而是 json」，贴出来的正是 `{"text":…,"bytes":204}`。**磁盘没问题**（13 个 instructions.md 全是 markdown），根因是 D245 那条 `GET /api/fs/<scope>/file` 把 `{text,bytes}` 信封当正文发了出去，而查看器是按 UTF-8 解码**原始字节**的——于是每个文件打开都显示成信封。现在改成与工作目录那条老路由同一契约（`content-type` 按后缀 + 原始字节 + nosniff/CSP 头）。新增 daemon 判据：正文逐字等于磁盘那份、不含 `"bytes"`、安全头还在、PUT 后读得回、坏 scope 400 / 不存在 404；探针也补了"点开目录里的文件，查看器里有正文且不是信封"。`check` 2207 全绿、`probe` 613 全绿。**要重启 daemon 才生效**（daemon 代码） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D254** |
| **编排生成重做：存储形状 + 资料包 + 点一下入库（D255）**（2026-11，✅ 已完成） | 你三句话重定了这件事：产物**直接写成存储的形状**（`workflow-draft/<编排名>/`：`workflow.json` + `main.js` + `agents/<名字>/`，含各自的技能）、**不用看库里已有的人**（生成者自己造内建智能体，名字可中文、最多 8 人软上限、不挂外围技能）、**写法以资料形式动态输入工作目录**（`docs/material/orchestration/` 唯一手写源 → `catalog/material/` 同步产物 → 每次对话前覆盖写进 `<工作目录>/material/`，人跟 LLM 看的是同一份）。入库按你的要求：点「收进编排库」**直接保存**并跳到编排编辑页；**同名先问覆盖**（确认框写明"代码与 N 个内建智能体整份替换"）。旧的一套（草稿 md + 可改面板 + `workflow-draft`/`workflow-commit` 两条接口 + D143 那份平台技能）全部删掉/退役。判据：4 个 daemon 测试文件 15 条（含端到端：资料落盘 → 候选 → 入库 → 409 → 覆盖 → 非生成者 400）+ material 同步与「例子都能编译」2 条 + 探针两条（真实跑一轮生成者 → 卡片 → 收进库 → 落到编辑页 → 同名问一次 → 取消不多一条）。`check` 2197 全绿、`probe:layout` 612 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D255**；设计 [`./design/workflow-auto-gen.md`](./design/workflow-auto-gen.md)；资料 [`./material/README.md`](./material/README.md) |
| **智能体生成者对齐同一张图纸（D256）**（2026-11，✅ 已完成） | 承接 D255 的「生成类功能同一张图纸」，这一版把**智能体**接上：生成者不再写"岗位卡 md"，而是把候选写成**存储的形状**（`agent-draft/<岗位名>/{agent.json, instructions.md, skills/<技能名>/SKILL.md}`）；聊天里一张候选卡片（岗位名 / 配套技能 / 指令字数 / 哪条不对），点「生成智能体」**直接落库**（建智能体 + 配套技能落成它的**独有技能**）并跳到智能体编辑页；**同名不覆盖**（409 说清"改名或先删旧的"——覆盖一条已有智能体会连带它的记忆/技能一起换掉）。资料包也补齐了：`docs/material/agent/{shape,norms,examples}` 与 `docs/material/skill/{format,checklist}` 都是真内容（不再是骨架）。旧的岗位卡 md 那一套（`parseAgentDraft` / `agent-draft.md` / 两条路由 / `AgentMakerConfirm` 面板）全部删掉。判据：新增 agent-candidate 4 条 + 端到端 1 条、material 两包必需文件、探针三条（卡片在 / 生成可点 / 生成后落到编辑页且独有技能在）。`check` 2187 全绿、`probe:layout` 612 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D256**；资料 [`./material/agent/README.md`](./material/agent/README.md) |
| **技能起草者接上资料包（D257）**（2026-11，✅ 已完成） | 承接 D255/D256：**写法知识不进提示词、每次以资料形式落进工作目录**。沉淀这条路特殊——起草 run 的 `material/` 里已经有素材（`00-README.md` + 轮次记录），所以资料包并排落在 `material/skill/`：`format.md`（SKILL.md 形状）+ `checklist.md`（入库体检项）+ 一份可照抄的例子。起草者身份加一句"动笔前先读它"，旧默认逐字进 HISTORY（否则老工作区升不到新版）。判据：`seedDrafterMaterial` 落盘且不覆盖素材索引、探针 `crystal.draftingMaterialPack`（真起草 run 的工作目录里 `material/skill` 五份都在）。`check` 2188 全绿、`probe:layout` 613 全绿。**剩下一半**（技能产物改成 `skill-draft/<名字>/` 存储形状、确认后跳技能页）按同一图纸后续接 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D257**；资料 [`./material/skill/README.md`](./material/skill/README.md) |
| **修：智能体页「N 个技能」数错了（D335）**（2026-11，✅ 已实施） | 你报「技能生成者有 BUG，提示 2 个技能，怀疑之前第 3 方的 skill 还没有删除」。查实那两条 vendor 记录**早在 D288 就删了**，但**删记录时没人摘引用** ⇒ 技能生成者的 `skillIds` 里留着两个指向空气的 id：列表写着「2 个技能」、点开一条都勾不着，而它真正的三条（distilly / skill-creator / grilling）是独有技能、不走 `skillIds`。两半都修：① `pruneDanglingSkillRefs` 在启动时摘掉所有「库里没有的 id」（agent + 对话，幂等；判据是当前事实而不是「这一轮退役了谁」，否则老机器永远修不到）；② 列表与详情都改报 `skillCount` = 库里还在的引用 + 独有技能，并给存储端口补了一个**只要名字**的 `listExclusiveSkillNames`（数数不该读 73 个文件）。判据：daemon 两条 + 探针一条（列表的数字 = 详情里勾着的共享 + 独有栏）。 |
| **技能生成者补上「先问清楚」+ 两份参考分工（D334）**（2026-11，✅ 已实施） | 你说「技能生成者还缺了一个 grilling，另外需要些说明，沉淀的时候用 distilly，新生成用 skill-creator」。查实是 D291 的漏：那次把「怎么问」整套交给随包技能 `grilling`，只改了两个生成者，**造技能这条最常用的路漏了**——它仍然上来就写文件。身份里那句「注入的技能可以当参考」也没说两份**各自管什么**。三处同时落：起草者的随包技能补上 `grilling`（`distilly + skill-creator + grilling`）、身份换成「先问清楚再动笔」+「沉淀一条听 `distilly`、新造一条听 `skill-creator`」（597 字，旧版冻结进 `DRAFTER_INSTRUCTIONS_PRE_D334` 让老工作区自愈）、`docs/material/skill/README.md` 加两节写同一件事。判据把三件事钉在一起（挂了 + 身份指了路 + 资料写了分工），变异验证过。 |
| **「沉淀」整条退场（D333）**（2026-11，✅ 已实施） | 你问「我想去掉 沉淀那个功能， 直接用我新生成的『生成技能』流程替代」，并答使用情况「基本不用」、拍板**直接删**。删掉的：`CrystallizeView.svelte` + 8 个组件 + 两个 lib（5215 行）、15 条 `/api/crystallize/*`、三个 `crystallize*.ts`（34 / 42 / 38 KB）与三份测试（含 156 KB 的 e2e）、`draft-chain.ts`、平台动作 `action:skill-draft`、侧栏那一项、两种地址、两颗「沉淀技能」入口、440 行词条、139 条 `crystal.*` 判据。**留下的**：`skills-mine` + git、`skill-draft.ts` 的读树/名字规则、`resolvePayloadEntry`、协议里那三个**只读兼容**字段。造技能现在只有一条路：技能页「AI 生成…」→ 聊天 → 「收进技能库」 | 决策 [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D333**；[`./design/chains.md`](./design/chains.md) 链 3 |
| **行为链地图（D332）**（2026-11，✅ 已实施） | 你要求"把这些流程链总结到文档中"。新增 [`./design/chains.md`](./design/chains.md)：同族**三条**链一张表（入口 / 候选落在哪 / 预检 / 人按下的那一下 / 入库关 / 落地后界面；⚠️ D333 起「沉淀」那条退场）、三条相邻但不同族（记忆整理 / 跑 run / 引用素材）、**只有一个出处**的十来个环节、三条链里**故意**不一样的地方、**加一条新链必须动的八处**、每条链的判据在哪（附一条教训：判据条数 ≠ 覆盖率） | [`./design/chains.md`](./design/chains.md)；决策 [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D332** |
| **补一条"确定错 ⇒ 置灰"的判据（D331）**（2026-11，✅ 已实施） | 我先说了错话（"记忆整理只有 1 条判据、安装 0 条"——那是拿 key 条数当覆盖率，其实那一条端到端量了整条链、安装有十来个）。真空着的是：三张候选卡片在**有确定错**时的界面（D214 置灰而不是拿掉），而夹具里的候选一直全对。做法：假 CLI 多写一条唯一错在目录名的候选，取卡改成按目录名定位，新增 `chat.skCandidateBlocked` 量"两张卡都在 / 标题写还收不了 / 按钮置灰 / 原因在 title 上"。`probe` 636 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D331** |
| **三处一次性意图收成一个（D330）**（2026-11，✅ 已实施） | "落页并定位那一条"这件事从前三份写（编排页返回 / 智能体页选中 / 技能页展开），每份都是"写了再读一次就清"——漏一句清就变成持久设置，而且没有测试会发现。现在一处实现（`lib/focus-intent.ts`）+ 4 条判据；另一页来读时不清（否则它的定位静默丢）。`check` 2334 绿、`probe` 635 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D330** |
| **技能候选的两条预检路径收成一份（D329）**（2026-11，✅ 已实施） | 你问「类似有哪几个重要行为链」，然后选了「统一技能候选的两条预检路径」。收拾的是 D325 那次矛盾的发源地：沉淀的产物预检与聊天里的候选预检各自读一遍同一种目录树、各拆一遍 frontmatter、各判一遍名字，而且已经漂了（BOM/前导空行、二进制判据、kebab 正则各写一份）。现在读树 / 拆 / "哪里不对"清单 / 名字规则各一份（`skill-draft.ts` + `@agentdeck/skill-source`），**轻重仍归各流**（沉淀要发布入库所以全拦；聊天候选只提示）——那条差用测试钉住。`check` 2330 绿、`probe` 635 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D329** |
| **三张候选卡片收成一份（D328）**（2026-11，✅ 已实施） | 你问「这个生成的流程是通用化代码吗」。答案是**不是**：后端三份实现（形状确实不同，不该合），前端是"同一张图纸抄了三遍"——三张卡片的 `<style>` 逐字相同（其中一张的注释还写着"逐字相同，改动时一起改"），三个 `adopt()` 只有 URL / 类型 / 同名策略不同。你拍板按 1+2 做：样式收进 `app.css` 的 `.cand-*` 族（三个组件删掉 `<style>`，加一条同形的护栏测试）、结构收进 `CandidateCard.svelte`（三类候选共用一份壳）、发请求与认失败那段收进 `lib/adopt.ts`（三种同名策略留在调用方，所以不会长出 `switch`），顺手把三种同形的 problems 类型合成一份。后端故意不动。判据口径不变：`check` 2319 绿、`probe` 635 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D328** |
| **「收进」动作统一回到候选卡片里（D327）**（2026-11，✅ 已实施） | 你问「我怎么没看到『生成智能体』这个按钮」。查下去是三处同族功能长了两副样子：智能体那颗一直在卡片里（D256），编排那颗 D260 搬去了对话顶栏，技能那颗 D324 又照 D260 放在顶栏。你拍板「都改成卡片，不再在对话顶栏」：两个 `adopt` 函数连同它们的状态整段搬进各自那张卡片（成功后由页面回调决定跳哪一页），对话头那两颗与两条只为"顶栏那颗为什么置灰"而生的词条一并退场。这一条覆盖 D260 的位置决定。探针 3 处跟着改；`check` 2311 绿、`probe` 635 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D327** |
| **智能体页补上「AI 生成…」入口（D326）**（2026-11，✅ 已实施） | 你说「现在新增智能体没有类似的逻辑」。查下去是**入口缺一颗**而不是缺链：聊天里造智能体的整条链（候选卡片 → 「生成智能体」→ 入库 → 跳回这一页并选中）早在 D256 就在了，只是这一页只有「新建智能体」（手填）一条路，而编排页与技能页各有一颗「AI 生成…」。现在三个生成者各有一颗同款入口（同一位置：设置之后、刷新之前）。判据 +1 探针（三页都有 + 点了真落到聊天页起草态、预选智能体生成者）；`check` 2311 绿、`probe` 635 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D326** |
| **技能生成者也能在聊天里造技能（D324）**（2026-11，✅ 已实施） | 你说「仿照编排生成者在聊天界面生成编排的过程，来实现技能生成者和相关流程」。照那张图纸整条搬：技能页「AI 生成…」把人和**内置技能生成者**送进聊天页（它多了 `chat` 接入点、聊天里发 skill 那包资料），它把候选写成技能库的形状（`skills-draft/<技能名>/SKILL.md` + 支持文件），平台预检（只拦确定错：没正文 / 名字不合 kebab），人点对话头那颗「收进技能库」才入库，入过机械定检，然后**跳技能页并展开那一行**。同名分两种：库里是装的（remote/local）⇒ 不覆盖外部内容、请换名字；是你自己提炼的 ⇒ 问一句、原地替换（换内容不换身份）。顺带修掉两处真缺陷：定检与规范矛盾（D325）、动作排多一颗按钮把改名输入框挤折行。判据 +2 探针；`check` 2311 绿、`probe` 634 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D324** |
| **定检不再要求那两节固定小标题（D325）**（2026-11，✅ 已实施） | 做 D324 撞出来的：写给生成者的规范（`docs/material/skill/format.md`）明说「不再要求 `## When to Use` / `## Procedure`」，而定检仍把缺它们算**不通过** ⇒ **照规范写的技能会在入库时被拒**，人按规范改却还是收不了。改定检（规范是 D259 定稿、生成者真读的那份）：两节降成"只记事实"，frontmatter 的 name/description、脚本语法、引用文件在不在仍然拦。 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D325** |
| **勾选框的规矩漏到了全站（D323）**（2026-11，✅ 已实施） | 你说「每个 item 为什么那么高」。根因不在页面间距：`app.css` 那条给**单行文本框**的 `input { width: 100%; height: var(--ctl-h); padding: 0 12px; border: 1px }` 也命中了勾选框（实测 562px 宽 / 28px 高），行就变得又高又空。修在控件定义那一处（`input[type=checkbox]` 交回原生渲染），顺带修好智能体表单与语音设置里的同款；页面侧排掉全局 `label` 的下外边距、竖向距收到 4px ⇒ 行高 55→**31px**。判据 +1。`check` 2302 绿、`probe` 632 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D323** |
| **引用对话的列表里什么都看不见（D322）**（2026-11，✅ 已实施） | 你说「列表的的名字都没有出来」。探针绿是因为它只量了"行在不在"。量下去是两个根因：勾选框被全局 `input { width: 100% }` 撑到 562px，把名字挤成 0px；以及 `{#if selOf(c.id)…}` 这种**模板里调函数**的写法依赖不被编译器认，勾上之后轮次列表永远不出现（状态变了、按钮也亮了，就是没画）。改成读派生变量 + 勾选框按原生大小；判据升级成"逐行量文字宽度""勾了之后轮次真的画出来"。`check` 2302 绿、`probe` 631 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D322** |
| **引用对话回到「对话级」+ 素材分两层（D336）**（2026-11，✅ 已实施） | 你问：「选择对话的时候，不需要那么细，还要挑选轮次；当前的输入 material 被拆分成各个轮次，是否是最好的方式」。**两个问题同一个根因**：这个形状照抄自沉淀那条链（沉淀的读者要逐轮证据，聊天引用的读者要结论与上下文）。真机上量到一轮素材 13 KB–100 KB、其中 **94% 是工具噪音**；4 轮对话 177 KB，摘出"原话 + 回答"只要 24 KB。改法：勾一段对话 = 整段（范围选整段 / 最近 10 轮 / 只带原话，界面只发 `{conversationId, mode}`）；素材改成 `quoted/<名字>.md` **可读版**（原话 + 回答，工具记录折成一行）+ `quoted/<名字>/raw/` **原始记录**；可读版有 6 万字符上限（超了从最早那轮起省略并写明，raw 不截断）；挑候选时一行带 `digest`（第一句 → 最后一句）。 |
| **引用对话的界面修了六处（D321）**（2026-11，✅ 已实施） | 你说「"引用其他对话"界面有问题，请检查」。机械环节探针早就绿了，问题在行为边角：出处点不回去（补成可点、源对话删了写「已删除」）、挂件跟着切对话走（改成随对话复位）、候选用的是被搜索过滤的那份（改用全部对话）、空对话也列（只留有轮次的）、副标题是一整句技术解释（缩成一句）、重开弹窗看不到已挂上的轮次（打开时一并读）。判据 +3 探针（先把左栏搜索打上字再量候选，否则两种实现量不出差别）；反向验证两条当场红。顺带重启 4517 的 daemon。`check` 2302 绿、`probe` 629 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D321** |
| **聊天里能引用别的对话（D320）**（2026-11，✅ 已实施） | 你说的方向：「先回过头来看『沉淀』……在聊天页增加一个加载其他聊天内容的操作」。走**素材**这条路：出处结构化记进 `ChatTurn.quotedTurns`（对话 id + 标题快照 + 轮次），正文落成 `material/quoted/<标题-短id>/<轮次>.md`（每份头里写出处 + "这不是你在这个对话里说过的"），第一句话只多一行指针（**没引用时逐字不动**），沉淀素材按引用记录从库里重读。界面：对话头工具条「引用对话」→ 居中弹窗（列别的对话、默认全选、可逐个取消）→ 那一轮上方一块「这一轮引用了」。判据 +15 单测 +7 探针，`check` 2302 绿、`probe` 626 绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D320**；文件：[`../apps/daemon/src/quoted-material.ts`](../apps/daemon/src/quoted-material.ts) |
| **新建编排的模板里有个会放行坏稿的判定函数（D319）**（2026-11，✅ 已实施） | 五条模板审计：`review-rework` 的判定函数 `意见.includes('不通过')` 对**数组**输入（把关员分几段输出）恒判 pass ⇒ 坏稿放行；另外把关者没写 `{resume:false}`、五条都没把交付物落成文件、都没处理失败。判定函数换成 `api.md` §3.2 那一整段，把关者 `resume:false`，各补"落成文件 + 失败分支"。判据 +4（含"每条模板真的跑得完"，假 hooks）。反向验证四条都红。`check` 2287 绿、`probe` 619 绿。 |
| **「把关者不 resume」没传给生成者（D318）**（2026-11，✅ 已实施） | 引擎里执行者与把关者**都在**续会话（`loop()` 调两人都不带 `independent`），材料里一句没说。按你选的方案**只改材料**：`api.md` §4/§3.2、`changelog` v5、`principles` 原则 5 + 自检、两份例子都改成"执行者续 / 把关者 `{ resume: false }`"并写清为什么；`docs/reference` 记下约定与"将来要引擎保证怎么改"。`check` 2283 绿。边界：生成者可能忘、已入库编排不会变。 |
| **工作目录那一栏不会自己更新（D317）**（2026-11，✅ 已实施） | 你问"编排任务的工作目录的刷新机制是什么，运行完毕没有刷新"。查实那一栏只认 `reloadKey`（= `activeRunId`），run id 跑完不变 ⇒ 停在打开那一刻。沿用聊天页已有的写法：任务页与编排运行画面各加"跑完自动重取 + 栏头「刷新」"，新加全局 `.col-head` 栏目头。判据：`runJustFinished` 单测 + 探针两条（点按钮真的多一次请求 / 终态跃迁后自动多一次）。反向验证都红。`check` 2283 绿、`probe` 619 绿。 |
| **「待你确认」看不到按钮（D316）**（2026-11，✅ 已实施） | 你报的那条卡住的运行：`rounds[0].gate` 是引擎在**人确认完了之后**才补的，而 gate 就是阻塞等人 ⇒ 等的这段时间那一格是 `null`，界面这一轮没有子卡片，GateCard（意见框 + 确认/打回）根本没画。引擎改成"一开始等就记进这一轮"；界面再加兜底（`waiting-human` + 步骤自己的 `gateText` 也算），**旧记录不用重跑就显示**。判据：engine 在**等到一半**时读数据、cards 四个方向、探针新增 `tasks.wfRunGateCard`（这一屏以前从没量过 gate 卡，所以漏到你手上）。反向验证两处都红。`check` 2282 绿（+2）、`probe` 617 绿（+1）。 |
| **卡片徽标与步骤 kind 对不上（D315）**（2026-11，✅ 已实施） | 你报的单次执行卡片写「流水线」：引擎把 `await 甲.run(...)` 登记成 `kind:'flow'`，徽标就读成「流水线」，与标签「执行 · 甲」打架，也分不出多人接力。现在单次执行记 `'agent'`、徽标「执行者」；旧记录按标签前缀 `执行 · ` 归一（`engine.test.ts` 钉格式，漂了就退回「流水线」不骗人）。顺带修第二处：loop 标签带上把关者（`把关循环 · 撰稿员 ⇄ 审校员` / `⇄ 等人确认`），同一条编排的两道把关不再一字不差——**老运行的标签仍是原样**，要看到得重跑。判据：engine +1、cards +1、探针 `tasks.wfRunKindBadge`（夹具里故意放旧数据形状）。`check` 2280 绿，`probe` 616 绿。 |
| **自写高亮的代价与 oracle（D314）**（2026-11，✅ 已实施） | 你问"为什么要自己写，没有现成的库吗"。事实先纠正：`highlight.js` 本来就在仓库里（文件查看器在用，按需动态导入）。不拿它替代运行时的实测理由：同一份 88 行编排它 **12.7ms** / 自写 **0.25ms**（叠层编辑器每次按键都重画），且它把 `agent`/`loop` 当普通函数名、六原语的强调色没了。但自写的缺陷模式是"还有下一个边角"（D313 就是），所以把 hljs 请进**测试**当 oracle：同段代码两边跑，按**字符区间**比——正则两个方向都对上、字符串/注释/数字要求包含；语料 9 段真机形状 + 材料五份 examples。装上就抓到真漏（`0.5e3`、`0x1f` 被切开），顺手补全数字口径。反向验证两处都红。`check` 2278 绿（+1），probe 仍 615。 |
| **编排代码高亮的反引号坑（D313）**（2026-11，✅ 已实施） | 你贴的 "高亮异常，发生在 '`' 之后"：`replace(/[*_`]/g, '')` 里字符类中的反引号被自写的极简高亮器当成**模板串开头**，一路找到十几行后另一个反引号才收尾 ⇒ 中间全画成字符串色。原有判据只钉"逐字相同"，字符没丢、只错颜色，所以一直绿。改法：加"`/` 是正则还是除号"的判据 + 扫正则（`\\` 跳格、`[...]` 里 `/` 是普通字符、行尾没闭合就退回标点），新增 `tok-regex`。判据两条（你真机那段代码里 `/[*_`]/g` 整段是正则、且任何 `tok-string` 里不许出现后面的 `末次`/`return`；另一侧 `total / 2` 不判正则、`= /x/` 判正则、`/a\\/b/gi` 整段一个 token），反向验证停用分支即红；另用你真编排文件量了一遍（最长字符串 token 69 字符且不跨行、4 处正则、逐字相同）。`check` 2277 绿（+2），`probe` 615 全绿。 |
| **「明明通过了还一直判不通过」（D312）**（2026-11，✅ 已实施） | 你贴的 run：三轮审校，把关员第三轮明明写「结论：**通过**」，编排仍判 fail、超轮走了失败分支。定位到唯一说了算的地方——**判定函数是编排代码自己的一段**（`loop` 把把关员整段正文喂给它，回什么就是结论），它写的是 `/结论[：:]\s*(通过)/`，而把关员写的是 `结论：**通过**`（粗体星号夹在冒号和结论之间，`\s*` 吃不下）⇒ 一个都不命中。**`loop` 一行没改**：它严格照判定函数走。资料当时教的 `/通过\|没问题/` 是反方向的错（`"不通过"` 里也有 `"通过"` ⇒ 把没过判成过）。按你选的 C：只动资料 + 一条判据——`api.md` §3.2 换成可照抄的稳版（抹格式 / 先认否决词 / 取最后一处结论 / 没结论按不通过并说明），§4 加坑 7，原则 5 补一段，两个 examples 跟上；判据在**那段文字本人**上跑四段真实样本（`结论：**通过**`⇒pass 等），反向验证删掉抹格式那行立刻红。`check` 2275 绿（+1），`probe` 仍 615。**没做**：采纳检查那两条静态启发式、以及改你库里那条编排（改产物要你点头）。 |
| **编排生成者为什么从没用过 `parallel`（D311）**（2026-11，✅ 已实施） | 你贴的那条聊天里，十几家机构本该各查一遍，而生成的编排没用并行、还把 `=== 'fail'` 写成了样板。三处原因都不是"缺原语"：**`parallel` 的 `concurrency` 一直是死参数**（收了从没用过）、**资料没有"多源就展开"这一课**（库里四条编排 `parallel` 用了 0 次、`loop` 4/4）、**采纳时不看这两类毛病**。这轮：① 限流做成真的（新增 `runWithLimit`，0 = 不限、结果按输入顺序），并堵掉被限流变成**必然**的老坑——`agent()` 句柄的 `lastRunId` 是闭包状态，N×1 扇出分波后第二波会 resume 第一波的会话（新增 `RunContext.independent`，扇出分支不读也不写共享锚点）；② 资料补「原则 3.5｜多处来源就展开成并行分支」+ `api.md` 例子 + `examples/多源并行.js`（自检六问→七问），生成者身份加一句，旧身份逐字进 HISTORY；顺手发现五份 examples 里四份自己就靠顶层 `return` 交付（与原则 2 打架），全改成"落到某一步"；③ 采纳时 warn「失败分支里没有任何一步」。判据：引擎 2 条（峰值 ≤ 2 且五支都不带 `resumeFromRunId`）、候选 1 条（四方向）、资料 1 条（原则清单钉住）；**反向验证三处**。`check` 2274 绿（+3），`probe` 仍 615（没动界面）。 |
| **把关循环没过要看得见（D310）**（2026-11，✅ 已实施） | 你问："有没有机会卡片上显示 FAIL，让我知道 FAIL 后走到了这个流程来？或许可以用某个 switch 的原语来表达"。`loop` 本来就知道判定（超轮时 `result: 'fail'`），但**那一刻它把这一步标成 `done`**（关关完了、编排接着走失败分支），而 `WorkflowStep` 里没有字段记判定 ⇒ 运行画面上"两轮没过"和"两轮过了"的卡片一模一样。做法：`WorkflowStep.verdict`（`'pass' \| 'fail'`，只有 `loop` 写，老数据没有就不画）+ 卡片头上一个「未通过」角标（贴状态徽标放，且**同一张卡状态仍是「完成」**——两件事分开说）。落盘与接口不用动（整条 run 整体写、原样发）。**没加 `switch`**：缺的是可见性不是表达力，`parallel` 早就在库里而四条编排一次没用过（新原语大概率同样被跳过），而契约 v6 + 枚举加值的成本差一个量级。判据：引擎 2 条断言 + 卡片树 3 档 + 探针 1 条（终态夹具 run，量"角标在/字对/状态仍完成/接口真是 fail"）。`check` 2271 绿（+1），`probe` **615**（+1）。 |
| **没有渲染可言的格式不画切换器（D309）**（2026-11，✅ 已实施） | D308 之后 `.toml` / `.bat` / `.svelte` 这些新认出来的文本显示成**纯文本**（`text`，没有着色），于是标题栏上挂着【渲染｜原文】——而 `text` 这一档两面的字**逐字相同**（没着色就没行号、没重排），切了等于没切。使用者："把没有支持渲染的格式上面的渲染模式选项去掉"。做法：`showsFaceSwitch(kind)`（text 之外的、两面都真有的才画）；同时 `defaultFace('text')` 改成 `raw`——**编辑框只在原文面**，切换器不画还默认落在渲染面的话纯文本就再也改不了（删界面元素 ≠ 删功能）。`code` 保留切换器（行号 + 着色是真差别）。判据：单测 2 条 + 探针 1 条（真浏览器量"没按钮 + 落在原文面 + 字对"三件事）。`check` 2270 绿（+2），`probe` **614**（+1）。 |
| **「这不是文本」判错了（D308）**（2026-11，✅ 已实施） | 使用者报的提示是「这不是文本（application/octet-stream）」。根因：服务端只查一张**很小的扩展名表**，认不出就一律回 octet-stream（**一个字节都不读**），界面把这句话当成"服务端的明确表态"⇒ 只给十六进制、连编辑框都没有；而那份**内容嗅探**（判 NUL 字节）只在"已经判成文本"的文件上跑，救不到这条路。量过：**49 个常见文件名里 43 个**落到 octet-stream，包括 `.toml` / `.rs` / `.css` / `Makefile` / `.env` / `LICENSE` 这些纯文本。改法（使用者拍板 B）：补全白名单（60 多个文本后缀 + 无扩展名文件名 + 明确二进制后缀），**认不出就读前 512 字节**——有 NUL 才是二进制。界面一行没动。`check` 2268 绿（+2）。 |
| **D56 那两节不接回来（D307，决定"不做"）** | D306 之后我问了 D56 同时撤掉的另外两节（插件清单 / 公共技能目录）要不要一起接回界面，使用者回**「不需要」**。记下来是**防止它被当成待办**：`architecture.md` §11.1 里 `/api/me` 那行写着"界面上没有展示的地方"（事实陈述），而"界面缺一块"读起来天生像欠账——这里明确这是**决定**，不是欠账。 |
| **把「关掉上报」的入口装回界面（D306）**（2026-11，✅ 已实施） | D56（2026-10）撤设置抽屉那几节时，把「关上报」改成"接口 `PUT /api/settings`，**界面上暂无入口**"——诚实但**等于无路可走**（只能手写 curl，token 还得自己挖）。使用者拍板装回来：设置页「远端能力」卡里、**登录后**出现两档选择器（`.theme-picker`，同页同一控件族）。写法上最要紧的一条：**写完必须回读**（`writeReportingEnabled` 返回远端答的值，而不是"我发出去的值"），否则会显示"已关"而远端仍然开着。判据四条（回读语义 / 远端须存布尔 / **界面与文档必须说同一句话** / 未登录时不许出现）；本机真跑一次端到端（真 Chrome + 一次性 remote 与 daemon，两个方向都量过）。`check` 2266 绿（+4），`probe` **613**（+1）。 |
| **把 `design.md` 的"过期现状"标成历史（D305）**（2026-11，✅ 已实施） | `docs/design/design.md` 是按时间累积的决策记录，D122–D129 退场后**没人回头标**。最贵的一处是 §14.1 那张标题写着「**在位**的爆炸半径控制」的表：三条里**两条早已零实现**（"任务级配置覆盖"、"动作白名单 + dry-run + 幂等"）——把安全感写成了假的。做法：只改"读起来像现状"的两类（表 + 索引），时间线里的历史叙述一字未动。§7/§10/§11 各加 ⛔ 说明；§14.1 三行逐条标注；§15 里程碑状态列改成"当时已实现 + 哪半退场"；§15.1 目录树**删掉、改为指向 `architecture.md` §2.1**（消灭第二份真相）；§16 R1/R5 标退场。顺带修两处指针（文首警告指向的 `agent-groups.md` 自身已过期；`architecture.md` §2.1 那棵树也漂了，一并改到实情）。**明确没做**"路径必须存在"的判据——design.md 的历史叙述本来就该提到已删文件。 |
| **给 NFR-T-01 装上机器护栏（D304）**（2026-11，✅ 已实施） | 「测试里绝不调用真实 CLI」原来只靠自觉——**失效时没人报警**。这轮装上闸：测试进程里适配器要跑真 CLI 就当场抛错（`packages/agent-core/src/real-cli-guard.ts`，给了 `executablePath` 一律放行）。**装上第一件事就是抓漏，抓到 6 处**：`/api/identity` 一直在**真的探测**其它 runtime，五份用例每份都打到它 ⇒ 一直在悄悄跑使用者的 `codex --version`。修法：夹具 daemon 不探测其它 runtime（如实报不可用），要断言就显式注入 `DaemonOptions.backends`。一处取点修正：闸从"去 PATH 查找"移到"真的要跑"那两处（否则误伤 `generic` 那条"探测不到就说不可用"的正向用例）。判据四条（含两条反向：真实 daemon 不拦、给了路径放行）。`check` 2262 绿（+7）。 |
| **补上安全边界清单 `docs/reference/security.md`（D303）**（2026-11，✅ 已实施） | 「待产出」表里最后一份。按使用者口径写成「边界清单 + 风险披露」，不抄叙述：**14 条防线**逐条写清"挡住什么 / 挡不住什么"，**7 条"不是防线"**（回环绑定不是鉴权、hook 不是沙箱、`--sandbox` 不是边界、任务边界文本不是防线…），加上风险披露（OS 用户完整权限、数据三处出网、"代码不出本机"只对工作目录成立、暴露到回环之外即远程代码执行、同源后的残余风险）与「加新功能时的三个问题 + 四条硬纪律」。顺手修掉根 README 里一条过时的安全事实：hook 早就不往工作目录注入了（分批第 76 批起写进受管配置），且 codex 没有这套 hook。判据 `tests/doc-security.test.ts` 钉四条硬事实（CSP 字面量不许有 `allow-same-origin`、`isAllowedHost` 只认回环、路径都在、三句「如实披露」不能少），正反都验过。`check` 2255 绿（+4）。**「待产出」表至此清空。** |
| **补上部署手册 `docs/reference/deployment.md`（D302）**（2026-11，✅ 已实施） | 真会把人挡住的都是 README 没回答的问题：怎么常驻（daemon 是前台进程）、五个目录删了会怎样（`db/` 是真数据、`logs/` 只为排查、`lock` 是单进程锁）、起不来先读哪一句。这轮补上：前置条件、三个进程与两个固定端口、**daemon 的 17 个旗标一张表**（含 `--sandbox` 不是安全边界、`--` 为什么被拒）、remote 的 6 个、systemd / launchd 示例（都标了 `HOME` 那件事）、升级 / 备份 / 迁移、故障速查。判据 `tests/doc-deployment.test.ts` 双向比参数表、并比两个端口——**因为 `parseArgs` 是 `strict: false`**，照文档写旧旗标会静默落在默认值上。`check` 2251 绿。**仍剩** `security.md`（要先定大纲）。 |
| **补上命令行手册 `docs/reference/cli.md`（D301）**（2026-11，✅ 已实施） | CLI 是唯一给**脚本和 agent**用的入口（靠退出码分支、靠 JSON 解析），却一直没有手册。这轮补上：15 条命令一张表（每条对到接口）、退出码 0/1/2/3 各自的意思与"1 与 3 为什么分开"、`--` 与 `-h` 两个坑、三条权限禁区。顺手修掉一个真缺陷：`USAGE` 写着 `-h`，而解析器只认 `--` 开头 ⇒ `agentdeck -h` 报「未知命令」。判据：`cli.test.ts` 加"`-h` 等价于 `--help`"与"`USAGE` 与 `COMMANDS` 命令集逐个相同"，`tests/doc-cli-commands.test.ts` 双向比手册命令表、并比退出码表与 `main.ts` 的 `EXIT`。`check` 2247 绿（+6）。**还剩** `security.md` / `deployment.md` 两份没写（要先对范围）。 |
| **两处私有卡片壳收进全局族（D299）**（2026-11，✅ 已实施） | 任务页看板方格与智能体编辑页那张卡**都叫 `.card`、值却是两套**。`app.css` 立一族两档：`.card`（页面卡片）+ `.card--tile`（看板方格档），页面只调位置。判据：`ui-style.test.ts` 新增一条"组件里不许重画 `.card`"，探针两条量**收编前后逐项相同**（先存基线再收编）。反向验证：方格改回只写 `card` ⇒ 掉进页面卡片档、底色变成按钮原生 accent（量到 `rgb(37, 96, 186)`）。`check` 2241 绿、`probe` 612 绿。 |
| **智能体页补上短 id（D298）**（2026-11，✅ 已实施） | D296 记下的那处"未做"收口：短 id 现在铺在**六处**（聊天 / 任务 / 技能 / 编排定义 / 定时任务 / 智能体）。智能体这一页**只放详情栏头的副题**（列表行那份副信息已经挤了四样：指令摘要 + 技能数 + 记忆数 + runtimeKey）；新建态没有实体，不给假的 `#`。探针 `ids.agentShortId` 三条判据，610 绿。 |
| **代码索引对齐现状 + 一条"索引不许指向不存在的文件"的机器判据（D297）**（2026-11，✅ 已实施） | 给 D296 打点时顺手量了一遍 `architecture.md`：§13 里 **15 处**路径已经不存在，全都不是写错、而是**退场之后没人回来改**（D122–D129 那批 + D295）。读者按表去 `review.ts` 会扑空，而扑空不报错。这轮把 §13 / §13.1 / §4 的现状树 / §14 的开口清单逐条对到实情；同一批死引用在代码里也清掉（`routing/kind.ts` 零调用点整份删、`errors.ts` 码表 7 → 1）；并新增 `tests/doc-code-index.test.ts` 钉住这张表（划掉的退场条目、通配、行内划掉、同目录简写四种豁免都写进注释）。它第一次跑就抓到三处，其中 `apps/daemon/src/process-tree.ts` 是个**一直就写错**的路径。`check` 2240 绿（净 0）。 |
| **短 id 铺到技能 / 编排定义 / 定时任务（D296）**（2026-11，✅ 已实施） | D289 只铺了聊天与任务（它自己记着"另外三处还没加"）。这三处是同一类"说一个东西"的对象，而其中两个**名字不可靠**：技能名可以重复（安装版与提炼版同名并存，D80 遮蔽规则）、编排定义是生成者造的、名字极易近似。落点：技能表的名字格（D266 那条"来源放名字下面"的同一个位置）、编排定义与定时任务的列表行副信息 + 详情栏头副题；全部复用同一颗 `EntityId`，没有第二份实现。判据三件事：**每一行都点得动**（不是"组件在那儿"）、显示的是**后 8 位**（前 8 位是 ULID 时间前缀、同一秒会撞）、`title` 与 `data-entity-id` 是完整 id；定时任务那条还多一条"**两处必须是同一条**"。反向验证过（删掉两处 ⇒ 恰好那两条红）。`check` 2240 绿、`probe:layout` 609 绿（606 + 3）。**没做**：智能体页还没加。 |
| **删掉 `adopt-from-skills` 这条死接口（D295）**（2026-11，✅ 已实施） | §14 另一条开口："接口活着、界面无入口"。查实三面全空（按钮 2026-10 删了、客户端函数零调用、探针/CLI/MCP 不提），而两种老形态已经不会再产生；内联那一半早由 `PATCH` 保存时并进「指令」（逐字节不变）⇒ **删掉端点、客户端函数、解析器 `review-standard.ts`、随它变零调用的 `loadAgentSkills`、以及走它的用例，使用者的能力一点没少**（动作就是"点一次保存"）。顺带修掉五处**指向不存在的按钮**的文案，最典型的是 `DELETE /api/skills/:id` 那句"它现在正拿这条 skill 当标准，去详情页点「并进」"——两句都是假话。留：`Agent.reviewStandard` 字段（冻结的兼容字段，删它的条件是"库外老数据也清空"）、`foldInOnSave`。判据：卸载被拒收成单支 + `doesNotMatch(/并进「指令」/)`；「保存时并进」那组改读字段。`check` 2240 绿、`probe:layout` 606 绿。 |
| **终态那一列只剩两份（D294）**（2026-11，✅ 已实施） | §14 里那条被点名的开口（INV-18）收口。D294 之前 `'completed'/'failed'/'cancelled'` 有**五处定义** + 四处内联写法，值一致所以从没出过错，但改协议那天没有任何机制联动；协议配的 `isTerminalRunStatus()` 更是**零引用**。现在：Web 侧全站只从 `lib/run-status.ts` 取（`isTurnTerminal` / `isRunTerminal` / `draft-live` 的私有数组全收掉，`Tasks.svelte` 三处内联改调判定），daemon 直接 import 协议那份（`server.ts` 16 处 + `crystallize.ts`），SSE `terminal` 事件的 zod 枚举改成从 `TERMINAL_RUN_STATUSES` 派生。刻意保留：状态机转移表与 `reconcile.ts` 的 **NON**_TERMINAL（语义不同，注释记着那次"复用语义不同的常量"的事故）。判据是一条**源码扫描**：三元组只许出现在三处，别处出现即红并点名；两份逐项相同；协议那个判定有真实调用点。反向验证过（新起一份 ⇒ 红；Web 多加一项 ⇒ 红）。`check` 2249 绿。 |
| **编排编辑页补上「任务输入」（D293）**（2026-11，✅ 已实施） | 承接 D292 自己记下的那一笔（"编辑页没有这一格的 UI，要手改 `workflow.json`"）。查实缺口：`input` 在协议里、在落盘里、在运行路由里都有，**只有两条写入口没读它**（`POST /api/workflows` 手拼对象、`PUT` 只认 `name`/`code`）——又一个"字段都在、没有代码路径"。现在：四档取值只留一份 `WORKFLOW_TASK_MODES`（候选预检也改成 import）；`parseWorkflowInput` 在接口侧**严格**（坏值 400 并点名给的是什么，与候选预检的"宽容 + warn"有意不同，理由写进注释）；`PUT` 用 `hasOwn` 区分"没传"与"传 `null`=清回自动"，且先落代码再校验冲突；编辑页一行两列（档位 + 说明），**回填读 `input` 而不是解析结果**（否则「自动」会被显示成推导出的 `required`，一保存就写死）；两格也进 dirty；存完重拉列表（`PUT` 不回 `taskInput`）。资料 `api.md` 写明"需要时在编辑页选，不用手改 json"。判据：`workflows.test.ts` 六条 + `e2e.test.ts` 一条（HTTP 层，因为纯函数单测看不见"没接上"）+ 探针 `workflows.taskInput`（真从界面改一遍并落到运行对话框）。`check` 2248 绿、`probe:layout` 606 绿。**没做**：定时任务那边仍是老形状。 |
| **「要不要填任务」有了判据（D292）**（2026-11，✅ 已实施） | 你问「编排生成者是否知道支持 `{{task}}`」，接着说「可能有也可能没有，可能需要加一个 json 属性来说明界面要不要让用户输入任务」。查清：**现在没有任何判据**——运行对话框一律显示「任务描述」且可留空，空着跑的话 `{{task}}` 变空串、**静默**出坏任务。定案按你选的 **auto 推导 + 可覆盖**：`workflow.json` 的 `input.task`（`auto` 缺省 = 扫代码里有没有 `{{task}}`；另有 `required` / `optional` / `none`，可带 `hint`）。界面据此显示/隐藏那一栏，必填时空着**点不动**；运行路由同样拦（400 `task_required`），判据只有一处（`resolveTaskInput`）。候选预检里 `none`+用了占位符=**错**、`required`+没用=提示。资料 `api.md` 补了一小节（含"绝大多数情况不用写"）。`check` 2241 绿、`probe:layout` 605 绿。**没做**：编排编辑页没有这一格的 UI（要手改 `workflow.json`）。 |
| **两个生成者：访谈交给 grilling（D291）**（2026-11，✅ 已实施） | 你说「我想反过来，去掉 material 的某些规则，让 grilling 有作用」。先查清访谈纪律散在哪：**身份**里（`怎么问` 那条「一次一两个问题」）+ **资料包**里（原则 0 第 3 步、README 决策规则第 3 步）。只改材料没用——身份是每轮投递的那一段。所以两边一起动：**"怎么问"整体交给 grilling**（分轮、每题带推荐答案），我们这边只留**平台事实与产物纪律**（先读 `available.md`、有合适的用/没有自己造并标「新造」、清单外的人不许引用、产物写存储形状）。两份被替换的身份逐字进 HISTORY（否则老工作区升不过来）。代价：生成流程会变长——**故意没加**"最多问两轮"这类细则（那是第二套访谈规则）。`check` 2232 绿、`probe:layout` 605 绿。 |
| **助手挂上 grilling（D290）**（2026-11，✅ 已实施） | 你问「想在几个通过聊天的内置智能体添加这个 skill」。读了原文才判断：那个链接是 `mattpocock/skills` 的 `grill-me`，而它只是**别名**（正文一行「Call the Skill tool with "grilling"」）——**我们没有 Skill 工具**，所以它在我们平台是空操作；真正有用的是同仓的 `grilling`（design tree + 分轮 frontier + ❓编号提问 + ➡️推荐答案）。许可 MIT。**只给助手挂**：两个生成者的资料包已经写死"先问清楚→列计划→等人确认"，再挂一套访谈纪律就是两套权威。顺带给 vendor 脚本补了"子目录没 LICENSE 就取仓库根那份"（上游常见形状）。`check` 2232 绿、`probe:layout` 605 绿。 |
| **聊天与任务显示短 id（D289）**（2026-11，✅ 已实施） | 你说「是否可以在每个聊天和任务显示一个 ID，后面我可以比较简单的描述给你，让你分析某个聊天」。现在聊天与任务的**列表行副信息**和**详情栏头副题**都有一个 `#XXXXXXXX`（ULID **后 8 位**——前 10 位是时间前缀、同一秒建的东西会撞；后 8 位能在磁盘上直接 grep，所以不需要映射表）。点一下**复制完整 id**、`title` 里也是完整 id，贴给我或贴进接口都不会错。编排任务那一屏的栏头也带上了。`check` 2230 绿、`probe:layout` 605 绿。**没做**：技能/编排定义/定时任务还没加（这次只点名聊天与任务）。 |
| **两份技能改成生成者的独有技能（D288）**（2026-11，✅ 已实施） | 你说「想把 distilly 和 skill-creator 复制到『技能生成者』的内置技能，不作为安装来使用，这样就存在卸载等问题」。查下来方向对，但**独有技能当时只支持 `SKILL.md` 一个文件**——直接搬会把 distilly 的 `tools/` 丢了。所以先补通道（端口/两个 store/注入都支持支持文件，读写复用库技能那一份实现），再改挂载：vendor 内容**每次启动对齐**成独有技能（不是播种一次——D272 就死在"播种不覆盖"上），`LICENSE`/`UPSTREAM.md` 一起进去，库里那两条来源 `vendor:` 的旧条目退役。**顺手删掉一整条复杂度**：`/api/draft-skills/install`、拒绝表 `declinedVendorSkills`、「装回」、`syncDrafterSkillMount`、沉淀设置页的「沉淀用技能」整节（那页只剩加速器）、14 条死 i18n 键。`check` 2226 绿、`probe:layout` 604 绿。 |
| **栏头高度统一（D287）**（2026-11，✅ 已实施） | 你说「还是不对，高度太高了，这部分没有统一？」。根因是**两层留白叠着**：嵌入形态里任务页的 `.pane-body` 自带 16/24，运行画面又在里面画了一个 16/24/12 的栏头 ⇒ 标题离顶 32px，栏头成了"嵌进去的一块"；内容网格在 D284 还被我改成页面级的 24/32，又宽一圈。现在：嵌入形态让正文容器不吃内距（内距交给运行画面自己两栏）、整页形态包进 `.pane.detail-pane`（D239 的规则会把页面留白清零）、内容内距回到 16/24。探针把 `tasks.wfRunHead` 扩成量四件"统一"的事：栏头内距 16/24/12、高 79px（标题+副题那一档）、**顶边内缩 0**、正文内距 16/24。`check` 2228 绿、`probe:layout` 604 绿。 |
| **编排任务只有一个栏头（D286）**（2026-11，✅ 已实施） | 你说「还是不对，你看上面的按钮（删除任务）都跑上面去了」。查实：编排任务嵌在任务页里时**有两个栏头**——外层是任务页的（它以为"标题由运行画面自带"所以 `title` 传空，那一格只剩两颗按钮，看着就像按钮跑上面去了），内层是运行画面的（有标题没有那两颗按钮）。改法：`MainArea` 加 `headless`（这一屏栏头由子组件画），任务页传它 → 外层整块不画；`WorkflowRunView` 加 `actions` 片段与 `backToList`（窄屏返回列表），两颗任务动作交给它，与暂停/继续/重试排在同一排。`check` 2228 绿、`probe:layout` 604 绿。**量不到的地方如实说**：嵌入形态没法在探针里量（列表是页面级 store，要刷新才看得到新造的 issue，一刷新又会换掉后面判据攥着的行元素），所以这一屏由源码判据钉，探针量的是整页形态。 |
| **运行画面的栏头改回标准骨架（D285）**（2026-11，✅ 已实施） | 你说「你看看编排任务标题栏，明确不符合设计」。那个栏头里叠了四层错：**没有 `.detail-head-main`**、`<h2>` 直接住进 `.detail-sub`（那是"第二行副题"的类，于是标题与元信息挤一行还带 `nowrap+ellipsis`）、返回按钮没进 `.head-nav` 也没 `btn--sm`、失败原因用一个**连样式都没有的**页私有类 `.wf-error`。现在与任务页/技能页/聊天页同一份骨架：第一行标题（动作在右列）、第二行 `.detail-sub`（徽标 + 失败原因走 `bad` 色）、返回进 `.head-nav`。顺带把那句"与 WorkflowRunView 一致"的假话改掉（那一页从来不一致）。护栏：`ui-headings.test.ts` 新增"栏头骨架只有一份"（三条判据），并做了反向验证；探针新增 `tasks.wfRunHead`。`check` 2227 绿、`probe:layout` 604 绿。 |
| **运行画面的卡片收进全局族（D284）**（2026-11，✅ 已实施） | 你说「突然发现这 1 页不符合 ui-style 的定义，请检查」。查出**五处**：三份组件各定义一遍 `.card` 外壳（描边还两样 `--line`/`--line-strong`）、`.card-head` 是第二套折叠头且**没有 `aria-expanded`**、`.kind` 是 `.badge--sm.badge--outline` 的私货、一堆裸值与凑内距（`gap: 8px`/`6px`、`padding: 2px`、页面内距 12/16）、骨架不属于五类中的任何一类。**根因是护栏有洞**：`ui-style.test.ts` 只盯 `.btn/.badge/.field`，`ui-headings.test.ts` 只禁退役名 `.ab-card/.set-card` ⇒ 新造一个叫 `.card` 的壳完全合法地长出来了。按你选的 **B** 落地：`app.css` 新增 `.tree-card` 族（外壳/头/正文/预览/子卡区各一份），三份组件里的样式表只剩各自内容；`.kind`→徽章档；补 `aria-expanded`；内距走 `--pad-page`。**同时补两条护栏**（`.tree-card*` 只许 app.css、组件不许新造私有卡片壳，白名单只留两处在册旧债并写明理由），并做了反向验证（临时加一条私有壳立刻红）。探针新增 `tasks.wfRunCardFamily` 一条。`check` 2226 绿、`probe:layout` 603 绿。 |
| **运行画面收成两栏：删掉左边的「步骤」列表（D283）**（2026-11，✅ 已实施） | 你说「把卡片左边的『步骤』也拿掉吧，看卡片就够了」。那一栏（步骤号 / 状态 / 原型 / 门文案）与卡片树说的是同一批信息——`ContainerCard` 卡头上本来就有状态徽标与原型标签。删掉之后主体那一栏宽出一整栏，网格从三栏收成 `1fr + 工作目录`；`workflows.stepsTitle` 一起删。探针那条判据从"三栏底边都在容器内"改成"主体能自己滚 + **左栏不存在**"（防止加回来）。`check` 2224 绿、`probe:layout` 602 绿。 |
| **编排卡片：一提交就出现 + 删掉卡里的日志（D282）**（2026-11，✅ 已实施） | 你两条："把关循环里执行者/把关者在执行时卡片不显示，跑完才出现"；"卡片里的日志只有一行高、看不了，不需要这个功能了"。① 的根因在**轮次数组**：卡片按 `step.rounds[i].runIds` 渲染，而它过去是**跑完之后**才补（`step.runIds` 本身是早的，只有"轮"晚）⇒ run 运行期间卡片不存在。现在给引擎加了 `onSubmitted(runId)`，daemon 在"创建 run 后、等它跑完前"回调，loop 立刻记进当前轮；跑完那两句留作去重兜底。② 卡片的「▸ 日志」与 `RunLog` 删掉（也不再每条 run 开一路 SSE），卡片只留状态 + 谁在跑 + 最新一段文字；完整流水去任务页的执行记录看。连带删死掉的 `logExpanded` 与 i18n 键 `workflows.log`。判据：`engine.test.ts` 新增一条"提交那一刻就拍一眼 rounds"的测试。`check` 2224 绿、`probe:layout` 602 绿。**没做**：卡片里没有跳到该 run 完整日志的入口（要走哪条路是产品决定）。 |
| **功能与日志分两棵树（D281）**（2026-11，✅ 已实施） | 你说「功能和日志分开存储…也不能把功能需要的东西放 log 目录下」，并把口径钉死为「**日志主要是为软件 DEBUG 用的**」。查下来两条真实的混淆：① 目录名叫 `log/` 的那一堆其实是**数据库**；② agent 的回复、任务「最后结果」、起草的 ③ 任务块**只存在 run 流水里**——清日志 = 清功能。现在：`db/` 是库（集合 / 每 run 的 `result.json` / 登记表），`logs/` 只有消息流 + 审计 + **新加的 daemon 自己的日志**（按天切、留 7 天），**整个 `logs/` 删掉功能不降级**（`storage-split.test.ts` 钉着：删完 payload 的 output、对话里的回复照样在）。启动时一次性搬迁，搬完才删老目录。顺带修掉一个真事故：`exists()` 对目录恒为 false，第一版迁移因此"什么都没搬、且一条日志都没有"。设置页那行改成「数据 X · 日志 Y」，先让人知道哪一边能删。`check` 2224 绿、`probe:layout` 602 绿。**没做**：编排运行记录（含续跑要用的 `taskAppend`）只改路径不拆；退役集合原样留在 `db/`。 |
| **随包技能自动装（D280）**（2026-11，✅ 已实施） | 你在技能生成者那页问：「怎么没有发现有挂内置SKILL呢，而且还是有一件安装的按钮」。查真机：**库里根本没有这两份**（所以身上 0 份，按钮也就当然在）——根因是 D268 当时定的"手动装"，那在 D279 撤门禁之前还有理由，现在没了。做法：启动对账新增一步把 `distilly` / `skill-creator` **自动装进库并挂上**（随包、不联网）；删除路由记一笔 `Workspace.declinedVendorSkills`——**卸过的下次启动不装回来**，在「沉淀设置」点「装回」才恢复（不看拒绝表）；库里已有同名（你自己装的/改过的）绝不覆盖。界面：**智能体页那一格的「一键安装」删掉**（三段文案一起删），只剩"它身上挂着什么"那一列；沉淀设置从"安装入口"变成"状态 + 唯一的装回入口"。`check` 2218 绿、`probe:layout` 602 绿。**留着没做**：探针量不到"已卸掉"那一屏（拒绝表要重启生效，页面级 store 不跟刷——与 208 批同因）。 |
| **撤掉"必须先装技能"的门禁（D279）**（2026-11，✅ 已实施） | 你说「是的，撤」。D268 记的那笔代价（"起草硬依赖第三方技能"）在 D278 只解决了**离线可用**，门禁还在：装不上就点不动「开始提炼」。现在三个接口的 400 分支全删，**写法权威只剩资料包** `material/skill/`（`format.md` 形状 + `checklist.md` 入库体检项），`distilly` / `skill-creator` 降为**可选参考**（装了照旧一并注入，身份里写明"可以当参考、冲突时听资料的"）。起草者身份第一句改掉之后，**旧版逐字登记进 HISTORY**——否则老工作区那条记录永远升不过来（D273 的老坑）。沉淀设置的文案、启动日志、`CrystallizeView` 的注释一起改口：这条链上从界面到 daemon **一个"没装技能"的拦截点都没有了**。`check` 2213 绿、`probe:layout` 602 绿。**留着没做**：两处权威靠身份里一句话软约束（没硬校验）；探针里没有"0 份技能就起草"的界面流程断言。 |
| **内置技能改成 vendor + pin（D278）**（2026-11，✅ 已实施） | 你说「几个内置智能体需要的 SKILL…直接 copy 其他人的项目会不太好」，选了 vendor + pin。先核许可：`distilly` = MIT、`skill-creator` = Apache-2.0（仓库顶层没 license，是那个子目录自带）——可 vendor，但 LICENSE 原文与"跳过哪些目录"的说明必须一起带上。为什么不用 submodule/subtree：两者都只有**整仓**粒度（distilly 整仓 21 MB），且 submodule 克隆后目录是空的、分发会丢内容。做法：`tools/vendor/pins.json` + `sync:vendor`（把 ref 解析成 sha → 下 tarball → 内存解 tar → 只取子目录、原样写字节）→ `catalog/vendor/<name>/` + `UPSTREAM.md`（url / sha / 许可 / 跳过项 / **内容指纹**）；安装走新的 `POST /api/draft-skills/install`，**只读本地、不联网**，前端来源显示「内置」。判据：`tests/vendor-sync.test.ts` 三条（来源齐全 + **指纹一致** + 代码名字与 pins 对应）+ `vendor-skills.test.ts` 两条（读得出；一次装两份并自动挂上、再装不重复、全程不注入 fetch）。`check` 2213 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D278**；脚本 [`../tools/vendor/sync.mjs`](../tools/vendor/sync.mjs) |
| **候选引用"库里现成的人"被误判（D277）**（2026-11，✅ 已实施） | 你贴的报错「✗ `agent('文章写作员')` 在 `agents/` 下没有这个人」——查实那两个人是**你自己建的账号智能体**（勾了「编排」接入点），生成者按"有合适的就用"照做了，而我们的预检**只认 `agents/` 下的内建人** ⇒ 把一条完全正确的候选判成写错名字（运行时其实两池都解析，预检比运行时严）。修法：判据改成两池并集（内建 ∪ 库里可引用的），接口、入库、资料三处同步；错误文案改成"两池都没有"，并提示"库里现成的人要勾上「编排」接入点才能用"。判据：候选单测（两池/缺失/不传时的旧行为）+ 入库单测（内建人 + 库里的人混用）。`check` 2208 全绿、`probe:layout` 602 全绿。**要重启 daemon** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D277** |
| **清单判据改成"接入点"（D276）**（2026-11，✅ 已实施） | 你纠正上一轮的说法：不是"平台成员不列"，而是**没勾「编排」接入点的人就不展现**，"不用特别去说什么不能用"。代码本来就按 `entries` 里的 `workflow` 过滤，改的是**叙述**：注释、日志（"另有 N 个没勾「编排」接入点，不列进清单"）、清单抬头、资料里的两处说明全部改成这条判据；测试补了一条最直接的反例——**使用者自建、只勾了「chat」的人**也不出现（判据是接入点，不是成员类别）。`check` 2206 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D276** |
| **现场清单只列能用的（D275）**（2026-11，✅ 已实施） | 你说 `available.md` 里「不能写进编排的平台成员」那段不用加。确实——清单只该回答"手头能用谁"，平台成员本来就被过滤掉了（`canBeReferencedByWorkflow`），再单列一段只是占版面。现在那段删掉，`summary` 只留一个"排除了几个"的数量（进日志）；资料里清单说明同步改，`principles.md` 里"别把平台成员写进 `agent()`"作为行为提醒保留。判据：`material-available.test.ts` 钉"不列名字、那段不存在、排除数量说得出"。`check` 2206 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D275** |
| **自愈不再"静默"（D274）**（2026-11，✅ 已实施） | 你问「自愈仍然静默，没懂你的意思」——指的是：自愈只在"逐字等于某版历史默认"时修，其它情况**既不修也不记日志**，于是某一版默认漏登记时（真发生三次）会几个月跑旧提示词而日志一片安静。现在加了一条**只报不改**的提醒：措辞是平台自己的（`你是平台内置的` 开头）、却既不是当前默认也不在任何历史里的，启动时 warn 一句「多半是平台漏登记，可在智能体页点『恢复成默认值』」。使用者手写的指令不会以那句开头，所以不会被吵到。判据：一条单测钉四态（当前不报 / 历史不报 / 未知平台措辞报 / 自写不报）。`check` 2206 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D274** |
| **给生成者一份「现场清单」+ 先列计划等人确认（D273）**（2026-11，✅ 已实施） | 你连着两句：先问「为什么它要问我'已有的哪两个智能体'」（查实是旧身份写着"名字必须已在库里"），再要求「还是在 material 里告诉它有哪些 Agent 和 Skill；没合适的就自己生成；这些信息要先列在计划里等人确认」。做法：① 起对话前把**此刻的库**写成 `material/available.md`（可用的人 + 一句摘要 / 技能名与说明 / **不可引用**的平台成员单独点名），资料索引加一行指路；② `principles.md` 新增**原则 0**、README 加「现场清单」一节、身份里「用到的人」整节改写：**有合适的就用 → 没有就自己造并标「新造」→ 先列计划等人确认才动笔**；③ 顺手修掉让这一切到不了老工作区的根因：自愈判据原来只比"拼过守则的文本"，而历史条目有的是裸正文 ⇒ **永久空转**（D143/D255/D262 三次都没到达），现在两种形态都认、升级时复位标记，并把真机上卡住的三份旧正文逐字登记。判据：清单两条单测 + 老形态自愈一条 + 探针实测两个生成者的 `material/` 里都有 `available.md`。`check` 2205 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D273**；资料 [`./material/orchestration/principles.md`](./material/orchestration/principles.md) |
| **退役智能体生成者的 3 份平台技能（D272）**（2026-11，✅ 已实施） | 你发现「智能体生成者有 3 个 skill，编排生成者一个都没有」。查实：那 3 份是 D111「规范走技能」留下的**独有技能**（`agent-design-norms` / `boundary-checklist` / `skill-eligibility`），而编排那条线在 D255 就已把同类技能退役、改成 `material/orchestration/`。更关键的是**它们已经过期**——还在说 `agent-draft.md`、`role: executor/reviewer`、`skill/<slug>/`，而内容在 `material/agent/` 里都有且是新的 ⇒ 两份写法打架。做法照 D255：把 `agent-maker-skills.ts` 改成**只做退役**（删三种遗留形态、只删这三个名字、幂等），启动对账步骤改名 `agent-maker-skill-retire`，`catalog/platform-skills/` 三个目录删掉。判据：新增两条退役测试（三份被删+使用者自造的不动+幂等；技能库老形态也清掉），并把"D111 三条在列表里"那条翻成"生成者一条都没有"。`check` 2202 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D272** |
| **智能体页的安装按钮判据统一（D271）**（2026-11，✅ 已实施） | 你问「一键安装是不是只检查 distilly 才出现」。查实：D270 只改了"装什么"，没改"什么时候出现"——沉淀设置页已是"缺任一份就出现"，智能体页那颗还是"一份都没挂"⇒ 只装了 distilly、还缺 skill-creator 时那页没有入口。现在两处同一个判据（`DRAFT_SKILL_SOURCES` 里缺任一份就出现，按钮 title 列出缺的名字）。探针夹具跟着改成两份都装（否则那条"挂着一组就不摆按钮"会量错），技能格断言改成"两份都在"。`check` 2200 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D271** |
| **一键安装装"缺的每一份"（D270）**（2026-11，✅ 已实施） | 你报「点『一键按钮』只安装了 distilly，没有安装 skill-creator」。原因是 D269 把挂载改成一组**之后，安装入口还是单条时代**：两处按钮都只 POST 一个写死的地址。现在源是一列（`distilly` + `skill-creator`，后者取 `anthropics/skills` 的 `skills/skill-creator`），两处按钮都改成**先读库、算出缺哪几份、逐个装**；沉淀设置页也从"一条"改成一**份一行**（名字 / 已安装 / 还缺 / 上游地址），缺哪份一眼看得见。顺带删掉"已装好：{name}"那条只在一条技能时成立的词条。`check` 2200 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D270** |
| **技能生成者也挂 skill-creator（D269）**（2026-11，✅ 已实施） | 你说「技能生成者 也挂上 skill-creator，它可以用来沉淀 Skill，也可以用来生成 Skill」。平台替它维护的东西从"一条固定技能"变成**一组**（`distilly` + `skill-creator`）：装哪份就挂哪份、两份都装就都挂；起草门禁按"至少一份"放行（装哪份都能沉淀）；删除守卫也按这一组放行，否则 skill-creator 会被"还挂着"挡住卸不掉；沉淀设置页"装了没有"改成认任一份。**只动挂载这一层**，不改技能内容；D268 记的两处代价（硬依赖第三方技能、两处写法权威）照旧记账。判据：单测一条（两份/一份/零份三种组合）+ e2e 一条（装 skill-creator 能起草；卸掉 distilly 后照样 202）。`check` 2200 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D269** |
| **内置智能体的技能挂载：维持现状（D268）**（2026-11，✅ 已记录） | 你问「内置智能体 还是支持技能安装吗」——讨论后选**不改**。现场：内置成员有 `skillIds` 且执行链真注入，但用户改不了（内置只读），平台只给技能生成者挂一条 `distilly`（其余四个恒空），唯一动手口是"未挂时那颗「立即安装」"和沉淀设置页。两处代价记账不修：① 沉淀**硬依赖**第三方技能（没装就是 400 `draft_skill_required`）；② **两处写法权威**（身份指 `material/skill/`、任务书指挂着的 distilly）。回头看它的触发条件也写进 D268 了。另记一条别混的规则：编排/智能体里的「内建人」不挂共享技能（D255/D256） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D268** |
| **内置「沉淀起草者」改名「技能生成者」（D267）**（2026-11，✅ 已完成） | 你问「沉淀起草者 适合改名叫 技能生成者 吗？」，权衡后选了这个名字。理由：它的产物**只有技能**（沉淀成 Agent 那条分支早删了）、三个生成者是同一张蓝图（D255–D258）、而且资料里本来就叫「技能起草者」——名字与资料两套说法在这里并成一套。改名要**同时**做两件治老数据的活，否则老工作区永远停在旧名字上：三种旧名字形态（`起草者（内置）`/`沉淀起草者（内置）`/`沉淀起草者`）都要认出来，旧自称那一版身份正文也要进 history。顺带修了自愈"一次只治一样"的毛病：名字与指令现在一起算、写一次库。判据：`builtin-drafter.test.ts` 三条（三种旧名字逐个治愈 / 旧自称被换掉且不留旧词 / 自定义名字仍不动，且都不再依赖前一条测试的副作用）+ 四个测试文件里按名字取的夹具同步 + 探针三处定位改成新名字。`check` 2197 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D267** |
| **「来源」降到名字下面（D266）**（2026-11，✅ 已完成） | 你说「来源 放 技能名 下面，不要带徽标」，随后两版定稿格式：「"我提炼的 · mine:…" 改成 "mine:…"」→「改成 "来源: mine:…"」。现在它是**名字下面一行淡色小字 `来源: <来源标识>`**——本地装来的写那个目录、提炼的写 `mine:<名字>`、其余写 `sourceRef`（`github:…`），没有标识才退回「本机/远端/我提炼的」；单行省略、全文在 `title`、**零徽标**、不占列。判据：`skills.sourceUnderName`（徽标 0、来源行在名字格下面、本地那条**指到它自己的目录**、提炼那条严格是 `来源: mine:<名字>`）。**同轮追加**：你报「路径不全、少了名字」——`sourceRef` 原来记的是扫描的根目录，现在装的时候记**那条技能自己的目录**；你机器上 4 条老记录（存的是根目录）由界面补 `/<名字>` 兜住（扁平布局准确，`.system/` 那种补不出分组目录，已注明）。`check` 2197 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D266** |
| **技能表删掉「来源」列（D265）**（2026-11，✅ 已完成） | 你说「来源的标识（我提炼的，本地，来自…）很丑，去掉」。那一列确实是三样东西叠在一起：来源徽标 + 「被你的版本遮蔽」徽标 + 安装来源路径，而"我的还是装的"分组标题行本来就在说。现在整列删掉：列 = `技能 / 说明 / 更新于 / 操作`，徽标相关的样式与 `shadowed` 追踪一并清掉，5 条死词条由 i18n 判据逼出来删掉。两处代价已记进 D265：安装来源那串路径列表里不再显示（展开目录仍能追），「被你的版本遮蔽」这条界面信息真的丢了 → 待定放哪。判据：`skills.columns`（4 列、无来源）+ `skills.sourceBadgesGone`（主表徽标数 0、那条本地技能仍在）。`check` 2197 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D265** |
| **技能表按你三句话重排（D264）**（2026-11，✅ 已完成） | ① 展开一条技能**直接给目录树**（`skill:<名字>` 那个 scope），正文块 / 附件列表 / 历史一节 / 第二层「目录」折叠头全删；② 去掉「版本」「文件」两列，剩 `技能 / 说明 / 来源 / 更新于 / 操作`；③ 名字与描述拆成两列（描述两行截断、全文在 `title` 里）。三条死词条随界面删掉（i18n 的死词条判据盯着）。顺带修了 D263 的一条真缺陷：探针量到"第四条长消息差 67px 没跟上"，原因是**容器变矮**（栏脚从「停止」变回输入条）而不是内容变长 ⇒ 现在 `scroll` + `MutationObserver` + `ResizeObserver` 三个观察者各管一类变化。判据：`skills.expandedShowsDirOnly` / `skills.columns` / `skills.descriptionShown` / `chat.autoScroll`（末态距底 0）。`check` 2197 全绿、`probe:layout` 602 全绿。要你定：`SkillHistory` 与 `/api/skills/<id>/history` 现在没有入口了——删还是挪到行尾动作 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D264** |
| **聊天自动跟随 + 技能页能滚（D263）**（2026-11，✅ 已完成） | 你两条报障：「聊天中不会自动往下滚动」「技能页没有滚动条，看不到下面的内容」。① 聊天按你给的口径做：**离底 ≤8px 就贴底跟随，往上翻就不抢**，自己滚回底部再重新贴上，换对话直接落到底——本页是遗留模式（`$:`），所以用 `afterUpdate` + `let`（不能用 runes），滚动容器由 `MainArea` 渲染 ⇒ 加了 `bind:bodyEl`。② 技能页是 `.main:has(> .main-panel) { overflow: hidden }` 那条老规则把长表**裁掉**（当初是为整页短表单写的）——删掉它，整页面板与别的页面一样由 `.main` 滚。判据：探针新增 `chat.autoScroll`（三条长回复撑出滚动条，量四件事）与 `skills.pageScroll`（注入样式把表格拉高 715px，量可滚 / 能滚到底 / 最后一行可见）。`check` 2197 全绿、`probe:layout` 615 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D263** |
| **给编排生成者六条硬原则（D262）**（2026-11，✅ 已完成） | 你看完一次真跑说「不是让你调整编排，而是调整编排生成者，它需要一些原则来保证编排的生成」。资料里新增 `principles.md`：三条平台事实（`return` 没人看 / 每次执行新工作目录 / 内建人没有记忆）+ 六条原则（交付物落盘、不许靠 `return`、失败可见、跨次状态不能想当然、把关判事实、过程说明不进交付物）+ 自检六问；身份加"再读 principles.md"，旧默认进 HISTORY；`readCandidate` 新增一条机械判据——**没有人写 `落盘：<文件名>` ⇒ warn「没有交付物落盘」**。判据：单测两条（原则内容 / 落盘约定）+ e2e 夹具补落盘行。`check` 2197 全绿、`probe:layout` 613 全绿。没做：warn 改 error、平台侧三处（等拍板） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D262**；资料 [`./material/orchestration/principles.md`](./material/orchestration/principles.md) |
| **`return` 是死代码（D261）**（2026-11，✅ 已完成） | 你贴出生成者写的编排并说「感觉有问题，记得没有返回值呢」。查证属实：引擎 `await fn(...)` 之后把 `main.js` 的返回值**丢掉**，产出只有每一步 run 的产出——那段 `return` 拼的"⚠️ 两轮未通过…"谁也不会看到，`if` 两个分支都成了死代码。资料没写这件事、校验也没拦，所以生成者按直觉写。现在：`api.md` 补 §2.1（❌ 死代码 / ✅ 让某一步把结论写出来）+ 第六条坑；`checkCandidateCode` 新增 `topLevelReturns`（按"在不在嵌套函数里"判，`if` 块里的仍算、判定函数里的不算），`readCandidate` 列成 **warn**（能入库，但卡片上写着）；规格 §2.1 记一条"返回值没有去处"。判据：两条新单测 + 端到端夹具改成不写 `return` + 探针 `提示` 事实（夹具那句 `return` 必须以提示出现、且不算 error）。`check` 2195 全绿、`probe:layout` 613 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D261**；资料 [`./material/orchestration/api.md`](./material/orchestration/api.md) §2.1 |
| **「收进编排库」上顶栏 + 入库后没有 agent（D260）**（2026-11，✅ 已完成） | 你两句：「要放在顶栏，默认置灰，有检查到生成才可以用」与「点击入库后，发现 agent 没有 copy 过去呢」。**① 动作**：那颗按钮原来长在消息流里的候选卡片上；现在放在**对话头**那排（`.pane-actions`），紧挨「整理成记忆」——你说的是这颗的位置（第一版按字面放进了全局顶栏，被你当场纠正）。没有候选或候选体检不过就**置灰不拿掉**（D214），置灰时用 title 说清原因。卡片留"它写成了什么"+ 失败原因。顺带把规矩写进 `docs/design/ui-style.md`：**动作挂在哪一级 = 它作用的范围**（页级 → 顶栏 / 段级 → 栏头 / 一条数据 → 行内），搬家而不是复制。**② agent 没过去**：文件其实一直在 `workflows/<id>/agents/<名字>/`，坏的是返回的那份编排——`inlineAgents` 是构造时的空数组，界面因此画成"一个人也没有"，紧接着点运行也按它解析名字（解析不到人）。现在落位后按目录回读一次（与列表 / 详情同一个出处）。判据：adopt 单测补"返回的编排带着那条人（id 与磁盘一致）"、探针两条改口径 + 新增「只有候选智能体时那颗必须置灰」。`check` 2193 全绿、`probe:layout` 613 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D260**；样式规矩 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1 |
| **资料按「它写什么」发（D259）**（2026-11，✅ 已完成） | 你问「编排生成者不需要生成 Agent 的资料吗？为什么没有呢」，并补了要三包。原因是我把槽位→资料包写成一对一（`workflow-maker → orchestration`），可编排生成者**其实是两个作者**——它自己写 `agents/<名字>/{agent.json,instructions.md,skills/**}`，那些内建人只能靠 `api.md` 目录树里那两行猜"指令怎么写"；`material/agent/`（五字段、边界清单、指令只有一段）与 `material/skill/`（SKILL.md 格式与体检项）就在同一个仓库里没发。现在：`materialPackForSlot` 返回**包列表**，编排生成者 `orchestration + agent + skill`、智能体生成者 `agent + skill`（它也写配套技能）、起草者仍是 `[]`（资料由沉淀链落进起草 run）；`seedMaterial` 多包落盘、索引一包一行；三个包的 README/api.md 互相指路。顺带修掉一份会被入库当场拒掉的例子：`agent/examples/.../skills/纪要格式/SKILL.md` 的 `name: 纪要格式` 不是 kebab-case（D236），改成 `meeting-notes-format`，并加了一条判据钉住"两个包里每份示例的目录名与 name 都是 kebab-case 且一致"。判据：映射/三包落盘/包不被误删三条单测 + 示例形状一条 + 探针 `资料包` 事实（真跑一轮生成者后问工作目录）。`check` 2193 全绿、`probe:layout` 613 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D259**；资料 [`./material/README.md`](./material/README.md) |
| **技能产物落点 = 存储形状（D258）**（2026-11，✅ 已完成） | 承接 D255–D257，把「技能起草者」剩下那一半接上：起草者写 `skill/<技能名>/`（目录名 = 技能名），与方法、体检项同一条资料口径（`docs/material/skill/format.md` 里也写明了这一点）——`skill/<技能名>/{SKILL.md, references/…}` 就是入库后 `skills/<技能名>/` 的形状。入库那一刻把树**重挂到技能根**：支持文件去前缀、`SKILL.md` 目录之外的文件不带（那是它顺手写的笔记），机械定检与 `resolvePayloadEntry` 吃同一份映射。这一步修掉了一处**真缺陷**：原先支持文件按原样路径入库 ⇒ 子目录落点的技能装出来是 `skills/x/x/references/…`，正文里 `见 references/…` 一装就断，此前没有任何测试量过它。磁盘/编辑器/保存/版本快照仍按原样路径走。与图纸两处不同、都是有意的：顶目录仍叫 `skill/`（沉淀的产物在**草稿小屋** `skill-draft-<runId>/` 里，形状收益在里层）、**确认入库后不跳转**（D239：入库不终结这一条起草，留在审阅态继续改继续入库）。判据：`filesAtSkillRoot` 三条新单测 + e2e 补"支持文件在技能根、不再多套一层同名目录" + prompt 判据钉存储形状。`check` 2191 全绿、`probe:layout` 613 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D258**；设计 [`./design/workflow-auto-gen.md`](./design/workflow-auto-gen.md) §9；资料 [`./material/skill/format.md`](./material/skill/format.md) |
| **编排的"名字 → 人"收口（D233，方案 D 收尾）**（2026-11，✅ 已完成） | `resolveWorkflowAgent` 改吃 `getAgentByName` 的查找结果（`found / ambiguous / none`）——名字 → 人 只有存储层一个出处；采纳校验与运行时 `submitStep` 传的是同一个 lookup，`check` 2205 全绿、`probe` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D233**；设计在 [`./design/agent-key-by-name.md`](./design/agent-key-by-name.md) §8 |
| **改名跟着搬目录 + 对账（D232，方案 D 第二步）**（2026-11，✅ 已完成） | 改名收口在 `FileStore.insertAgent`：算目标目录名 → 两步 rename → 写新目录 → 更新索引 → 记一行日志；**写失败就把目录搬回去**，不留「目录新、json 旧」。开库再加一道**对账**：目录名与 `slug(name)` 对不上只报警告、不自动改（改名目录会动正在跑的 agent 的路径），下次保存时自然被搬回去。`check` 2205 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D232**；设计在 [`./design/agent-key-by-name.md`](./design/agent-key-by-name.md) §6 |
| **智能体目录名改成名字（D231，方案 D 第一步）**（2026-11，✅ 已完成） | 使用者定方案 D：「目录名 = 名字，id 留在 agent.json 里」。`agents/智能体生成者/`（目录 = 标签）+ `agent.json.id`（身份，永不变）；`FileStore` 维护 `id → 目录名` 索引（miss 全量重扫自愈）；`getAgent` 拆成 `getAgentById` / `getAgentByName`（撞名返回 ambiguous，不猜）。老 `agents/<ULID>/` 一次性迁成名字目录，**引用一个不动**。顺带修掉"列表顺序依赖 readdir"的老毛病（改成按 createdAt）。真数据 11 个智能体迁移实测通过。`check` 2203 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D231**；设计在 [`./design/agent-key-by-name.md`](./design/agent-key-by-name.md) |
| **迁移账本 + 去掉启动时的 O(数据量) 判断（D230）**（2026-11，✅ 已完成） | 使用者：「如果迁移代码越来越多，未来每次启动会不会检查就花了大量时间」。新增 `<dataDir>/migrations.json`（跑过的迁移记一条，之后启动只读这一个文件）；**明规矩：判据贵才门住**——便宜那些（一次 stat / 内存遍历）照旧每次跑，否则账本一删、备份一恢复，那条迁移就再不为老数据跑一次；同时把 `compactIfNeeded` 里"实算全部活记录字节"换成**快照 stat**。真数据实测连开 5 次：30/15/18/14/13 ms。`check` 2191 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D230**；规矩在 [`./design/storage-layout.md`](./design/storage-layout.md) §14.1 |
| **独有技能目录改小写 `skills/`（D229）**（2026-11，✅ 已完成） | 使用者：「SKILL 目录名改小写 skills 吧」。目录字面量改小写（文件名 `SKILL.md` 不变——那是技能规范的文件名）；老盘 `SKILL/` 开库**自动改名**，用两步 rename（先 `skills.tmp-<随机>` 再 `skills`，因 macOS APFS 大小写不敏感、直接改会 EEXIST）；两个目录同时存在**不合并**、只在启动日志点名叫人处理。真机验证：3 个智能体（智能体生成者/沉淀起草者/编排生成者）的 `SKILL/` → `skills/`，独有技能正文照常读得回来。`check` 2188 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D229**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §3 |
| **独有技能按来源定位（D228）**（2026-11，✅ 已完成） | 使用者：「是否放弃 Agent.Id 的概念，就是传入目录的概念」→「动手吧」。端口那四个独有技能方法的首参从 `AgentId` 换成 `ExclusiveSkillOwner`（`agent` / `workflow-agent`），**目录由各自的拥有者解析**、daemon 装配时注入（路径词汇不进端口）；注入层只剩一份实现（`loadInjectableSkills(store, SkillSources)`），两种来源读出的 payload 必须逐字相同（新判据 4 条）。**`AgentId` / `SkillId` 作为引用键不动**——理由写在记录里。`check` 2186 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D228**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §3 |
| **日志压缩接上调用点 + 清掉 `.migrated`（D227）**（2026-11，✅ 已完成） | 使用者：「compact() 还有必要吗，都改 json 了」「skill.jsonl 清掉，migrated 文件也清掉」。**有必要**——剩下的 `log/*.jsonl`（issue/run/skill/audit…）仍只增不减，而 `compact()` 一直没有调用点。现在开库自动判定（历史很长 **或** 日志很肥，两条比例式任一成立就压），真数据实测：`skill.jsonl` **4.3 MB → 0**（快照 6 KB，13 个技能正文读得回来）、`run.jsonl` **1.2 MB → 0**（快照 407 KB，397 条完好），`log/` **6.9 MB → 415 KB**。另外三处迁移从"改名留档"改成"**回读核对通过才删**"，启动时再清掉历史遗留的 `.migrated`（`agents/.migrated` 是标记，不动）。两个手动入口：设置页「成本」卡一行「日志占用 X · 压缩」（压完 toast + 重拉数字）、CLI `pnpm run cli storage` / `compact`；实测把 `issue.jsonl` 膨胀到 3.2 MB 后点按钮 ⇒ 「已压缩，省下 3.2 MB」。`check` 2182 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D227**；机制在 [`./design/storage-layout.md`](./design/storage-layout.md) §10 |
| **workspace 登记表退回普通 JSON + 自愈（D226）**（2026-11，✅ 已完成） | 使用者：「`workspaces.jsonl` 这个是什么用的」→「没搞懂记录这个有什么用呢」。查明：日志那三个好处对 workspace 一条都用不上（没代码读历史、不做回放导入、崩溃安全整文件原子写就够了），而它偏偏是**数据目录的总钥匙**（丢了 daemon 会新建工作区 ⇒ 数据"看起来全没了"）。于是：87 行 / 67 KB → **1 条 / 1060 字节**（`workspaces.json`，整文件原子写）；装载时三步兜底——读新文件 → 老 `.jsonl` 回放迁移并留档 `.migrated` → 登记表缺失/半坏就**按数据重建**（`workspaces/<id>/` + `agents/<id>/agent.json` 的 `workspaceId`）。真数据拷贝实测三种情形，第三次开无任何迁移日志（幂等）。`check` 2178 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D226**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §6 |
| **定时任务存储改目录（D225）**（2026-11，✅ 已完成） | 使用者：「`schedules.json` 要不要下一轮照同一套形状一起改？」→「要，改吧」。64 KB 一个大数组（三条任务正文 6.5K–11.1K 字全在 json 里、读失败静默成空数组 ⇒ 到点什么都不再发生）→ **一条定时任务一个目录**：`schedule.json`（配置，不含正文与记录）+ `task.md`（任务模板，人能直接改）+ `records.jsonl`（触发记录一行一条，最老在前、最多 50 行，坏一行只跳过那一行）。配置与历史分开；缺 `task.md` 照样列出但报错；老文件启动时幂等迁移并改名 `.migrated` 留档。`check` 2174 全绿、`probe:layout` 602 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D225**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §7 |
| **编排存储改目录（D224）**（2026-11，✅ 已完成） | 使用者：「先把编排改成目录存储吧」。`workflows.json`/`workflow-runs.json` 两个大数组文件 → **一条编排一个目录**（`workflows/<id>/workflow.json` 不含代码 + `main.js` 纯文本）与**一条运行一个文件**（`workflow-runs/<runId>.json`，兄弟目录：删编排不删历史）。落盘按条（引擎每步只写这条运行）、读取逐条报错（坏条跳过并点名、缺 `main.js` 照样列出）、老文件启动时幂等迁移并改名 `.migrated` 留档（坏 SQL/JSON 不掩盖）。真数据拷贝实测迁 1 条编排 + 23 条运行。`check` 2169 全绿 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D224**；形状在 [`./design/storage-layout.md`](./design/storage-layout.md) §6 |
| **页头说明段全站退场（D223）**（2026-11，✅ 已完成） | 使用者：「类似还有些页面，也是第一行写些描述，不符合当前规格」。逐页量了九页 + 五个新建态的第一块：只剩设置页与关于页有说明段（其余七页第一行本来就是真实内容）。使用者选**连类名与 token 一起退休**：删两段文字 + `settings.headIntro`/`about.sub` 两个词条 + `app.css` 的 `.view-intro` 族与 `--measure`（640px 行宽，使用者归零），`ui-style.md` §0.1/§1/§2.9.2/§2.4.2 同步改成「全站没有宽度上限」，演示页第 ⑤ 条改成「正文档 14 + 不设上限」。探针按意图改写：`settings.viewIntroPresent` → `settings.firstIsCardGrid`（仍是证明"设置是主窗口视图不是浮层"），新增 `about.firstIsCardGrid`。`check` 2165 全绿、`probe:layout` **602 全绿**、demo 24/24 + 9/9 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D223**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.2 / §2.4.2 |
| **删技能页导语（D222）**（2026-11，✅ 已完成） | 使用者点了技能页文首那整段解释要求去掉。那段讲的是"审核者 / 智能体组 / ③ 行动 / 判完允许动什么"——D122–D129 已整条退场，所以它是**指向不存在功能的指路牌**，而不只是多余的说明。删 `.view-intro` 整块 + 四个 i18n 词条（`skills.headIntro/headStrongBody/headStrongFiles/headOutro`），顺手清掉 `agents.ts` 里指向已删 `tools.headIntro` 的过时注释；技能本身与安装/正文/支持文件展示不变。真浏览器验证：`.view-intro` 不存在、`.main` 第一个子元素就是 `.main-panel`（头「已安装的技能 · 13 个」） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D222**；`apps/web/src/views/Skills.svelte`、`packages/i18n/src/web/skills.ts` |
| **五类页面标准骨架定稿（D221）**（2026-11，✅ 已完成） | 使用者选了之后把讨论稿改成已定版：演示页第 ⑨ 节表格页只留面板头、新建视图标"栏头=标准 / 长表单吸底=已定例外"并补落点表；`ui-style.md` 新增 **§2.4.2** 五类骨架总表 + 「新建」入口落点表。产品代码已一致（D219 表格页加头、D220 新建对话在栏头）。`check` 2165 全绿、`probe:layout` **600 全绿**、demo 24/24 + 9/9 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D221**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.4.2 |
| **新建对话只建 item（D220）**（2026-11，✅ 已完成） | 使用者：「建立对话的时候，只是新建一个 Item，不需要发送第一句话」。daemon 允许省略 `text`（只建空对话、不跑 run、标题为空 = 未命名）；`chat.ts` **只补空标题**——第一句话命名、改名后永不被覆盖（用 `PATCH` 写非空标题来保证）；起草态栏头加「创建对话」按钮，同时保留"打第一句就建对话"的老路径。空标题显示「未命名对话」。临时 daemon 验证三条：空建 ⇒ `title:""`/`turn:null`/0 轮；发第一句 ⇒ 标题=那句话；改名后再发 ⇒ 标题不变。新增探针判据（放最后执行）。`check` 2165 全绿、`probe:layout` **600 全绿**、demo 24/24 + 9/9 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D220** |
| **表格页加头（D219）**（2026-11，✅ 已完成） | 使用者拍板：表格页选 **B**（加面板头）、新建视图「短表单→栏头」。技能页从"裸 `.table-wrap`"改成 `.main-panel`（头「已安装的技能 · N 个」+ 体里放表），与设置页「成本」卡同壳；探针改成按 `aria-label="安装技能"` 区分安装面板与列表面板。新建视图：定时任务/编排已是栏头，新建任务属长表单档（吸底脚）保留。`check` 2165 全绿、`probe:layout` **599 全绿**、demo 24/24 + 9/9 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D219**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.4 |
| **全面体检④ 可选格子一族（D217）**（2026-11，✅ 已完成） | 定时任务页上"同一控件写三遍"：`.pill`（频率）/ `.weekday-btn`（星期）/ `.quick-weekdays`（虚线快捷键），差别只有字号与虚线。收进全局 **`.chip-row`** 一族（控件档：30 高 / 13px / 胶囊；`.active` 实心；`.dashed` 表示"一键套用"），三族页面规则整删，只读那枚改 `.badge`。判据：裸按钮白名单换成 `chip-row`、探针登记 `可选格子 = 30`、取样选择器同步。实测五颗格子全 30/13/999。`check` 2165 全绿、`probe:layout` **599 全绿**、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D217**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.7 |
| **全面体检③ 重定义全局控件（D216）**（2026-11，✅ 已完成） | 扫页面 `<style>` 里 19 处"重定义全局控件"，修四处：① **`.empty-value` 文档承诺过却从没在 `app.css` 定义**（`WorkspaceSettings` 用它完全没样式）⇒ 补进全局；② 关于页自绘 `.ab-badge` 整族（含三个 color-mix 变体）收进 `class="badge good|warn|bad"`；③ `.badge.mine` 只留颜色差异；④ 文件预览壳复用 `.table-wrap`（`.fv-table` 本体不改——数据预览是另一件事，写进例外）。探针两条同步。`check` 2165 全绿、`probe:layout` **599 全绿**、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D216**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.4 / §5 |
| **全面体检② 一屏一颗主操作（D215）**（2026-11，✅ 已完成） | 同一件事三种做法：智能体/编排/定时任务早就"进入新建后禁用顶栏主操作"，**任务与沉淀没禁用、聊天是整颗拿掉** ⇒ 前两页进入新建后一屏两颗实心主操作（顶栏「新建任务」+ 表单「创建并派发」）。统一成**禁用**（不是 active、也不是拿掉——拿掉会让格子挪位）。新增判据 `btn.primaryCount`：每个新建视图里 `.page-actions` + `.detail-pane` 内可用主操作至多一颗。`check` 2165 全绿、`probe:layout` **599 全绿**、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D215**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.6 |
| **全面体检：栏头（D214）**（2026-11，✅ 已完成） | 使用者："『新建智能体』就没有行头"。三处修复：① 新建智能体套进共享外壳 `SettingsPanel`（标题 + 返回 + 底栏主操作，原来是一个裸表单）；② `SettingsPanel` 正文内距 16/16 → 16/24（D183 之前的旧值）；③ 真 bug：`Tasks` 新建视图的栏头内距塌成 **0**——`--create-pad-x` 定义在**兄弟**元素 `.pane-body.create-body` 上，`var()` 取不到值导致整条 `padding` 被丢弃，改为定义在共同祖先 `.detail-pane:has(…)`。判据：`template.panelHead`（栏头必须存在且内距 16/24/12）+ 新增 `heads.sweep`（四个"新建"视图栏头内距不许为 0），变异验证过。`check` 2165 全绿、`probe:layout` **598 全绿**、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D214**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.4 / §2.5 |
| **参考资料收成一个名字（D213）**（2026-11，✅ 已完成） | 使用者："我只想简单表述让你『参考 XX 资料，新增 XX 页』"。收成 **`ui-style` 一个名字**：`ui-style.md` 顶部写「参考 ui-style，新增/调整 XX 页」+ `ui-demo.html`（看得见的那一半）链接 + 一张"我说这句话我会读什么"的展开表；`ui-demo.html`/`app.css`/`LIST_PAGES` 明确降级为"我这一侧的资料，你不用记"。**没有新增 md 文件**——多一个名字就多一份要记 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D213**；入口在 [`./design/ui-style.md`](./design/ui-style.md) 顶部 |
| **演示稿改名（D211）**（2026-11，✅ 已完成） | `docs/design/list-page-demo.html` → **`ui-demo.html`**（它早就不只是"列表页范例"：还有排版七条速查、三种错的样子、目录弹层）；同步脚本 `sync-list-demo.mjs` → **`sync-demo.mjs`**。全仓 60 处引用一次改完、`grep` 零残留，文件头写明"旧名字指的就是这一份"。`check` 2165 全绿、`probe:layout` 597 全绿、demo（新路径）24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D211** |
| **死类名残留（D210）**（2026-11，✅ 已完成） | 使用者：「『浏览』被和编辑框分成了 2 行」。根因不是最近的排版改动，而是 **`.workdir-row` 在 D174 已并入 `.field-row`、规则删了但演示稿里还留着 3 处该类名** ⇒ 那几行退化成普通块（`<input>` 吃全局 `width:100%` 占满整行、按钮被挤到下一行）。实测改前 `输入宽 == 行宽`（铁证），改回 `.field-row` 后单行。新增判据「退场的类名不许再出现在标记里」（8 个退场类名双向校验：CSS 里确实没规则 + 标记里不许用），**扫范围必须含 `docs/`**（第一版漏了，变异验证没红）。`check` **2165 全绿**、`probe:layout` 597 全绿、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D210**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.5 |
| **Markdown 不设宽度上限（D209）**（2026-11，✅ 已完成） | 使用者报"聊天 agent 输出太窄 / 任务里 MD 太窄"，查下来同一根因：**D186 的 `--measure` 640px** 被加在 `.markdown`（全局）与 `.bubble.agent` 上。实测消息流 958 里气泡只有 640、`modal.wide`(≈1184) 里 markdown 只有 640。按使用者：「不用约束 MD 的宽度，如果需要换行，原文自己回车」⇒ 删掉这两处上限，`--measure` 只留给页头说明段。聊天气泡 **640 → 900**。判据反向同步（探针 `type.measure` + 演示第 ⑤ 条：从"被 640 挡住"改成"`max-width:none` 且等于所在栏内容盒"）。`check` 2164 全绿、`probe:layout` 597 全绿、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D209**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.2 |
| **品牌色与状态色一起 AA + 同一化（D208）**（2026-11，✅ 已完成） | 使用者「动，同一化」。亮色剩的 4 处（品牌蓝/语义红画在有色底上）压深一档就过：accent `#2b6fd0`→`#2560ba`(3.94→4.88)、good→`#12714f`、warn→`#8a5a0c`、bad→`#bd2f2f`、review→`#6a4fbf`。**同一化**：`--status-active/done/blocked/todo` 原本各抄一份 hex 且值等于 accent/good/warn/text-faint ⇒ 改成 `var()` 引用，一个语义一个值。结果**两套主题实测 0 处低于 AA**。判据：状态色·品牌色升进 MUST、**删掉数值棘轮表**（缺口清零后留着等于允许退步）、新增"状态色必须引用基础色"（变异验证过）。`check` 2164 全绿、`probe:layout` 597 全绿、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D208**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.3.2 |
| **faint 提到 AA（D207）**（2026-11，✅ 已完成） | 使用者拍板「就 AA 吧」。亮 `--text-faint` `#8a93a2`(3.10) → **`#5d6676`**（最深的底上 4.66）、暗 `#6d7686`(3.84) → **`#8a93a2`**(4.70)；代价是贴近 dim ⇒ 同批把亮色 dim 压到 `#4f5865`(7.20) 恢复分层，`--status-todo` 跟着走。整体**暗色 40 → 0、亮色 39 → 4** 处不达标。剩 4 处是 accent/bad 画在有色底上（要动品牌色，登记为棘轮）。判据把 faint 四组升进"必须 ≥4.5"，演示第 ⑧ 块改成终态三层。`check` **2164 全绿**、`probe:layout` 597 全绿、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D207**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.3.2 |
| **演示页加"次要文字四档深度"（D206）**（2026-11，✅ 已完成） | 承接 D205 的决定项：`--text-faint` 要不要压到 AA。演示页第 ⑧ 块把同一句话按四档摆开（现状 3.10 / 折中 4.10 / 压到 AA 4.79 / dim 6.00），旁边实时打印实测比值与"AA 与 dim 只差 1.21"。速查节 7 → **8/8**。两个自测坑记进代码：正则多转义一层导致全 0:1；`lum('#ffffff')` 只认 `rgb()` 写法（用 data-dbg 打出中间值才看到）。`check` 2164 全绿、`probe:layout` 597 全绿、demo 24/24 + 8/8 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D206**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.3.2 |
| **对比度量化（D205）**（2026-11，✅ 已完成） | 把两套主题 × 13 组配色对的 WCAG 对比度都算了一遍。**修掉**：侧栏 `.nav-hint` / `.sidebar-foot .faint` 用 `--text-faint` 画在更深的轨道底上（亮色 **2.49:1**，比 3:1 还低）——用错档而非"颜色不够深"，改 `--text-dim` 后 **4.83:1**。**登记未改**（要动调色板）：`--text-faint` 3.10(亮)/3.84(暗)、状态色当文字 3.43/3.64/4.38。判据两档：必须 ≥4.5 的一组 + 登记缺口带**数值棘轮**（只许变好），变异验证双向。`check` **2164 全绿**、`probe:layout` 597 全绿、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D205**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.3.2 |
| **组件里一个裸色都不留（D204）**（2026-11，✅ 已完成） | 盘出三类问题：**`var(--danger, #b42318)`** —— `--danger` 令牌根本不存在（叫 `--bad`），一直靠兜底硬编码色活着、暗色下不变；**裸色写死**（diff 增删 `#1a7f37`/`#b42318`、三处 `#fff` 当 accent 底白字）；**`var()` 带颜色兜底**（令牌都在，兜底是死代码且会掩盖改名）。修：新令牌 `--diff-add`/`--diff-del`（亮暗各一份）+ `--paper`/`--screen`/`--on-screen`（**有意不随主题**：预览的白底/黑底/幕上字）；`#fff` → `--on-accent`；`--danger` → `--bad`；颜色兜底全删。判据一条测试三问（不许裸 hex / 不许颜色兜底 / 引用的令牌必须声明过 + 暗色块令牌不缺），三处变异验证过。`check` **2163 全绿**、`probe:layout` 597 全绿、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D204**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.3.1 |
| **字符图标一档字号（D203）**（2026-11，✅ 已完成） | 字符图标（▸ ▾ ⋯ × ✓ ✗ ⚠）的字号是继承来的 ⇒ 同一个 ▸ 实测有 **14 / 13 / 12** 三个大小（组头 inherit、折叠头写死 `--fs-sm`、工作目录树跟 12px 元信息）。统一成 13px 一条共享规则；唯一例外是列表行那个删除 `×` 保持 17px（28px 格子里唯一的内容，登记并写明理由）。新增探针 `icon.glyphs` 三页扫描，变异验证过（挂 14px 即红）。内联 `<svg>` 只有 3 个、尺寸统一 16px。`check` 2162 全绿、`probe:layout` **597 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D203**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.2.2 |
| **焦点环全站一道（D202）**（2026-11，✅ 已完成） | 用真键盘 Tab（CDP 键盘事件）量 22 停靠点 × 3 页：**按钮有环、输入框没有**——`input:focus` 写的是 `outline: none` + 只换边框色。修：输入框也上 2px accent 环；`CodeEditor`/`PromptEditor` 那两处透明 textarea 保留 `outline: none`、环画外层（登记表写明理由）。修后 66 个停靠点全部有环。判据：源码"全局焦点环必须在 + outline:none 须登记"、探针 `focus.rings`（按特异最高规则判定，84 元素零处被吃），两者都变异验证过。**三个测量坑**：程序聚焦不触发 `:focus-visible`、全局规则去伪类后是空选择器、"没写 outline"≠"吃掉环"。`check` **2162 全绿**、`probe:layout` **596 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D202**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.2.1 |
| **圆角令牌改名（D201）**（2026-11，✅ 已完成） | 五个圆角值用途本来清楚（0 贴边 / 4 徽标 / 6 轨道格子 / 8 控件与面板 / 12 浮层 / 999 胶囊），**但名字反了**：6px 叫 `--radius-xs`、4px 叫 `--radius-sm`。改名 `--radius-xs` → `--radius-md`，像素零变化（实测轨道按钮 6px、按钮 8px、徽标 999px 全不变），序变干净：`none(0)<sm(4)<md(6)<默认(8)<lg(12)<pill(999)`。判据两条：源码"名字序=数值序 + 组件不许写裸 px 圆角"（变异验证过）、探针 `radius.values` 三页扫 computed 圆角（变异验证造 10px 即红）。`check` **2161 全绿**、`probe:layout` **595 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D201**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.4 |
| **间距只有四类来源（D200）**（2026-11，✅ 已完成） | 三页所有容器的 `gap` 只有 `2/4/6/8/12/16`——但是四类：令牌刻度（`--sp-1..8`）、紧贴档 **2**（分段缝 / 标题与副标题 / 紧凑字段）、控件内常量 **6**（`.btn` 图标↔文字）、内容决定。查出同一件事写了九遍：6px 在五条轨道按钮规则里、2px 在六处各写一遍 ⇒ 6px 只留 `.btn` 一处、2px 收进一条共享规则。2 与 6 都不进 `--sp-*` 刻度（刻度是"距离"，它们是"贴着"和"控件内部排版"），但各只能有一个出处。新增探针 `gap.values`（三页扫描，刻度外即红），变异验证过。`check` 2160 全绿、`probe:layout` **594 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D200**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.3 |
| **可点元素高度只有三种来源（D199）**（2026-11，✅ 已完成） | 全站可点元素高度是 `13/20/22/24/28/30/34/42/53/60/62/64/65/89/848`——十五个数字其实只有**档位**（控件 30 / 轨道 34 / 行动作 28 / 胶囊 24·22 / 内联小件 13·20）、**内容**（折行按钮 42/53/64）、**容器**（列表行 60–89、拖动条、导航行、分组头）三样，外加**文字不算控件**（`label[for]` 21、行内 `<a>` 17）。新增探针 `ctl.heights`：任务/设置/技能三页各扫一次合并，任何归不到四类的类名即红；折行单独报、不静默放宽。变异验证：`min-height` 改 26px ⇒ 当场红并点出 6 个元素。`check` 2160 全绿、`probe:layout` **593 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D199**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.2 |
| **控件按用途认，不按类名认（D198）**（2026-11，✅ 已完成） | 设置页主题三档是 **28.8px**、同卡 `select` 是 30——差 1.2px。根因：D181/D182 的"控件 30px"按类名 `.btn` 找，而它是裸 `<button>` 从没被扫到。修成 `min-height: var(--ctl-h)` + 居中，实测 30。写清"形状同族 ≠ 同一档"：`.theme-picker`（设置项 30/13px）· `.stage-chips`/`.view-switch`（工具条筛选 24/22，差 2px 只是边框）· `.list-row-action`（行内 × 28 方形）。新增探针判据 `ctl.sweep`（**扫描**非抽样，第 592 条），变异验证过能抓回归。`check` 2160 全绿、`probe:layout` **592 全绿**、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D198**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1.1 |
| **h3 压到 15（D197）**（2026-11，✅ 已完成） | 标题三档 `h2 17 / h3 15 / h4 13`，两两差 2px、字重都 600。原来 h2 与 h3 同值（17），设置页里它们上下相邻 ⇒ 视觉上分不开。使用者看过演示页第 ⑦ 块的两案对比后拍板 15；改动只 `app.css` 一行，代价是整卡矮约 2px、无一处换行。演示第 ⑦ 块同步改成**终态三档同屏**并删掉演示专用的替身覆盖（现在量真样式）。`check` 2160 全绿、`probe:layout` 591 全绿、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D197**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.5 |
| **演示页的浮层不再钉在屏幕上（D196）**（2026-11，✅ 已完成） | 使用者：「那个"浮层"一直在上面，挡住我了」。第 ② 块摆着与面板比内距的 `.modal` 是全局 `position: fixed; z-index: 50` ⇒ 一直钉在屏幕中央压住整页（原来只删了 `box-shadow`，位置没拔）。修：`.demo-rule .modal` 回文档流（`position: static` + 清 `top/left/transform/z-index/width/max-height`），内距一个不改；判据加"必须 static + 矩形落在小节内"。实测：`static`、`559×169`、全页固定层 0 个、中心点击命中普通按钮。教训：**把一个组件搬出它该在的上下文，要拔的是定位/层级，不只是装饰**。`check` 2160 全绿、`probe:layout` 591 全绿、demo 24/24 + 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D196**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.5 |
| **演示页里加了"设置页层级对比"（D195）**（2026-11，✅ 已完成） | `docs/design/ui-demo.html` 第 ⑦ 块把**真实设置卡片结构**（`.main-panel` + h2 + `.drawer-section` + h3，与 `Settings.svelte` 同构）渲染两遍：左现状（h2/h3 都 17/600）、右候选（h3 = 15）。旁边实时打印实测：左 h3 17/600、h2 17；右 h3 15/600、h2 17；整卡 190 → 188（差 2px），两个 h3 都单行。并成为速查节第 ⑦ 条判据（`ruleChecks` 6 → 7）。演示里那条 `.demo-h3-15` 覆盖是**替身**，产品里 h3 仍只有 `app.css` 一处定义。（★ 使用者拍板 15 之后，**D197** 把这个替身删了、第 ⑦ 块改成终态三档同屏——现在是历史记录，别再照它去改演示。）`check` 2160 全绿、`probe:layout` 591 全绿、demo 主屏 24/24 + 速查 7/7 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D195**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.5 |
| **编辑器那行标题不再当 `<h3>`（D194）**（2026-11，✅ 已完成） | `PromptEditor` 的 `.pe-head h3` 原来把 `<h3>` 画成 14/600（既非标题档 17/600，也非标签档 13/500）。它是工具条上"我在编辑什么"的说明 ⇒ 换成 `<span class="pe-head-name">`，声明一字不改（补上原来继承的 `line-height`）。视觉一致有量据：同一 flex 行里 `<h3>` 与 `<span>` 的标题盒子都是 238×22、x 都是 37。D193 的例外登记表随之**清空**，那条判据现在零例外。`check` 2160 全绿、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D194**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.5 |
| **标题层级只有一套定义（D193）**（2026-11，✅ 已完成） | 六页逐页量标题：`h1.page-name` 一致 15/500/dim；`h2` = `h3` = **17/600/正文色**（D179 的决定，但在设置页上下相邻 ⇒ 靠布局分开）；文档层 `.markdown` 是 22/17/15/15（`--fs-xl` 唯一用途）。全站只有 `PromptEditor` 一处改标题（`.pe-head h3` 画成 14/600，把标题当工具条说明用）⇒ 进例外登记表。新增判据"标题层级只有一处定义"（页面不许给 h1–h4 写字号/字重/字色，例外须带理由登记）。**没有动观感**：h3 是否压到 15、那行走不走非标题元素，等看过界面再定。`check` **2160 全绿**、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D193**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.5 |
| **断点只有四级（D192）**（2026-11，✅ 已完成） | 断点统一成 `width >= 74rem` / `width < 72rem` / `width < 60rem` / `width < 48rem`（**range 语法**，每档一块）。原来 `60rem` 被拆成两块、边界靠 `73.99rem` 凑数（`max-width` 含边界所致）。**顺带量出一个从没生效过的整族规则**：`Tasks.svelte` 的 `.board-6` + 110/64/60rem 三步阶梯全被 `.board` 的 `auto-fit`（写在后面、同特异性）压住 ⇒ 看板一直"有几个状态就几列"，样式表写的却是"固定六列"。删的是规则不是行为；app.css 里管着不存在类的 `.board-4`（靠 `!important` 生效）一起删。新增判据"断点只有四级"（`app.css` 正好四块、全站禁 `max-width`/`min-width` 写屏宽、页面不许有未登记断点）。实测：960 → 32px，959 → 16px。`check` **2159 全绿**、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D192**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.2.3 |
| **把剩下的截断写法全收了（D191）**（2026-11，✅ 已完成） | D190 棘轮记的 25 处全收进 `.ellipsis`（棘轮 27 → **0**，判据改成"一处都不许"）。分布在 15 个文件；收法一律"规则里删三条、markup 加 class"，`flex`/`min-width`/`flex-shrink`/字号留在原处。两类"看着一样其实不一样"的**没动**：`.fv-table` 用 `white-space: pre`（不是 `nowrap`，配合 `max-width: 24rem` 单独成立）、`WorkDirTree` 靠 `min-width:0`+`flex-shrink:1` 让名字肯缩。验证：五页逐元素量 `text-overflow`/`white-space`/`overflow` 没一处掉回 `clip`；探针长名字仍 `裁住 true`。`check` 2158 全绿、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D191**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.3 |
| **截断只有一个写法 + 删死令牌（D190）**（2026-11，✅ 已完成） | 量账：那套"让省略号生效"的五行在页面里**逐字抄了 35 次**（8 份连 `display:block`/`font-weight` 都一样），`--fs-2xl` 却在 `:root` 里一处都不用。收成全局 **`.ellipsis`**（五行逐行写了为什么不能省）；8 处改成 markup 加 class；删 `--fs-2xl`。两条新判据：**不许再抄那五行**（变异验证过）+ **旧的三条写法只许少不许增（棘轮 27）** + **每个令牌必须有人用**。`check` **2158 全绿**、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D190**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.3 |
| **demo 补上「排版七条速查」+ 主操作字重补齐（D189）**（2026-11，✅ 已完成） | 回答"这些调整在 demo 里看得到吗"：CSS 逐字同步，高度/内距/密度早在，但**能显形的元素没有**（主屏固定高度且右栏只有 640px ⇒ 行宽上限显不出来）。`ui-demo.html` 主屏之外新增「排版七条速查」六块 + 第二个结论条（主屏 24/24 与七条 6/6 分开）。**判据当场抓到真缺陷**：`⑥` 量到 "主操作" 的字重是 **400**——D181 的 600 只写在两条轨道规则里，没进 `.btn--primary` 基类，所以面板底栏/模态框底栏/表单底栏的主操作都不是 600。已收进基类；探针 `btn.uniform` 补上字重判据。⚠️ 第一版删多了导致顶栏主操作变透明底，探针当场红。`check` 2156 全绿、`probe:layout` 591 全绿、demo 24/24 + 6/6 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D189**；看得见的那一半是 [`./design/ui-demo.html`](./design/ui-demo.html) |
| **排版总表 + 文档与令牌机器比对（D188）**（2026-11，✅ 已完成） | 回头查文档发现**令牌表已经漂了**：那行「`--ctl-h` 1.9rem · `--ctl-h-sm` 1.5rem」在 D181/D182 之后不存在了。改：`ui-style.md` 开头新增 **§0.1「排版七条」总表**（14 行，主题/令牌/px/谁用它/细则节），把散在四处（§2.1.1、§2.1.2、§2.2.1、§2.2.2、§2.3.1、§2.9.1、§2.9.2）的规则收成一张表；令牌表三行过期值改掉。并加一条判据：**总表的 px 必须等于 app.css 令牌真值**（脚本展开 `var()`、算 `calc()`、rem 折 px；变异验证：把 30 改成 38 当场红）。`check` **2156 全绿**、`probe:layout` 591 全绿、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D188**；总表在 [`./design/ui-style.md`](./design/ui-style.md) §0.1 |
| **"两个东西并排"只有一条规则（D187）**（2026-11，✅ 已完成） | 标准化第 7 项（栅格）。这条栅格原来在**四处各写一份**（`.card-grid` gap 16、`NewAgentForm` gap 12、`AgentDetail` **逐字抄一份**、沉淀页等价写法）。收成两个全局类：`pair-field`（字段对，等宽两列 + 12）/ `pair-card`（卡片对，等宽两列 + 16），区别只在间距；窄屏（≤60rem）一律塌成一列。两处 `.card.agent-card` 只剩"卡片这张皮"。判据 `grid.pairField`（两等宽列 + gap 12 + 元素上真带全局类）。`check` 2155 全绿、`probe:layout` **591 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D187**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.3.1 |
| **一段话的行宽上限（D186）**（2026-11，✅ 已完成） | 标准化第 6 项。2200px 窗口下详情栏 1658px、正文一行约 **115 个汉字**。`--measure: 40rem`（640px ≈ 45 汉字一行）加在 `.markdown` / `.view-intro p` / `.bubble.agent`（气泡上限必须放气泡上，否则成"横贯整栏的色带 + 左边一截字"）。只管连续成段的文字：表格 / 列表 / 卡片跟栏走，代码块自己滚；不居中。判据 `type.measure`（宽度 ≤ 640 且真窄于栏宽）。`check` 2155 全绿、`probe:layout` **590 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D186**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.2 |
| **正文档只有一个字号（D185）**（2026-11，✅ 已完成） | 标准化第 4 条。界面正文 14，但 **agent 产出的正文是 13**（`.markdown` 与 `ChatBubble` 的 `.bubble` 各写一份），读得最多的那块反而比按钮旁说明还小。三处一起提到 14（同一气泡里"纯文本"与"渲染的 markdown"分属两个文件，只改一处会出现两种字号），顶栏语言下拉 12 → 13。四档写全：正文 14 / 说明与控件 13 / 元信息 12 / 标签 11。判据 `type.bodySame`（量"等于 body"，不是写死 14；空态时用同构临时宿主取样）。`check` 2155 全绿、`probe:layout` **589 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D185**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9.1 |
| **行级密度只有两档（D184）**（2026-11，✅ 已完成） | 标准化第 3 条。先量：三页 `.list-row` 都 64、表格 `td` 12/12、`th` 8/8 —— 这两档本来已经一致，所以这条**不是改数，是把数写成规则并用令牌钉住**（否则某一页偷偷写 56px，三页就各长各的）。紧凑档＝表格（`--pad-cell` 12 / `--pad-cell-head` 8，表头紧一档是有意的），标准档＝列表行（`--list-row-min-h` 64 / 行内 8）；分组标题行的 12/4 不在两档里。判据 `density.listRow` + `density.cell`（后者取样要跳过分组标题行——第一版没跳就红了）。`check` 2155 全绿、`probe:layout` **588 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D184**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.2.2 |
| **内距只有四级：页面 / 面板 / 浮层 / 行（D183）**（2026-11，✅ 已完成） | 标准化第 2 条。面板级（栏头/面板/详情栏）头 16/24/12、体 16/24、脚 12/24 已经一致，但**浮层**（抽屉/模态）是另一套：头少"下 12"、体是 24/24。两者是同一级东西却各一套数。收成四条令牌 `--pad-page` / `--pad-frame-head` / `--pad-frame-body` / `--pad-frame-foot`，`.main`、面板六处、浮层六处全部改引用同一套 ⇒ 浮层与面板逐条相等。窄屏统一收法：页面级 24/32→16、面板级只收左右。两处例外写进文档（列表栏 body 横向 8、新建任务 `create-body`/`create-head`）。判据 `frame.paddingSame`。`check` 2155 全绿、`probe:layout` **586 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D183**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.2.1 |
| **输入控件与按钮同一套尺寸（D182）**（2026-11，✅ 已完成） | 布局/排版标准化第 1 条。按钮 30px 之后，输入框还是 40px、下拉 37px —— 「输入 + 浏览…」的行里差 10px。`--btn-h` 改名 `--ctl-h`（控件高度），`input/select` 30px + 13px 字 + `padding: 0 12px`，`textarea` 只跟字号与竖内距（高度仍由 `rows` 定），顶栏图标控件与语言下拉显式取 `--rail-h`。判据 `controls.rowSameHeight`：同一行里输入框 / 浏览按钮 / 提交按钮同高同字号。`check` 2155 全绿、`probe:layout` **585 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D182**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.2 |
| **全站一个按钮高度 + 主操作一个长相（D181）**（2026-11，✅ 已完成） | 使用者：「按钮的类型差别大，一般按钮和顶栏的按钮差异太大，风格不一致」。量出来是**两档**：普通按钮 38px / 14px / 圆角 8；工具条格子 24px / 顶栏 13·栏头 14 / 圆角 4。主操作更糟——顶栏是"加粗 accent 字"，栏头被压成 400 字重 + 淡灰字（**与 ghost 一模一样，等于看不见**）。使用者看对照页后选 **B（主操作实心）+ B1（全站 30px）**：`--btn-h` 30px 一个数（行高凑出来，多行按钮照样能长高）、字号统一 13px、轨道 `--rail-h` 34px、四条轨道格子同高，主操作处处实心 accent + 白字；并清掉 10 颗没进族的裸 `<button>`（它们 38px 高、实心 accent，是"主按钮两种尺寸"的另一半）。探针抓到两处真回归（`.back-to-list` 被 `.btn` 的 `display` 盖掉 ⇒ 栏头 58→105px）。`check` **2155 全绿**、`probe:layout` **584 项全绿**、demo 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D181**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1.1 |
| **按钮的重量词必须带 `btn--` 前缀（D180）**（2026-11，✅ 已完成） | 使用者报「"选择一个目录"里"关闭"等蓝色按钮不太好看」——不是审美，是 D298 改名时**漏了共享包**：`Modal`/`FootFiles`/`ConfirmDialog`/`ChatComposer` 里五颗按钮写的是裸 `ghost`/`primary`/`secondary`/`danger`，而这些名字**没有全局规则**，裸 `button` 的底是 accent ⇒ 全渲染成**蓝底主按钮**（实测「关闭」`rgb(47, 111, 208)`+白字），于是「关闭」「取消」失去"轻"、危险确认**失去红色**。改成按钮族正名，并加两条机器判据：`tests/ui-style.test.ts`（重量词必须带 `btn--` 前缀 + 用到的变体必须有定义；已做过变异验证——把 `btn--ghost` 改回 `ghost` 当场红）、探针 `dirs.modalCloseIsGhost`（真 Chrome 量"透明底"）。`check` **2154 全绿**、`probe:layout` **582 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D180**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.1 |
| **标题层级四级 + 卡片一套壳（D179）**（2026-11，✅ 已完成） | 层级都在用、但没一处写"谁在哪一级"：`h2` 曾是 22px，四个容器各写一遍"压回 17px"；"段内小节"有四种写法（`<h4>` / `.cell-label` / `.proc-head` / `<h3 class="artifact-sub">`），字号同、字色与权重不同；D174 还漏了关于页——6 张卡仍是私有的 `.ab-card`（标题 15px、边框拿填充档 `--surface-2` 当线），两页网格 `.ab-grid`/`.set-grid` 五行逐字相同。现在：页名 15px/淡 ＜ 块名与分段 17px ＞ 段内小节 13px/淡，字号只在 `app.css`（组件不许写 `h2/h3/h4` 的 `font-size`，浮层是唯一例外）；假小节统一成 `<h4>`、看板列头改 `.column-label`；卡片网格 `.card-grid` + 外壳 `.main-panel`，两页同一套。判据：源码五条 + 探针两条（真 Chrome 量四级字号与关于页六卡）。`check` **2153 全绿**、`probe:layout` **581 项全绿**、demo 自检 24/24。（★ 后来：**D194** 浮层那处换成非标题元素、白名单清空；**D197** 分段 h3 压到 15，梯子 lg/md/sm——照旧值改代码会撞判据） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D179**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.9 |
| **三种状态各有两档形状（D178）**（2026-11，✅ 已完成） | 空 / 加载 / 错误三件的**词汇本来就在 `app.css` 一处**，缺的是「放哪 + 什么情况用哪个」：空态 4 种写法、24 处骨架里 20 处带随手内联尺寸、错误有 4 个去处（正文 notice / toast / 字段旁 / `loadError`）而无规则。现在：空态两档语境（`.empty` / `.empty--flush`）、加载态两档形状（`.skeleton` / `.skeleton--block`，宽度一律 100%，20 处内联尺寸全删）、错误态两个去处（「这块数据没拿到」→ 正文 `.notice`；「一次操作的结果」→ toast；字段校验就地）且**不许只弹 toast**；三者一律长在正文、不长在栏头。判据分两层：`tests/ui-state.test.ts` 四条（形状/去处，源码判——加载瞬时、错误要造故障，探针抓不到）+ 探针 `states.emptyInBody`（空态长在哪一层）。判据：`check` **2148 全绿**、`probe:layout` **579 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D178**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.8 |
| **主操作放哪：按族定死（D177）**（2026-11，✅ 已完成） | 使用者问「'保存并运行'按钮的位置是怎么定的？」——规则本来就有（`ui-style.md` §2.6「动作全在栏头」），但只写了 `MainArea` 一族；技能安装 / 工作区设置把保存放 `.main-panel-foot`、新建任务放吸底 `.form-foot`，两条都**没有判据**。选了 **B 案**：不硬统一，而是把族写清并各配判据。新增 §2.6.1.1 族表（`MainArea`=栏头 / `.main-panel` 带表单=底栏 / `.main-panel` 改了就生效=都不放 / 吸底条只给新建任务 / 浮层另一族）+ 跨族红线；探针新增 4 条判据（`skills.panelActions`、`agents.settingsPanelActions`、`chat.settingsActionPlace`、`settings.pageCardsActions`），primary 按**界面看到的重量**算（没写变体的 `button` 也算）。判据：`check` **2144 全绿**、`probe:layout` **578 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D177**；规则在 [`./design/ui-style.md`](./design/ui-style.md) §2.6.1.1 |
| **设置页有了「布局」入口（D176）**（2026-11，✅ 已完成） | D175 把拖宽收成一份实现，但使用者看不见：宽度只在 `localStorage` 里，拖坏了也回不去。新增「布局」卡：列出**全部可拖的位置**（六个列表栏 + 沉淀产物栏，名字复用侧栏词条）与它们的**当前宽度**（没拖过 = 「默认」），每行「恢复默认」+ 卡头「全部恢复默认」。`恢复默认 = 删存档`（默认宽度归 CSS，不在页面上写死一个数）；位置清单只有 `LIST_PANES` 一处，`tests/web-pane-keys.test.ts` 钉住它与视图模板里的 `data-list-key` 一一对应、且存档前缀只许出现在 `pane-resize.ts`。判据：拖到 486px → 卡片 7 行显示 486px 与其余「默认」（按钮禁用）→ 点恢复 ⇒ 键变 null、回聊天页列表栏回到 416px 的 CSS 默认；`check` **2144 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D176** |
| **拖宽收成一个出处（D175）**（2026-11，✅ 已完成） | 列表栏 `list-grip.ts` 与沉淀页产物栏在视图里内联的 `startResize` 是**两份实现**（两套 clamp、两套 window 监听、两套键、两遍"存不上不影响用"）。现在只有 `lib/pane-resize.ts` 一个动作：列表栏无参数（宽度进 `--list-w`），产物栏带参数（`--artifact-w`、`rightWidens: false`、接管标记里的 `.pane-resizer`）。键统一 `agentdeck.pane.<name>`，**老键照读再搬迁**（`agentdeck.listW.*` / `crystallize.artifactW`）；探针清理两种键。判据：老键 520 读回 520px 且老键被删、拖动 520→600 且刷新仍 600px、产物栏 448→508（方向正确）、`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D175** |
| **设置的形式回到一处（D174）**（2026-11，✅ 已完成） | 查下来控件层是同一的，但**行 / 并排行 / 卡 / 分段四层各家自写**：`.field`（9 个组件）vs 包裹式 `<label>`（设置页 5 处）vs `.voice-field`；`.voice-row` / `.proxy-row` / `.workdir-row` + 两处内联 flex；设置页私有 `.set-card` / `.set-block` vs 面板 `.main-panel` / `.drawer-section`。而 `ui-style.md` §2 早就写着用 `.field` / `.main-panel` —— 这一批**让代码回到文档**（+ `.field--compact`、`.field-row` 两个档；顺带修掉 `.set-card` 拿填充档 `--surface-2` 当边框）。判据：设置页 3 卡 4 段 5 字段 5 个 `label[for]` 全就位、`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D174** |
| **配色：外框再退一层（D173）**（2026-11，✅ 已完成） | 外框（顶栏 + 侧栏）底色换新令牌 `--rail`（亮 `#e2e7ee` 对白面 1.24 / 暗 `#0a0c10`）。牵动三处：① 外框一深，内容面那两档填充在上面只剩 1.02/1.03 ⇒ 导航改用自己的 `--rail-hover`（1.13）/ `--rail-selected`（**一颗白药丸** 1.24）；② 外框里的线（顶栏底边、侧栏右缘、`--page-sep`、`.page-actions` 轨道）换成 `--line-strong`（`--line` 在那儿只剩 1.15）；③ 外框上的幽灵按钮 hover 也不是 `--surface-hover`。判据：亮/暗两套都量了（亮 `rgb(226,231,238)`、暗 `rgb(10,12,16)`）；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D173** |
| **配色：顶栏也退一层（D172）**（2026-11，✅ 已完成） | 顶栏 + 侧栏连成 **L 形外框**（同一个 `--bg`），白只留给内容 ⇒"边框归灰、内容归白"。D171 只退了一侧，顶栏左格压在灰侧栏上方却更亮，看着像贴错层。顺带确认：顶栏"主操作"是工具条轨道里的一格（只有文字用 accent），不是实心按钮，灰顶栏上更清楚。判据：`topbarBg` = `sidebarBg` = `rgb(246,247,249)`、两个内容栏仍白；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D172** |
| **配色：侧栏退一层（D171）**（2026-11，✅ 已完成） | D170 之后主区与顶栏全白、整页没层次。侧栏改用页面底（`--bg`）：**导航 = 灰、内容 = 白**。灰只能放最左边（边缘），不能夹在主区两栏中间——D169/D171 是同一件事换个位置。侧栏内的选中底（1.16）与 hover（1.13）本来就照"贴页面底"调的，读数最高。判据：侧栏 `rgb(246,247,249)` + 竖线、三个内容栏都白、选中项 `rgb(226,231,238)` + accent 左条；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D171** |
| **配色：两栏收成一张纸（D170）**（2026-11，✅ 已完成） | 使用者看过 D169（右白左灰）之后：「中间的列表和右边的主区颜色有点不协调」——主区成了 **侧栏白 → 列表灰 → 详情白**，那片灰是夹在两片白中间的"槽"。改口：`.split-layout .list-pane` 也给 `--surface` ⇒ 侧栏 / 列表 / 详情一张纸，靠线分开。顺带读数更高：行间线 1.43、选中底 1.24、hover 1.22（本来就照灰底调的）。沉淀页第三栏仍留灰。判据：实测四个栏底都是 `rgb(255,255,255)`、行间线与把手发丝线仍在；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D170** |
| **配色：右栏白面（D169）**（2026-11，✅ 已完成） | 最后一档是 `--bg` vs `--surface`（1.07）。抬 `--bg` 会把填充档（1.16）与 hover（1.13）的余量挤没，所以换**结构**：`.split-layout .detail-pane:not(.artifact-pane)` 给白底 ⇒ 导航/列表 = 灰底、读内容那一栏 = 白面；`--bg` 一字未改。沉淀页第三栏（产物/预览）刻意留灰。不留接缝：栏头吸顶底色本来就是 `--surface`（D156）。判据：实测 `detailPaneBg` 与 `detailHeadBg` 同值 `rgb(255,255,255)`、列表栏仍在页面底、把手发丝线在；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24。不认只要删 6 行规则 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D169** |
| **配色：填充档（D168）**（2026-11，✅ 已完成） | 承接 D167 的另一半：`--surface-2`（选中行 / 次级块 / 只读框底）贴页面底只有 **1.06** ⇒ 选中态全靠一圈 accent 边框在说话。抬到 **1.16**（对面板 1.24）；两条纪律：选中必须比 hover（1.13）重、暗色方向相反（"越亮越重"，旧值让 hover 比选中更显眼）。判据：真 Chrome 里点一行实测 `activeBg rgb(226,231,238)` + 边框 accent；`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24。⚠️ `--bg`（页面底 vs 面板 1.07）刻意没动——那要动的是"详情栏该不该是白面板"这个结构问题 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D168** |
| **配色：分界读不出来（D167）**（2026-11，✅ 已完成） | 使用者：「我发现现在的配色让分界不明显，想做些调整」。先量了"demo 与产品到底一不一致"：**一致**——demo 的 `<style>` 就是 `app.css` 逐字副本，27 个颜色令牌里 25 个逐字相同（差 2 个是构建把 `0.08` 压成 `.08`）。所以问题在产品这一层：四条界线全挤在 <1.2 的对比带里（行间线 1.18、选中底色 1.06）。改：线抬深（`--line` **1.34**、`--line-strong` **1.59**，暗色 1.47 / 1.90）+ 列表与详情之间补一条常驻发丝线（`.split-grip::after`，画在 6px 缝正中，可拖性不变）。`check` **2142 全绿**、`probe:layout` **574 项全绿**、demo 自检 24/24 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D167** |
| **编排运行中栏没滚动条（D166）**（2026-11，✅ 已完成） | 使用者：「编排任务的卡片 多个卡片导致很高，也没有显示出滚动条来」。根因：`.wf-run-main` 是 `overflow:hidden` 的三列网格，三栏里只有左右两栏写了 `overflow-y:auto`，**中栏（卡片树）一条样式都没有** ⇒ 卡片越多越高、外层直接裁掉；加上 grid 子项默认 `min-height:auto`（不肯缩）。修：中栏 `overflow-y:auto` + `min-height:0`，三栏与容器都补 `min-height:0`。判据：探针新增 `tasks.wfRunScrolling`（现造编排+跑一次+路由直达运行画面，量中栏是滚动容器且高度不超容器）。`check` **2144 全绿**、`probe:layout` **574 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D166** |
| **下拉只留能用的（D165）**（2026-11，✅ 已完成） | 使用者：「沉淀起草者不应该显示出来（入口没有勾对话）」+「显示名称，如果是内置智能体，后面括号增加『（内置）』」。① 推翻 D145 的"显示但置灰" ⇒ 两处下拉**只列能用的**（聊天：助手/生成者/编排生成者；任务：助手），**没有 disabled 项**；`blockedChatExecutors` / `blockedAssignees` 与两条原因文案一并删除。② 新增 `memberLabel()`，平台成员显示成 `名字（内置）`，聊天那张名字表一处定义共用。判据 +3（含探针 `chat.executorOptions` 与重写的 `newtask.agentOptions`）。`check` **2142 全绿**、`probe:layout` **573 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D165** |
| **复制改成新建 + 查重（D164）**（2026-11，✅ 已完成） | ① 删掉 `POST /api/agents/:id/copy`——复制不再"一按就多一条"，改成**带预填的新建表单**（拉详情拿 `rawInstructions` 原文 → 页面算唯一名字 → 切到正在新建 → 点创建才落库，能取消）。② 新建与改名**同一函数**查重名（`agent_name_taken`，点名撞的是哪一条；改成同名是 no-op）。探针那条真的点了一下复制：表单打开、名字预填「原名（副本）」、**取消后条数不变**。`check` **2140 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D164** |
| **编排重名歧义（D163）**（2026-11，✅ 已完成） | 使用者问「自建和内置都有叫『助手』，编排找的是哪个？」——引擎原来 `agents.find(name)` **静默取第一个**（≈ 更早创建那条），而名字从来没有唯一约束 ⇒ 能配出来的"看起来生效了"的二选一。现在 `resolveWorkflowAgent()` 把"不存在 / **重名歧义（点名是哪几条）** / 不可引用"分开，**引擎解析与采纳校验同一句话**；错误码向后兼容，只有歧义用新码 `workflow_code_ambiguous`。判据 +10（含"真造两条同名 ⇒ 400"）。`check` **2144 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D163** |
| **两个真 bug（D162）**（2026-11，✅ 已完成） | ① 「还有 3 个有『内置』字样」——`claimSlot()` 只在"新建"分支调用，老工作区的成员被兜底找到却**从不写进表** ⇒ 名字迁移与接入点对齐（都遍历表）永远跳过它们；现在 ensure 之后**统一认领**。② 「内置助手不能被设默认」——按钮条件里带 `!readOnly`，而"设成默认"改的是**工作区设置**，与只读无关；整排动作按 §2.6 重排，「设为默认」与「复制」提到分支外。判据 +3（老形态端到端 / 平台成员可设默认 / 探针不再钉"正好两颗"）。`check` **2134 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D162** |
| **内置助手 + 名字去后缀（D161）**（2026-11，✅ 已完成） | 三件：① 新增内置「助手」（槽位 `assistant`，`chat`+`task`+`workflow` 三项全开、记忆开）并**把它设为默认**——原来「助手」是首启播种的普通 agent，删掉后默认会悬空；默认由对账设，只在"空/悬空/不合格"时写，不覆盖使用者的选择。② 「设为默认」要求**同时**有 `task` 与 `chat`（只有任务的话接得了活却聊不了）。③ 内置成员名字去掉「（内置）」后缀（`沉淀起草者（内置）` → `沉淀起草者`），靠列表分组 + 详情徽标 + `data-slot` 区分；老工作区由对账一次性改名。`check` **2134 全绿**、`probe:layout` **572 项全绿**。⚠️ 一处判据如实收窄：平台成员只读 ⇒ 没法再通过 PATCH 给它造记忆行，"行内改删/置顶锁定"改成有行才判 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D161** |
| **复制替掉两颗按钮（D160）**（2026-11，✅ 已完成） | 使用者：「内置智能体不应该有『恢复默认值』和『改为普通智能体』，或者可以有一个『复制智能体』…自建也能复制」。新增 `POST /api/agents/:id/copy`：任何智能体 → 一条**自建副本**（名字补「（副本）」、指令抄原文、技能只留库里还在的、**不抄**记忆条目与独有技能、不继承 `action:` 入口）。`detach` 与 `restore-default` 两条接口整条删除（复制严格覆盖前者；后者由启动对账接手），平台成员详情只剩「复制」+「关闭」两颗。判据：新增 `agent-copy.test.ts` 6 条（含"悬空 skill id 被滤掉"）+ 探针 `agents.copy`。`check` **2128 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D160** |
| **设为默认搬进栏头（D159）**（2026-11，✅ 已完成） | D156 留的那条判断题，使用者选了"② 挪进详情栏头"。原来它是带文字的按钮挂在**每一行右侧**，而范例只有一种行内动作（1.75rem `×`）。现在行 = 标题 + 副行（严格按范例），「设为默认」在右栏栏头、按权重排在「保存」之前，失败进详情页的 `.notice bad` + 成功 toast。探针那一节重写（选中行 → 点栏头），新增"行内真的没有了"与"它不是主操作"两条判据，删掉四条随行内按钮失效的量法。`check` **2131 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D159** |
| **换人时清临时状态（D158）**（2026-11，✅ 已完成） | 使用者报的 bug：「点改名后选中其他智能体，还保持在改名状态」——`draft` 早有"草稿属于某一个人"的作废块，但**临时 UI 状态没跟上**：`renaming` 还是 true ⇒ 标题栏挂着上一个人的改名输入框。顺查出同类四处：`consolidateOpen`（合并对话框里是上一个人的记忆）、独有技能编辑器（正文是上一个人的，保存会写进新的人）、`memNewText`、`memPreview*`。一并清掉。判据新增 `agents.renameOnSwitch`，量界面（输入框消失 / 标题是新那条 / 无「（未保存）」残留），并要求"改名态真的进去过"——否则点了没反应也能全绿。`check` **2131 全绿**、`probe:layout` **576 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D158** |
| **栏头副题归位（D157）**（2026-11，✅ 已完成） | 使用者：「『CLI：default · 记忆 0 条 · 0 个技能』的位置不对，放副标题的位置？」——它跑到**动作那一格**去了：`.detail-head` 是两列网格，标题/副题/动作是三个并列子项 ⇒ 副题占了第 1 行第 2 列、动作被挤到第 2 行。`MainArea` 在 D139 就包了 `.detail-head-main`，智能体页自己渲染栏头所以漏了（D156 记的结构偏离的可见后果）。改法：包进 `.detail-head-main`（与 MainArea 同一契约）。新增判据 `agents.headBarLayout`：副题对齐标题 / 在下方 / 动作在右列 / 同一行——这四条以前一条都没量过，所以从 269 批活到今天。`check` **2131 全绿**、`probe:layout` **575 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D157** |
| **智能体页对照范例体检（D156）**（2026-11，✅ 已完成） | 使用者让"全面检查智能体页是否符合 `ui-demo.html`"。列表栏一侧全合规，问题在右栏与"没人守的规范"：① 详情栏头长在 `.pane-body`（滚动容器）**里面** ⇒ 正文一滚标题与「保存/删除」一起滚走（已改成吸顶 + 底色）；② 窄屏**没有** `.back-to-list`，只能靠「取消」（语义是"放弃改动"），而侧边栏那一项在选中态下是空操作（已补标准返回按钮）。另把 `emptyFiltered` 按规范写全，并**补三条此前没有判据的规范项**：栏头不跟正文滚 / 窄屏返回按钮 / 长名字行仍单行（为它造了长-短两条夹具；实测 64px 合规）。`check` **2131 全绿**、`probe:layout` **574 项全绿**。留一条判断题待定：行内「设为默认」是带文字的按钮，和别页的 1.75rem `×` 不同形 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D156** |
| **徽标与死接口（D155）**（2026-11，✅ 已完成） | 使用者：「智能体的徽标就不显示了吧，都是智能体」→ 列表行与详情页的「智能体」徽标都删了（一枚人人都有的徽标不区分任何东西；"是哪一条"名字里就有）。使用者接着问「智能体生成者（内置）为什么有 2 个平台动作？」→ 查出来其中一个是**死接口**：`agent-draft`（"写岗位卡那条 run"）从没有任何代码产出过，写岗位卡发生在普通聊天 run 里。删掉后两个生成者都只剩各自的「确认…」。配套加了 `alignMemberEntries()`：平台成员的 `entries` 是注册表派生的，启动时对齐（只动平台成员，用户的一个字不碰）。`check` **2131 全绿**、`probe:layout` **571 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D155** |
| **槽位表挪到平台侧（D154）**（2026-11，✅ 已完成） | 使用者追问三层后选 E："槽位→记录"这个映射是**平台的知识**，不该写进记录的属性。现在 `Workspace.platformSlots` 存"哪个槽位是哪条 id"，新建的平台成员**只写 `owner` + `entries`**（不再写 `builtin`/`builtinKind`），认人一律走 `resolveSlot()`（老数据才回退老字段），`findBuiltinAgent` 删掉（不留"按老字段找人"的后门）——「半内置」这种"写坏一半"的形态从数据形态上消失了。⚠️ 过程中撞出真缺陷：`syncDrafterSkillMount` 的槽位参数一度默认成空表 ⇒ 每次对齐挂载都新建起草者（e2e 量到 **48 个同名起草者**），已修并加三条幂等判据。`check` **2130 全绿**、`probe:layout` **574 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D154** |
| **入口显示动作（D153）**（2026-11，✅ 已完成） | 使用者：「感觉不需要显示『类型』，把『入口』、把 entries：Action 显示出来如何」。整格删掉「类型 / 岗位」（连样式与 8 条专属词条），信息搬进「入口」：三个勾选框（锁着）+ **平台动作徽标**（起草技能 / 整理记忆 / 写岗位卡 / 确认生成 / 确认采纳，`title` 挂 `action:<id>` 原始值）——`action:` 那一半接入点以前界面上一个字都没有。探针两条判据换证据不换意图，并去掉一个"没人读的高度比较"。`check` **2128 全绿**、`probe:layout` **574 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D153** |
| **岗位兼职收尾（D152）**（2026-11，✅ 已完成） | 使用者问「为什么还有岗位的概念呢？」——它今天只该剩"我是哪一条出厂成员"这个身份（平台流程按它找人）。但界面还有三处拿 `builtinKind === undefined` 当"能不能当执行者"用（默认执行者 / 新对话兜底 / 被扣住的 skill），今天**碰巧**一致，一旦某条成员的 `entries` 里有 `task`/`chat` 就分叉。现在 `canChatAgent()` 是唯一判据，默认执行者读 `hasEntry(a,'task')`；详情那一格的标题「岗位」改「类型」（这个词会让人以为它是能力开关，且「身份」与指令的 ② 撞词）。字段改名不做（动协议+迁移，收益只是词汇）。`check` **2125 全绿**、`probe:layout` **574 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D152** |
| **入库机械闸（D151）**（2026-11，✅ 已完成） | `skill-exec-check.ts` 自审核 run 退场后**没有调用方**（`server.ts` 里三个只有 import 的函数 = 死接口）。按设计稿落到「确认入库」：`fail` ⇒ 400 逐条点名，`skipped`（没装 python3）**不算不通过**。三个坑都避开了：查的是**要入库的那一份**（请求里的 files 落临时目录，不读磁盘草稿目录）、查的是**技能自己的目录**（起草者可能把 SKILL.md 写在子目录，直接查整棵树会误拦正常技能）、越界路径（`..`/绝对路径）写不出去。顺带删了 `renderExecCheckMarkdown`（写给已退场审核 run 的 prompt，留着又是死接口）。`check` **2116 全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D151** |
| **detach（D150）**（2026-11，✅ 已完成） | 设计稿 §7 的最后一块："我只想改一下起草者的口吻"——平台成员只读，没有正规出口就只能手改数据。四步：① 引用检查（对话/任务/默认/编排引用/历史 run）**在写库之前**算，摆进确认框；② 原子改写 `owner=user` + 三项入口 + **摘掉 `builtin`/`builtinKind`**（不摘，下次启动会被对账认领回平台，一声不响）；③ 复用 `ensureBuiltinAgents` 立刻补位；④ 影响面照实说（对话不变、动作搬新条、编排引用从"会被拒"变成"开始生效"、历史 run 不删）。探针顺手补上一个老空洞：`builtinDetailButtons` 等三个事实从来没人读。`check` **2112 全绿**、`probe:layout` **574 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D150** |
| **启动对账收口（D149）**（2026-11，✅ 已完成） | 启动时那八段"每次都要做一次"的事原来散在两百行里，**顺序**只写在注释里——而其中三条是真不变量（属性写回必须在老字段清理之后、技能挂载必须在成员对账之后、引用扫描必须在属性写回之后；反了会产生"没东西可清"或"挂给不存在的人"这类静默错误）。现在顺序是**数据**：`RECONCILE_PLAN` 写八步与各自 `needs`，`reconcileStartup()` 按它跑并**逐步自检依赖已跑过**（挪错顺序直接抛）。判据 8 条，含"真跑一遍后四个成员都带 owner+entries"与"跑两遍不重复动手"。`check` **2107 全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D149** |
| **动作注册表（D148）**（2026-11，✅ 已完成） | 设计稿 §4 那张表终于落地：五个平台动作（`skill-draft` / `memory-tidy` / `agent-draft` / `agent-commit` / `workflow-commit`）各一行，写清执行者、素材、产出、采纳路由与关卡。真正的收益是**去掉一处重复**——`MEMBER_ACTION_IDS` 与 `PLATFORM_MEMBER_ENTRIES` 里的 `action:` 原来是两处手写、漏改不报错（症状："成员有这条动作，却谁也不许调它"），现在全部从表派生；素材文件名也改为从表 import（`server.ts` 里 3 处字面量删掉）。判据 11 条，核心是**表与代码不许两张皮**（路由改名不同步就红、产出目录必须在代码里出现、代码里不许再有裸的 `'transcript.md'`）。`check` **2099 全绿**。⚠️ 连带查实：`runSkillExecCheck` 那三个函数在 `server.ts` **只有 import 没有调用**（它服务的评审 run 已退场），去留待定 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D148** |
| **界面判据收口（D147）**（2026-11，✅ 已完成） | D145 的判据只落在 daemon 侧，界面上还有 8 处照旧写 `agent.builtin === true` ⇒ 半内置（`builtin` 在、岗位残缺）服务端判 `user`（能改能删）而界面判只读，**看着能改、实际改不了**。现在 `lib/members.ts` 的 `isPlatformMember()` / `isHalfBuiltinAgent()` 是界面唯一口径（推法与 daemon 的 `ownerOf()` 逐条一致），「设为默认」改读 `hasEntry(a,'task')`（"能派活"与"能当默认"从此同一句话）；半内置行加「配置损坏」徽标（能改能删，只是要说出来）；顶栏加一颗**置灰的「新建平台成员」**（D145 拍板"显示但置灰"）。判据：`members.test.ts` 9 条 + 探针 `agents.pageActions`；`check` **2088 全绿**、`probe:layout` **572 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D147** |
| **入口可配（D146）**（2026-11，✅ 已完成） | 使用者：「改了吗，我新建智能体，怎么没看到选项呢」——D145 拆出来的 `entries` 只活在服务端判据里，界面上只有平台成员那半边看得见。现在 `POST` / `PATCH /api/agents` 都收 `entries`（校验一处 `parseUserEntries`：不传 = 三项全开、次序规范化、`action:*` 全拒、**一个都不留也拒**），详情接口一并回 `owner`/`entries`；新建表单与详情编辑态**都**有「入口」三项（对话/任务/编排，默认全勾；平台成员锁着也照样显示）。判据 11 条，含两条**行为**用例（取消 `task` 就真的派不了活 / PATCH 不能绕过值域）与一条探针判据 `template.formEntryOptions`。`check` **2079 全绿**、`probe:layout` **571 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D146** |
| **平台成员属性化（D145）**（2026-11，✅ 一期已完成） | 使用者：「我不想用岗位这个属性来做很多不同分支，想脱离出一些单独的属性来配置」。`builtinKind` 原来一个字段既当**身份**又当**能力开关**，每加一个岗位要在七八处判据里补一次 `kind === 'x'`，加漏不报错（D135 那两只真缺陷就是这么来的）。现在拆成 `owner: 'platform' \| 'user'` + `entries: string[]`（`chat` / `task` / `workflow` / `action:<id>`，`action:` 的 id 复用 run 的 `subject.type`），`builtinKind` 只剩"我是谁"；`apps/daemon/src/platform-member.ts` 是唯一那张表与唯一那组判据函数（`canChat` / `canBeDispatched` / `canBeReferencedByWorkflow` / `canBeCalledByAction`），每条判据**只读一个属性**。老数据启动时补齐并写回一次；**半内置**（`builtin` 但没有认得出的 `builtinKind`）归 `user` 并点名报出来。界面上不可选的平台成员**显示但置灰**（不再从下拉里滤掉——列表长度不能随身份变）。判据：`check` **2068 全绿**、`probe:layout` **570 项全绿**（`newtask.agentOptions` 改成"出现但全置灰且带原因"）。二期：动作注册表、`detach`、四份 `ensure*` 合成通用对账 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D145**；设计稿 [`./design/platform-members-design.html`](./design/platform-members-design.html) |
| **内置岗位收尾（D144）**（2026-11，✅ 已完成） | 使用者问「内置智能体有好几个类型…有什么区别」→「处理」。三件事：**（a，真缺陷）** 启动对账的日志清单**漏了「编排生成者」**（D135 加了岗位没跟日志，它建出来时一行日志都没有）；抽成 `builtinAccountingRows()` 并加判据**按 `ensureBuiltinAgents()` 的返回键逐项核对**（红检过）；"全量对账三件套"测试改成**四件套**。**（b）** 「记忆整理者」**不**抽平台技能——它的规范已完整写在身份里且早有测试钉着，抽出来只会让规范两处各说一半。**（c）** `memory-tidy.test.ts` 的条数/字数上限改成从常量派生（改常量漏改指令会直接红）。判据：`check` **2060 全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D144** |
| **编排生成者知道 API 了（D143）**（2026-11，✅ 已完成） | 使用者：「"编排生成者（内置）"里面并没有描述 API 的细节，它怎么会知道怎么写编排呢」。原来它只有五行伪代码，缺签名（`parallel` 返回**数组**、`loop` 第三个参数可给 opts）、`{{task}}` 的含义、Reply 形状、**把关者必须会判**、人判配 `reuseOutput`——照猜必错。照生成者那条分工（D111）把 API 交给它的**独有平台技能** `orchestration-authoring`（签名表 + 四种可抄形状 + 五条坑），启动时播种、不进技能库、走同一注入通道；指令里补"动笔之前照它写"。判据 7 条，含"**正文里每段 ```js 都能被 `validateWorkflowCode` 编译通过**"与"老工作区能升到新版（旧默认收进 HISTORY）"。`check` **2059 全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D143** |
| **副行基线（D142）**（2026-11，✅ 已完成） | 使用者：「定时任务里面…'最近 15 小时前'和'已触发'和前面的文字高度没对齐，有特殊处理？」——没有特殊处理，是 `align-items: center` 对齐了**盒子**而不是文字（实测低 3px）；更隐蔽的一层是 `.badge` 用 `inline-flex` + `::before` 圆点，flex 容器的基线取第一个子项（圆点没文字 ⇒ 用它的下边缘）⇒ 徽标本身低 1.9px。现在：`app.css` 新增 `.list-row-sub`（基线对齐，六页共用）、`.badge` 改 `inline-block` + 内联圆点、任务的 `.stage-tag` 改成 `.badge` 的变体。探针新增 `skeleton.subBaseline`。判据：`check` 全绿、`probe:layout` **570 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D142** |
| **列表行分界（D141）**（2026-11，✅ 已完成） | 使用者：「目前列表的内容只有选中才有框，没选择的时候，看不清楚分界」。原来靠 `.list-stack` 的 `gap: 4px` 分段——4px 空隙在静止状态什么也读不出来。现在 `gap` 回到 0、行间画一条 `--line` 发丝线（`.list-row + .list-row`，画在相邻行的上边，第一行不画），hover 底色与选中方块不变。⚠️ 这条规则只能放 `app.css`：放进 `ListRow.svelte` 的 scoped 样式会被 Svelte 剪掉（构建产物里实测没有）。判据 `skeleton.listBox` 改成量"`gap`=0 + 相邻行一条 `--line` 边线、第一行没有"。`check` 全绿、`probe:layout` **569 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D141** |
| **分组头改形（D140）**（2026-11，✅ 已完成） | 使用者两轮：「列表分组 的头和内容的颜色太接近，看不清楚分割」+「字符大小也不合理，头的字体比内容的字还小」。D137 的"淡字一行"用了 12px + 正文色 ⇒ 组头读起来就是"一行缩小的内容"。现在改成**分段带**：整行铺 `--bg` 底色、字号与行标题同级（14px）、组名 600 但字色淡一档（`--text-dim`），计数留在 12px。底色故意不用 `--surface-2`（那是选中行底色，同色会让选中行被读成组头）。探针 `skeleton.groupHead` 扩了三项等式（字号 ≥ 行标题、底色 ≠ 行、≠ 选中行）。判据：`check` 全绿、`probe:layout` **569 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D140** |
| **主区栏头修正（D139）**（2026-11，✅ 已完成） | 使用者：「定时任务 主区的 Title 细节有问题，和 demo 不同，默认是 2 行呀」。查出两个叠在一起的缺陷：**`MainArea` 的 `headClass` 默认值是 `'pane-head'`**，而 `.detail-head` 的那一套（两列网格 / 动作轨道 / 标题省略号）全挂在 `.detail-head` 上 —— 只有显式传过的两页拿到它，**智能体 / 编排 / 定时任务三页一直在用 `.pane-head`**（所以"跟范例完全不同"）；外加 D138 我给定时任务传了一个"表单态什么都不渲染"的 `sub` snippet ⇒ 空 `.detail-sub` 多占一行空白。改法：默认 `headClass='detail-head'`、标题+副题包进同一个格子（动作不再跨行对齐）、副题只在有内容时传、返回按钮不拉满整行；探针新增 `schedules.headFormSingleRow`（不依赖夹具）。判据：`check` 2052 全绿、`probe:layout` **569 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D139** |
| **逐页体检列表页规范（D138）**（2026-11，✅ 已完成） | 使用者：「你再检查所有页面，有哪些不符合这个规范的」。查出 **4 处真不符合 + 2 处判据缺口**：定时任务页右栏**手搭**（没用 `MainArea`）、`.with-detail` 恒写导致**窄屏无出口**（D133 在编排页修过的同款）、空态写「还没有定时任务」是**假话**；沉淀页标题缺五件套三件（字重 400）、辅助行大一号且没写字色；远端两页三处 `<ul>` 没重置。判据缺口：`LIST_PAGES` 里**没有「沉淀」**（所以它的偏差一直没被发现）、定时任务页没有窄屏判据。全部修掉并补上三条判据（`schedules.narrow` / `schedules.pickEmpty` / `skeleton.subRow`），六页现在比同一批等式。判据：`check` 2052 全绿、`probe:layout` **568 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D138** |
| **列表分组标准化（D137）**（2026-11，✅ 已完成） | 使用者问：「列表做有支持分组，这部分有标准化吗？」——**没有**：任务页是带边框的卡片按钮、智能体页是无边框淡字行，连 DOM 结构都不同（一个把行套在组里、一个把组头当兄弟），折叠状态一个用 `Set` 一个用 `boolean`，`app.css` 里一条都没有。现在统一成标准控件 **`ListGroupHead`**（淡字一行：chevron + 组名 + 右侧说明与计数）+ `app.css` 的 `.list-group-head` 一族；组头与行**平级**（`<li>` 里不再套 `<li>`），组间分隔线由 `:not(:first-child)` 自动画。探针把三处宿主换名并新增**跨页等式** `skeleton.groupHead`（两页组头同高同字号同字重、都有 chevron、计数贴右、分隔线只在第二组上方）。范例页补了分组示例（「本周 / 上周」，点组头可收起）＋同步脚本 `tools/ui-demo/sync-demo.mjs`。判据：`check` 全绿、`probe:layout` **565 项全绿**、范例自检 23/23 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D137**；[`./design/ui-style.md`](./design/ui-style.md) §2.4 / §2.6 |
| **列表页样式归一 + 样式范例（D136）**（2026-11，✅ 已完成） | 使用者：「检查一下编排列表的风格，先解答为什么你总是记不住风格统一」。编排列表三处不符：`<ul class="list-stack">` 没有重置（`list-stack` 只在定时任务页的 scoped `<style>` 里，Svelte 不跨文件 ⇒ 吃默认 40px 缩进）、没有行距、`.wf-sub` 不收缩。**根因是"判断统一"的东西没覆盖新页面**：探针的跨页对比采样表只有三页（聊天/任务/智能体），新页面只有自己写给自己的判据 = 自证；而定时任务页那次同款缺陷的修法被写进了页面自己的 style，于是下一个用同名类的页面必然再犯。改法：`.list-stack` 进 `app.css`（唯一一处，六页共用）、定时任务左栏改用 `ListPane`（原来栏头 84px + 无搜索 + 有标题）、任务分组视图补组内行距、静态护栏新增"行容器只有一处定义"、**探针跨页采样 3 页 → 5 页**并新增两条等式判据。同时按使用者要求写了范例：**`docs/design/ui-style.md` §2.6**（可照抄的骨架 + 只许写的两块 CSS + 六条"别写"对照 + 自证方式）＋ **看得见的 [`docs/design/ui-demo.html`](./design/ui-demo.html)**（一屏完整页面 + 编号标注 + 三种错的样子；CSS 从真文件逐字嵌入，静态护栏盯着不漂）。判据：`check` 全绿、`probe:layout` **564 项全绿**（新判据当场量出两个真缺陷并修掉） | [`./design/ui-style.md`](./design/ui-style.md) §2.6 / §7；[`./srs/requirements.md`](./srs/requirements.md) §16 的 **D136** |
| **AI 生成编排（D135，编排生成者）**（2026-11，✅ 主链已做完） | 使用者：「之前有设计 AI 生成编排吗？」——查下来只有一句「二期再说」和一个**没人产出的枚举值**（`Workflow.source: 'ai'`）。先出设计（`docs/tmp/workflow-maker-design.md`）再开工，拍板四条：入口在编排页、产物落 `workflow-draft/`、校验语法 + 节点名、运行仍然人点。落地：内置岗位「编排生成者（内置）」(`builtinKind: 'workflow-maker'`，可聊天/不可删/启动对账) + 草稿格式（frontmatter `name`/`summary` + 正文代码，允许 ```js 围栏）+ 两条路由（`GET …/workflow-draft` 读、`POST …/workflow-commit` 采纳）+ 聊天页「确认采纳编排」对话框（名字与代码都可改）+ 编排页「AI 生成…」入口。三道校验里**语法的构造路径**与引擎同一条（`new AsyncFunction` 只构造不调用）；拼出来的 `agent(变量)` **放行**但如实报 `unverifiable`。**探针当场量到两个真缺陷并修掉**：① 聊天页下拉的可选名单漏了编排生成者（进起草态时下拉显示为空）② 「AI 生成…」只在没有历史对话时才生效（有对话的机器上点了没反应）。判据：`check` 2049 全绿（新增 13 条接口层用例，含「采纳的代码**真能跑起来**」）、`probe:layout` **562 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D135**；设计稿 [`./tmp/workflow-maker-design.md`](./tmp/workflow-maker-design.md) |
| **编排 v5**（2026-11，✅ 收口） | **引擎独立成包 `@agentdeck/orchestration`**（与界面/daemon 解耦，hooks 注入）；三层分离（Handle 惰性 / await 执行 / Reply 结果）；原语 5 个（flow/parallel/loop/route/gate——聚合是组合）；惰性嵌套 + reset 递归；严格测试 16 用例 + e2e 49。判据：`check` 全绿 / `probe` 663 | [`./reference/orchestration-api.md`](./reference/orchestration-api.md)；`./srs/requirements.md` §16 的 **D118** |
| **编排真机缺陷第一批（硬闸）**（2026-11，✅ 已修） | 使用者报「在执行过程中用很多BUG」，查真机数据（20 次编排运行 / 449 条 run）量到**失败被当成产出**：执行 run 没跑成时，原语把它返回成 `done` + 一句失败原因 ⇒ loop 把那条 **failed、空产出** 的 run 交给把关者，同一空材料一次判「不通过」一次判「通过」，编排把没跑成的一步当通过继续、运行画面停在 waiting-human。现在：执行失败 ⇒ 抛错（步骤 failed、编排 run failed，原因进 `run.error`）；审核前必过 `checkReviewable`（非 completed / 空产出 ⇒ 不提交审核）。抛错可被使用者 `try/catch` 接住。判据 6 条（引擎 2 + 纯函数 3 + e2e 1）、红检两次；`check` 2584 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D119**；[`./reference/orchestration-api.md`](./reference/orchestration-api.md) §3.5 |
| **codex 帧被 U+2028 撕碎**（2026-11，✅ 已修，P0） | 9 条 run 全死在 `thread/resume（id=2）超时（60000ms）`，日志里 119 条「JSON-RPC 帧不可解析」。根因：`process-tree` 用 Node 的 `readline` 收行，而 readline 把 **U+2028/U+2029** 也当行结束；agent 读的 PDF/网页文本里全是这类字符，塞进 codex 的 resume 响应（实测 1,649,749 字节一行、**118 个 U+2028**）⇒ 一帧切成 119 段 ⇒ 响应拼不回来 ⇒ 超时。现在只按 `\n` 切（`pipeLines`，含 CRLF 与跨块多字节处理）。证据链在 `.cache/codex-resume-wire/`（裸 pipe 1 行 vs 我们的管道 131 行）。判据 5 条、红检过；`check` 2589 | [`./runtime/codex-runtime-design.md`](./runtime/codex-runtime-design.md) §2.1 / §2.3；[`./srs/requirements.md`](./srs/requirements.md) §16 的 **D120** |
| **「编排」页按基本规范重排**（2026-11，✅ 已完成，D133） | 使用者：「全面调整『编排』页的界面，让它页面的基本规范」。体检：这一页**自己一套**——左栏栏头写了大标题 + 一颗「新建」（规范：栏头带只有计数 + 搜索，主操作在顶栏）、右栏手写 `detail-head`（规范：`MainArea`）、删除用 `window.confirm`（规范：平台居中对话框）、运行表单手搭浮层（规范：`Modal`）、**`.with-detail` 恒写**（窄屏一进来列表被藏、右栏空白、没有出口——真缺陷）。改：`ListPane` + `MainArea` + 顶栏动作（新建 / 刷新）+ `askConfirm` + `Modal`，窄屏两态一并修好。判据：`check` 1999 全绿、`probe:layout` **557 项全绿**（编排那组 3 条 → 11 条，按规范逐条量） | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D133**；[`../tools/layout-probe/README.md`](../tools/layout-probe/README.md) |
| **删掉「编排任务」页**（2026-11，✅ 已完成，D132） | 使用者：「去掉『编排任务』页，编排任务现在已经有进『任务』页了」。核实：编排的每次运行都建一条 issue（`source.kind = 'workflow'`），任务页按编排分组列着、点开就是同一个运行画面（`wfRunForSelected` ⇒ `WorkflowRunView embedded`）——两处列同一批数据迟早分叉。删 `views/WorkflowRuns.svelte` + `VIEWS` 那一项 + 侧栏那一项（10 → **9** 项）+ `workflowruns.*` 六个词条 + `wfReturn` store；**旧地址 `#/workflow-runs/<id>` 仍然认得**（解析成编排视图的运行画面并重写成 `#/workflows/run/<id>`）。`GET /api/workflow-runs` 与 `workflowRuns` store 保留（任务页 / 编排历史 / 运行画面都在用）。判据：`check` 1999 全绿、`probe:layout` **549 项全绿** | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D132** |
| **第一句话模版并成两档**（2026-11，✅ 已完成，D131） | 使用者：「还是合并吧，合并后叫『任务』…本质就是在聊天页用『聊天』，在任务页用『任务』」。「编排」那一档的默认与「执行」**除一级标题外逐字相同** ⇒ 并进「任务」；`execute` 在界面与报错里改叫「**任务**」。执行器里那段「顺着 issue / run 查 `source.kind === 'workflow'`」的判定整段删（算出来没人用），`buildBlocks` 的 `defaultKind` 入参也删。老 workspace 的 `workflowTemplate*` 三键留在协议里、**不再被读**（与 `reviewTemplate` 同一处置）。判据：`check` 1999 全绿、`probe:layout` 551 项全绿（页签判据 = 两个：任务 / 聊天） | [`./reference/first-sentence-template.md`](./reference/first-sentence-template.md)；[`./srs/requirements.md`](./srs/requirements.md) §16 的 **D131** |
| **概念退场 S6：收口**（2026-11，✅ 已完成） | 三件事：**老数据**不回填、只在读的时候容忍缺键（`Agent` 不是 `.strict()`；`agent-legacy.ts` 摘 `role` / `allowedActions` / `reviewStandard` 等老键）；**文档**把「执行 → 审核 → 结构化判决 → 有界动作」这条产品链整体改写（D122–D129）；**探针按意图逐条重量**——界面少了三个视图（组 / 工具 / 判决）与三步链，`probe:layout` 里 **118 条判据的宿主没了**，删 96 条随功能退场的、其余改成新契约（新建任务 = 一句话 + 交给谁、看板三列 → 两列、状态筛选重写成「各档互不重叠且合计等于「全部」」），另新写 13 条钉「退场的东西不许长回来」⇒ **551 项全绿**（旧 618 项）。顺手抓到**两个真缺陷**：设置页那个「审核」模版页签（daemon 早就不认 `review` 这一档 ⇒ 点了保存什么都不发生）与两条死词条 | [`./tmp/concept-removal-plan.md`](./tmp/concept-removal-plan.md) §3 S6；[`../tools/layout-probe/README.md`](../tools/layout-probe/README.md) |
| **概念退场 S5：编排归一**（2026-11，✅ 已完成） | 把关者彻底变成一次普通 run：界面的 `findReviewRun` / 反查循环全删，loop 步骤的 `runIds` 现在是**成对的** `[执行1, 把关1, …]`，按对渲染。连带删三处死代码：`trigger` 那个恒假三元、素材打包里永远空的"判决"查找、loop 卡写死的「写作员 / 审查员」（改成显示**这条 run 真正的 agent 名字**）。`check` 1999 pass / 0 fail | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D128**；[`./reference/orchestration-api.md`](./reference/orchestration-api.md) |
| **概念退场 S4：角色**（2026-11，✅ 已完成） | `Agent.role`（执行 / 审核 / 起草 / 沉淀审核 / 整理记忆 / 生成智能体）整条删除；平台自己那几个改成显式的 `Agent.builtinKind`（"是平台的" + "是哪一条"两个一起看）。语义替换：默认执行者、`POST /api/task`、聊天放行、执行者候选 —— 全部从 `role === 'executor'` 换成"**不是内置岗位**"（写**等值**）。首启只播一个通用智能体；岗位卡不再要 `role`（老卡片原样忽略）；老记录的 `role` 在读时**升格**成 `builtinKind`。界面不再问"它是执行还是审核"。`check` 1999 pass / 0 fail | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D127**；[`./tmp/concept-removal-plan.md`](./tmp/concept-removal-plan.md) |
| **概念退场 S3：智能体组**（2026-11，✅ 已完成） | 组当年存在只为回答两件事——**谁审**、**判完允许动什么**——而审核（D125）与动作（D123）都退场之后，它成了纯记账。删的：`AgentGroup` / `GroupMode` / `AgentGroupId` / `Run.groupId` / `Agent.ownerGroupId`、`checkGroupShape`、store 的六个组方法、`/api/agent-groups` 整套 CRUD、`POST /api/runs` 的组展开、界面「智能体组」页（含 `MemberSlotForm`）与导航项、新建任务/定时任务的"组"那一档、整份 `web/groups.ts` 词条、两个能力标志。**老数据**：定时任务的 `executorType: 'group'` 保留可读，触发时记 failed 说清要改选（不静默跳过）。`check` 1997 pass / 0 fail | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D126**；[`./tmp/concept-removal-plan.md`](./tmp/concept-removal-plan.md) |
| **概念退场 S2：审核 run 与判决**（2026-11，✅ 已完成） | 使用者三句话定调：「编排本身没审核 run 的概念」「智能体本身也不分『执行』与『审核』」「谁审 = 只有编排能回答」。**报告摄取、审核 run、判决、人工裁决一起退场**：`Report` / `VerdictRecord` / `verdict.ts` 整份 / `ReviewCoordinator` / `autoChainReview` / `POST /api/reports` / `/api/runs/:id/verdicts` / `/api/runs/:id/human-verdict` / CLI `reports` / MCP `submit_report` / 远端 `/api/pending` 全部删；第一句话只剩「任务 / 编排 / 聊天」三档；看板两列（进行中 / 已结束）；把关者改为编排里的**一次普通 run**。**三处搬家**（删函数时差点一起删掉）：起草版本账 → `onRunFinished` 钩子、审计写入 → 执行收口 `#appendAudit`、把关硬闸 → `primitives` 的 loop。`check` 2056 pass / 0 fail | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D125**；[`./tmp/concept-removal-plan.md`](./tmp/concept-removal-plan.md) |
| **编排真机缺陷第二批（B4–B9）**（2026-11，✅ 已修） | 同一轮继续修：① `reviewPass` 是死字段（生产了、没人消费，而编排审核拿不到判决）⇒ 删掉，把关者位在**提交任何 run 之前**检查 `Handle.judge`——不带解析函数的 `agent('审查员')` 直接报错并说清两条改法（以前是先跑执行 + 审核、花掉额度之后才抛一句看不懂的「不认识的结果」）；② 只有 loop/gate 写步骤状态 ⇒ `flow`/`parallel`/`route`/独立 `agent` 的步骤永远停在 `pending`（run 都 done 了，画面还写「未开始」），现在每个步骤都 `beginStep`/`finishStep`，并把死接口 `env.atBoundary` 接活；③ 审核意见带着判决围栏被当成人话打回（执行者照着 JSON 抄）⇒ 协议加 `stripVerdictBlocks`；④ 审核 run 的材料在第一句话里出现**两次** ⇒ ③ 只留指令、材料进材料段；⑤ 叶子原语改花容器步骤的 `nodeId`（把关循环在画面上显示成「审查员在干」）⇒ 改由 `StepSubmitOptions.agentName` 显式带上；⑥ `describeDecision` 漏了 `rework`/`rework_exhausted` ⇒ 每次打回都写「（未知的判决结果）」。顺带修掉**并行分支漏登记步骤**（`env.currentStep` 这个共享可变字段被并发分支互相踩 ⇒ 改成显式 `RunContext.owner`）。判据 11 条、红检六次；`check` 2598 | [`./srs/requirements.md`](./srs/requirements.md) §16 的 **D121**；[`./reference/orchestration-api.md`](./reference/orchestration-api.md) §3.6 / §3.7 |


| **Windows 兼容性**（2026-10） | A / B / D 三级**已修完**（`pnpm run test` 1855/0、`typecheck` 0 错）；**剩"在真 Windows 上量一次"**——那几条 `[判断]` 还没变成 `[量到]` | [`./reference/windows-compat.md`](./reference/windows-compat.md) 的「现在的状态」+「下一步（新对话从这里接）」 |
| 展示页面支持音视频 | 已做完（daemon 认 `video/*`/`audio/*` + 支持 `Range`；查看器就地播放） | `./design/design.md` §15.58 |
| **离线语音口述**（2026-11，分批做） | **后端已做完**（第 277 批：能力探测 / 模型管理 / 两层矫正 / 录音会话 / 8 条路由）；**聊天输入条的麦克风按钮已做**（第 278 批：四态 + 电平 + Esc 取消 + 只回填不发送）。**还差**：设置面板（模型下载进度 / 语言 / 灵敏度 / `via-skill` 档）、`via-skill` 自动发送 + 3 秒撤销、词典编辑与「一键加词」、任务输入条接同一颗按钮 | [`./reference/voice-dictation.md`](./reference/voice-dictation.md)（§10 是"还没做"） |
| 远端管理页（技能目录） | 已做完（含常驻探针 `pnpm run probe:remote`，21 项） | `./srs/requirements.md` §16 的 D51–D55 |
| **界面风格统一**（2026-11，分批 297–315，✅ 收口） | 297 只读审计 → 298 按钮族收口 + 167 个 `<button>` 迁移 → 299 裸字号/圆角→令牌 → 300 修 20 个未定义 CSS 变量 + 文案 → 301 静态护栏 `tests/ui-style.test.ts` → 302/304 裸内距三屏收敛 + 差异视图抽 `.diff-view` 族 → 303 跨页一致性判据（探针 615→618）→ 305 `.badge--outline` → 306 `em`/`5px` 清零 → 307 表格 `.table` 入口 → 308 混排行底对齐 + 追加动作用 `+` → 309 同类复查 → 310/311/312 列表与栏头一律「标题一行 + 辅助信息一行」→ 313 聊天栏头并入 `.detail-head` 骨架 → 314/315 标题与副标题字色显式钉死。**规则文档** [`./design/ui-style.md`](./design/ui-style.md)；**体检与逐条账** [`./design/style-audit.md`](./design/style-audit.md)。判据：`check` 2469 / `probe:layout` 618 / `probe:remote` 27 | 见两份文档 |
| **文档对账**（2026-10） | 已做完（只改文档、没动代码）：把「链路深度上限与环检测」被说成硬不变量的两处 README 改回实情；给 `architecture.md` 的「完整路由表」补上**整段漏掉的 `/api/agent-groups` 5 条**并修掉 `POST /api/agents` 的过时字段；术语表的「行动权限」落点从 agent 改到**智能体组**；§14 补上本轮新查到的几处开口 | `./design/architecture.md` §4.3 / §7.2 / §13 / §14；本文件下面那节「架构与不变量」 |
| **布局探针重对齐（S6）** | ✅ **已完成**（S2–S5 之后的一次**重量**）：界面少了三个视图（组 / 工具 / 判决）与三步链，探针里 118 条判据的宿主没了 ⇒ **按意图逐条重量**（工具/组/审核标准/迁移/老信息清理 96 条删、新建任务与设置按新契约改写、看板三列→两列、状态筛选重写成"各档互不重叠且合计等于「全部」"），当前 **551 项全绿 / 0 红 / 0 探针错误**。顺手抓到两个**真缺陷**：设置页那个「审核」模版页签（点了保存什么都不发生——daemon 早就不认 `review` 这一档）与两条死词条。另一次历史：全局 194 红 → **0 红**，当前 **618 项全绿 / 0 探针错误**（含 P2 技能「历史」那一节的 11 条；「沉淀成 Agent」的 5 条随功能在第 191 批一起删了，第 193 批又补了 3 条「起草那一轮在说人话」）。过程中一共**量到 3 个真缺陷并当场修掉**：① 保存后草稿没跟服务端走（界面看不见并进去的正文）② 同一次保存把刚清掉的老字段写回来 ③ **改已有的组保存必然 400**（`id` 混进 PATCH body）。其余的红都是四类：断言住在**已经不存在的宿主**上、界面**重做过**、断言**滞后**（数字/顺序）、以及探针**等错了**（虚拟时间）——三类教训写在 `probe.html` / `run.mjs` 的注释里 | [`tools/layout-probe/README.md`](../tools/layout-probe/README.md)（现状 + 历史那 7 段怎么过期的 + 四类病因） |
| **从「本地清单」安装技能**（2026-10） | 已做完：安装面板第三个页签，读仓库自带的一份 JSON（`apps/daemon/catalog/skills.json`），点一下由 daemon 现去取——**不用远端服务 / 同步工具 / 登录**（`--skills-catalog` 可换一份） | `./srs/requirements.md` §16 的 **D71**；`./reference/skills.md` §3；`./design/architecture.md` §7.2 / §13 |
| **技能内容落盘**（2026-10） | 已做完：技能正文与支持文件存成**真文件**放在 `~/.agentdeck/skills/<名字>/`（`--skills-root` 可覆盖；D236 起目录名就是技能名），**磁盘为准**（改文件就生效）；`log/skill.jsonl` 退化成索引（**所有来源都是这样，没有例外**——`localdir:` 那条例外随 D73 撤掉了） | `./srs/requirements.md` §16 的 **D72**；`./reference/skills.md` §2；`./design/architecture.md` §5.1 / §13 |
| **本地技能目录改成显式安装**（2026-10） | 已做完：原来勾选目录 ⇒ 每次读列表自动对账读入；现在改成安装面板的第四个页签「从本地安装」——扫内置的那几个目录（claude / codex / cursor / agents），**逐条装**，装完落 `~/.agentdeck/skills/<slug>/`、带 `localdir:<根目录>` 标记。`Workspace.localSkillDirs` 与 `PUT /api/skills/local-dirs` 删掉，`FileStore` 的 `localdir:` 例外也撤了 | `./srs/requirements.md` §16 的 **D73**；`./reference/skills.md` §6；`./design/architecture.md` §5.1 / §7.2 |
| **本地清单按类别分组**（2026-10） | 已做完：安装面板「本地清单」页签改成**按类别分组、默认折叠**（点类别标题展开）；清单内容从 12 条扩到 **28 条**——使用者给的一批里逐条**联网核实**，能装的才写进 `apps/daemon/catalog/skills.json`（6 个合集仓库指到具体子目录；失效/非 GitHub/无 SKILL.md 的不写，另附说明） | `./srs/requirements.md` §16 的 **D74**；`./reference/skills.md` §3 |
| **Node 22 兼容**（2026-10） | 已做完：入口守卫 `scripts/node-entry.mjs` 从"两档"改成**三档**——22.6–22.17 / 23.0–23.5 **自动补 `--experimental-strip-types` 重跑一层**（不再报 `ERR_UNKNOWN_FILE_EXTENSION`），`< 22.6` 才劝升级；`engines` 放到 `>=22.6`，`pnpm run test` 也走这层（测试的 `.ts` 夹具靠 `NODE_OPTIONS` 继承 flag）。顺带修两处真机上撞到的：`node:sqlite` 的 `?N` 语句在 22.x **只认按名字绑**、超时等待的 grace 计时器**不能 `unref`**（22 的 test runner 会把"循环空了的挂起测试"取消掉）。真机在 **Node 22.17.0** 上跑通 `pnpm run daemon` 与全量测试 | `./srs/requirements.md` §16 的 **D75**；`./reference/windows-compat.md` 的 B1「补记」 |
| **一次性任务接口**（2026-10） | 已做完（分批第 71 批）：`POST /api/task` 一句话进去、结果出来（`wait` 内同步、超时 202 + `runId`），`GET /api/task/{runId}` 收口。只回环 + 输入白名单 + 不进 MCP/CLI；9 条判据 + 三次红检；**可照抄的客户端范例在 `../examples/task-api/`**（curl 版 + node 版，含幂等与异步收口） | `./design/architecture.md` §7.4 / §7.4.1；`./srs/requirements.md` 的 **D91** |
| **下一代沉淀（草案）**（2026-10） | 📝 **只有设计文档，未动代码**。§11 借 distilly 的内核（唯一写入者+产物契约、work/persona 双轨、补丁式重返工），不抄它的采集器/多宿主安装/intake 主路径；**§12 是页面重做**：使用者定「对话式聊天页」，核心机制是**对话回合 = 平台回合**（run 一次性、不能中途喂字，所以提问与确认都由平台解释成状态变更），**三种消息（人/助手/系统）+ 右栏产物**，提问**逐个问**、问题表随沉淀方法定义（六卡已撤） | `./design/skill-crystallization.md` **§11（引擎）· §12（页面）**，各含判据与红检；**§12 的六件事已全部拍板**，且 **U1（产物栏常驻）已落地**（第 92 批）、**U2 的材料半已落地**（第 93 批）、**提问半已落地**（第 103 批）、**中间栏已有消息流外壳**（第 106 批，594 项探针全绿）（对话式 / 三种消息 / 逐个问 / 材料在右栏 / 不要评审只要体检 / 不分族但方法可插拔）；**评审下线第①步已落地**（第 127–129 批：改版草稿不再自动接审核，临时开关已删，手动「开始审核」保留；§12.42 的第②③步未做）、**材料写接口已落地**（第 130–131 批：`POST /api/crystallize/material` + 输入条「追加材料」）、**「从空白/材料起」已落地**（第 133–134 批：无源 run 的草稿 + 入口与探针判据）、**评审下线三步全部落地**（第 136–138 批：自动返工循环与评审本身已删，沉淀线只剩机械体检，§12.42/§12.49） |
| **智能体记忆**（2026-11，分批 240–245） | 已做完：跨会话记住"人教它的经验"，进**第一句话的 ② 身份块**（排在人格之后、任务之前）。四条硬规则：**只有人能写**（详情页手写 / 聊天触发词 / 聊天「整理成记忆」）、**改 = 加一条 + 删旧的**（删是打时间戳，没有"停用"状态）、**上限 100 条 × 单条 80 字（第 267 批；两个数一起调，100×80=8000 字比原来的 40×400 更小）、满了明确拒绝不自动驱逐**、**置顶上限 3 条**。注入按「★ 置顶 → 约定 > 偏好 > 事实 > 教训 → 最近用过 → 新建的在前」**全部带上**（第 266 批去掉了 1200 字的每轮预算——代价是每轮随记忆变长，见 §4.3.38），块首带从属声明（可能过时、与身份/任务冲突以它们为准）。触发词是**全局一份**（在**聊天页顶栏的「设置」抽屉**里配，空数组 = 这功能关着）。「整理成记忆」是一条**分析 run**（读整段对话 → 挑出候选 → 人改/勾 → 确认才写），挑它的是平台内置的**「记忆整理者」**（在「智能体」页可见可改，与起草者同一套对账），候选**必须指回人说过的一句话**、出处由平台核对（对不上的默认不勾），且**要泛化**（记的是它以后怎么做，不是这次调研对象是什么——自检：把对象名删掉还成立吗）、**查重**（同一条不许记两次；并记下**来源原话**，按原话查重——三次整理同一句话不会被记成三套措辞）、**别重复提**（整理时先读它已有的条目，要改就提新版 + `replaces`，平台先加新的再删旧的；还能提「忘掉这条」，确认后删）、**合并同类**（读它的全部记忆，把同义几条并成一条更抽象的说法，人确认后旧的才删）；每个智能体配置页有「启用记忆」总开关（关掉 = 不带入 / 不能手写 / 不能整理，已有条目保留；**新建的智能体默认关，只有「助手」默认开**）。记忆另落一份人可读镜像 `<dataDir>/memory/<agentId>/MEMORY.md`（按类型分节、★ 标置顶、带用量与出处，有 git 就自动提交；文件头写着"改它不会生效"，**权威是 store**） | `./design/architecture.md` **§4.3.38** |
| **「反馈没被执行」这条线**（2026-10，分批 78–79） | ✅ 两半都修完了。平台侧：codex「完成但零产出」判失败（`empty_response`，D97）。根因侧：**two-API 网关的两个翻译 bug**（D98，网关 0.7.1，代码不在本仓库）——`input_image` 原样透传给 chat ⇒ 上游 422；旁白夹在调用与结果之间 ⇒ 上游 400。真实 710KB 历史（1 张图 + 57 次工具调用）经 8080 **流式**重放：`HTTP 200`、61 个 delta、模型准确复述这条线程做过的事 | `./srs/requirements.md` §16 的 **D97 / D98**；`./design/architecture.md` **§4.3.36–§4.3.37** |
| **沉淀 skill / 沉淀成 Agent**（2026-10，分批做） | ✅ **主链已做完**（这条线相关提交 97 个，最后一批 `795d616`）：P0 素材+规范+多文件产出 / P1 diff+素材分节+按意见改一版 / P2 git 历史与版本对比 / D82 预筛审核 + 自动返工循环 / **沉淀成 Agent**（分批第 34–38 批）。**「沉淀成 Agent」已在第 191 批整条下线**（只做新建 / 更新 skill——智能体的指令在「智能体」页直接改）。当前 **`pnpm run check` 2355 全绿、`pnpm run probe:layout` 615 项全绿**（数量下降是因为沉淀线的评审整体删除、去流程化删掉一批"流程控件"判据，以及第 191 批连同"沉淀成 Agent"的用例与判据一起删）。历史叙事不再堆在这一节，按下表去对应小节读 | 下面「沉淀线：现在是什么、分批记录在哪」 |
| **智能体目录化（D111）**（2026-11） | 已做完：**一个智能体 = 一个目录**（`<dataDir>/agents/<id>/`：`agent.json` 结构化 + `instructions.md` 组装前正文 + `memory.jsonl` 记忆 + `skills/<slug>/SKILL.md` 独有技能），内置与自建**同形**；老 `agent.jsonl` 迁移完成后**已删**（`.migrated` 标记防备份放回 ⇒ 重迁复活）。**技能两类、没有镜像**：独有 = 目录文件（不进技能库/技能页/不可卸载），共享 = 技能库 `skillIds` 引用；生成者的 3 条平台技能从库迁成它的独有技能（`sourceRef: 'platform:agent-maker'` 的老记录一次性搬走）。指令**组装前**落盘、运行时拼平台守则（`effectiveInstructions`；老内置带 `instructionsAssembled` 标记不再拼第二遍）；聊天/审核/返工/任务配置的 agentRef 与技能注入全部换到新口径，独有技能与共享技能**同一条注入通道**（同 slug 独有盖过共享）。**记忆（D112）**：从 workspace 级 `log/memory.jsonl` 迁进智能体目录——记忆是智能体自己的，删智能体连记忆一起删；老记忆按 `agentId` 分文件、孤儿丢弃有启动日志 | `./design/agent-directory.md`（D111/D112 设计定稿）；`./srs/requirements.md` §16 的 **D111** / **D112** |
| **定时任务（D115）**（2026-11） | 已做完：**到点的任务生成器**——调度设定 **v8 定型**（2026-11 三轮反馈后的业界形态）：预设五档（每天/每周/每月/间隔/自定义，「工作日」并入「每周」做一键快捷，cron 存区间 `1-5`；「每月」支持**最后一天（L）**；自定义 = 直接写 cron + **cronstrue** 实时中文翻译），底部**结果区常驻三行**（cron / 人话 / 下次，「下次」由 daemon 新接口 `POST /api/schedules/preview` 实时算）——界面永远看得见当前 cron 是什么；调度库 **croner**（零依赖）；到点**自动触发**跑**既有 run 链**（渲染模板→建 issue→执行→审核→动作，一个覆盖字段不带），触发的任务是普通任务、在「任务」页查看；模板变量 6 个（`{{date}}` `{{time}}` `{{weekday}}` `{{count}}` `{{runId}}` `{{lastRunId}}`，缺值空不报错）；上次还在跑 ⇒ 跳过记 `skipped`；触发记录是索引（每条带 runId/issueId，点「查看」跳任务页）。判据：`check` 2546 / `probe:layout` 635 | `./srs/requirements.md` §16 的 **D115 / D115.1** |
| **智能体编排（一期）**（2026-11） | 一期已做完（使用者拍板："编排用代码控制，节点 = 智能体组"；不引 Mastra/LangGraph）：**自研轻量编排引擎**（`apps/daemon/src/workflows.ts`：flow / parallel / aggregate / loop / route / gate / inline 七个原语，代码 = 使用者写的字符串，`new Function` 注入原语执行；步骤按 seq 登记；**重跑 = 从头真跑**（没有断点续传、也没有"跳过已完成步骤"，见 `./reference/orchestration-api.md` §3.8）；gate 挂起等人在任务页确认，暂停在步骤边界生效）；**独立编排任务页**（`#/workflows` 定义 + 历史，`#/workflows/run/<id>` 运行画面：步骤链 + 当前步 RunLog + 工作目录树，2s 轮询；侧栏另有「编排任务」列表视图 `#/workflow-runs` 直达全部运行，点一条**主区直接显示运行画面**（子路由 `#/workflow-runs/<id>`，不切去「编排」视图）、返回按来源）；**任务列表显示编排任务**（徽标 + 按编排名分组，点开进运行画面；现有任务页不动，二期再移植单 Agent 任务）。编排运行 = 建 Issue（source `{kind:'workflow'}`）→ 逐步骤 `submitRunRequest`（工作目录按运行发起时设定）→ 跑完任务自动 `done`。判据：`check` 2562 / `probe:layout` 663 | `./tmp/orchestration-design.md` §8（分期与一期范围）；`./srs/requirements.md` §16 的 **D117** | 已做完：**到点的任务生成器**——界面**表单式调度**（每天/每周多选/每月几号/每 N 分钟，cron 是内部表示，高级折叠直接写），调度库 **croner**（零依赖）；到点**自动触发**（不做人工闸门）跑**既有 run 链**（渲染模板→建 issue→执行→审核→动作，一个覆盖字段不带），触发的任务是普通任务、在「任务」页查看；模板变量 6 个（`{{date}}` `{{time}}` `{{weekday}}` `{{count}}` `{{runId}}` `{{lastRunId}}`，缺值空不报错）；上次还在跑 ⇒ 跳过记 `skipped`；触发记录是索引（每条带 runId/issueId，点「查看」跳任务页）。判据：`check` 2541 / `probe:layout` 631 | `./srs/requirements.md` §16 的 **D115** |

**沉淀线：现在是什么、分批记录在哪**

> 🛑 **已退场（D333，2026-11）**：这一整节讲的是**已经不存在的**那条线。造技能现在只有
> 「生成·技能」一条路（技能页「AI 生成…」→ 聊天 → 「收进技能库」）。下面保留的是历史记录，
> 里面的页面、按钮、接口、分批提交都只作考古参考。

这条线从 2026-10 起做了 38 批，README 曾经把每一批的经过都摊在这里（一度 300 行），
现在改成**一张索引表 + 一句话现状**——细节在 `./design/skill-crystallization.md`，那才是权威。
（老的长叙事没有丢：`git log -p docs/README.md` 里都在，需要考古时去那儿。）

| 阶段 | 现状 | 去哪读 |
|---|---|---|
| **P0**：素材落盘 + ~~内置规范~~（改为使用者装的 distilly，§12.80）+ 多文件产出 | 做完 | §5.0、§5.0.10、§12.80 |
| **P1**：变更集 diff / 素材分节 / 按意见改一版 | 做完（diff 后端算，界面画 hunks） | §6.1 |
| **P2**：git 历史与版本对比（三条只读接口 + 技能页「历史」分节） | 做完；**真浏览器量过**（探针 `skills.history*` 11 条：列出提交、默认选最新、界面文件数 == 后端 `/compare`、安装来的技能上没有这一节） | §7.3 / §7.4 |
| **D82**：预筛审核 + 自动返工循环 | 做完（判 `fail` 且有额度 ⇒ 自动返工并自动再审；额度用尽 ⇒ `escalated` 停住） | §10.17–§10.28；D82 / D84 |
| **沉淀成 Agent**（第 34–38 批，入口名第 39 批改成「沉淀技能&智能体」） | ⛔ **第 191 批整条下线**（使用者：「去掉起草智能体指令的功能，只需要起草新建或者更新现有 skill」）：服务端两个分支（起草的 agent 目标、入库覆盖指令）、素材的 `existing-agent.md`、界面第三项与 `agentTargets` 全删；老目标回 400 `agent_target_removed`，历史 agent 草稿不进界面也不复活（`draftInfo` 一处判断）。**那块设计留档**在这儿，别删 | §10.50（开头有下线对照表） |

**沉淀线的分批提交**（`git log --oneline --grep='分批第'` 能看到全部；这里是主干）：
`951417a` 后端 → `16e8dcd` 前端 → `5970592` P2 后端 → 第 7 批深链指名 → 第 8 批人改要算数 →
第 9 批审核链自己跑到头 → 第 10 批返工基于上一版改 → 第 22–33 批（`afd9ee5` 混链修复 /
`558feaa` 自动返工循环 / `125ab06` 返工收敛 / `4fdecd5` 使用者要求⇒长期约定 / `ccdb331` 界面不更新 /
`740b7b5` 入库标记整链 / `cc6a227` 循环里草稿日志 / `9cf9744` 沉淀页自适应 / `5b4be07` 内置指令升级 /
`32ceee3` 起草者身份 / `207e5eb` 过程格自适应）→ **第 34–38 批「沉淀成 Agent」**：
`096da79` / `5e0a474` / `814a15c` / `1a7ba3e` / `795d616`；第 39 批（入口改名）紧随其后。

**分批第 40 批（修使用者报的真机缺陷）**：智能体 CLI 选「跟随默认」（`runtimeKey: 'default'`）时，
任务/对话的工作目录**预览不出来**（`未知的 runtime：default`）。根因是那两条只读路由用
`agent?.runtimeKey ?? 'claude'` 去算"哪些目录是平台注入的"，而 `'default'` 是合法值。
修法与验证见 `./design/architecture.md` §4.3.1。

**分批第 41 批（使用者在 Windows 上要求的一个开关）**：设置抽屉里新增「运行时配置」——
关掉就**不复制配置、不重定向**，claude / codex 直接用 `~/.claude`、`~/.codex` 的原路径
（每次 run 的运行日志会写明这一次是哪种）。默认仍开（= D78/D79 的隔离）。
落点（⚠️ 已在分批第 75 批删除，见 D94）：`Workspace.runtimeConfigIsolation` → `PUT /api/workspace/runtime-config-isolation` →
`executor.ts` 的 `isolateRuntimeConfig`（三件事一起变：不复制、不注入、写 note）。
验证见 `./design/design.md` §4.3.2（单测 4 条 + 探针 4 条，575 项全绿）。

**分批第 47 批（使用者要求：原则尽量挪进「身份」，让它通用）**：抽出 `GENERAL_WORK_CONDUCT`
（4 条、141 字符，不含任何岗位词）——① 框架的「护栏」两条与 ② 里三条普适纪律搬进来，
起草者/审核者的身份都引用同一份；另加工作区设定 `defaultAgentConduct`
（设置抽屉「默认工作守则」），**新建智能体时预填**进它的指令（可改可删）。
任务契约（写作规范、6000 上限、产出路径、验收判据）**一律留在任务书**。
验证见 `./design/architecture.md` §4.3.8（单测 10 条 + 探针 3 条，578 项全绿）。

**还没做的（沉淀线）**

- 真机上一轮完整试点（真 claude 起草 + 审核 + 入库 + 恢复）——所有验证目前是**假后端 + 真 git + 真浏览器**；
- `agent-instructions` 快照只在数据目录里，**没有界面上"看历史那一版正文"的入口**（恢复是"上一版"一步到位）；
- 「沉淀成 Agent」的候选只看**当前 run** 的两人：一个组里 1+1 之外的成员（比如另一个审核者）目前选不到。


> ⚠️ **提交与分发**：本文件早前写着"这台开发机连不上 github.com"——**2026-10 复核时它通了**
> （`git ls-remote origin HEAD` 成功返回 `2954eff`）。所以推送**可能**做得了（本地 `main`
> 当时领先 `origin/main` **6 个提交**，未推）。网络会变，推送失败时就走自包含 bundle：
> `git bundle create .cache/agentdeck-all.bundle --all`（`.cache/` 已 gitignore），
> 另一边 `git clone <bundle> agentdeck`。改完记得**重新生成**。

**还没拍板的（2026-12 已清空）**

三件原先挂着的事，使用者已逐条拍板：

1. **D413 / D414 的真机验证由使用者自己做**（他会自己重启 daemon，新开一条任务就会用
   新工作目录 = 新 codex home）；
2. **「重跑时跳过已完成步骤」这层要删**——已做（D417：重跑即从头真跑）；
3. **孤儿记录不清理**（`workflow-runs` 之外的孤儿 run 记录、`.agentdeck/rounds` 遗留
   维持原样）——明确不做。

---

## 约定与硬约束（改代码前值得先知道）

1. **测试里绝不调用真实 CLI**（NFR-T-01）。会消耗真实额度、还可能让 agent 改文件。
   注入一个假的 `AgentBackend`（`DaemonOptions.backend`），GitHub 相关的注入 `fetchImpl`。
2. **测试的临时目录建在仓库内**（`.cache/test-tmp`），不用系统 tmp——受限沙箱里后者可能不可写。
   还有一条自动检查：测试文件里**不许出现 `tmpdir()`**，也不许对危险目录做递归删除
   （这条规矩来自一次真实事故）。
3. **注释与测试名写"为什么"**，用中文，包括踩过的坑：哪一版错了、错在哪、怎么发现的。
   这是这个仓库最主要的防复发手段——**只写结论的注释留不住教训**。
4. **`erasableSyntaxOnly: true`**：不能用 TS 的 `enum` / `namespace` / 构造函数参数属性
   （`constructor(readonly x: string)` 这类需要 tsc 生成代码的写法被禁）。
5. **界面的验证方式**：`tsc` 看不见 `.svelte` 模板，所以界面改动要过 `svelte-check`
   （`pnpm run check` 里已包含），改布局再跑 `pnpm run probe:layout`。
6. **不要留死接口**：这个仓库最常见的缺陷是"字段 / 接口 / 界面都在，就是没有代码路径让它发生"。
   留下一处死接口，早晚会有人以为它生效了。
7. **交给 CLI 的只有「第一句话」**（D29；**2026-09 起它由三块组装**：① 框架（模版）/ ② 身份（「指令」）/ ③ 任务——投递分 A/B 两档，档位记在 `Run.deliveryMode` 上；**2026-10 起三块各有一个模版框**：② 用 `{{identity}}`、③ 用 `{{task}}` 摆放，默认框 = 平台默认逐字不变）：它由 `packages/agent-core/src/first-sentence.ts`
   组装（身份 → 角色 → 材料 → 技能清单 → 护栏 → 判决契约放最末），**整块进 run 日志**（A 档下两块分别记录）。
   ~~同一份文本另存一份副本 `<workdir>/.agentdeck/context/<runId>.md`~~ —— **已撤（2026-09）**：
   执行/审核都不再写副本文件（"回看它被交代了什么"看日志；它从来**不是**第二个投递通道）。再想往里面加东西，就加在那一个函数里——不要另开通道，
   也不要写 CLI 认识的项目记忆文件名。
8. **加一个 runtime 要做三件事**（D31）：描述表加一行（`packages/agent-core/src/runtime-table.ts`）
   + 写一个适配器包 + 在 `apps/daemon/src/runtime-registry.ts` 的装配表加一行。
   描述表那行**必须自己写全**：先声明 `kind`——`cli`（claude、generic 那种命令行形态）必填
   `managedFlags`/`resume`，`service`（codex app-server 那种常驻服务 + JSON-RPC）必填 `baseArgs`，
   加载器按 kind 校验，缺了当场报错，**不会**替你猜 claude 的拼写；技能要么声明
   `{kind:'directory',dir}` 要么老实写 `{kind:'none',reason}`。
   造完请跑 `apps/daemon/src/runtime-agnostic.test.ts` 那条用例——它整条跑在非 claude 的 runtime 上，
   专门抓"还有东西写死了 claude"（审计、技能投递、界面选项、文件清单）。

---

## Web UI 技术栈

| 层 | 选型 | 为什么 |
|---|---|---|
| 框架 | **Svelte 5** | 编译成很小的原生 JS，**没有运行时框架要下载**——与"daemon 托管静态文件、断网可用"这条约束最合 |
| 构建 | **Vite 6** | 产物输出到 `apps/web/dist/`，daemon 只当它是普通静态文件，不知道 Svelte 的存在 |
| 依赖 | 5 个 devDependencies + **1 个运行时依赖**（`highlight.js`，按需动态 import） | 模版引擎在 agent-core 侧（`mustache`） |
| 样式 | 手写 CSS + **设计令牌层**（`apps/web/src/styles/app.css`）+ **亮/暗双主题** | 间距（4 的倍数）、字号层级、语义化颜色集中在一处；`:root` = 亮色板、`[data-theme='dark']` = 暗色板（`color-scheme` 跟随，原生控件不错位）；主题偏好存 `ah.theme-pref`（默认跟随系统，首帧前由 `index.html` 内联脚本定 `data-theme` 防闪）；扁平化：无阴影，描边/底色用 `color-mix` 随主题自适应 |
| 实时 | 原生 `EventSource`（SSE） | 按 seq 补齐，刷新 / 重连都不丢消息 |

**为什么不是 Next.js / React**：最初设计文档写的是 Next.js。但它需要 Node 运行时来渲染，
而这里的页面由 daemon 在 `127.0.0.1` 上托管、要能断网工作；一个纯静态产物更贴合。
UI 一直复杂到"需要组件化与路由"才换的——那次切换只动了 `apps/web/`，后端一行没改。

**开发模式**：`pnpm run dev:web` 起 Vite（5173）并把 `/api` 代理到 daemon 的 4517，
所以**浏览器看到的仍是同源**——开发与生产的同源假设一致，不会出现"开发能跑、上线 CORS 炸"。

> ⚠️ 构建产物**不进版本库**，而 `vite build` 会清空 `dist/`。所以两件事：
> clone 之后直接起 daemon 会没有界面（daemon 会明确提示你跑 `build:web`，而不是发一个空白页）；
> 往 `dist/` 里放临时文件的东西（比如布局探针）**每次构建都要重放一次**。

---

## 架构与不变量（要点 + 去哪看细节）

三句话概括这个系统的信任模型与硬约束；**细节不去这里找**，按最后一列读：

1. **浏览器是唯一的远端通道。** 页面由 daemon 托管 ⇒ **同源**，跨源那一整套（Origin 白名单、
   一次性令牌、私有网络预检）都不需要，只剩"只绑回环 + 校验 `Host`"两条。
   → `./design/design.md` §14.2。
2. **daemon 不向 agentdeck 的远端服务发起请求。** 远端只承担五件事（账号登录、用户设定、
   公共目录、第三方查询转发、统计接收）。**一处刻意例外**：从本地路径 / GitHub 安装 skill 时
   daemon 自己去下载（本地目录路径页面读不到）。这条路的边界**写死在
   `packages/skill-source/src/skill-source.ts`**：只允许 GitHub 的几个主机、只允许 https、**每一跳跳转都
   重新校验主机**，并限大小 / 文件数 / 超时。要扩到任意 URL 得单独做——让本地服务去抓任意
   地址，等于给它一个访问内网的跳板。 → `./design/design.md` §15.10。
3. **审核者 ≠ 执行者、动作只能由判决触发。** 这两条是硬不变量，**在写库之前强制校验**，
   不会被静默降级。⚠️ **别把「链路深度上限与环检测」并列进来**：深度上限只在
   「执行完自动串接审核」这一条路上生效，且超限的动作是**发通知 + 停止派生**（不是拒绝写入）；
   返工回路改由 `maxReworks` 限额管着（可为 `null` = 无限）；**环检测这一版没有生产调用点**。
   → 清单见 `./srs/requirements.md` §8，落到实现的映射见 `./design/architecture.md` §4.3
   与 `./design/architecture.md` §14（后者的「已知的边界与开口」表是查证这件事的地方）。

> 往使用者磁盘上写任何东西之前，先读根 README 的「安全边界」与 `./design/design.md` §14：
> **不做沙箱隔离（NG7）是明确的范围决定**，不是待办。

---

## 改界面之前要知道的三件事

1. **Markdown 渲染器是自己写的**（`apps/web/src/lib/markdown.ts`）。前端只有一条运行时依赖（`highlight.js`，按需 + 动态 import），
   为一个视图引 `marked` 就把这条约束破了。而它渲染的内容是 **agent 产出的文本**，
   页面又与 daemon **同源**，所以顺序是硬规则：**先摘出结构、再转义剩下的文字、最后拼
   我们自己的标签**。原始 HTML 一律不认、链接只允许 `http(s)`/`mailto`、图片地址必须经
   调用方映射。（第一版写成"先整段转义、再拼标签"，于是每一处插回去的东西都被二次转义——
   三个 bug 都是测试抓出来的，根因是同一个。）
2. **工作目录里的文件响应必须带 `Content-Security-Policy: sandbox allow-scripts`**。
   因为文件是 **agent 写的**、页面又由 daemon 托管 ⇒ 一个 agent 写出来的 `html`/`svg` 被打开时
   **默认**就拿到了这个源（能读所有 run 日志、能装 skill、能提交任务）。所以：
   - 允许脚本 ⇒ 产出里的画布页（p5 之类）能真的画出来；
   - **没有 `allow-same-origin`** ⇒ 文档落在**不透明源**里，`fetch('/api/…')` 变成跨源请求，
     而 daemon 不发 CORS 头 ⇒ 响应读不到，cookie / localStorage 也拿不到。

   ⚠️ **绝不要加 `allow-same-origin`**——加上它等于把上面那条断掉的路接回去。测试里专门钉着。
3. **布局类的缺陷类型检查看不见**："两栏有没有真的并排"、"窄屏返回按钮有没有出现"、
   `.main:has(> .split-layout)` 有没有生效——这些只有浏览器量得出来。
   改布局用 `tools/layout-probe/`（`pnpm run probe:layout`）。

---

## 参考材料（`ref/`）

放在仓库 `ref/` 目录下的上游行为分析材料。**属于参考输入，不是本项目文档。**

> ⚠️ 这些材料是对 Multica 行为的描述。Multica 采用自定义许可（禁止对外托管与商业嵌入），
> 因此本项目实现必须 **clean-room**，**不得复制其源码**。

| 文档 | 说明 | 对应 |
|---|---|---|
| `ref/multica-claude-code-customization.md` | Claude Code 注入层：一条 argv 里的六个注入点、所有权约束、参数仲裁顺序、上下文块回滚、失败分级 | `./srs/requirements.md` §9.13 |
| `ref/multica-25-backends-flattening.md` | 多个后端如何摊平成一条接口：协议族、差异旋钮、活性与超时 | FR-RUNTIME-06~08 |
| `ref/multica-agent-invocation-deep-dive.md` | agent 间调用链路：触发拓扑、@mention 协议语法、鉴权链、去重、父任务唤醒 | FR-RUN-02、§8.5 |

> ℹ️ 早前有一批 `research/` 调研报告（架构参考 / daemon 适配参考 / 部署参考 / 竞品定位），
> 目录后来移出了仓库——对应内容由上面 `ref/` 的材料与 `requirements.md` §2 的结论摘要承担。
> 本文件不再列它。

> ⚠️ **`ref/` 下还有一份 `ref/multica/`——上游的整份源码 checkout（约 88 MB）**，
> 就是上面那三份分析所描述的对象。它**不在 git 里**（`ref/` 已 gitignore，`git ls-files ref/` = 0，
> 现有的 `.cache/agentdeck-all.bundle` 里也没有它的对象），所以**不会被提交、也不会进 bundle**。
> 留在这里只为对照阅读；**clean-room 这条线不因为它在磁盘上而松动——不得从它复制任何源码**。

---

## 待产出

**（2026-11 更新：这一节的三份都产出了，表已清空。）**

| 文档 | 说明 |
|---|---|
| — | 暂无 |

`security.md` / `deployment.md` / `cli.md` 都在 [`./reference/`](./reference/)：
[`security.md`](./reference/security.md)、[`deployment.md`](./reference/deployment.md)、[`cli.md`](./reference/cli.md)。
三份**没有**放在 `docs/` 根下：根下只留 `README.md`（入口），手册一律进子目录。
**新功能「沉淀成 Agent」= 优化一条已有智能体的指令（2026-10-25，分批第 34 批起）**（第 35 批补了审核口径）：使用者的口径是
「agent 指执行者或审核者；只优化它的指令、不碰它挂的 skill；不新建 agent，只更新当前这一条」。
不新开链——复用 `skill-draft` 那条已经修过七次的循环（素材/返工/停止/闸门/入库标记全不动），
只加了一个沉淀目标 `{kind:'agent', agentId}` 与一份产出契约（`agent/instructions.md`，6000 字符硬上限）。
第 34 批做完目标+素材+起草，第 35 批审核口径（指令五项 + 6000 硬闸门 + 无证据只收敛措辞），
第 36 批入库（只覆盖 `instructions` + 一代快照 + 超长/空两道路由闸门），
第 37 批界面（目标卡片第三项 + 候选两条 + agent 草稿的产出/保存/入库接线）与「恢复上一版」，
第 38 批补齐四处"看起来做完了其实没生效"（diff 路由、revisedFrom、结论条目标、列表行）+ 探针五项判据。见 §10.50。

**过程格的两个子 tab 内容没长高（2026-10-25，分批第 33 批）**：使用者报「草稿过程和审核过程的高度没有适应」。
第 30 批已让**格子**吃满剩余高度（457px、底边差 0），但**格子里面**没跟上：日志框只有 `max-height: 24rem`
没有 flex ⇒ 实测 51px 的细条躺在 457px 的格子里。改成日志/最后结果吃剩余高度（审核日志 51→266px、
最后结果 0→413px）。顺带挖出一个真 bug：接上「已完成」草稿时漏了 `loadDraftFinalText()`，草稿过程那格**永远停在骨架**。
见 §10.48。

**起草者是不是"标准执行者"（2026-10-25，分批第 32 批）**：使用者问「起草智能体 不是一个标准的执行智能体吗？」。
管道上**是**（`kind:'execute'`，同一个 `executor.submit`），身份上**刻意不是**（`role:'drafter'`）——所有"选执行者"
判据都是等值 `role === 'executor'`，新角色天然被排除，否则它那句「你是 skill 起草者」会跟着去接业务任务/聊天/组队。
本批只修一个措辞 bug：拒绝文案原来对任何角色都说"…是审核者"，对起草者是错方向的解释。见 §10.47。

**内置起草者/审核者的指令没"跟上来"（2026-10-25，分批第 31 批）**：使用者问「当前是不是没有使用 智能体
『起草者（内置）』」。量下来**不是没用它**（36/44 条起草 run 的 agentId 都是它、投递的第一句话里也有它的身份块），
是**它带的规则还停在旧版**：代码默认 462 字、盘上 288 字，逐字等于"当前默认去掉第 26 批那条 3b"；
审核者同理（盘上 838 字 = 第 20 批默认，而历史表只记了 V1）。根因是不对称——审核者有「历史默认 ⇒ 升级」这条路
但历史表缺版本，起草者根本没这条路。修：冻结 `DRAFTER_INSTRUCTIONS_V1` / `SKILL_REVIEWER_INSTRUCTIONS_V2`
并纳入历史表、给起草者补上升级支。见 §10.46。

**沉淀页自适应高度（2026-10-25，分批第 30 批）**：使用者「沉淀成 skill 的页面需要自适应高度」。
原来三个主区格子钉死 `height: clamp(22rem, 58vh, 40rem)`——按视口固定比例估，与上面吃掉多少无关
⇒ 大屏留白（视口 1200 时主区停在 640，差 177px）、小屏整页滚（视口 700 时底边被推出 35px）。
改：`.crystal-flow` 变可伸缩列（`min-height:100%`），格子 `flex: 1 1 0; min-height: 22rem`
（**必须 basis 0**：`auto` 时「依据」格被内容顶到 1133px），素材折叠区那份保持固定。
新增 fact `crystal.paneBottomGap`（量到**内容盒**底边，别拿视口底减）三档实测 880/1200/700。
见 §10.45。

**循环里草稿日志不更新（2026-10-25，分批第 29 批）**：使用者「在草稿-审核的循环中，只能看到审核过程，
草稿的日志在UI上一直没有更新」。原因：审阅屏「草稿过程」默认显示 `draftFinalText`（上一版的旧文本），
`RunLog`（唯一带 SSE 的）藏在「完整日志」按钮后；而且第 27 批的 `followNewVersion` 跟到新版时**没清
`draftStatus`** ⇒ 新一版在跑、界面仍当它 `completed`。改：判据抽成纯函数 `apps/web/src/lib/draft-live.ts`
（`null`/非终态 ⇒ 在跑），在跑即显示实时日志、完成才回到「最后结果/完整日志」两态；跟版时一并清状态并重读。
见 §10.44。

**入库只标最新一版 ⇒ 旧版被"重新沉淀"拉回来（2026-10-25，分批第 28 批）**：使用者「沉淀任务没有了
（删除或提交了），但没有被完全删除，我重新沉淀的时候被重新拉出来了」。根因是**两条路不对称**：放弃（分批第 17 批）
按整条链打标记，而入库只给被入库的那一版打 ⇒ 逐版判标记的「恢复进行中的起草」把旧版当成"进行中"。
真机量化：链 `1SJ4XF`（5 版、最新已入库、**4 版漏标**）、`SXFQP8`（2 版、**1 版漏标**）；放弃的 8 条链全部 0 漏标。
修：入库按整条链标记 + 读侧兜底（链上任何一版已入库/已放弃 ⇒ 整条链不算进行中，旧数据免迁移自愈）。见 §10.43。

**多轮过程中界面不更新；闸门只标注不早停（2026-10-25，分批第 27 批）**：使用者「在多轮起草-审核过程中，
界面没有更新，看不出来是否已经结束了」。量到：详情页 `CrystallizeView` 里**一个 `setInterval` 都没有**（列表页有 6 秒轮询 ⇒
"列表变了、详情没变"看着像卡死）；那条链其实早已 `escalated`+`stopped`。**同时纠正一个口径错误**：我上一批让闸门
判成 rewrite 就停循环，而使用者定过「无进展不早停、只标注」——真机因此误停两条链（41% 就停）。现在停止条件只有三个：
PASS / 轮数用完 / 人点停止。改法：闸门只写 `rework-guard.md`+`rework-guard.json`；详情页 5 秒轮询 + 自动跟随新版
（编辑中不抢，只提示）；结论条挂 `data-auto-rework-state` 与 `data-rework-guard`。顺带修掉 probe 那条红了好几批的
`crystal.auditLiveLogBox`（量"页面里第一个 process-pane"，实际该量 `[data-process-pane=audit]`）⇒ **probe 558 全过**。见 §10.42。

**使用者的要求 ⇒ skill 的长期约定（2026-10-25，分批第 26 批）**：使用者「我要求了 ASD-STE100 和金字塔原理，
完全没有在 skill 中有记录…这些要求就是我对此部分的习惯，需要总结进 skill 中，这才有沉淀的意义」。
量到：素材里有原话、产出里也提到了，但写成了「**如果**用户要求…」的**可选开关**；根子在 `00-README.md`
把"使用者的话"和"这一次的执行细节"归成一类。三条决定（问过使用者）：要求**默认当长期约定** / 覆盖检查**进审核判据** /
不做跨素材检测。新增 `~~apps/daemon/src/user-requirements.ts~~`（机械抽取，提问不算要求）+ 素材多一份
`user-requirements.md` + 审核判据"四件事"变"五件事" + 起审核前做专名落点检查。见 §10.41。
⚠️ **D333 已整份删除**：它服务的对象是沉淀那条链（那份素材由 `crystallize-material.ts` 写进草稿小屋），
链没了 ⇒ 模块、测试与那条素材一起删（原来那份"专名有没有落地"的检查也随之退场）。

**返工收敛：拦重写、给回归清单、变差即停（2026-10-23，分批第 25 批）**：使用者问「为什么还是一直修复不好」。
量到的事实：那条链 15 版 / **$62.27**，第 14 轮点名 A、第 15 轮点名 B，而 **B 是修 A 时撞出来的新伤**；
正文 **188 → 473 行只增不减**（每轮重写整篇）⇒ 这是**震荡**，轮数加到 100 也不收敛。做法：返工意见加
"这条链上之前点名过的文件（不许改坏）"+ 三条硬约束（只改点名处 / 改动 ≤ 40% / 正文涨幅 ≤ 30%）；
返工版落地**先过闸门**（`apps/daemon/src/rework-guard.ts`，纯确定性：`rewrite`/`bloat`/`off-target`）
⇒ 判非 ok 就写 `.auto-rework.json`（`stoppedBy:'regressed'`）+ `material/rework-guard.md` 并**停掉自动循环**
（仍照常审核，人要看到判决）。判据被"小文档按比例判重写"咬过一次，加了 20 行门槛。见 §10.40。

**自动返工循环：设定 N 轮直到 PASS（2026-10-23，分批第 23 批）**：使用者嫌「每轮都手动点反馈、提交反馈」太累。
按他定的口径实现：一轮 = 起草 → 定检 → 审核 → 判决，`fail` 且有轮次就自动起下一版、**一次 PASS 即停**；
轮数是**工作区设置**（默认 10，允许 0–99，`0` = 关），入口在**沉淀页顶栏**「自动返工 N 轮」
（使用者另一次纠正：「应该在沉淀的设置，而不是通用设置里面」——通用设置里那节已删）；**无进展不早停**，只把"同一处已连续 N 轮没解决"标在结论条上；
循环中只给「停止循环」（落 `.auto-rework.json` + 取消正在跑的审核）。结论条显示 `第 k / N 轮 · 已花 $x`
——这是唯一的花钱闸门（实测 10 轮 ≈ $30，每轮递增）。见 §10.39。`check` 全绿。

**混链缺陷：一条来源下两条链被当成一个任务（2026-10-23，分批第 22 批）**：使用者要「自动 N 轮直到 PASS」，
查额度时发现**自动返工在他机器上一次都没触发过**。真机：来源 run `Q2SQ16` 下有两个**独立的根**
（`H5YM0E` 4 版讲 HTML 报告、`9D67DN` 14 版讲追溯原始文献），`sourceRunId` 相同、目标都是 `{"kind":"new"}`
⇒ 四份各自实现的"同来源+同目标"口径把它们当成一条链 ⇒ 列表**一行 18 版**、`.versions.json` 记了 18 条、
返工额度算成 `17 > 2` ⇒ **`createReworkRun` 一次都没被调用**（使用者只能手动点 10+ 次「反馈」，$29.81）。
修法：链条只认 `revisedFrom`（`apps/daemon/src/draft-chain.ts` 一处定义，四处调用方全改），
`.versions.json` 里别的链的条目自愈剔掉（`dropForeignVersions`，真机预演 18 → 14，剔掉的正是 A 链那 4 条）。
见 §10.38。`check` 2072 全绿（含一条 e2e：邻链有 3 版时本链仍必须真的派出返工，**红检过**）。

**反馈之后界面误报「这一步白跑」（2026-10-23，分批第 21 批）**：使用者「点反馈后，开始执行，但在其
审核执行阶段，提示……审核跑完了但没有留下可用的判决」。真机对账：终态审核 run 里"无判决"的 **0 条**、
判决**先落库再标完成**（25/25 提前 21–68ms）、接口取的是最新一次 ⇒ **那句话在描述一件没发生的事**。根因：
「反馈」走的是平台**自动**起审核那条路，而界面缓存的"实时状态"还留着**上一版审核的终态** `completed`，
于是把"刚起"算成"跑完没判决"；那个缓存只在手动「开始审核」时清空过。修法不是多补一处清空，而是让实时状态
**连着 runId 存、对不上就不采信**，并把这条判定整块拎成纯函数 `apps/web/src/lib/audit-bar.ts`
（4 条 `$:` 搬出 `.svelte`，才有单测）+ 6 条单测（★★ 就是你遇到的场景，**红检过**）。见 §10.37。
`check` 2062 全绿。

**审核方向收窄：机械判定先由平台跑（2026-10-23，分批第 20 批）**：使用者问「是否是审核的方向有问题，目前主要
审核的是什么」，量完他的 10 版链后拍板「不用检查具体功能，主要检查可执行性」。量到的两件事：① 38 条判决里 **67%** 压在
"命令能不能按原文跑通"上，方向性问题（该不该这么长/边界）只在第 1 版出现过一次；② **同一份内容被判出不同结论**
（第 4 版 通过·通过·不通过，内容一个字节没动；第 8 版 3 分钟内 needs_human→通过→不通过）。这一批：**平台定检**
（`apps/daemon/src/skill-exec-check.ts`：python `ast.parse` / `node --check` / `bash -n` 只解析不执行、引用文件在不在、
占位符有没有解释过、骨架、吞错写法只列事实）写进 `material/exec-check.md`（起审核前、每轮覆盖、审核者当已知事实；
⚠️ 缺工具的项标「没查」**不许当成通过**）+ **判据收窄成四件事**（脚本真跑 / 命令块能照敲 / 反规避 / 步骤衔接）并明确
**不审**（结果对不对、该不该这么长、依据、措辞）+ **老工作区的旧指令逐字认出并升级**（`_V1` 冻结；使用者自己改过的不动）。
见 §10.36。`check` 2056 全绿。

**「过程」劈成两个子 tab：草稿过程 / 审核过程（2026-10-21，分批第 19 批）**：使用者"过程分成草稿过程和审核过程，分 2
tab 页显示"。第 3 批这三块（审核问题清单 / 审核日志 / 起草 run）是一起搬进「过程」那一格的——那一格自己又摞了三块，
想看"起草者当时怎么写的"得划过一整份审核日志。现在：「草稿过程」= 起草 run（最后结果 / 完整日志两态）、
「审核过程」= 问题清单 + 审核日志；默认**有审核 ⇒ 审核过程，没审过 ⇒ 草稿过程**（永远停草稿过程的话，点「开始审核」
自动切过来会落回起草日志 = 第 ③ 批"审核过程看不到"复发；没审过还停审核过程则那一格是空的）。⚠️ **三个切「过程」的
入口都要一起改子 tab**（开始审核 / 看 N 条问题 / 看审核日志）——我一开始只切了外层，点「看 N 条问题」会落到草稿过程、
什么都看不到。关键判据 `processAuditPaneHasNoDraftBlock`（切到审核过程后页面上**没有**「起草 run」= 真劈开了）
+ `auditLiveSubTab`（**红检过**：去掉那一行 ⇒ 当场红且只有它红）。见 §10.35。`check` 2037 全绿、探针 **557** 全绿。

**差异基线补「原 skill」：默认也跟着翻（2026-10-21，分批第 18 批）**：使用者那句"skill 差异对比也应该是**原 skill**
变化"落地。三条基线各答一问：`previous` = 上一版草稿（快照）= "我这轮反馈改了什么"；**`original` = 这个任务开始时
那一份**（更新场景 = `material/existing-skill/`；新建场景 = **第一版**快照）= "相对原来那一份变成了什么样"；
`current` = 库里现在那一版 = "现在入库会发生什么"。**默认从 `previous` 翻成 `original`**（⚠️ 翻掉了第 14 批的决定，
探针判据一起改），取不到时**如实回退**并把响应里的 `against` 改成实际用的那条（否则结论条写着"对比原 skill"、
数字来自另一条基线）。按钮只在改版草稿或更新场景出现（⚠️ 我第一版让它常驻，探针那条"新建目标的草稿不给一个永远空的
切换"当场红 = 死接口）。判据特意做了**区分度**：e2e 造三版、每版改一行 ⇒ `original` 2 行 / `previous` 1 行；
探针两条 `+N`（默认 = 2、切上一版 = 1）成对；夹具从两版加成三版、且三版改到**不同的行**（否则两条基线都是 `+1 −1`）。
见 §10.34。`check` 2037 全绿、探针 **552** 全绿。

**按钮叫「反馈」+ 沉淀列表按任务聚合（2026-10-21，分批第 17 批）**：使用者同一句话的另外两件。① 名字「重新起草」→
「反馈」（开框那一下；发出那一下叫「提交反馈」——⚠️ 两个按钮**不能同名**，同名时探针按文案找按钮会找到框里那个提交钮，
量到 null；改名也要改全，探针里两处按文案找它，我第一版只改了一处）。② `listCrystallizeDrafts` 原来**一条 run 一行**
（他机器上一条 7 版的链 = 7 个条目）⇒ 现在按"同一来源 + 同一目标"聚合成**一行一个任务**（`runId` = 最新那一版、
`taskRunId` = 第一版、`version` = 第几版、`versionRunIds` 供界面认出"在看的是哪一行"）；可见性按最新那一版判；
**放弃 = 放弃整条链**。③ 顺手补掉第 16 批留下的两处错配：产出按**你问的那一版**给（旧版读快照——量出来才发现
`?draftRunId=<v1>` 与 `<v3>` 返回一样）、审核只对**当前那一版**成立（停在旧版点审核 ⇒ 409 `draft_not_current`）。
⚠️ 另修一个"判据读错地方"：`waitRevisedFrom` 原来翻列表找 `revisedFrom`，聚合后永远等不到（表现为超时而不是断言失败）。
见 §10.33。`check` 2034 全绿、探针 **550** 全绿。下一批：「与原 skill 对比」基线。

**一个沉淀任务 = 一个目录：反馈在原任务里执行（2026-10-21，分批第 16 批）**：使用者的判断「给意见后点"重新
起草"逻辑不好：新增加了一个沉淀任务，而不是在原沉淀任务中执行；原则上该叫"反馈"，差异对比也该是原 skill 变化」
——两条都量着成立（`listCrystallizeDrafts` 一条 run 一行；他机器上真有一条 **7 版**的链 `9D67DN→…→B3R0ST`，
每版各一间小屋）。现在：**首版那条 run 的小屋 = 这条链的任务目录**，之后每版**原地改**；改前把 `skill/` 快照进
`history/<上一版 runId>/skill/`（不可变、只写一次），版本记进 `.versions.json`。每一次反馈**仍然起一条新 run**
（run 是终态机），但"任务"是那个目录 + 那条链。★ 还做了**老数据自愈**（他机器上真有老形状的链：不自愈就会
静默读到首版的内容）——⚠️ 我第一版的门开错了（"表不存在才自愈"，而表早就被完成钩子写下了 ⇒ 一次都没迁），
e2e 把它逼出来了。见 §10.32。下一批：「反馈」文案 + 列表按任务聚合 + 「与原 skill 对比」基线。

**每版一间小屋 + 一个被使用者问出来的真缺陷（2026-10-21，分批第 15 批，⚠️ 模型已被第 16 批推翻）**：使用者看到日志里「工作目录已切换到
新任务」问"工作目录为什么需要变化"。答：那句**不是平台说的**（全仓库搜不到，是起草者自己说的：前半句来自 codex
的会话机制，后半句正是我们第 14 批那条"以磁盘为准"的纪律 ⇒ 它读到并照做了）；目录必须变是因为**版本不可变**
已压着五样东西（diff 基线 / 审核指纹 / 人改过的痕迹 / 回退 / 审核与起草共用同一间小屋）。★ 这一问还量出一个
**我第 14 批引入的真缺陷**：`thread/resume` 改不了线程的 cwd（参数只有 threadId），而 `turn/start` 的 `cwd` 一直
没传（文档标它"可选，thread 已带"——而"已带"在**跨目录 resume** 这条路上恰恰是错的，带的是旧目录）。
已修：**每轮显式给 cwd** + resume 的 cwd 与本次不一致时**告警**（让"它在哪个目录里干活"在日志里看得见），
并加了 `FAKE_RESUME_CWD` 开关（不然告警那段没东西量得到），**真跑过一次红**。见 §10.31。

**返工默认接上一版的会话，人改过就不接（2026-10-21，分批第 14 批）**：使用者判断"resume 更合适"，复核后
**同意**——第 13 批那个"必须全新进程"的结论错在把"**不需要**会话"当成了"**必须**不接"（当时还附了一条说重了
的理由，已在 §10.29 更正）。现在默认 `resumeFromRunId: 上一版`（codex 走 app-server 的 `thread/resume`，已实机
核过；被拒时回退新线程 + inbox 提醒）。唯一的真实风险（第 8 批起人能改草稿并落盘 ⇒ 会话记忆与磁盘不一致，
按记忆改会把人的改动覆盖回去）用 `.human-edits.json` 标记**结构上**挡住：人改过就走全新进程 + 以磁盘为准；
两种情况的"依据是什么"都写进小屋索引页。判据三条一组（接 / 人改过不接 / 被拒仍改得对），
**并真跑过一次红**（去掉 resume ⇒ 两条红）。见 §10.30。

**返工起的是全新 codex，不是接上一版的会话（2026-10-21，分批第 13 批，⚠️ 结论已被第 14 批推翻）**：使用者问「点"重新起草"是重新启动
一个 codex，还是 resume 一个 codex」。量出来是**全新起一个**（`startReviseRun` 新 run id + `executor.submit`
**不带** `resumeFromRunId` ⇒ 执行器判「这不是重试，没有可恢复的上文」⇒ run 日志写「会话：全新开始」）。
"基于上一版改"靠的是**磁盘**：新小屋的 `skill/` 里就是上一版 + `material/feedback.md` 是那条意见（第 10 批）。
判据钉在 e2e（先量"上一版确实留下了 sessionId ⇒ 接得上"，再量"没接"），**并真跑过一次红**（临时接上会话 ⇒ 红）。
⚠️ **任务**那条链的返工（`createReworkRun`）**会** resume——两条链有意不同，见 §10.29。

**意见框一开就有审核者的反馈（2026-10-21，分批第 12 批）**：使用者原话「审核不过后，是否可以将
"审核问题清单"直接填入"按意见重新起草"的框中，**让用户点反馈**」。查出当时那个按钮做错两件事：① 填完
**立刻提交**（人连要发出去的话都没看见，更不能改）；② 只填 `[严重度] 一句话`，**位置与原文全丢了**
（第 10 批刚把返工改成"基于上一版改"，没位置起草者只能猜）。改法（**形状改过两次**，见 §10.28）：点「按意见再改一版」⇒ 意见框打开、**里面已经填好**审核者的反馈
（带位置与原文）、光标在框里，提交仍由人点；「按意见重新起草」与中途那版「填入审核问题」两个按钮**都撤掉**
（同一个动作只有一个入口）。清单拼法在 `apps/web/src/lib/crystallize-feedback.ts`（纯函数 + 3 条单测，
形状与 daemon 那份逐条对齐——两份都会进同一个 `feedback.md`）；**人改过的字一个字都不覆盖**。
探针 **549 项全绿**。见 §10.28 / §10.28.1。

**死词条与"死活判据"（2026-10-21，分批第 11 批）**：前几批我两次说"有两个死词条"——这一批量了一遍，
**真正的死词条是 61 个**（之前只查了自己刚动过的那两个，没有判据只有印象）。判据必须两条：源码里的
字面量用法 **或** 落在**动态拼接的命名空间**里（`` `term.conclusion.${x}` `` 这类没有字面量）；
只扫一个前端（远端管理页在 `apps/remote/web/src/`）与**把构建产物当源码**（`dist/` 含全部词条 ⇒
判据永远绿）是两个已实测的坑。`findDeadKeys` 做成纯函数并用手写夹具单独量（含"空源码 ⇒ 全死"），
**并且真跑了一次红**（临时塞一条死键 ⇒ 红并点名；拿掉 ⇒ 绿）。删掉 61 条死键后 i18n 守卫 17 条全绿。
见 §10.27。

