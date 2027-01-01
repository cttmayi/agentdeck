import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ChatCommandManager, runChatCommand } from './chat-command.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

describe('聊天命令执行', () => {
  test('返回 stdout、stderr 与退出码', async () => {
    const cwd = await makeTempDir('chat-command')
    try {
      await writeFile(join(cwd, 'run.cjs'), "console.log('out'); console.error('err')\n")
      const out = await runChatCommand({ command: 'node run.cjs', cwd })
      assert.equal(out.exitCode, 0)
      assert.match(out.stdout, /out/)
      assert.match(out.stderr, /err/)
      assert.equal(out.error, null)
    } finally {
      await cleanup(cwd)
    }
  })

  test('只保留输出末尾并标明截断', async () => {
    const cwd = await makeTempDir('chat-command')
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
      await cleanup(cwd)
    }
  })

  test('后台进程可以被列出、读取输出并终止', async () => {
    const cwd = await makeTempDir('chat-command-manager')
    const manager = new ChatCommandManager()
    try {
      await writeFile(
        join(cwd, 'wait.cjs'),
        "console.log('ready'); setTimeout(() => {}, 60000)\n",
      )
      const started = manager.start({
        conversationId: 'conversation-test',
        conversationTitle: '测试对话',
        command: 'node wait.cjs',
        cwd,
      })
      assert.equal(started.status, 'running')
      assert.equal(manager.runningCount(), 1)
      assert.equal(manager.list()[0]?.id, started.id)

      let detail = manager.get(started.id)
      for (let attempt = 0; attempt < 100 && !detail?.stdout.includes('ready'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        detail = manager.get(started.id)
      }
      assert.match(detail?.stdout ?? '', /ready/)

      const cancelled = await manager.cancel(started.id)
      assert.equal(cancelled?.status, 'cancelled')
      assert.equal(manager.runningCount(), 0)
      assert.equal(manager.list()[0]?.status, 'cancelled')
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })

  test('有输出就不算空闲：总时长超过空闲上限仍能跑完', async () => {
    const cwd = await makeTempDir('chat-command-idle-active')
    const manager = new ChatCommandManager()
    try {
      await writeFile(
        join(cwd, 'tick.cjs'),
        "let n = 0; const t = setInterval(() => { console.log('tick ' + n); if (++n === 8) clearInterval(t) }, 200)\n",
      )
      const started = manager.start({
        conversationId: 'conversation-test',
        command: 'node tick.cjs',
        cwd,
        idleTimeoutMs: 800,
      })
      const final = await manager.wait(started.id)
      assert.ok(final !== null)
      assert.ok(final.durationMs > 800, `总时长应超过空闲上限，实际 ${String(final.durationMs)}ms`)
      assert.equal(final.status, 'succeeded')
      assert.equal(final.timedOut, false)
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })

  test('连续没有输出达到空闲上限才终止', async () => {
    const cwd = await makeTempDir('chat-command-idle-silent')
    const manager = new ChatCommandManager()
    try {
      await writeFile(
        join(cwd, 'silent.cjs'),
        "console.log('ready'); setTimeout(() => {}, 60000)\n",
      )
      const started = manager.start({
        conversationId: 'conversation-test',
        command: 'node silent.cjs',
        cwd,
        idleTimeoutMs: 500,
      })
      const final = await manager.wait(started.id)
      assert.ok(final !== null)
      assert.equal(final.status, 'timed-out')
      assert.equal(final.timedOut, true)
      assert.ok(final.error?.includes('没有任何输出'))
      assert.ok(final.stdout.includes('ready'))
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })
})
