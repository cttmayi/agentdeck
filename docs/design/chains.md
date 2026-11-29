# 行为链地图：「AI 先提议，人按下才生效」

> **这份文档回答一件事**：AgentDeck 里那些"多步、跨进程、最后必须有人的一下"的流程，
> 各是哪几条、每一步落在哪、哪些环节**只有一个出处**、哪些差是**故意留着的**。
>
> 写给两种人：① 要**改**其中某条链的人（先在这里对号，再去代码）；② 要**加**一条新链的人
> （第 5 节是"必须动哪几处"的清单——照它做，新链才会跟已有的长得一样）。
>
> 决策编号都能在 [`../srs/requirements.md`](../srs/requirements.md) §16 查到；
> 一次 run 内部的细节看 [`../runtime/pipeline.md`](../runtime/pipeline.md)；
> 界面规则看 [`./ui-style.md`](./ui-style.md)。

---

## 0. 一句话的心智模型

平台的底层只有三件事：**任务 → run → 产出**。**行为链**是架在它上面的一层——"AI 产出一个
候选、人按下那一下、东西才进库、界面跟着走到那一条"。

这层有个统一的立场，写在多个决策里、值得单独说清：

- **AI 不直接落库**。它只写候选（工作目录里的真文件 / 一条分析 run 的答案），落库永远是人的动作；
- **能不能收由机器判，但只拦"确定错"**。"数不清"的东西只提示——判成 error 的东西人是没法自己救的；
- **不能点的东西置灰，不拿掉**（D214）。置灰必须带原因（`title`），否则读起来就是坏了；
- **写动作成功后界面必须跟着数据走**：先重拉受影响的 store，再跳页并定位到那一条。

---

## 1. 同族的三条链：AI 产候选 → 人按下 → 入库 → 落页定位

| # | 链 | 入口 | 候选落在哪 | 预检 | 人按下的那一下 | 入库关 | 落地后界面 |
|---|---|---|---|---|---|---|---|
| 1 | **生成·编排** | 编排页「AI 生成…」 → 聊天页与「编排生成者」对话 | 对话工作目录 `workflow-draft/<编排名>/`（`workflow.json` + `main.js` + `agents/<名字>/`） | `workflow-candidate.ts`（代码语法、`agent('X')` 只认本候选的人…） | 候选卡片上「收进编排库」 | `resolvePayloadEntry` + 代码静态检查 | 跳编排编辑页并**选中**它；同名先问「覆盖那条吗」 |
| 2 | **生成·智能体** | 智能体页「AI 生成…」 → 「智能体生成者」 | `agent-draft/<岗位名>/`（`agent.json` + `instructions.md` + `skills/**`） | `agent-candidate.ts`（缺正文、名字不合规、配套技能 frontmatter…） | 「生成智能体」 | 配套技能过 `resolvePayloadEntry` | 跳智能体页并**选中**它；同名**不覆盖**（照原话说） |
| 3 | **生成·技能** | 技能页「AI 生成…」 → 「技能生成者」 | `skills-draft/<技能名>/`（`SKILL.md` + 支持文件） | `skill-candidate.ts`（只拦"没有正文 / 目录名不合规"） | 「收进技能库」 | 机械定检 + `resolvePayloadEntry` | 跳技能页并**展开**那一行；同名分两种（见 §4） |

三条链**同构**：生成者都是内置平台成员（`workflow-maker` / `agent-maker` / `drafter`），
都挂进聊天当执行者，产物都写成**存储的形状**（与库里 `workflows/`、`agents/<名字>/`、
技能目录同构），所以入库那一步只做"校验 + 整齐搬过去"，**没有格式翻译**。
每轮结束 daemon 预检一次候选，聊天里才出现那张卡片。

**还有一条同构：动笔之前都先问清楚**（问法统一归随包技能 `grilling`——一轮把前提已定的
问题一次问全、每题带推荐答案，人点头之后才写候选）。★ D334 补上了链 3：在那之前它只挂
两份写法参考、**没有问法**，另两条链却一直是"先问再写"。造技能还多一层分工：
**把做过的事沉淀成一条**听 `distilly`、**从零造一条新的**听 `skill-creator`——
两份都只是流程参考，产物形状一律按 `material/skill/`。

> ⚠️ **2026-11（D333）：这里原来还有第四条「沉淀（crystallize）」**——把一段已经发生的对话
> 沉淀成技能，入口在对话头、审阅屏在独立那一页（139 条探针判据）。它和链 3「生成·技能」
> 的产物是同一个东西（一份 `SKILL.md`），两条路各自长了一遍；使用者拍板「去掉沉淀那个功能，
> 直接用生成技能那条流程替代」⇒ 整条退场。**造技能现在只有一条路（链 3）**：别再把
> "从对话里提炼"和"跟生成者聊天造"当成两种形状——后者本来就挂在那条对话上、也读整段对话。

## 2. 不相邻但有名的三条

| 链 | 形状 | 一句话 |
|---|---|---|
| **记忆整理（memory-tidy）** | 人发起的**分析 run** → 候选面板 → 人勾选 → 写记忆行 | 产物不是文件（一条分析 run 的答案），所以界面是内联面板而不是候选卡片；每条候选都标出处，**只有"出处真在人的话里"的默认勾上**，人亲手勾上才算记下 |
| **跑 run** | 同构 run：起一个 CLI、喂第一句话、收产出 | 任务 / 聊天 / 编排的每个节点 / 定时任务都是它；差别只有三处（谁发起、用哪个目录、第一句话装什么）。把关者也是流程里的**又一次普通 run** |
| **引用素材（quote）** | 人把**别的对话**的几段拉进这一轮（选的时候只进待发清单，**发送才落盘**） | 方向相反：人给 AI 材料，不是 AI 给人候选。★ D337 起它与"上传文件/目录"是同一条**附件**通道（一个 `Attachment`、一个端点、一个落盘根 `attachments/`），投递时由 ③ 任务块里的 `{{attachments}}` 说出"这一轮新加了什么"——细节见 [`./attachments.md`](./attachments.md) |
| **任务 / 定时任务 → 编排（D384）** | 任务（「交给谁」里选编排）或定时任务（`executorType: 'workflow'`）⇒ 一条**既有任务** + 一次编排运行 | 运行实例的身份是 `issueId`：`{{task}}`、节点 run 的 subject、运行画面按任务反查都指着它。所以两个入口共用 `startWorkflowRunForIssue`；任务的来源**不被覆盖**（"哪个定时任务建的"比"后来被谁跑过"更长久）；编排模式没有"上一次那条 run"，并发守卫改看"上次那条任务还有没有跑完的运行" |

这三条**不在** §1 那一族，别拿"候选卡片 + toasts"那套照搬：
- 记忆整理的产物不是文件 ⇒ 它没有"打开目录"，也没有"同名覆盖"；
- 跑 run 没有"人按下才生效"这一下（它就是执行本身）；
- 引用素材是人→AI，没有候选。

---

## 3. 只有一个出处的东西（改它们就等于改全部三条链）

这一层最容易重复，所以每一个都指名"哪一份说了算"。

| 环节 | 唯一出处 | 管什么 | 谁钉着 |
|---|---|---|---|
| 技能入库校验 | `packages/skill-source/src/skill-source.ts` 的 `resolvePayloadEntry` | 规范路径 / 限额 / 二进制 / frontmatter / 名字；安装与三条链的技能入库**全走它**（⚠️ D333：沉淀那一档没了） | `packages/skill-source/src/skill-source.test.ts` |
| 技能名规则 | 同上的 `isValidSkillName` / `assertValidSkillName` / `SKILL_NAME_PATTERN` | kebab-case、≤63、以字母数字开头（它同时是磁盘目录名） | `skill-draft.test.ts`（判据与 D329 收口） |
| 技能候选的读与判 | `apps/daemon/src/skill-draft.ts` | 读一棵含 `SKILL.md` 的目录树（带 skip 原因与可选限额）、拆 frontmatter、列出"哪里不对"（`no-frontmatter` / `no-name` / `bad-name` / `no-description`） | `apps/daemon/src/skill-draft.test.ts` |
| 机械定检 | `apps/daemon/src/skill-exec-check.ts` | 硬事实才 `fail`（frontmatter、脚本语法、被引用的文件在不在）；`## When to Use` / `## Procedure` 只是 `note`（D325） | `skill-exec-check.test.ts` |
| 候选卡片的外观 | `packages/ui/src/styles/app.css` 的 `.cand-*` 族 | 卡片壳 / 头 / meta / problems / 置灰档 | `tests/ui-style.test.ts`（禁重画） |
| 候选卡片的骨架 | `apps/web/src/components/CandidateCard.svelte` | 标题 + 打开目录 + 收进 + problems + 错误行；探针钩子名按 `kind` 在一处生成 | 探针那几条 + 组件自身 |
| 候选入库的那一下 | `apps/web/src/lib/adopt.ts` | 拼 `POST …/<kind>-adopt`、把失败解析成 `{status, code, existingId, message}`；**不弹框、不 toast、不刷新** | `adopt.test.ts` |
| 「落页并定位那一条」 | `apps/web/src/lib/focus-intent.ts` | 一次性意图（读一次就清，另一页来读时不清） | `focus-intent.test.ts` |
| 生成入口 | 三页各一颗「AI 生成…」+ `pickChatAgentIntent` | 选哪个生成者（进的是聊天页） | 探针 `pages.aiEntry` |

**故意不合并的三份**：`agent-candidate/adopt`、`workflow-candidate/adopt`、`skill-candidate/adopt`。
三种产物形状不同（编排还要跑代码静态检查），合成一个 `adoptDraft(kind)` 只会长出
`switch (kind)`——那是"为了看起来相似而合并"，与本项目的判据相反。

---

## 4. 三条链里**故意**不一样的地方

写清楚，免得下次有人"顺手统一"。

1. **同名策略**（三条链三种，都是有理由的）
   - 编排：`workflow_name_taken` ⇒ **问一句就覆盖**（覆盖的是"这次生成出来的那一条编排"，
     连带它的内建智能体一起替换，所以确认框要把 N 个内建人说清）；
   - 智能体：**不覆盖**（覆盖一条已有的会连带它的记忆与技能，风险不对等）⇒ 只把原话说出来；
   - 技能：分两种——`skill_name_installed`（库里那条是**别人装的**，平台不覆盖外部内容）
     ⇒ 照原话说"改个名字再来"，**绝不问要不要覆盖**；`skill_name_taken`（是你自己提炼的）
     ⇒ 问一句，原地替换内容、身份（id）不变。

2. **"确定错"的范围**
   - 技能候选（聊天里）：只拦"没有正文 / 目录名不合规"——技能名以**目录名**为准（D236 注
     入侧会改写 frontmatter），所以 frontmatter 缺 name 不算错，缺 description 只是提示；
   - 智能体候选的配套技能：**一条不对就拦**（它要跟着智能体一起入库）；
   - ⚠️ D333：这一档原来还有第三种「沉淀的产物：**全都拦**」（它走发布入库那条链，缺
     description 在入库那一关也会被拒）。沉淀退场后**只剩上面两档**——`skill-candidate.test.ts`
     钉着"同一份缺 description：候选只提示、不拦"这一半，别再把"全都拦"当成还活着的规矩。

3. **候选存在的方式**
   - 链 1–3：工作目录里的真目录 ⇒ 卡片上有「打开目录」；
   - ⚠️ D333：这里原来还有"沉淀：草稿目录 + 草稿版本（可回滚、可 diff）⇒ 审阅屏与产物栏"。
     那一套（站内改稿、版本回滚、差异对比）随沉淀一起退场 ⇒ **三条链都只有工作目录里的真目录**。
     想再要"能改能回滚的候选"是**新需求**，不是把沉淀搬回来。
   - 记忆整理：一条 run 的答案 ⇒ 内联面板，没有文件可打开。

4. **落页定位的语义**（同一条意图 `focusIntent`，三页各自解释）
   - 智能体页：**选中**它（右栏出详情）；
   - 编排页：**选中**它（右栏出代码）；
   - 技能页：**展开**那一行（技能页是表，展开才是"看见"）。

---

## 5. 加一条新链：必须动哪几处

照这个清单做，新链才会和已有的三条长得一样（顺序就是"一个动作从后往前"的顺序）：

1. **产物落点**：一个目录常量（例如 `X_DRAFT_DIR = 'x-draft'`），写在只有一处的地方；
2. **预检**：`x-candidate.ts` —— 读目录树、给 `problems`（`level: 'error' | 'warn'`，
   **确定错才 `error`**）；每轮结束由 daemon 预检，塞进对话详情（`GET …/x-candidates`）；
3. **入库**：`x-adopt.ts` —— 校验 + 整目录搬 + 补字段（`id` / `source: 'ai'` / `origin` /
   时间戳）；路由 `POST /api/conversations/:id/x-adopt { dir, overwrite?, existingId? }`；
   **只允许该生成者的对话能收**；同名先 409（机器可读的 `code` + `existing`）；
4. **生成者**：内置平台成员（`slot` + 身份指令 + 资料包 `docs/material/x/`），挂进
   `PLATFORM_MEMBER_PLAIN_ENTRIES` 与 `CHAT_CAPABLE_BUILTIN_KINDS`（**两处必须同步**）；
5. **入口**：那一页顶栏一颗「AI 生成…」⇒ `pickChatAgentIntent.set(...)` +
   `location.hash = '#/chat'`（两行，别抄第三份逻辑）；
6. **卡片**：`ChatXCandidates.svelte` 只做"算标题 / meta / 摘要 + 各自的同名策略"，
   渲染交给 `CandidateCard.svelte`（**别再抄一份 `<style>`**：`.cand-*` 只有一份）；
7. **落页定位**：`setFocusIntent('<page>', id)` 再改 hash；目标页 `takeFocusIntent('<page>')`；
8. **判据**：daemon 单测（预检 / 入库 / 同名两支 / 非生成者 400）＋探针两条
   （`chat.xCandidateCard` 卡片、"人按下 → 入库 → 落页定位"；有确定错的那条走
   `chat.skCandidateBlocked` 同一个形状）。

---

## 6. 判据在哪（想确认某条链没坏，跑什么）

- **daemon 侧**：`pnpm run test` 里的 `apps/daemon/src/*-candidate.test.ts` / `*-adopt.test.ts` /
  `skill-draft.test.ts` —— 管"库里到底多没多、同名怎么分、谁能收"（⚠️ D333：`crystallize-*.test.ts`
  那一族随沉淀退场删了，含 156 KB 的 e2e）；
- **界面侧**：`pnpm run probe:layout`（真 Chrome + 真 daemon，约 10–13 分钟）——
  管"卡片长什么样、按钮可不可点、点完落到哪"：

| 探针判据 | 量的链 |
|---|---|
| `pages.aiEntry` | 三页都有入口，点了真的到聊天页且执行者预选对 |
| `chat.agentCandidateCard` / `chat.agentAdopt` | 智能体：卡片 → 收进 → 落库（含独有技能）→ 落页选中 |
| `chat.wfCandidateCard` / `chat.wfAdopt` | 编排：卡片 → 收进 → 落库（`source: ai` + `apiVersion`）→ 落页选中 → 同名先问 → 取消后不多一条 |
| `chat.skCandidateCard` / `chat.skAdopt` | 技能：卡片 → 收进 → 落库（`source: mine`）→ 落页展开 → 同名先问 → 取消后不多一条 |
| `chat.skCandidateBlocked` | **有确定错**的候选：卡片照样画、标题写「还收不了」、按钮置灰、原因在 `title` 上 |
| `chat.tidyAnalyses` | 记忆整理：开场白 → 分析 run → 候选可改可换类型、标出处、默认勾选 → 点「记下」后**接口上的记忆真的变多** |
| `skills.local*`（十来个） | 安装：扫目录 → 逐条安装 → **接口上多一条**（`source: local`）→ 回列表看得见 |
| ~~`crystal.*`（139 条）~~ | ⚠️ **已退场（D333）**：沉淀那条链的整族判据（目标 → 起草中 →
审阅屏 → 产物栏 → 确认入库）。判据条数因此从 636 降到 497 |

> 一条经验：**判据的条数不等于覆盖率**。`chat.tidyAnalyses` 一条就端到端量了整条记忆链，
> 而"置灰"这种事要专门摆一条错的候选才量得到（D331）——曾经我以为前者薄、后者缺，
> 两句话都是拿条数当覆盖率得来的，都错。
