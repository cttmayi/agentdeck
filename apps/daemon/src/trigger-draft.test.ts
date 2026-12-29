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
  schemaVersion: 2,
  id: 'inbox-watcher',
  name: '收件箱监听',
  version: '1.0.0',
  description: '发现新文件后提交触发请求。',
  configSchema: 'config.schema.json',
  permissions: { network: [], secrets: [], filesystem: 'service-data' },
  executors: [{ key: 'file-executor', name: '文件执行者', description: '处理文件变化。' }],
  triggers: [{ key: 'changed', name: '文件变化', description: '文件出现或变化。', executor: 'file-executor' }],
}

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    directory: { type: 'string', title: '监听目录' },
  },
}

async function writeServiceCandidate(
  workDir: string,
  dir: string,
  options: { manifest?: unknown; schema?: unknown; entry?: string | null } = {},
): Promise<void> {
  const root = join(workDir, 'trigger-draft', dir)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify(options.manifest ?? manifest), 'utf8')
  await writeFile(join(root, 'config.schema.json'), JSON.stringify(options.schema ?? schema), 'utf8')
  if (options.entry !== null) {
    await writeFile(join(root, 'src', 'index.mjs'), options.entry ?? '// service\n', 'utf8')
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
    assert.equal(candidate.executors[0]?.key, 'file-executor')
    assert.equal(candidate.triggers[0]?.key, 'changed')
    assert.equal(candidate.triggers[0]?.executor, 'file-executor')
    assert.equal(candidate.configFieldCount, 1)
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
