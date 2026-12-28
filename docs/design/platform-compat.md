# 平台兼容纪律（2026-11，Windows infra_error 事故后固化）

> 目的：把"Windows 与 macOS 行为不同"的教训收拢成一页，改代码前过一遍。
> 每一条都来自仓库里真实发生过的差异或已收口的平台分支，附来源。
> 机器检查在 `tests/platform-compat.test.ts`，判级回归测试在
> `packages/agent-codex/src/stream-parser.test.ts` ——规则要查，不是要记得。
> 平台兼容的**现状审计**（哪些已修完、哪些还没量）在
> [`../reference/windows-compat.md`](../reference/windows-compat.md)——这里是规则。

## 0. 事故：Windows 上沉淀总报 infra_error（2026-11，提交 f79ee99）

**症状**：codex 干完了活（`skill/SKILL.md` 都写好了、收尾话也说了），run 却报
`infra_error`；界面上多显示出来的"已创建 [skill/SKILL…"正是它**成功**的收尾话。

**根子**：codex 的 app-server 是**常驻进程**，`turn/completed` 先到之后，适配器主动
`terminate()` 收掉它——

- macOS/Linux：`terminate()` 发 SIGTERM，进程被信号杀死 ⇒ Node 报 `exitCode=null`；
- Windows：`terminate()` 走 `taskkill /T /F` **强杀** ⇒ 进程留下 `exitCode=1`。

旧判据把"退出码非 0"一律当 CLI 失败，于是**同一份成功产出**在 Windows 上被误判成
`agent_error` → executor 记 `infra_error`。macOS 上从未触发，因为信号死从不给非零码。

**结论**：进程退出码在**自己 terminate 之后**读到的值，是"我们怎么杀它"的产物，
不是 CLI 的成败。这条纪律就是为防它复发。

## 1. 进程退出码：只有进程**自己**退出时才可信

- ✅ turn 的结局以**协议终止帧**（`turn/completed` 的 status/error）为准；
  进程**先于**终止帧死掉时的退出码，才说明 CLI 真挂了。
- ❌ 适配器**自己 terminate 之后**不许读退出码参与判级/记终态（run 记录里
  记 `exitCode=null`，和 Unix 行为对齐）。
- 机器检查：`tests/platform-compat.test.ts` 扫 `.exited.catch(` 反模式
  （"terminate 之后捞退出码"的旧形状）；判级回归用例
  `classifyCodexFailure(exitCode:1 + completed + 有产出) → null` 钉着契约本身。

## 2. 收进程只有一处：`process-tree.ts`

- ✅ terminate 的平台分支（Unix 信号 / Windows `taskkill /T /F`）**只**在
  `packages/agent-core/src/process-tree.ts` 一处；所有适配器经它收进程。
- ❌ 适配器不许自己写平台分支、不许自己 `spawn('taskkill'`。
- 机器检查：`spawn('taskkill'` 只允许出现在 process-tree.ts。

## 3. 适配器不许读平台

- ✅ 平台知识（可执行文件探测、权限位、进程树、taskkill）收口在
  `agent-core`（`spawn-target.ts` / `probe.ts` / `process-tree.ts` /
  `executable-check.ts`）；适配器是平台无关的。
- ❌ 适配器（`packages/agent-{codex,claude,generic}/src`）里不许出现
  `process.platform` / `isWindows`。
- 机器检查：`agentdeck/platform-read` 拦适配器读取平台；`tests/platform-compat.test.ts`
  拦 terminate / `taskkill` 纪律。
- 反例参考（合法分支）：`store-file/fs-utils.ts`（win32 的 rename 重试——
  POSIX 不会因"目标被打开"失败）、`apps/daemon` 的 `/api/fs/reveal`
  （macOS `open` / Windows `explorer.exe /n, <目录>` / Linux `xdg-open`；Windows 的
  `/n,` 避免复用已有窗口导致“打开了却没弹出来”）——
  它们**不在**适配器里，且各有注释说明为什么需要分支。

## 4. 路径：拼用 `join()`，对外统一 `/`

- ✅ **外部路径输入先经 `apps/daemon/src/path-input.ts`**：HTTP 请求、配置、CLI 和文件内容
  里的路径，在判断绝对性、展开 `~`、拼进真实路径之前用 `normalizeUserPathInput()` /
  `isAbsolutePathInput()` / `resolvePathInput()`。平台是注入参数，测试可在 macOS 上钉住
  Windows 语义。
- ✅ Windows 的 `/C:/…`、`\\C:\\…` 先去掉盘符前多余分隔符，再交给 `win32.resolve()`；
  否则会把 `D:\\C:\\…` 当成真实路径。`~` 与盘符前缀只能在统一入口解释一次。
- ✅ 已归一路径之后的**内部目录 containment** 必须使用 `@agentdeck/path-containment`：
  `isPathWithinDirectory()` / `isStrictPathWithinDirectory()` / `relativeInsideDirectory()` /
  `pathsOverlap()`。它按平台选用 `posix` 或 `win32` 语义，并允许测试注入平台；不要再用
  `relative(...).startsWith('..')` 或硬编码 `/`、`\` 自己判断。外部路径输入仍先走
  `path-input.ts`，两者职责不同：前者解释“用户给的字符串”，后者判断“两个已解析路径的关系”。
- 机器检查：`agentdeck/path-input-boundary` 拦 daemon 入口重新手写盘符、`~` 或直接把原始
  路径交给 `resolve` / `isAbsolute`；`agentdeck/path-containment` 拦生产代码重新手写目录
  边界判断。两条规则的报错都指向唯一入口。`tests/path-input-boundary.test.ts` 与
  `tests/path-containment.test.ts` 用真实历史形状证明会红，`packages/path-containment/src/index.test.ts`
  在 macOS/Linux 上直接钉住 Windows 盘符、大小写、反斜杠和 `..name` 目录语义。
- ✅ 拼接路径用 `node:path` 的 `join()`；**对外契约**（素材 relPath、URL、日志里的路径）
  一律 `/` 分隔；测试断言路径时用 `[/\\]` 兼容 Windows 反斜杠。
- 示例：`crystallize-e2e.test.ts` 的
  `assert.match(res.dir, /skill-draft-[A-Z0-9]+[/\\]material$/)`。
- 事故关联：Windows 上 `join()` 出的是 `\`，直接拿去做正则/字符串匹配就翻车。

## 5. 文件系统大小写：NTFS 不敏感

- ✅ 凡是"名字判重/冲突"（技能名、文件去重、目录比较）按**大小写不敏感**处理，
  或在代码里明确"这里就是大小写敏感的、Windows 上会怎样"。
- 风险：`SKILL.md` 与 `skill.md` 在 macOS 是两个文件、在 Windows 是同一个——
  判重逻辑在 Windows 上会提前撞车。

## 6. 行尾 CRLF：Windows 文件可能带 `\r`

- ✅ 从 Windows 机器来的文本（素材、配置文件、agent 产出）比较/匹配前容忍 `\r`
  （正则用 `\r?\n`，或先 normalize）。
- 风险：素材或索引里混进 `\r`，起草者拿到的行尾与预期不符、diff 永远"有改动"。

## 7. 可执行文件与 spawn

- ✅ spawn 外部命令显式 `windowsHide: true`；可执行文件探测一律走
  `spawn-target.ts`（`win32` 平台是**注入的**参数，不是读 `process.platform`）。
- ✅ `scripts/` 里的外部命令一律经 `scripts/run-command.mjs`：Windows 上的 `pnpm` / `npm`
  和 `node_modules/.bin/*` 是 `.cmd` 垫片，裸 `execFileSync` 在 macOS 上通过、在 Windows 上报
  `EINVAL`/`ENOENT`。脚本禁止直接加载 `node:child_process`，机器检查是
  `agentdeck/portable-command`；`tests/portable-command.test.ts` 用 4aee2156 修复前的真实写法证明它会红。
- ✅ 测试里的假 CLI 用 **Node 脚本**（跨平台），不要用 shell 脚本
  或依赖 Unix 工具的假货（`fake-app-server.ts` 即 Node 脚本）。

## 8. 环境变量：Windows 名字大小写不敏感

- ✅ 读环境变量用**约定大小写**（全大写），比较时按大小写不敏感处理；
  测试注入 env 时注意 `PATH`/`Path` 是同一个。

## 9. 文件占用与删除：Windows 删不掉被打开的文件

- ✅ 涉及删除/重命名/原子替换的代码，想一下"文件正被别的进程打开"：
  `store-file/fs-utils.ts` 已有 win32 的 rename 重试（`[20, 40, 80, 160]`ms），
  新代码复用那套，不要另写一份。
- 关联：run 工作目录的锁等待要**超时并如实报**（executor 里 `infra_error` 的
  锁超时路径），Windows 上锁的语义更紧，别假设"马上就能拿到"。

## 10. 运行时的"沙箱/钩子"也算平台差异：技能里的脚本在 claude 下跑不了（D386）

这一条不是 OS 差异，而是**运行时差异**，但它的后果和 Windows 那条同一类：换个运行时，同一份编排就坏。

- **事实**：技能由平台写到**受管配置目录**的 `skills/`（隔离生效时，工作目录之外；
  `runtime-table.ts` 里 claude / codex 都是 `runtimeHomeSubdir: 'skills'`）。而 Claude Code 的技能
  本身就是「`SKILL.md` + 自带脚本」，模型按说明跑 `<技能目录>/scripts/x.mjs` 是**正常用法**
  （`executor.ts` 的 `skill.files` 就是为此把支持文件一起写下去的）。
- **原来的坑**：claude 的任务隔离 hook（`run-hooks/pre-tool-use.py`）只认工作目录，那条命令被判
  「越界：绝对路径 …」⇒ **技能里带脚本在 claude 上直接坏掉**；而同一个编排在 codex 上好好的
  （codex 是 service 形状，没有这套 hook，只有它的 `workspace-write` 沙箱，读/执行外部路径不拦）。
  使用者报的现象正是"同一个技能、换运行时行为不一样"。
- **现在**：hook 放行两个根——工作目录，以及**它自己所在受管配置目录下的 `skills/`**（从
  `__file__` 推，`CLAUDE_CONFIG_DIR` 兜底）；受管目录的其它部分（`settings.json` / `auth.json` /
  `agentdeck-hooks/`）**照旧拒**。判据在 `run-hooks/pre-tool-use.test.ts`（"受管 skills/ 下的脚本能跑、
  受管目录其它部分与外部路径照旧拒"）。
- **写法建议**：要在两个运行时上都稳的东西（状态、脚本），**放工作目录**；技能只承载"读得到的说明"。
  这不是因为"技能里的东西不能跑"（codex 上能），而是因为**只有放工作目录，两个运行时才都成立**。
- **2026-11（D388）实测补正**：在真机（真 claude / 真 codex）上跑过一遍，"技能里的脚本跑不了"
  **不是寻址问题**——claude 在技能加载时把技能目录当 **base directory** 交给模型，codex 在技能清单里
  给绝对路径，两边都能直接执行技能目录里的脚本（D386 的放行在真机上生效，claude 上没再判越界）。
  剩下的真问题是**平台写文件丢了可执行位**：`writeFile` 默认 644，而 `Skill.files` 只是
  "路径 → 文本"，mode 无处可存 ⇒ `./scripts/x.sh` 报 `permission denied`，两个运行时的模型都只能
  改写成 `/bin/bash scripts/x.sh`。现在安装时 stat 源文件、把带 `+x` 的路径记进 `Skill.executable`，
  写盘（`writeSkillFiles`）与注入（`writeSkill`）按名单 chmod，来源说不清时按扩展名兜底
  （`.sh` / `.bash` / `.command`；`node x.mjs` / `python x.py` 本来不需要执行位，刻意不覆盖）。
  判据：`skill-exec.test.ts` / `skill-source.test.ts` / `skill-injection.test.ts` / `skills-install.test.ts`。
  **状态仍然建议放固定工作目录**（技能目录会被对账/卸载清掉），但那与"脚本能不能跑"是两件事。

## 11. Git 测试仓库：不继承宿主机的换行配置

Windows CI 曾多次出现“缺陷只在 CI 上存在、macOS 全绿”的假失败。根因之一是测试自己
`git init` 出临时仓库后直接提交，继承了 Windows runner 的 `core.autocrlf`；同一段
文本在 checkout/worktree 后变成 CRLF，断言看到的就不是 LF。`cbf608e5` 只给
`team-worktree.test.ts` 补了一次，`team-service.test.ts` 的另一套夹具仍留着同一形状，
说明这不是某条用例的问题，而是“Git 测试仓库怎么造”没有单一入口。

- ✅ daemon 测试需要仓库时，统一调用
  `apps/daemon/src/testing/git.ts` 的 `initializeGitRepository()`。它同时：
  用 `GIT_CONFIG_GLOBAL=devNull` 与 `GIT_CONFIG_NOSYSTEM=1` 隔离宿主配置，
  设置提交身份，并在仓库内固定 `core.autocrlf=false`、`core.eol=lf`。
- 机器检查：`apps/daemon/src/testing/git.test.ts` 钉住仓库配置和提交内容；
  `tests/platform-compat.test.ts` 扫描 `apps/daemon/src/**/*.test.ts`，禁止再写裸
  `git init` / `execFileSync('git', ['init', ...])`，报错直接点名共享夹具。

新增会创建 Git 仓库的测试时，先把它的特殊需求加进共享夹具，不要在测试文件里复制一份；
否则下一次宿主 Git 配置差异仍只会先在 Windows CI 上炸。

## 怎么新增一个平台分支

1. **先问**：这个分支能不能靠注入参数表达（像 `spawn-target.ts` 的
   `platform: 'win32'`），而不是读 `process.platform`？
2. 分支点收口在 agent-core 或明确标注"这是合法的平台分支"的文件，
   **不要**散进适配器。
3. 注释写"为什么需要"（哪个平台、什么行为不同、不分支会怎样）。
4. 如果适配器里真的躲不掉平台判断，`tests/platform-compat.test.ts` 会拦——
   把分支挪到对的地方，而不是往扫描名单里塞例外。
