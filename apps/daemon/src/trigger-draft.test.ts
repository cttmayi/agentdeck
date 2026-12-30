import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  readTriggerCandidate,
  readTriggerCandidates,
  triggerCandidateView,
} from './trigger-draft.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const manifest = {
  schemaVersion: 5,
  protocolVersion: 1,
  id: 'inbox-watcher',
  name: '收件箱监听',
  version: '1.0.0',
  description: '发现新文件后提交触发请求。',
  configSchema: 'config.schema.json',
  runtime: 'node',
  permissions: { network: [], secrets: [], filesystem: 'service-data' },
}

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    directory: { type: 'string', title: '监听目录' },
    agent: { type: 'string', title: '智能体', 'x-agentdeck': { kind: 'agent' } },
  },
}

async function writeServiceCandidate(
  workDir: string,
  dir: string,
  options: {
    manifest?: unknown
    schema?: unknown
    entry?: string | null
    requirements?: string
  } = {},
): Promise<void> {
  const root = join(workDir, 'trigger-draft', dir)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify(options.manifest ?? manifest), 'utf8')
  await writeFile(join(root, 'config.schema.json'), JSON.stringify(options.schema ?? schema), 'utf8')
  if (options.entry !== null) {
    const runtime = (options.manifest ?? manifest) as { runtime?: unknown }
    await writeFile(
      join(root, 'src', runtime.runtime === 'python' ? 'main.py' : 'index.mjs'),
      options.entry ?? '// service\n',
      'utf8',
    )
  }
  if (options.requirements !== undefined) {
    await writeFile(join(root, 'requirements.txt'), options.requirements, 'utf8')
  }
}

test('触发服务候选读取 manifest、配置结构和固定入口', async () => {
  const workDir = await makeTempDir('trigger-service-candidate')
  try {
    await writeServiceCandidate(workDir, 'inbox')
    const candidate = await readTriggerCandidate(workDir, 'inbox')
    assert.equal(candidate.id, 'inbox-watcher')
    assert.equal(candidate.name, '收件箱监听')
    assert.equal(candidate.version, '1.0.0')
    assert.equal(candidate.summary, '发现新文件后提交触发请求。')
    assert.equal(candidate.configFieldCount, 2)
    assert.equal(candidate.agentFieldCount, 1)
    assert.equal('executors' in candidate, false)
    assert.equal('triggers' in candidate, false)
    assert.deepEqual(candidate.problems, [])
    assert.ok(candidate.draft)
    assert.equal('draft' in triggerCandidateView(candidate), false)
  } finally {
    await cleanup(workDir)
  }
})

test('候选校验拒绝缺入口、坏配置结构与非包内 schema 路径', async () => {
  const workDir = await makeTempDir('trigger-service-invalid')
  try {
    await writeServiceCandidate(workDir, 'no-entry', { entry: null })
    const noEntry = await readTriggerCandidate(workDir, 'no-entry')
    assert.equal(noEntry.draft, null)
    assert.ok(noEntry.problems.some((problem) => problem.message.includes('src/index.mjs')))

    await writeServiceCandidate(workDir, 'bad-schema', { schema: { type: 'string' } })
    const badSchema = await readTriggerCandidate(workDir, 'bad-schema')
    assert.equal(badSchema.draft, null)
    assert.ok(badSchema.problems.some((problem) => problem.message.includes('配置结构无效')))

    await writeServiceCandidate(workDir, 'escape', {
      manifest: { ...manifest, id: 'escape', configSchema: '../outside.json' },
    })
    const escape = await readTriggerCandidate(workDir, 'escape')
    assert.equal(escape.draft, null)
    assert.ok(escape.problems.some((problem) => problem.message.includes('configSchema')))
  } finally {
    await cleanup(workDir)
  }
})

test('Python 候选使用固定 main.py 入口并显示 requirements.txt', async () => {
  const workDir = await makeTempDir('trigger-service-python-candidate')
  try {
    const pythonManifest = {
      ...manifest,
      id: 'python-watcher',
      name: 'Python 监听',
      runtime: 'python',
    }
    await writeServiceCandidate(workDir, 'python', {
      manifest: pythonManifest,
      requirements: 'demo==1.0.0\n',
    })
    const candidate = await readTriggerCandidate(workDir, 'python')
    assert.equal(candidate.runtime, 'python')
    assert.equal(candidate.dependencyFile, 'requirements.txt')
    assert.deepEqual(candidate.problems, [])

    await writeServiceCandidate(workDir, 'python-no-entry', {
      manifest: { ...pythonManifest, id: 'python-no-entry' },
      entry: null,
    })
    const missing = await readTriggerCandidate(workDir, 'python-no-entry')
    assert.ok(missing.problems.some((problem) => problem.message.includes('src/main.py')))
  } finally {
    await cleanup(workDir)
  }
})

test('候选列表按目录稳定排序，目录不存在时返回空列表', async () => {
  const workDir = await makeTempDir('trigger-service-list')
  try {
    assert.deepEqual(await readTriggerCandidates(workDir), [])
    await writeServiceCandidate(workDir, 'zeta', {
      manifest: { ...manifest, id: 'zeta' },
    })
    await writeServiceCandidate(workDir, 'alpha', {
      manifest: { ...manifest, id: 'alpha' },
    })
    const candidates = await readTriggerCandidates(workDir)
    assert.deepEqual(candidates.map((candidate) => candidate.dir), ['alpha', 'zeta'])
  } finally {
    await cleanup(workDir)
  }
})
