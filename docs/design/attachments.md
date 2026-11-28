# 通用附件（Attachment）：引用对话 + 上传文件，一条通道

> 状态：**设计稿，未实施**（2026-11）。实施时补决策号 **D337**（§16）与判据。
>
> 这份文档回答四件事：① 现在"引用对话"与"上传文件"为什么是两条各长各的路、坏在哪；
> ② 统一成一个**附件**模型之后，落盘 / 记录 / 投递各长什么样；
> ③ **怎么做到"不偷偷改 prompt"**——附件必须在模版里呈现；
> ④ 落地的分期、代价、以及需要人拍板的几个岔口。
>
> 相关：`docs/design/chains.md`（行为链）、`docs/design/ui-style.md`（输入条那一族控件）、
> `packages/agent-core/src/first-sentence.ts`（三块模版与投递档，本文改的就是它）。

---

## 0. 一句话

**附件 = 平台先落盘、再由模版渲染的一块材料。**

用户的字一个字都不改；平台只负责"料在哪儿"，**怎么介绍这些料写在模版里**——设置页看得见、
改得动、判据量得到。

---

## 1. 现状：两条路，一条还"偷偷改 prompt"

使用者 2026-11 的原话：

> 「我要设计一个通用的上传逻辑，包括引用对话，和上传文件……也包括 CLI 的输入部分
> （当前的做法不好，**不要偷偷修改 prompt**，一定要呈现在模版中）」

| | 引用对话（D320/D336） | 上传文件（分批 203 批） |
|---|---|---|
| 落点 | `material/quoted/…`（可读版 + `raw/`） | `<工作目录>/uploads/` |
| 谁告诉模型 | **代码把一行指针拼到 prompt 前面**（`apps/daemon/src/chat.ts`：`prompt = pointer + "\n\n" + text`） | **没有任何人**——模型只能靠自己 `ls` 撞见 |
| 记录 | `ChatTurn.quotedTurns`（结构化：id + 标题快照 + 轮次 + 范围） | **无**（哪一轮带了什么，界面上回看不到） |
| 上限 / 重名 / 二进制判定 | 一套（在 `quoted-material.ts`） | 另一套（在 `workdir-upload.ts`：5 MiB / 10 份 / 同名 `-2`） |

"偷偷改 prompt"的三个坏处，逐条说清：

1. **投递内容里有一段不属于模版系统的文字**：设置页看不到、改不了，人只能翻代码才知道
   模型到底收到了什么。这与 `docs/design/ui-style.md` 那条"界面文案不加解释"不是一回事——
   这里的问题不是长短，而是**平台替使用者决定了他说什么**。
2. **"逐字"这个卖点破了**：D49 定的是"聊天投递的就是使用者那句话"（`chat-e2e` 里钉着
   `sent === text`，多一个字符都红）。有引用时只能退成"以它结尾"，判据被迫放松。
3. **每来一种附件就要在代码里再拼一次**：引用拼了、上传没拼。第三个类型（图片、目录、
   任务列表）进来时必然是第三种形状——本仓库最防的正是这个。

> ⚠️ 顺带一个现成的缺陷：**上传的文件今天没有任何指针**。人传了 `需求.pdf`，模型不 `ls`
> 就完全不知道有这份料。这不是设计取舍，是漏。

---

## 2. 统一模型

```ts
/** 一次 run / 一轮对话**带的材料**。引用对话与上传文件只是两种 kind。 */
export interface Attachment {
  id: string
  kind: 'quote' | 'file'            // 将来可加 'image' / 'dir'
  label: string                     // 界面 chips 与模版清单里显示的名字
  files: string[]                   // 相对工作目录的落地路径（可多个）
  bytes?: number                    // 文件才有
  /** 结构化出处：记录用，不给人看。 */
  source:
    | { kind: 'quote'; conversationId: string; seqs: number[]; mode: 'all' | 'recent' | 'userOnly' }
    | { kind: 'file'; name: string; binary: boolean }
}
```

三处引用同一份形状（**只有一份定义**，在 `packages/protocol`）：

| 面 | 字段 | 说明 |
|---|---|---|
| 请求 | `POST /api/conversations/:id/turns` 的 `attachments` | 取代今天的 `quotedTurns`；**上传仍然独立走 `/upload`**（字节不混进 turn 请求），它返回的 `relPath` 就填进 `files` |
| 记录 | `ChatTurn.attachments` | 老记录里的 `quotedTurns` **只读兼容**：读出来映射成 `kind:'quote'`（不写回） |
| 二期 | `Run.attachments` / `Issue.attachments` | 任务与编排走同一个模型，见 §7 Phase 2 |

**为什么上传不放进 turn 请求**：`base64` 一份 5 MiB 的文件就把请求体撑到 6.7 MiB，而 turn
请求还要带回 run、轮次、候选——两件事的失败模式完全不同（上传失败该就地重试，turn 失败
该整轮重来）。界面上它们是**一次操作**（选文件 → 上传 → 落到附件列表），协议上分开。

---

## 3. 落盘：一个根

```
<工作目录>/material/attachments/
  00-README.md                       ← 索引：这一次带了什么（人也翻得到）
  quoted/<标题-短id>.md              ← 引用的**可读版**（D336 的形状不变）
  quoted/<标题-短id>/raw/<轮次>.md   ← 引用的原始记录（证据）
  files/<原名>                       ← 上传的文件（同名 `-2`，绝不覆盖）
```

- **老的 `uploads/` 与 `material/quoted/` 不迁**：历史证据不动（迁一次就可能丢一次），
  索引里如实写一句"更早的上传在 `uploads/`"。
- 为什么统一到一个根：① 模型只需要知道**一个**地方（现在的 `uploads/` 它压根不知道）；
  ② 人只需要翻**一个**目录；③ 上限 / 重名 / 二进制判定只有一份实现
  （`workdir-upload.ts` 扩成"附件的一种 kind"，不再有两套边界）。
- 为什么落在 `material/` 下而不放工作目录根部：`material/` 已经是"这次带的料"的既有词汇
  （`material/skill/`、`material/quoted/`、`material/available.md`），而顶层 `material/README.md`
  **只有一个写者**（`seedMaterial`）——所以附件写自己的子目录 + 自己的 `00-README.md`，
  两个写者永不碰同一个文件（D336 为引用定下的同一条纪律）。

---

## 4. 投递：第 ④ 块模版（本文的重点）

### 4.1 块表

```
DeliveryBlocks { frame, identity, attachments, task }
TEMPLATE_BLOCKS = ['frame', 'identity', 'attachments', 'task']
BLOCK_LABELS    = { attachments: '④ 附件' }
展示顺序（= 投递顺序）：① 框架 → ② 身份 → ④ 附件 → ③ 任务
```

- 顺序为什么是"附件在任务之前"：材料在前、要求在后，是人写交代的习惯；模型也更容易把
  "你带了这些"当成这次谈话的**前提**而不是追加。
- ② 里那块「经验」不动（它本来就在 `{{identity}}` 之后，属于"它是谁"的一部分）。

### 4.2 变量

```ts
{
  name: 'attachments',
  block: 'attachments',
  kinds: ALL_KINDS,          // 任务与聊天都认——这正是"通用"的落点
  multiline: true,
  requiredFor: [],           // 不是必需：没有附件时整块不发
  label: '④ 附件整块：这次带的材料清单（平台填；你可以写它前面的话）',
}
```

### 4.3 平台渲染出来的默认长这样

```markdown
# 这次带的附件

- 《调研 AI 大厂》（整段，12 轮）→ `material/attachments/quoted/调研-AI-大厂-F775Z8.md`
  （完整原始记录在同名目录 `raw/` 下，要证据时才读）
- `需求.pdf`（2.1 MB，二进制）→ `material/attachments/files/需求.pdf`

这些**不是**你在这个对话里说过的话；写依据时按每份文件头的出处说。
```

三条硬要求（都会写成判据）：

1. **每个附件必须写出落地路径**。"说了有料、却不给路"比不说更坏——模型会去找，找不到就编。
2. **空附件 ⇒ 整块不发**（`isBlankBlock`）。所以**没有附件时 `prompt` 与使用者那句话逐字节
   相同**，D49 那条判据一个字都不用改。
3. 那句"这些不是你在这个对话里说过的话"**从代码搬进模版**：它是模版默认文案的一部分，
   设置页能改、能删。平台不再替使用者说话。

### 4.4 投递档（A / B）怎么放

| 档 | ① 框架 | ② 身份 | ④ 附件 | ③ 任务 |
|---|---|---|---|---|
| **A**（runtime 声明了 `--append-system-prompt`） | system | system | **user** | user |
| **B**（其余） | 合成一段，块边界 `===== ④ 附件 =====` | 同左 | 同左 | 同左 |

④ 进 user 而不是 system 的三个理由：① 它是"这一次的材料"，与"这一次要做什么"贴在一起
才读得对；② system 里塞清单**每轮都带**，而附件是一轮一换；③ 实测过系统提示**活不过
`--resume`**（D49 那段记录），放 system 里第二轮就没了。

### 4.5 `chat.ts` 那行删掉

```ts
// 删掉：prompt: pointer === null ? text.trim() : `${pointer}\n\n${text.trim()}`,
prompt: text.trim(),               // 一个字都不动
attachments: [...],                // 交给投递层，由 ④ 块渲染
```

`SubmitRunRequest` 加 `attachments?: Attachment[]`（只做渲染用，不进 prompt 字符串）。

---

## 5. 界面：一个附件条，两种来源

输入条**上方**一条 chips（不在输入框内：那一行的高度由输入框决定，塞第二行会让栏脚凭空长高
一行——`ui-style.md` 的老坑）：

```
[《调研 AI 大厂》整段 12 轮 ×]  [需求.pdf 2.1 MB ×]        [+ 引用对话] [📎 上传]
```

- 「引用其他对话」弹窗（D336：一行一段对话 + 范围）照旧负责"选哪段、带多少"；确认后**变成
  附件条里的一个 chip**。
- 回形针上传 = 上传成功后**变成一个 chip**（不再是"传完弹个 toast 就没了"——今天就是这样，
  所以人以为没传上）。
- chip 上有状态：上传中 / 失败（就地报错，不弹窗）；点 × 移除；发送后清空（属于那一轮，
  不属于这条对话——D321 同一条纪律：切对话也要清空）。
- 组件：`AttachmentBar.svelte` + 一个 `attachments` store。**任务页二期复用同一个**
  （`ChatComposer` 已经有两个入口在用同一套 props，形状是对的）。

---

## 6. 纪律与判据清单

**只有一份**的四件事：

| # | 唯一出处 | 谁读它 |
|---|---|---|
| 1 | `renderAttachments(list)` —— ④ 块的渲染 | 投递层、界面预览、探针 |
| 2 | `writeAttachment(workDir, att)` —— 落盘（含上限 / 重名 / 二进制） | 引用、上传、二期任务 |
| 3 | `Attachment`（`packages/protocol`） | 请求 / 记录 / 界面 |
| 4 | 老的 `quotedTurns` → `attachments` 的**只读映射** | 回看历史那一屏 |

判据（每条都写清"怎么反着验"）：

| # | 判据 | 反着验（去掉什么会红） |
|---|---|---|
| 1 | 有附件时 `prompt` **以 ③ 结尾**且 ③ 与使用者那句话逐字相同 | 在 `chat.ts` 里再拼一行 ⇒ 红 |
| 2 | 没有附件时 `prompt === text`（D49 原样） | 让 ④ 块在空列表时也发一个标题 ⇒ 红 |
| 3 | ④ 里**每个附件都有落地路径**，且路径在盘上真的存在 | 去掉 `files` 那一列 / 让落盘失败仍渲染 ⇒ 红 |
| 4 | 空附件不发 ④（投递里没有 `④ 附件` 这个块标签） | 恒定发送 ⇒ 红 |
| 5 | 设置页能改 ④、能恢复默认；改坏只影响那一块（`validateTemplate` 已有） | 把变量表里删掉 `attachments` ⇒ 保存时报错 |
| 6 | 附件条在输入条**上方**、chip 可移除、发送后清空、切对话清空 | 把 chips 塞进输入框 ⇒ 探针量行高 |
| 7 | 上传成功后**有 chip**（不是只有一个 toast） | 去掉 chip ⇒ 探针 `chat.uploadKeepsChip` 红 |
| 8 | 老记录（只有 `quotedTurns`）回看时照常显示"这一轮引用了…" | 删掉映射 ⇒ 红 |

probe（`probe:layout`）新增/改写的几条：`chat.attachBarAboveComposer`、`chat.attachChipRemovable`、
`chat.attachClearedOnSend`、`chat.uploadKeepsChip`；`chat.quotedBlock*` 三条照旧（记录形状不变）。

---

## 7. 分期

| 期 | 内容 | 出来的样子 |
|---|---|---|
| **Phase 1**（建议现在做） | 协议 `Attachment` + `ChatTurn.attachments`（`quotedTurns` 只读兼容）；落盘统一到 `material/attachments/`；**第 ④ 块**（含 `TEMPLATE_VARIABLES` / `validateTemplate` / `DEFAULT_TEMPLATES.chat` / `execute` 两侧 + 设置页第 4 个页签 + 工作区两个新字段）；聊天页附件条（引用 + 上传）；判据 8 条 + 探针 4 条 | 引用与上传**同一条通道**；上传终于有指针；prompt 一个字都不被代码改 |
| **Phase 2** | 任务 / 编排接入：`Issue.attachments` / `Run.attachments`，任务模版里 `{{attachments}}` 生效，新建任务能带文件 | "通用"成立：两种 run 同一套 |
| **Phase 3**（可选） | 图片内联预览、目录整包上传、按类型给"读法"（pdf → 先转文本） | 都是加 `kind`，不动骨架 |

Phase 1 刻意**不动**任务页：先把一条路做透、判据立住，再照它接第二条（D255→D256→D324
三次都是这么走的）。

---

## 8. 代价（说在前面）

| 面 | 要动 |
|---|---|
| `packages/protocol` | `Attachment` 新形状；`ChatTurn.attachments`；`Workspace` 加 `chatAttachmentsTemplate` / `executeAttachmentsTemplate` 两个键（PATCH 语义：空串 = 回默认） |
| `packages/agent-core` | `TemplateBlock` / `BlockTemplates` / `TEMPLATE_BLOCKS` / `BLOCK_ORDER` / `BLOCK_LABELS` / `TEMPLATE_VARIABLES`（+`attachments`）/ `validateTemplate` / `DEFAULT_TEMPLATES`（chat + execute 各一份 ④ 默认）/ `buildBlocks` / `renderDelivery` A·B 两侧 / 模版迁移（老模版不写 ④ 也照常渲染） |
| `apps/daemon` | `quoted-material.ts` → `attachments/` 落盘器；`workdir-upload.ts` 扩成 kind=file；`chat.ts` 删指针拼接、改交 `attachments`；`server.ts`（turn 路由 / upload 路由 / 模版读写）；启动不再需要"迁移老引用"（只读兼容） |
| `apps/web` | `AttachmentBar.svelte`（新）；`Chat.svelte`（附件条 + 上传后落 chip）；`WorkspaceSettings.svelte`（第 4 个块页签：`BLOCKS` / `BLOCK_TAB_KEY` / 保存语义）；`api.ts` 类型；`i18n` 一组新词条（含 `tpl.settings.tabAttachments`） |
| 判据 | daemon 一组新用例（落盘 / 投递 / 兼容）+ `chat-e2e` 那条"逐字"原样保留 + **加一条**"有附件时 ③ 仍逐字" |
| 探针 | 4 条新增 + 3 条既有（`quotedBlock*`）不动 |
| 文档 | 本文 → 实施后改为已实施；`docs/README.md` 文档地图 + 进行中；`requirements.md` §16 的 D337；`ui-style.md` 输入条那一族 + 附件条；`architecture.md` §模版那一节（三块 → 四块，全文若干处提到"三块"） |

**风险最高的一处是"三块 → 四块"的波及面**：`first-sentence.ts` 里"三块"这个词出现了很多次
（注释与类型名），`architecture.md`、`ui-style.md`、设置页文案也跟着说"三块"。这一步要做成
**一次原子改动**（类型、默认、校验、设置页、迁移、文档同一次提交），否则会出现"界面有第四个
页签、服务端只认三个"的那种半截状态——本仓库被咬过（S6 那个 `review` 页签就是这么来的）。

---

## 9. 否决的三个备选

| 备选 | 为什么不 |
|---|---|
| **把附件清单塞进 ③ 的变量里**（不新增块） | 省一层结构，但"附件"与"这次要做什么"混成一块：使用者改模版时没法单独调，而"逐字"也会重新变成"逐字 + 附件"，判据又要放松 |
| **保持现状（代码拼 prompt）** | 就是使用者明确不要的：设置页看不见、判据量不准、每加一种附件再拼一遍 |
| **不打指针、让模型自己 `ls`**（上传今天的做法） | 真机上就是"看不见"——模型不会主动去翻一个没人告诉它的目录。且"料在但没读"与"根本没有料"在结果上分不清 |

---

## 10. 需要拍板的四个岔口

| # | 岔口 | 选项 | 我的建议 |
|---|---|---|---|
| 1 | ④ 的默认文案**带不带**那句"这些不是你在这个对话里说过的话" | 带（默认就说得清）/ 不带（让使用者自己写） | **带**——它在 D320/D336 里是防"把别人的话当自己的上文"的那道闸，默认应该保护人 |
| 2 | 上传的文件是否**必须**带指针 | 是（都进 ④）/ 否（"只落盘当资料"另开一档） | **是**——现在这个"传了没人知道"就是缺陷；要"只当资料"可以把 chip 移除，那时它也不该占 ④ |
| 3 | 老的 `uploads/` 要不要一次性搬进 `material/attachments/files/` | 搬 / 不搬（只在新写入走新根） | **不搬**（历史证据不动；索引里写一句老的在哪） |
| 4 | Phase 2 现在就一起做，还是先把聊天这条做透 | 一起 / 分开 | **分开**（Phase 1 的收尾干净了再接任务；否则"三块→四块"的波及面会同时压在两条链上） |
