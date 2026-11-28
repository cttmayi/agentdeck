# 通用附件（Attachment）：引用对话 + 上传文件/目录，一条通道

> 状态：**设计稿 v2，未实施**（2026-11）。实施时补决策号 **D337**（§16）与判据。
>
> 这份文档回答五件事：① 现在"引用对话"与"上传"为什么是两条各长各的路、坏在哪；
> ② 统一成**一个附件模型 + 一个端点 + 一处落盘**之后长什么样（**分支点只有两处**）；
> ③ **怎么做到"不偷偷改 prompt"**——附件必须在模版里呈现（第 ④ 块）；
> ④ 为什么"立刻落盘、只宣告本轮新增"；⑤ 分期、代价、需要拍板的岔口。
>
> 相关：`docs/design/chains.md`、`docs/design/ui-style.md`（输入条那一族控件）、
> `packages/agent-core/src/first-sentence.ts`（三块模版与投递档，本文改的就是它）。

---

## 0. 一句话

**附件 = 平台在"你选它的那一刻"就落好盘的材料，由模版的第 ④ 块宣告"这一轮新加了什么"。**

用户的字一个字都不改；平台只管"料在哪儿"，**怎么介绍这些料写在模版里**——设置页看得见、
改得动、判据量得到。

---

## 1. 现状：两条路，一条还"偷偷改 prompt"

使用者 2026-11 的原话：

> 「我要设计一个通用的上传逻辑，包括引用对话，和上传文件……也包括 CLI 的输入部分
> （当前的做法不好，**不要偷偷修改 prompt**，一定要呈现在模版中）」

| | 引用对话（D320/D336） | 上传（分批 203 批） |
|---|---|---|
| 什么时候落盘 | **发出去的那一刻**（`submitChatTurn` 里才 `writeQuotedMaterial`） | 选文件的那一刻（`POST /api/conversations/:id/upload`） |
| 落点 | `material/quoted/…`（可读版 + `raw/`） | `<工作目录>/uploads/` |
| 谁告诉模型 | **代码把一行指针拼到 prompt 前面**（`apps/daemon/src/chat.ts`） | **没有任何人**——模型只能靠自己 `ls` 撞见 |
| 记录 | `ChatTurn.quotedTurns`（结构化） | **无** |
| 上限 / 重名 / 二进制 | 一套（`quoted-material.ts`） | 另一套（`workdir-upload.ts`：5 MiB / 10 份 / 同名 `-2`） |

"偷偷改 prompt"的三个坏处：

1. **投递内容里有一段不属于模版系统的文字**：设置页看不到、改不了，人只能翻代码才知道模型
   收到了什么。问题不是长短，而是**平台替使用者决定了他说什么**。
2. **"逐字"这个卖点破了**：D49 定的是"聊天投递的就是使用者那句话"（`chat-e2e` 钉着
   `sent === text`）。有引用时只能退成"以它结尾"。
3. **每来一种附件就要在代码里再拼一次**：引用拼了、上传没拼，`dir` 进来就是第三种形状。

> ⚠️ 顺便两个现成的缺陷：**上传的文件没有任何指针**（不 `ls` 就不知道有这份料）；
> **新建对话页没有上传入口**（想"先给料、再开口"做不到）。

---

## 2. 统一模型：一个端点、一个形状、两个分支点

### 2.1 形状

```ts
/** 一轮对话**新加的**材料。引用对话、上传文件、上传目录只是三种 kind。 */
export interface Attachment {
  id: string
  kind: 'quote' | 'file' | 'dir'
  label: string                      // 界面 chips 与 ④ 块清单里显示的名字
  files: string[]                    // 相对工作目录的落地路径（可多个）
  bytes?: number                     // file / dir 才有
  /** 结构化出处：记录用，不给人看。 */
  source:
    | { kind: 'quote'; conversationId: string; seqs: number[]; mode: 'all' | 'recent' | 'userOnly' }
    | { kind: 'file'; name: string; binary: boolean }
    | { kind: 'dir'; name: string; fileCount: number }
}
```

### 2.2 一个端点

```
POST /api/conversations/:id/attachments
  body: { kind: 'quote',  refs: QuotedConversation[] }          // 转换
      | { kind: 'file',   files: [{ name, relPath?, base64 }] }  // 复制
      | { kind: 'dir',    files: [{ relPath, base64 }] }         // 递归复制（relPath 带子目录）
  → 201 { attachments: Attachment[] }
```

取代今天的 `/upload`（它只返回 `{dir, files, bytes}`，没有附件这个概念）。**一个端点**是
"流程同一"的落点：界面只有一次调用，服务端只有一条主干。

### 2.3 分支点只有两处（使用者 2026-11：「能想到的分支点是否只包括 传一份对话的转换、
传一个文件的复制」——**是，就这两处**）

| kind | 准备动作 | 说明 |
|---|---|---|
| `quote` | **转换** | 按引用记录从库里读那几轮 → 渲染成可读版 + `raw/`（D336 已定形状） |
| `file` | **复制** | 一个文件按字节写进 `files/`（同名 `-2`，绝不覆盖） |
| `dir` | **复制（递归）** | 目录按相对路径整棵写进 `files/<目录名>/`（同名 `-2`） |

除了"准备动作"这一格，其余**完全同一**：落盘根 → 生成 `Attachment` → 返回界面 → 随下一轮
请求带回 → 写 `ChatTurn.attachments` → ④ 块宣告。

### 2.4 三处引用同一份形状（只有一份定义，在 `packages/protocol`）

| 面 | 字段 |
|---|---|
| 请求 | `POST /api/conversations/:id/turns` 的 `attachments`（取代 `quotedTurns`；老字段**只读兼容**，映射成 `kind:'quote'`） |
| 记录 | `ChatTurn.attachments` —— **只记这一轮新加的**（见 §4.2） |
| 二期 | `Run.attachments` / `Issue.attachments`（任务与编排同一模型，Phase 2） |

---

## 3. 落盘：一个根，索引跟着它的 kind 走

```
<工作目录>/material/attachments/
  quoted/
    00-README.md                       ← **引用的索引**（它就该在 quoted/ 里）
    <标题-短id>.md                     ← 可读版（原话 + 回答，工具记录折成一行）
    <标题-短id>/raw/<轮次>.md          ← 原始记录（证据）
  files/
    需求.pdf                           ← 单文件
    设计稿/ a.md  b/ c.png             ← 目录（整棵，按相对路径）
```

- **没有顶层 `attachments/00-README.md`**。理由就是使用者那句：索引是**某个 kind 自己的**
  事——引用的索引里有"哪几轮、可读版在哪、raw 在哪"，文件没有等价的索引，硬凑一个顶层
  索引只会变成两种东西的混合物（而且它得同时向两个 kind 的写者负责，谁都能改坏）。
  `quoted/00-README.md` 沿用 D336 那份（按盘上实际有什么重扫）。
- `files/` **不设索引**：④ 块本身就是这一轮的清单，另外 `ls` 一目了然；再写一份索引等于
  第二份清单，迟早和 ④ 说的不一样。
- 老的 `uploads/` 与 `material/quoted/` **不迁**（历史证据不动）。老的 `uploads/` 里那些
  文件**已经不是"这一轮新加的"**，所以也不会进 ④——需要的话人重新选一次。
- 为什么挂在 `material/` 下：那是"这次带的料"的既有词汇（`material/skill/`、`material/quoted/`、
  `material/available.md`），而且顶层 `material/README.md` **只有一个写者**（`seedMaterial`）——
  附件写自己的子目录，两个写者永不碰同一个文件（D336 为引用定下的同一条纪律）。

---

## 4. 投递：第 ④ 块模版，且**只宣告本轮新增**

### 4.1 块表

```
DeliveryBlocks { frame, identity, attachments, task }
TEMPLATE_BLOCKS = ['frame', 'identity', 'attachments', 'task']
BLOCK_LABELS    = { attachments: '④ 附件' }
投递顺序：① 框架 → ② 身份 → ④ 附件 → ③ 任务
```

材料在前、要求在后（人写交代的习惯），且 ③ 保持在最后 ⇒ "逐字"那条判据的含义不变。

### 4.2 为什么只宣告**本轮新增**（使用者 2026-11：「不要每次传全部的文件信息，只传本轮新添加的
文件或者目录」）

- **重复宣告就是每轮付一遍 token**：附件留在盘上，不需要被反复介绍；
- **上文是延续的**：聊天用 `--resume` 接上一轮，模型在上一轮已经看过那份清单；
- **"全部"会越滚越大**：一条对话聊三十轮、传十个文件，第 30 轮开头会带一整页老清单，
  其中 90% 与这一轮无关——这正是"信息在、但看不见"的另一种形状。

所以：`ChatTurn.attachments` 与 ④ 块都只装**这一次新加的**。历史附件仍在盘上、仍可读（路径在
历史消息里）；要一次性把全部列出来，人可以在附件条上"重挂一份"（等价于重新宣告，见 §5）。

### 4.3 变量与默认文案

```ts
{
  name: 'attachments',
  block: 'attachments',
  kinds: ALL_KINDS,          // 任务与聊天都认——"通用"的落点
  multiline: true,
  requiredFor: [],           // 不是必需：本轮没有新附件就整块不发
  label: '④ 附件整块：这一轮新加的材料清单（平台填；你可以写它前面的话）',
}
```

```markdown
# 这一轮新加的附件

- 《调研 AI 大厂》（整段，12 轮）→ `material/attachments/quoted/调研-AI-大厂-F775Z8.md`
  （完整原始记录在同名目录 `raw/` 下，要证据时才读）
- `需求.pdf`（2.1 MB，二进制）→ `material/attachments/files/需求.pdf`
- `设计稿/`（12 个文件）→ `material/attachments/files/设计稿/`

这些**不是**你在这个对话里说过的话；写依据时按每份文件头的出处说。
```

三条硬要求（都会写成判据）：

1. **每个附件必须写出落地路径**。"说了有料、却不给路"比不说更坏——模型会去找，找不到就编。
2. **空附件 ⇒ 整块不发**。所以**没有附件的轮次，`prompt` 与使用者那句话逐字节相同**。
3. 那句"不是你说的话"**从代码搬进模版**：设置页能改、能删。

### 4.4 投递档（A / B）

| 档 | ① 框架 | ② 身份 | ④ 附件 | ③ 任务 |
|---|---|---|---|---|
| **A**（runtime 声明了 `--append-system-prompt`） | system | system | **user** | user |
| **B**（其余） | 合成一段，块边界 `===== ④ 附件 =====` | 同左 | 同左 | 同左 |

④ 进 user 的三条理由：它是"这一次的材料"（与"要做什么"贴一起才读得对）；system 里塞清单
**每轮都带**；实测系统提示**活不过 `--resume`**（D49 的记录）。

### 4.5 `chat.ts` 那行删掉

```ts
// 删掉：prompt: pointer === null ? text.trim() : `${pointer}\n\n${text.trim()}`,
prompt: text.trim(),          // 一个字都不动
attachments: [...],           // 交给投递层，由 ④ 块渲染
```

并且 `submitChatTurn` **不再落盘**（那是 attach 时刻的事，见 §5.1），只做两件事：
校验路径（不信任客户端：`files` 必须都在本对话工作目录的 `material/attachments/` 下且存在）、
写 `ChatTurn.attachments`。

---

## 5. 界面与时机：立刻上传，不做懒加载

### 5.1 时机：**选的那一刻就落盘**

使用者 2026-11：「不要懒加载，立刻上传，而不是等 CLI 执行的时候」。

```
选文件 / 确认引用 ──▶ POST …/attachments ──▶ 已落盘（返回真实路径）──▶ chip 出现
                                                   │
                                              发送时只带这些路径
```

三个好处：① 传得大、传得慢，问题在**选的时候**就暴露（而不是等到"点发送"才发现失败）；
② chip 上可以显示真实大小 / 文件数（因为已经落了盘）；③ 发送这一步不再有任何 IO，快且不会
因为"写盘失败"把整轮吞掉（今天引用那条路就有这个降级分支：写失败 → 撤指针）。

⚠️ 代价说清：**落了盘又被移除的附件会留在盘上**（移除 chip 不删文件）。这是故意的——删文件
是不可逆动作，而"多一个没人引用的文件"无害；真要清理，`material/attachments/` 是人能直接看
能直接删的目录。

### 5.2 附件条：一个条，三种来源

输入条**上方**（不进输入框：那一行的高度由输入框决定，塞第二行会让栏脚凭空长高一行——老坑）：

```
[《调研 AI 大厂》整段 12 轮 ×]  [需求.pdf 2.1 MB ×]  [设计稿/ 12 个文件 ×]
                                        [+ 引用对话] [📎 传文件] [📁 传目录]
```

- 「引用其他对话」弹窗（D336：一行一段对话 + 范围）确认后变成 chip；
- 「传文件」用现有 `<input type=file multiple>`；「传目录」用 `webkitdirectory` 那个
  （`relPath` 取 `webkitRelativePath`，服务端仍然剥掉 `..`、拒绝对路径）；
- chip 状态：上传中 / 失败（就地报错，不弹窗）；点 × 只移除引用，不删文件；
- 发送后**清空 chip**（属于那一轮）；切对话也清空（D321 同一条纪律）。

### 5.3 新建对话页也要能上传

使用者 2026-11：「在新建对话页面，增加一个可以上传文件的界面」。

难点：起草态**还没有对话**，而落盘要工作目录。两条路：

| 做法 | 怎么走 | 代价 |
|---|---|---|
| **A. 第一次 attach 就把这条对话建出来**（建议） | 草稿态点上传/引用 ⇒ 先 `POST /api/conversations`（`text` 空 = D220 的空对话，本来合法）⇒ 拿到 id 与工作目录 ⇒ 正常走 §5.1 | 列表里会出现一条马上就被用的是"未命名对话"；点了又放弃则留下一条空对话（可删） |
| B. 暂存区再搬 | 先落到 `<workRoot>/_drafts/<draftId>/`，建对话时整棵搬进去 | 多一个"搬"的分支（与"分支点只有两处"相冲），还得管暂存目录的清理与跨目录引用 |

选 **A**：它就是"流程同一"——起草态与已建对话走同一条路，只差"第一条对话由平台顺手建出来"。
B 会在最不该加分支的地方（落盘）加一个分支。

---

## 6. 纪律与判据清单

**只有一份**的四件事：

| # | 唯一出处 | 谁读它 |
|---|---|---|
| 1 | `renderAttachments(list)` —— ④ 块的渲染 | 投递层、界面预览、探针 |
| 2 | `writeAttachment()` —— 三种 kind 的落盘（上限 / 重名 / 二进制只有一份） | 引用、文件、目录、二期任务 |
| 3 | `Attachment`（`packages/protocol`） | 请求 / 记录 / 界面 |
| 4 | `quotedTurns → attachments` 的**只读映射** | 回看历史那一屏 |

判据（每条写清"怎么反着验"）：

| # | 判据 | 反着验 |
|---|---|---|
| 1 | 有附件时 `prompt` **以 ③ 结尾**，且 ③ 与使用者那句话逐字相同 | 在 `chat.ts` 里再拼一行 ⇒ 红 |
| 2 | 没有附件时 `prompt === text`（D49 原样） | 让 ④ 在空列表时也发标题 ⇒ 红 |
| 3 | ④ 里**每个附件都有落地路径**，且路径在盘上真的存在 | 去掉路径 / 落盘失败仍渲染 ⇒ 红 |
| 4 | ④ **只含本轮新增**：上一轮的附件不出现在这一轮的 ④ 里 | 改成"列全部" ⇒ 红 |
| 5 | **attach 即落盘**：调完端点文件就在盘上（不用等 run） | 把落盘挪回 `submitChatTurn` ⇒ 红 |
| 6 | 三种 kind 各自落对地方：quote → `quoted/`，file → `files/`，dir → `files/<目录名>/`（递归、保留子路径、同名 `-2`） | 让 dir 拍平成单层 ⇒ 红 |
| 7 | 落盘**不能逃出** `material/attachments/`（`..`、绝对路径、`.agentdeck/` 一律拒） | 放宽守卫 ⇒ 红 |
| 8 | 设置页能改 ④、能恢复默认；空串 = 平台默认 | 变量表里删掉 `attachments` ⇒ 保存报错 |
| 9 | 附件条在输入条**上方**、chip 可移除、发送后清空、切对话清空 | 塞进输入框 ⇒ 探针量行高 |
| 10 | **新建对话页**也能上传，且第一条消息就带着它 | 起草态不挂附件 ⇒ 红 |
| 11 | 老记录（只有 `quotedTurns`）回看时照常显示"这一轮引用了…" | 删掉映射 ⇒ 红 |

探针（`probe:layout`）：新增 `chat.attachBarAboveComposer` / `chat.attachChipRemovable` /
`chat.attachClearedOnSend` / `chat.newConvUpload`；既有的 `chat.quotedBlock*` 三条不动。

---

## 7. 分期

| 期 | 内容 |
|---|---|
| **Phase 1**（本稿） | `Attachment`（含 **`dir`**）+ `ChatTurn.attachments`（`quotedTurns` 只读兼容）；`POST …/attachments` 一个端点三种 kind；落盘统一到 `material/attachments/{quoted,files}`；**第 ④ 块**（`TEMPLATE_VARIABLES` / `validateTemplate` / `DEFAULT_TEMPLATES` 两份 + 设置页第 4 个块页签 + 工作区两个新字段）；附件条（引用 / 文件 / 目录）；**新建对话页也能传**；判据 11 条 + 探针 4 条 |
| **Phase 2** | 任务 / 编排接入：`Run.attachments` / `Issue.attachments`，任务模版里 `{{attachments}}` 生效，新建任务能带文件与目录 |
| **Phase 3**（可选） | 图片内联预览、超大目录的按需部分上传、按类型给"读法"（pdf → 先转文本） |

Phase 1 刻意不动任务页：先把一条路做透、判据立住，再照它接第二条（D255→D256→D324 都是这么走的）。

---

## 8. 代价（说在前面）

| 面 | 要动 |
|---|---|
| `packages/protocol` | `Attachment`；`ChatTurn.attachments`；`Workspace` 加 `chatAttachmentsTemplate` / `executeAttachmentsTemplate`（PATCH 语义：空串 = 回默认） |
| `packages/agent-core` | `TemplateBlock` / `BlockTemplates` / `TEMPLATE_BLOCKS` / `BLOCK_ORDER` / `BLOCK_LABELS` / `TEMPLATE_VARIABLES`（+`attachments`）/ `validateTemplate` / `DEFAULT_TEMPLATES`（chat + execute 各一份 ④）/ `buildBlocks` / `renderDelivery` A·B 两侧 / 老模版迁移（不写 ④ 也照常渲染） |
| `apps/daemon` | 新 `attachments.ts`（三 kind 落盘 + 统一守卫）；`quoted-material.ts` 保留渲染、落盘改用新根；`workdir-upload.ts` 扩成 file/dir；新路由 `POST …/attachments`（取代 `/upload`）；`chat.ts` 删指针拼接、删落盘、改交 `attachments`；`server.ts`（turn 路由 / 模版读写 / 新建对话页那条路） |
| `apps/web` | `AttachmentBar.svelte`（新，含"传文件 / 传目录"两个入口）；`Chat.svelte`（附件条 + 起草态 attach 触发建对话）；`WorkspaceSettings.svelte`（第 4 个块页签）；`api.ts` 类型；i18n 一组新词条（含 `tpl.settings.tabAttachments`） |
| 判据 | daemon 一组新用例 + `chat-e2e` 两条"逐字"（有 / 无附件） |
| 探针 | 4 条新增；既有 `quotedBlock*` 不动 |
| 文档 | 本文；`README` 地图与进行中；`requirements.md` §16 的 D337；`ui-style.md` 输入条那一族 + 附件条；`architecture.md` 里若干"三块"的说法（**一次原子改动**，否则会出现"界面有第四个页签、服务端只认三个"的半截状态——S6 那个 `review` 页签就是这么来的） |

---

## 9. 否决的备选

| 备选 | 为什么不 |
|---|---|
| 把附件清单塞进 ③ 的变量里（不新增块） | 附件与"这次要做什么"混成一块：改模版时没法单独调，"逐字"重新含混 |
| 保持现状（代码拼 prompt） | 就是使用者明确不要的：设置页看不见、判据量不准、每加一种附件再拼一遍 |
| 不打指针、让模型自己 `ls`（上传今天的做法） | 真机上就是"看不见"。且"料在但没读"与"根本没有料"在结果上分不清 |
| 暂存区 + 建对话时搬（新建对话页那条） | 在落盘这一步加分支，与"分支点只有两处"相冲；还要管暂存清理 |
| 每轮都宣告全部附件 | 每轮付一遍 token；清单越滚越大，而绝大部分与这一轮无关 |

---

## 10. 需要拍板

| # | 岔口 | 建议 |
|---|---|---|
| 1 | ④ 默认带不带"这些不是你在这个对话里说过的话"那句 | **带**（防"把别人的话当自己的上文"，默认该保护人） |
| 2 | 新建对话页走 A（attach 时顺手建对话）还是 B（暂存后搬） | **A** |
| 3 | `dir` 的落点是 `files/<目录名>/…`（保留子路径）还是拍平 | **保留**（拍平会撞名、也丢结构） |
| 4 | Phase 2（任务/编排）现在一起做吗 | **分开**（先把聊天这条做透） |

---

## 11. 本稿相对 v1 的改动（逐条对使用者 2026-11 的六点反馈）

| 反馈 | 本稿怎么改 |
|---|---|
| ① 「`00-README.md` 是做什么的，如果是 for 引用对话的，就要放 `quoted` 目录里面」 | **删掉顶层 `attachments/00-README.md`**；索引只留在 `quoted/00-README.md`（它本来就该在那儿）；`files/` 不设索引，④ 块就是清单 |
| ② 「流程同一，分支点是否只包括传一份对话的转换、传一个文件的复制」 | **是**：§2.3 明写两个分支点（quote = 转换 / file·dir = 复制），其余全同；API 也收成**一个端点** |
| ③ 「这次把 dir 类型加上（在上传目录中）」 | Phase 1 就含 `kind:'dir'`（`webkitdirectory`，递归落 `files/<目录名>/`），并进判据 6 |
| ④ 「新建对话页面增加上传文件的界面」 | §5.3：起草态 attach ⇒ 顺手建出空对话（D220 合法），走同一条落盘路 |
| ⑤ 「CLI 输入不要每次传全部文件信息，只传本轮新添加的」 | §4.2：`ChatTurn.attachments` 与 ④ 块**只装本轮新增**；历史附件仍在盘上、不重复宣告 |
| ⑥ 「不要懒加载，立刻上传，而不是等 CLI 执行」 | §5.1：**选的那一刻就落盘**；`submitChatTurn` 不再落盘，只校验路径 + 写记录（连引用那条"写失败撤指针"的降级分支一起消失） |
