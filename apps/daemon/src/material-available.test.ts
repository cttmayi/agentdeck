/**
 * ★★ D273：**现场清单**（`material/available.md`）——起对话前按此刻的库写一份，
 * 让生成者不必靠问用户才知道"手头有什么人、有哪些技能"。
 *
 * 三条判据（每条都对应一个会出事的写法）：
 *   1. 能被编排引用的人**列出来**（名字 + 一句摘要）；
 *   2. **只列勾了「编排」接入点的人**——没勾的人（不管是哪一类成员）都不进清单，
 *      也不在清单里解释谁不能用；
 *   3. 技能列出名字 + 说明 + 来源，正文不塞进来（几十条技能全文既贵又没用）。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FileStore } from '@agentdeck/store-file'
import { wsId } from '@agentdeck/domain/testing'
import { ulid } from '@agentdeck/protocol'
import { AVAILABLE_FILE, summarizeAvailable, wantsAvailability, writeAvailabilityMaterial } from './material-available.ts'
import { MATERIAL_DIR } from './material-seed.ts'
import { ensureBuiltinAgents } from './builtin-drafter.ts'
import { saveSchedule, type Schedule } from './schedules.ts'
import { saveWorkflow, type Workflow } from './workflows.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

let dir: string
let store: FileStore
const WS = wsId('ws-d273-available')

before(async () => {
  dir = await makeTempDir('material-available')
  store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
})

after(async () => {
  await cleanup(dir)
})

describe('writeAvailabilityMaterial：这次的现场清单', () => {
  test('★★★ 列出可用的人、技能名与说明，并排除没有编排接入点的成员', async () => {
    await ensureBuiltinAgents(store, WS)
    const now = Date.now()
    // 一个普通执行者：可被编排引用
    await store.insertAgent({
      id: ulid() as never,
      workspaceId: WS,
      name: '资料员',
      instructions: '你是资料员：先把素材里的数字抄进对照表，再写结论。',
      model: null,
      runtimeKey: 'default',
      workDir: null,
      skillIds: [],
      env: {},
      owner: 'user',
      entries: ['chat', 'task', 'workflow'],
      reviewStandard: null,
      createdAt: now,
      updatedAt: now,
    } as never)
    await store.insertSkill({
      id: ulid() as never,
      workspaceId: WS,
      name: 'meeting-notes-format',
      description: '会议纪要的固定形状',
      body: '# x\n',
      files: {},
      source: 'mine',
      sourceRef: 'mine:x',
      version: null,
      createdAt: now,
      updatedAt: now,
    } as never)

    /*
     * 再加一个**使用者自建、但没勾「编排」**的人：判据是接入点，不是成员类别 ⇒ 也不列。
     * （这条钉的正是使用者 D276 的口径："没有勾选编排的，就不用展现"。）
     */
    await store.insertAgent({
      id: ulid() as never,
      workspaceId: WS,
      name: '只用来聊天的人',
      instructions: '你是聊天用的。',
      model: null,
      runtimeKey: 'default',
      workDir: null,
      skillIds: [],
      env: {},
      owner: 'user',
      entries: ['chat'],
      reviewStandard: null,
      createdAt: now,
      updatedAt: now,
    } as never)

    const workDir = join(dir, 'chat-demo')
    const summary = await writeAvailabilityMaterial({ workDir, store, workspaceId: WS, now })
    const text = await readFile(join(workDir, MATERIAL_DIR, AVAILABLE_FILE), 'utf8')

    assert.ok(text.includes('## 可以写进编排的人'), '先给可用名单')
    assert.ok(text.includes('`资料员`'), '普通执行者要列出来')
    assert.ok(text.includes('你是资料员'), '带一句摘要（扫一眼就知道他能干什么）')
    assert.ok(text.includes('meeting-notes-format'), '技能要列名字')
    assert.ok(text.includes('会议纪要的固定形状'), '技能要带说明')
    assert.ok(!text.includes('# x\n'), '技能的正文不塞进清单')

    /*
     * ★ D276（使用者："不是平台成员不列名字，而是没有勾选编排的，就不用展现""不用特别去说什么
     *   不能用"）：判据只有一条——**勾没勾「编排」接入点**。没勾的人（含平台成员）不进清单，
     *   也不在清单里解释谁不能用。
     */
    assert.ok(summary.agents.includes('资料员'))
    assert.ok(
      !summary.agents.includes('只用来聊天的人'),
      '没勾「编排」接入点的人不列——判据是接入点，不是"是不是平台成员"',
    )
    assert.ok(!summary.agents.some((n) => n.includes('生成者')), '生成者没有「编排」接入点 ⇒ 不列')
    assert.ok(summary.excluded > 0, '没勾「编排」的人数仍要说得出（只进日志）')
    assert.ok(!text.includes('## 不能写进编排的平台成员'), '不再单列一段"不能用"')
    assert.ok(!text.includes('`编排生成者`'), '没勾「编排」的人不列名字')
    assert.equal(typeof summarizeAvailable(summary), 'string')
  })

  test('★★ 列出当前工作区已有的编排和触发器，不混入其他工作区', async () => {
    const now = Date.now()
    const OTHER = wsId('ws-d273-other')
    await ensureTestWorkspace(store, OTHER)
    const workflow = (id: string, workspaceId: typeof WS, name: string): Workflow => ({
      id,
      workspaceId,
      name,
      code: 'await flow([], "{{task}}")',
      source: 'manual',
      templateKey: null,
      inlineAgents: [],
      createdAt: now,
      updatedAt: now,
    })
    const schedule = (
      id: string,
      workspaceId: typeof WS,
      name: string,
    ): Schedule => ({
      id,
      workspaceId,
      name,
      enabled: true,
      cron: '0 * * * *',
      executorType: 'agent',
      executorId: 'assistant',
      taskText: '巡检',
      workDir: null,
      resumeMode: 'fresh',
      createdAt: now,
      updatedAt: now,
      triggerCount: 0,
      lastRunId: null,
      lastTriggerAt: null,
      records: [],
    })
    await saveWorkflow(dir, workflow('wf-current', WS, '本区编排'))
    await saveWorkflow(dir, workflow('wf-other', OTHER, '别区编排'))
    await saveSchedule(dir, schedule('trig-current', WS, '本区触发器'))
    await saveSchedule(dir, schedule('trig-other', OTHER, '别区触发器'))

    const workDir = join(dir, 'chat-available-scope')
    const summary = await writeAvailabilityMaterial({
      workDir,
      store,
      workspaceId: WS,
      dataDir: dir,
      now,
    })
    const text = await readFile(join(workDir, MATERIAL_DIR, AVAILABLE_FILE), 'utf8')
    assert.deepEqual(summary.workflows, ['本区编排'])
    assert.deepEqual(summary.triggers, ['本区触发器'])
    assert.ok(text.includes('本区编排') && text.includes('本区触发器'))
    assert.ok(!text.includes('别区编排') && !text.includes('别区触发器'))
  })

  test('★ 哪个槽位要清单：平台管理者和兼容生成器', () => {
    assert.equal(wantsAvailability('platform-manager'), true)
    assert.equal(wantsAvailability('workflow-maker'), true)
    assert.equal(wantsAvailability('agent-maker'), true)
    assert.equal(wantsAvailability('drafter'), false, '起草者的输入是素材，不是"库里有什么人"')
    assert.equal(wantsAvailability(null), false)
  })
})
