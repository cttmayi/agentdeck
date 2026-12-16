import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import portableCommand from '../tools/lint/rules/portable-command.mjs'

const linter = new Linter()

function lint(code: string, filename = 'scripts/example.mjs') {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.mjs', '**/*.js', '**/*.cjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
        plugins: { agentdeck: { rules: { 'portable-command': portableCommand } } },
        rules: { 'agentdeck/portable-command': 'error' },
      },
    ],
    { filename },
  )
}

describe('scripts 外部命令的跨平台护栏', () => {
  test('4aee2156 修复前的 install-app 写法会红，并指出 run-command 的替代入口', () => {
    const messages = lint(
      `
        import { execFileSync } from 'node:child_process'
        execFileSync('pnpm', ['install', '--frozen-lockfile'])
      `,
      'scripts/install-app.mjs',
    )

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/portable-command')
    assert.match(messages[0]?.message ?? '', /scripts\/run-command\.mjs/)
    assert.match(messages[0]?.message ?? '', /runCommand/)
  })

  test('4aee2156 修复前的 .bin/esbuild 直接执行也会红', () => {
    const messages = lint(
      `
        import { execFileSync } from 'node:child_process'
        execFileSync(path.join(ROOT, 'node_modules', '.bin', 'esbuild'), ['--bundle'])
      `,
      'scripts/bundle-package.mjs',
    )

    assert.equal(messages.length, 1)
    assert.match(messages[0]?.message ?? '', /Windows 上 pnpm\/npm\/\.bin 是 \.cmd 垫片/)
  })

  test('动态加载 child_process 也绕不过去', () => {
    const messages = lint(
      `
        const child = process.getBuiltinModule('child_process')
        const also = require('node:child_process')
      `,
    )

    assert.deepEqual(messages.map((message) => message.messageId), ['rawChildProcess', 'rawChildProcess'])
  })

  test('通过 runCommand / spawnCommand 的写法是允许的', () => {
    const messages = lint(`
      import { runCommand, spawnCommand } from './run-command.mjs'
      runCommand('pnpm', ['run', 'check'])
      spawnCommand(process.execPath, ['--version'])
    `)

    assert.deepEqual(messages, [])
  })

  test('唯一适配器和测试脚本不受这条规则阻挡', () => {
    const shared = lint(
      `import { execFileSync } from 'node:child_process'\nexecFileSync('git', ['status'])`,
      'scripts/run-command.mjs',
    )
    const fixture = lint(
      `import { execFile } from 'node:child_process'\nexecFile('node', ['--version'])`,
      'scripts/node-entry.test.mjs',
    )

    assert.deepEqual(shared, [])
    assert.deepEqual(fixture, [])
  })
})
