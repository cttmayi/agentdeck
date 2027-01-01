import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  openCommandFor,
  openTerminalAt,
  openWithDefaultApp,
  opensExternally,
  revealCommandFor,
  revealFileCommandFor,
  revealFileInFileManager,
  revealInFileManager,
  terminalCommandCandidatesFor,
} from './reveal.ts'

/**
 * 「打开」按钮的后端：在系统文件管理器里打开一个目录。
 *
 * 这组测试钉三件事：
 *   · **三个平台各自起什么命令**（Windows 那条特别容易写错，见 `explorer.exe` 的注释）；
 *   · **argv 直传**：路径里的空格 / `&` 不会被 shell 解释（拼命令行就等于开一个注入面）；
 *   · 失败要**分得清**（路径不存在 / 不是目录 / 没桌面环境分别怎么说）。
 *
 * ⚠️ 测试绝不真的弹窗：`spawnImpl` 与 `find` 都是注入的。
 */

const noFind = async (): Promise<string> => '/usr/bin/fake-opener'
const realPathPlatform: NodeJS.Platform = process.platform === 'win32' ? 'win32' : 'linux'

/**
 * 假 spawn：记下 argv，并**异步触发 `spawn` 事件**（D487 起要等它才算成功）。
 *
 * `fail` 给定则改为触发 `error`——用来钉"异步启动失败必须说得出口"这条。
 */
function fakeSpawn(options: { fail?: string } = {}): {
  calls: Array<{ command: string; args: string[] }>
  /** 每次 spawn 的选项（用来钉"Windows 上不许带 detached/windowsHide"）。 */
  spawnOptions: Array<Record<string, unknown>>
  spawn: typeof import('node:child_process').spawn
} {
  const calls: Array<{ command: string; args: string[] }> = []
  const spawnOptions: Array<Record<string, unknown>> = []
  const spawn = ((command: string, args: readonly string[], opts?: Record<string, unknown>) => {
    calls.push({ command, args: [...args] })
    spawnOptions.push(opts ?? {})
    const handlers = new Map<string, (arg?: unknown) => void>()
    const child = {
      once: (event: string, cb: (arg?: unknown) => void) => {
        handlers.set(event, cb)
        return child
      },
      on: (event: string, cb: (arg?: unknown) => void) => {
        handlers.set(event, cb)
        return child
      },
      unref: () => undefined,
    }
    // 事件是**异步**来的（真 spawn 就是这样），所以用 queueMicrotask
    queueMicrotask(() => {
      if (options.fail !== undefined) handlers.get('error')?.(new Error(options.fail))
      else handlers.get('spawn')?.()
    })
    return child
  }) as unknown as typeof import('node:child_process').spawn
  return { calls, spawnOptions, spawn }
}

describe('「打开」：三个平台起什么命令', () => {
  test('★ macOS ⇒ `open <dir>`', () => {
    assert.deepEqual(revealCommandFor('darwin', '/Users/me/repo'), {
      command: 'open',
      args: ['/Users/me/repo'],
    })
  })

  test('★★ Windows ⇒ `explorer.exe /n, <dir>`（强制新窗口；成功也回 1，所以判据只能是"起没起来"）', () => {
    assert.deepEqual(revealCommandFor('win32', 'C:\\work\\repo'), {
      command: 'explorer.exe',
      args: ['/n,', 'C:\\work\\repo'],
    })
  })

  test('★ Linux ⇒ `xdg-open <dir>`', () => {
    assert.deepEqual(revealCommandFor('linux', '/home/me/repo'), {
      command: 'xdg-open',
      args: ['/home/me/repo'],
    })
  })
})

describe('「定位文件」：三个平台都只打开文件管理器、不执行文件', () => {
  test('macOS 用 `open -R`，Windows 用 `/select,`，Linux 打开父目录', () => {
    assert.deepEqual(revealFileCommandFor('darwin', '/Users/me/a.txt'), {
      command: 'open',
      args: ['-R', '/Users/me/a.txt'],
    })
    assert.deepEqual(revealFileCommandFor('win32', 'C:\\work\\a.txt'), {
      command: 'explorer.exe',
      args: ['/select,', 'C:\\work\\a.txt'],
    })
    assert.deepEqual(revealFileCommandFor('linux', '/home/me/a.txt'), {
      command: 'xdg-open',
      args: ['/home/me'],
    })
  })

  test('真的调用时 argv 保留原文件路径，不经过 shell', async () => {
    const dir = await makeTempDir('reveal-file')
    const file = join(dir, 'a & b.txt')
    await writeFile(file, 'x')
    const fake = fakeSpawn()
    try {
      const result = await revealFileInFileManager({
        path: file,
        platform: realPathPlatform,
        spawnImpl: fake.spawn,
        find: noFind,
      })
      assert.equal(result.ok, true, JSON.stringify(result))
      if (result.ok) {
        assert.deepEqual(fake.calls, [
          {
            command: '/usr/bin/fake-opener',
            args: revealFileCommandFor(realPathPlatform, result.path).args,
          },
        ])
      }
    } finally {
      await cleanup(dir)
    }
  })
})

describe('「打开」：真的去起进程', () => {
  test('★★ 路径**原样进 argv**（带空格的目录不会被拆成两个参数，也不会被 shell 解释）', async () => {
    const dir = await makeTempDir('reveal-space')
    const odd = join(dir, 'My Projects & Stuff')
    await mkdir(odd)
    const fake = fakeSpawn()
    const r = await revealInFileManager({
      path: odd,
      platform: realPathPlatform,
      spawnImpl: fake.spawn,
      find: noFind,
    })
    assert.equal(r.ok, true)
    // ★ D483：起的是**找到的那条绝对路径**（路径本身不参与拼接，仍在 argv 里原样）
    if (r.ok) {
      assert.deepEqual(fake.calls, [
        { command: '/usr/bin/fake-opener', args: revealCommandFor(realPathPlatform, r.path).args },
      ])
    }
    await cleanup(dir)
  })

  test('★ 打开前先解析链接：起的是**真实**目录（界面显示哪个就打开哪个）', async () => {
    const dir = await makeTempDir('reveal-link')
    const real = join(dir, 'real')
    await mkdir(real)
    const { symlink } = await import('node:fs/promises')
    const link = join(dir, 'link')
    await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    const fake = fakeSpawn()
    const r = await revealInFileManager({
      path: link,
      platform: realPathPlatform,
      spawnImpl: fake.spawn,
      find: noFind,
    })
    assert.equal(r.ok, true)
    const expected = await realpath(real)
    if (r.ok) {
      assert.equal(r.path, expected)
      assert.deepEqual(fake.calls, [
        { command: '/usr/bin/fake-opener', args: revealCommandFor(realPathPlatform, expected).args },
      ])
    }
    await cleanup(dir)
  })
})

describe('「打开」：失败要说清是哪一种', () => {
  test('相对路径 ⇒ `not_absolute`（工作目录一律绝对路径）', async () => {
    const r = await revealInFileManager({ path: 'repo', spawnImpl: fakeSpawn().spawn, find: noFind })
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.code, 'not_absolute')
  })

  test('不存在 ⇒ `not_found`', async () => {
    const dir = await makeTempDir('reveal-missing')
    const r = await revealInFileManager({
      path: join(dir, 'nope'),
      spawnImpl: fakeSpawn().spawn,
      find: noFind,
    })
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.code, 'not_found')
    await cleanup(dir)
  })

  test('★ 是个文件 ⇒ `not_a_dir`（这颗按钮开的是目录，不是文件）', async () => {
    const dir = await makeTempDir('reveal-file')
    const file = join(dir, 'a.txt')
    await writeFile(file, 'x')
    const r = await revealInFileManager({ path: file, spawnImpl: fakeSpawn().spawn, find: noFind })
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.code, 'not_a_dir')
    await cleanup(dir)
  })

  test('★★ 没有可用打开命令（`xdg-open` / `explorer.exe` 不存在）⇒ `no_opener`，而且**一句话能照做**', async () => {
    const dir = await makeTempDir('reveal-noopener')
    const r = await revealInFileManager({
      path: dir,
      platform: realPathPlatform,
      // Windows 的 explorer.exe 有系统目录兜底；把兜底根也指到空处，才是真的“找不到命令”。
      env: { SystemRoot: join(dir, 'missing-system-root') },
      spawnImpl: fakeSpawn().spawn,
      find: async () => null,
    })
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.equal(r.code, 'no_opener')
      if (realPathPlatform === 'linux') {
        assert.match(r.error, /cd/, 'Linux 上找不到 xdg-open 时，要给出"自己 cd 进去"这条退路')
      }
      assert.ok(r.error.includes(await realpath(dir)), '错误里要有那条路径，否则人还得自己找它')
    }
    await cleanup(dir)
  })

  test('★ 找不到命令时**根本不 spawn**（不把一个注定的失败丢给系统）', async () => {
    const dir = await makeTempDir('reveal-nospawn')
    const fake = fakeSpawn()
    const r = await revealInFileManager({
      path: dir,
      platform: realPathPlatform,
      env: { SystemRoot: join(dir, 'missing-system-root') },
      spawnImpl: fake.spawn,
      find: async () => null,
    })
    assert.equal(r.ok, false, '找不到命令时应明确失败，而不是被路径校验提前挡住')
    if (!r.ok) assert.equal(r.code, 'no_opener')
    assert.deepEqual(fake.calls, [])
    await cleanup(dir)
  })
})

test('★★★ D483：Windows 上 PATH 里没有 explorer.exe 时，按 `%SystemRoot%` 兜一次', async () => {
  const dir = await makeTempDir('reveal-win-sysroot')
  try {
    // 造一个假系统根：里面的 explorer.exe 就是"系统自带的那个"
    await writeFile(join(dir, 'explorer.exe'), 'fake', 'utf8')
    const target = await makeTempDir('reveal-win-dir')
    await mkdir(target, { recursive: true })

    /**
     * 使用者报的 Windows 缺陷：点"打开目录"提示「找不到用来打开目录的命令」。
     * 两条成因都修在这条判据里：① 查找时把 `explorer.exe` 拼成了 `explorer.exe.EXE`（D483 的另一半）；
     * ② 即便名字对，PATH 被清洗过的环境里也没有它 ⇒ 按 `SystemRoot` 兜底。
     */
    const fake = fakeSpawn()
    const r = await revealInFileManager({
      path: target,
      platform: 'win32',
      env: { PATH: dir, SystemRoot: dir },
      spawnImpl: fake.spawn,
      find: async () => null, // 模拟"PATH 里找不到"
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(fake.calls.length, 1)
    assert.ok(
      (fake.calls[0]?.command ?? '').toLowerCase().endsWith('explorer.exe'),
      `起的应当是 explorer.exe，实得 ${fake.calls[0]?.command}`,
    )
    await cleanup(target)
  } finally {
    await cleanup(dir)
  }
})

describe('★★ D486：办公文档"用默认程序打开"（而不是 FileViewer 的十六进制）', () => {
  test('平台命令：macOS `open`、Windows `rundll32 url.dll,FileProtocolHandler`（**不经过 shell**）、Linux `xdg-open`', () => {
    assert.deepEqual(openCommandFor('darwin', '/u/a.pptx'), { command: 'open', args: ['/u/a.pptx'] })
    assert.deepEqual(openCommandFor('win32', 'E:/u/a.pptx'), {
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', 'E:/u/a.pptx'],
    })
    assert.deepEqual(openCommandFor('linux', '/u/a.pptx'), { command: 'xdg-open', args: ['/u/a.pptx'] })
  })

  test('★ 只允许办公/设计文档；`.exe` / `.bat` / `.command` 一律拒（用默认程序打开 = 执行）', () => {
    for (const ok of ['a.pptx', 'a.DOCX', 'b.key', 'c.psd', 'd.epub']) assert.equal(opensExternally(ok), true, ok)
    for (const no of ['a.exe', 'a.bat', 'a.command', 'a.sh', 'a.md', 'a.zip', 'noext']) {
      assert.equal(opensExternally(no), false, no)
    }
  })

  test('真起进程：PPTX 用系统程序打开；非白名单类型直接拒、且**不 spawn**', async () => {
    const dir = await makeTempDir('open-external')
    try {
      const pptx = join(dir, 'CR Robot - Auto_Verfiy.pptx')
      await writeFile(pptx, 'fake', 'utf8')
      const fake = fakeSpawn()
      const ok = await openWithDefaultApp({
        path: pptx,
        platform: 'win32',
        spawnImpl: fake.spawn,
        find: async () => 'C:/Windows/rundll32.exe',
      })
      assert.equal(ok.ok, true, JSON.stringify(ok))
      assert.deepEqual(fake.calls, [
        { command: 'C:/Windows/rundll32.exe', args: ['url.dll,FileProtocolHandler', pptx] },
      ])

      // 可执行文件：拒，并且一个进程都不该起
      const exe = join(dir, 'x.exe')
      await writeFile(exe, 'fake', 'utf8')
      const fake2 = fakeSpawn()
      const no = await openWithDefaultApp({ path: exe, platform: 'win32', spawnImpl: fake2.spawn, find: async () => 'x' })
      assert.equal(no.ok, false)
      assert.deepEqual(fake2.calls, [])

      // 服务端已经分类为可执行/二进制时，即使后缀看起来无害也不许交给默认应用
      const harmless = join(dir, 'looks-like.txt')
      await writeFile(harmless, 'x')
      for (const category of ['executable', 'binary'] as const) {
        const blocked = fakeSpawn()
        const result = await openWithDefaultApp({
          path: harmless,
          category,
          platform: 'darwin',
          spawnImpl: blocked.spawn,
          find: async () => 'open',
        })
        assert.equal(result.ok, false, category)
        assert.deepEqual(blocked.calls, [], `${category} 不许 spawn`)
      }
    } finally {
      await cleanup(dir)
    }
  })
})

test('★★★ D487：**异步**启动失败要说得出口（原来被空 error 处理器吞掉 ⇒ 界面既没窗口也没提示）', async () => {
  const dir = await makeTempDir('reveal-spawn-error')
  await mkdir(join(dir, 'x'), { recursive: true })
  const target = join(dir, 'x')
  try {
    /**
     * 使用者："windows 上点打开，目录还是没有打开，这次**没有提示**了"——因为起进程是异步的，
     * `child.on('error')` 原来是个空函数，于是"命令起不来"与"窗口已经弹出来"在界面上长得一样。
     * 现在 `spawn` 事件才算成功、`error` 事件把系统原话带回去。
     */
    const r = await revealInFileManager({
      path: target,
      platform: 'win32',
      env: { PATH: '', SystemRoot: '/nonexistent' },
      spawnImpl: fakeSpawn({ fail: 'spawn EACCES' }).spawn,
      find: async () => 'C:/Windows/explorer.exe',
    })
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.equal(r.code, 'no_opener')
      assert.match(r.error, /spawn EACCES/, '要把系统的原话带回去')
    }
  } finally {
    await cleanup(dir)
  }
})

test('★★★ D488：Windows 上起进程**不许带** `detached` / `windowsHide`（explorer.exe 在 DETACHED_PROCESS 下不弹窗）', async () => {
  const dir = await makeTempDir('reveal-win-flags')
  const target = join(dir, 'x')
  await mkdir(target, { recursive: true })
  try {
    /**
     * 使用者："在 macOS 打开正常，在 windows 上无法打开，依然没有任何提示"——
     * 进程起得来（收到 `spawn` 事件、界面无提示），但 explorer.exe 与桌面外壳的通信
     * 在 DETACHED_PROCESS / CREATE_NO_WINDOW 下不成。这条判据把"平台专属的开关"钉住：
     * Windows 只传 `stdio`，POSIX 才带 detached。
     */
    const win = fakeSpawn()
    await revealInFileManager({
      path: target,
      platform: 'win32',
      spawnImpl: win.spawn,
      find: async () => 'C:/Windows/explorer.exe',
    })
    assert.deepEqual(win.spawnOptions, [{ stdio: 'ignore' }], 'Windows 上不许带 detached/windowsHide')

    if (process.platform !== 'win32') {
      const posix = fakeSpawn()
      await revealInFileManager({ path: target, platform: process.platform, spawnImpl: posix.spawn, find: noFind })
      assert.deepEqual(posix.spawnOptions, [{ stdio: 'ignore', detached: true, windowsHide: true }])
    }
  } finally {
    await cleanup(dir)
  }
})

test('★★★ D549：Windows 打开目录要**强制新建窗口**，路径里的空格与 `&` 仍原样作为一个 argv', async () => {
  const dir = await makeTempDir('reveal-win-new-window')
  const target = join(dir, 'My Projects & Stuff')
  await mkdir(target, { recursive: true })
  try {
    const fake = fakeSpawn()
    const r = await revealInFileManager({
      path: target,
      platform: 'win32',
      spawnImpl: fake.spawn,
      find: async () => 'C:/Windows/explorer.exe',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(fake.calls.length, 1)
    const call = fake.calls[0]
    assert.equal(call?.command, 'C:/Windows/explorer.exe')
    assert.equal(call?.args.length, 2, '开关与路径必须保持为两个独立 argv，不能拼成一条命令')
    assert.equal(call?.args[0], '/n,')
    assert.equal(call?.args[1], r.path, '带空格与 & 的目录必须原样传给 Explorer')
  } finally {
    await cleanup(dir)
  }
})

describe('终端：在系统终端里打开工作目录', () => {
  test('平台候选只通过独立 argv 或 cwd 传入路径', () => {
    const dir = 'Users/me/My Projects & Stuff'
    assert.deepEqual(terminalCommandCandidatesFor('darwin', dir)[0], {
      command: 'open',
      args: ['-a', 'Terminal', dir],
    })
    assert.deepEqual(terminalCommandCandidatesFor('win32', dir).slice(0, 2), [
      { command: 'wt.exe', args: ['-d', dir] },
      { command: 'powershell.exe', args: ['-NoExit'], cwd: dir, newConsole: true },
    ])
    assert.deepEqual(terminalCommandCandidatesFor('linux', dir)[0], {
      command: 'x-terminal-emulator',
      args: [],
      cwd: dir,
    })
  })

  test(
    'macOS 交给 Terminal，路径保持一个 argv 且目录先解析到真实路径',
    { skip: process.platform === 'win32' },
    async () => {
    const dir = await makeTempDir('terminal-mac')
    const target = join(dir, 'My Projects & Stuff')
    await mkdir(target)
    try {
      const fake = fakeSpawn()
      const result = await openTerminalAt({
        path: target,
        platform: 'darwin',
        spawnImpl: fake.spawn,
        find: noFind,
      })
      assert.equal(result.ok, true, JSON.stringify(result))
      if (result.ok) {
        assert.deepEqual(fake.calls, [
          { command: await noFind(), args: ['-a', 'Terminal', result.path] },
        ])
      }
    } finally {
      await cleanup(dir)
    }
    },
  )

  test('Windows 优先 Windows Terminal，找不到时回退到新窗口 PowerShell', async () => {
    const dir = await makeTempDir('terminal-win')
    const target = join(dir, 'My Projects & Stuff')
    await mkdir(target)
    try {
      const wt = fakeSpawn()
      const withWt = await openTerminalAt({
        path: target,
        platform: 'win32',
        spawnImpl: wt.spawn,
        find: async (command) => (command === 'wt.exe' ? 'C:/WindowsApps/wt.exe' : null),
      })
      assert.equal(withWt.ok, true, JSON.stringify(withWt))
      if (withWt.ok) {
        assert.deepEqual(wt.calls, [{ command: 'C:/WindowsApps/wt.exe', args: ['-d', withWt.path] }])
        assert.deepEqual(wt.spawnOptions, [{ stdio: 'ignore' }])
      }

      const fallback = fakeSpawn()
      const withPowerShell = await openTerminalAt({
        path: target,
        platform: 'win32',
        env: { PATH: '', SystemRoot: join(dir, 'nonexistent-system-root') },
        spawnImpl: fallback.spawn,
        find: async (command) =>
          command === 'powershell.exe' ? 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' : null,
      })
      assert.equal(withPowerShell.ok, true, JSON.stringify(withPowerShell))
      if (withPowerShell.ok) {
        assert.deepEqual(fallback.calls, [
          {
            command: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
            args: ['-NoExit'],
          },
        ])
        assert.deepEqual(fallback.spawnOptions, [
          { stdio: 'ignore', cwd: withPowerShell.path, detached: true },
        ])
      }
    } finally {
      await cleanup(dir)
    }
  })

  test(
    'Linux 按候选顺序找终端，并通过 cwd 进入目录',
    { skip: process.platform === 'win32' },
    async () => {
    const dir = await makeTempDir('terminal-linux')
    try {
      const fake = fakeSpawn()
      const result = await openTerminalAt({
        path: dir,
        platform: 'linux',
        spawnImpl: fake.spawn,
        find: async (command) => (command === 'gnome-terminal' ? 'gnome-terminal' : null),
      })
      assert.equal(result.ok, true, JSON.stringify(result))
      if (result.ok) {
        assert.deepEqual(fake.calls, [{ command: 'gnome-terminal', args: [] }])
        assert.deepEqual(fake.spawnOptions, [
          { stdio: 'ignore', detached: true, windowsHide: true, cwd: result.path },
        ])
      }
    } finally {
      await cleanup(dir)
    }
    },
  )

  test(
    '不存在的目录与没有可用终端都不启动进程',
    { skip: process.platform === 'win32' },
    async () => {
    const dir = await makeTempDir('terminal-failure')
    try {
      const missing = fakeSpawn()
      const notFound = await openTerminalAt({
        path: join(dir, 'missing'),
        platform: 'linux',
        spawnImpl: missing.spawn,
        find: noFind,
      })
      assert.equal(notFound.ok, false)
      if (!notFound.ok) assert.equal(notFound.code, 'not_found')
      assert.deepEqual(missing.calls, [])

      const noOpener = fakeSpawn()
      const unavailable = await openTerminalAt({
        path: dir,
        platform: 'linux',
        spawnImpl: noOpener.spawn,
        find: async () => null,
      })
      assert.equal(unavailable.ok, false)
      if (!unavailable.ok) {
        assert.equal(unavailable.code, 'no_opener')
        assert.ok(unavailable.error.includes(await realpath(dir)))
      }
      assert.deepEqual(noOpener.calls, [])
    } finally {
      await cleanup(dir)
    }
    },
  )
})
