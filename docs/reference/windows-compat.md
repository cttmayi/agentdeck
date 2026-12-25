# Windows 兼容性：现状、缺口与修法（2026-10 审计；2026-12 状态更新）

> 👤 **给开发者看的一份平台审计**。使用者的安装说明在仓库根 [`../../README.md`](../../README.md)。
> 这份文件回答一件事：**在 Windows 上这个项目能不能跑、跑起来会缺什么、要改哪里。**
>
> ⚠️ **口径**：正文保留了 2026-10 首次审计时的 `[量到]` / `[判断]` 标记，用来看每条结论当时怎么得来。
> **当前验证状态**看下面「现在的状态」与「当前验证入口」：仓库已经有 `windows-latest` 的持续集成，
> Node 22 / 24 矩阵跑完整 `pnpm run check`，另有 `windows:smoke` 在真 Windows runner 上启动 daemon，
> 覆盖目录列举、真实递归监听和 Explorer 命令约束。CI 是否通过以对应 GitHub Actions run 为准。
> 用户本机安装的 agent CLI、Explorer 窗口是否肉眼弹出、最长路径和真实硬件输入仍不属于自动覆盖。

---

## 现在的状态（2026-12，A / B / D 三级已修完）

| 部分 | 状态 |
|---|---|
| 装依赖、构建界面、起 daemon、开界面、看数据 | **可以**（无原生编译依赖，锁文件里 win32 产物齐全）——审计当时就是可以的 |
| **真跑一条任务**（拉起 agent CLI） | **已修**（A1）：npm 装的 `.cmd` 垫片会被解开成 `<node> <cli.js> <真实参数>`，参数不经 shell |
| `.cmd` / `.bat` 走 `cmd.exe` 兜底那条路 | **已修**（A4，**2026-10-26 使用者在真机上量到**）：`via: 'cmd'` 必须 `windowsVerbatimArguments: true`，且命令路径永远加引号 |
| 探测 CLI 在哪 | **已修**（A2）：候选扩展名读机器的 `PATHEXT`，`.ps1` 不再出现（Node 起不了它） |
| 跑测试 | **已修**（A3）：假 CLI 的包装在 Windows 上是 npm 垫片形状的 `.cmd`，那 61 条不再会红 |
| 起的命令（`pnpm run daemon` 等） | **已修**（B1）：入口前面有一层 `.mjs` 版本守卫，Node 不够时给的是一句能照做的话，不是 `ERR_UNKNOWN_FILE_EXTENSION` |
| 布局探针 | **已修**（D）：Windows 上也找得到浏览器（含 Edge 兜底），收尾用 `taskkill /T /F` |
| 自动验证 | GitHub Actions 在 `windows-latest` 上用 Node 22.17 / 24 跑 `pnpm run check`；单独的 `windows-smoke` 在真 Windows runner 上启动 daemon，验证带空格与 `&` 的目录、真实目录监听和 `explorer.exe` 参数 |
| 用户真机 | 2026-10-26 已由使用者在自己的 Windows 机器上量到 A4；本机 agent CLI、凭据和肉眼可见的 Explorer 弹窗仍需在用户环境里做最后验收 |

> **一句话**：审计当时"会拦住真跑任务"的三条（A 级）与"能跑但会误导人"的八条（B 级）
> 都已经改完；后续又补上了 Windows CI 矩阵与真实 OS 冒烟。自动门禁覆盖可复现的进程、文件与目录行为，
> 用户机器上的 CLI 安装、认证、图形界面和长路径仍按本文最后「没量到的」做手工确认。

---

## 当前验证入口

自动门禁已经落在 `.github/workflows/check.yml`：

- `check (windows-latest · node 22.17 / 24)`：构建 Web 并跑完整 `pnpm run check`；
- `windows real OS smoke (windows · node 24)`：运行 `pnpm run windows:smoke`，真起 daemon，验目录列举、递归监听与 Explorer 命令参数。

需要在用户自己的 Windows 环境复现问题时，再按下面做手工定位：

```powershell
# ① 拿代码
git clone <repository-url> agentdeck ; cd agentdeck
pnpm install ; pnpm run build:web

# ② 跑本机完整门禁
pnpm run check

# ③ 再验"真跑一条任务"（界面上建一条，让它跑一次）
pnpm run daemon
```

### 一条命令量出"codex 通不通"：`--doctor codex`

2026-10 使用者在 Windows 上报了两件事——**codex 执行失败**、**codex 的输出乱码**——
而这两件在我这台 macOS 上都复现不了，自动化测试又禁止调真实 CLI（NFR-T-01）。
于是有了这条**只读、免费、可整段复制粘贴**的自检：

```powershell
pnpm run cli --doctor codex
```

它依次量六件事（**不跑 turn**，所以不花额度；**不碰**你的 `~/.codex` 与受管目录）：

| 段 | 量什么 | 不通时说明什么 |
| --- | --- | --- |
| 环境 | 平台 / 架构 / Node / **`chcp` 的代码页** | 不是 65001 ⇒ 那个窗口里中文本来就显示不对（先 `chcp 65001`） |
| 可执行文件 | 用**生产同一条**探测路径找到 codex，并报 `resolveSpawnTarget` 的起法（`direct`/`shim`/`cmd`） | 找不到 ⇒ PATH/安装问题；`cmd` ⇒ 参数可能被代码页吃掉 |
| **原始字节** | 真跑 `codex --version`，把字节同时按 **UTF-8 与 GBK** 解出来（含 hex） | `UTF-8 读法里有 �` + `GBK 读法能解出中文` ⇒ 这就是乱码的来源 |
| 配置 | `~/.codex/auth.json`、`config.toml` 存在性 + **BOM / UTF-16 判定** | UTF-16 ⇒ PowerShell `>` 重定向写的，codex 读不了（给转换命令） |
| 复制演练 | 真跑一遍 `syncCodexConfigDir`（落临时目录）并**逐字节比对** | 失败 ⇒ 就是"执行失败"的常见来源（受管目录里没有 auth.json） |
| 握手 | 真起 `codex app-server` 做 `initialize`，`CODEX_HOME` 指向演练目录（**生产的形状**） | 失败 ⇒ 故障在"起进程/协议"层，与配置内容无关 |

⚠️ 两个刻意的设计（都踩过）：
1. **握手不能用 `~/.codex`**：codex 要在 `CODEX_HOME` 下建 sqlite 状态库，拿使用者的家目录试
   "能不能起"，量到的常常是**权限**（本机实测 `failed to initialize sqlite state runtime`），
   而生产从来不是这么跑的。
2. **起进程必须走解析后的绝对路径**：适配器的 `probe()` 返回的是描述表里的**命令名**（`codex`），
   拿它去 spawn 会起 PATH 上那个真的 codex（测试里就真的调了一回真 CLI —— 当场改成绝对路径）。

**真出问题时按这个顺序定位**（都是"看到什么 ⇒ 说明什么"）：

| 现象 | 先看哪里 |
|---|---|
| 任务起不来、报 `spawn EINVAL` | `packages/agent-core/src/spawn-target.ts` 的 `via` 值：`shim` 是解开了垫片、`cmd` 是走 cmd.exe 兜底。兜底也不成 ⇒ 看 `%COMSPEC%` 指到哪（`node -e "console.log(process.env.COMSPEC)"`） |
| 参数里带引号/`%` 时明确失败 | 那是**故意的**（cmd 无法如实传递就拒绝，不静默改写）——见 A1 的「修法」表与 `buildCmdLine` 的注释 |
| 探测"找不到 CLI" | `node scripts/node-entry.mjs apps/daemon/src/cli.ts --verify-runtime all`，再看 `PATHEXT` |
| 假 CLI 那 61 条红 | `pnpm run test` 跑 `packages/agent-generic/src/generic-backend.test.ts`：`FAKE_ARGV_ECHO_FILE` 会把进程**实际收到**的 argv 落盘，直接看它 |
| 版本守卫本身 | 故意用老的 node 跑 `node scripts/node-entry.mjs apps/daemon/src/cli.ts --help`，期望一句人话 + 退出码 1 |

**已经明确不做**的（别当成待办）：给 Windows 装 sandbox（`mode: 'required'` 会明确抛，
是设计决定）；探针的 Windows 回归（要真机，且 D 级只是开发工具）；C 级那批**已经是对的**
东西（列在下面，别白改）。

---

## 已经修掉的（2026-10，随这份审计一起提交）

| 编号 | 改了什么 | 在哪 |
|---|---|---|
| **A1** | spawn 之前先问 `resolveSpawnTarget`：`.cmd`/`.bat` 会被**解开成 `<node> <cli.js> <真实参数>`**（`via: 'shim'`；用完 daemon 的这个 node，理由同 `resolveCommand('node')`），认不出来才退回 `cmd.exe /d /s /c`（`via: 'cmd'`，且参数里有 cmd 无法如实传递的字符就**拒绝**而不是静默改写） | 新 `packages/agent-core/src/spawn-target.ts`；接进 `process-tree.ts`、`apps/daemon/src/script-executor.ts` |
| **A2** | 候选扩展名改读机器的 **`PATHEXT`**，并按"Node 起得起来"过滤——**`.ps1` 从此不在候选里**（`.VBS`/`.JS`/`.WSF` 同理）；`.ps1` 真的被指到时**明确拒绝**并说清"npm 同时给了 `.cmd`" | `packages/agent-core/src/probe.ts`、`spawn-target.ts` |
| **A3** | 假 CLI 的包装按平台产出：Unix 仍是 `#!/bin/sh` + exec（形状逐字未变），Windows 改成一段**形状与 npm 垫片一致**的 `.cmd`——于是"被测的 argv 仍是真实 argv"两个平台都成立 | `spawn-target.ts` 的 `executableWrapper`；`packages/agent-generic`、`packages/agent-codex` 的两个 helper |
| B1（另一半） | 入口前置壳 `scripts/node-entry.mjs`：跑 `.ts` 之前先查 Node 版本，不合格就把 `ERR_UNKNOWN_FILE_EXTENSION` 那段堆栈换成一句能照做的话（**实测**：真的 Node 22.17.0 上现在是这段话 + 退出码 1）。⚠️ 守卫**必须**是 `.mjs`——写在 `.ts` 里是跑不到的。**（2026-10 稍后扩成三档，见 D75：22.6–22.17 / 23.0–23.5 改为自动补 flag，不再报错。）** | `scripts/node-entry.mjs` + 所有 `pnpm run` 命令（含 `test`） |
| B1（一半） | `engines` 从 `>=22` 收紧到 **`>=22.18`**，README 的安装节把"为什么不是 ≥22 就够"写清了（含 23.x 那条线要 23.6）。**（2026-10 稍后放到 `>=22.6`，见 D75。）** | `package.json`、`README.md` |
| B4 | `splitPath` 认反斜杠（Windows 绝对路径不再被整条当成"文件名"显示） | `apps/web/src/lib/file-view.ts` + 测试 |
| B5 | 两处"必须是相对路径"的判据从 `startsWith('/')` 换成 `isAbsolute()`（Windows 的三种绝对形态现在报的是对的原因） | `apps/daemon/src/workdir-files.ts`、`apps/daemon/src/tool-source.ts` |
| B7 | 新增 `.gitattributes`（`* text=auto eol=lf` + 二进制白名单）——Git for Windows 默认把检出变成 CRLF | `.gitattributes` |
| B9 | `~\` 也当家目录展开（Windows 使用者敲的是这个） | `apps/daemon/src/tool-source.ts`、`apps/daemon/src/local-skill-dirs.ts` + 测试 |
| **B2** | 工具包解释器的失败文案按平台给能照做的指令（Windows 上给 `winget install Git.Git` / `Python.Python.3.12` 并点明 `python.exe`），Windows 上把 **`python` 也当候选**（官方安装器给的就是它） | `apps/daemon/src/script-executor.ts` 的 `missingInterpreterMessage` / `resolveCommand` + 3 条判据 |
| **B3** | 预检在 Windows 上**真写一个临时文件再删掉**（`access(W_OK)` 在那里不查 ACL ⇒ 会在最需要它的机器上漏报）；顺带：状态目录位置上有个**同名文件**时也报错（不然是运行中的 `ENOTDIR`） | `apps/daemon/src/environment.ts` + 新 `environment.test.ts`（8 条） |
| **B6** | `rename` 对 `EPERM`/`EACCES`/`EBUSY` 做 4 次退避重试（20/40/80/160ms，约 300ms 上限），**只在 win32 上**——POSIX 上重试只会让"真没权限"晚 300ms 才报出来 | `packages/store-file/src/fs-utils.ts` 的 `renameWithRetry` + 新 `fs-utils.test.ts`（9 条） |
| **D** | 探针在 Windows 上也找得到浏览器（Chrome 三个常见位置 + **Edge** 兜底），收尾用 `taskkill /T /F` 而不是 `pkill`（Chrome 的子进程杀掉父进程后还活着、还占着 profile） | `tools/layout-probe/run.mjs` |
| **B10** | 入口判据从"比 basename"改成"比**完整文件 URL**"（`pathToFileURL(argv1).href === import.meta.url`）——daemon 与同步工具的 `main()` 才真的会被调用。旧判据（`import.meta.url.endsWith(argv1.split('/').pop())`）在 Windows 上**永远 false**（`argv[1]` 是反斜杠，`split('/')` 切不开）⇒ **daemon 静默不启动**（终端里只剩版本守卫那行提示，什么都不发生） | `apps/daemon/src/cli.ts`、`tools/skill-catalog-sync/src/cli.ts` 的 `isDirectInvocation()` + 判据 |

⚠️ **首批改动提交时还没跑过真 Windows**（当时开发机是 macOS）；后来已补上 CI 与真实 OS 冒烟。当时哪些是量到的、哪些还只是判断：

- **量到**：垫片解析与平台判断（21 条判据，夹具是**逐字抄的真 npm 垫片**）、假 CLI 包装的两种形状
  （含"我们的解析器认得出我们造的包装"这条往返）、候选扩展名（拿 Windows 默认 PATHEXT 当输入）、
  版本守卫（真的 Node 22.17.0 跑出来的那段话）、argv 转交（真起进程）、
  以及 **Unix 上行为一个字没变**（`via: 'direct'`，原来的测试全绿）。
- **还只是判断**：真 Windows 上 `.cmd` 垫片 exec 得起来吗、cmd 的引号规则在真机上是不是如我所想、
  `taskkill /T` 在"我们成了 node 的父进程"之后是否照样收掉整棵树。**这三条要在真机上量**（见下面清单）。

---

## A 级：会拦住"真跑任务"

### A4. `.cmd` / `.bat` 在真 Windows 上起不来：缺 `windowsVerbatimArguments`（2026-10-26 真机量到）

**使用者原话**：

> 「我在 windows 查到了问题，问题是 .cmd/.bat 启动失败的问题，包括 spawn-target 中文件路径
> 需要加引号，另外在 process-tree 中，调用 `cmd /d /s /c` 时，需要设置
> `VerbatimArguments: true`，避免转义」

**这是 A1 没修完的那半截**。A1 让 `.cmd` 能被"起起来"（解开垫片，或者走 `cmd.exe /d /s /c`），
但**选项那一层**漏了一格：

| 缺口 | 后果 |
| --- | --- |
| 没有 `windowsVerbatimArguments: true` | `via: 'cmd'` 时，`args` 的最后一项是**我们自己拼好的整条命令行**（带引号）。Node 默认会再替每个参数加一遍引号/转义 ⇒ cmd.exe 收到 `"\"C:\…\codex.cmd\" app-server"` ⇒ 引号错位，**起不来** |
| 命令路径只在"含空格"时才加引号 | `C:\Users\张三\…`（中文用户名）、`C:\work\a&b\…` 这类**不含空格却照样会被 cmd 拆开/改写**的路径直接中招 |

**修法（三条）**：

1. `SpawnTarget` 多一个 `verbatimArguments: boolean`：`via: 'cmd'` ⇒ `true`，
   `direct` / `shim` ⇒ **必须** `false`（这两条路的参数是独立 argv，含空格的路径全靠 Node 加引号；
   全开会把 `C:\Program Files\nodejs\node.exe` 拆成两个参数）。
2. `buildCmdLine` 里命令路径**永远**加引号：`/s` 会剥掉最外层那一对引号，内层这对正好落在命令上。
3. 新增 `spawnPlanFor(target)`：**"决定起什么"与"怎么起"之间只有一条通道**。
   原来 `process-tree` 与 `script-executor` 各拼一份 spawn 选项，两份都漏了这个旗标——
   所以修法不是各补一行，而是让它们都走同一个出口（`codex-doctor` 的 `runCapture` 也改了）。

**为什么这条必须靠"真机"才发现**：macOS 上没有 `cmd.exe`，也没有 `windowsVerbatimArguments`
这个概念。之前的判据只钉到"拼出来的字符串对不对"（`buildCmdLine` 是纯函数，全绿），
而"这个字符串有没有被再转义一遍"发生在 `spawn` 里面——纯函数看不见。

**验证**：

| 判据 | 在哪 |
| --- | --- |
| `via` 三档的 `verbatimArguments` 取值 | `spawn-target.test.ts` |
| `buildCmdLine` **永远**给命令路径加引号 + `/s` 剥完之后的真实命令行 | `spawn-target.test.ts`（判据从"逐字比字符串"改成"比 cmd 实际收到什么"） |
| `spawnPlanFor` 的映射与 args 拷贝 | `spawn-target.test.ts` |
| **选项真的传进 `spawn`**（注入假 `spawn` + 注入 `via: 'cmd'` 目标），以及 `direct` 时**不能**开 | `process-tree.test.ts` |
| **仓库级**：凡是生产代码里调 `resolveSpawnTarget(` 的文件也必须用 `spawnPlanFor(` | `tests/test-safety.test.ts`（红检：把 `script-executor` 退回自拼选项 ⇒ 立刻红） |



> ✅ **这三条已经修完了**（2026-10，改动见上面那张"已经修掉的"表）。下面保留的是
> **当时的现场与判断依据**——为什么它必须这么修、以及哪些方案被否掉了。
> 想直接看结论就看那张表；想知道"为什么不能用 `shell: true` 一行改完"就看这一节。

### A1. `spawn` 一个 `.cmd` 垫片 —— Node 会直接抛 `EINVAL` `[判断，但机制是确定的]`

`packages/agent-core/src/process-tree.ts:79`

```ts
const child: ChildProcess = spawn(input.command, [...input.args], { …, detached: !isWindows })
```

`input.command` 是探测到的**可执行文件路径**（`packages/agent-core/src/probe.ts:43` 的
`findOnPath`）。在 Windows 上：

- npm 全局装的 CLI（`claude` / `codex`）落成的是 **`.cmd` 垫片**（npm 对 `bin` 的固定做法）；
- 而 Node 从 **2024-04 的安全版本**（CVE-2024-27980）起，**`spawn` 一个 `.cmd`/`.bat` 必须
  `shell: true`**，否则抛 `EINVAL`
  （[Node 安全公告](https://nodejs.org/ro/blog/vulnerability/april-2024-security-releases-2)、
  同类现场：[electron-builder #9488](https://github.com/electron-userland/electron-builder/issues/9488)、
  [biome #5668](https://github.com/apache/maka/issues/5668)、
  以及一份"Windows 上解析 `claude.cmd`"的修法：[everything-claude-code](https://github.com/mike-batrakov/everything-claude-code/commit/e09af121e42f69f8de52d98c9e3254a534e0ac5c)）。

我们的 `probe.ts:26` 候选表是 `.exe` → `.cmd` → `.bat` → `.ps1` → 空。所以：

- **`.exe` 排在前面**：新版 Claude Code 的**原生安装器**给的是 `.exe`（`%USERPROFILE%\.local\bin`）
  ⇒ 那种装法**不会**撞上这条；
- **npm 装的 ⇒ 命中的是 `.cmd`** ⇒ `spawnProcessTree` 抛异常。

⚠️ 三个放大伤害的细节：

1. `spawnProcessTree` **没有把这种失败翻成人话**：Node 在**参数校验阶段**就拒绝它
   （同步抛 `EINVAL`），而 `exited` 那条路会把异步失败一律压成 `{ code: null }`；
   `[判断]`——它到底是同步抛出还是 `'error'` 事件，我在这台 macOS 上量不到，但**两种都会让
   这条 run 失败、且都不是人话**，写文案前要在真机上确认一次；
2. `describeSpawnError` **不认 `EINVAL`**（它熟悉的是 ENOENT/EACCES），所以使用者会看到
   裸的 `spawn EINVAL`。**已经补上**：这个码现在会翻成"这个文件不能被直接执行 + `.cmd`
   是主因 + 改用原生安装器"——⚠️ 而且顺手把**重复的两份**（`agent-generic` 与
   `agent-codex` 各一份，注释写着"改的时候要一起改"）收进了 `agent-core` 的
   `spawn-target.ts`：判断"能 exec 什么"和"exec 失败怎么解释"本来就该在一起；
3. 这条一坏，**所有 runtime、所有任务**都跑不起来——不是边角功能。

**修法（推荐 ①）**：

| 方案 | 做法 | 取舍 |
|---|---|---|
| ① 解垫片（推荐） | 读 `.cmd` 内容，取出它真正调的那条 `node <cli.js>`，改用 `process.execPath` 起 | 绕开 cmd 的引号地狱；进程树干净（`taskkill /T` 照样管用）；参数**原样**传给 CLI，不经 shell。代价：要解析垫片文本（垫片格式是 npm 生成的，稳定） |
| ② `cmd.exe /d /s /c` | 自己拼命令行 | 要自己实现 cmd 的引号规则（`cross-spawn` 这个包存在的唯一理由就是这个），中文/空格/引号参数有踩坑面 |
| ③ `shell: true` | 一行改完 | Node 会警告 DEP0190（`shell:true` + args 有注入面）；且 `.cmd` 里的 `%*` 展开又是另一套引号规则 |

### A2. `.ps1` 根本不该出现在候选表里 `[判断]`

`packages/agent-core/src/probe.ts:26`

```ts
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat', '.ps1', '']
```

Node **起不了 `.ps1`**（那要 `powershell.exe -NoProfile -File …`）。所以只要 PATH 里有一个
`.ps1` 而前面没有 `.exe`/`.cmd`，探测会"成功"、spawn 必失败——这正是"错误指向错地方"：
预检说这个 runtime 可用，真跑的时候才炸。

顺带一处不一致：`probe.ts` 的候选表是**写死**的，而 `apps/daemon/src/script-executor.ts:309`
的 `findExecutable` **读了 `PATHEXT`**（更对）。两处应该统一到"读 PATHEXT + 只留 spawn 得了的扩展名"。

### A3. 测试脚手架用的是 `sh` 包装 `[判断]`

- `packages/agent-generic/src/testing/fake-cli-helpers.ts:71-79`
- `packages/agent-codex/src/testing/fake-app-server-helpers.ts:50-57`

```ts
'#!/bin/sh',
`exec "${process.execPath}" "${scriptPath}" "$@"`,
…
await chmod(wrapperPath, 0o755)
```

注释里其实**已经预见了**这件事（"可执行位是文件系统属性……Windows 上更没有"），但方案本身
在 Windows 上不成立：**没有 `/bin/sh`，`chmod` 又是个空操作** ⇒ 假 CLI 起不来。

影响面是**量过的** `[量到]`：依赖这两个 helper 的测试文件是
`packages/agent-generic/src/generic-backend.test.ts`（28 条）、
`packages/agent-codex/src/codex-backend.test.ts`（13 条）、
`packages/agent-codex/src/stream-parser.test.ts`（20 条），**共 61 条**。
仓库里其余测试不经过这里（daemon 的 e2e 用进程内 `FakeBackend`，压根不起进程）。
但这 61 条恰好是"真起进程、断言进程**实际收到**的 argv"的那一层——价值最高的一层，
不该只留给 macOS/Linux。

**修法与 A1 配套**：把包装改成一个 `.cmd`（内容 `@"%~dp0\node.exe" "%~dp0fake-cli.ts" %*`，
或直接用 `process.execPath` 的绝对路径）。**A1 修好之后 `.cmd` 是能被 spawn 的**，所以一处
修法同时解决产品与测试。

---

### B11. Windows 上「不能 resume」：失败的那一次没有把 sessionId 存下来 `[量到（逻辑）+ 使用者真机报告]`

**使用者原话**：「在 windows 发现一个问题，不能 resume，发现的问题是 id 没有保存下来」。

追下去发现这条缺口**与平台无关**，只是 Windows 上先被看见（那边的 run 更容易失败：
编码、垫片、网关）：

- `RunExecutor.#finish()` 的**成功分支**把 `result.sessionId` 写进 run 记录，
  **失败分支**只写原因码 ⇒ 失败 run 的 `sessionId` 恒为 null；
- 而"接着上次说"（聊天下一轮 / 任务重试 / 返工）全部靠
  `resumeFromRunId` → 上一条 run 的 `sessionId`；
- 于是**一次失败就把上下文永久切断**：下一轮从零开始，日志只写
  「上一次 run 没有留下 sessionId，无从恢复」——看着像 CLI 的问题，其实是平台把
  CLI 已经报给我们的 id 丢了。

判定"失败也该存"的理由：CLI 在**对话阶段已经建立**之后才失败时（工具报错、中途 5xx），
那个会话是真实存在的，下一次 `--resume <id>` 仍然可用。丢掉它等于白扔上文，
代价是使用者重新交代一遍。用量同理——失败不等于没花钱。

**修法**：失败分支同样把 `result.sessionId` / `result.usage` 传进 `#finish`
（`apps/daemon/src/executor.ts`，分批第 73 批）。判据在
`apps/daemon/src/resume-after-failure.test.ts`：① 失败 run 记录里有 sessionId 与用量；
② 失败之后的下一条 run，CLI **真的收到**那个 id（`seenResume = [null, 'sess-from-cli']`）。
红检：把两个参数退回 `undefined` ⇒ 两条立刻红。

## B 级：能跑，但会误导人或掉功能

### B1. `engines: >=22` 与"直接跑 `.ts`"矛盾 —— 我在 Node 22.17 上量到了 `[量到]`

`package.json:8` 写 `"node": ">=22"`，`README.md:69` 写"需要 Node ≥ 22（推荐 24）"。
但仓库的启动方式是把 **`.ts` 直接交给 node**（`package.json:16`：`node apps/daemon/src/cli.ts`），
这依赖 Node 的**类型擦除**。实测（本机下载 Node 22.17.0 跑仓库代码）：

```
$ node-v22.17.0/bin/node apps/daemon/src/cli.ts --help
TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts" for …/apps/daemon/src/cli.ts

$ node-v22.17.0/bin/node --experimental-strip-types apps/daemon/src/cli.ts --help
agentdeck —— 本机 AI 工作台          ← 加 flag 就能跑
```

类型擦除**默认可用**是 Node 23.6 起、并回移到 **22.18**
（[Node 22.18.0 发布说明](https://nodejs.org/tr/blog/release/v22.18.0)）。
所以 `>=22` 这个范围里 **22.0–22.17 这一段是假的**；而 Windows 使用者最容易踩——
他们按官网装 LTS，拿到的是哪一个小版本不由我们决定。

**改法**：`engines` 收紧到 `>=22.18`（或干脆 `>=24`，开发机上就是 24），
并在三个 CLI 入口（`apps/daemon/src/cli.ts`、`apps/remote/src/cli.ts`、`apps/cli/src/cli.ts`、
`apps/mcp/src/cli.ts`）加一道**一句话守卫**：版本不够就把 `ERR_UNKNOWN_FILE_EXTENSION`
那段堆栈换成"这个命令要用 Node ≥ 22.18 跑：你的是 v22.17.0；装 Node 24 或加 `--experimental-strip-types`"。
（`node:sqlite` 反而没问题：22.17 上免 flag 可用，实测过。）

> **补记（2026-10，D75）**：上面这套"收紧门槛 + 报错"只是**如实**，不是**尽力**——
> 22.6–22.17 的 node 里本来就有类型擦除，只是没默认开。使用者随后报"我用 Node 22 报错"，
> 于是守卫改成**自动补 `--experimental-strip-types` 重跑一层**（22.6–22.17 / 23.0–23.5），
> `engines` 放到 **`>=22.6`**，`pnpm run test` 也纳入这层。真机重验：Node 22.17.0 上
> `pnpm run daemon` 与**全量** `pnpm run test` 都跑通（脚本见 D75）。见
> [`../design/design.md`](../design/design.md) §15.59 的"后续"。

### B10. 入口判据比 basename：Windows 上 daemon **静默不启动** `[量到（逻辑）+ 判断（真机）]`

**2026-10，D75 之后真机复现出来的。** 使用者在 Windows + Node 22.16 上跑 `pnpm run daemon`，
看到守卫那行"已自动带 `--experimental-strip-types` 重跑一层"，**然后什么都不发生**——
进程起来了、又立刻退了，没有报错、没有 banner。

根因在两个入口文件结尾的**"这个模块是不是被直接跑起来的"**判据：

```js
// apps/daemon/src/cli.ts（旧）
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split('/').pop() ?? '')
```

`.split('/')` 假定正斜杠。而 Windows 上 `process.argv[1]` 是 `C:\…\cli.ts`（**反斜杠**）——
切不开 ⇒ `.pop()` 原样返回整条路径 ⇒ `import.meta.url`（`file:///C:/…/cli.ts`）
**永远不以它结尾** ⇒ `invokedDirectly` 恒为 `false` ⇒ **`main()` 根本不被调用**，
模块加载完就正常退出（退出码 0，所以连报错都没有）。

机制上可直接量到（本机 macOS 上复现判据本身）：

```
argv[1] = C:\repo\apps\daemon\src\cli.ts
.split('/').pop() = "C:\repo\apps\daemon\src\cli.ts"   ← 反斜杠切不开
'file:///C:/repo/apps/daemon/src/cli.ts'.endsWith(…) = false
```

⚠️ **为什么之前没被发现**：`scripts/node-entry.mjs` 自己的 `isMain` 用的是**对**的写法
（`import.meta.url === pathToFileURL(process.argv[1]).href`），所以在 Windows 上守卫那行
**能打出来**——看起来"守卫没问题"。而在 D75 之前，22.16 的 node 会在守卫那一步就报
`ERR_UNKNOWN_FILE_EXTENSION`、根本走不到入口，这条隐藏的第二个 bug 也就照不出来。
门槛一放开，它立刻现形。

**改法**：判据改成与 `node-entry.mjs` **同一条**——`pathToFileURL(argv1).href === moduleUrl`
（`pathToFileURL` 按平台规则把两种分隔符都正确转成 `file:///…`）。两个入口
（`apps/daemon/src/cli.ts`、`tools/skill-catalog-sync/src/cli.ts`）都抽成导出函数
`isDirectInvocation()`，各配一条**用当前平台绝对路径**的判据——在 Windows 上跑时那条路径
天然带反斜杠，正好会把旧写法钉红。⚠️ `apps/cli` / `apps/mcp` / `apps/remote` 是
**无条件调 `main()`**（不设这道闸），不受影响。

### B2. 工具包的 `shell` / `python3` 在 Windows 上默认不存在，且文案没提 Windows `[量到 + 判断]`

`apps/daemon/src/script-executor.ts:358-380`：

- `runtime: 'shell'` → 找 **`bash`**。Windows 自带的是 `cmd.exe`/PowerShell，`bash` 只在你装了
  Git for Windows（Git Bash）或 WSL 之后才有；
- `runtime: 'python3'` → 找 **`python3`**。官方 Windows 安装器给的是 `python.exe`（和 `py` 启动器），
  `python3.exe` 只有 Microsoft Store 的别名才有。

而两条失败文案只写了"macOS 自带 / Debian 上 apt / brew"——**Windows 使用者拿不到能照做的指令**。

**已经这么改了**：① 文案抽成纯函数 `missingInterpreterMessage(runtime, platform)` 按平台分支
（Windows 上给 `winget install Git.Git` / `Python.Python.3.12`，并点明那个可执行文件叫 `python.exe`）；
② Windows 上把 `python` 也当候选——少了这一步的表现是"使用者明明装了 Python 3、`python --version`
也能跑，工具包却报'没装 python3'"。三条判据钉住（含"别给 Windows 使用者一条 Debian 的命令"这种硬要求）。
⚠️ Windows 上 `runtime: 'shell'`（要 `bash`）**仍然**需要 Git for Windows 或 WSL——这不是缺陷，
是那个 runtime 的定义；文案现在会说清怎么装。

### B3. 环境预检"能不能写"的判据在 Windows 上不可靠 `[判断]`

`apps/daemon/src/environment.ts:54-63` 用 `fs.access(path, W_OK)` 判可写。
Windows 上 `access` 的 `W_OK` 主要反映**只读属性**，**不查 ACL**。后果是：
状态目录其实写不进去时，预检**报 ok**，问题推到运行时以 EPERM 出现——
而本文件存在的全部理由就是"EPERM 看起来像'工作目录没建成功'，其实是状态目录写不了"。
**已经这么改了**：Windows 上真写一个 `.agentdeck-write-probe-<pid>-<时间戳>` 再立刻删掉
（写完就删，不留垃圾；失败消息带上真实 errno）；非 Windows 保留 `access` 那条快路——
POSIX 上它是准的，而且不往使用者的家目录里落任何东西。
顺手补了一条**与平台无关**的判定：那个位置上有个**同名文件**时也报不可用
（两种平台的旧实现都会说"ok"，而 CLI 会在运行中报 `ENOTDIR`——那句话里看不出
"是你的状态路径被文件占了"）。新增 8 条判据（Windows 那条用注入的 `writeProbe` 在 macOS 上钉住）。

### B4. 界面里按 `/` 切路径：Windows 绝对路径会显示成一整条 `[判断]`

`apps/web/src/lib/file-view.ts:353` 的 `splitPath` 只认 `/`。工作目录**树**不受影响
（daemon 给的是 `/` 分隔的相对路径，见 `apps/daemon/src/workdir-files.ts:206`），
但**查看器标题栏**会把 `C:\Users\ling\agentdeck-workspace\task-1\clip.webm` 整个当成"文件名"，
前面那一截目录名显示不出来。**改法**：切之前先 `replace(/\\/g, '/')`（一行 + 一条测试）。

### B5. "必须是相对路径"的那句判定漏了 Windows 的绝对形态 `[判断]`

- `apps/daemon/src/workdir-files.ts:256`：`if (relPath.startsWith('/'))`
- `apps/daemon/src/tool-source.ts:164`：`if (relPath.startsWith('/') || relPath.includes('..'))`

Windows 上绝对路径还有 `C:\…`、`\\server\share\…`、`\x` 三种形态，都不以 `/` 开头。
⚠️ **安全上不漏**：真正拦住它们的是后面那道 `resolve` + `startsWith(root + sep)`
（`workdir-files.ts:263/269`、`script-executor.ts:434-438` 的 `resolveInside`），
我逐条看过，三道都在、且都用 `sep` 比前缀（不会把 `C:\work-other` 当成 `C:\work` 的子路径）。
只是**措辞不对**：使用者会收到"跑出了工作目录"而不是"path 必须是相对路径"。
**改法**：把 `startsWith('/')` 换成 `node:path` 的 `isAbsolute()`。

### B6. 原子写的 `rename` 在 Windows 上有偶发失败面 `[判断]`

`packages/store-file/src/fs-utils.ts:28-39`（临时文件 → `fsync` → `rename`）。
`rename` 覆盖已存在的文件在 Windows 上是可行的（libuv 传了 `MOVEFILE_REPLACE_EXISTING`），
但**目标被别的进程持着句柄**时（杀毒、索引器、编辑器）会以 `EPERM`/`EBUSY` 失败——
这是 Windows 上"偶发、难复现"那一类。**已经这么改了**：`renameWithRetry` 对 `EPERM`/`EACCES`/`EBUSY` 退避重试
（20/40/80/160ms，1 次首发 + 4 次重试），重试完把**原始错误**抛出去；别的错误码
（`ENOSPC` 之类）**一次都不重试**——那类重试没有意义，只会让错误晚 300ms 才报出来。
重试**只在 win32 上做**：POSIX 的 `rename` 覆盖已打开的文件是允许的，这是两个平台的根本差别。
新增 9 条判据（注入 `rename`/`sleep`，不真的睡）。`fsync` 本身没问题（我们对**文件** fsync，没有对目录 fsync——
后者在 Windows 上本来就不成立，现在这样是对的）。

### B7. 没有 `.gitattributes`：Git for Windows 默认 `core.autocrlf=true` `[量到：文件不存在]`

检出到 Windows 的文本全是 CRLF。我核过它**不会**弄红测试：
仓库里没有"把仓库文件哈希钉死"的测试（`apps/daemon/src/review-e2e.test.ts:545` 那个哈希算的是
**运行时投递出去的字节**），仓库文件比较用的是 `includes`（如 `tool-source.test.ts:65`）。
但 **CRLF 会让任何被 `bash` 执行的仓库内脚本失败**（`runtime: 'shell'` 的工具包、
示例脚本、探针脚本），失败信息还特别难归因（`$'\r': command not found`）。
**改法**：加一个 `.gitattributes`：`* text=auto eol=lf`，再给二进制加白名单
（`*.png -text`、`*.tar.gz -text` 之类）。便宜且是跨平台仓库的标准做法。

### B8. 可选沙箱在 Windows 上**没有实现**（但它是诚实的）`[量到：代码里明说]`


`packages/agent-core/src/sandbox.ts:145-175`：macOS 用 `sandbox-exec`、Linux 用 `bwrap`，
其余平台返回
`当前平台（win32）没有实现可选沙箱。`，且 `planSandbox` 在 `mode: 'required'` 时**抛异常**
（不静默降级——这是对的）。默认 `mode: 'none'`，所以 Windows 上照常用。
**要在文档里写明**：Windows 上"沙箱"这一档不存在，别让人以为开了。

### B9. `~` 只认 `~/`，不认 `~\` `[判断]`

`apps/daemon/src/tool-source.ts:285-286`、`apps/daemon/src/local-skill-dirs.ts:90`。
Windows 使用者在输入框里敲 `~\my-tools\note` 不会展开成家目录。**改法**：`~/` 与 `~\` 都认。

---

## C 级：已经做对了的（别白改，这些是资产）

- **进程树**：`process-tree.ts:116-136` Unix 才 `detached`、Windows 走 `taskkill /pid /T /F`；
  `script-executor.ts:197-217` 同样处理。`windowsHide: true` 到处都给了。
- **环境变量**：`script-executor.ts:258-288` 在 Windows 上补 `SYSTEMROOT`/`WINDIR`/`PATHEXT`/`COMSPEC`，
  并把 `HOME`/`USERPROFILE`/`TEMP`/`TMP` 都指到本次执行的临时目录（"别往使用者家目录里落东西"）。
- **PATH 查找**：`script-executor.ts:309-323` 读 `PATHEXT`、用 `node:path.delimiter` 切 PATH
  （全仓没有一处 `split(':')` 切 PATH——我 grep 过）。
- **探测**：`probe.ts:35` Windows 上用 `F_OK`（没有可执行位这回事）、`probe.ts:63` 跳过登录 shell 兜底。
- **锁**：`store-file/src/lock.ts:36-45` 把 `EPERM` 当"进程还活着"——这正是 Windows 上正确的读法；
  `open(path, 'wx')` 的"不存在才创建"也是跨平台原子的。
- **开浏览器**：`apps/daemon/src/cli.ts:231-235` 用 `cmd /c start "" <url>`。
- **信号**：`daemon/cli.ts:432`、`remote/cli.ts:212` 都接了 `SIGINT`/`SIGTERM`（Windows Ctrl-C 会成 SIGINT）。
- **文件名**：工作目录名做了白名单替换（`workdir.ts:65` 的 `[^A-Za-z0-9_-] → _`），
  日志轮转名是 `pid-Date.now()`（`store-file/src/log.ts:176`）——**没有一处把 ISO 时间戳当文件名**
  （那会带上 Windows 非法的 `:`，我 grep 过全仓 `toISOString`，只出现在 JSON 字段里）。
- **运行时依赖**：没有原生编译依赖（没有 `better-sqlite3`/`node-pty`/`keytar`/`sharp`/`node-gyp`），
  esbuild/rollup 都是预编译产物，**锁文件里 win32 产物齐全**（我核过：`win32-x64` 12 处、
  `@esbuild/win32-x64@0.25.12/0.28.2`、`@rollup/rollup-win32-*`）⇒ Windows 上**不需要 VS Build Tools**。
- **取远端**：技能/工具抓 GitHub 走 **HTTP，不起 `git`**（全仓没有一处 spawn `git`）⇒ 不需要装 git。
- **存储**：`node:sqlite` 在 22.17 上免 flag 可用（`[量到]`），WAL 在 Windows 上正常。
- **界面**：`apps/web` 纯前端构建，无平台分支。

---

## D 级：只有开发工具（探针）不支持

> ✅ **已修**：浏览器候选补上了 Windows 的 Chrome 三个位置与 **Edge** 兜底，收尾改成
> `taskkill /PID … /T /F`。下面保留的是当时的现场。

`tools/layout-probe/run.mjs:3895-3903` 只找 macOS/Linux 的 Chrome 路径（有 `CHROME=` 逃生口），
`:4042` 用 `pkill -f` 收尾；视频夹具还要求 PATH 里有 `ffmpeg`。
这是**开发工具**，不影响使用者；要么在 README 里标明"探针目前只在 macOS/Linux 上跑"，
要么补两条：Windows 的 Chrome 路径 + 用 `taskkill /F /PID` 收尾。
⚠️ 补的时候注意：Windows 上 `pkill` 不存在，而且**光杀父进程不够**——Chrome 的子进程
还活着、还占着那个 profile 目录（下次运行会看到"profile 已被占用"），所以要用 `/T`。

---

## 建议的修复顺序（已按这个顺序做完）

> ✅ 六步全做完了（见上面"已经修掉的"表）。保留这段是因为**顺序本身有理由**：
> A3 的修法依赖 A1 的能力，B3 挡的是最难归因的那个故障，所以排在 B4/B5 那种"一行修"前面。

1. **A1 + A3**（`.cmd`/`.bat` 的 spawn 路径 + 假 CLI 包装改 `.cmd`）——决定"Windows 上能不能真跑任务、
   测试能不能跑"。一起改，因为 A3 的修法依赖 A1 的能力。
2. **A2**（`.ps1` 从候选表里拿掉 / 统一到 `PATHEXT`）。
3. **B1**（`engines` 收紧 + CLI 版本守卫 + README 的 Windows 段落：Node ≥ 22.18、pnpm、
   `runtime: shell` 的工具包需要 Git Bash 或 WSL、首次绑端口会有防火墙提示）。
4. **B3**（预检在 Windows 上真写一次文件）——它挡的是"最难归因的那个故障"。
5. 一组小修：**B4**（`splitPath`）、**B5**（`isAbsolute`）、**B7**（`.gitattributes`）、
   **B2**（文案 + `python` 兜底）、**B9**（`~\`）。
6. **B6**（`rename` 重试）、**D**（探针）——看优先级排。

---

## Windows 真机上的最小验收清单

**先把代码搬过去。** 这台开发机连不上 github.com（直连、SSH:443、本地常见代理端口都试过，
都不通），所以仓库打成了一份**自包含**的 git bundle：

```bash
# 在能拿到这份 bundle 的机器上（bundle 在 .cache/ 里，3.7 MB）
git clone /path/to/agentdeck-all.bundle agentdeck
```

已经有一份仓库、只想把新提交并进来的话：

```bash
git fetch /path/to/agentdeck-all.bundle 'refs/heads/*:refs/heads/bundle-*'
git merge bundle-main          # 或者直接 git checkout bundle-main
```

（bundle 是"整份历史"，`git bundle verify` 通过；`.cache/` 在 .gitignore 里、
不进版本库，所以每次改完要**重新生成**：`git bundle create .cache/agentdeck-all.bundle --all`。）

```powershell
node --version                       # 必须 ≥ 22.6（22.18 起免开关，推荐 24）
# ★ 验"自动补 flag"这一档：用一个 22.6–22.17 的 node（比如 22.17）跑下面这行，
#   期望它打一行"已自动带 --experimental-strip-types 重跑"然后**正常出 --help**，
#   而不是 ERR_UNKNOWN_FILE_EXTENSION 堆栈
node scripts/node-entry.mjs apps/daemon/src/cli.ts --help
# ★ 再验"只能升级"那一档：用一个 < 22.6 的 node（比如 22.5、20.x）跑同一行，
#   期望"这个命令要用 Node ≥ 22.6 跑…" + 退出码 1

where.exe claude                     # 看是 .exe 还是 .cmd —— 这条决定 A1 会不会被撞上
pnpm install
pnpm run build:web
node apps/daemon/src/cli.ts --verify-runtime all   # 探到没探到、探到的是哪个文件
# ★ 期望先打出 "AgentDeck 已就绪" + 地址 + 工作目录/技能目录 + 沙箱那几行；
#   若只看到"已自动带 --experimental-strip-types 重跑"然后就**什么都没了** ⇒ B10（入口判据），
#   不是"起不来"，是 main() 压根没被调用
pnpm run daemon                      # 界面 200（首次绑 127.0.0.1 会有防火墙提示，允许即可）
# ★ 关键一步：界面上建一条任务、让它真跑一次 —— 这一步才会走到 A1
pnpm run test                        # 期望 1855/0（A3 没修好时适配器那一片会红）
```

⭐ **最省事的一次性验法**：在 Windows 上跑 `pnpm run test`。
其中 `packages/agent-generic/src/generic-backend.test.ts` 与
`packages/agent-codex/src/codex-backend.test.ts` 会**真的 spawn 一个假 CLI**
（A3 造的 `.cmd` 包装）并把**进程实际收到的 argv** 落盘比对——
一次同时验到 A1（解开垫片、exec 得起来）与 A3（包装形状对）。

补几条诊断用的：

```powershell
node -e "console.log(process.env.PATHEXT)"
node -e "console.log(process.env.COMSPEC)"     # A1 的兜底路径用的就是它
node -e "require('node:fs').access(process.env.USERPROFILE, 2, (e)=>console.log(e))"   # B3 那条（在 Windows 上不可信）
node -e "require('node:fs').writeFileSync(require('node:path').join(process.env.USERPROFILE,'.agentdeck-write-probe'),''); require('node:fs').unlinkSync(require('node:path').join(process.env.USERPROFILE,'.agentdeck-write-probe'))"   # 权威判据
# 探针能不能找到浏览器（D）：应打出一个存在的路径
pnpm run probe:layout -- --dry-run 2>$null | Select-String -Pattern 'chrome'
```

---

## 没量到的（诚实清单）

1. **用户环境中的一次完整跑通**——CI 已覆盖自动门禁和受控的 Windows 冒烟，但没有替用户安装并认证真实 agent CLI，也没有替人确认 Explorer 窗口肉眼可见。
2. **`.cmd` 垫片能否原样转发参数**（中文、空格）：A1 已经选了"解开垫片"这条路（参数不经 shell），
   所以这条已经**在我们这侧**绕开了；真机上要量的是"解开之后 exec 得起来吗"。
   仓库里现成的手段：`FAKE_ARGV_ECHO_FILE` 会把进程**实际收到**的 argv 落盘 ⇒
   在 Windows 上跑 `packages/agent-generic/src/generic-backend.test.ts` 就能同时验到 A1 与 A3。
3. **`fs.access(W_OK)` 在 Windows 上对 ACL 拒绝目录的返回值**（B3 的判断依据）。
4. **Defender / 索引器对 `rename` 的干扰面**（B6 的频率，是"偶发"还是"经常"）。
5. **长路径（MAX_PATH 260）**：工作目录默认在 `%USERPROFILE%\agentdeck-workspace\…`，够短；
   但技能与工具物化会再往下几层（`.claude/skills/<slug>/templates/…`）。没量过临界点。
6. **完整布局探针在 Windows 上的可行性**（Chrome 路径、`taskkill`、`ffmpeg` 的 PATH；稳定门禁只跑核心冒烟与 Windows 环境冒烟）。
### 12.96 Windows：`.cmd` 被当成一条带引号路径起——先补仓库级判据（分批第 226 批，2026-11；使用者报）

使用者：「我发现 windows 兼容问题，说是把 `codex.cmd app-server --stdio` 当做一个带引号的完整程序
路径启动了，导致找不到文件」。

**先说现状**：这一类**修过一遍**（`docs/reference/windows-compat.md` 的 A4，2026-10-26，真机、
也是使用者报的）——那时补的是 `windowsVerbatimArguments` 与"命令路径永远加引号"，并让"决定起什么"
与"怎么起"只有一条通道（`spawnPlanFor`）。当前形状实跑出来是：

| 场景 | 实际交出去的 |
|---|---|
| npm 垫片指向 `.js` | `via: 'shim'` ⇒ `<node> <…\codex.js> app-server --stdio` |
| 垫片指向 `.exe`（原生二进制） | `via: 'cmd'` ⇒ `cmd.exe /d /s /c ""C:\…\codex.cmd" app-server --stdio"`（外层引号被 `/s` 剥掉，`verbatimArguments: true`） |
| 读不到垫片 | 同上（`cmd` 兜底） |

**但你说得对，判据有缺口**：那条仓库级检查只守"用了 `resolveSpawnTarget` 就必须用 `spawnPlanFor`"，
**防不住新开一条裸 `spawn`**（那种路连解析都不做，Windows 上必然把 `.cmd` 当普通路径）。

**这一批补的就是它**：`tests/test-safety.test.ts` 里新增一条——生产代码里直接调
`spawn` / `spawnSync` 的文件，要么同时用 `spawnProcessTree(`（唯一出口），要么在**白名单**里
且写明理由（现在的六条：`process-tree` 的 taskkill、`spawn-target` 无进程、
`cli.ts` 的 `cmd /c start`、`skill-mine` 的 git、`skill-exec-check` 的解释器检查、
`remote/server.ts` 的 `process.execPath`）。新加一条裸 spawn 且目标是 CLI ⇒ 当场红。

**还没定的**：这条报错到底是哪一个分支。请给三样东西（都在这台机器上能拿）：

1. 报错原文 + 出处（run 日志里「**命令行：**…」那一行最有用——它显示我们实际 exec 的是
   `cmd.exe` 还是 `codex.cmd`）；
2. Windows 上 `node apps/daemon/src/cli.ts --doctor codex` 输出里的 `executable.via` 与
   `executable.args` 两栏（那一栏就是为这件事存在的）；
3. 是不是"某个 skill 脚本／工具包"那条路在调 `codex`（那条不走我们的解析器）。

判据：`check` **2200 全绿**、`typecheck` 0 错。

---

## 2026-11 复审：`spawn-target` / `codex-backend` / `stream-parser`（分批第 226 批）

使用者让复核这三个文件（另一个 agent 主要改的就是它们）。逐条对着
"Node / Windows 的确定性行为"过了一遍，**找到两个真问题**，都修了：

### ① 裸命令名在 Windows 上永远找不到 `.cmd`（已修）

- **现象**：`resolveSpawnTarget` 用 `win32.extname(command)` 分流。使用者可以用
  `--executable codex`（或智能体里填 CLI 路径）给一个**裸名字** ⇒ 扩展名是空串 ⇒
  直接 `via: 'direct'` ⇒ `spawn('codex', …)`。而 Windows 的 `CreateProcess`
  **只会自动补 `.exe`**，不补 `.cmd`/`.bat` ⇒ npm 装出来的 `codex.cmd` 永远找不到，
  报的就是**"找不到文件"**。
  也就是说：这条报错**不必**来自垫片解析出错——它可能是**根本没走到垫片解析**。
- **修法**：Windows 上遇到裸命令名时先补扩展名（`resolveBareWindowsCommand`）：
  命令带目录 ⇒ 只在该目录里找；不带 ⇒ 按 `PATH` 逐目录找；候选扩展名用
  `windowsCandidateExtensions()`（PATHEXT 声明的优先，`.exe/.com/.cmd/.bat` 补齐，最后是空串）。
  找到就按真实文件继续分流（`.cmd`/`.bat` ⇒ 垫片 / cmd），找不到**保持原样**
  （让 spawn 如实报 ENOENT，不编路径）。Unix 上一个字不动。
- **判据**：`spawn-target.test.ts` 新增四条（`codex` → 认到 `.cmd` 走 shim、认到 `.exe` 走 direct、
  都没有则原样、Unix 不插手）。
- **顺带**：`windowsCandidateExtensions` 从 `probe.ts` 挪进 `spawn-target.ts`
  （probe 已经 import 本文件，放下面会成环），`probe.ts` re-export，外部引用不变。

### ② `codex-backend.ts` 里两份**死掉的**重复实现（已删）

`isRunnableFile` 与 `describeMissingCommand` 在 `codex-backend.ts` 里各留了一份副本，
注释还写着"与 generic 共用同一份"——而真正共用、真正在跑的那一份早在分批第 66 批
搬进了 `@agentdeck/agent-core/executable-check.ts`（经 `ServiceBackendBase.assertRunnable`）。
留下的两份**没有任何调用点**，其中 `describeMissingCommand` 还经 `index.ts` 导出到包外。
这正是 `executable-check.ts` 头注释里点名要消灭的"同一件事两个判据、改的时候要一起改"。
删掉两份 + 那条导出 + 随之空掉的 `node:fs` 导入。

### 逐条核对过的（结论：现形状是对的）

| 环节 | 结论 |
|---|---|
| 行分隔（CRLF） | `process-tree` 用 `readline` + `crlfDelay: Infinity` ⇒ `\r\n` 当一个行尾，JSON-RPC 帧不带 `\r` |
| 帧写入 | `JSON.stringify(frame) + '\n'`；codex（Rust `read_line`）收 `\n` 没问题 |
| `via: 'cmd'` 的引号 | `buildCmdLine` 命令路径**永远**加引号 + 整条再包一层，`/s` 剥外层；`args` 含 `"`/`%`/换行**拒绝而不是改写** |
| `windowsVerbatimArguments` | 只有 `via: 'cmd'` 为 `true`；`shim`/`direct` 必须是 `false`（含空格的路径靠 Node 加引号）——`process-tree` / `codex-doctor` 都走 `spawnPlanFor`，`tests/test-safety` 有仓库级判据 |
| 进程树终止 | Windows 上 `taskkill /T /F`，Unix 上负 pid 杀进程组 |
| 起进程失败 | 同步 throw 与异步 `'error'` 事件**两条都翻成人话**（`describeSpawnError` 认 ENOENT/EACCES/EINVAL） |
| `stream-parser` | 只吃 `transport.push(line)` 的行；字段全部防御性提取，取不到降级不抛 |

### 由真 Windows CI 执行的三条（无法在 macOS 上替代）

`.cmd` 真机 exec 得起来吗、`cmd.exe` 的引号规则在真机上是否如文档所写、`taskkill /T`
在"我们成了 node 的父进程"之后是否照样收掉整棵树——这三条只在真 Windows 上有意义；
现在由 `windows-latest` 上的完整 `check` 持续执行。

---

## 开发机是 macOS，怎么保证 Windows / Linux 也兼容（分批第 227 批）

问的是方法。这个仓库已经有一套，按"能测到什么"分三层——三层各自能覆盖什么、剩下什么只能靠真机，
别混着谈。

### 第一层：语义层（macOS 上就能做，而且已经做了）

**做法：平台作为参数注入，不读 `process.platform`。** 判据全在纯函数上：

- `resolveSpawnTarget({ platform: 'win32', readText: () => 垫片原文, exists, env })`；
- 垫片夹具是**逐字抄的真 npm 垫片**（`cmd-shim` 生成的形状），不是自己编的；
- 假 CLI 两种形状（Unix 的 `#!/bin/sh` 包装 / Windows 的 npm 垫片形状），`executableWrapper` 一处产出；
- 编码类（UTF-16 + BOM 的 `config.toml`）也是拿**字节夹具**测的。

现状：生产代码里 **29 处**平台分支，测试里读 `process.platform` 的**一条都没有**。
这一层覆盖了"我们的判断对不对"，覆盖不了"真 EXE 收不收"。

### 第二层：执行层（macOS 上**测不到**，只能真 OS）

真 `cmd.exe` 的引号规则、真 `PATH`/`PATHEXT` 查找、真 `taskkill /T`、真 `.cmd` 能不能被
`spawn` 起来——这些在 macOS 上不存在。三种真实做法，按性价比排：

| 做法 | 成本 | 适合 |
|---|---|---|
| **CI 矩阵**（`.github/workflows/check.yml`：ubuntu + windows × node 22.17/24，跑 `pnpm run check`） | 一次配置、每次 push 自动跑 | **首选**。这是唯一能持续、免费、不需要你手动做的事 |
| 本机 VM（Windows Sandbox / Parallels / UTM；Linux 用 OrbStack / Docker / lima） | 每次手动，几分钟 | 改完 Windows 相关代码**当场**验一次 |
| 一台真 Windows 机器 | 人力 | 只在上表两种都过不了时 |

⚠️ **第一次跑 CI 预期会红几条**，那些红就是交付物：已知一类是"诊断文案写死了
`apt install` / `brew install`"（`missingInterpreterMessage` 这类）。修的方向是**把平台注入进
那些函数**，不是给测试加 `skip`——`skip` 把"Windows 上行为不同"变成"Windows 上不检查"，
而这类差异只会越来越多。

### 第三层：静态层（任何平台都跑，最便宜）

仓库级判据，防"新开一条路、绕开唯一出口"：

- `tests/test-safety.test.ts`：用了 `resolveSpawnTarget` 就必须用 `spawnPlanFor`（verbatim 旗标只有一个出口）；
- 同一文件里新增的一条：**裸 `spawn`/`spawnSync` 必须在白名单里**（六条，每条写明理由），
  否则 Windows 上把 `.cmd` 当普通路径起（"找不到文件"）。

### 本批另外做的两件小事

1. `.github/workflows/check.yml`：ubuntu + windows × node 22.17/24 四条腿跑 `pnpm run check`
   （先 `pnpm run build:web`，因为界面是构建产物）。`fetch-depth: 1` + `.gitattributes` 已钉 LF。
2. `jsonrpc-transport.test.ts` 新增一条：**行尾带 `\r` 的帧照常解析**。真 Windows 的 stdout 是 CRLF；
   `process-tree` 用 `readline({crlfDelay: Infinity})` 会剥掉它，但这条要在**帧层**自己兜住——
   哪天读行被改成手写 `split('\n')`，坏掉的帧会让整条 run 判"输出不可解析"，而原因离真正的问题隔三层。

### 明确不做

- **`shell: true` 一行改完**：有注入面（Node 会警告 DEP0190），而且 `.cmd` 里 `%*` 展开又是另一套引号规则；
- **用 mock 证明"兼容"**：mock 掉 `platform` 只能证明我们自己的判断，证不了 `cmd.exe` 收不收；
- **Wine 当替代**：Wine 的 cmd ≠ Windows 的 cmd，libuv 在 Wine 下行为也会偏——只能当参考，不能当判据。

### 第一轮 Windows CI 红：先把"假缺陷"清掉（分批第 228 批）

CI 矩阵加好之后，先做"**在 Windows 上必然红、但红的原因与它们要测的东西无关**"的那一批。
六处，都是"判据把宿主平台当成了被测平台"：

| # | 位置 | 在 Windows 上会怎样 | 修法 |
|---|---|---|---|
| 1 | `findExecutable()` 直接读 `process.platform` | "按 PATHEXT 逐扩展名找"那条分支在 macOS 上**永远测不到** | 平台改成**参数**（默认 `process.platform`），两平台都能钉 |
| 2 | 同一函数里的权限检查写死 `constants.X_OK` | 注入 `platform:'win32'` 在 macOS 上跑时，一个 `.cmd` 会因为"没有 +x"被判成找不到——**我们自己造出来的假缺陷** | 权限检查也看注入的平台（win32 ⇒ `F_OK`） |
| 3 | `script-executor.test.ts` 的"找不到 python3"文案断言不传平台 | 拿到的是 winget 那段 ⇒ 红 | 钉死 `'linux'`，另加一条对称的 Windows 断言 |
| 4 | `probe.test.ts` 的假 CLI 是 `#!/bin/sh` 脚本 | Windows 上起不来（没有 sh、`.cmd` 被 Node 拒绝） | 夹具改成 **Node 脚本 + `executableWrapper`**（两种平台的两种形状由它产出）；`dirnameOf` 也改成 `node:path` 的 `dirname` |
| 5 | `skill-mine.test.ts` 的两把假 git 是 `#!/bin/sh` | 同上（16 条判据会全红） | 同 4；顺便把 `runGit()` 改成走 **`spawnProcessTree`**（起进程的唯一出口）⇒ git 是 `.cmd`/包装脚本时也能起，且 Windows 上不弹控制台、超时用 `taskkill /T /F` |
| 6 | `pre-tool-use.test.ts` spawn 写死 `python3` | Windows 只有 `python.exe` | 按机器上实际有的挑（`python3` → `python`）；都没有时**不静默跳过**，让用例失败并说清"要装 Python" |

顺带：`runGit` 改走唯一出口之后，`tests/test-safety.test.ts` 里 `skill-mine` 那条白名单**删掉了**
（它不再是裸 spawn）——白名单里每少一条，"新代码绕过出口"就少一个藏身处。

判据数：`check` **2206 全绿**（+1：`findExecutable` 的 Windows 分支独立成一条）、`probe:layout` 574 全绿。
