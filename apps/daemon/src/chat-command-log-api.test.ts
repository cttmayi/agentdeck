import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

let dataDir: string
let workRoot: string
let runDir: string
let daemon: DaemonHandle
let conversationId: string

function apiPath(...parts: string[]): string {
  return ['', ...parts].join(String.fromCharCode(47))
}

function withPath(endpoint: string, path: string): string {
  return `${endpoint}?path=${encodeURIComponent(path)}`
}

async function readJson<T>(endpoint: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${daemon.url}${endpoint}`, init)
  return { status: response.status, body: (await response.json()) as T }
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

async function waitForFinished(id: string): Promise<Record<string, unknown>> {
  const endpoint = apiPath('api', 'command-processes', id)
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const current = await readJson<Record<string, unknown>>(endpoint)
    if (current.status === 200 && current.body['status'] !== 'running') return current.body
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('命令没有在期限内结束')
}

before(async () => {
  dataDir = await makeTempDir('chat-command-log-api-data')
  workRoot = await makeTempDir('chat-command-log-api-work')
  runDir = join(workRoot, 'command-run')
  await mkdir(runDir, { recursive: true })
  await writeFile(
    join(runDir, 'command-log.cjs'),
    [
      "process.stdout.write('\\u001b[31mred\\u001b[0m\\r\\n')",
      "process.stdout.write('10%\\r100%\\r\\n')",
      "process.stderr.write('oops\\r\\n')",
      'setTimeout(() => {}, 60)',
    ].join('\n'),
  )
  daemon = await startDaemon({
    dataDir,
    workRoot,
    port: 0,
    fsync: false,
    backend: {
      key: 'claude',
      protocol: 'stream-json',
      rejectDetectable: true,
      async probe() {
        return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
      },
      async execute() {
        throw new Error('本测试不执行代理 run')
      },
    } as never,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
  })
  const agent = await readJson<{ id: string }>(
    apiPath('api', 'agents'),
    jsonInit('POST', { name: '命令日志测试执行者', instructions: '' }),
  )
  assert.equal(agent.status, 201)
  const conversation = await readJson<{ conversation: { id: string } }>(
    apiPath('api', 'conversations'),
    jsonInit('POST', { agentId: agent.body.id, text: '', workDir: runDir }),
  )
  assert.equal(conversation.status, 201)
  conversationId = conversation.body.conversation.id
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
  await cleanup(workRoot)
})

test('完整命令日志可只读查看，越界路径和非查看操作被拒绝', async () => {
  const started = await readJson<{ id: string; status: string }>(
    apiPath('api', 'command-processes'),
    jsonInit('POST', {
      conversationId,
      command: 'node command-log.cjs',
      shell: 'shell',
    }),
  )
  assert.equal(started.status, 202)
  const finished = await waitForFinished(started.body.id)
  assert.equal(finished['status'], 'succeeded')
  assert.equal(finished['outputLines'], 3)
  assert.equal(finished['stdout'], 'red\n100%\n')
  assert.equal(finished['stderr'], 'oops\n')
  assert.equal(finished['logAvailable'], true)
  assert.equal(finished['logTruncated'], false)
  assert.ok(String(finished['preview']).includes('100%'))
  assert.ok(String(finished['preview']).includes('[stderr] oops'))

  const logBase = apiPath('api', 'command-processes', started.body.id, 'log')
  const plan = await readJson<{ action: string; canWrite: boolean }>(
    withPath(`${logBase}/open-plan`, 'output.log'),
  )
  assert.equal(plan.status, 200)
  assert.equal(plan.body.action, 'viewer')
  assert.equal(plan.body.canWrite, false)

  const fileResponse = await fetch(`${daemon.url}${withPath(`${logBase}/file`, 'output.log')}`)
  assert.equal(fileResponse.status, 200)
  const log = await fileResponse.text()
  assert.ok(log.includes('red'))
  assert.ok(log.includes('100%'))
  assert.ok(log.includes('[stderr] oops'))
  assert.equal(log.includes('\u001b'), false)
  assert.equal(log.includes('\r'), false)

  const lines = await readJson<{ code: string }>(
    `${withPath(`${logBase}/file-lines`, 'output.log')}&start=1&count=10`,
  )
  assert.equal(lines.status, 409)
  assert.equal(lines.body.code, 'not_line_mode')

  const existsParams = new URLSearchParams()
  existsParams.append('path', 'output.log')
  existsParams.append('path', '../output.log')
  const exists = await readJson<{ paths: Record<string, boolean> }>(
    `${logBase}/exists?${existsParams.toString()}`,
  )
  assert.equal(exists.status, 200)
  assert.equal(exists.body.paths['output.log'], true)
  assert.equal(exists.body.paths['../output.log'], false)

  const escaped = await readJson<{ error: string }>(
    withPath(`${logBase}/file`, '../output.log'),
  )
  assert.equal(escaped.status, 404)
  const opened = await readJson<{ error: string }>(
    withPath(`${logBase}/open`, 'output.log'),
    { method: 'POST' },
  )
  assert.equal(opened.status, 409)

  const missing = await readJson<{ error: string }>(
    withPath(apiPath('api', 'command-processes', 'missing', 'log', 'file'), 'output.log'),
  )
  assert.equal(missing.status, 404)
})
