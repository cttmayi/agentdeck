import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  loadSchedules,
  readTriggerBinding,
  saveSchedule,
  saveScheduleRuntime,
  saveScheduleWorkDir,
  triggerDirPath,
  writeTriggerBinding,
  type Schedule,
} from './schedules.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function sampleSchedule(id = 'trigger-1'): Schedule {
  return {
    id,
    workspaceId: 'ws' as Schedule['workspaceId'],
    name: '日志分析',
    enabled: true,
    cron: '0 9 * * *',
    executorType: 'agent',
    executorId: 'agent-1',
    taskText: '首次任务正文',
    continueTaskText: '延续任务正文',
    workDir: null,
    resumeMode: 'resume',
    createdAt: 1,
    updatedAt: 1,
    triggerCount: 0,
    lastRunId: null,
    lastTriggerAt: null,
    records: [],
  }
}

describe('触发器目录', () => {
  test('运行态更新不会覆盖磁盘上已修改的配置和模板', async () => {
    const dir = await makeTempDir('triggers-runtime')
    try {
      const original = sampleSchedule()
      await saveSchedule(dir, original)
      const base = triggerDirPath(dir, original.id)

      const configPath = join(base, 'trigger.json')
      const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      config['name'] = '磁盘上改过的名字'
      await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`)
      await writeFile(join(base, 'create-task.md'), '磁盘上改过的新建模板')
      await writeFile(join(base, 'continue-task.md'), '磁盘上改过的延续模板')

      await saveScheduleRuntime(dir, {
        ...original,
        triggerCount: 7,
        lastRunId: 'run-7' as Schedule['lastRunId'],
        lastTriggerAt: 70,
        records: [
          {
            triggeredAt: 70,
            runId: 'run-7' as Schedule['records'][number]['runId'],
            issueId: 'issue-7',
            status: 'triggered',
            note: null,
          },
        ],
      })

      const afterConfig = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      assert.equal(afterConfig['name'], '磁盘上改过的名字')
      assert.equal(await readFile(join(base, 'create-task.md'), 'utf8'), '磁盘上改过的新建模板')
      assert.equal(await readFile(join(base, 'continue-task.md'), 'utf8'), '磁盘上改过的延续模板')

      const loaded = await loadSchedules(dir)
      assert.equal(loaded.schedules[0]!.name, '磁盘上改过的名字')
      assert.equal(loaded.schedules[0]!.triggerCount, 7)
      assert.equal(loaded.schedules[0]!.records[0]!.runId, 'run-7')
    } finally {
      await cleanup(dir)
    }
  })

  test('首次分配的工作目录只写回 trigger.json，不覆盖模板和其它配置', async () => {
    const dir = await makeTempDir('triggers-workdir')
    try {
      const schedule = sampleSchedule()
      await saveSchedule(dir, schedule)
      const base = triggerDirPath(dir, schedule.id)
      const configPath = join(base, 'trigger.json')
      const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      config['name'] = '磁盘上改过的名字'
      await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`)
      await writeFile(join(base, 'create-task.md'), '磁盘上的新建模板')
      await writeFile(join(base, 'continue-task.md'), '磁盘上的延续模板')

      const workDir = '/work/issue-pinned'
      await saveScheduleWorkDir(dir, schedule.id, workDir, 120)

      const afterConfig = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      assert.equal(afterConfig['workDir'], workDir)
      assert.equal(afterConfig['updatedAt'], 120)
      assert.equal(afterConfig['name'], '磁盘上改过的名字')
      assert.equal(await readFile(join(base, 'create-task.md'), 'utf8'), '磁盘上的新建模板')
      assert.equal(await readFile(join(base, 'continue-task.md'), 'utf8'), '磁盘上的延续模板')
      assert.equal((await loadSchedules(dir)).schedules[0]!.workDir, workDir)
    } finally {
      await cleanup(dir)
    }
  })

  test('工作目录模式随新结构落盘， trigger-directory 往返后保持不变', async () => {
    const dir = await makeTempDir('triggers-workdir-mode')
    try {
      const schedule: Schedule = {
        ...sampleSchedule(),
        workDir: null,
        workDirMode: 'trigger-directory',
      }
      await saveSchedule(dir, schedule)
      const path = join(triggerDirPath(dir, schedule.id), 'trigger.json')
      assert.equal(
        (JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>)['workDirMode'],
        'trigger-directory',
      )
      assert.equal((await loadSchedules(dir)).schedules[0]!.workDirMode, 'trigger-directory')
    } finally {
      await cleanup(dir)
    }
  })

  test('旧配置缺 workDirMode 时按已有目录兼容，首次分配后仍保留 auto', async () => {
    const dir = await makeTempDir('triggers-legacy-workdir-mode')
    try {
      const fixed = { ...sampleSchedule('legacy-fixed'), workDir: '/work/fixed' }
      const auto = { ...sampleSchedule('legacy-auto'), workDir: null }
      await saveSchedule(dir, fixed)
      await saveSchedule(dir, auto)

      for (const id of [fixed.id, auto.id]) {
        const path = join(triggerDirPath(dir, id), 'trigger.json')
        const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
        delete config['workDirMode']
        await writeFile(path, `${JSON.stringify(config, null, 2)}\n`)
      }

      const loaded = await loadSchedules(dir)
      assert.equal(
        loaded.schedules.find((schedule) => schedule.id === fixed.id)!.workDirMode,
        'fixed',
      )
      assert.equal(
        loaded.schedules.find((schedule) => schedule.id === auto.id)!.workDirMode,
        'auto',
      )

      await saveScheduleWorkDir(dir, auto.id, '/work/allocated', 120)
      const autoPath = join(triggerDirPath(dir, auto.id), 'trigger.json')
      const raw = JSON.parse(await readFile(autoPath, 'utf8')) as Record<string, unknown>
      assert.equal(raw['workDir'], '/work/allocated')
      assert.equal(raw['workDirMode'], 'auto')
      assert.equal(
        (await loadSchedules(dir)).schedules.find((schedule) => schedule.id === auto.id)!
          .workDirMode,
        'auto',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('旧的 fresh-same-dir 配置读取时归一为 fresh', async () => {
    const dir = await makeTempDir('triggers-legacy-mode')
    try {
      const schedule = sampleSchedule()
      await saveSchedule(dir, schedule)
      const path = join(triggerDirPath(dir, schedule.id), 'trigger.json')
      const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      const continuation = config['continuation'] as Record<string, unknown>
      continuation['mode'] = 'fresh-same-dir'
      await writeFile(path, `${JSON.stringify(config, null, 2)}\n`)

      assert.equal((await loadSchedules(dir)).schedules[0]!.resumeMode, 'fresh')
    } finally {
      await cleanup(dir)
    }
  })

  test('旧 script 来源读取时归一为定时采集器，保存后升级为 v3 结构', async () => {
    const dir = await makeTempDir('triggers-legacy-script')
    try {
      const schedule = sampleSchedule()
      await saveSchedule(dir, schedule)
      const path = join(triggerDirPath(dir, schedule.id), 'trigger.json')
      const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      config['schemaVersion'] = 2
      config['kind'] = 'script'
      config['source'] = {
        kind: 'script',
        command: ' node ',
        args: ['collect.mjs'],
        cron: '*/15 * * * *',
        timeoutMs: 5000,
        cwd: '~/watcher',
      }
      config['rule'] = {}
      await writeFile(path, `${JSON.stringify(config, null, 2)}\n`)

      const loaded = await loadSchedules(dir)
      assert.deepEqual(loaded.errors, [])
      const migrated = loaded.schedules[0]!
      assert.equal(migrated.cron, '*/15 * * * *')
      assert.deepEqual(migrated.source, {
        kind: 'schedule',
        cron: '*/15 * * * *',
        collector: {
          command: 'node',
          args: ['collect.mjs'],
          timeoutMs: 5000,
          cwd: '~/watcher',
        },
      })
      assert.equal(migrated.correlationKey, '{{correlationKey}}')
      assert.equal(migrated.whenBusy, 'queue')

      await saveSchedule(dir, migrated)
      const saved = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      assert.equal(saved['schemaVersion'], 3)
      assert.equal(saved['kind'], 'schedule')
      assert.deepEqual(saved['source'], migrated.source)
    } finally {
      await cleanup(dir)
    }
  })

  test('可选延续模板落成 continue-task.md，清空后删除该文件', async () => {
    const dir = await makeTempDir('triggers-continue')
    try {
      const schedule = sampleSchedule()
      await saveSchedule(dir, schedule)
      const base = triggerDirPath(dir, schedule.id)
      assert.equal(await readFile(join(base, 'continue-task.md'), 'utf8'), '延续任务正文')

      await saveSchedule(dir, { ...schedule, continueTaskText: null })
      await assert.rejects(() => readFile(join(base, 'continue-task.md'), 'utf8'))
      assert.equal((await loadSchedules(dir)).schedules[0]!.continueTaskText, undefined)
    } finally {
      await cleanup(dir)
    }
  })

  test('线程绑定独立落盘，读回稳定', async () => {
    const dir = await makeTempDir('triggers-binding')
    try {
      const schedule = sampleSchedule()
      await saveSchedule(dir, schedule)
      await writeTriggerBinding(dir, schedule.id, 'issue-42', 42)
      assert.deepEqual(await readTriggerBinding(dir, schedule.id), {
        taskId: 'issue-42',
        updatedAt: 42,
      })
    } finally {
      await cleanup(dir)
    }
  })

  test('旧 schedules/<id>/ 迁入 triggers/<id>/，核对后才删除旧目录且可重复执行', async () => {
    const dir = await makeTempDir('triggers-migrate-dir')
    try {
      const oldDir = join(dir, 'schedules', 'legacy-1')
      await mkdir(oldDir, { recursive: true })
      await writeFile(
        join(oldDir, 'schedule.json'),
        JSON.stringify({
          id: 'legacy-1',
          workspaceId: 'ws',
          name: '旧任务',
          enabled: true,
          cron: '0 8 * * *',
          executorType: 'agent',
          executorId: 'agent-1',
          workDir: null,
          resumeMode: 'resume',
          createdAt: 1,
          updatedAt: 2,
          triggerCount: 4,
          lastRunId: 'run-4',
          lastTriggerAt: 40,
        }),
      )
      await writeFile(join(oldDir, 'task.md'), '旧新建模板')
      await writeFile(
        join(oldDir, 'records.jsonl'),
        `${JSON.stringify({ triggeredAt: 40, runId: 'run-4', issueId: 'issue-4', status: 'triggered', note: null })}\n`,
      )

      const first = await loadSchedules(dir)
      assert.equal(first.migrated?.migrated, 1)
      assert.equal(first.schedules[0]!.id, 'legacy-1')
      assert.equal(first.schedules[0]!.taskText, '旧新建模板')
      assert.equal(first.schedules[0]!.triggerCount, 4)

      const base = triggerDirPath(dir, 'legacy-1')
      assert.equal(JSON.parse(await readFile(join(base, 'trigger.json'), 'utf8'))['id'], 'legacy-1')
      await assert.rejects(() => readFile(join(oldDir, 'schedule.json'), 'utf8'))

      const second = await loadSchedules(dir)
      assert.equal(second.migrated, null)
      assert.equal(second.schedules.length, 1)
    } finally {
      await cleanup(dir)
    }
  })
})
