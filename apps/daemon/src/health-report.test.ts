import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { getRuntimeDescriptor } from '@agentdeck/agent-core'
import { collectHealthReport } from './health-report.ts'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function backendFor(key: string, command: string, version: string | null, available = true): never {
  return {
    key,
    protocol: 'stream-json',
    rejectDetectable: false,
    async probe() {
      return { available, command, cliVersion: version }
    },
    async execute() {
      throw new Error('健康检查测试不执行任务')
    },
  } as never
}

test('健康报告汇总运行环境、存储和执行权限档位', async () => {
  const root = await makeTempDir('health-report-ok')
  try {
    const descriptor = getRuntimeDescriptor('codex')
    const report = await collectHealthReport({
      backend: backendFor('codex', descriptor.command, '0.157.1'),
      descriptor,
      store: {
        async logStorage() {
          return {
            totalBytes: 4096,
            treeBytes: { data: 3072, logs: 1024 },
            collections: [{}, {}, {}],
          }
        },
      },
      dataDir: join(root, 'data'),
      workDir: join(root, 'work'),
      skillsDir: join(root, 'skills'),
      protocolVersion: 1,
      version: '0.9.6',
      commit: 'abc1234',
      webBuild: 'index-test.js',
      sandboxMode: 'workdir-write',
      activeRunCount: 2,
      startedAt: 1_000,
      debug: false,
      appUpdate: null,
      homeDir: join(root, 'home'),
      gitProbe: async () => ({ available: true, version: '2.50.0' }),
      sandboxProbe: async () => ({
        mode: 'workdir-write',
        available: true,
        tool: 'sandbox-exec',
        reason: null,
      }),
      now: () => new Date(11_000),
    })

    assert.equal(report.status, 'ok')
    assert.equal(report.summary.error, 0)
    assert.equal(report.runtime.available, true)
    assert.equal(report.execution.preset, 'workspace-write')
    assert.equal(report.execution.mode, 'workdir-write')
    assert.equal(report.execution.available, true)
    assert.equal(report.execution.tool, 'sandbox-exec')
    assert.equal(report.execution.activeRuns, 2)
    assert.deepEqual(report.storage, {
      totalBytes: 4096,
      treeBytes: { data: 3072, logs: 1024 },
      collections: 3,
    })
    assert.equal(report.system.uptimeSeconds, 10)
    assert.match(report.text, /AgentDeck 系统健康报告/)
    assert.match(report.text, /执行权限档位：仅工作目录可写（workspace-write）/)
  } finally {
    await cleanup(root)
  }
})

test('workspace-write 缺少系统工具时直接报错，不静默降级', async () => {
  const root = await makeTempDir('health-report-sandbox-missing')
  try {
    const descriptor = getRuntimeDescriptor('codex')
    const report = await collectHealthReport({
      backend: backendFor('codex', descriptor.command, '0.157.1'),
      descriptor,
      store: {
        async logStorage() {
          return { totalBytes: 0, treeBytes: { data: 0, logs: 0 }, collections: [] }
        },
      },
      dataDir: join(root, 'data'),
      workDir: join(root, 'work'),
      skillsDir: join(root, 'skills'),
      protocolVersion: 1,
      version: '0.9.6',
      commit: 'abc1234',
      webBuild: 'index-test.js',
      sandboxMode: 'workdir-write',
      activeRunCount: 0,
      startedAt: 0,
      debug: false,
      appUpdate: null,
      homeDir: join(root, 'home'),
      gitProbe: async () => ({ available: true, version: '2.50.0' }),
      sandboxProbe: async () => ({
        mode: 'workdir-write',
        available: false,
        tool: null,
        reason: '找不到 bwrap',
      }),
    })

    assert.equal(report.status, 'error')
    assert.equal(report.execution.available, false)
    assert.ok(
      report.checks.some(
        (check) => check.id === 'execution' && check.status === 'error' && check.detail === '找不到 bwrap',
      ),
    )
    assert.match(report.text, /沙箱工具不可用：找不到 bwrap/)
  } finally {
    await cleanup(root)
  }
})

test('健康报告失明失败项，且只输出白名单字段', async () => {
  const root = await makeTempDir('health-report-error')
  try {
    const descriptor = getRuntimeDescriptor('codex')
    const context = {
      backend: backendFor('codex', descriptor.command, null, false),
      descriptor,
      store: {
        async logStorage(): Promise<never> {
          throw new Error('磁盘不可读')
        },
      },
      dataDir: join(root, 'data'),
      workDir: join(root, 'work'),
      skillsDir: join(root, 'skills'),
      protocolVersion: 1,
      version: null,
      commit: null,
      webBuild: null,
      sandboxMode: 'none',
      activeRunCount: 0,
      startedAt: 0,
      debug: true,
      appUpdate: null,
      homeDir: join(root, 'home'),
      gitProbe: async () => ({ available: false, version: null }),
      githubToken: 'do-not-copy-this-secret',
    } as Parameters<typeof collectHealthReport>[0]

    const report = await collectHealthReport(context)
    assert.equal(report.status, 'error')
    assert.ok(report.checks.some((check) => check.id === 'runtime' && check.status === 'error'))
    assert.ok(report.checks.some((check) => check.id === 'storage' && check.status === 'error'))
    assert.ok(report.checks.some((check) => check.id === 'git' && check.status === 'warning'))
    assert.equal(report.text.includes('do-not-copy-this-secret'), false)
    assert.match(report.text, /总体状态：错误/)
  } finally {
    await cleanup(root)
  }
})

test('GET /api/maintenance/health 返回能力标志、结构化数据和可复制报告', async () => {
  const root = await makeTempDir('health-report-api')
  let daemon: Awaited<ReturnType<typeof startDaemon>> | null = null
  try {
    daemon = await startDaemon({
      dataDir: join(root, 'data'),
      workRoot: join(root, 'work'),
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      backend: backendFor('generic', 'fake', '0.0.0'),
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
      gitProbe: async () => ({ available: true, version: '2.50.0' }),
    })
    const identity = (await (await fetch(`${daemon.url}/api/identity`)).json()) as {
      capabilities: string[]
    }
    assert.ok(identity.capabilities.includes('system-health'))

    const response = await fetch(`${daemon.url}/api/maintenance/health`)
    assert.equal(response.status, 200)
    const report = (await response.json()) as {
      schemaVersion: number
      status: string
      text: string
      execution: { preset: string }
    }
    assert.equal(report.schemaVersion, 1)
    assert.equal(report.execution.preset, 'unrestricted')
    assert.match(report.text, /目录/)
    assert.equal(report.text.includes('githubToken'), false)
  } finally {
    if (daemon !== null) await daemon.close()
    await cleanup(root)
  }
})
