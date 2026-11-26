# 命令行参考手册（`agentdeck`）

> 面向**人和脚本**的一个客户端：一次进程、一行标准输出、一个有含义的退出码。
> 端点在 daemon 上，权限边界与 MCP、与页面一致。
>
> 状态（2026-11）：15 条命令，全部是"读"或"改一条状态"的动作；**没有一条能提交任意 run**。
> 这份手册与代码的一致性由 `apps/cli/src/cli.test.ts`（命令集 / 帮助文本）与
> `tests/doc-cli-commands.test.ts`（这份文档的命令表）两处钉着。

---

## 1. 它是什么、不是什么

**是**：daemon 的客户端。只通过本机 HTTP 接口（默认 `http://127.0.0.1:4517`）说话，**不 import
daemon 的任何模块**——所以它在哪个目录跑、和 daemon 是不是同一个用户下都无所谓，只要网络通。

**不是**：daemon 的一部分，也不是"另一种启动方式"。它**必须**有一个已经在跑的 daemon
（`pnpm run daemon`），否则每条命令都以 `3`（连不上）退出。

**为什么要有它**：需求里那半句"且 agent 可通过同一 CLI 驱动本系统"决定了它的形状——它必须是
一个**能被脚本和 agent 调用**的东西，而不是给人手工点的一个漂亮界面。于是：

- **默认输出 JSON**（机器可读优先），人要看好读的加 `--human`。反过来（默认给人看、加 `--json`）
  会让 agent 每次都得记得加参数，而"忘加参数导致解析失败"是纯粹的浪费；
- **退出码有含义**（下面 §5），脚本靠它分支，不需要解析文本——解析人类可读输出的正则极其脆弱，
  换一个措辞就坏；
- **不提供"提交任意 run"**。这个接口接受任意 `workDir` 然后在那个目录里启动一个会读写文件的子进程
  ——那等于把"在你机器上按我给的路径执行 agent"变成一次普通调用。对 CLI 来说更危险：CLI 就是给
  脚本用的。要跑东西只能走使用者自己的「新建任务」，或者由人在页面上动手。
  同类禁区还有：写 skill、改 agent 配置。这三条都由 `apps/cli/src/cli.test.ts` 逐条守着
  （"不许出现 `run-submit` / `skill-install` / `agent-create` 这类命令名"）。

**与 MCP 的分工**（`apps/mcp`）：同一套 HTTP 接口，所以**权限边界必须一致**。差别只在面向谁——
MCP 面向**模型**（工具调用协议、5 个只读工具：`list_issues` / `get_run` / `list_run_audits` /
`list_inbox` / `cost_report`），CLI 面向**人和脚本**（进程 + 退出码 + 标准输出）。
CLI 的命令比 MCP 的工具多，多出来的都是"改一条状态"的动作（建任务、取消执行、标已读、压缩日志），
这些**不该**让模型自己去按。

---

## 2. 怎么跑

```bash
pnpm run cli status                      # 推荐：走 scripts/node-entry.mjs 的 Node 版本守卫
pnpm run cli issues --limit 5 --human
pnpm run cli issue-create "把它改成能跑的" --desc "先跑一遍 baseline"
pnpm run cli run 01K…  --human
```

⚠️ **不要写 `pnpm run cli -- <命令>`**。`pnpm` 会把 `--` 一并传进来，后面的选项全被当成位置参数
而**静默失效**。本 CLI 里那层解析器**显式**把 `--` 判成用法错误（退出码 2，并说明去掉了它），
而不是让它悄悄吞掉——同一件事 daemon 与 remote 也各有一道拒绝。

⚠️ 直接 `node apps/cli/src/cli.ts` 会**绕过** `scripts/node-entry.mjs` 这层 Node 版本守卫
（那个守卫负责在 22.6–22.17（含 23.0–23.5）上自动补 `--experimental-strip-types`）。用 `pnpm run cli`。

三个全局选项：

| 选项 | 作用 |
|---|---|
| `--daemon <url>` | 本机 daemon 地址（默认 `http://127.0.0.1:4517`）。换端口联调时用 |
| `--human` | 人类可读输出（默认 JSON，两级缩进、键序稳定） |
| `-h` / `--help` | 打印帮助（`-h` 与 `--help` 等价；`-h` 是唯一一个单横线旗标） |

---

## 3. 命令表

15 条，与 `apps/cli/src/commands.ts` 的 `COMMANDS` 逐个相同（顺序也相同）。

| 命令 | 干什么 | 走的接口 |
|---|---|---|
| `status` | daemon 与 runtime 的状态（含版本验证、会话状态） | `GET /api/identity` |
| `issues [--status s] [--search q] [--limit n]` | 列出任务 | `GET /api/issues?status&search&limit` |
| `issue-create <标题> [--desc 描述]` | 建一个任务 | `POST /api/issues`（`{title, description}`） |
| `runs [--limit n]` | 列出执行记录 | `GET /api/runs?limit` |
| `run <runId>` | 看一条执行的详情 | `GET /api/runs/{id}` |
| `run-audits <runId>` | 看某条执行的审计链 | `GET /api/runs/{id}/audits` |
| `run-cancel <runId>` | 取消一条执行 | `POST /api/runs/{id}/cancel` |
| `inbox [--all]` | 看通知（默认只看未读；`--all` 连已读一起） | `GET /api/inbox?unreadOnly&limit` |
| `inbox-read <id>` | 把通知标为已读 | `POST /api/inbox/{id}/read` |
| `costs` | 成本汇总 | `GET /api/costs` |
| `audits-export [--run <id>]` | 导出审计（写到标准输出） | `GET /api/audits/export?runId` |
| `skills` | 列出技能 | `GET /api/skills` |
| `agents` | 列出 agent | `GET /api/agents` |
| `storage` | 日志占用（按集合，含快照） | `GET /api/maintenance/storage` |
| `compact` | 压缩日志（把历史折成快照，只影响体积） | `POST /api/maintenance/compact` |

几条读它的方式：

- **需要位置参数的命令**（`issue-create <标题>`、`run`、`run-audits`、`run-cancel`、`inbox-read`）
  在 `COMMANDS` 里声明了 `needsPositional`，缺参数时打帮助并退出 2——**不会**带着空参数去打接口
  （否则会以"400 但不知道 400 在哪"这种难懂的方式失败）。
  唯独 `compact` 刻意**不**要参数：没有"压哪一条"这种事。
- **`storage` 与 `compact` 为什么必须有 daemon 在跑**：压缩只能在**活着的**日志句柄上做；外部脚本
  直接改文件会让追加句柄指向已删除的 inode。没有需要压的就返回 `compacted: []`，**不是报错**。
- **`audits-export` 把整份审计写到标准输出**（不落文件）：脚本里 `> audit.json` 就是导出。
- ⚠️ 2026-11（D125）：原先有一条 `reports` 命令，投递第三方报告（落库 → 路由给审核者 → 起审核 run）。
  **报告摄取整条链退场** ⇒ 没有服务端可投，命令随之删除。留一条"调了会 404"的命令比没有更糟
  ——这也是下面那条判据的由来：帮助文本里的命令必须真的存在。

---

## 4. 输出

- **默认 JSON**：`JSON.stringify(result, null, 2)`，直接就是接口回来的那份对象（不重排、不裁剪），
  所以"接口里有什么"和"CLI 给我什么"是同一件事。
- **`--human`**：`renderHuman()` 的两条规则——嵌套对象缩进、**空值有明确表示**（`null` 与 `[]`
  和 `''` 都不许渲染成一模一样的空白，"没有"和"空数组"不是一回事）。

---

## 5. 退出码

| 码 | 含义 | 谁产生 | 调用方该怎么处置 |
|---|---|---|---|
| `0` | 成功 | — | 读标准输出（JSON） |
| `1` | **业务失败**：daemon 拒绝了这次操作 | `CommandError` | 读 stderr 那句话；**别重试**，先看为什么 |
| `2` | **用法错误**：参数不对、命令不存在、出现 `--` | `UsageError` / 未知命令 | 修命令行；这类失败**重试多少次都一样** |
| `3` | **连不上 daemon** | `DaemonUnreachableError` | 先起 daemon（`pnpm run daemon`），或者检查 `--daemon` 的地址对不对 |

`1` 与 `3` **刻意分开**：一个是"我按对了但那边不干"，一个是"那边根本不在"。混成同一个码，脚本就
只能去猜要不要重启 daemon——而这正好是自动化里最不该靠猜的一件事。

---

## 6. 改这条命令行的规矩

加一条命令要动**四处**，一处忘了就有判据红：

1. `apps/cli/src/commands.ts` 的 `COMMANDS`（命令本体：调哪个接口、要哪些旗标）；
2. `apps/cli/src/args.ts` 的 `USAGE`（帮助文本**必须**列它——`cli.test.ts` 比两份命令集，
   少一条就红，且"帮里有条已经不存在的"也会红）；
3. `apps/cli/src/cli.test.ts` 的"主要操作"那份清单（需求里要求覆盖的那些）；
4. **这份文档**的命令表（`tests/doc-cli-commands.test.ts` 比 §3 与 `COMMANDS`，同样逐个相同）。

范围判据（不许加的东西）：**提交任意 run**、**写 skill**、**改 agent 配置**。这三条不是"暂时没做"，
是权限边界——CLI 是给脚本用的，一个能提交任意 run 的 CLI 就是一条现成的代码执行入口。

---

## 7. 代码索引

| 想改 | 去哪 |
|---|---|
| 命令表（加 / 删 / 改一条命令） | `apps/cli/src/commands.ts` 的 `COMMANDS` |
| 帮助文本 / 参数解析 / `--` 与 `-h` 的处理 | `apps/cli/src/args.ts`（`USAGE` / `parseArgs`） |
| 退出码与错误分类 | `apps/cli/src/main.ts` 的 `EXIT` 与 `catch` 分支 |
| 人类可读渲染 | `apps/cli/src/commands.ts` 的 `renderHuman` |
| 入口 | `apps/cli/src/cli.ts`（只转发到 `main.ts`；`pnpm run cli` 指向它） |
| 判据 | `apps/cli/src/cli.test.ts`、`tests/doc-cli-commands.test.ts` |
| MCP 那一侧（工具集、同一套权限边界） | `apps/mcp/src/server.ts` 的 `TOOLS` |
