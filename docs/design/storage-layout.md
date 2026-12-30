# 落盘格式（存储地图）

> 这份文档回答一件事：**东西到底存在哪个文件里、哪个文件说了算、能不能直接改**。
> 讲的是"现在程序真会写出来的形状"，不是设想。还没落地的功能会在对应小节末尾单独标出（今天只有编排内建智能体）。
>
> 相关文档：[`architecture.md`](./architecture.md) §5（存储端口与适配器）、
[`agent-directory.md`](./agent-directory.md)（智能体目录化的设计与理由）、
[`../reference/skills.md`](../reference/skills.md)（技能手册）。

---

## 0. 三条不变式

这三条是**判据**，不是风格偏好。新加一种东西时先对一遍：

1. **结构化的进 json，成篇的正文进独立文本文件。**
   json 给机器读（会变、要校验、要索引）；正文给人读（要能 `cat`、能改、能 `git log`、
   能 diff）。`agent.json` 里**没有** `instructions`，正文在 `instructions.md`——
   这是同一个决定的两半。
2. **一个实体 = 一个目录**（而不是"一堆实体挤一个 JSON 文件"）。
   智能体是 `agents/<名字>/`、技能是 `<root>/<名字>/`、编排是 `workflows/<id>/`（§7）、
   定时任务是 `schedules/<id>/`（§8）——都是「一个实体一个目录」。
   目录化换来三件好事：人能直接打开、删一个不影响别的、坏一个不会毁掉全部。
3. **权威只有一个。** 正文文件（`.md` / `.js`）是权威，索引记录里只留元数据；
   镜像文件的第一句必须写明"改它不生效"。
   两处都能改、谁赢说不清，是本仓库最恨的那类缺陷（"看起来生效了"）。
4. **功能与日志分两棵树（D281）。** `db/` 是**数据**（删了 = 丢东西），`logs/` 是
   **只为排查软件问题**的流水（整个删掉，功能不降级）。判据只有一句：
   **`logs/` 里的任何东西，删掉之后不该有任何功能读不到它要的东西。**
   反过来说——一个东西如果是功能要的，它**不许**只住在 `logs/` 里。
   （这条是被一次真实的混淆逼出来的：过去 agent 的回复、任务的最后结果、起草的
   ③ 任务块**只存在 run 的消息流里**，于是"清日志"等于"清功能"，而使用者对日志的
   定义很干脆：「我指的日志主要是为软件 DEBUG 用的」。）

---

## 1. 五个根（+ 工作目录）

`~/.agentdeck/` 下面按**谁会去翻**分开。数据目录是"应用自己的事"，其余是"使用者的东西"：

| 根 | 缺省 | 放什么 | 为什么在这个位置 |
|---|---|---|---|
| 数据目录 | `~/.agentdeck/data` | store 记录、run 日志、blob、智能体目录、编排、定时任务、运行时受管配置 | 程序内部状态，刻意隐藏（`cli.ts` 的 `DEFAULT_DATA_DIR`） |
| 技能（安装的） | `~/.agentdeck/skills` | 每个技能的 `SKILL.md` + 支持文件 | 使用者会想打开看、想改 |
| 技能（提炼的） | `~/.agentdeck/skills-mine` | `source: 'mine'` 的技能正文，**同时是一个 git 仓库** | 提炼的和安装的**物理分离**（D80："不应该混在一起"），且要能回退 |
| 语音 | `~/.agentdeck/asr` | `settings.json`、`models/`、`models.lock.json` | 模型几百 MiB、设置是人会去调的东西，人要看得见（第 277 批；~~`vocab.json`~~ 随替换表整层退场，见 voice-dictation §7） |
| `remote` 频道 | `~/.agentdeck/remote/` | `data/`、`skills/`、`skills-mine/`、`asr/`、`settings.json`；工作区根为 `~/agentdeck-workspace-remote/` | 与 default 完全隔离；下载目录实时从该频道自己的已安装内容生成，不复制另一实例的数据 |
| 工作目录 | `~/agentdeck-workspace/<类型>-<id>/` | agent 的真实产出 | 刻意**不隐藏**：agent 写的东西要能在 Finder 里直接翻（§12） |

> 核心层的兜底值都在数据目录之内（`<dataDir>/skills`、`<dataDir>/asr`……），
> **绝不碰家目录**：测试与嵌入式调用忘了传参数时，不该在使用者家目录里造目录。
> 面向使用者的默认值只在 `apps/daemon/src/cli.ts` 一处算（`--skills-root` / `--asr-root` 可覆盖）。

---

## 2. 数据目录全图

```
~/.agentdeck/data/
├── meta.json                     { formatVersion, instanceId }
├── lock                          { pid, startedAt } 单进程锁
├── device.json                   { id, name, createdAt, lastSeenAt }
├── migrations.json               **迁移账本**（跑过哪些一次性迁移；§14）
│
├── db/                           ★ 功能数据（D281）：删了 = 丢东西
│   ├── workspaces.json           workspace 记录（普通 JSON 数组，**不是日志**，§6）
│   └── workspaces/<wsId>/
│       ├── collections/<集合>.jsonl(+.snapshot)   任务 / run / 对话 / 技能索引…（§10）
│       ├── runs/<runId>.json     **这条 run 的结果摘要**（终稿 + ③ 任务块，D281）
│       └── blobs/<前两位>/<sha256>  内容寻址（不可变，路径即摘要）
│
├── logs/                         ★ 只为排查（D281）：整个删掉，功能不降级
│   ├── daemon/daemon-YYYY-MM-DD.log   daemon 自己的输出（按天切，留 7 天）
│   └── workspaces/<wsId>/
│       ├── runs/<runId>.jsonl    这条 run 的消息流（§9，debug 主体）
│       └── audit/audit.jsonl     审计（跑过什么、用了哪个 CLI 版本与 argv）
│
├── agents/<名字>/                ★ 一个智能体 = 一个目录（§3；**目录名 = 名字的 slug**，D231）
│   ├── agent.json                结构化（**不含指令正文**）
│   ├── instructions.md           指令正文（**组装前**：内置 = 身份块，自建 = 全文）
│   ├── memory.jsonl              它自己的记忆（权威；§5）
│   └── skills/<技能名>/          它**独有**的技能（文件资产：不进技能库、不进技能页、不可卸载）
│       ├── SKILL.md              正文
│       └── <支持文件…>           ★ D288 起支持（`tools/` / `LICENSE` 这类；注入时一起下去）
│
│
├── workflows/<workflowId>/       ★ 一条编排 = 一个目录（§7）
│   ├── workflow.json             结构化（**不含代码**）
│   ├── main.js                   编排代码本体
│   └── agents/<名字>/            **编排内建智能体**（D234 已落地；只在编排里有效）——与 agents/<名字>/ 同形：
│       ├── agent.json            id / name / skillIds / 时间（不含指令）
│       ├── instructions.md       它的话（组装前正文）
│       └── skills/<技能名>/SKILL.md 它的独有技能（D228：注入通道按**来源**取目录，
│                                  不再要求"这个智能体在库里有一条 AgentId"）
│       ⚠️ 目录名是**名字的 slug**（D235）；技能就在**它自己的目录里面**——
│          绝不另开 `agents/<agentId>/skills/`（一个实体一个目录）
│
├── workflow-runs/<runId>.json    编排运行记录：一条运行一个文件
│
├── schedules/<scheduleId>/       ★ 一条定时任务 = 一个目录（§8）
│   ├── schedule.json             配置（cron / 执行者 / 启动方式 / 计数 / 上次触发）
│   ├── task.md                   任务模板正文（`{{date}}` 这些变量的宿主）
│   └── records.jsonl             触发记录（一行一条，最老在前，最多 50 行）
│
├── claude-config/                claude 的受管配置目录（D78，§11）
├── codex-config/                 codex 的受管 CODEX_HOME（§11）
├── tool-tmp/                     脚本临时目录（跑完即删）
│
```

> ⚠️ 想看"哪些文件可以放心删"：只看 `logs/`。`db/`、`agents/`、`skills*/`、`workflows/`、
> `schedules/` 与 `workflow-runs/` 全是**功能数据**，删一个就少一个东西。

> 一句话读法：**凡走 JSONL 的都是「会不断变化的业务记录」（`db/…/collections/`），
> 凡是一个实体一个目录的都是「一份配置 + 一篇人能读的正文」（`agents/` `workflows/`
> `schedules/`）**。两种形状不混用——JSONL 记"它变过几次"，目录记"它现在是什么"。
> 而 `logs/` 是**第三类**：它不是业务记录，是**排查材料**（消息流 / 审计 / daemon 输出），
> 所以它单独一棵树、可以整个删（D281）。

---

## 3. 智能体 —— `agents/<id>/`

```
~/.agentdeck/data/agents/<名字>/
├── agent.json          结构化（**不含指令正文**；**`id` 在这里**，是身份）
├── instructions.md     指令正文（**组装前**：内置 = 身份块，自建 = 全文）
├── memory.jsonl        这个智能体自己的记忆（逐条 op 日志，§5）
└── skills/<技能名>/SKILL.md 它**独有**的技能（文件资产，不进技能库、不进技能页、不可卸载）
```

**`agent.json` 里有什么**（一条真实记录，字段顺序为落盘顺序）：

```json
{
  "id": "01M2BK765WFDGEPXZR2SC8RXN8",
  "workspaceId": "01M2BK765DFY6N007DBF6QWDP4",
  "name": "助手审核员",
  "model": null,
  "runtimeKey": "default",
  "workDir": null,
  "skillIds": [],
  "toolIds": [],
  "env": {},
  "createdAt": 1789243136173,
  "updatedAt": 1795100185223,
  "reviewStandard": null,
  "memoryEnabled": false,
  "instructionsAssembled": false,
  "owner": "user",
  "entries": ["chat", "task", "workflow"]
}
```

平台成员还会带 `builtin: true` / `builtinKind`（老记录）、`owner: "platform"`。

⚠️ `toolIds` 是**历史字段**：工具包随动作能力退场（D123），协议里已经删了这个键，
所以只有老记录里还留着 `"toolIds": []`；新写入不会再出现它。同理 `reviewStandard`
只剩"老数据的判断依据正文"一个作用（搬家入口还在），`instructionsAssembled` 只有迁移过的老记录才有。

| 文件 | 谁写 | 谁读 | 语义 |
|---|---|---|---|
| `agent.json` | `writeAgentDir()`（`packages/store-file/src/agent-dirs.ts`） | `readAgentDir()` | 结构化信息；**永远不含 `instructions`** |
| `instructions.md` | 同上 | 同上（读回时拼成一条 `Agent.instructions`） | 组装**前**正文 |
| `memory.jsonl` | store 端口 `insertMemoryEntry` | `listMemoryEntries` | 记忆的**权威** |
| `skills/<技能名>/SKILL.md` | store 端口 `writeExclusiveSkill(owner, …)` | `listExclusiveSkills(owner)` | 这个智能体独有的技能（**按来源定位**，见下） |

**目录名 = 名字的 slug，身份仍是 `agent.json` 里的 `id`**（D231，方案 D）：

| | 是什么 | 会不会变 | 谁在用 |
|---|---|---|---|
| `agents/<目录名>/` | **标签**（`助手审核员`） | 改名就跟着改（`slugForAgentName(name)`） | 人（Finder / 终端里一眼认出来） |
| `agent.json` 的 `id` | **身份**（ULID） | **永不变** | 程序：`Run.agentRef.id`、`Issue.assignee`、`conversation.agentId`、`platformSlots`、`executorId`、`MemoryEntry.agentId` |

带来的三件事：

1. **改名不再动引用**：改名 = 改 `name` 字段 + 改目录名，8 处引用一个都不动（id 没变）；
2. **解析不能拼路径了**：`FileStore` 维护 `id → 目录名` 的内存索引（启动时 `readdir` 建，**miss 时全量重扫一次**自愈）；磁盘是真相，缓存只是缓存；
3. **两个访问器**：`getAgentById(id)`（历史/快照/槽位）与 `getAgentByName(name)`（人给的句柄；撞名返回 `ambiguous`，**不猜**）。

目录名的规则见 `packages/store-file/src/agent-slug.ts`：保留中文、ASCII 转小写（APFS 大小写不敏感）、
非法字符折 `-`、长度 60、点开头与 Windows 设备名加 `agent-` 前缀；slug 撞车加 `-2` / `-3`。

> 迁移（一次性，`migrations.json` 记 `agent-dir-names`）：`agents/<ULID>/` → `agents/<名字>/`，
> 两步 rename（大小写不敏感的文件系统上直接改会 `EEXIST`），**`agent.json` 里的 id 一个字都不改**。
> 实测（真数据拷贝）：11 个智能体全部改名，按 id 仍能取到人、`instructions.md` 跟着目录走。

**独有技能按「来源」定位，不按 `agentId`**（D228，2026-11）：

| 来源 | 目录 | 谁能用 |
|---|---|---|
| `{ kind: 'agent' }` | `agents/<id>/skills/` | 智能体页里的那条记录 |
| `{ kind: 'workflow-agent' }` | `workflows/<wid>/agents/<名字>/skills/` | **编排内建智能体**（不在库里、没有 AgentId） |

> ⚠️ **目录名是小写 `skills/`**（D229，2026-11 使用者定的）。文件名仍然是 `SKILL.md`
> ——那是技能规范约定的**文件**名，与目录名无关，别跟着改。
> 老盘上的 `SKILL/`（大写）在开库时**自动改名**：两步 rename（先 `skills.tmp-<随机>` 再
> `skills`）——大小写不敏感的文件系统（macOS 默认 APFS）直接改大小写会报 `EEXIST`；
> 两个目录同时存在时**不合并**，只在启动日志里点名叫人处理（合并技能目录等于猜哪一份对）。

改之前端口上那四个方法第一个参数就是 `agentId`——于是"独有技能放在哪"被硬绑在
"这个智能体在库里有一条记录"上，编排内建智能体就无法带独有技能（而它恰恰最需要）。
现在参数是 `ExclusiveSkillOwner`（描述符），**目录由存储实现解析**：
`agent` 那一种的形状归 `agent-dirs.ts`，`workflow-agent` 的归 `workflows-dirs.ts`，
daemon 在装配 `FileStore` 时把"owner → 目录"的解析函数注入进去
（`FileStoreOptions.exclusiveSkillsDir`）。**路径词汇不进端口**（FR-STOR-03 那条机器判据）。

注入那一层（`apps/daemon/src/agent-injectable-skills.ts`）也因此只剩**一份实现**：
入参从"一个 `Agent`"改成 `SkillSources`（工作区 + 库 id 清单 + 独有技能来源），
两种来源读出来的 payload 逐字相同——判据在 `apps/daemon/src/agent-injectable-skills.test.ts`。

**为什么 `agent.json` 不含指令**：人打开目录看到的应该是"这个智能体自己的话"（`.md`），
机器要的是字段（`.json`）。混在一起，改一句话就得动结构，而且 diff 出来满屏 JSON。

**组装前 vs 组装后**：内置成员存的是**身份块**，平台守则由 `effectiveInstructions()`
**运行时**拼（`apps/daemon/src/builtin-drafter.ts`）。所以"改平台守则"不该改写每一条
内置的记录；`instructionsAssembled === true` 只出现在老数据（那时存的就是全文），读时不再拼。

**坏文件的语义（刻意这样）**：
- `agent.json` 读不到 ⇒ 这条当**不存在**（`readAgentDir` 返回 `null`），跳过继续读别的目录；
- `instructions.md` 读不到 ⇒ 正文空串——内置会被启动自愈补回，自建的会露出"指令空"。

---

## 4. SKILL —— 一个技能一个目录

```
~/.agentdeck/skills/<名字>/                ← 装进来的（source: github / local）
├── SKILL.md                               ← 权威正文
└── references/…                           ← 支持文件（任意相对路径）

~/.agentdeck/skills-mine/<名字>/SKILL.md   ← 自己提炼的（source: 'mine'），**整个根是 git 仓库**
```

**名字只有一个，而且是业界规范的那个 `name`**（D236，2026-11）：

| | 值 | 约束 |
|---|---|---|
| 技能名 | `research-and-write-article` | 小写字母/数字/连字符、≤64、**必须与目录名一致**（[Agent Skills 规范](https://agentskills.io/specification)：frontmatter 只有 `name` + `description`，没有 `slug` 这一说） |
| 它同时是 | 目录名、注入目录名（`<CLI技能根>/<名字>/SKILL.md`）、引用键（装/覆盖、`mine` 遮蔽安装、受管清单、路由） | —— |

> ⚠️ 改之前有两个字段：`slug`（权威名）+ `name`（显示标签，≤200 任意字符）。
> 实测 13 条技能里 12 条两者逐字相同、2 条没写 name、1 条不同名（`asd-ste100-skill`
> 的 frontmatter 写 `asd-ste100`），而注入时那条"不一致"会被**改写成 slug**。
> 也就是说显示名几乎恒等于 slug —— 合并成一个，用规范的名字叫它。
> **代价如实记**：中文显示名没有地方放了，标题要写进 `description`（规范里 ≤1024，
> 也是模型挑技能的信号）。老 `skill.jsonl` 记录**以 `slug` 为准**（它就是磁盘上的目录名；第一版写"优先 name"会去 `skills/研究/` 找 `slug: research` 的正文 ⇒ 正文空），读出来的记录里不再留 `slug`。

**正文在磁盘、索引在日志**（2026-10 起，没有例外）：

| 在哪 | 有什么 |
|---|---|
| `<root>/<名字>/SKILL.md` + 支持文件 | **权威**：正文与全部文件。改这里就生效 |
| `log/skill.jsonl`（一条 put 记录） | 索引与元数据：`id` / `workspaceId` / `name` / `description` / `source` / `sourceRef` / `version` / 时间（老记录里名字那一栏叫 `slug`，读时兼容） |

> ⚠️ 层次要说清：**索引是按 workspace 的**（`workspaces/<ws>/log/skill.jsonl`），
> **正文是全局一个根**（`skillsRoot`，跨 workspace 共享）。同一个名字在两个 workspace
> 里装两次，盘上是一份文件、日志里是两条索引。

**新记录不再带 `body`**（正文在磁盘上）。老记录里仍可能有 `body` / `allowedActions` /
`verdictSchemaVersion`——那是 2026-10 之前的形状，**只读兼容**，不迁移、不重写。

三条配套纪律：
- **覆盖安装先清空再写**（`writeSkillFiles`）：上一版有、这一版没有的支持文件必须消失，
  否则"磁盘为准"下会留着幽灵文件，下次注入又被写进工作目录；
- **支持文件路径必须待在技能目录里**（拒 `..`、绝对值、`\` 开头、盘符开头——Windows 形态也挡）；
- **`skills-mine` 是 git 仓库**：daemon 自动 commit，人能 `git log` 看"这条什么时候沉淀的、怎么变的"。

**注入到工作目录时的归属清单**：`<workDir>/<skills.dir>/.agentdeck-managed.json`
（内容 `{ names: [...] }`；**老清单写的是 `{ slugs: [...] }`，读时两种都认**；**它落在工作目录的注入目录里，不在技能根里**——技能根本身没有
任何清单文件，`<root>/<名字>/` 下只有 SKILL.md 与支持文件）。清理时读的是**这份盘上的清单**，不是内存里的数组——
所以哪怕参数传错，也删不到使用者自己放的技能；清单读不到/坏掉 ⇒ 当空（**宁可少删**）。

---

## 5. 记忆 —— 一处落盘，在智能体目录里

| 位置 | 角色 |
|---|---|
| `agents/<名字>/memory.jsonl` | **唯一落盘（权威）**。逐条 `{seq, at, op: 'put'\|'del', id, value}`（与 `log/*.jsonl` 同一种日志形状） |

- 记忆**跟着智能体走**（D112）：删智能体连目录一起删，不留孤儿。
- 注入时按 `sortMemoryForInjection` 排序（置顶 → 类别 → 时间），这是唯一排序出处。
- **~~`<dataDir>/memory/<agentId>/MEMORY.md` 镜像 + git 历史~~：整层已删（2026-12，D423）**。
  它对功能无用（没有任何读取方、没有接口/界面暴露路径，置顶切换也从来没同步过它），
  而"一份看起来能用、实际没人用"的产物比没有更糟（硬约束 5）。老数据目录里残留的
  `memory/` 是一份孤儿，人可以随手删掉——平台不再读写它。

---

## 6. 工作区登记表 —— `workspaces.json`（D226，2026-11 已落地）

```
~/.agentdeck/data/db/workspaces.json     一个普通 JSON 数组（今天 1 条），整文件原子写
```

> ★ D281：它跟着库搬到 `db/` 了。老位置（数据目录根）的那份由启动迁移搬过来
> （`db/` 里已有就不覆盖，两份都在时会 `warn` 点名叫人确认）。

**改了之前是什么**：`workspaces.jsonl`——与 issue / run 那些**业务集合**共用同一套
append-only 日志。真机上量到的样子：**一个**工作区、**87 行**、**67 KB**（每次保存设置都是
`put`，整条记录再追加一份），而且当时 `compact()` **没有任何生产调用点** ⇒ 只增不减
（D227 补上了回收，见 §10）。
迁移后同一个工作区是 **1060 字节 / 1 条**。

| 文件 | 角色 |
|---|---|
| `workspaces.json` | workspace 记录（`locale` / `defaultAgentId` / `defaultRuntimeKey` / 三档模板 / `memoryPrefixes` / `localSkillDirs` / `runtimeConfigIsolation` / **`hiddenSkillDirs`**（D426：技能页「本机目录里的技能」不看哪几个目录，空 = 全看）/ **`platformSlots`** 槽位表 / 时间），整文件原子写 |
| ~~`workspaces.jsonl.migrated`~~ | D226 时是留档；**D227 起迁移核对通过就删掉**（启动时还会扫一遍数据目录根，清掉历史遗留的 `.migrated`） |

为什么日志对 workspace 没有用（逐条对照 `log.ts` 头注释里那三个理由）：
历史——没有任何代码读它的历史，界面上也没有「工作区版本 / 回滚」；回放导入——那是给
业务实体用的；崩溃安全——整文件原子写（tmp → fsync → rename）给的是**同一个**保证。

> ⚠️ **这份文件是「数据目录的总钥匙」**：`#stores`（每个 workspace 的日志、runs、blobs）
> 全是按它登记的 id 打开的。它丢了，daemon 会新建一个「默认工作区」（新 id）——
> 界面看起来数据全没了，而文件其实还在 `db/workspaces/<老 id>/` 里。所以装载时有一条
> **按数据自愈**的兜底（见下），这是这一轮比"省空间"更重要的那半。

**装载三步**（`FileStore.#loadWorkspaces`）：

1. 读 `workspaces.json`（正常路径）；
2. 读不到且老 `workspaces.jsonl` 还在 ⇒ **回放**（`put` 覆盖 / `patch` 合并 / `del` 删除）
   成最后状态、写进新文件、**核对通过后删掉老文件**（D227；核对不通过就原样留着并报错）；
3. 还是空的、或**登记表缺了盘上有的工作区** ⇒ **按数据重建**：来源是
   `db/workspaces/<id>/` 目录（老库还停在 `workspaces/<id>/` 时先搬）**+**
   `agents/<id>/agent.json` 里的 `workspaceId`
   （智能体是平铺的，不属于哪个工作区目录——只扫目录会在"只有智能体"的数据目录上一无所获）。
   名称在目录里没有留档 ⇒ 用默认名，并打一条 `info` 说清。

> 实测（真数据的一份拷贝）：首开把 87 行回放成 1 条（`locale: zh` / `runtime: codex` /
> 5 个槽位 / 2 个本地技能目录全都还在），老文件核对通过后被删除；
> 手工删掉 `workspaces.json` 再开 ⇒ 打印「登记表缺了盘上已有的 1 个工作区，已按数据重建」，
> 11 个智能体照常读得到；第三次开没有任何迁移/自愈日志（幂等）。

## 7. 编排 —— `workflows/<id>/`（D224，2026-11 已落地）

```
~/.agentdeck/data/workflows/<workflowId>/
├── workflow.json     结构化（id / name / source / templateKey / 时间）——**不含代码、不含 inlineAgents**
├── main.js           编排代码本体（纯文本）——与 instructions.md 同一个角色
└── agents/<名字>/    **编排内建智能体**（D234；目录是真相，`workflow.json` 里不存第二份）
    ├── agent.json      id / name / skillIds / 时间
    ├── instructions.md 指令
    └── skills/<技能名>/SKILL.md 它的独有技能（D228 的来源机制；D235 起就在这个目录里）

~/.agentdeck/data/workflow-runs/<runId>.json    一条运行一个文件
```

**改了之前是什么**：`workflows.json` / `workflow-runs.json` 各是一个大数组（真机上 1 条 /
848 B 与 23 条 / 47 KB），整文件原子替换；读失败是 `catch { return [] }`——
**一个坏字节 = 编排页全空，而且日志里一个字都没有**。

| 智能体 | 编排 | 作用 |
|---|---|---|
| `agents/<名字>/agent.json`（不含正文） | `workflows/<id>/workflow.json`（不含代码） | 机器读的结构化信息 |
| `agents/<名字>/instructions.md` | `workflows/<id>/main.js` | 人读的正文，磁盘为准 |

三条随之而来的行为（都在 `apps/daemon/src/workflows-dirs.ts`）：

1. **写**：`saveWorkflow()` 写这一条的两份文件（都原子写）；`saveWorkflowRun(run)` 只写
   **这条运行**的那个文件——引擎每步都会 persist 一次，以前每次都重写全部 23 条。
2. **读**：**逐条读、逐条报**。`workflow.json` 坏掉 ⇒ 那一条跳过 + 报错误，其余照常；
   `main.js` **缺了** ⇒ 那一条**照样列出**（代码为空）+ 报错误——"元数据在、代码丢了"
   必须让使用者看见（列出来他才知道该把代码贴回去），而不是让编排悄悄从页面上消失。
   启动日志把迁移条数与每一条错误都打出来（`info` / `warn`）。
3. **删**：`DELETE /api/workflows/:id` 删的是**定义目录**；运行记录在**另一棵目录**，
   刻意不跟着删（任务页里那条 issue 还指着它的运行记录）。

**迁移**（`migrateLegacyWorkflows` / `migrateLegacyWorkflowRuns`，启动时自动跑一次）：
老文件里的每条落成目录（目录已存在就跳过），然后**回读核对**（新存储读得回来、条数不少于迁入的）
——通过才**删掉**老文件（D227：不再留 `.migrated` 档）。老文件是坏 JSON ⇒ **报错、不删**
（迁移不许掩盖坏数据）。幂等：跑完就没有原名文件了，再跑直接返回 `null`。

> 实测（真数据的一份拷贝）：1 条编排 + 23 条运行 → `workflows/01M7DP…/` 一个目录
> （`workflow.json` 无 code、`main.js` 339 字）+ `workflow-runs/` 23 个文件；
> 老文件核对通过后被删除；第二次跑 `migrated: null`。

**编排内建智能体**（D234，2026-11 已落地）：`workflows/<id>/agents/<名字>/`，形状与账号
智能体逐个对齐（`agent.json` 不含指令、`instructions.md` 是正文、`skills/` 是它的独有技能）。
两条规矩与 §3 一致：**目录名是名字的 slug（标签）**、**`agent.json` 里的 `id` 是身份**
（`Run.agentRef.id` 存 `inline:<编排id>/<id>`），所以改名只搬目录、引用一个不动。
`inlineAgents` **不写进 `workflow.json`**——它是从目录读出来的（目录是真相）。

> ⚠️ **D235 的坑**（这一层刚落地时就踩了）：独有技能的目录**必须在它自己的目录里面**
> （`agents/<名字>/skills/`）。D228 提前定形状时写的是 `agents/<agentId>/skills/`——那时
> 内建智能体还没落地、手上只有 id；D234 把实体目录改成名字后，那个函数**结构上改不动**
> （它拿不到名字），于是同一条内建智能体会被拆成 `agents/<名字>/`（实体）与
> `agents/<ULID>/skills/`（技能）两个目录，后者在列表里还看不见（没有 `agent.json`）。
> 现在 `workflowAgentExclusiveSkillsDir` 是 **async**、按 `id` 精确读目录、找不到返回 `null`
> （读 ⇒ 空列表、写 ⇒ 抛错，与账号智能体同一口径）。
> **一条通用教训**：谁算出"实体目录名"，谁就得是唯一的路径来源——别让第二个函数自己拼。

| 方案 | 代价 | 结论 |
|---|---|---|
| 只带 `skillIds`（**引用技能库**里的技能） | 零：`loadInjectableSkills` 已经在做"库 id → 注入"，内建智能体只是多传一份 id | ✅ 已落地（D234） |
| 带 `skills/<技能名>/SKILL.md`（**该编排独有**的文件资产） | 存储与注入都已接好（`agents/<名字>/skills/`）；但**编排页还没有"内建智能体 → 它带的技能"面板**，写了就是"盘上有文件、界面上没有落点" | ⏳ 存储已就绪、**面板尚未做**；做面板时一起开放写入口 |

> 口径一句话：**能引用就别复制。** 库技能是共享的（`skillIds` 引用，改一处全生效）；
> 只有"这条编排专属、且使用者真会去编辑"的东西才值得落成文件资产——而"真会去编辑"
> 的前提是界面上有入口，否则它只会变成盘上的孤儿。

## 8. 定时任务 —— `schedules/<id>/`（D225，2026-11 已落地）

```
~/.agentdeck/data/schedules/<scheduleId>/
├── schedule.json     结构化配置（cron / 执行者 / 启动方式 / 计数 / 上次触发）——**不含任务正文**
├── task.md           任务模板正文（`{{date}}` 这些变量的宿主）
└── records.jsonl     触发记录，一行一条（**最老在前**），最多 50 行
```

**改了之前是什么**：一个 `schedules.json` 大数组（真机 3 条 / 64 KB，其中三条任务正文分别是
**6564 / 6628 / 11150 字**，全塞在 json 字符串里）；读失败是 `catch { return [] }`——
文件一坏就表现为「一条定时任务都没有」，而**定时任务没了 = 到点什么都不再发生**。
这比「少显示一行」严重得多，所以这一轮的重点有一半在「读账要说话」。

| 文件 | 角色 |
|---|---|
| `schedule.json` | 配置（你在界面上改的东西）：`id / name / enabled / cron / executorType / executorId / workDir / resumeMode / triggerCount / lastRunId / lastTriggerAt / 时间` |
| `task.md` | 任务模板正文——与 `instructions.md`、`main.js` 同一个角色（人写的 prompt 不进 json） |
| `records.jsonl` | 「它干过什么」：一行一条 `{ triggeredAt, runId, issueId, status, note }`；界面上仍是「新的在前」（读回时反转） |

三条随之而来的行为（`apps/daemon/src/schedules-dirs.ts`）：

1. **写**：`saveSchedule()` 写这一条的三份文件（都原子写），**最后**写 `schedule.json`
   ——它是这个目录的「存在证明」（列表只认它）。触发一次 = 更新计数 + 一条记录，同样只写这一条。
2. **读**：**逐条读、逐条报**。配置坏 ⇒ 跳过那条 + 报错误；`task.md` 缺 ⇒ **照样列出**
   （正文空）+ 报错误；`records.jsonl` 里**坏一行只跳过那一行**（一行一条换来的好处）。
3. **删**：删整条目录（配置 + 正文 + 记录一起走）。这里与编排刻意不同——编排的运行记录
   挂在任务页那条 issue 上，所以删定义不删历史；而定时任务的记录**只属于它自己**，
   连它一起删是对的。

**迁移**（`migrateLegacySchedules`，启动时自动跑一次）：口径与编排那次逐条相同——
目录已存在就跳过；迁完**回读核对通过才删** `schedules.json`（D227）；老文件是坏 JSON ⇒
报错且**不删**；幂等（跑完再跑返回 `null`）。

> 实测（真数据的一份拷贝）：3 条 → 3 个目录（`schedule.json` 的键里没有 `taskText` / `records`），
> 老文件核对通过后被删除，第二次跑 `migrated: null`。新建 / 改正文 / 删除走 HTTP
> 也各验过一遍（改的是 `task.md`，删的是整个目录）。

## 9. run、消息流、会话（D281 重写）

| 位置 | 内容 | 权威 | 在哪棵树 |
|---|---|---|---|
| `db/workspaces/<ws>/collections/run.jsonl` | run 记录（一条 run 一行 put，状态变化是 patch） | **权威** | 数据 |
| `db/workspaces/<ws>/collections/{conversation,chat-turn}.jsonl` | 对话本体 + 回合 | 权威 | 数据 |
| `db/workspaces/<ws>/runs/<runId>.json` | **这条 run 的结果摘要**（`finalText` 终稿 + `taskBlock` ③ 任务块） | **权威**（功能读它） | 数据 |
| `logs/workspaces/<ws>/runs/<runId>.jsonl` | 这条 run 的消息流（`{type, seq, at, tool, content, input, output, …}`，**只追加不修改**） | 权威（**但只为排查**） | 日志 |

**为什么要有 `result.json`（D281）**：这些文本过去**只存在消息流里**——

* `finalText`：任务详情「最后结果」、对话里 agent 的回复、整理记忆的输入、
  `GET /api/task-workbench` 的 `preview`（都是"最后一段非空 text"这一个口径）；
* `taskBlock`：起草页「这一轮被交代了什么」里那块 ③ 任务。

消息流是**日志**（排查用、可删），而上面这些是**功能**。混在一起的后果是"清日志 =
清功能"，正是 D281 要拆开的。所以 executor 在**唯一收尾点**（`#finish`）从流水里算出
这一份写进 `db/`，之后功能**只读它**（读不到才回落流水：老 run 与正在跑的 run）。

> 这不是"双份真相"：写入方只有一个（`#finish`），流水是**原件**（逐条证据），
> `result.json` 是从原件算出的**派生结果**——两者职责不同，不是一个东西存两处。
>
> **旧 run 由启动对账补**（`run-outcome-backfill`，`apps/daemon/src/run-outcome-backfill.ts`）：
> D281 之前跑过的 run 没有摘要，不补的话"删 logs/ 不影响功能"只对**新** run 成立。
> 它只补缺的、不覆盖 executor 写的、消息流已被清理的跳过并计数（`storage-split.test.ts` 钉着）。

**消息流为什么单独存**：一次 run 可能几千条消息，而实体记录是低频状态变更。
混在一起会让集合压缩得又大又频繁。消息**只追加**，所以不需要 `JsonlLog` 那套索引，
只维护内存里的 `lastSeq`。

**智能体的聊天回复不在 `chat-turn` 里**：`ChatTurn` 只有你说的那句；回复读
`RunOutcome.finalText`（先）或那条 run 的流水（后补）。所以删掉 `logs/` 之后，
对话里 agent 说过什么**仍然在**（`apps/daemon/src/storage-split.test.ts` 钉着）。

---

## 10. 集合白名单与历史残留

`packages/store-file/src/file-store.ts` 的 `COLLECTIONS` 是**读哪些集合**的白名单，今天 12 项：

| 集合 | 状态 |
|---|---|
| `issue` / `comment` / `conversation` / `chat-turn` / `run` / `artifact` / `audit` / `inbox` | **在用**（有写入方、有消费方） |
| `skill` | **在用**（只留索引，正文在磁盘，§4） |
| `agent` / `memory` / `tool` | **只剩读**：智能体与记忆已目录化（§3/§5），工具包已退场（D123）——这三个名字**没有写入方，端口上也没有消费方**，留着只是历史包袱（删掉不影响数据，只是那几个老文件不再被读进索引） |

**磁盘上还躺着、程序完全不读的**（不在白名单里）：`group.jsonl` / `report.jsonl` /
`verdict.jsonl` / `action.jsonl`——对应的能力逐个退场了，文件**不删**（那是使用者的历史）。

**白名单就是这条边界的实现**：名单外的文件不会被读、更不会被连带删除；名单内坏掉的一行
也只影响那一条记录，不会拖垮整份。

**集合也分两棵树（D281）**：`audit` 落在 `logs/workspaces/<ws>/audit/audit.jsonl`
（审计是"事后追溯"，删了不影响任何功能路径——成本卡读的是 run 记录里的 `usage`），
其余集合全在 `db/workspaces/<ws>/collections/`。压缩对两者一视同仁（它们都是 `JsonlLog`），
但**设置页把两个数字分开报**（数据 / 日志），让人知道哪一边可以放心删。

**压缩（compact）＝ 唯一能把日志变小的机制**（D227 起**每次开库自动跑**）：
把当前状态物化成 `collections/<collection>.jsonl.snapshot`（审计在 `logs/…/audit/`），再删掉增量日志。
顺序不可颠倒——**先 fsync 快照落地，再删日志**（反过来崩溃会同时丢两者 = 清空工作区）。

判据是两条比例式，**任一**成立就压（`JsonlLog.pendingOps` 是 D227 为此加的）：

| 判据 | 算式 | 抓的是哪种 |
|---|---|---|
| 历史很长 | `pendingOps > max(200, 3 × 现存记录数)` | `run.jsonl`（状态来回改）：2811 条历史 / 397 条现存 |
| 日志很肥 | `字节数 > max(512 KB, 4 × 现存记录的字节数)` | `skill.jsonl`（老记录带正文副本）：4.4 MB / 13 条索引 |

只盯条数会漏掉第二种——实测 `skill.jsonl` 按条数算才 88 条，压不动。

> 实测（真数据拷贝）：`skill.jsonl` 4.3 MB → 0（快照 6 KB，13 个技能正文照样读得回来）、
> `run.jsonl` 1.2 MB → 0（快照 407 KB，397 条运行完好），整个集合目录从 **6.9 MB → 415 KB**。
> 启动日志逐条打出"从多少降到多少、现存几条"——省了多少必须看得见。

**两个入口**（都不用重启 daemon）：

| 从哪按 | 怎么按 | 看见什么 |
|---|---|---|
| 设置页「成本」卡 | 一行「数据 1.2 MB · 日志 115 MB」+ 一颗「压缩」（`btn--secondary`）；压完 toast「已压缩，省下 3.2 MB」并**重新拉一次占用** | 体积 + 省了多少 |
| CLI | `pnpm run cli storage` / `pnpm run cli compact`（`--human` 给人看，默认 JSON） | 同上的数字（JSON 给 agent 用） |

两者打的是同一对接口：`GET /api/maintenance/storage`（按集合列出 `logBytes` / `snapshotBytes`）
与 `POST /api/maintenance/compact` ⇒ `FileStore.compactNow()`。它在**活着的 `JsonlLog` 上**压：`compact()` 自己关掉追加句柄、
写快照、删日志，之后再有写入自动重建文件——所以运行中的 daemon 调它是安全的。
⚠️ 反过来**不许**外部脚本直接改这些文件：那会让追加句柄指向一个已被删除的 inode，
重启后这段时间的写入就没了（这也是为什么这件事必须由 daemon 自己做）。
返回体：`{ ok, compacted: [{ workspaceId, name, before, after, records }], freed }`。

---

## 11. 运行时受管配置与临时目录

| 位置 | 是什么 | 硬约束 |
|---|---|---|
| `claude-config/` | claude 的受管配置目录，run 时 `CLAUDE_CONFIG_DIR` 指向它（D78） | ① **绝不放工作目录**（agent 能读自己的工作目录，放那儿等于把 key 递给它）；② **跨 run 稳定复用**（会话状态在 config dir 下，每 run 新建会让 `--resume` 找不到） |
| `codex-config/` | codex 的受管 `CODEX_HOME`，同一个理由 | 同上；复制失败时退化为"不注入"（= 关掉隔离的样子），并记一条 note |
| `tool-tmp/` | 脚本类动作的临时目录（本次一个子目录，跑完 `finally` 里递归删） | 只放临时产物 |

隔离的目的只有一个：**用户级的 skill / MCP 不进任务**（`~/.claude/skills/` 里的个人
skill、`~/.claude.json` 的 `mcpServers` 会拉起 npx/浏览器，天然在任务边界之外）。
认证不丢的做法是把 `~/.claude/settings.json` 的 `env` 复制进受管目录。

### 11.1 daemon 自己的日志 —— `logs/daemon/`（D281）

```
logs/daemon/daemon-2026-11-25.log   每行 [ISO 时间] 消息，按天切，留最近 7 天
```

**为什么有它**：使用者把"日志"定义成**为排查软件问题用的东西**。按这个口径，平台过去
缺了另一半——run 的流水有（agent 干了什么），而 **daemon 自己的输出没有**：启动对账、
存储迁移、`⚠ 环境有问题`、随包技能装上没有……全部只打终端（用 systemd 起、双击起、
关掉终端起，这些字就永远消失了）。

三条规矩（`apps/daemon/src/daemon-log.ts`，`apps/daemon/src/daemon-log.test.ts` 钉着）：

1. **只写日志**：这个文件删掉不影响任何功能（D281 的判据）；
2. **按天切、留 7 天**：跨天换文件，打开时与跨天时各清一次——一个长跑的 daemon 不该把磁盘写满；
3. **写不进去不影响启动**：磁盘满/权限不对时只报一次，daemon 照常起来（因为写不了日志而启动
   失败是本末倒置）。

⚠️ **终端输出照旧保留**：文件是给"事后"看的，终端是给"现在"看的。启动横幅里会印一行
`日志：<路径>（按天切，留 7 天）`。

---

## 12. 工作目录（不隐藏，agent 的产出在这里）

```
~/agentdeck-workspace/<类型>-<id>/            类型 = chat / issue / crystal …；id = 对应实体的 ULID
├── <agent 写的东西>                          ← 真实产出，人直接看这个
├── ~~.agentdeck/rounds/<轮次>-{task,result}.md~~  ← ★ D372 **停写**（见下）
└── <skills.dir>/<技能名>/SKILL.md            ← 本次注入的技能（跑完只删平台自己放的）
```

- ★★ **D372：`rounds/` 整个停写**（`<轮次>-{task,result}.md`）。三条查实的事实：
  ① **没有读者**——grep 全仓库没有代码读它们，唯一的读者曾是**审核 run**（拿文件引用当材料），
  审核随 D122–D129 退场；② 对聊天**完全重复**（内容就是 db 里的 `userText` / `turn.output`）；
  ③ "多轮不覆盖"从未生效（轮次 = `chainDepth + 1`，聊天每轮恒 1 ⇒ **每轮覆盖**），
  真机 152 个工作目录全是 `1-task.md` / `1-result.md`（约 2.2 MB）。
  存量文件**不删**（使用者："先不动"），但新 run 不再造。
- 于是**工作目录里不再有平台自己写的文件**（`attachments/` 除外——那是这一轮递进来的材料）。
- **第一句话的副本已经不再落盘**（2026-09 撤）：看 run 日志就够（①②③ 分开带标签、不截断）。
- 不隐藏是刻意的：藏在 `~/.agentdeck/data/work/` 里等于找不到。
- ★★ **D373：删对话 / 删任务「不动工作目录」** ⇒ 磁盘上会出现"孤儿目录"。
  删记录只删 db 里那一行（连带它的轮次 / run），`chat-<id>` 那间屋原样留着——那里是
  agent 写出来的产出，删记录时顺手删文件是没人能接受的副作用。代价是目录会攒：
  本仓库实测 61 个 `chat-*` 对 12 个对话 ⇒ 50 个孤儿 / 424 MB，而界面本来根本不提它们。
  所以设置页多了一张「工作目录」卡（`GET /api/workspace/workdir-orphans` +
  `POST /api/workspace/workdir-orphans/delete`）：列出**对应记录已删**的
  `chat-<ULID>` / `issue-<ULID>` 与各自大小，使用者勾中才**递归删除**。服务端每道闸都独立生效
  （名字形状 / 必须是真目录、软链接拒 / **删前再问一次实体在不在**），拒掉的连同原因一起返回。
  删对话的确认框里也补了一句：平台写的东西会清、agent 的产出保留。
- ★★ **D374：删对话时清掉「平台自己写的」，不清 agent 的产出**。
  工作目录里有两类东西：agent 写出来的产出（`index.html`、`doc/`…）与**平台自己写进去的**
  （`.agentdeck/`、`attachments/`、`material/`、`descriptor.stateDir` / `skills.dir`）。
  后者在记录删掉之后就是没人认领的残留，所以删对话时清掉它们；清了之后**什么都不剩**
  （`.DS_Store` 不算）就把目录一起删——否则它一定变成上面那张孤儿清单里的一行。
  ⚠️ 只对**平台自己分配的目录**这么干（名字是 `<前缀>-<ULID>` 或 D496 起的 `<前缀>-<时间戳>`，含最后一条
  run 记录里同名形状的历史目录）。**使用者自己指定过的目录一个字节都不动**：那里
  `attachments/`、`.claude/` 完全可能是他仓库自己的东西，按名字猜着删就是在别人的仓库里动刀。
  ⚠️ 任务侧（`DELETE /api/issues/:id`）**未做**，仍只清受管 home。
- ★★ **D375：别的对话在用的目录，一个字节都不动**。使用者的真实情形：对话 A 是
  "自动分配"的目录，而对话 B 把 `workDir` **显式填成了 A 的 `chat-<A id>`** ⇒
  按 D374 的"平台分配 + 没有产出 ⇒ 整个删掉"，删 A 会删掉 **B 的家**。
  所以 `sharedWith`（由所有对话的 `workDir` 经同一个 `resolveWorkDir` 算出来）非空时，
  连"清平台残留"都不做——那间屋里的 `.agentdeck/`、`attachments/` 也可能是 B 的。
  同一份清单也喂给上面的孤儿目录：`usedDirs` 里的目录**不列出来、也拒删**
  （A 删掉之后它的名字形状与孤儿一模一样，不排掉就会劝人删掉 B 的家）。
- ★★ **D496：自动目录的名字与归属**。名字从 `<前缀>-<对象 id>` 换成
  `<前缀>-<本地时间到毫秒>`（`chat-20261210003434512`），在建记录那一刻**分配并落库**
  （`Conversation.workDir` / `Issue.workDir`，后者是这次新加的字段）。于是"这间屋是谁的"
  有两个答案，都要能算：**记录里的路径**（新记录）与**按 id 推导**（老记录，名字是
  `<前缀>-<ULID>`，不迁移）。孤儿判据因此多了一票——`usedDirs` 现在同时收对话与任务的目录
  （时间戳名字里解不出 id，只能靠活跃集合）；老形状仍然两票都否才算孤儿。
- ★★ **D378：孤儿清单认四种前缀**（各有一个明确所有者）：`chat-<…>` → 对话、
  `issue-<…>` → 任务、`skill-draft-<run id>` → 那条起草 run、`memory-tidy-<对话 id>`
  → 那段对话（一间小屋一段对话）。真机上后两类是 **37 个 / 31 MB** 与 **6 个 / 0 MB**。
  ⚠️ 那次修复顺带抖出一个真 bug：目录名原来按**第一个** `-` 拆，`skill-draft-<id>` 被拆成
  `skill` + `draft-<id>` ⇒ 那批目录**静默地一个都不列**（所以一直没人看见）。
- ★★ **D379：孤儿消息流**（`logs/…/runs/<runId>.jsonl` 里 run 记录已经不在的那些）：真机
  **377 个文件 / 103.7 MB**，而「压缩」只压集合日志、不碰这些文件。设置页成本卡里多一行
  「没人认领的消息流 N 个 · X」+「清理」——**只删文件**，run 记录、成本统计、审计链都不动。
- ★★ **D380：任务侧（`DELETE /api/issues/:id`）也清平台残留**：与对话 D374/D376 同一套
  `planWorkDirCleanup`（清 `.agentdeck/`、`material/`、注入物；留产出；空目录连目录删；
  自己指定的目录、被别人当工作目录用的目录一个字节都不动）。任务是唯一能造出
  `issue-<id>` 目录的那一方，这一侧补齐之后"删任务不清理"的口子就关了。
- ★★★ **D383：占用判定要算"别的 run 用过它"，任务侧也做预告**。使用者的任务
  （「LLM 应用与 Agentic 系统 - 19」）唯一一条 run 的 `workDir` 是**另一个任务的**自动目录，
  而那间屋还被另外 7 条 run 用着——D380 的 `sharedWith` 只查对话，判成"没别人用"就会
  连锅端。现在 `workDirUsersOf(dir, exclude)` 把两类都算进来（对话的 `workDir` 指着它；
  别的 run 用过它——按 `derivedFrom` 链找到 run 的**所有者**再点名，同一条任务自己的一串
  run 不算"别人"），删对话与删任务共用。任务侧也加了 `GET /api/issues/:id/delete-preview`，
  确认框按真实结果说话；「工作目录那一句」抽到 `apps/web/src/lib/delete-preview.ts` 的
  `workDirSentence()`，两个删除入口共用一份（各写一份迟早就漂）。
- ★★ **D381：填工作目录时提示占用**：`GET /api/workdirs/usage?path=` 说出"这个目录已经是
  对话「X」/任务「Y」的工作目录"，新建对话的输入框下面实时提示（防抖 300ms，只认最后一次
  输入）。**只提示、不拦**（共用目录有时是有意的）。判据与删那两个侧同一个 `resolveWorkDir`，
  界面说的与删时认的不会分叉。
- ★★★ **D376："平台分配的目录"按名字判，不按 `workDir` 是否为空判**。D375 的 `auto` 是
  "`workDir` 为 null，或等于**这个对话**的默认路径"——于是"B 把 `workDir` 手填成 A 的自动目录"
  那种情形（`workDir` 非 null）被当成"使用者指定"：A、B 都删完，那间**空屋**还留着，还得人
  再去孤儿清单里删一遍。现在 `auto` = **`workRoot` 的直接子目录 + 名字是 `chat-<ULID>` /
  `issue-<ULID>`**（`workdir.ts` 的 `isPlatformAllocatedWorkDir`）。只认这两种前缀：
  `run-` / `skill-draft-` / `memory-*` 目录的所有者可能是**还活着**的 run / 草稿。
  **反向防线**：`issue-<ULID>` 目录若那个任务还在，算进 `sharedWith`（点名），一个字节都不动。
- ★★ **D375：确认框不再念条件句**。原来那句"没有产出就把目录一起删掉"在真要删的
  那一刻等于什么都没说（使用者原话：「我点删除对话，为什么提示我会删除」）。
  现在界面先问 `GET /api/conversations/:id/delete-preview`（只读），按**四种真实结果**
  之一说话：还有 N 项产出会留 / 没有产出连目录删 / 别的对话在用（点名、承诺不动）/
  自己指定的不动；拿不到预告就只说不承诺的那句。预告只是预告——`DELETE` 那一侧
  **重算一次**（两次之间可能有新文件落进来，或者又建了一个对话）。
- ★ D374 的另一半：`managedPathsFor()` 里补上 `attachments/` 与 `material/`——它们不在
  runtime 描述表里（不是某个 CLI 的约定，而是平台对每个 runtime 都这么写），但**是平台写的**，
  文件栏原来把它们显示成 agent 的产出（使用者报的）。

---

## 13. 写盘纪律（所有落点共用）

1. **整文件写 = 原子替换**：`atomicWrite()` 先写 `path.tmp-<pid>-<时间戳>`，`fsync`，
   再 `rename`（Windows 有重试）。所以任何时刻读到的都是**完整**的旧文件或新文件。
2. **追加写每次 fsync**（`AppendHandle`）：本机写入量低，用性能换正确性划算。
   **测试里可关**（`fsync: false`），生产不许关。
3. **覆盖一个目录先清空再写**（技能）：否则旧版本的幽灵文件会被当成这一版的一部分。
4. **并发写的 tmp 名要带随机后缀**（编排的 `persist` 会在多处 await 交错，
   两个同毫秒的 `Date.now()` 会撞名：先 rename 的移走源文件，后者 ENOENT）。
5. **坏文件要说话**：能逐条读的地方逐条报（目录化的智能体/技能）；只读一个文件的地方
   至少不要让"静默空数组"冒充"没有数据"（旧编排/定时任务存储就是反例：D224 / D225 已改）。
6. **不写双份真相**：同一条事实只有一个权威落点（`run.json` 刻意不写就是这条）。

---

## 14. 迁移纪律（含迁移账本 `migrations.json`，D230）

- **幂等**：再跑一次不重复做。现存的启动迁移都在 `FileStore.open()` 里按序跑一次：
  **`#migrateStorageLayout`（D281：`workspaces/<ws>/log/` → `db/…/collections/`、
  `runs/<id>/messages.jsonl` → `logs/…/runs/<id>.jsonl`、`audit` → `logs/…/audit/`、
  整棵 `workspaces/` → `db/workspaces/`，搬完才删老目录、任一步失败就整轮作废并保留老目录）**、
  `#migrateAgentsToDirs`（老 `log/agent.jsonl` → 目录）、`#migrateMemoryToAgentDirs`
  （workspace 级记忆 → `agents/<id>/memory.jsonl`，孤儿丢掉并计数）、
  `#migrateSkillsToDisk`（老记录里的正文 → `<skillsRoot>/<名字>/`）；
  字段级的那个是 `migratePlatformMemberFields`（`owner` / `entries`）。
- **只补缺的**：已经有新字段的记录一律不动（那是迁移过的，或是使用者后来改的）。
- **不删老字段/老文件**：`builtin` / `builtinKind` / 老 `skill.jsonl` 的 `body` 都留着——
  回滚只需发旧版代码。真正删除由人确认（有过一次："可以删老 agent.jsonl 了"）。
- **启动时点名**：迁了几条、哪条是坏的（半内置、编排引用不可引用的人），
  启动日志要说出来——只报不改。

### 14.1 迁移账本（`<dataDir>/migrations.json`，D230）

```
{ "exclusive-skills-dir-case": { "v": 1, "at": 1795271524550 } }
```

一份普通 JSON：**跑过的迁移记一条**，之后启动只读这一个文件，再一条条 `has()` 都是内存判断。

**哪一档用账本，有明规矩**（写在 `packages/store-file/src/migrations.ts` 的清单上方）：

| 判据的代价 | 处理 | 现在属于这一档的 |
|---|---|---|
| **贵**（要 `readdir` 目录 / 读多个文件；成本随数据量涨） | **登记到账本、门住** | `exclusive-skills-dir-case`（D229：readdir 全部智能体 + 每人 1–2 次 stat） |
| **便宜**（一次 `stat` / 一次内存遍历） | **不门住，每次跑** | 智能体目录化（`.migrated` 标记）、记忆目录化（每个工作区一次 stat）、技能落盘（内存遍历看有没有 `body`）、编排/定时任务/workspace 三处（"老文件还在吗"） |

为什么便宜的**不能**门住：账本一旦被删、或者有人从备份恢复一份老数据，门住的那条就
**再也不会为它跑一次**——那是把正确性押在一个可能被删的文件上。而账本自己的定位是
**加速层**（迁移本身仍然幂等），所以：删掉 `migrations.json` = 让它们重跑一遍，最坏慢一次。

三条纪律：
1. **键一经发布不许改**（改了等于新迁移）；规则变了要重跑就把 `v` +1；
2. **每条迁移跑完立刻落盘**（原子写）——迁移中途崩掉时，已经跑完的应该算数；
3. **账本坏了当空、但要说话**（打一行日志），不能让存储打不开。

> 实测（真数据拷贝，`FileStore.open()` 连开 5 次）：**30 / 15 / 18 / 14 / 13 ms**
> （第一次含一次性迁移与压缩）。同一轮把 `#compactIfNeeded` 里唯一一处
> `JSON.stringify(全部活记录)` 换成了**快照文件 stat**（判"该不该压"够用，只花一次 stat）——
> 于是启动路径上**没有任何 O(数据量) 的迁移判断**了，剩下的 O(数据量) 只有
> `JsonlLog.open()` 回放日志（那是加载状态，压缩过之后只剩快照 + 增量）。

---

## 15. 谁钉着这些形状

| 形状 | 判据 |
|---|---|
| `agent.json` 不含指令、`instructions.md` 存组装前正文、缺文件不炸 | `packages/store-file/src/agent-dirs.test.ts` |
| 技能正文落盘、`skillsRoot` 落点、覆盖安装清空旧支持文件、拒绝越界路径 | `packages/store-file/src/file-store.test.ts`、`apps/daemon/src/skills-install.test.ts`、`apps/daemon/src/skill-exec-check.test.ts` |
| 日志 append-only、patch 绝对赋值、compact 顺序 | `packages/store-file/src/file-store.test.ts` |
| workspace 登记表：普通 JSON（不追加）、老 `.jsonl` 回放迁移、按目录/智能体自愈、半坏补齐 | `packages/store-file/src/file-store.test.ts`（D226 那 4 条） |
| 开库自动压缩（条数判据与字节判据都要见效）、迁移留档清理（`agents/.migrated` 是标记不许动） | `packages/store-file/src/file-store.test.ts`（D227 那 2 条） |
| 定时任务的目录形状、记录一行一条与顺序、坏条 / 缺 `task.md` 报错、迁移与幂等 | `apps/daemon/src/schedules.test.ts`（存储 7 条 + 整链 3 条） |
| 编排的目录形状、逐条报错、缺 `main.js` 仍列出、老文件迁移与幂等、删除只删定义 | `apps/daemon/src/workflows.test.ts`；端上另有 `template-e2e.test.ts`、`startup-reconcile.test.ts` |
| 记忆目录化与镜像 | `apps/daemon/src/{memory,memory-files}.test.ts` |
| 注入的归属清单（`.agentdeck-managed.json`） | `packages/agent-core/src/skill-injection.test.ts` |
| 测试不许写进真实家目录 | `tests/test-safety.test.ts`（禁 `tmpdir()`、禁对危险目录递归删） |
