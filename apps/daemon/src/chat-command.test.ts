import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { runChatCommand } from './chat-command.ts'

describe('聊天命令执行', () => {
  test('返回 stdout、stderr 与退出码', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'agentdeck-chat-command-'))
    try {
      await writeFile(join(cwd, 'run.cjs'), "console.log('out'); console.error('err')\n")
      const out = await runChatCommand({ command: 'node run.cjs', cwd })
      assert.equal(out.exitCode, 0)
      assert.match(out.stdout, /out/)
      assert.match(out.stderr, /err/)
      assert.equal(out.error, null)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('只保留输出末尾并标明截断', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'agentdeck-chat-command-'))
    try {
      await writeFile(
        join(cwd, 'run.cjs'),
        "for (let i = 0; i < 20; i++) console.log(i)\n",
      )
      const out = await runChatCommand({
        command: 'node run.cjs',
        cwd,
        maxOutputChars: 12,
      })
      assert.equal(out.truncated, true)
      assert.ok(out.stdout.length <= 12)
      assert.match(out.stdout, /19/)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
