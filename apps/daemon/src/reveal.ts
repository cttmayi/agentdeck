import { spawn } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  OFFICE_FILE_EXTENSIONS,
  canOpenFileWithDefaultApp,
  type FileOpenCategory,
} from '@agentdeck/protocol'
// ⚠️ 2026-11（D123）：这个查找函数原来住在 `script-executor.ts`（工具包脚本执行器，
//   随动作能力一起删掉）。它在这里的用途与工具包无关——是"这台机器上到底有没有
//   那个打开目录的命令"，所以搬进了 `executable.ts`。
import { findExecutable } from './executable.ts'
import { isAbsolutePathInput, normalizeUserPathInput } from './path-input.ts'


/**
 * ★★ D487（使用者："windows 上点打开，目录还是没有打开，这次**没有提示**了"）：
 * **等 `spawn` 事件真的发生**再报成功。
 *
 * 原来起完就 `return { ok: true }`，`child.on('error')` 里是空函数——于是**异步**的启动
 * 失败（命令找不到、权限、路径有问题）全被吞掉：界面既没有窗口、也没有提示，正是
 * "这次没有提示了"这个现象。现在两种结果各占一边：
 *   · `spawn` 事件 ⇒ 真的起来了（返回 ok）；
 *   · `error` 事件 ⇒ 把**系统给的原话**带回去（界面照原样显示）。
 * 超时（1.5s）按成功算——有些系统上 `spawn` 事件来得晚，但进程其实已经起来。
 */
async function launchDetached(
  doSpawn: typeof spawn,
  command: string,
  args: string[],
  platform: NodeJS.Platform,
  options: { cwd?: string; newConsole?: boolean } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  return await new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      /*
       * ★★ D488（使用者："在 macOS 打开正常，在 windows 上无法打开，依然没有任何提示"）：
       * **Windows 上不要 `detached` / `windowsHide`**。
       *
       * 那两个开关在 Windows 上会给子进程加上 `DETACHED_PROCESS` / `CREATE_NO_WINDOW`——
       * 对控制台程序正合适，但 `explorer.exe` 是**和桌面外壳通信**的 GUI 程序：进程起得来
       * （所以我们收到了 `spawn` 事件、界面上"没有提示"），却不会真的把窗口交出去。
       * POSIX 上 `detached` 的作用是"父进程退出后子进程继续活着"，仍然保留。
       */
      const spawnOptions =
        platform === 'win32'
          ? {
              stdio: 'ignore' as const,
              ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
              ...(options.newConsole === true ? { detached: true } : {}),
            }
          : {
              stdio: 'ignore' as const,
              detached: true,
              windowsHide: true,
              ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
            }
      child = doSpawn(command, args, spawnOptions)
    } catch (err) {
      resolve({ ok: false, error: `没能启动 ${command}：${err instanceof Error ? err.message : String(err)}` })
      return
    }
    let settled = false
    const done = (result: { ok: true } | { ok: false; error: string }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    child.once('spawn', () => {
      child.unref()
      done({ ok: true })
    })
    child.once('error', (err: Error) => {
      done({ ok: false, error: `没能启动 ${command}：${err.message}` })
    })
    // 兜底：既没 error 也没 spawn（旧 Node / 平台怪癖）⇒ 别把界面挂在那里
    setTimeout(() => {
      if (!settled) {
        child.unref()
        done({ ok: true })
      }
    }, 1500)
  })
}

/**
 * 在**系统文件管理器**里打开一个目录（Finder / 资源管理器 / xdg 那边）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这件事得 daemon 来做
 * ══════════════════════════════════════════════════════════════════
 *
 * 浏览器没有"打开本机某个目录"的能力（`file://` 链接在现代浏览器里被拦，而且它也不该
 * 由页面来开）。所以「工作目录的文件」栏头上那颗「打开」只能是：页面发一个路径给 daemon，
 * daemon 调系统自带的那条命令。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三个平台各自的坑
 * ══════════════════════════════════════════════════════════════════
 *
 *   macOS    `open <dir>`：最规矩的一条。
 *   Windows  `explorer.exe /n, <dir>`：
 *            ⚠️ **成功也回退出码 1**（它把"窗口已经交出去了"当成非零）。所以这里
 *            绝不能用退出码判断成败——判断依据只能是"进程起没起来"。
 *   Linux    `xdg-open <dir>`：桌面环境才有；纯命令行/容器里它多半不存在（这时给一句
 *            能照做的话，而不是"打开失败"）。
 *
 * ⚠️ **argv 直传，不经过 shell**（`spawn(command, [path])`）：路径里带空格、`&`、引号都
 *    是常态（`/Users/me/My Projects`），拼 shell 命令行等于给自己开一个注入面。
 *    `cli.ts` 里 `openBrowser` 是同一个口径。
 */
export type RevealResult =
  | { ok: true; path: string }
  | {
      ok: false
      code: 'not_absolute' | 'not_a_dir' | 'not_a_file' | 'not_found' | 'no_opener'
      error: string
    }

/** 内置命令在 Windows 上可能不在被清洗过的 PATH 里；再从系统目录兜一次。 */
async function resolveSystemCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  find: (command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => Promise<string | null>,
): Promise<string | null> {
  const resolved = await find(command, env, platform)
  if (resolved !== null || platform !== 'win32') return resolved
  const systemRoot = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows'
  const direct = join(systemRoot, command)
  const info = await stat(direct).catch(() => null)
  return info !== null && info.isFile() ? direct : null
}

/** 平台 → "打开这个目录"的命令与参数。**纯函数**：三个平台都能在任意机器上钉住。 */
export function revealCommandFor(
  platform: NodeJS.Platform,
  dir: string,
): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: [dir] }
  if (platform === 'win32') {
    /*
     * ★★ D549（使用者："在 windows 上打开目录，目录是可以开启，但它不会弹出来"）：
     * 原来只传目录，Explorer 会复用已有窗口；窗口可能留在浏览器后方、最小化或任务栏里，
     * 看起来就像没有打开。`/n,` 要求 Explorer 新建窗口，和 `/select,` 一样把开关与路径分成
     * 两个 argv；路径仍由 Node 负责引用，不经过 shell。
     */
    return { command: 'explorer.exe', args: ['/n,', dir] }
  }
  return { command: 'xdg-open', args: [dir] }
}

export interface RevealInput {
  /** 要打开的目录（必须绝对；`~` 不在这里展开——调用方给的一律是 daemon 算出来的绝对路径）。 */
  path: string
  /** 注入平台（默认 `process.platform`）——测试在 macOS 上验 Windows/Linux 那两档。 */
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** 测试缝：换掉真正的 `spawn`。 */
  spawnImpl?: typeof spawn
  /** 测试缝：换掉"这条命令在不在"。 */
  find?: (command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => Promise<string | null>
}

/**
 * 打开目录。**成功只代表"已经把它交出去了"**，不代表窗口真的弹出来了（那要靠 GUI 会话）。
 */
export async function revealInFileManager(input: RevealInput): Promise<RevealResult> {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const asked = normalizeUserPathInput(input.path.trim(), { platform })
  if (!isAbsolutePathInput(asked, platform)) {
    return { ok: false, code: 'not_absolute', error: `需要一个绝对路径（收到的是「${asked}」）` }
  }

  // 先解析再开：路径里可能有符号链接，而"打开一个链接"在三个平台上的表现各不相同
  // （Finder 会跳到链接本身所在的位置）。解析之后打开的是真实目录，与界面上显示的一致。
  let real: string
  try {
    real = await realpath(asked)
  } catch {
    return { ok: false, code: 'not_found', error: `这个目录不存在：${asked}` }
  }
  const info = await stat(real).catch(() => null)
  if (info === null || !info.isDirectory()) {
    return { ok: false, code: 'not_a_dir', error: `这不是一个目录：${real}` }
  }

  const { command, args } = revealCommandFor(platform, real)
  const find = input.find ?? findExecutable
  /**
   * ★★ D483：**Windows 上 explorer.exe 不一定在 PATH 里**。
   *
   * 它是系统自带的，永远住在 `%SystemRoot%`（通常 `C:\Windows`），但某些环境（服务、
   * 精简过 PATH 的终端、被清洗过的子进程环境）里 PATH 可能没有它——那时按 PATH 找就是
   * "找不到用来打开目录的命令"。所以 PATH 找不到时再按**系统根**兜一次。
   */
  const resolved = await resolveSystemCommand(command, env, platform, find)
  if (resolved === null) {
    return {
      ok: false,
      code: 'no_opener',
      error:
        platform === 'linux'
          ? `这台机器上没有 ${command}（多半是没有桌面环境）。可以直接在终端里 cd 进去：${real}`
          : `找不到用来打开目录的命令（${command}）。目录是：${real}`,
    }
  }

  // ★ D487：等 `spawn` 事件——异步启动失败必须说得出口（原来被空 error 处理器吞掉了）
  const launched = await launchDetached(input.spawnImpl ?? spawn, resolved, args, platform)
  if (!launched.ok) return { ok: false, code: 'no_opener', error: launched.error }
  return { ok: true, path: real }
}

export interface TerminalCommandCandidate {
  command: string
  args: string[]
  cwd?: string
  newConsole?: boolean
}

export function terminalCommandCandidatesFor(
  platform: NodeJS.Platform,
  dir: string,
): TerminalCommandCandidate[] {
  if (platform === 'darwin') {
    return [{ command: 'open', args: ['-a', 'Terminal', dir] }]
  }
  if (platform === 'win32') {
    return [
      { command: 'wt.exe', args: ['-d', dir] },
      { command: 'powershell.exe', args: ['-NoExit'], cwd: dir, newConsole: true },
    ]
  }
  return [
    'x-terminal-emulator',
    'gnome-terminal',
    'kgx',
    'konsole',
    'xfce4-terminal',
    'mate-terminal',
    'tilix',
    'xterm',
  ].map((command) => ({ command, args: [], cwd: dir }))
}

async function resolveTerminalCommand(
  candidate: TerminalCommandCandidate,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  find: (command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => Promise<string | null>,
): Promise<string | null> {
  const resolved = await resolveSystemCommand(candidate.command, env, platform, find)
  if (resolved !== null || platform !== 'win32' || candidate.command.toLowerCase() !== 'powershell.exe') {
    return resolved
  }
  const systemRoot = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows'
  const direct = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const info = await stat(direct).catch(() => null)
  return info !== null && info.isFile() ? direct : null
}

export async function openTerminalAt(input: RevealInput): Promise<RevealResult> {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const asked = normalizeUserPathInput(input.path.trim(), { platform })
  if (!isAbsolutePathInput(asked, platform)) {
    return { ok: false, code: 'not_absolute', error: `需要一个绝对路径（收到的是「${asked}」）` }
  }
  let real: string
  try {
    real = await realpath(asked)
  } catch {
    return { ok: false, code: 'not_found', error: `这个目录不存在：${asked}` }
  }
  const info = await stat(real).catch(() => null)
  if (info === null || !info.isDirectory()) {
    return { ok: false, code: 'not_a_dir', error: `这不是一个目录：${real}` }
  }

  const find = input.find ?? findExecutable
  let launchError: string | null = null
  for (const candidate of terminalCommandCandidatesFor(platform, real)) {
    const resolved = await resolveTerminalCommand(candidate, env, platform, find)
    if (resolved === null) continue
    const launched = await launchDetached(input.spawnImpl ?? spawn, resolved, candidate.args, platform, {
      ...(candidate.cwd === undefined ? {} : { cwd: candidate.cwd }),
      ...(candidate.newConsole === undefined ? {} : { newConsole: candidate.newConsole }),
    })
    if (launched.ok) return { ok: true, path: real }
    launchError = launched.error
  }
  return {
    ok: false,
    code: 'no_opener',
    error: launchError ?? `这台机器上没有可用的终端。目录是：${real}`,
  }
}

/** 在文件管理器中定位一个**文件**（不是打开它）。 */
export function revealFileCommandFor(
  platform: NodeJS.Platform,
  file: string,
): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: ['-R', file] }
  if (platform === 'win32') return { command: 'explorer.exe', args: ['/select,', file] }
  return { command: 'xdg-open', args: [dirname(file)] }
}

export async function revealFileInFileManager(input: RevealInput): Promise<RevealResult> {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const asked = normalizeUserPathInput(input.path.trim(), { platform })
  if (!isAbsolutePathInput(asked, platform)) {
    return { ok: false, code: 'not_absolute', error: `需要一个绝对路径（收到的是「${asked}」）` }
  }
  let real: string
  try {
    real = await realpath(asked)
  } catch {
    return { ok: false, code: 'not_found', error: `这个文件不存在：${asked}` }
  }
  const info = await stat(real).catch(() => null)
  if (info === null) return { ok: false, code: 'not_found', error: `这个文件不存在：${asked}` }
  if (!info.isFile()) return { ok: false, code: 'not_a_file', error: `这不是一个文件：${real}` }

  const { command, args } = revealFileCommandFor(platform, real)
  const resolved = await resolveSystemCommand(command, env, platform, input.find ?? findExecutable)
  if (resolved === null) {
    return { ok: false, code: 'no_opener', error: `找不到用来定位文件的命令（${command}）` }
  }
  const launched = await launchDetached(input.spawnImpl ?? spawn, resolved, args, platform)
  if (!launched.ok) return { ok: false, code: 'no_opener', error: launched.error }
  return { ok: true, path: real }
}

/**
 * ★★ D486（使用者："对于这样 PPTX 的问题，我期待**直接打开**，而不是 FileViewer"）：
 * 用**系统默认程序**打开一个文件（双击的效果）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有它
 * ══════════════════════════════════════════════════════════════════
 *
 * `FileViewer` 能看的是文本/图片/音视频/PDF 那一类；`.pptx` / `.docx` / `.key` 这类
 * 二进制文档进去只有十六进制——"要么给我看内容，要么用能看它的程序打开它"，
 * 十六进制两样都不是。
 *
 * ══════════════════════════════════════════════════════════════════
 * 安全：**只允许这一张表里的扩展名**
 * ══════════════════════════════════════════════════════════════════
 *
 * "用默认程序打开任意文件"等价于"在这台机器上双击任意文件"——`.exe` / `.bat` /
 * `.command` / `.sh`（macOS 上 `.command` 真的会在终端里跑起来）都是执行。所以这里
 * 只放**办公/设计文档**这一档（它们都是数据文件，不是可执行载体），其余一律拒。
 * 路径本身另有 containment（调用方用 `resolveWorkFilePath` 校验过才传进来）。
 */
const OPEN_EXTERNALLY_EXTS = new Set<string>(OFFICE_FILE_EXTENSIONS)

/** 这个扩展名是否"该用系统默认程序打开"（而不是塞进 FileViewer 看十六进制）。 */
export function opensExternally(file: string): boolean {
  const m = /\.([A-Za-z0-9]{1,12})$/.exec(file)
  const ext = (m?.[1] ?? '').toLowerCase()
  return OPEN_EXTERNALLY_EXTS.has(ext)
}

/** 平台 → "用默认程序打开这个文件"的命令与参数。**纯函数**。 */
export function openCommandFor(
  platform: NodeJS.Platform,
  file: string,
): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: [file] }
  // Windows：`rundll32 url.dll,FileProtocolHandler <文件>` 等价于双击，且**不经过 shell**
  // （`start` 是 cmd 的内建命令，走它就得拼命令行——路径里的 `&`、引号都是注入面）
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', file] }
  return { command: 'xdg-open', args: [file] }
}

export interface OpenWithDefaultAppInput extends RevealInput {
  /** 由 daemon 分类得到的安全类别；不传时只按旧的办公文档白名单判断。 */
  category?: FileOpenCategory
}

/**
 * 用系统默认程序打开一个**在工作目录内、且扩展名在允许表里**的文件。
 *
 * 成功只代表"已经把它交给系统了"（与 `revealInFileManager` 同一口径）。
 */
export async function openWithDefaultApp(input: OpenWithDefaultAppInput): Promise<RevealResult> {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const asked = normalizeUserPathInput(input.path.trim(), { platform })
  if (!isAbsolutePathInput(asked, platform)) {
    return { ok: false, code: 'not_absolute', error: `需要一个绝对路径（收到的是「${asked}」）` }
  }
  const allowed = input.category === undefined ? opensExternally(asked) : canOpenFileWithDefaultApp(input.category)
  if (!allowed) {
    return { ok: false, code: 'no_opener', error: `这个类型不会交给系统默认应用：${asked}` }
  }
  const info = await stat(asked).catch(() => null)
  if (info === null) return { ok: false, code: 'not_found', error: `这个文件不存在：${asked}` }
  if (!info.isFile()) return { ok: false, code: 'not_a_dir', error: `这不是一个文件：${asked}` }

  const { command, args } = openCommandFor(platform, asked)
  const resolved = await resolveSystemCommand(command, env, platform, input.find ?? findExecutable)
  if (resolved === null) {
    return { ok: false, code: 'no_opener', error: `找不到用来打开文件的命令（${command}）` }
  }

  const launched = await launchDetached(input.spawnImpl ?? spawn, resolved, args, platform)
  if (!launched.ok) return { ok: false, code: 'no_opener', error: launched.error }
  return { ok: true, path: asked }
}
