# 产物形状：写成存储的样子

智能体住在一个目录里（与编排的内建智能体同形，D234）：

```
agents/<名字>/
  agent.json         结构化（不含指令正文）
  instructions.md    指令（唯一的一段正文）
  skills/<技能名>/SKILL.md   它自己带的技能（可选，可多份，也可以有几十份）
  skills/<技能名>/…          它的支持文件（脚本 / 参考文档 / 语料，只收文本）
  agents/<名字>.toml|md      它自带的 subagent 定义（可选）
```

你在聊天里产出的**候选**要写成同一个形状，只是放在工作目录下、外面套一层"候选包"：

```
<工作目录>/agent-draft/<名字>/
  agent.json
  instructions.md
  skills/<技能名>/SKILL.md
  skills/<技能名>/…
  agents/<名字>.toml|md
```

**编排里的内建智能体**就是上面那块原样形状（`workflow-draft/<编排名>/agents/<名字>/`），
名字与目录一致、`id` 与时间戳同样不写。

## `agent.json` 写什么

```json
{ "name": "会议纪要助理", "runtimeKey": "default" }
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | 岗位名，**中文可以**（`会议纪要助理` 比 `meeting-notes` 顺）。要与目录名一致 |
| `runtimeKey` | 否 | 用哪个 CLI；缺省 `"default"` = 跟随工作区默认。**不要填你不确定的值** |
| `skillIds` | ❌ 不要写 | 内建/共享技能库的引用由平台管；这一版生成出来的智能体不挂共享技能 |

`id` / `owner` / 时间戳由平台在你点「生成智能体」时补，**你不要写**。

## `instructions.md` 写什么

就是那段"你是<岗位名>。"开头的完整指令——**只有这一段**，没有第二个文件、没有第二处注入位。
写法见 `norms.md`。

## `skills/<技能名>/SKILL.md` 写什么

配套技能是**这个岗位自己的**东西（落库后在 `agents/<名字>/skills/` 下，不进共享技能池）。
格式与普通技能一致：frontmatter 两行 + 正文（完整要求见同一个 `material/` 下的
`material/skill/format.md` 与 `checklist.md`）。

```markdown
---
name: meeting-notes-format
description: 会议纪要的固定形状：三段（结论 / 待办 / 未决），待办必须带人 + 期限
---

# 纪要格式

## 用法
先写结论三句以内，再列待办（每条：谁、做什么、什么时候），最后列未决问题。
```

⚠️ `name` 必须是 **kebab-case**（小写字母/数字/连字符，≤64 字符），**目录名与它一致**——
它与引用键是同一个东西（D236）。中文写在 `description` 和正文里（`name: 纪要格式` 会被入库拒掉）。

## `agents/<名字>.toml|md` 写什么（自带 subagent 定义）

一份文件 = 一个 subagent（CLI 的加载器就是这么扫的：目录下**每个平铺文件** = 一个 agent）。
**扩展名决定跑哪个 runtime 读它**：`.toml` 给 codex、`.md` 给 claude。
两条都写（同一个分工两家各一份）也是正常做法。

```toml
# agents/poteto-agent.toml（codex）
name = "poteto-agent"
description = "什么时候该派给它"
developer_instructions = "..."
```

```markdown
---
name: poteto-agent
description: 什么时候该派给它
---
正文（claude 读这一段）
```

⚠️ 只认 `.toml` / `.md`，而且必须是**平铺文件**（`agents/x/y.toml` 这种子目录 CLI 不读，
平台会当场拒）。文件是空的也会被拒——空定义装进来 CLI 也读不出 agent。
内容格式（TOML 必填什么、MD 的 frontmatter）平台不代你校验：写错了 CLI 会警告并不加载。

## 从现成的东西搬（用户点名了仓库 / 一套技能）

技能与定义都**整棵搬**，不要逐个文件手抄（几十条技能、几百个文件，手抄既慢又会走样）：

```bash
git clone --depth 1 <仓库> .draft-src          # 取到工作目录下的临时目录
cp -R .draft-src/<技能根>/. agent-draft/<名字>/skills/
cp  .draft-src/<定义根>/*.{toml,md} agent-draft/<名字>/agents/ 2>/dev/null
```

- 仓库自己的工程文件（`.git` / `node_modules` / `dist` / CI 配置）**不要搬**；
- 搬进来的 `SKILL.md` 缺 frontmatter 的 `name` / `description` 时**补上**（平台按它判）；
- 搬完仍然要自己写 `instructions.md`（来源仓库通常没有"给这个智能体的一段正文"）——
  按 `norms.md` 的五字段写，可以引用技能名，不要复制整个 README。

## 支持文件与可执行位

配套技能除了 `SKILL.md` 还可以带支持文件（`references/` `templates/` `scripts/` 都行）：

- **只收文本**（二进制会被列成"没带上"）；单个文件上限 **1 MiB**；
- `scripts/*.sh` 这种留在源目录上的**可执行位会一起带过去**——整棵 `cp -R` 搬过来的脚本
  天然保住 mode；手写新文件之后记得 `chmod +x`。

## 名字的唯一性

- 目录名 = 岗位名（中文直接写），平台落库时按名字生成目录；**工作区里已经有同名智能体时落库会被拒**，
  所以要改名——不要靠"再点一次"。
