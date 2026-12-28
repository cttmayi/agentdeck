import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { spawn } from 'node:child_process'
import { startTaskProtection, taskProtectionPlan } from './macos-task-protection.ts'

class FakeHelper extends EventEmitter {
  unrefCalls = 0

  unref(): this {
    this.unrefCalls += 1
    return this
  }
}

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

function fakeSpawn(calls: SpawnCall[], children: FakeHelper[]): typeof spawn {
  return ((command: string, args: readonly string[], options?: Record<string, unknown>) => {
    calls.push({ command, args, options })
    const child = new FakeHelper()
    children.push(child)
    return child as never
  }) as never
}

describe('macOS 任务 CLI 保护', () => {
  test('只保护目标 CLI PID：caffeinate 防空闲睡眠，taskpolicy 设系统默认档位', () => {
    const plan = taskProtectionPlan({ platform: 'darwin', pid: 4321 })
    assert.deepEqual(plan, {
      caffeinate: {
        command: '/usr/bin/caffeinate',
        args: ['-i', '-w', '4321'],
      },
      taskPolicy: {
        command: '/usr/sbin/taskpolicy',
        args: ['-t', '3', '-l', '3', '-p', '4321'],
      },
    })
    assert.ok(!plan?.caffeinate.args.includes('-d'), '-d 会点亮显示器，不能使用')
  })

  test('非 macOS 或非法 PID 不生成保护命令', () => {
    assert.equal(taskProtectionPlan({ platform: 'linux', pid: 4321 }), null)
    assert.equal(taskProtectionPlan({ platform: 'win32', pid: 4321 }), null)
    assert.equal(taskProtectionPlan({ platform: 'darwin', pid: 0 }), null)
    assert.equal(taskProtectionPlan({ platform: 'darwin', pid: -1 }), null)
    assert.equal(taskProtectionPlan({ platform: 'darwin', pid: 1.5 }), null)
  })

  test('启动两个独立辅助进程，绑定 CLI PID 并 unref', () => {
    const calls: SpawnCall[] = []
    const children: FakeHelper[] = []
    const plan = startTaskProtection(4321, {
      platform: 'darwin',
      spawn: fakeSpawn(calls, children),
      isProcessAlive: () => true,
    })

    assert.notEqual(plan, null)
    assert.deepEqual(
      calls.map((call) => [call.command, ...call.args]),
      [
        ['/usr/bin/caffeinate', '-i', '-w', '4321'],
        ['/usr/sbin/taskpolicy', '-t', '3', '-l', '3', '-p', '4321'],
      ],
    )
    for (const call of calls) {
      assert.equal(call.options?.['detached'], true)
      assert.equal(call.options?.['stdio'], 'ignore')
    }
    assert.deepEqual(children.map((child) => child.unrefCalls), [1, 1])
  })

  test('辅助进程失败只告警，不打断另一个保护，也不影响 CLI 任务', () => {
    const calls: SpawnCall[] = []
    const children: FakeHelper[] = []
    const warnings: string[] = []
    let attempt = 0
    const spawnImpl = ((
      command: string,
      args: readonly string[],
      options?: Record<string, unknown>,
    ) => {
      attempt += 1
      if (attempt === 1) throw new Error('caffeinate 暂不可用')
      calls.push({ command, args, options })
      const child = new FakeHelper()
      children.push(child)
      return child as never
    }) as never

    assert.doesNotThrow(() => {
      startTaskProtection(4321, {
        platform: 'darwin',
        spawn: spawnImpl,
        isProcessAlive: () => true,
        onWarning: (message) => warnings.push(message),
      })
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.command, '/usr/sbin/taskpolicy')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /caffeinate.*caffeinate 暂不可用/)
  })

  test('辅助进程异常退出时给出可观察警告，重复失败不刷屏', () => {
    const calls: SpawnCall[] = []
    const children: FakeHelper[] = []
    const warnings: string[] = []
    startTaskProtection(4321, {
      platform: 'darwin',
      spawn: fakeSpawn(calls, children),
      isProcessAlive: () => true,
      onWarning: (message) => warnings.push(message),
    })

    children[0]?.emit('error', new Error('ENOENT'))
    children[0]?.emit('exit', 1, null)
    children[1]?.emit('exit', 0, null)

    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /caffeinate.*ENOENT/)
  })

  test('测试进程默认不启动系统辅助进程；注入 spawn 的用例才执行', () => {
    const plan = startTaskProtection(4321, {
      platform: 'darwin',
      env: { NODE_TEST_CONTEXT: 'child-v8' },
    })
    assert.equal(plan, null)
  })
})
