import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  TRIGGER_DRAFT_DIR,
  readTriggerCandidate,
  readTriggerCandidates,
  triggerCandidateView,
  type TriggerExecutorLookup,
} from './trigger-draft.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const lookup: TriggerExecutorLookup = async (type, id) => {
  if (type === 'agent' && id === 'agent-1') return { name: '执行者', dispatchable: true }
  if (type === 'agent' && id === 'agent-no-task') return { name: '不能派活', dispatchable: false }
  if (type === 'workflow' && id === 'workflow-1') return { name: '编排', dispatchable: true }
  return null
}

async function writeDraft(
  workDir: string,
  dir: string,
  value: Record<string, unknown>,
): Promise<void> {
  const base = join(workDir, TRIGGER_DRAFT_DIR, dir)
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'trigger.json'), JSON.stringify(value), 'utf8')
}

function baseDraft(source: Record<string, unknown>): Record<string, unknown> {
  return {
    name: '每日巡检',
    source,
    executorType: 'agent',
    executorId: 'agent-1',
    taskText: '',
    enabled: true,
  }
}

describe('触发器候选：读取与规范化', () => {
  test('定时来源：按定时策略补默认值，enabled 始终为 false', async () => {
    const root = await makeTempDir('trigger-draft-schedule')
    try {
      const workDir = join(root, 'work')
      await writeDraft(workDir, 'daily', baseDraft({ kind: 'schedule', cron: '0 9 * * *' }))
      const candidate = await readTriggerCandidate(workDir, 'daily', lookup)
      assert.deepEqual(candidate.problems, [])
      assert.equal(candidate.enabled, false)
      assert.equal(candidate.sourceKind, 'schedule')
      assert.equal(candidate.executorName, '执行者')
      assert.equal(candidate.workDirMode, 'auto')
      assert.equal(candidate.resumeMode, 'fresh')
      assert.equal(candidate.whenBusy, 'skip')
      assert.deepEqual(candidate.draft, {
        name: '每日巡检',
        source: { kind: 'schedule', cron: '0 9 * * *', collector: null },
        executorType: 'agent',
        executorId: 'agent-1',
        taskText: '{{name}}',
        continueTaskText: null,
        workDirMode: 'auto',
        workDir: null,
        resumeMode: 'fresh',
        correlationKey: 'schedule',
        whenBusy: 'skip',
        titleTemplate: null,
      })
    } finally {
      await cleanup(root)
    }
  })

  test('目录来源：默认跟随事件目录，并以 relativeDirectory 分组', async () => {
    const root = await makeTempDir('trigger-draft-directory')
    try {
      const workDir = join(root, 'work')
      await writeDraft(
        workDir,
        'inbox',
        baseDraft({
          kind: 'directory',
          root: '~/inbox',
          include: [],
          groupBy: 'top-subdirectory',
          settleMs: 30_000,
        }),
      )
      const candidate = await readTriggerCandidate(workDir, 'inbox', lookup)
      assert.deepEqual(candidate.problems, [])
      assert.equal(candidate.draft?.workDirMode, 'trigger-directory')
      assert.equal(candidate.draft?.workDir, null)
      assert.equal(candidate.draft?.correlationKey, '{{relativeDirectory}}')
      assert.equal(candidate.draft?.whenBusy, 'queue')
      assert.equal(candidate.draft?.resumeMode, 'fresh')
      assert.equal(candidate.enabled, false)
    } finally {
      await cleanup(root)
    }
  })

  test('显式写 workDir 但省略 workDirMode：与普通创建接口一致，按固定目录处理', async () => {
    const root = await makeTempDir('trigger-draft-fixed-workdir')
    try {
      const workDir = join(root, 'work')
      await writeDraft(
        workDir,
        'inbox-fixed',
        {
          ...baseDraft({
            kind: 'directory',
            root: '~/inbox',
            include: [],
            groupBy: 'top-subdirectory',
            settleMs: 30_000,
          }),
          workDir: '~/tasks/inbox',
        },
      )
      const candidate = await readTriggerCandidate(workDir, 'inbox-fixed', lookup)
      assert.deepEqual(candidate.problems, [])
      assert.equal(candidate.workDirMode, 'fixed')
      assert.equal(candidate.workDir, '~/tasks/inbox')
      assert.equal(candidate.draft?.workDirMode, 'fixed')
      assert.equal(candidate.draft?.workDir, '~/tasks/inbox')
    } finally {
      await cleanup(root)
    }
  })

  test('Webhook 来源：默认自动分配任务目录，并保留环境变量名', async () => {
    const root = await makeTempDir('trigger-draft-webhook')
    try {
      const workDir = join(root, 'work')
      await writeDraft(
        workDir,
        'hook',
        baseDraft({ kind: 'webhook', secretEnv: 'WEBHOOK_SECRET' }),
      )
      const candidate = await readTriggerCandidate(workDir, 'hook', lookup)
      assert.deepEqual(candidate.problems, [])
      assert.equal(candidate.draft?.workDirMode, 'auto')
      assert.equal(candidate.draft?.correlationKey, 'webhook')
      assert.equal(
        candidate.draft?.source.kind === 'webhook' ? candidate.draft.source.secretEnv : null,
        'WEBHOOK_SECRET',
      )
      assert.equal(candidate.enabled, false)
    } finally {
      await cleanup(root)
    }
  })

  test('非法来源、cron、工作目录模式和 Webhook 密钥正文都会拒绝入库', async () => {
    const root = await makeTempDir('trigger-draft-invalid')
    try {
      const workDir = join(root, 'work')
      const cases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['bad-cron', baseDraft({ kind: 'schedule', cron: 'bad' }), /cron 表达式不合法/],
        ['bad-kind', baseDraft({ kind: 'mail' }), /不支持的触发器来源/],
        [
          'bad-mode',
          { ...baseDraft({ kind: 'schedule', cron: '0 9 * * *' }), workDirMode: 'trigger-directory' },
          /只有目录触发器可以使用 trigger-directory/,
        ],
        [
          'missing-workdir',
          { ...baseDraft({ kind: 'webhook' }), workDirMode: 'fixed' },
          /fixed 工作目录模式必须填写/,
        ],
        [
          'secret-body',
          baseDraft({ kind: 'webhook', secretEnv: 'super-secret-value' }),
          /只能写环境变量名/,
        ],
      ]
      for (const [dir, draft, pattern] of cases) {
        await writeDraft(workDir, dir, draft)
        const candidate = await readTriggerCandidate(workDir, dir, lookup)
        assert.equal(candidate.draft, null, dir)
        assert.ok(
          candidate.problems.some((problem) => problem.level === 'error' && pattern.test(problem.message)),
          `${dir}: ${JSON.stringify(candidate.problems)}`,
        )
      }
    } finally {
      await cleanup(root)
    }
  })

  test('未知执行者和没有任务接入点的智能体不能作为触发器执行者', async () => {
    const root = await makeTempDir('trigger-draft-executor')
    try {
      const workDir = join(root, 'work')
      await writeDraft(workDir, 'missing', {
        ...baseDraft({ kind: 'schedule', cron: '0 9 * * *' }),
        executorId: 'missing',
      })
      await writeDraft(workDir, 'no-task', {
        ...baseDraft({ kind: 'schedule', cron: '0 9 * * *' }),
        executorId: 'agent-no-task',
      })
      const missing = await readTriggerCandidate(workDir, 'missing', lookup)
      assert.equal(missing.draft, null)
      assert.ok(missing.problems.some((problem) => /执行智能体不存在/.test(problem.message)))
      const noTask = await readTriggerCandidate(workDir, 'no-task', lookup)
      assert.equal(noTask.draft, null)
      assert.ok(noTask.problems.some((problem) => /没有「任务」接入点/.test(problem.message)))
    } finally {
      await cleanup(root)
    }
  })

  test('候选目录名不能穿越目录', async () => {
    const root = await makeTempDir('trigger-draft-dirname')
    try {
      const workDir = join(root, 'work')
      for (const dir of ['', '.', '..', 'a/b', 'a\\b', 'a\0b']) {
        const candidate = await readTriggerCandidate(workDir, dir, lookup)
        assert.equal(candidate.draft, null, JSON.stringify(dir))
        assert.equal(candidate.problems[0]?.message, '触发器候选目录名无效')
      }
    } finally {
      await cleanup(root)
    }
  })

  test('候选列表按目录名排序，界面视图不暴露内部 draft', async () => {
    const root = await makeTempDir('trigger-draft-list')
    try {
      const workDir = join(root, 'work')
      await writeDraft(workDir, 'b', baseDraft({ kind: 'schedule', cron: '0 9 * * *' }))
      await writeDraft(workDir, 'a', baseDraft({ kind: 'webhook' }))
      const candidates = await readTriggerCandidates(workDir, lookup)
      assert.deepEqual(candidates.map((candidate) => candidate.dir), ['a', 'b'])
      const view = triggerCandidateView(candidates[0]!)
      assert.equal('draft' in view, false)
    } finally {
      await cleanup(root)
    }
  })
})
