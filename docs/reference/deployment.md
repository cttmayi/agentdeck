# 运行与运维参考（部署）

> 面向"把 agentdeck 跑起来、让它常驻、出事时知道去哪看"的人。
> 一句话：**一个 daemon 托管页面与接口；remote 目录是同一 daemon 的独立频道，mcp 是可选的客户端服务**，端口固定、
> 目录固定、失败大声说。
>
> 状态（2026-11）：参数表与端口由 `tests/doc-deployment.test.ts` 对着 `apps/daemon/src/cli.ts`
> 的 `CLI_OPTIONS` 逐项比对；目录与磁盘形状的权威是
> [`../design/storage-layout.md`](../design/storage-layout.md)（本文只讲"运维时怎么对待它们"）。

---

## 1. 前置条件

| 要什么 | 为什么 | 出处 |
|---|---|---|
| **Node ≥ 22.6**（推荐 24） | 后端**没有构建步骤**——`.ts` 直接交给 node 跑，靠的是类型擦除（22.6 才有，22.18 起默认；23.x 线要 23.6）。22.6–22.17 / 23.0–23.5 由 `scripts/node-entry.mjs` 自动补 `--experimental-strip-types` 重跑 | 根 [`README.md`](../../README.md) 的「安装」 |
| **pnpm** | 仓库是 pnpm workspaces | 同上 |
| **`pnpm run build:web` 跑过一次** | 界面是**构建产物、不进版本库**。没构建时 daemon 起得来但页面是空白，它会在日志里明说 | 同上 |
| 至少一个 agent CLI（`claude` / `codex`） | run 就是"起一个 CLI、喂第一句话" | [`../runtime/runtime-framework.md`](../runtime/runtime-framework.md) |
| 平台 | macOS / Linux 是第一公民；Windows 由 CI 的 `windows:smoke` 在真 Windows 上覆盖目录列举、真实目录监听与 Explorer 命令约束 | [`windows-compat.md`](./windows-compat.md) |

`pnpm run probe:core`（PR / 发布门禁里的稳定核心界面冒烟）与完整的 `probe:layout`
另需**真 Chrome**——它们是开发与 CI 工具，不是部署依赖。完整探针由
`.github/workflows/probes.yml` 每天定时运行，用于暴露历史夹具与界面漂移，不阻塞发布。

---

## 2. 两个频道、两个端口

| 进程 | 起法 | 端口 | 是什么 |
|---|---|---|---|
| **daemon**（必起） | `pnpm run daemon` | **4517**（固定） | 唯一持有权威数据的那一个：它托管页面（同源）+ 接口 + SSE，并 spawn agent CLI |
| remote 目录（可选） | `pnpm run remote` | **4518**（固定） | 同一个 daemon 的 `remote` profile：数据、工作区、技能与设置独立；复用标准界面，向另一台实例提供已安装技能与用户智能体下载 |
| cli / mcp（可选） | `pnpm run cli …` / `pnpm run mcp` | 无（客户端） | daemon 的 HTTP 客户端，不共享生命周期；权限边界与页面一致 |

- **端口是固定的，被占用时大声失败**（`EADDRINUSE` ⇒ 明说"可用 `--port` 指定别的端口"）。
  **不自动换端口**：随机端口意味着"重启后地址变了"，而地址会被写进书签与配置里。
- 页面与接口**同源**（都由 daemon 在回环地址上托管），所以不存在跨源那个坑。
- daemon 停止方式：**Ctrl-C**。

---

## 3. daemon 的参数表

`agentdeck [daemon start] [选项]`——`daemon start` 是可写可不写的（省略等同）。

| 旗标 | 缺省 | 干什么 / 注意 |
|---|---|---|
| `-p`, `--port <端口>` | `4517` | 本地端口。被占用时**报错而不是换端口**。`pnpm run daemon -- --port …` 里的 `--` 会被 pnpm 传进来，**必须去掉**（程序会直接报错） |
| `--data-dir <路径>` | `~/.agentdeck/data` | 数据目录（**唯一的根**：锁、db、logs、agents…）。`--work-root` 等缺省值都跟着它确定 |
| `--profile <名字>` | `default` | **频道**（D540）：一处推出数据目录 / 工作区 / 技能根 / 提炼根 / 语音根 / 端口，`default` 的落点与上面几行的缺省值逐字相同。`remote` ⇒ 端口 **4518** + `~/.agentdeck/remote/**` + `~/agentdeck-workspace-remote`；`dev` ⇒ 端口 **4519** + `~/.agentdeck/dev/**` + `~/agentdeck-workspace-dev`；自造名字的端口由名字算**稳定**值（4520–4619）。它是**旗标级**的（压过 `settings.json` 里的同名项）。数据目录里会写 `channel.json`：频道不符时**自动派生拒绝启动**、显式 `--data-dir` 只警告；库比当前版本新也警告（迁移不可逆） |
| `--allow-lan` | 关 | 只允许配合 `--profile remote` 使用。它让 4518 监听 `0.0.0.0`，但只把 `/api/remote-directory` 的 GET/OPTIONS 开放给局域网；其他接口仍只接受服务器回环访问。另一台机器的 4517 可在设置里填 `http://<服务器局域网 IP>:4518` |
| `--no-open` | 默认会打开浏览器 | 启动后不自动打开浏览器 |
| `--serve-only` | — | 只起服务、不打开浏览器（等价于 `--no-open`） |
| `--sandbox <unrestricted\|workspace-write>` | `unrestricted` | `unrestricted` 以 daemon 用户的完整权限执行；`workspace-write` 只允许写工作目录、系统临时目录与 CLI 状态目录。后者**只在 macOS/Linux 可用**，且**不是安全边界**——它挡误操作，不挡对手。缺工具（`sandbox-exec` / `bwrap`）时**起 run 报错**，不静默退回无限制执行。写法错 ⇒ 启动即报错；兼容旧值 `none` / `workdir-write` |
| `--verify-runtime <key\|all>` | — | **只探测并报告** CLI 的版本验证状态，不起服务。它不会替你宣称"已验证" |
| `--doctor <key>` | — | 这台机器上这个 runtime 到底能不能通（目前只有 `codex`）：环境与代码页、可执行文件与起法、CLI 版本输出的**原始字节**（UTF-8 / GBK 两种读法）、`~/.codex` 配置编码、真跑一遍复制逻辑、再起一次 `codex app-server` 握手。**只读、免费** |
| `--backup <路径>` | — | 离线把整个数据目录打成带清单与逐文件 SHA-256 的 `.tar.gz`，不起服务；排除 `lock` 与 `tmp/`。工作区、外部技能根和语音目录另行备份 |
| `--restore <路径>` | — | 先校验备份清单、文件大小和 SHA-256，再替换数据目录；要求 daemon 已停止。原数据目录会移走保留，便于手动回退 |
| `--executable <路径>` | — | 覆盖 CLI 可执行文件路径。**探测与执行共用同一个值**（否则"探测的是 A、跑的是 B"） |
| `--runtime-key <key>` | `claude` | 用哪个 runtime 起服务 |
| `--work-root <路径>` | `~/agentdeck-workspace` | 任务工作目录的根。**可见**是刻意的：产物要用 Finder 打开、要 `cd` 进去；藏在数据目录里等于找不到 |
| `--skills-root <路径>` | `~/.agentdeck/skills` | 技能正文与支持文件的落点（真文件、**改文件就生效**） |
| `--skills-mine-root <路径>` | `~/.agentdeck/skills-mine` | 你**提炼**的技能。与安装根物理分离，且这个根是 git 仓库（平台自动 commit，可回退） |
| `--asr-root <路径>` | `~/.agentdeck/asr` | 语音（离线口述）的落点：词表 / 设置 / 模型 |
| `--asr-model-base <URL>` | 官方 GitHub release（启用 `--github-proxy` 后代理优先、官方兜底） | 语音模型的上游基址。**给了就只用它、不回落**（内网镜像 / 离线包用这个） |
| `--keep-interrupted-workflows` | 关 | **夹具专用**：启动时不对账上个进程留下的编排运行（默认照 D415 一律标成 `failed` 并写清理由）。布局探针要用它——它先落一条「等人确认」的夹具再重启 daemon，对账会抢先把夹具标失败 |
| `--github-proxy [地址]` | 直连 | 从 GitHub 装 skill、取清单、下载语音模型时走加速器。**第三方**：能看也能改转发内容 ⇒ 默认不用；凭证**不交给它**。裸写 = `https://gh-proxy.org`；`--github-proxy off` = 这次直连。写法错 ⇒ 启动即报错 |
| `--settings <路径>` | `~/.agentdeck/settings.json` | 这台机器的**设置文件**（见 §3.1）。探针/测试指到临时目录 |
| `--skills-catalog <url\|path>` | 本仓库 GitHub 上的 `data/catalog/skills.json` | 换一份「本地安装清单」（技能页「从本地清单安装」读的那份 JSON）；给本地路径则不联网 |
| `--skill-scan-dirs <id=路径,...>` | `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` | **夹具专用**：技能页「本机目录里的技能」扫哪几个目录（`claude=/tmp/a,codex=/tmp/b`）。探针靠它把这一段指到 `.cache/layout-probe/` 的夹具——否则判据会依赖跑探针那台机器上恰好装了什么。真实使用永远不带 |
| `--allow-builtin-edits` | 不带 | **夹具专用**：允许改内置 agent（真实使用永远不带） |
| `--debug` | 不带 | **调试视图**：界面上显示短 id（每个聊天/任务/技能/编排定义/定时任务/智能体那一格 `#XXXXXXXX`，点一下复制完整 id，D289）。默认**不显示**——那一格只为「跟你说一个东西」存在；要它就用这个旗标起 daemon（`/api/identity` 的 `debug` 是界面唯一的来源）。⚠️ 隐藏时**整格不渲染**，所以开着它的界面与默认界面在「副信息那一行有几个东西」上是**不一样**的（探针量的是带 `--debug` 的那一种） |
| `-h`, `--help` | — | 显示帮助 |

**环境变量基本不参与 daemon 的配置**（唯一两个例外：`AGENTDECK_GITHUB_TOKEN`，以及同步工具那份
清单的 GitHub 代理）。守护进程的配置写在命令行上或下面的设置文件里，不靠 shell 里恰好 export
了什么——`--github-proxy` 的注释把这条写死了。

### 3.1 设置文件 `~/.agentdeck/settings.json`

> ★★ D462（使用者："本应用有没有 Settings 文件，我想把源配置到这个文件"）。

**只放"这台机器的源与路径"**——七项，都是原来只能从命令行给、界面里没有入口的：

```json
{
  "skillsCatalogUrl": "https://raw.githubusercontent.com/cttmayi/agentdeck/main/data/catalog/skills.json",
  "githubToken": "ghp_…",
  "asrModelBase": "https://…",
  "dataDir": "~/.agentdeck/data",
  "workRoot": "~/agentdeck-workspace",
  "skillsRoot": "~/.agentdeck/skills",
  "skillsMineRoot": "~/.agentdeck/skills-mine"
}
```

| 键 | 等价旗标 | 环境变量 |
|---|---|---|
| `skillsCatalogUrl` | `--skills-catalog` | — |
| `githubToken` | （**没有旗标**：token 不该进 shell 历史与 `ps`） | `AGENTDECK_GITHUB_TOKEN`（**优先于文件**） |
| `asrModelBase` | `--asr-model-base` | — |
| `dataDir` / `workRoot` / `skillsRoot` / `skillsMineRoot` | 同名旗标 | — |

**优先级只有一处**（`apps/daemon/src/cli.ts`）：**旗标 > 环境变量 > 这个文件 > 内置默认**。

三条读法：

- 文件**不存在** ⇒ 一切走默认（常态，大多数人不写它）；
- JSON 坏 / 类型不对 ⇒ **启动失败**并说清哪个键——"我配了没生效"比"起不来"难查；
- 出现**不认识的键** ⇒ 启动时**警告**（列出可用的键）但不拦——拼错要看得见，但不必失败。

**不进这个文件的**：所有界面偏好（主题 / 语言 / 面板宽度，在浏览器 `localStorage`）、
按工作区不同的东西（默认 runtime、本机技能目录、模板、`platformSlots`，在
`workspaces.json` 且已有界面入口）、`--github-proxy`（设置页有入口，两处都能改就会有两处判据）、
以及夹具专用旗标（`--skill-scan-dirs` / `--allow-builtin-edits` / `--keep-interrupted-workflows`）。

`remote` 不是独立程序，也没有另一套 CLI 参数。`pnpm run remote` 等价于
`--profile remote`，使用上面的同一张 daemon 参数表；端口缺省为 **4518**，且数据、
工作区、技能和设置目录都与 `default` 分开。

### 3.2 局域网只读共享

4518 默认只监听服务器回环地址。另一台机器上的 4517 要直接取共享资源时，在服务器
停止旧进程后运行：

```bash
pnpm run remote --allow-lan --no-open
```

使用已安装版本时，运行同等的命令：

```bash
agentdeck --profile remote --allow-lan --no-open
```

安装版没有 `remote` 子命令。上面的命令要求安装包包含 `--allow-lan`。

- 服务器本机浏览器仍打开 `http://127.0.0.1:4518`，看到完整界面。
- 在远端 4517 的设置中把「远端地址」设为 `http://<服务器局域网 IPv4>:4518`。
- 4517 使用这个地址请求 `/api/remote-directory`，不会打开 4518 的页面。远端浏览器
  直接打开根地址得到 **403** 是预期行为。

`--allow-lan` 只开放 `/api/remote-directory` 的只读 GET/OPTIONS。服务端按真实 TCP
来源地址拒绝其他路径，局域网客户端伪造回环 `Host` 也不能调用 `/api/identity`、
`/api/runs` 等接口。服务器本机的回环访问不受这条限制影响。

这个入口没有登录和加密，局域网内能访问服务器的设备都可以读取共享内容。技能脚本、
智能体指令会原样提供，不要在其中写入密钥。它不开放服务器页面或任务接口。

从远端 4517 验证：

```bash
curl http://<服务器局域网 IPv4>:4518/api/remote-directory
```

连不上时按顺序检查：

1. 在服务器运行 `lsof -nP -iTCP:4518 -sTCP:LISTEN`，看到 `*:4518` 才表示
   `--allow-lan` 生效；看到 `127.0.0.1:4518` 表示仍在跑旧的默认启动方式。
2. 两台机器位于可互通的同一局域网。
3. macOS 开启防火墙时，允许实际运行 daemon 的 Node 解释器接收传入连接。可以在服务器
   用 `node -p "process.execPath"` 查出路径；否则防火墙会在 TCP 已连接后丢弃请求，
   表现成访问局域网 IP 一直转圈。

完整参数见本节参数表，安全边界见 [`security.md`](./security.md)。

---

## 4. 五个目录：删了会怎样

权威形状见 [`../design/storage-layout.md`](../design/storage-layout.md)；这张表只回答运维问题。

| 目录 | 缺省 | 删了会怎样 |
|---|---|---|
| **数据目录** | `~/.agentdeck/data` | **会丢东西**：`db/`（任务 / run / 对话 / 技能索引、blobs）在这里，`agents/<名字>/` 也在这里。`logs/` 与 `lock` 可随时删 |
| 工作目录根 | `~/agentdeck-workspace` | agent 的产出。删了不影响平台运行，但那次的产出没了 |
| 技能正文 | `~/.agentdeck/skills` | 装来的技能。删了技能就没了（索引在 `db/` 里会指向不存在的目录） |
| 提炼技能 | `~/.agentdeck/skills-mine` | 你提炼的技能（git 仓库）。**别整个删**——想回退用 `git` |
| 语音 | `~/.agentdeck/asr` | 词表 / 设置 / **两个模型包（约 258 MiB）**。删了要重下模型 |

数据目录里**按"删了会不会降级"分了层**（D281）：`db/` 是真数据，`logs/` 只为排查
（`logs/daemon/daemon-YYYY-MM-DD.log` 按天切、留 7 天，run 的消息流与审计在
`logs/workspaces/<ws>/`）。**`lock` 是单进程锁**（`{pid, startedAt}`）。
数据目录与工作目录的层次别混：`--data-dir` 一给出，其余缺省位置都跟着它确定。

---

## 5. 启动自检与"起不来时读哪一句"

- 启动时会做一次**环境预检**（`apps/daemon/src/environment.ts` 的 `checkEnvironment`）：主要看
  每个**可用 runtime 的状态目录**能不能写。不能写 ⇒ 报一条 `error`，并说清"怎么办"
  ——因为那种失败在运行中会表现成 `EPERM`，看起来像"工作目录没建成功"，**而工作目录其实是好的**。
  界面顶栏也显示预检结果（`全部通过` 或问题条数）。
- **端口被占用**：`EADDRINUSE` ⇒ 一行明说端口号并提示用 `--port`。**不会静默换端口。**
- **锁被占**：另一个 daemon 正在用同一个数据目录 ⇒ 起不来。要并行跑两份就各用各的 `--data-dir`。
- **`--` 出现在参数里** ⇒ 直接报错。这一条不是洁癖：`--data-dir` 被悄悄忽略会让 daemon
  **写到别的目录**去；`--sandbox workspace-write` 被悄悄忽略会让**沙箱根本没开**而你以为被保护着
  ——"把安全感本身变成假的"是本项目反复在防的那类失败。
- 起不来的第一现场是 **stderr**，然后是 `logs/daemon/daemon-YYYY-MM-DD.log`。

---

## 6. 让它常驻

daemon 是**前台进程**（Ctrl-C 停止），没有内置 daemonize。要常驻就交给系统：

**systemd（Linux，用户级）**

```ini
# ~/.config/systemd/user/agentdeck.service
[Unit]
Description=AgentDeck daemon
After=default.target

[Service]
Type=simple
WorkingDirectory=/path/to/agentdeck
ExecStart=/path/to/node scripts/node-entry.mjs apps/daemon/src/cli.ts --serve-only
Restart=on-failure
Environment=HOME=/home/you

[Install]
WantedBy=default.target
```

**launchd（macOS）**

```xml
<!-- ~/Library/LaunchAgents/dev.agentdeck.daemon.plist -->
<dict>
  <key>Label</key><string>dev.agentdeck.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>/path/to/node</string>
    <string>scripts/node-entry.mjs</string>
    <string>apps/daemon/src/cli.ts</string>
    <string>--serve-only</string>
  </array>
  <key>WorkingDirectory</key><string>/path/to/agentdeck</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
```

两条都要注意同一件事：**`HOME` 必须是"你想让它用的那个用户的家目录"**。缺省路径
（`~/.agentdeck`、`~/agentdeck-workspace`、`~/.codex` 之类的 runtime 状态目录）全是相对 `HOME`
算出来的；服务账户和交互账户不是同一个时，你会得到一套"看起来全新的空数据"。
另一种办法是**显式给全**：`--data-dir` / `--work-root` / `--skills-root` 都写上。

⚠️ 跑成服务之后**不要开浏览器**（`--serve-only`），也别把 `probe:layout` 之类的开发命令
塞进常驻单元。

**macOS 长时间任务保护**

在 macOS 上，daemon 会为真正执行任务的 Codex、Claude 或 Generic CLI 自动开启两项保护，
不需要额外开关，也不需要管理员权限：

- `caffeinate -i -w <CLI PID>` 只在任务 CLI 存活期间阻止空闲系统睡眠，不点亮显示器，
  CLI 退出后自动结束；
- `taskpolicy -t 3 -l 3 -p <CLI PID>` 把任务进程固定在系统默认的用户任务档位，
  避免它因 daemon 处于后台而落入较低的后台调度档位。

保护只绑定任务 CLI 的 PID。浏览器、daemon 本身，以及 `--version`、doctor、技能扫描等
辅助进程都不会触发保护；多个并发任务各自绑定自己的 PID，最后一个任务退出后系统恢复
正常睡眠。AgentDeck 不修改 `pmset`，也不会长期让 Mac 保持唤醒。

---

## 7. 升级、备份、迁移

**升级安装版**：在应用里的「关于 → 应用更新」检查并安装 GitHub Release 发布的版本。下载遵循
daemon 启动时的 `--github-proxy`；安装前要求当前没有运行中的任务。助手会先校验版本、大小和
SHA-256，再原子替换程序目录，保留 `node_modules`、数据、工作区与技能目录，并重启当前频道。
新版没有在就绪前启动成功时，会恢复旧文件并重新启动旧 daemon。源码运行模式不提供应用内升级。
离线机器可以在同一位置输入本地 `agentdeck-<版本>.tgz` 的绝对路径，或继续使用
`pnpm run install:app` 从源码 tag 构建安装。命令行直接安装已发布版本也可以：

```bash
npm install -g https://github.com/cttmayi/agentdeck/releases/latest/download/agentdeck.tgz
```

固定地址 `agentdeck.tgz` 与对应版本的 `agentdeck-<版本>.tgz` 内容相同，始终指向最新正式版。
需要锁定版本时，从该 Release 直接下载带版本号的安装包。源码仓库内还可以：

```bash
pnpm run install:release                    # 最新正式版
pnpm run install:release --version 0.7.8    # 指定版本（包括预发布版）
pnpm run install:release --dry-run          # 只读清单，不下载、不安装
pnpm run install:release --github-proxy     # 下载走 GitHub 加速器
```

`install:release` 不要求本机有 git，也不会在本地构建；它先用内置公钥验证 `latest.json.sig`
对 `latest.json` 原始字节的 Ed25519 签名，通过后才解析清单，再按清单校验安装包大小和
SHA-256，最后交给 `npm i -g`。缺少签名、签名不匹配或使用未内置的 keyId 都直接拒绝。应用内
更新走同一条信任链。如果要求从某个 git tag 的源码现场构建，继续用
`pnpm run install:app --tag <版本>`。

**发布与清理**：`pnpm run release <patch|minor|major|x.y.z>` 会验证、改版本、提交并打本地
tag，但不会 push；只有把 `vX.Y.Z` tag 推到 GitHub 才触发 `.github/workflows/release.yml`。
发布工作流先通过可复用的 `check.yml` 稳定门禁：Ubuntu/Windows × Node 22.17/24 的
lint、类型检查与全量测试，加上 Ubuntu 真 Chrome 的 `probe:core` 与 Windows 真 OS 的
`windows:smoke`。完整历史探针由 `probes.yml` 每天定时运行，不作为发布硬门禁。门禁通过后
才构建安装包，并在临时前缀里执行一次真实 npm 安装、`agentdeck --help`、daemon `/health`
与静态界面冒烟；任何一步失败都不会创建或发布 Release。发布后工作流会
保留最近 10 个正式版与 3 个预发布版，自动删除更旧的 Release 和对应 tag；GitHub 当前
latest、草稿和非版本 tag 不删除。手动查看或清理用：

发布流程使用直连 GitHub，不启用代理。Release 管理 API 与工作流中的 `gh release`
遇到临时断线、超时或 HTTP 408/429/5xx 时会自动重试，默认最多尝试 5 次，按
2/4/8/16 秒退避；认证/权限错误、版本不一致和资产校验失败不重试。

```bash
pnpm run releases list                 # 查看版本、保留与待删状态
pnpm run releases prune                # 预览删除计划，不执行
GH_TOKEN=... pnpm run releases prune --apply
```

发布清单由工作流环境里的 `AGENTDECK_RELEASE_SIGNING_KEY` 签名。维护者在 GitHub 仓库的
`Settings → Secrets and variables → Actions` 配置同名 secret，内容为 Ed25519 PKCS#8 私钥；
私钥不能进入仓库、构建产物或发布资产。签名公钥和 keyId 内置在 daemon 与命令行安装器里，
轮换时必须先发布包含新公钥的客户端。`latest.json.sig` 覆盖 `latest.json` 的原始字节，清单
再覆盖安装包的 SHA-256 与大小，因此第三方镜像无法替换清单或安装包。

**升级开发版**（代码更新）：

```bash
pnpm install          # 依赖变了就得跑
pnpm run build:web    # 界面是构建产物；不跑就会拿到旧界面（daemon 也会提示）
# 重启 daemon
```

数据目录不需要你手动迁移：**存储层自己带迁移账本**（`data/migrations.json`，一次性迁移跑过就记账），
daemon 启动时对账。别在升级中途手工改 `db/` 里的文件。

**完整数据备份**：安装版的「关于 → 存储与目录」可以直接下载数据目录备份。命令行等价写法：

```bash
agentdeck --backup ~/agentdeck-data-$(date +%F).tar.gz
```

备份包含数据目录里的 `db/`、`agents/`、`triggers/`、`workflows/`、`workflow-runs/`、`meta.json`
等运行数据，排除单进程锁 `lock` 和临时目录 `tmp/`。归档带清单及逐文件 SHA-256，下载后仍应把
备份文件放到受控位置；它没有加密。工作目录与技能根、提炼技能根是**另外三处**，要备份就一起
备份（提炼技能根本身是 git 仓库，`git push` 也是一条路）。

**恢复**：先停止 daemon，再运行：

```bash
agentdeck --restore ~/agentdeck-data-2026-12-25.tar.gz
```

恢复会先完整校验归档，拒绝路径穿越、链接、重复文件和清单外文件；校验失败不碰当前数据。
校验通过后，原数据目录移到同级的 `*.pre-restore-*` 保留，再把备份恢复到位。确认新数据可用后，
再由使用者手动删除旧目录。

**换机器 / 搬盘**：把数据目录搬过去，用 `--data-dir` 指到新位置即可（`--work-root` 同理）。
⚠️ **不要直接把旧机器的 `lock` 拷到"正在运行"的新机器上**——它是单进程锁。

---

## 8. 安全边界（不在这里重复）

**不做沙箱隔离（NG7）是明确的范围决定，不是待办**。完整的边界、威胁模型与"哪些不是防线"
写在两处，改动前读它们：

- 根 [`README.md`](../../README.md) 的「安全边界」；
- [`../design/design.md`](../design/design.md) §14。

运维上只记三条：daemon 默认只监听回环地址，`remote --allow-lan` 只开放只读共享目录；
**页面与接口同源**（所以没有"跨源放宽"这种东西）；
`--sandbox workspace-write` 是**缓解**、不是边界；默认的 `unrestricted` 不启用这层缓解。

---

## 9. 常见故障速查

| 现象 | 先看哪 | 常见原因 |
|---|---|---|
| 页面空白 / 一直转 | `pnpm run build:web` 是否跑过 | 界面是构建产物，不进版本库 |
| `ERR_UNKNOWN_FILE_EXTENSION ".ts"` | `node -v` | Node < 22.6；22.6–22.17 请走 `pnpm run <命令>`（守卫会补旗标） |
| "端口 4517 已被占用" | 另一个 daemon / 别的程序 | 固定端口是设计；换 `--port` 或关掉占用的那个 |
| 启动就退出、说锁被占 | `--data-dir` 是否和另一个 daemon 相同 | 单进程锁；并行跑请分开数据目录 |
| 预检报"状态目录不可写" | `~/.claude` / `~/.codex` 之类 | 服务账户换过、或容器里家目录只读；放开那个目录，或换可写家目录的账户 |
| run 一起就失败、日志里说"没有拦截/没有沙箱" | `--sandbox` 与工具 | `sandbox-exec` / `bwrap` 缺失时**明确报错**，不静默退回 |
| Windows 上 CLI 起不来 | [`windows-compat.md`](./windows-compat.md) 的「现在的状态」 | `.cmd` 垫片、BOM、代码页；`--doctor codex` 会打印原始字节 |
| `--` 之后的选项"没生效" | 程序会直接报错 | 去掉 `--`（pnpm 会把它原样传进来） |

---

## 10. 代码索引

| 想改 | 去哪 |
|---|---|
| daemon 的参数面 / 缺省值 / 帮助文本 | `apps/daemon/src/cli.ts`（`CLI_OPTIONS` / `parseCliArgs` / `HELP` / `DEFAULT_PORT`） |
| `remote` 频道的目录、端口与设置路径 | `apps/daemon/src/profile.ts`（`profilePaths` / `profilePort`） |
| 启动自检（哪些路径要可写） | `apps/daemon/src/environment.ts`（`checkEnvironment`） |
| daemon 日志（按天切、留几天、写入串行） | `apps/daemon/src/daemon-log.ts` |
| 缺省目录（工作 / 技能 / 提炼 / 语音） | `apps/daemon/src/workdir.ts`（`defaultWorkRoot` / `defaultSkillsRoot` / `defaultSkillsMineRoot` / `defaultAsrRoot`）+ 核心层兜底 `fallback*` |
| 端口占用与监听 | `apps/daemon/src/server.ts` 的 `startDaemon`（`EADDRINUSE` 那段） |
| 磁盘形状（哪个目录放什么、能不能直接改） | [`../design/storage-layout.md`](../design/storage-layout.md) |
| 判据 | `apps/daemon/src/cli.test.ts`、`tests/doc-deployment.test.ts`（本文的参数表与端口对着代码） |
