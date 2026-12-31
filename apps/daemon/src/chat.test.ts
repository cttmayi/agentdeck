import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Store } from '@agentdeck/domain'
import {
  makeAgent,
  makeConversation,
  makeChatTurn,
  makeRun,
  makeSkill,
  skillId,
  wsId,
} from '@agentdeck/domain/testing'
import type { ChatTurn, Conversation, Run, Skill, SubmitRunRequest } from '@agentdeck/protocol'
import { submitChatTurn, titleFromText, TITLE_MAX } from './chat.ts'
import type { RunExecutor } from './executor.ts'
import { bundledMaterialRoot } from './material-seed.ts'
import type { PlatformSlot } from './platform-slots.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

// ══════════════════════════════════════════════════════════════════
// 标题
// ══════════════════════════════════════════════════════════════════

describe('对话标题从第一句话来', () => {
  test('只取第一个非空行——第一行常常是寒暄，第二行才是正题', () => {
    assert.equal(titleFromText('帮我看看\n\nbuild 为什么挂了'), '帮我看看')
    assert.equal(titleFromText('\n\n  \n真正的第一行\n第二行'), '真正的第一行')
  })

  test('压掉行内连续空白：标题不是原文，是索引', () => {
    assert.equal(titleFromText('  build   为什么   挂了  '), 'build 为什么 挂了')
    assert.equal(titleFromText('a\t\tb'), 'a b')
  })

  test('超长截断并留省略号——不留痕的话"标题"和"我说的话"看起来是同一个东西', () => {
    const long = 'x'.repeat(TITLE_MAX + 40)
    const out = titleFromText(long)
    assert.equal(out.length, TITLE_MAX + 1)
    assert.ok(out.endsWith('…'))
    // 正好等于上限时不截断（少一个字的边界最容易写错）
    const exact = 'y'.repeat(TITLE_MAX)
    assert.equal(titleFromText(exact), exact)
  })

  test('全是空白时给一个能点的名字，不给空串', () => {
    assert.equal(titleFromText(''), '对话')
    assert.equal(titleFromText('   \n\n  '), '对话')
  })
})

// ══════════════════════════════════════════════════════════════════
// 一轮对话
// ══════════════════════════════════════════════════════════════════

interface FakeOptions {
  /** 已经存在的轮次（用来验"接上文"）。 */
  turns?: ChatTurn[]
  /** 上一次带 run 的轮次对应的那条 run。 */
  previousRun?: Run | null
  submit?: (req: SubmitRunRequest) => Promise<unknown>
  conversationWorkDir?: string | null
  /** 技能库里的东西（用来验"谁挂的 + 对话带的"）。 */
  skills?: Skill[]
  /** 执行者身上挂的 skill id。 */
  agentSkillIds?: string[]
  /** 对话自己带的 skill id。`null` = 老记录，键根本不存在。 */
  conversationSkillIds?: string[] | null
  /** ★ D220：对话的标题。`''` = 空对话（「创建对话」造的那种，还没命名）。 */
  conversationTitle?: string
  slot?: PlatformSlot
  ephemeral?: boolean
  externalPaths?: Conversation['externalPaths']
}

/** 只实现这条路径真正用到的那几个方法——不是为了模拟存储，是为了钉住调用顺序。 */
function makeFakes(opts: FakeOptions = {}) {
  const calls: string[] = []
  const inserted: ChatTurn[] = []
  const patches: Array<Record<string, unknown>> = []
  let submitted: SubmitRunRequest | null = null

  const agent = makeAgent({
    id: 'a1',
    name: '助手',
    instructions: '你是助手',
    ...(opts.agentSkillIds ? { skillIds: opts.agentSkillIds.map((id) => skillId(id)) } : {}),
  })
  const conversation = makeConversation({
    id: 'c1',
    agentId: agent.id,
    ...(opts.conversationTitle === undefined ? {} : { title: opts.conversationTitle }),
    workDir: opts.conversationWorkDir ?? null,
    ...(opts.conversationSkillIds ? { skillIds: opts.conversationSkillIds.map((id) => skillId(id)) } : {}),
    ...(opts.ephemeral === true ? { ephemeral: true } : {}),
    ...(opts.externalPaths === undefined ? {} : { externalPaths: opts.externalPaths }),
  })
  if (opts.conversationSkillIds === null) {
    // 老记录：这个键在 JSON 里根本不存在（`Conversation.skillIds` 是后加的）
    delete (conversation as { skillIds?: unknown }).skillIds
  }

  const store = {
    listChatTurns: async () => opts.turns ?? [],
    lastChatTurnWithRun: async () =>
      [...(opts.turns ?? [])].reverse().find((t) => t.runId !== null) ?? null,
    getRun: async () => opts.previousRun ?? null,
    insertChatTurn: async (t: ChatTurn) => {
      calls.push(`insert:${t.seq}`)
      inserted.push(t)
    },
    updateConversation: async (_id: string, patch: Record<string, unknown>) => {
      patches.push(patch)
      return { ...conversation, ...patch } as Conversation
    },
    listSkills: async () => opts.skills ?? [],
    listAgents: async () => [],
    getWorkspace: async () => ({
      platformSlots: opts.slot === undefined ? {} : { [opts.slot]: agent.id },
    }),
    // ★ 2026-11（D111）：独有技能（agents/<id>/skills/ 文件）。聊天路径（注入）会读它，
    //   这里默认空（夹具不造独有技能——共享 ∪ 独有那条线由 agent-maker 的整链测试钉住）。
    listExclusiveSkills: async () => [],
    getExclusiveSkill: async () => null,
    writeExclusiveSkill: async () => {},
    removeExclusiveSkill: async () => false,
  } as unknown as Store

  const executor = {
    submit: async (req: SubmitRunRequest) => {
      calls.push('submit')
      submitted = req
      return opts.submit ? await opts.submit(req) : { kind: 'accepted', runId: req.runId }
    },
  } as unknown as RunExecutor

  return {
    agent,
    conversation,
    store,
    executor,
    calls,
    inserted,
    patches,
    get submitted() {
      return submitted
    },
  }
}

const WORK_ROOT = resolve(process.cwd(), '.cache', 'test-tmp', 'chat-unit')

describe('说一轮：一轮 = 一条 run', () => {
  test('★ 先记下"我说了这句话"，再去建 run（顺序是刻意的）', async () => {
    const f = makeFakes()
    const out = await submitChatTurn(
      f.store, f.executor, f.conversation, f.agent, '你好', 1_700_000_000_000, WORK_ROOT,
    )
    // 两次 insert 是**同一条**轮次（upsert：先落一条只有使用者那句话的，跑起来了再补 runId），
    // 关键是第一次 insert 必须排在 submit 前面——中途崩了才不会出现"说了却消失"。
    assert.deepEqual(f.calls, ['insert:1', 'submit', 'insert:1'])
    assert.equal(f.calls.indexOf('submit'), 1, '★ 轮次落盘必须早于建 run')
    assert.equal(f.inserted[0]!.runId, null, '落盘那一刻还没有 run')
    assert.equal(f.inserted[1]!.runId, f.submitted!.runId)
    assert.equal(out.runId, f.submitted!.runId)
    assert.equal(out.failure, null)
  })

  /*
   * ⚠️ 2026-11（D125）：这里原来是「这一轮不自动审：`reviewerAgentId` 必须是显式的
   *   `null`，不是省略」——聊天这条路的 run 明确声明"这一次不审"，否则会按 agent
   *   配置弹出一条审核 run。
   *
   *   审核 run 退场 ⇒ 没有任何自动审核会被派生，"这一次不审"成了结构性事实，那条
   *   声明也就不需要了。**用例删**。
   *
   *   ⚠️ 它守的三态纪律仍然成立（"没改"必须是键不出现，"不审"必须是显式的 null），
   *   只是现在这个字段本身没了。
   */

  test('★ subject 是对话：报告那条路只认 issue/report/run，所以这条 run 到不了判决', async () => {
    const f = makeFakes()
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.deepEqual(f.submitted!.subject, { type: 'conversation', id: 'c1' })
    assert.equal(f.submitted!.kind, 'execute')
  })

  test('目录：没设过就自动分配 chat-<对话 id>（**通过 `workDir` 字段，不写进正文**）', async () => {
    const f = makeFakes()
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.equal(f.submitted!.workDir, join(WORK_ROOT, 'chat-c1'))
    // ⚠️ 这条断言原来量的是"正文里写着那个目录"，那是模版时代的形状。
    //    现在目录走 `workDir` 字段（= CLI 的 cwd），正文里**没有**它——
    //    所以这里反过来钉住"正文里不该再出现目录"：出现就说明模版又回来了。
    assert.equal(f.submitted!.prompt, '你好')
  })

  test('发送前只加入存在的明确外部路径；再次提到读写路径不降级', async () => {
    const workDir = resolve('/repo/app')
    const outputPath = resolve('/tmp/output.csv')
    const missingPath = resolve('/tmp/missing.csv')
    const fresh = makeFakes({ conversationWorkDir: workDir })
    const checkPath = async (path: string): Promise<boolean> =>
      path !== missingPath
    const first = await submitChatTurn(
      fresh.store,
      fresh.executor,
      fresh.conversation,
      fresh.agent,
      `看一下 ${outputPath}，再看 ${missingPath}，再读 ${join(workDir, 'inside.md')}`,
      1,
      WORK_ROOT,
      { externalPathExists: checkPath },
    )
    assert.deepEqual(first.conversation.externalPaths, [
      { path: outputPath, mode: 'read' },
    ])
    assert.deepEqual(first.externalPathScan, {
      added: [outputPath],
      missing: [missingPath],
    })
    assert.deepEqual(fresh.patches[0]!.externalPaths, first.conversation.externalPaths)
    assert.equal(
      fresh.patches.filter((patch) => 'externalPaths' in patch).length,
      1,
      '已在提交 run 前落盘，后面那条收尾 patch 不再重复写',
    )

    const writable = makeFakes({
      conversationWorkDir: workDir,
      externalPaths: [{ path: outputPath, mode: 'write' }],
    })
    const second = await submitChatTurn(
      writable.store,
      writable.executor,
      writable.conversation,
      writable.agent,
      `继续更新 ${outputPath}`,
      2,
      WORK_ROOT,
      { externalPathExists: checkPath },
    )
    assert.deepEqual(second.conversation.externalPaths, [
      { path: outputPath, mode: 'write' },
    ])
    assert.equal(writable.patches.some((patch) => 'externalPaths' in patch), false)
  })

  test('设过目录就用设过的（"把它接进我的仓库"）', async () => {
    const f = makeFakes({ conversationWorkDir: '/Users/x/proj' })
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.equal(f.submitted!.workDir, '/Users/x/proj')
    assert.ok(!f.submitted!.prompt.includes('/Users/x/proj'))
  })

  test('★ 投递的就是使用者那句话：逐字相同，没有任何包装', async () => {
    const f = makeFakes()
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '看下 build', 1, WORK_ROOT)
    // ★★ 投递的就是那句话本身——**逐字相同**，不是"包含"。
    //    这里刻意用 `equal`：`includes` 放得过"套了一层模版但有那段原文"，
    //    而"不套模版"正是这条用例要钉的事（执行器那一侧还有端到端的一份）。
    assert.equal(f.submitted!.prompt, '看下 build')
  })

  test('第二轮接上文：resumeFromRunId 指向最近一条**带 run**的轮次', async () => {
    const previous = makeRun({ id: 'r1', agentId: 'a1' })
    const f = makeFakes({
      turns: [
        makeChatTurn({ id: 't1', conversationId: 'c1', seq: 1, runId: previous.id }),
        // ⚠️ 尾轮没有 run（上一轮没抢到并发位）——**必须被跳过**，
        //    否则一次失败会把整个对话的上文切断
        makeChatTurn({ id: 't2', conversationId: 'c1', seq: 2, runId: null, error: '没跑起来' }),
      ],
      previousRun: previous,
    })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '继续说', 2, WORK_ROOT)
    assert.equal(f.submitted!.resumeFromRunId, 'r1')
    assert.equal(out.turn.seq, 3, '新轮次的序号是"最大值 + 1"，不是 length + 1')
  })

  test('没抢到并发位：轮次留下来并写明原因，runId 留空，但"我说过"这件事不丢', async () => {
    const f = makeFakes({
      submit: async () => ({ kind: 'rejected', reason: 'no_capacity', retryAfterMs: 2000 }),
    })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 5, WORK_ROOT)
    assert.equal(out.failure, 'no_capacity')
    assert.equal(out.runId, null)
    assert.equal(out.turn.runId, null)
    assert.match(out.turn.error ?? '', /没有空闲的执行位/)
    assert.equal(out.retryAfterMs, 2000)
    // 说话这件事仍然要计入"最近说过话"——否则它在列表里会被当成没动过的对话
    assert.equal(f.patches.at(-1)!.lastTurnAt, 5)
    assert.equal(f.patches.at(-1)!.turnCount, 1)
  })

  /**
   * ★★ D220：**空标题 = 还没命名，由第一句话来命名；改过名的永不再被覆盖。**
   *
   * 这条不变量原来只在 `submitChatTurn` 的注释里写着，没有判据钉它（D333 收尾时发现的）——
   * 而它有两半，只测一半会放过更糟的那种坏法：
   *   ① 空对话（「创建对话」造出来的那种 item）说过第一句话之后**必须**有名字，
   *      否则列表里永远是一排「未命名对话」，人只能靠点进去认；
   *   ② **改过名的对话**不许被随后的发言覆盖（当年就是栽在这里："我改了名，一发言就没了"）。
   */
  test('★★ 空标题（还没命名）由第一句话命名；改过名的永不再被覆盖', async () => {
    const empty = makeFakes({ conversationTitle: '' })
    await submitChatTurn(
      empty.store, empty.executor, empty.conversation, empty.agent, '帮我看看 build 为什么挂了', 5, WORK_ROOT,
    )
    /*
     * 命名是随"最近说过话"那一次 patch 一起写的（同一条记录只改一次）——
     * 所以断言要看 patch 里的 `title`，不是看 conversation 对象（它只是内存里那份）。
     */
    assert.equal(empty.patches.at(-1)!.title, '帮我看看 build 为什么挂了')

    const named = makeFakes({ conversationTitle: '我的对话' })
    await submitChatTurn(named.store, named.executor, named.conversation, named.agent, '第二句话', 5, WORK_ROOT)
    assert.equal(
      'title' in named.patches.at(-1)!,
      false,
      '已经有标题的对话：patch 里连 `title` 这个键都不该出现（出现了就是覆盖）',
    )
  })

  test('执行器直接抛错也要落成一条看得见的轮次，不能让异常吃掉它', async () => {
    const f = makeFakes({
      submit: async () => {
        throw new Error('工作目录建不出来')
      },
    })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 5, WORK_ROOT)
    assert.equal(out.failure, 'error')
    assert.equal(out.turn.error, '工作目录建不出来')
    assert.equal(f.inserted.length, 2, '落一条 + 改成带错误的同一条（upsert，不会多出一条记录）')
  })

  test('agent 的 skill 必须显式带下去——省略会被执行器当成"一个都没有"', async () => {
    const f = makeFakes()
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.ok(Array.isArray(f.submitted!.skills), 'skills 不能是 undefined')
  })

  test('★★ 对话自己带的 skill 与执行者挂的**相加**，不是替换', async () => {
    // 「新对话」里选了一条没人挂的 skill ⇒ 它记在这个对话上，而执行者身上那些
    // 仍然是它的一部分——凭空丢掉等于使用者只挑了一条 skill 就把执行者削了。
    const f = makeFakes({
      skills: [makeSkill({ id: 's1', name: 'one' }), makeSkill({ id: 's2', name: 'two' })],
      agentSkillIds: ['s1'],
      conversationSkillIds: ['s2'],
    })
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.deepEqual(
      (f.submitted!.skills ?? []).map((s) => s.ref.name),
      ['one', 'two'],
    )
  })

  test('★ 同一条 skill 既挂在执行者身上又被对话带上时，只注入一次', async () => {
    // 选的是"挂着它的那个执行者"那种情况：两边会出现同一条，注入两遍等于那份
    // SKILL.md 在上下文里出现两次。
    const f = makeFakes({
      skills: [makeSkill({ id: 's1', name: 'one' })],
      agentSkillIds: ['s1'],
      conversationSkillIds: ['s1'],
    })
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.deepEqual(
      (f.submitted!.skills ?? []).map((s) => s.ref.name),
      ['one'],
    )
  })

  test('★ 记录里留着一条早就卸掉的 skill ⇒ 跳过它，不报错（那条对话该照常能说话）', async () => {
    const f = makeFakes({
      skills: [makeSkill({ id: 's1', name: 'one' })],
      agentSkillIds: ['s1'],
      conversationSkillIds: ['已经卸载了'],
    })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.equal(out.failure, null)
    assert.deepEqual(
      (f.submitted!.skills ?? []).map((s) => s.ref.name),
      ['one'],
    )
  })

  test('★ 老记录没有 skillIds 这个键（后加的字段）⇒ 按"没有"处理，照常跑', async () => {
    const f = makeFakes({
      skills: [makeSkill({ id: 's1', name: 'one' })],
      agentSkillIds: ['s1'],
      conversationSkillIds: null,
    })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.equal(out.failure, null)
    assert.deepEqual(
      (f.submitted!.skills ?? []).map((s) => s.ref.name),
      ['one'],
    )
  })

  test('limits 两个都不设上限（超时管的是"多久没动静"，不是墙钟）', async () => {
    const f = makeFakes()
    await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.deepEqual(f.submitted!.limits, { maxTurns: null, timeoutMs: null })
  })

  test('撞上别的 workspace 的对话也不会写错地方（seq 按对话算）', async () => {
    const f = makeFakes({ turns: [makeChatTurn({ id: 'x', conversationId: 'c1', seq: 7 })] })
    const out = await submitChatTurn(f.store, f.executor, f.conversation, f.agent, '你好', 1, WORK_ROOT)
    assert.equal(out.turn.seq, 8)
    assert.equal(out.turn.conversationId, 'c1')
    assert.equal(out.turn.workspaceId, wsId())
  })

  test('平台管理者直接引用随包资料与现场清单，不向工作目录复制 material/', async () => {
    const root = await makeTempDir('chat-platform-manager')
    try {
      const workDir = join(root, 'workspace')
      const dataDir = join(root, 'data')
      await mkdir(workDir)
      const f = makeFakes({
        slot: 'platform-manager',
        conversationWorkDir: workDir,
        ephemeral: true,
      })
      await submitChatTurn(
        f.store,
        f.executor,
        f.conversation,
        f.agent,
        '修改这个对象',
        1,
        WORK_ROOT,
        { dataDir },
      )

      assert.deepEqual(await readdir(workDir), [])
      const available = join(
        dataDir,
        'runtime',
        'platform-manager',
        f.conversation.workspaceId,
        'available.md',
      )
      assert.match(await readFile(available, 'utf8'), /已有对象/)
      const instructions = f.submitted!.agentRef.instructions ?? ''
      assert.ok(instructions.includes(bundledMaterialRoot()))
      assert.ok(instructions.includes(available))
      assert.match(instructions, /本次是原地编辑/)
    } finally {
      await cleanup(root)
    }
  })
})
