import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  buildCmdLine,
  commandPlan,
  quoteForCmd,
  runCommand,
  spawnCommandSync,
} from './run-command.mjs'

const WINDOWS_ENV = {
  Path: 'C:\\Windows\\System32;C:\\Users\\张三\\AppData\\Roaming\\npm',
  Pathext: '.COM;.EXE;.BAT;.CMD',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
}

function existsOnly(...paths) {
  const set = new Set(paths)
  return (candidate) => set.has(candidate)
}

describe('Windows 命令执行', () => {
  test('裸 pnpm 会按 PATH/PATHEXT 找到 .cmd，并经 cmd.exe 执行', () => {
    const pnpm = 'C:\\Users\\张三\\AppData\\Roaming\\npm\\pnpm.cmd'
    const plan = commandPlan('pnpm', ['run', 'bundle:package'], {
      platform: 'win32',
      env: WINDOWS_ENV,
      exists: existsOnly(pnpm),
    })

    assert.equal(plan.command, 'C:\\Windows\\System32\\cmd.exe')
    assert.equal(plan.via, 'cmd')
    assert.equal(plan.verbatim, true)
    assert.deepEqual(plan.args, [
      '/d',
      '/s',
      '/c',
      `""${pnpm}" run bundle:package"`,
    ])
  })

  test('存在原生 .exe 时不经过 cmd，参数保持独立 argv', () => {
    const pnpmExe = 'C:\\Users\\张三\\AppData\\Roaming\\npm\\pnpm.exe'
    const plan = commandPlan('pnpm', ['install', '--frozen-lockfile'], {
      platform: 'win32',
      env: { ...WINDOWS_ENV, Pathext: '.EXE;.CMD' },
      exists: existsOnly(pnpmExe),
    })

    assert.equal(plan.command, pnpmExe)
    assert.equal(plan.via, 'direct')
    assert.equal(plan.verbatim, false)
    assert.deepEqual(plan.args, ['install', '--frozen-lockfile'])
  })

  test('带空格、中文和 cmd 元字符的路径会被引号完整包住', () => {
    const command = 'C:\\Program Files\\Agent Deck\\pnpm.cmd'
    const line = buildCmdLine(command, ['run', 'build web', 'C:\\work\\a&b'])
    assert.ok(line.includes(`"${command}"`))
    assert.ok(line.includes('"build web"'))
    assert.ok(line.includes('"C:\\work\\a&b"'))
  })

  test('cmd 无法原样传递的 % 会被明确拒绝，而不是静默改写', () => {
    assert.equal(quoteForCmd('a&b'), '"a&b"')
    assert.equal(quoteForCmd(''), '""')
    assert.equal(quoteForCmd('100%'), null)
    assert.throws(
      () =>
        commandPlan('C:\\Tools\\npm.cmd', ['pack', 'C:\\100%\\agentdeck'], {
          platform: 'win32',
          env: WINDOWS_ENV,
        }),
      /无法安全地通过 cmd\.exe 传递/,
    )
  })

  test('runCommand 把 verbatim 选项真正交给 execFileSync', () => {
    const pnpm = 'C:\\Users\\张三\\AppData\\Roaming\\npm\\pnpm.cmd'
    let seen
    const result = runCommand(
      'pnpm',
      ['install', '--frozen-lockfile'],
      { cwd: 'C:\\repo', stdio: 'inherit', env: WINDOWS_ENV },
      {
        platform: 'win32',
        exists: existsOnly(pnpm),
        exec(command, args, options) {
          seen = { command, args, options }
          return 'ok'
        },
      },
    )

    assert.equal(result, 'ok')
    assert.equal(seen.command, 'C:\\Windows\\System32\\cmd.exe')
    assert.equal(seen.options.windowsVerbatimArguments, true)
    assert.equal(seen.options.cwd, 'C:\\repo')
    assert.equal(seen.options.stdio, 'inherit')
  })

  test('spawnCommandSync 走同一份 Windows plan，发射版的长输出命令也能跨平台', () => {
    const pnpm = 'C:\\Users\\张三\\AppData\\Roaming\\npm\\pnpm.cmd'
    let seen
    const result = spawnCommandSync(
      'pnpm',
      ['run', 'check'],
      { cwd: 'C:\\repo', encoding: 'utf8', env: WINDOWS_ENV },
      {
        platform: 'win32',
        exists: existsOnly(pnpm),
        exec(command, args, options) {
          seen = { command, args, options }
          return { status: 0, stdout: 'ok' }
        },
      },
    )

    assert.equal(result.stdout, 'ok')
    assert.equal(seen.command, 'C:\\Windows\\System32\\cmd.exe')
    assert.equal(seen.options.windowsVerbatimArguments, true)
    assert.equal(seen.options.encoding, 'utf8')
  })

  test('Unix 保持原来的直接 exec，不加入 Windows 特殊处理', () => {
    const plan = commandPlan('pnpm', ['install', '--frozen-lockfile'], { platform: 'linux', env: {} })
    assert.deepEqual(plan, {
      command: 'pnpm',
      args: ['install', '--frozen-lockfile'],
      verbatim: false,
      via: 'direct',
    })
  })
})
