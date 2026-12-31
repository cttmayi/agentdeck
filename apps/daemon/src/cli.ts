#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { mkdir, readdir, rename, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { openDaemonLog } from './daemon-log.ts'
import { DEFAULT_SETTINGS_FILE, readSettingsFile } from './settings-file.ts'
import { repoFile } from './repo-root.ts'
import {
  DEFAULT_PROFILE,
  checkChannel,
  isValidProfileName,
  profilePaths,
  readChannel,
  writeChannel,
} from './profile.ts'
import { startDaemon, type DaemonHandle } from './server.ts'
import {
  defaultSkillsRoot,
  defaultSkillsMineRoot,
  defaultAsrRoot,
  defaultWorkRoot,
  fallbackWorkRoot,
  migrateLegacyWorkRoot,
} from './workdir.ts'
import {
  SANDBOX_PRESETS,
  parseSandboxMode,
  sandboxPresetFor,
  type SandboxMode,
} from '@agentdeck/agent-core'
import { DEFAULT_GITHUB_PROXY, resolveGithubProxy } from '@agentdeck/skill-source'
import type { LocalSkillDirCandidate } from './local-skill-dirs.ts'
import { APP_UPDATE_READY_ENV } from './app-update-swap.ts'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'
import { createDataBackup, restoreDataBackup } from './data-backup.ts'

/**
 * CLI 入口。
 *
 * 命令面刻意保持最小（FR-RUNTIME-05）：首版只要
 * `agentdeck daemon start` 能起来、能打印地址、能打开浏览器。
 * 参数面越窄，出错空间越小。
 */

/** 固定端口（FR-BRIDGE-14）——随机端口会让"页面怎么找到 daemon"变成一道猜谜。 */
export const DEFAULT_PORT = 4517

export const DEFAULT_DATA_DIR = join(homedir(), '.agentdeck', 'data')

interface CliOptions {
  port: number
  dataDir: string
  open: boolean
  serveOnly: boolean
  /** 只允许 remote 频道把只读远端目录开放到局域网。 */
  allowLan: boolean
  /** 可选沙箱模式（M4）。 */
  sandboxMode: SandboxMode
  /**
   * `--verify-runtime <key>`：只做探测并报告，**不起服务**。
   *
   * 用 `'all'` 表示列出全部 runtime 的验证状态。
   */
  verifyRuntime: string | null
  /** `--doctor <key>`：只读自检（目前只有 codex），不起服务。 */
  doctor: string | null
  /** `--backup <路径>`：离线打包数据目录，不起服务。 */
  backupPath: string | null
  /** `--restore <路径>`：校验并恢复离线备份，要求 daemon 未占用数据目录。 */
  restorePath: string | null
  /**
   * 覆盖 CLI 可执行文件路径。
   *
   * 探测失败时（CLI 装在 PATH 之外）用它，命令与探测**共用同一个值**——
   * 否则会出现"探测的是 A、跑的是 B"这种最难查的不一致。
   */
  executablePath: string | null
  /** 用哪个 runtime 起服务（缺省 claude）。 */
  runtimeKey: string | null
  /**
   * 工作区根目录的显式覆盖（D27）。
   *
   * 缺省是**数据目录之内的 `work/`**——数据目录是这个应用唯一的根，
   * 所以 `--data-dir` 一给出，所有产物的位置都确定了。
   * 想把它单独放到一块盘上时用这个。
   */
  workRoot: string | null
  /**
   * 技能内容的落点根目录（2026-10）。
   *
   * 缺省 `~/.agentdeck/skills`（可见、可预期），与 `--work-root` 同一层次的
   * 产品决定——技能正文是使用者会去翻、会去改的东西。要放别处用这个。
   */
  skillsRoot: string | null
  /**
   * 使用者提炼技能的落点根目录（D80）。缺省 `~/.agentdeck/skills-mine`——
   * 与安装根物理分离，且这个根是 git 仓库（平台自动 commit）。要放别处用这个。
   */
  skillsMineRoot: string | null
  /**
   * ★ 分批第 277 批：语音（离线口述）的落点根。
   *
   * 缺省 `~/.agentdeck/asr`——与 `--skills-root` 同一层次：词表是人会去加词的东西、
   * 模型是人会想看到"下到哪儿了"的东西，都不该藏进数据目录。
   */
  asrRoot: string | null
  /**
   * 语音模型的上游基址。
   *
   * 不给的时候由 `--github-proxy` 决定是否先走加速器；再次回退官方 GitHub release。
   * 显式给了这一个参数就只用它、不回落（内网镜像 / 离线包）。
   */
  asrModelBase: string | null
  /** GitHub 加速器（第三方，默认 null = 直连；见 server.ts 的 `DaemonOptions.githubProxy`）。 */
  githubProxy: string | null
  /**
   * ★ D426：**夹具专用**——把「本机目录里的技能」扫的那几个目录指到别处。
   *
   * 为什么必须有一个口子：那段数据是从**使用者的家目录**扫出来的（`~/.claude/skills`
   * 这种），而探针要断言"列出来了 / 装进来了 / 同名取最近修改的那份"，就必须自己造
   * 夹具目录。没有这个口子，判据只能依赖跑探针那台机器上恰好装了什么——那种判据迟早
   * 在别人机器上红，而且红的原因与被测的东西无关。
   *
   * 真实 daemon 永远不带（与 `--allow-builtin-edits` 同一类）。
   */
  skillScanDirs: LocalSkillDirCandidate[] | null
  /** ★ 分批第 190 批：夹具专用（允许改内置 agent；默认关，真实 daemon 不带）。 */
  allowBuiltinEdits: boolean
  keepInterruptedWorkflows: boolean
  /**
   * **调试视图**：界面上显示短 id（`#XXXXXXXX`，D289）这类只给我和你对话时用的东西。
   *
   * 为什么要有这个开关（D349）：短 id 是**为了"跟你说一个东西"**才出现的——日常用一个
   * 聊天/任务只认名字与时间，多一格子噪声。但删掉它就把"说一个 id 让你去挖"这条路
   * 断了，所以做成**默认关、带 `--debug` 起 daemon 才显示**。
   */
  debug: boolean
  /**
   * 换一份「安装清单」（安装页「从目录安装」读取的本地来源 JSON）。
   *
   * 缺省是仓库根 `data/catalog/skills.json` 的 GitHub raw 地址（D460：数据与主程序分离，
   * 跟随 `--github-proxy`）；给本地路径则直接读盘、不联网——见 `skill-list.ts`。
   * 给了就用给的，**不回落**：清单路径写错时界面会明确报错，而不是悄悄用默认那份。
   */
  skillListPath: string | null
  /** 设置文件的路径（默认 `~/.agentdeck/settings.json`；测试/探针指到临时目录）。 */
  settingsPath: string
  /** ★★ D540：这次用的频道（`default` / `dev` / 自造）。 */
  profile: string
  /** 数据目录是不是显式给的（频道校验据此决定"拒绝"还是"只警告"）。 */
  dataDirExplicit: boolean
  /**
   * 调 GitHub 用的 token：**环境变量 > 设置文件**。
   *
   * ⚠️ 没有对应旗标：token 写在命令行上会进 shell 历史与 `ps`。仓库里另一处
   *    `AGENTDECK_GITHUB_TOKEN` 的读法也统一到这里（`server.ts` 只在没传时兜底）。
   */
  githubToken: string | null
}

const SANDBOX_PRESETS_HELP = SANDBOX_PRESETS.map((preset) => preset.id).join(' | ')

/**
 * 命令行旗标的**唯一真相**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要把它单独抽出来
 * ══════════════════════════════════════════════════════════════════
 *
 * 抽出来之前，`HELP` 文本与这里的 `options` 是**两处各写一遍**，于是
 * "帮助里承诺了某个旗标、但程序根本不认"完全可能发生，而且**没有任何
 * 东西会发现**——`parseArgs` 配了 `strict: false`，不认识的旗标会被
 * 静默忽略（这本身是对的，为了容忍 `daemon start` 这类位置参数）。
 *
 * 凑巧的是我在写 `--verify-runtime` 的提示时**当场就犯了这个错**：
 * 让使用者"用 `--executable` 指定完整路径"，而那个旗标那时并不存在。
 *
 * 所以现在让两者可被**机器比对**：测试会断言 `HELP` 里出现的每一个
 * `--flag` 都在本表里。承诺与实现之间不再隔着人眼。
 */
export const CLI_OPTIONS = {
  port: { type: 'string', short: 'p' },
  /**
   * ★★ D540：**频道**（`default` / `dev` / 自造的名字）。
   *
   * 一个开关推出数据目录 / 工作区 / 技能根 / 提炼根 / 语音根 / 端口——让"开发版"与
   * "安装版"默认不抢同一套落点（共用的话：工作区跨进程不串行、技能根互相踩、迁移单向）。
   * `default` 的落点与以前逐字相同（不惊动现有数据）。详见 `profile.ts` 文件头。
   */
  profile: { type: 'string' },
  'allow-lan': { type: 'boolean' },
  'data-dir': { type: 'string' },
  'no-open': { type: 'boolean' },
  'serve-only': { type: 'boolean' },
  sandbox: { type: 'string' },
  'verify-runtime': { type: 'string' },
  doctor: { type: 'string' },
  backup: { type: 'string' },
  restore: { type: 'string' },
  executable: { type: 'string' },
  'runtime-key': { type: 'string' },
  'work-root': { type: 'string' },
  'skills-root': { type: 'string' },
  'skills-mine-root': { type: 'string' },
  /**
   * ★ 分批第 277 批：语音（离线口述）的落点与模型来源。
   * `--asr-root` 与 `--skills-root` 同一层次（可见、可预期的家目录），
   * `--asr-model-base` 是"钉死一个上游、不要内建回退链"的那条路（内网镜像、离线包）。
   */
  'asr-root': { type: 'string' },
  'asr-model-base': { type: 'string' },
  'github-proxy': { type: 'string' },
  /**
   * ★ 分批第 190 批：**夹具专用**——允许改内置 agent（默认不许）。
   * 只有探针/夹具的一次性 daemon 会带它；真实 daemon 永远不带。
   */
  /**
   * ★ D426：**夹具专用**——「本机目录里的技能」扫哪几个目录。
   * 形如 `claude=/tmp/a,codex=/tmp/b`（id=绝对路径，逗号分隔）。
   */
  'skill-scan-dirs': { type: 'string' },
  'allow-builtin-edits': { type: 'boolean' },
  /**
   * ★ **夹具专用**：启动时不对账上个进程留下的编排运行（D415 的反面）。
   * 只有探针那种一次性 daemon 会带它——它要先落一条 `waiting-human` 的夹具再重启 daemon
   * 让新进程读进来，而对账会在那一刻把夹具标成失败（`tasks.wfRunGateCard` 因此一直红）。
   */
  'keep-interrupted-workflows': { type: 'boolean' },
  /** ★ D349：调试视图（界面上显示短 id 等）。默认关。 */
  debug: { type: 'boolean' },
  'skills-catalog': { type: 'string' },
  'settings': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

/**
 * ★ D426：解析 `--skill-scan-dirs`（`claude=/tmp/a,agents=/tmp/b`）。
 *
 * ⚠️ 格式错就**报错退出**（与 `--sandbox` / `--github-proxy` 同一口径）：一个拼错的
 *   夹具路径静默变成"空扫描表"时，探针会红，而红的原因看起来与被测的界面毫无关系。
 */
function parseSkillScanDirs(raw: unknown): LocalSkillDirCandidate[] | null {
  if (typeof raw !== 'string') return null
  const out: LocalSkillDirCandidate[] = []
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim()
    if (trimmed === '') continue
    const eq = trimmed.indexOf('=')
    const id = eq === -1 ? '' : trimmed.slice(0, eq).trim()
    const value = eq === -1 ? '' : trimmed.slice(eq + 1).trim()
    if (id === '' || value === '') {
      throw new Error(`--skill-scan-dirs 格式不对：${trimmed}（形如 claude=/tmp/fixture-claude）`)
    }
    const normalizedValue = normalizePathInput(value)
    if (!isAbsolutePathInput(normalizedValue)) {
      throw new Error(`--skill-scan-dirs 的路径必须是绝对路径：${trimmed}`)
    }
    out.push({ id, path: normalizedValue })
  }
  return out.length === 0 ? null : out
}

/**
 * `--github-proxy` 的值是**可选**的（裸写 = 用默认加速器），而 `node:util` 的
 * `parseArgs` 会把**紧跟其后的旗标**当成它的值（`--github-proxy --port 9` ⇒ 值变成
 * `'--port'`，端口那项就丢了）。所以先把它补成明确的值，再交给 parseArgs。
 *
 * ★ 这条不是防御性编程：daemon 的帮助里就写着"裸写就用默认值"，而 `--github-proxy --port`
 *   这种组合是**最自然**的打法（先想起加速器，再想起端口）。
 */
function fillOptionalValueFlag(
  argv: readonly string[],
  flag: string,
  fallback: string,
): string[] {
  const out = [...argv]
  const idx = out.indexOf(flag)
  if (idx === -1) return out
  const next = out[idx + 1]
  if (next === undefined || next.startsWith('-')) out.splice(idx + 1, 0, fallback)
  return out
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: fillOptionalValueFlag(argv, '--github-proxy', DEFAULT_GITHUB_PROXY),
    options: CLI_OPTIONS,
    allowPositionals: true,
    strict: false,
  })

  // ══════════════════════════════════════════════════════════════════
  // `--` 必须**明确拒绝**，不能静默当成位置参数
  // ══════════════════════════════════════════════════════════════════
  //
  // `parseArgs` 遇到 `--` 就把它之后的一切都当位置参数。而
  // `pnpm run daemon -- --port 4517` 这种写法**极其常见**，于是所有选项
  // 都被悄悄忽略、回落到默认值。
  //
  // 为什么这不能忍——两个真实的后果：
  //
  //   1. `--data-dir` 被忽略 ⇒ daemon 写到**别的目录**去，使用者却以为
  //      数据在那里（实测撞到的就是这个：它去建 `~/.agentdeck` 了）；
  //   2. `--sandbox workdir-write` 被忽略 ⇒ 沙箱**根本没开**，而使用者
  //      以为自己被保护着。这正是本项目反复在防的那种失败：**把安全感
  //      本身变成假的**。
  //
  // 端口那个例子还会更隐蔽：`--port 4517` 恰好等于默认值，所以看不出任何异常。
  const ddIdx = argv.indexOf('--')
  if (ddIdx !== -1) {
    throw new Error(
      `检测到 \`--\`：它之后的选项会被当成位置参数而**全部被忽略**。` +
        `pnpm 会把 \`pnpm run daemon -- --port 4517\` 里的 \`--\` 一并传给本程序，` +
        `所以请直接写 \`pnpm run daemon --port 4517\`（去掉那个 \`--\`）。` +
        `这里选择报错而不是静默回落到默认值——那会让你以为选项生效了。`,
    )
  }

  /*
   * ★★ D540：**频道先算出来**——它压过 `settings.json`（理由见 `profile.ts` 文件头：
   *   设置文件里写死一个 `dataDir` 会让 `--profile dev` **静默失效**）。
   * 优先级：显式旗标 > `--profile` / `AGENTDECK_PROFILE` 派生 > settings.json > 内置默认。
   */
  const profileRaw =
    typeof values['profile'] === 'string'
      ? values['profile']
      : (process.env['AGENTDECK_PROFILE'] ?? '')
  const profile = profileRaw.trim() === '' ? DEFAULT_PROFILE : profileRaw.trim()
  if (!isValidProfileName(profile)) {
    throw new Error(
      `--profile 名字不合法：${JSON.stringify(profileRaw)}（小写字母/数字/连字符/下划线，≤32 字）`,
    )
  }
  const derived = profilePaths(profile)
  const profileGiven = profile !== DEFAULT_PROFILE
  const allowLan = values['allow-lan'] === true
  if (allowLan && profile !== 'remote') {
    throw new Error('--allow-lan 只能配合 --profile remote 使用')
  }

  const portRaw = values['port']
  const port =
    portRaw === undefined ? (profileGiven ? derived.port : DEFAULT_PORT) : Number(portRaw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口不合法：${String(portRaw)}`)
  }

  /*
   * ★★ D462：`~/.agentdeck/settings.json`（"这台机器的源与路径"）。
   *
   * 优先级**只在这里写一次**：**旗标 > 环境变量 > 设置文件 > 内置默认**。
   * 读失败会抛（坏 JSON / 类型不对），由外层打印；"不认识的键"只警告不拦启动。
   */
  const settingsPath =
    typeof values['settings'] === 'string' ? values['settings'] : derived.settingsPath
  const fileSettings = readSettingsFile(settingsPath, (message) => process.stderr.write(`[警告] ${message}\n`))

  const dataDirRaw = values['data-dir']

  // 沙箱模式**严格校验**：写错了就报错退出，而不是悄悄退回 none。
  // 一个拼错的 --sandbox 参数不该让使用者以为沙箱开着。
  const sandboxRaw = values['sandbox']
  const sandboxMode = sandboxRaw === undefined ? 'none' : parseSandboxMode(String(sandboxRaw))
  if (sandboxMode === null) {
    throw new Error(
      `--sandbox 取值不合法：${String(sandboxRaw)}（可选档位：${SANDBOX_PRESETS_HELP}；兼容值：none | workdir-write）`,
    )
  }

  const verifyRaw = values['verify-runtime']
  const backupPath = typeof values['backup'] === 'string' ? values['backup'] : null
  const restorePath = typeof values['restore'] === 'string' ? values['restore'] : null
  if (backupPath !== null && restorePath !== null) {
    throw new Error('--backup 与 --restore 不能同时使用')
  }

  const pick = (flagValue: unknown, derivedValue: string, fileValue: string | null | undefined): string =>
    typeof flagValue === 'string'
      ? flagValue
      : profileGiven
        ? derivedValue
        : (fileValue ?? derivedValue)

  return {
    port,
    profile,
    /** 数据目录是不是**显式**给的（频道校验据此决定"拒绝"还是"只警告"）。 */
    dataDirExplicit: typeof dataDirRaw === 'string',
    dataDir: pick(dataDirRaw, derived.dataDir, fileSettings.dataDir),
    open: values['no-open'] !== true,
    serveOnly: values['serve-only'] === true,
    allowLan,
    sandboxMode,
    verifyRuntime: typeof verifyRaw === 'string' ? verifyRaw : null,
    doctor: typeof values['doctor'] === 'string' ? values['doctor'] : null,
    backupPath,
    restorePath,
    executablePath: typeof values['executable'] === 'string' ? values['executable'] : null,
    runtimeKey: typeof values['runtime-key'] === 'string' ? values['runtime-key'] : null,
    workRoot: pick(values['work-root'], derived.workRoot, fileSettings.workRoot),
    skillsRoot: pick(values['skills-root'], derived.skillsRoot, fileSettings.skillsRoot),
    asrRoot: pick(values['asr-root'], derived.asrRoot, null),
    asrModelBase:
      typeof values['asr-model-base'] === 'string'
        ? values['asr-model-base']
        : (fileSettings.asrModelBase ?? null),
    skillsMineRoot: pick(
      values['skills-mine-root'],
      derived.skillsMineRoot,
      fileSettings.skillsMineRoot,
    ),
    // ⚠️ 校验**严格**（与 --sandbox 同一个口径）：写错了就报错退出，而不是
    //    悄悄直连——"我以为走了加速器"与"我以为沙箱开着"是同一类假安全感。
    //    裸写旗标 ⇒ `DEFAULT_GITHUB_PROXY`（`fillOptionalValueFlag` 已经补好值）；
    //    `--github-proxy off` ⇒ 直连。判据在共用包里的 `resolveGithubProxy`。
    //    ⚠️ **只认旗标**：环境变量只对同步工具有效（守护进程的配置应当写在命令行上，
    //    而不是靠 shell 里恰好 export 了什么）。
    githubProxy: resolveGithubProxy(
      typeof values['github-proxy'] === 'string'
        ? { flagValue: values['github-proxy'] }
        : {},
    ),
    skillListPath:
      typeof values['skills-catalog'] === 'string'
        ? values['skills-catalog']
        : (fileSettings.skillsCatalogUrl ?? null),
    /** ★ 分批第 190 批：夹具专用（允许改内置 agent）。真实使用永远不带。 */
    skillScanDirs: parseSkillScanDirs(values['skill-scan-dirs']),
    allowBuiltinEdits: values['allow-builtin-edits'] === true,
    keepInterruptedWorkflows: values['keep-interrupted-workflows'] === true,
    /** ★ D349：调试视图（界面上显示短 id 等）。默认关。 */
    debug: values['debug'] === true,
    /*
     * GitHub token 的优先级：**环境变量 > 设置文件**（这里没有旗标——token 不该出现在
     * 命令行里，`ps` 与 shell 历史都会记下来）。两处都没有就 null。
     */
    githubToken: process.env['AGENTDECK_GITHUB_TOKEN'] ?? fileSettings.githubToken ?? null,
    settingsPath,
  }
}

export const HELP = `agentdeck —— 本机 AI 工作台

用法：
  agentdeck [daemon start] [选项]

选项：
  -p, --port <端口>     本地端口（默认 ${DEFAULT_PORT}）
      --data-dir <路径> 数据目录（默认 ${DEFAULT_DATA_DIR}）
      --profile <名字>  频道：一处推出数据目录/工作区/技能根/语音根/端口（D540）。
                        default = 上面这些默认值；dev = 4519 + ~/.agentdeck/dev/**
                        + ~/agentdeck-workspace-dev。开发版与安装版同时跑就用它。
      --allow-lan       只对 remote 频道有效：让 4518 在局域网提供只读远端目录；
                        其他接口仍只允许服务器本机访问。
      --no-open         启动后不自动打开浏览器
      --serve-only      只起服务，不打开浏览器（等价于 --no-open）
      --sandbox <档位>  ${SANDBOX_PRESETS_HELP}（默认 unrestricted）
                        unrestricted 以 daemon 用户的完整权限执行；
                        workspace-write 只允许写工作目录、临时目录与 CLI 状态目录。
                        这不是安全边界，只挡误操作；仅支持 macOS/Linux。
                        缺工具（sandbox-exec / bwrap）时起 run 会明确报错，
                        不会静默退回无限制执行。兼容旧值 none / workdir-write。
      --executable <路径>  覆盖 CLI 可执行文件路径（探测与执行共用同一个值）
      --runtime-key <key>  用哪个 runtime 起服务（默认 claude）
      --work-root <路径>   工作区根目录（默认 ~/agentdeck-workspace）
      --skills-root <路径> 技能内容的落点（默认 ~/.agentdeck/skills）。
                        技能正文与支持文件存成真文件放在这里，**改文件就生效**。
      --skills-mine-root <路径> 提炼技能的落点（默认 ~/.agentdeck/skills-mine，D80）。
      --asr-root <路径>    语音（离线口述）的落点（默认 ~/.agentdeck/asr：词表/设置/模型）。
      --asr-model-base <URL> 语音模型的上游基址（默认直连官方 release；启用 --github-proxy 后代理优先；给了就只用它）。
                        与安装根物理分离，平台自动 git commit（可回退）。
      --settings <路径>  这台机器的设置文件（默认 ${DEFAULT_SETTINGS_FILE}）。
                        里面放「源与路径」：skillsCatalogUrl / githubToken /
                        asrModelBase / dataDir / workRoot / skillsRoot /
                        skillsMineRoot。优先级：旗标 > 环境变量 > 该文件 > 默认值。
      --skills-catalog <url|path>  「安装清单」从哪儿取（安装页「从目录安装」
                        读取的本地来源 JSON）。默认取本仓库 GitHub 上的
                        data/catalog/skills.json（raw 地址，**跟随 --github-proxy**）；
                        给本地路径则直接读盘、不联网（开发/测试用这个）。
      --github-proxy [地址] 从 GitHub 装 skill、取上面那份清单、下载语音模型时走**加速器**
                        （默认直连；语音模型仅在启用时加入代理来源，仍可回退官方 release）。
                        ⚠️ 它是**第三方**：能看也能改转发过来的内容，所以默认不用、
                        只在显式指定时启用；凭证**不会**交给它。
                        **不带地址就用 https://gh-proxy.org**（裸写这个旗标即可）。
                        例：--github-proxy            （= gh-proxy.org）
                            --github-proxy https://别的加速器
                            --github-proxy off        （这次直连）
      --skill-scan-dirs <id=路径,...>
                        **夹具专用**：技能页「本机目录里的技能」扫哪几个目录
                        （默认 ~/.claude/skills、~/.codex/skills、~/.agents/skills）。
                        形如 claude=/tmp/fixture/claude,agents=/tmp/fixture/agents。
                        只有探针/测试脚手架起的一次性 daemon 才该带它。
      --allow-builtin-edits
                        **夹具专用**：允许改内置 agent（默认不许——内置 agent 只读）。
                        只有探针/测试脚手架起的一次性 daemon 才该带它。
      --keep-interrupted-workflows
                        **夹具专用**：启动时**不对账**上个进程留下的编排运行
                        （默认照 D415 一律标成失败 + 写清理由）。带它是因为夹具要先
                        落一条「等人确认」的记录再重启 daemon 让它读进来——对账会在
                        那一刻把夹具自己标成失败。真实 daemon 永远不带。
      --debug           调试视图：界面上显示短 id（每个聊天/任务/技能/编排/定时任务/
                        智能体那一格 #XXXXXXXX，点一下复制完整 id）。
                        默认**不显示**——日常靠名字与时间认东西，那一格是噪声；
                        要"说一个 id 让你去挖"时才带这个旗标起 daemon。
      --verify-runtime <key|all>
                        只探测并报告 CLI 的版本验证状态（FR-CLI-07），不起服务。
                        它**不会**替你宣称"已验证"——真实端到端验证要你自己跑。
      --doctor <key>
                        这台机器上这个 runtime 到不到底能不能通（目前只有 codex）：
                        打印环境与代码页、可执行文件与起法、CLI 版本输出的**原始字节**
                        （UTF-8 / GBK 两种读法，乱码就看这个）、~/.codex 两个配置文件的
                        编码（BOM / UTF-16）、真跑一遍复制逻辑（落临时目录）、
                        再起一次「codex app-server」做 initialize 握手。
                        **只读、免费**：不跑 turn、不改你的配置、不碰受管目录。
      --backup <路径>
                        离线把整个数据目录打成可校验的 .tar.gz，不起服务。
                        包含 db、agents、triggers、workflows、workflow-runs 等数据，
                        排除 lock 与 tmp/；工作区和外部技能目录按文档另行备份。
      --restore <路径>
                        校验备份清单、每个文件的大小与 SHA-256 后恢复数据目录。
                        必须先停止 daemon；原数据目录会移走保留，供手动回退。
  -h, --help            显示本帮助

说明：
  界面与接口都由本进程在回环地址上托管，因此页面与接口同源。
  另有 daemon 停止方式：Ctrl-C。
`

/** 打开系统默认浏览器。失败不影响服务（使用者可以手点 URL）。 */
export function openBrowser(url: string): void {
  const platform = process.platform
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url]

  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true })
    child.on('error', () => {
      /* 打不开就让使用者自己点 */
    })
    child.unref()
  } catch {
    /* 同上 */
  }
}

/**
 * 改名（2026-09：alpha-helper → agentdeck）之后的数据目录迁移。
 *
 * 与 `migrateLegacyWorkRoot`（`workdir.ts`）同一套"只在完全安全的情况下搬"的
 * 规矩：
 *
 *   - 新目录（`~/.agentdeck/data`）不存在，或只是个空目录（**绝不覆盖**——
 *     那可能正是使用者手动指定的数据目录）；
 *   - 旧目录（`~/.alpha-helper/data`）存在且非空（没东西可搬就不搬）；
 *   - `rename` 成功（同盘是原子的；跨盘会 EXDEV，此时只警告、不删源）。
 *
 * 只在**用默认数据目录**（没给 `--data-dir`）时调用——显式指定 `--data-dir`
 * 的人是在指一块他自己的地盘，不该被悄悄搬走。
 */
export async function migrateLegacyDataDir(input: {
  dataDir: string
  /** 旧数据目录。缺省是改名前的默认位置（可注入以便测试）。 */
  legacyDataDir?: string
  onInfo?: (message: string) => void
  onWarn?: (message: string) => void
}): Promise<'moved' | 'skipped' | 'failed'> {
  const info = input.onInfo ?? ((): void => {})
  const warn = input.onWarn ?? ((): void => {})
  const legacyDataDir = input.legacyDataDir ?? join(homedir(), '.alpha-helper', 'data')
  const { dataDir } = input

  if (legacyDataDir === dataDir) return 'skipped'

  let legacyEntries: string[]
  try {
    legacyEntries = await readdir(legacyDataDir)
  } catch {
    return 'skipped' // 旧目录不存在：全新安装，没什么可搬
  }
  if (legacyEntries.length === 0) return 'skipped'

  const targetEntries = await readdir(dataDir).catch(() => null)
  if (targetEntries !== null && targetEntries.length > 0) {
    // 新目录已经有东西了：那是使用者的地盘，什么都不碰
    warn(
      `数据目录已经是 ${dataDir}，但旧目录 ${legacyDataDir} 里还有 ${legacyEntries.length} 项，` +
        `因为新目录非空所以没有搬。旧目录里的内容没有丢，需要的话自行合并。`,
    )
    return 'skipped'
  }

  try {
    await mkdir(dirname(dataDir), { recursive: true })
    // 新目录刚才可能是"存在但是空的"，rename 到一个已存在的空目录在 POSIX 下
    // 会失败（ENOTEMPTY/EEXIST 视实现），所以先把它去掉
    if (targetEntries !== null) await rmdir(dataDir).catch(() => undefined)
    await rename(legacyDataDir, dataDir)
  } catch (err) {
    // ⚠️ 这里只警告、**不删源**：搬不动就维持原样，旧目录仍然可用
    warn(
      `数据目录迁移失败（${legacyDataDir} → ${dataDir}）：${(err as Error).message}。` +
        `旧内容原样保留，新任务会使用新位置。`,
    )
    return 'failed'
  }

  info(`数据目录已迁移：${legacyDataDir} → ${dataDir}（${legacyEntries.length} 项）`)
  return 'moved'
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(HELP)
    return 0
  }

  let options: CliOptions
  try {
    options = parseCliArgs(argv)
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${HELP}`)
    return 2
  }

  // --verify-runtime 是**只读探测**，不起服务、不碰数据目录。
  // 放在这里而不是起完服务再问，是因为它的用途恰恰是"服务起不来/行为可疑时
  // 先看看 CLI 到底是什么版本"。
  if (options.verifyRuntime !== null) {
    const { renderVerifyReport, verifyAllRuntimes, verifyRuntime } = await import('./verify-runtime.ts')
    try {
      const reports =
        options.verifyRuntime === 'all'
          ? await verifyAllRuntimes(options.executablePath ?? undefined)
          : [await verifyRuntime(options.verifyRuntime, options.executablePath ?? undefined)]
      process.stdout.write(renderVerifyReport(reports))
      // ★ 退出码反映的是"**探测**是否成功"，不是"是否已验证"。
      //   用退出码宣称"验证通过"会让 CI 里一条命令就假装完成了人工验证。
      const probed = reports.every((r) => r.found)
      return probed ? 0 : 1
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  if (options.backupPath !== null || options.restorePath !== null) {
    try {
      const version = ((): string | null => {
        try {
          const raw = readFileSync(repoFile('package.json'), 'utf8')
          const value = (JSON.parse(raw) as { version?: unknown }).version
          return typeof value === 'string' ? value : null
        } catch {
          return null
        }
      })()
      if (options.backupPath !== null) {
        const summary = await createDataBackup({
          dataDir: options.dataDir,
          archivePath: options.backupPath,
          applicationVersion: version,
        })
        process.stdout.write(
          `✓ 已备份 ${summary.fileCount} 个文件（${summary.totalBytes} 字节）\n` +
            `  归档：${summary.archivePath}\n` +
            `  SHA-256：${summary.archiveSha256}\n` +
            (summary.skipped.length === 0
              ? ''
              : `  ⚠️ 跳过 ${summary.skipped.length} 个符号链接/特殊文件：${summary.skipped
                  .map((item) => item.path)
                  .join(', ')}\n`),
        )
        return 0
      }
      const restored = await restoreDataBackup({
        archivePath: options.restorePath!,
        dataDir: options.dataDir,
      })
      process.stdout.write(
        `✓ 已恢复 ${restored.restoredFiles} 个文件（${restored.restoredBytes} 字节）\n` +
          `  数据目录：${restored.dataDir}\n` +
          (restored.previousDataDir === null
            ? ''
            : `  原目录已保留：${restored.previousDataDir}\n`),
      )
      return 0
    } catch (err) {
      process.stderr.write(`备份/恢复失败：${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  /**
   * ★ 分批第 42 批：`--doctor codex` —— "这台机器上 codex 到底通不通"。
   *
   * 使用者在 Windows 上报了「codex 执行失败」与「输出乱码」两件事，这两件在我这台
   * macOS 上都复现不了，而自动化测试禁止调真实 CLI（NFR-T-01）。于是给它一个
   * **人工入口**：只读、免费（不跑 turn）、可整段复制粘贴。
   */
  if (options.doctor !== null) {
    if (options.doctor !== 'codex') {
      process.stderr.write(
        `--doctor 目前只做了 codex（收到：${options.doctor}）。` +
          `claude / generic 的同类自检还没写——不要假装它支持。\n`,
      )
      return 2
    }
    const { cleanupDoctorReport, renderCodexDoctorReport, runCodexDoctor } = await import(
      './codex-doctor.ts'
    )
    try {
      const report = await runCodexDoctor({
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      })
      process.stdout.write(renderCodexDoctorReport(report))
      await cleanupDoctorReport(report)
      // 退出码 = "自检是否全部通过"。它**不**代表"codex 已在你的任务里验证过"
      // （那要真跑一条任务），所以帮助里说清楚了这两件事的区别。
      return report.checks.every((c) => c.ok) ? 0 : 1
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  let daemon: DaemonHandle
  let requestUpdateRestart: (() => void) | null = null
  try {
    // ══════════════════════════════════════════════════════════════════
    // 工作目录放哪 —— 到这里才决定，因为这是**面向使用者的产品决定**
    // ══════════════════════════════════════════════════════════════════
    //
    // `startDaemon` 的兜底是数据目录之内的 `work/`（自洽、不碰家目录）。
    // 但只要是人自己在跑 agentdeck，缺省就该是一块**看得见**的地方：
    // 工作目录装的是 agent 真正的产出，使用者要用 Finder 打开、要在终端里
    // `cd` 进去。藏在 `~/.agentdeck/data/work/` 里等于找不到。
    const workRoot = options.workRoot ?? defaultWorkRoot()

    // 技能内容的落点与工作目录同一层次的判断：**面向使用者的产品决定**在
    // CLI 这一层（可见、可预期的家目录），核心层只留自洽的兜底
    // （`fallbackSkillsRoot`，数据目录之内、绝不碰家目录）。
    const skillsRoot = options.skillsRoot ?? defaultSkillsRoot()
    // 使用者提炼技能（D80）的可见默认根：`~/.agentdeck/skills-mine`——与安装根
    // **物理分离**且 git 化（平台自动 commit）。测试可覆盖（NFR-T-01）。
    const skillsMineRoot = options.skillsMineRoot ?? defaultSkillsMineRoot()
    /**
     * ★ 分批第 277 批：语音（离线口述）的落点。
     *
     * 与 skills 同一层次的判断：模型文件（`models/`）是人会想去看"下到哪儿了"的东西，
     * 设置（`settings.json`）是人会想去调的东西——都该在**看得见**的地方，而不是数据目录里。
     * 核心层的兜底是 `<dataDir>/asr`（自洽、不碰家目录，测试与嵌入式调用用它）。
     */
    const asrRoot = options.asrRoot ?? defaultAsrRoot()

    // ★ 只有用默认位置时才迁移旧目录。
    //
    //   显式给了 `--work-root` 的人是在指定一块**他自己的**地盘（某个项目、
    //   某块盘）。往那里搬历史目录是没人要求过的副作用——他指定什么就该是
    //   什么。
    if (!options.workRoot) {
      await migrateLegacyWorkRoot({
        legacyRoot: fallbackWorkRoot(options.dataDir),
        workRoot,
        onInfo: (m) => process.stdout.write(`${m}\n`),
        onWarn: (m) => process.stderr.write(`[警告] ${m}\n`),
      })
    }

    // ★ 只有用默认数据目录时才迁移旧目录。显式给 `--data-dir` 的人指定的是
    //   他自己的地盘，不该被悄悄搬走。
    if (options.dataDir === DEFAULT_DATA_DIR) {
      await migrateLegacyDataDir({
        dataDir: options.dataDir,
        onInfo: (m) => process.stdout.write(`${m}\n`),
        onWarn: (m) => process.stderr.write(`[警告] ${m}\n`),
      })
    }

    /*
     * ★★ D540：**频道校验**——这个数据目录是不是"本频道"的。
     *
     * 三条规则见 `profile.ts` 的 `checkChannel`：没标记（老目录）放行；**频道不符**时
     * 自动派生的一律**拒绝**（多半是配错了 profile / 指到了另一个频道的目录，而两个版本共用
     * 同一个库会让迁移互相踩），显式 `--data-dir` 只警告；库里记的版本更新则警告（迁移不可逆）。
     * 放在开启 store **之前**：那时还没拿到锁，说一句就退出，什么都不动。
     */
    {
      // 频道标记只记"哪个版本写的"：`repoFile('package.json')` 一处读，不另开一份版本源
      const version = ((): string => {
        try {
          const raw = readFileSync(repoFile('package.json'), 'utf8')
          const v = (JSON.parse(raw) as { version?: unknown }).version
          return typeof v === 'string' ? v : 'unknown'
        } catch {
          return 'unknown'
        }
      })()
      const verdict = checkChannel({
        record: readChannel(options.dataDir),
        profile: options.profile,
        version,
        explicitDataDir: options.dataDirExplicit,
      })
      if (verdict.kind === 'refuse') {
        process.stderr.write(`[错误] ${verdict.message}\n`)
        return 1
      }
      if (verdict.kind === 'warn') process.stderr.write(`[警告] ${verdict.message}\n`)
      writeChannel(options.dataDir, options.profile, version)
    }

    /*
     * ★ D281：daemon 自己的输出也落一份文件——使用者把"日志"定义成**为 DEBUG 用**
     *   的东西，而过去这一半只在终端里（关掉终端就没了）。规矩见 `daemon-log.ts`：
     *   只写日志、按天切、留 7 天、写不进去不许影响启动。
     *
     * ⚠️ 终端输出**照旧保留**：日志文件是给"事后"看的，终端是给"现在"看的。
     */
    const daemonLog = await openDaemonLog({ dir: join(options.dataDir, 'logs', 'daemon') })
    daemon = await startDaemon({
      dataDir: options.dataDir,
      profile: options.profile,
      port: options.port,
      ...(options.allowLan ? { allowLan: true } : {}),
      sandboxMode: options.sandboxMode,
      ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      ...(options.runtimeKey ? { runtimeKey: options.runtimeKey } : {}),
      workRoot,
      skillsRoot,
      skillsMineRoot,
      asrRoot,
      ...(options.asrModelBase ? { asrModelBase: options.asrModelBase } : {}),
      ...(options.githubProxy ? { githubProxy: options.githubProxy } : {}),
      // ★ D462：token 来自环境变量或设置文件（命令行上不出现 token）
      ...(options.githubToken ? { githubToken: options.githubToken } : {}),
      ...(options.allowBuiltinEdits ? { allowBuiltinEdits: true } : {}),
      ...(options.keepInterruptedWorkflows ? { keepInterruptedWorkflows: true } : {}),
      ...(options.debug ? { debug: true } : {}),
      ...(options.skillListPath ? { skillListPath: options.skillListPath } : {}),
      // ★ D426：夹具把「本机目录里的技能」指到临时目录（真实 daemon 不传这个值）
      ...(options.skillScanDirs
        ? { skillDirCandidates: () => options.skillScanDirs as LocalSkillDirCandidate[] }
        : {}),
      appUpdate: {
        ...(options.githubProxy ? { githubProxy: options.githubProxy } : {}),
        requestRestart: () => {
          if (requestUpdateRestart === null) throw new Error('daemon 还在启动，暂时不能重启')
          requestUpdateRestart()
        },
      },
      onInfo: (m) => {
        process.stdout.write(`${m}\n`)
        daemonLog.info(m)
      },
      onWarn: (m) => {
        process.stderr.write(`[警告] ${m}\n`)
        daemonLog.info(`⚠️ ${m}`)
      },
    })
    process.stdout.write(`  日志：${daemonLog.path}（按天切，留 7 天）\n`)
    if (options.githubProxy) {
      // ★ 必须**大声说**：从这里开始，从 GitHub 装 skill 与下载语音模型都会先经过第三方主机，
      //   而它能看、也能改内容。这种事实不该只写在帮助文本里等人去读。
      process.stdout.write(
        `⚠️ GitHub 加速器已启用：${new URL(options.githubProxy).hostname}\n` +
          '   从 GitHub 装 skill、下载语音模型的请求都会经过它（第三方，能看也能改内容）；' +
          '凭证不会交给它。\n',
      )
    }
  } catch (err) {
    // 端口被占用之类的启动失败必须说清楚——静默换端口会让页面连不上
    process.stderr.write(
      `daemon 启动失败：${err instanceof Error ? err.message : String(err)}\n` +
        `提示：若端口 ${options.port} 被占用，可用 --port 指定别的端口。\n`,
    )
    return 1
  }

  // 工作目录要印出来：它是使用者会真的进去翻的地方，而"它在哪"不是一个
  // 能靠猜的东西（旧版本藏在 data/work 下面两层）。
  // 技能目录同理——2026-10 起技能正文是磁盘上的真文件，使用者会进去改它。
  process.stdout.write(
    `\nAgentDeck 已就绪\n` +
      (options.profile === DEFAULT_PROFILE ? '' : `  频道：${options.profile}\n`) +
      (options.allowLan
        ? '  共享：局域网只读远端目录；其他接口只允许服务器本机\n'
        : '') +
      `  地址：${daemon.url}\n  数据：${options.dataDir}\n` +
      `  工作目录：${daemon.workRoot}\n  技能目录：${daemon.skillsRoot}\n` +
      `  提炼技能目录：${daemon.skillsMineRoot}\n` +
      // ★ 分批第 277 批：语音的目录也印出来——模型会往下沉几十 MiB，
      //   "它到底放哪儿了"这个问题该在启动横幅里就有答案。
      `  语音（词表/模型）：${daemon.asrRoot}\n`,
  )
  // ★ 沙箱状态必须**每次启动都报**，而不是只在开启时报。
  //   "这次跑的东西有没有被沙箱"是个要紧的事实，不该要人去翻命令历史。
  process.stdout.write(
    options.sandboxMode === 'none'
      ? '  沙箱：未启用 —— run 以当前用户的完整权限执行（NG7）\n\n'
      : `  执行权限档位：${sandboxPresetFor(options.sandboxMode).label} —— 只允许写工作目录与临时目录；⚠️ 不是安全边界\n\n`,
  )
  process.stdout.write('按 Ctrl-C 停止。\n')

  if (options.open && !options.serveOnly) openBrowser(daemon.url)

  let shuttingDown = false
  const shutdown = async (message = '正在停止…'): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    process.stdout.write(`\n${message}\n`)
    await daemon.close().catch((err: unknown) => {
      process.stderr.write(`停止 daemon 时出错：${err instanceof Error ? err.message : String(err)}\n`)
    })
    process.exit(0)
  }
  requestUpdateRestart = () => void shutdown('正在重启并应用更新…')
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())

  const readyPath = process.env[APP_UPDATE_READY_ENV]
  delete process.env[APP_UPDATE_READY_ENV]
  if (readyPath) {
    try {
      await mkdir(dirname(readyPath), { recursive: true })
      await writeFile(
        readyPath,
        `${JSON.stringify({ pid: process.pid, port: daemon.port, at: Date.now() })}\n`,
        { flag: 'wx', mode: 0o600 },
      )
    } catch (err) {
      process.stderr.write(`写入更新就绪标记失败：${err instanceof Error ? err.message : String(err)}\n`)
      await daemon.close().catch(() => {})
      return 1
    }
  }

  // 保持进程存活
  return new Promise<number>(() => {
    /* 直到收到信号 */
  })
}

/**
 * 这个模块是不是被当成**入口**跑起来的（而不是被 import 的）。
 *
 * ⚠️ 必须比**完整的文件 URL**，不能比 basename（这里曾经写的是
 * `import.meta.url.endsWith(process.argv[1].split('/').pop())`）：Windows 的
 * `process.argv[1]` 是 `C:\…\cli.ts`（**反斜杠**），`split('/')` 切不开 ⇒
 * `.pop()` 原样返回整条路径 ⇒ `endsWith` **永远 false** ⇒ `main()` 根本不被调用，
 * daemon 在 Windows 上**静默不启动**（终端里只剩版本守卫那行"已自动带 flag 重跑"，
 * 然后什么都不发生）。`pathToFileURL` 按平台规则把两种分隔符都正确转成 `file:///…`，
 * 与 `import.meta.url` 逐字可比——`scripts/node-entry.mjs` 用的就是这条（它的
 * "已自动带 flag"那行在 Windows 上能打出来，正说明这条判据在那里是好的）。
 */
export function isDirectInvocation(argv1: string | undefined, moduleUrl: string): boolean {
  if (argv1 === undefined || argv1 === '') return false
  const argvUrl = pathToFileURL(argv1).href
  if (argvUrl === moduleUrl) return true
  /*
   * ★★ D538（实测订正）：**符号链接**也算入口。
   *
   * `npm i -g` 装出来的命令就是 `<prefix>/bin/agentdeck -> …/dist/agentdeck.mjs`
   * 这样一个符号链接；此时 `process.argv[1]` 是**链接那条路径**，而 `import.meta.url`
   * 是 node 解出来的**真实路径** ⇒ 逐字比不等 ⇒ `main()` 根本不调用、命令**静默退出
   * （exit 0、一个字都不打印）**。这不是"打包的问题"，是入口判据漏了一种真实安装形态。
   *
   * 所以再比一次 `realpath`：两条路径指向同一个文件就算入口。解不开（文件不存在）时
   * 保持原判——不因为"解不开"就把一个不存在的路径当成入口。
   */
  try {
    const a = realpathSync(fileURLToPath(argvUrl))
    const b = realpathSync(fileURLToPath(moduleUrl))
    return a === b
  } catch {
    return false
  }
}

if (isDirectInvocation(process.argv[1], import.meta.url)) {
  void main().then((code) => {
    if (code !== 0) process.exit(code)
  })
}
