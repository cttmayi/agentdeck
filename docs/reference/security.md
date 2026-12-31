# 安全边界清单与风险披露

> 这份文档只做别处**没有**做的两件事：**逐条列出哪些是防线、哪些不是**，以及
> **使用者要接受哪些风险**。原理与威胁模型的叙述不在这里重复——它在根
> [`README.md`](../../README.md) 的「安全边界」与 [`../design/design.md`](../design/design.md) §14。
>
> 状态（2026-12）：清单里的每条都指到代码与判据；不一致由 `tests/doc-security.test.ts` 部分钉着
> （见 §8 末尾的"哪些没被机器钉住"）。

---

## 1. 一句话

**把 daemon 当作「你自己」来运行。** 它不是一个受限的执行环境：run 以你启动 daemon 的那个 OS
用户权限执行，能读写你能碰到的任何文件，也不会替你确认任何操作。

---

## 2. 防线清单：真正挡着的东西

| # | 机制 | 挡住什么 | **挡不住什么** | 落点 / 判据 |
|---|---|---|---|---|
| 1 | **默认只绑定回环地址**（`listen(port, '127.0.0.1')`）。`remote --allow-lan` 才监听 `0.0.0.0`，并用真实 TCP 来源地址把其他机器限制在只读远端目录 | 默认挡住局域网其他机器；开启共享后挡住目录以外的接口 | 同一台机器上的任何进程；开启共享后，局域网客户端可以读取共享目录 | `apps/daemon/src/server.ts` 的 `startDaemon`、`isAllowedLanPeerRequest`；`apps/daemon/src/remote-directory-api.test.ts` |
| 2 | **`Host` 白名单**（默认 `127.0.0.1` / `localhost` / `[::1]` / `::1`；`--allow-lan` 只给远端目录额外接受私有 IPv4 Host，端口必须对上） | **DNS rebinding** 和错误寻址；非回环来源还另查真实 TCP 地址，不能靠伪造回环 Host 绕过 | `Host` 和 CORS 都不是鉴权；本机进程能写合法 `Host`，非浏览器客户端也能伪造它 | `apps/daemon/src/server.ts` 的 `isAllowedHost`、`isAllowedLanHost`、`isAllowedLanPeerRequest`；`tests/doc-security.test.ts` |
| 3 | **页面与接口同源**（页面由 daemon 托管） | 任意网页对本地接口发起跨源请求 ⇒ 因此**不需要** Origin 白名单 / 一次性令牌 / 私有网络预检 | "本机已被攻陷"这一类：**任何能在本机这个源上执行脚本的东西**（浏览器扩展、被注入的脚本）都能驱动 daemon。daemon 侧**无法防御** | `apps/daemon/src/server.ts` 头注释（同源架构那一段） |
| 4 | **工作目录文件响应的 CSP**：`sandbox allow-scripts`，**绝无** `allow-same-origin` | 让 agent 产出的画布页**能跑脚本**（交付物必须能用），同时**读不到** run 日志 / 接口 / 本机存储——它是"不透明源" | 脚本本身能在那个沙箱里做它想做的事（它就是交付物） | `apps/daemon/src/workdir-files.ts` 的 `WORK_FILE_HEADERS`；`apps/daemon/src/e2e.test.ts` 断言 CSP；`tests/doc-security.test.ts` 钉"字面量里不许出现 allow-same-origin" |
| 5 | **Markdown 渲染器：先转义、再拼自己的标签**，原始 HTML 一律不认 | agent 产出里的 HTML 注入页面 | 文字里的"看起来像指令"的东西（那是提示注入，不是 XSS） | `apps/web/src/lib/markdown.ts` 头注释（顺序不能反） |
| 6 | **FileViewer 读写分离的路径边界**：读取由 `resolveReadablePath` 按 daemon 的 OS 用户权限放开本机路径；写入由 `writeScopeFile` 只收 scope 内相对路径，并在 `realpath` 后夹回 scope，`canWrite` 也只由 daemon 下发 | **写入**越界：`..`、绝对路径、软链父目录与软链目标逃逸；前端不能自行把 scope 外文件变成可写 | 工作目录外文件的**读取**（D544 明确允许）；OS 用户本来就无权读的文件；绕过 HTTP 直接改盘的其他进程 | `apps/daemon/src/workdir-files.ts`、`apps/daemon/src/fs-scope.ts`；`apps/daemon/src/fs-scope-file.test.ts` |
| 7 | **请求体上限**（8 MB） | 打爆内存的巨型请求 | —— | `apps/daemon/src/server.ts` 的 `MAX_BODY_BYTES` |
| 8 | **argv 脱敏**（令牌类参数写审计前替换成 `***`） | 审计文件里落明文密钥 | argv 里的**非**令牌类敏感内容（路径、提示词原文就是会记的） | `packages/domain/src/audit/record.ts` 的 `redactArgv` |
| 9 | **任务隔离 hook**（Claude 与 Codex）：受管 `CLAUDE_CONFIG_DIR/settings.json` 与受管 `CODEX_HOME/hooks.json` 在工具执行前调用各自 adapter，共用 `hook_policy.py` 判断允许的读写根 | **意外越界**：agent 自己"多走一步"、改到工作目录外面的东西。结构化文件工具检查解析后的真实路径；Bash 按**命令文本**拦明显的 `..` / `~` / 外部绝对路径 | 铁了心要逃逸的对手（shell 变量拼接、脚本内动态路径等换写法）；它**不是沙箱** | `apps/daemon/src/run-hooks/hook_policy.py`、`apps/daemon/src/run-hooks/pre-tool-use.py`、`apps/daemon/src/run-hooks/codex-pre-tool-use.py`、`apps/daemon/src/run-hooks/claude-config.ts`、`apps/daemon/src/run-hooks/codex-config.ts` |
| 10 | **隔离未生效时明说，不静默**：复制受管配置失败 ⇒ 退回用你自己的配置 ⇒ 那条 note 会写明"**本次没有任务隔离拦截**" | 把"以为被保护着"变成不可能的（这是本项目反复在防的那类失败） | —— | `apps/daemon/src/run-hooks/runtime-profile.ts` |
| 11 | **可选执行权限档位 `--sandbox workspace-write`**（macOS `sandbox-exec` / Linux `bwrap`） | 这条进程树**自己**越界写工作目录之外的地方 | 同一用户下的其他进程；一个铁了心的对手。**它不是安全边界（见 §3）** | `apps/daemon/src/cli.ts` 的 `--sandbox` 校验；缺工具时**起 run 报错** |
| 12 | **装技能的出网边界**：只允许 https、只允许 GitHub 的几个主机（`github.com` / `raw.githubusercontent.com` / `api.github.com`），**每一跳跳转都重新校验主机**，并限大小 / 文件数 / 超时 | 把本机服务变成"访问任意地址"的代理 | 那几个主机上被投毒的内容（它拿到什么就装什么） | `packages/skill-source/src/skill-source.ts` 的 `ALLOWED_HOSTS` |
| 13 | **远端下载目录**：只有 daemon 的 `remote` profile 开放；响应带 `no-store`，只接受 GET/OPTIONS。默认只接受回环 HTTP Origin，非回环来源返回 403。局域网开放由 `--allow-lan` 显式开启，并要求内网 HTTP Origin 与私有 IPv4 Host | 修改目录、访问运行接口、其他网页跨源读取 | CORS 不是鉴权；开启 `--allow-lan` 后局域网客户端可以直接读取用户主动放进目录的技能与智能体内容，且链路不加密 | `apps/daemon/src/server.ts`、`apps/daemon/src/remote-directory.ts`、`apps/daemon/src/remote-directory-api.test.ts` |

### 2.1 任务隔离 hook 的放行边界

- **可读写**：本次任务的工作目录，以及受管配置目录下的 `skills/`（技能脚本需要运行）。
- **只读**：受管配置目录下的 `agents/`，以及 `AGENTDECK_PLATFORM_READ_ROOTS` 声明的平台资料根。
- **可执行**：当前 `PATH` 与标准系统工具目录中的可执行文件；不表示这些目录里的普通文件都可读。
- **拒绝**：家目录、父目录/相邻任务目录、工作区外普通文件、受管配置里的密钥/配置，以及解析后逃出边界的软链。

---

## 3. 不是防线：别把这些读成保护

这张表存在的理由：上面那些机制**每一条都容易被误读成"我是安全的"**，而误读的代价是
"把安全感本身变成假的"。凡是在这张表里的，都**只挡意外、不挡对手**。

| 东西 | 它**不是**什么 | 为什么 |
|---|---|---|
| **回环绑定 + `Host` 校验** | **不是鉴权**。daemon **没有 token、没有口令** | 信任模型是"本机这个用户"：任何能连 `127.0.0.1:4517` 的本机进程都能操作全部接口。它不是设计漏洞，是**范围决定**——要鉴权就得先有"谁在用这台机器"的概念 |
| **任务隔离 hook**（`hook_policy.py` + 两个 adapter） | **不是沙箱** | 它只拦 runtime 送入 matcher 的结构化工具；Bash 只按命令文本看，shell 变量拼接、脚本内动态路径等换写法能绕。而且它**依赖受管配置复制成功**——失败时明说"本次没有拦截"，也就是**这一次真的没有** |
| **任务边界那段文本** | **不是防线** | 2026-11 使用者拍板：那段已**从平台强制内容里拔掉**（需要就写在**模版**里，使用者可编辑）。**硬拦截不依赖文本**——这正是为什么拔掉它是安全的 |
| **`--sandbox workspace-write`** | **不是安全边界** | 它不是容器也不是 microVM；同一用户下别的进程照样能碰同一个工作目录；macOS 的 `sandbox-exec` 已被 Apple 标注 deprecated。它挡的是**这条进程树自己**越界 |
| **端口固定（4517 / 4518）** | **不是安全措施**（是可用性决定） | 随机端口会让"重启后地址变了"而地址会被写进书签与配置 |
| **`/health` 不含敏感信息** | **不是鉴权** | 它只是"别让健康检查变成信息泄露" |
| **审计链** | **不证明内容** | 它记的是"跑过什么、用了哪个 CLI 版本与 argv、用了哪个**标识与来源**的 skill"——**不记 skill 内容指纹**，所以不能证明那份 skill 里当时写了什么 |

---

## 4. 风险披露：用之前要知道的事

**权限与爆炸半径**

- run **以你启动 daemon 的 OS 用户权限**执行：读写你能碰到的任何文件、能跑你能跑的任何命令。
- **CLI 权限模式不弹确认**（无人值守所必需）。所以 agent 不会问你"要不要删这个目录"。
- **不做凭据代理**：agent 能读到 `~/.ssh`、`~/.aws`、`git` 配置里的东西，也能用你在
  `gh` / `git` 里的登录态去推送。这是"当作你自己"的直接后果。

**数据流向**（三处边界，各自不同）

1. **agent 的模型调用**：你交给它的内容会离开本机。"**代码不出本机**"这条只对**工作目录**成立
   ——agent 读到的、写进回复的内容，**会回到远端模型**。
2. **daemon 自己**：只在从 GitHub 安装技能或下载模型/清单时出网；下载边界见
   `packages/skill-source/src/skill-source.ts`。它**不向账号、统计或同步服务上报数据**。
3. **`remote` 频道**：它不主动出网，只在 4518 上用标准 UI 和下载接口提供内容。下载包只含
   已安装技能与用户智能体；不包含会话、记忆、环境变量、工作目录、密钥或 runtime/model 配置。
   SKILL 文件与智能体指令会按原文导出，平台**不做密钥扫描**，所以用户自己写进正文的秘密仍会
   随之导出；启动前应检查内容。

**下载包的信任边界**

| 对象 | 权威性 | 能怎么用 |
|---|---|---|
| **本机 daemon 的存储与审计** | ✅ 权威 | 运行、审计与恢复的依据 |
| **`remote` 下载包** | **传输内容，不是可信代码** | 安装端会重验包内路径、文件数、大小与结构，但不会证明脚本或指令安全 |

下载目录提供的是用户主动选择的可搬运内容。技能中的脚本可执行文件、智能体指令和 subagent
定义会改变安装后智能体的行为；接收方应只从自己信任的 AgentDeck 实例下载。

**一旦把整个 daemon 暴露到回环之外，这些就是远程代码执行**

`POST /api/runs`（接受任意 `workDir` 并 spawn 子进程）在回环上是"本机进程本来就能做的事"，
一旦经**隧道 / 内网穿透 / 反向代理**暴露出去，它就是**任意代码执行**。要对外暴露，先加 token
与单次预算上限——那是另一次决定。

`remote` 频道的 `--allow-lan` 只开放 `/api/remote-directory` 的只读请求，其他接口仍是
403，局域网客户端伪造回环 `Host` 也不能绕过。它是局域网共享目录的窄入口，不是公开
整个 daemon 的开关。操作步骤见[部署手册](./deployment.md#32-局域网只读共享)。

**同源之后的残余风险（如实写）**

页面与接口同源，于是"任意网页打本地接口"这条路关了。但**反过来的那条关不掉**：
任何能在**本机这个源**上执行脚本的东西（浏览器扩展、被注入的脚本、本机的恶意程序）
都能驱动 daemon。daemon 侧**无法防御**——那属于"本机已被攻陷"的范畴。

---

## 5. 加新功能时怎么判

**三个问题**（按顺序问，任一答不上就别写"安全"两个字）：

1. **这条数据从哪来、到哪去？** 只在本机 / 用户触发的直接下载 / 暴露给另一个本机页面——三选一，后两条要能说清
   主机白名单与大小上限。
2. **这个入口能不能从回环以外够到？能不能被 agent 自己调（MCP / CLI）？**
   回环内 = 与"本机进程本来就能做"同一档；**进了 MCP 或 CLI** = agent 会自己调，权限边界换了，
   要单独审（这正是 `POST /api/runs` **只不给** CLI / MCP 的理由）。
3. **我加的这东西挡的是「意外」还是「对手」？** 只挡意外的话，**必须在文档里写"不是安全边界"**
   ——不写就会被下一个人当成边界来依赖。

**四条硬纪律**（已经咬过一次的那种）：

| 纪律 | 为什么 |
|---|---|
| 工作目录文件的 CSP **绝不加** `allow-same-origin` | 加上等于把"agent 写的 html 能读 run 日志"这条路接回去。判据钉在字面量层面 |
| 沙箱**缺工具时必须报错**，不许静默退回无沙箱 | 静默降级会让你在"以为自己被保护着"的情况下裸奔 |
| **凭证不交给第三方加速器**（`--github-proxy`） | 它自己能带凭证，不需要你的 |
| **不新增"提交任意 run"的入口**（CLI / MCP / 页面都不给） | 那接受任意 `workDir` 并 spawn 子进程 = 现成的代码执行入口 |

---

## 6. 已知未做 / 已知开口（不是待办，是范围）

- **不做文件系统沙箱、容器 / microVM、凭据代理**（NG7，明确的范围决定）。更彻底的隔离请用
  **专用 Unix 用户 → 容器 → 独立 VM**——三种都不在本项目范围内。
- **daemon 无鉴权**：本机信任模型（§3 第一行）。
- **任务隔离 hook 仍不是沙箱**：Claude 与 Codex 都依赖可识别的结构化路径和 Bash 文本检查，不能替代 OS 级隔离。
- **审计不记 skill 内容指纹**：只能确认"用了哪个标识与来源的 skill"，**不能证明其内容**。
- **`remote` 下载目录无账号或 token**：它沿用本机信任模型；回环 Origin 检查只限制浏览器跨源，
  不挡本机进程。目录只应在需要取包的机器上启动，并在用完后停止。
- **下载包不做秘密扫描**：用户写入 SKILL.md、指令或支持文件的内容会按原文导出。

---

## 7. 去哪读更多

| 想知道 | 去哪 |
|---|---|
| 为什么这么设计、威胁模型、"把 daemon 当作你自己"意味着什么 | 根 [`README.md`](../../README.md) 的「安全边界」与「你的数据去了哪里」 |
| 同源架构、取消掉的五条措施、远端侧与信任边界（**2026-09 写的**：其中"报告 / 判决 / 动作白名单"随 D122–D129 退场，现状以本文为准） | [`../design/design.md`](../design/design.md) §14 |
| `--sandbox` 怎么开、缺工具时什么样、端口与目录 | [`deployment.md`](./deployment.md) |
| Windows 上的那几条平台差异（`.cmd` 垫片、BOM、代码页） | [`windows-compat.md`](./windows-compat.md) |
| 界面上的安全相关硬规则（Markdown 转义、CSP、属性转义） | [`../design/ui-style.md`](../design/ui-style.md)、根 `CLAUDE.md` 的硬约束 8 |

---

## 8. 代码索引与判据

| 防线 | 代码 | 判据 |
|---|---|---|
| 只绑回环 / Host 白名单 | `apps/daemon/src/server.ts`（`startDaemon` / `isAllowedHost`） | `apps/daemon/src/daemon.test.ts`；`tests/doc-security.test.ts`（`isAllowedHost` 只认回环） |
| 工作目录文件 CSP | `apps/daemon/src/workdir-files.ts`（`WORK_FILE_HEADERS`） | `apps/daemon/src/e2e.test.ts`（响应上断言）；`tests/doc-security.test.ts`（**字面量层面**不许有 `allow-same-origin`） |
| Markdown 先转义 | `apps/web/src/lib/markdown.ts` | `apps/web/src/lib/markdown.test.ts` |
| FileViewer 读取 / scope 写入边界 | `apps/daemon/src/workdir-files.ts`（`resolveReadablePath` / `inspectWorkFile.canWrite`）、`apps/daemon/src/fs-scope.ts`（`resolveScopeWritePath`） | `apps/daemon/src/workdir-files.test.ts`、`apps/daemon/src/fs-scope-file.test.ts`、`tests/file-open-routing.test.ts` |
| argv 脱敏 | `packages/domain/src/audit/record.ts`（`redactArgv`） | `packages/domain/src/audit/*.test.ts` |
| 任务隔离 hook | `apps/daemon/src/run-hooks/{hook_policy.py,pre-tool-use.py,codex-pre-tool-use.py,claude-config.ts,codex-config.ts,runtime-profile.ts}` | `apps/daemon/src/run-hooks/*.test.ts` |
| 允许/不允许的出网主机 | `packages/skill-source/src/skill-source.ts`（`ALLOWED_HOSTS`） | `packages/skill-source/src/*.test.ts` |
| CLI / MCP 不开放执行入口 | `apps/cli/src/commands.ts`、`apps/mcp/src/server.ts` | `apps/cli/src/cli.test.ts`、`apps/mcp/src/server.test.ts` |
| `remote` 下载目录与 403 | `apps/daemon/src/server.ts`、`apps/daemon/src/remote-directory.ts` | `apps/daemon/src/remote-directory-api.test.ts`、`apps/daemon/src/remote-directory.test.ts` |
| 这份文档本身 | — | `tests/doc-security.test.ts`：路径都在、CSP 字面量、"如实披露"那三句不能少 |

**哪些没被机器钉住**（诚实清单）：本文的**风险披露口径**是判断，不是判据；"§3 那七条不是防线"
里的**为什么**也是判断。机器能钉的是：文档点到的文件真的存在、CSP 字面量里没有
`allow-same-origin`、`isAllowedHost` 只认回环、以及三句"必须如实说"的话还在（
**不做沙箱隔离 / 把 daemon 当作你自己 / 沙箱不是安全边界**）——防的是"哪天有人把这几个
不舒服的句子悄悄删掉"。
