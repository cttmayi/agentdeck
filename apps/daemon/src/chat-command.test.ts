import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ChatCommandManager, runChatCommand } from './chat-command.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('等待超时')
}

async function pathExists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false,
  )
}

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

  test('清理 ANSI、合并回车进度并按到达顺序写入完整日志', async () => {
    const cwd = await makeTempDir('chat-command-log-format')
    const logDir = join(cwd, 'logs')
    const manager = new ChatCommandManager({ logDir })
    try {
      await writeFile(
        join(cwd, 'format.cjs'),
        [
          "process.stdout.write('\\u001b[31mred\\u001b[0m\\n')",
          "process.stdout.write('10%\\r20%\\r100%\\n')",
          "setTimeout(() => process.stderr.write('oops\\n'), 50)",
        ].join('\n'),
      )
      const started = manager.start({
        conversationId: 'conversation-test',
        command: 'node format.cjs',
        cwd,
      })
      const final = await manager.wait(started.id)
      assert.equal(final?.outputLines, 3)
      assert.equal(final?.stdout, 'red\n100%\n')
      assert.equal(final?.stderr, 'oops\n')
      assert.ok(final?.preview.includes('red'))
      assert.ok(final?.preview.includes('100%'))
      assert.ok(final?.preview.includes('[stderr] oops'))
      const log = await manager.withLogFile(started.id, async (path) => await readFile(path, 'utf8'))
      assert.equal(log, 'red\n100%\n[stderr] oops\n')
      assert.equal(final?.logAvailable, true)
      assert.equal(final?.logTruncated, false)
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })

  test('完整日志达到字节上限后停止写入，但继续统计输出行', async () => {
    const cwd = await makeTempDir('chat-command-log-limit')
    const logDir = join(cwd, 'logs')
    const manager = new ChatCommandManager({ logDir, maxLogBytes: 20 })
    try {
      await writeFile(
        join(cwd, 'large.cjs'),
        "for (let i = 0; i < 4; i++) console.log('1234567890')\n",
      )
      const started = manager.start({
        conversationId: 'conversation-test',
        command: 'node large.cjs',
        cwd,
      })
      const final = await manager.wait(started.id)
      assert.equal(final?.outputLines, 4)
      assert.equal(final?.logTruncated, true)
      const log = await manager.withLogFile(started.id, async (path) => await readFile(path))
      assert.equal(log?.byteLength, 20)
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })

  test('清理被淘汰记录的日志，但保留运行中的记录和日志', async () => {
    const cwd = await makeTempDir('chat-command-log-retention')
    const logDir = join(cwd, 'logs')
    const manager = new ChatCommandManager({ logDir, maxHistory: 1 })
    try {
      await writeFile(join(cwd, 'once.cjs'), "console.log('once')\n")
      await writeFile(
        join(cwd, 'wait.cjs'),
        "console.log(process.argv[2]); setTimeout(() => {}, 60000)\n",
      )
      const first = manager.start({
        conversationId: 'conversation-test',
        command: 'node once.cjs',
        cwd,
      })
      await manager.wait(first.id)
      assert.equal(await pathExists(join(logDir, first.id)), true)

      const second = manager.start({
        conversationId: 'conversation-test',
        command: 'node wait.cjs second',
        cwd,
      })
      assert.equal(manager.get(first.id), null)
      await waitFor(async () => !(await pathExists(join(logDir, first.id))))
      await waitFor(() => manager.get(second.id)?.stdout.includes('second') === true)
      const secondLog = await manager.withLogFile(
        second.id,
        async (path) => await readFile(path, 'utf8'),
      )
      assert.ok(secondLog?.includes('second'))

      const third = manager.start({
        conversationId: 'conversation-test',
        command: 'node wait.cjs third',
        cwd,
      })
      assert.equal(manager.get(second.id)?.status, 'running')
      const retained = await manager.withLogFile(
        second.id,
        async (path) => await readFile(path, 'utf8'),
      )
      assert.ok(retained?.includes('second'))
      await Promise.all([manager.cancel(second.id), manager.cancel(third.id)])
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })

  test('启动时清掉旧 daemon 留下且已无法查看的日志目录', async () => {
    const cwd = await makeTempDir('chat-command-log-stale')
    const logDir = join(cwd, 'logs')
    const stale = join(logDir, 'old-process')
    await mkdir(stale, { recursive: true })
    await writeFile(join(stale, 'output.log'), 'old output\n')
    const manager = new ChatCommandManager({ logDir })
    try {
      await writeFile(join(cwd, 'fresh.cjs'), "console.log('fresh')\n")
      const started = manager.start({
        conversationId: 'conversation-test',
        command: 'node fresh.cjs',
        cwd,
      })
      await manager.wait(started.id)
      const log = await manager.withLogFile(started.id, async (path) => await readFile(path, 'utf8'))
      assert.equal(log, 'fresh\n')
      assert.equal(await pathExists(stale), false)
    } finally {
      await manager.close()
      await cleanup(cwd)
    }
  })
})
