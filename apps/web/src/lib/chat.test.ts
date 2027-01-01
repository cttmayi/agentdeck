import assert from 'node:assert/strict'
import { agentMemoryEnabled } from './chat.ts'
import { describe, test } from 'node:test'
import {
  applyChoice,
  chatActivationAction,
  chatDraftForm,
  chatFilesState,
  chatRailTabs,
  canChatAgent,
  conversationListStatus,
  effectiveChatRailMode,
  earlierChatCursor,
  executorChoices,
  hasEarlierChatTurns,
  isTurnRunning,
  latestTerminalTurnId,
  mergeChatTurns,
  skillsHeldBackByDaemon,
  stripMemoryPrefix,
  type DraftPick,
} from './chat.ts'
import type { Agent, Skill } from './api.ts'

describe('聊天的纯逻辑', () => {
  test('★ 常驻聊天页再次显示时，AI 生成意图优先于已初始化守卫', () => {
    assert.equal(
      chatActivationAction({
        mounted: true,
        active: true,
        initialized: true,
        hasDraftIntent: true,
      }),
      'draft-intent',
      '长对话已经初始化过，也必须从别的页面「AI 生成…」进入起草态',
    )
    assert.equal(
      chatActivationAction({
        mounted: true,
        active: true,
        initialized: true,
        hasDraftIntent: false,
      }),
      'none',
      '普通切回聊天页继续保留当前长对话，不重新加载',
    )
    assert.equal(
      chatActivationAction({
        mounted: true,
        active: true,
        initialized: false,
        hasDraftIntent: false,
      }),
      'initialize',
      '首次进入聊天页才装载历史对话',
    )
    assert.equal(
      chatActivationAction({
        mounted: true,
        active: false,
        initialized: false,
        hasDraftIntent: true,
      }),
      'none',
      '隐藏时常驻聊天页不抢着消费意图',
    )
  })

  /*
   * ★ D294：这里原来有一条"终态那一列与协议逐项相同"的判据（读协议源码对的）。
   *   终态现在**全站只有一份**（`lib/run-status.ts`），那条判据的意图搬到
   *   `tests/terminal-status.test.ts` 去了——同一件事只该有一个出处，
   *   否则三份测试各钉一半，改的时候谁也说不清哪一处是权威。
   */

  test('"正在跑"看状态，不看界面记没记住那条 run（刷新回来的页面也得对）', () => {
    assert.equal(isTurnRunning({ runId: 'r1', status: 'running' }), true)
    assert.equal(isTurnRunning({ runId: 'r1', status: 'waiting_local_directory' }), true)
    assert.equal(isTurnRunning({ runId: 'r1', status: 'queued' }), true)
    assert.equal(isTurnRunning({ runId: 'r1', status: 'completed' }), false)
    assert.equal(isTurnRunning({ runId: 'r1', status: 'failed' }), false)
    assert.equal(isTurnRunning({ runId: 'r1', status: 'cancelled' }), false)
    // 没跑起来的那一轮（没抢到并发位）不是"正在跑"
    assert.equal(isTurnRunning({ runId: null, status: null }), false)
  })

  test('列表状态执行中优先于未读，成功后绿勾、失败后红叹号', () => {
    assert.equal(conversationListStatus({ running: true, unreadResult: null }), 'running')
    assert.equal(
      conversationListStatus({
        running: true,
        unreadResult: { turnId: 't1', succeeded: true },
      }),
      'running',
    )
    assert.equal(
      conversationListStatus({ running: false, unreadResult: { turnId: 't1', succeeded: true } }),
      'completed-unread',
    )
    assert.equal(
      conversationListStatus({ running: false, unreadResult: { turnId: 't1', succeeded: false } }),
      'failed-unread',
    )
    assert.equal(conversationListStatus({ running: false, unreadResult: null }), null)
  })

  test('最新终态按 seq 取；没有 run 的 error 也是终态，正在跑的轮次不算', () => {
    const turn = (
      id: string,
      seq: number,
      runId: string | null,
      status: string | null,
      error: string | null = null,
    ) => ({ id, seq, runId, status, error })

    assert.equal(latestTerminalTurnId([]), null)
    assert.equal(latestTerminalTurnId([turn('running', 3, 'r3', 'running')]), null)
    assert.equal(latestTerminalTurnId([turn('placeholder', 3, null, null)]), null)
    assert.equal(latestTerminalTurnId([turn('failed-no-run', 4, null, null, '没有执行位')]), 'failed-no-run')
    assert.equal(
      latestTerminalTurnId([
        turn('completed', 1, 'r1', 'completed'),
        turn('failed', 2, 'r2', 'failed'),
        turn('cancelled', 3, 'r3', 'cancelled'),
        turn('running', 4, 'r4', 'running'),
      ]),
      'cancelled',
    )
    assert.equal(
      latestTerminalTurnId([
        turn('same-seq-first', 2, 'r1', 'completed'),
        turn('same-seq-second', 2, 'r2', 'failed'),
      ]),
      'same-seq-second',
    )
  })

  test('分段轮次按 id 去重并按 seq 合并，刷新拿到的新内容覆盖旧内容', () => {
    const turn = (id: string, seq: number, userText: string) => ({ id, seq, userText })
    const merged = mergeChatTurns(
      [turn('t4', 4, '旧'), turn('t2', 2, '二')],
      [turn('t3', 3, '三'), turn('t4', 4, '新'), turn('t2', 2, '二')],
    )
    assert.deepEqual(
      merged.map((item) => [item.id, item.userText]),
      [
        ['t2', '二'],
        ['t3', '三'],
        ['t4', '新'],
      ],
    )
  })

  test('是否还有更早轮次以合并后的数量为准，兼容旧 daemon', () => {
    assert.equal(hasEarlierChatTurns(30, 242, true), true)
    assert.equal(hasEarlierChatTurns(242, 242, true), false)
    assert.equal(hasEarlierChatTurns(10, undefined, true), true)
    assert.equal(hasEarlierChatTurns(10, undefined, undefined), false)
  })

  test('最新回复锚点不会成为向前翻页游标，也不会因刷新丢掉已展开的游标', () => {
    assert.equal(earlierChatCursor([{ seq: 8 }, { seq: 41 }], true, 41), 41)
    assert.equal(earlierChatCursor([{ seq: 8 }, { seq: 41 }], true, 41, 11), 11)
    assert.equal(earlierChatCursor([{ seq: 1 }], true, undefined), 1)
    assert.equal(earlierChatCursor([{ seq: 8 }], false, 41, 11), null)
  })

})

describe('新对话的下拉：skill 是执行者的另一条入口', () => {
  /**
   * Agent / Skill 的字段都很多，这里只填判据用得到的，其余按类型断言放过。
   *
   * ⚠️ 2026-11（S4，D127）：第三个可选参数原来是 `role`，现在是**内置岗位**
   *   （`builtinKind`）。不传 = 用户建的 agent（能聊天、能接任务）。
   */
  const agent = (
    id: string,
    name: string,
    skillIds: string[] = [],
    builtinKind?: Agent['builtinKind'],
  ): Agent =>
    ({
      id,
      name,
      skillIds,
      ...(builtinKind === undefined ? {} : { builtin: true, builtinKind }),
    }) as unknown as Agent
  const skill = (id: string, name: string): Skill => ({ id, name }) as unknown as Skill

  const executors = [agent('a1', '助手'), agent('a2', '算法艺术', ['s1']), agent('a3', '文章写作')]
  const skills = [skill('s1', 'algorithmic-art'), skill('s2', 'skill-creator')]
  const choices = executorChoices(executors, skills, null, true)
  const none: DraftPick = { agentId: '', skillId: '' }

  test('先列执行者，再列**每一条** skill——包括没人挂的那条（顺序稳定）', () => {
    assert.deepEqual(
      choices.map((c) => c.value),
      ['agent:a1', 'agent:a2', 'agent:a3', 'skill:s1', 'skill:s2'],
    )
  })

  test('★ 有主的 skill：选它 = 绑挂着它的那个执行者', () => {
    assert.deepEqual(applyChoice('skill:s1', choices, none, 'a1'), { agentId: 'a2', skillId: 's1' })
  })

  test('★★ 没人挂的 skill 也能选：绑**你当前那个人**，skill 跟着这个对话走', () => {
    // 当前是"文章写作" ⇒ 就该是文章写作 + skill-creator，不许被换成默认的助手
    assert.deepEqual(
      applyChoice('skill:s2', choices, { agentId: 'a3', skillId: '' }, 'a1'),
      { agentId: 'a3', skillId: 's2' },
    )
    // 还没选过谁 ⇒ 用平台默认执行者
    assert.deepEqual(applyChoice('skill:s2', choices, none, 'a2'), { agentId: 'a2', skillId: 's2' })
  })

  test('★ 换成执行者时把 skill 清掉（"我以为在跟 A 说话，其实还带着 B 的 skill"）', () => {
    assert.deepEqual(
      applyChoice('agent:a3', choices, { agentId: 'a2', skillId: 's1' }, null),
      { agentId: 'a3', skillId: '' },
    )
  })

  test('挂在**内置岗位**身上的 skill 算"没人挂"——它们不能被选来聊天', () => {
    /*
     * ⚠️ 2026-11（S4，D127）：这条原来叫"挂在审核者身上的 skill 算没人挂"——判据是
     *   `role === 'reviewer'` 的人不能出现在下拉里。**角色退场**之后，进不来的是
     *   **没有 chat 接入点的平台成员**（记忆整理者 / 沉淀审核者）；用户建的 agent 一律能聊。
     *
     * ★ D324：这里原来用**起草者**当例子，现在技能生成者接了 `chat`（技能页「AI 生成…」
     *   要能进聊天页造技能）⇒ 换成记忆整理者。判据本身没变：**看接入点，不数内置岗位个数**。
     */
    const withDrafter = [...executors, agent('r1', '记忆整理者', ['s2'], 'memory-tidy')]
    const out = executorChoices(withDrafter, skills, null, true)
    assert.equal(out.some((c) => c.value === 'agent:r1'), false, '内置岗位不能出现在下拉里')
    // s2 仍然没有"能聊的人"挂着 ⇒ 它的选项不带主人，选的时候落到当前那个人身上
    assert.deepEqual(
      applyChoice('skill:s2', out, { agentId: 'a1', skillId: '' }, null),
      { agentId: 'a1', skillId: 's2' },
    )
  })

  test('★ 平台管理者与兼容保留的生成者都能出现在下拉里', () => {
    const withManager = [
      ...executors,
      agent('p1', '平台管理者', [], 'platform-manager'),
    ]
    assert.equal(
      executorChoices(withManager, skills, null, true).some((c) => c.value === 'agent:p1'),
      true,
      '平台管理者要在下拉里',
    )
    const withMaker = [...executors, agent('m1', '智能体生成者', [], 'agent-maker')]
    assert.equal(
      executorChoices(withMaker, skills, null, true).some((c) => c.value === 'agent:m1'),
      true,
      '兼容保留的智能体生成者仍要能进入旧对话',
    )
    // 其它内置岗位仍然进不来（起草者 / 记忆整理者）
    const withTidy = [...executors, agent('t1', '记忆整理者', [], 'memory-tidy')]
    const out2 = executorChoices(withTidy, skills, null, true)
    assert.equal(out2.some((c) => c.value === 'agent:t1'), false, '记忆整理者不能出现在下拉里')
  })

  test('★★ 2026-11（D135）：编排生成者（workflow-maker）也要在下拉里——漏了它是真缺陷', () => {
    /*
     * 反例是探针量到的：从编排页点「AI 生成…」进起草态时 `draftChoice` 指向编排生成者，
     * 而它不在选项里 ⇒ 下拉**显示为空**（`select.value` 变成空串），人看到的是一格
     * "谁都不像"的空下拉。它与智能体生成者是同一类岗位（工作就是聊天、产出草稿），
     * 所以判据也走同一份等值集合。
     */
    const withWf = [...executors, agent('w1', '编排生成者', [], 'workflow-maker')]
    const out = executorChoices(withWf, skills, null, true)
    assert.equal(out.some((c) => c.value === 'agent:w1'), true, '编排生成者要在下拉里')
    /*
     * ★ D324：这里原来断言"起草者仍然进不来"。技能生成者接了 `chat`（技能页「AI 生成…」），
     *   所以换成**记忆整理者**——判据是"接入点里有 chat"，不是"内置的都不行"。
     */
    const withTidy2 = [...executors, agent('d1', '记忆整理者', [], 'memory-tidy')]
    assert.equal(
      executorChoices(withTidy2, skills, null, true).some((c) => c.value === 'agent:d1'),
      false,
    )
  })

  test('多个执行者挂了同一个 skill：优先平台默认执行者，否则取列表里第一个', () => {
    const both = [agent('a1', '助手', ['s1']), agent('a2', '算法艺术', ['s1'])]
    const val = (preferred: string | null) =>
      executorChoices(both, skills, preferred, true).find((c) => c.value === 'skill:s1')!.agentId
    assert.equal(val(null), 'a1')
    assert.equal(val('a2'), 'a2')
    assert.equal(val('a3'), 'a1')
  })

  test('认不出来的值：**原样不动**（不偷偷把选中状态改成别人）', () => {
    for (const bad of ['', 'agent:', 'skill:', 'skill:不存在', 'a1', 'agent:a1 ']) {
      assert.deepEqual(applyChoice(bad, choices, { agentId: 'a3', skillId: 's2' }, 'a1'), {
        agentId: 'a3',
        skillId: 's2',
      })
    }
  })

  test('执行者与 skill 的 id 恰好相同时，两个前缀各走各的（不能互相串）', () => {
    // skill 的 id 撞上执行者 x，但它挂的是 y ⇒ 两个前缀必须各走各的
    const collide = [agent('x', '助手'), agent('y', '算法艺术', ['x'])]
    const out = executorChoices(collide, [skill('x', 'lucky')], null, true)
    assert.equal(out.length, 3)
    assert.deepEqual(applyChoice('agent:x', out, none, null), { agentId: 'x', skillId: '' })
    assert.deepEqual(applyChoice('skill:x', out, none, null), { agentId: 'y', skillId: 'x' })
  })

  test('一个执行者都没有 ⇒ 连 skill 也不给选（那些选项最后都要落到某个人身上）', () => {
    assert.deepEqual(executorChoices([], skills, null, true), [])
  })

  /**
   * ★ 旧 daemon：它不认识 `Conversation.skillIds`（请求体没有 zod 校验，未知字段
   * 被**静默忽略**）。
   *
   * 这是这一页很容易真踩上的一档："只重建前端、刷新页面"是日常做法，而那时候
   * 界面会写着"将使用 助手 + skill-creator"，实际那一轮根本没带上它——两边都不
   * 报错。所以旧 daemon 上**没人挂的 skill 干脆不出现**：少一个选项，胜过一个
   * 兑现不了的承诺。
   */
  test('★ 旧 daemon（不认 skillIds）：没人挂的 skill 不进选项，有主的照旧', () => {
    const old = executorChoices(executors, skills, null, false)
    assert.deepEqual(
      old.map((c) => c.value),
      ['agent:a1', 'agent:a2', 'agent:a3', 'skill:s1'],
      '没人挂的 s2 不出现；挂在算法艺术身上的 s1 照旧能选（它走"选它 = 选那个人"）',
    )
    assert.deepEqual(
      applyChoice('skill:s1', old, none, null),
      { agentId: 'a2', skillId: 's1' },
      '有主的 skill 在新旧 daemon 上行为一致',
    )
  })

  test('★ 被旧 daemon 挡住的是哪几条，要用名字报出来（否则列表看起来像坏了）', () => {
    assert.deepEqual(
      skillsHeldBackByDaemon(executors, skills, false).map((s) => s.name),
      ['skill-creator'],
    )
    // 新 daemon 上一条都不挡
    assert.deepEqual(skillsHeldBackByDaemon(executors, skills, true), [])
    // 一个执行者都没有时，页面说的是"先去建一个执行者"，不是"被挡住了"
    assert.deepEqual(skillsHeldBackByDaemon([], skills, false), [])
  })
})

/**
 * 聊天右栏底部那一栏「工作目录的文件」该不该画。
 *
 * 三种情况长得像、处理却不一样，而这里出过一次"看起来像没数据"的事故
 * （任务页那一栏把"取不到"画成了骨架屏 ⇒ 与"还在加载"长得一模一样）。
 */
describe('聊天里的「工作目录的文件」这一栏', () => {
  const base = { drafting: false, conversationId: 'c1', capability: true }

  test('正常：对话在、daemon 认那条接口 ⇒ 交给 WorkDirTree 去取', () => {
    assert.equal(chatFilesState(base), 'ready')
  })

  test('★ 草稿态不画：还没有对话，也就还没有目录（画个空壳会让人以为本来该有东西）', () => {
    assert.equal(chatFilesState({ ...base, drafting: true }), 'hidden')
    assert.equal(chatFilesState({ ...base, conversationId: null }), 'hidden')
    assert.equal(chatFilesState({ ...base, conversationId: '' }), 'hidden')
  })

  test('★ 草稿态优先于能力：那时连目录都没有，谈不上"这个 daemon 支不支持"', () => {
    assert.equal(chatFilesState({ ...base, drafting: true, capability: false }), 'hidden')
  })

  test('★ 旧 daemon（没有 conversation-files）⇒ 说明原因，不去撞 404', () => {
    assert.equal(chatFilesState({ ...base, capability: false }), 'unsupported')
  })
})

describe('聊天右侧页签', () => {
  test('目录、协作、实验始终是三项，没有内容只改变可用性', () => {
    const tabs = chatRailTabs({ filesState: 'hidden', hasCollaboration: false, hasExperiment: false })
    assert.deepEqual(Object.keys(tabs), ['files', 'collaboration', 'experiments'])
    assert.deepEqual(tabs, {
      files: { available: false },
      collaboration: { available: false },
      experiments: { available: false },
    })
    assert.equal(effectiveChatRailMode('files', tabs), null)
  })

  test('首选页签不可用时不保留假选中，退到第一个可用页签', () => {
    const tabs = chatRailTabs({ filesState: 'ready', hasCollaboration: false, hasExperiment: false })
    assert.equal(effectiveChatRailMode('collaboration', tabs), 'files')
    assert.equal(effectiveChatRailMode('experiments', tabs), 'files')
  })

  test('协作与实验有内容后可用，顺序仍由固定页签决定', () => {
    const tabs = chatRailTabs({ filesState: 'unsupported', hasCollaboration: true, hasExperiment: true })
    assert.equal(effectiveChatRailMode('files', tabs), 'collaboration')
    assert.equal(effectiveChatRailMode('experiments', tabs), 'experiments')
  })
})

describe('新建对话表单', () => {
  test('协作可以设置工作目录，但不提供技能选择', () => {
    assert.deepEqual(chatDraftForm('collaboration'), {
      showWorkDir: true,
      showSkills: false,
      showConversationHelp: false,
    })
  })

  test('普通对话和实验各保留自己的工作目录规则', () => {
    assert.equal(chatDraftForm('conversation').showWorkDir, true)
    assert.equal(chatDraftForm('experiment').showWorkDir, false)
    assert.equal(chatDraftForm('conversation').showSkills, true)
    assert.equal(chatDraftForm('experiment').showSkills, false)
  })
})

describe('记忆触发词（分批第 240 批）', () => {
  const PREFIXES = ['记住：', '以后', '下次别']

  test('★★ 只认开头：剥掉前缀，剩下的就是那条记忆', () => {
    assert.deepEqual(stripMemoryPrefix('记住：以后报告都用中文', PREFIXES), {
      text: '以后报告都用中文',
      prefix: '记住：',
    })
    assert.deepEqual(stripMemoryPrefix('  以后用 pnpm，不要 npm', PREFIXES), {
      text: '用 pnpm，不要 npm',
      prefix: '以后',
    })
  })

  test('★★ 不在开头就不算（"我记住：…"里那个词不触发）', () => {
    assert.equal(stripMemoryPrefix('我记住：这件事了', PREFIXES), null)
    assert.equal(stripMemoryPrefix('你以后别这样', PREFIXES), null)
  })

  test('★ 剥完太短（< 4 字）不算——"记住：好"不是一条记忆', () => {
    assert.equal(stripMemoryPrefix('记住：好', PREFIXES), null)
    assert.equal(stripMemoryPrefix('记住：', PREFIXES), null)
    assert.equal(stripMemoryPrefix('记住：   ', PREFIXES), null)
  })

  test('★ 触发词表为空 = 这个功能关着（不是"每句都算"）', () => {
    assert.equal(stripMemoryPrefix('记住：以后报告都用中文', []), null)
  })

  test('★★ 长的前缀先匹配（同时配了「记住：」与「记住」时，冒号要被剥掉）', () => {
    assert.deepEqual(stripMemoryPrefix('记住：报告用中文', ['记住', '记住：']), {
      text: '报告用中文',
      prefix: '记住：',
    })
  })

  test('★ 空串 / 纯空白不炸', () => {
    assert.equal(stripMemoryPrefix('', PREFIXES), null)
    assert.equal(stripMemoryPrefix('   ', PREFIXES), null)
  })
})

/**
 * 记忆总开关（分批第 245 批）：`agentMemoryEnabled` 的三条判据。
 *
 * 最容易写错的是**缺省那一档**：老记录里没有 `memoryEnabled` 这个键，而它们的记忆
 * 一直在用。写成 `=== true` 会让所有现存智能体在界面上显示"关着"——那是静默失忆。
 */
describe('记忆总开关：agentMemoryEnabled', () => {
  test('★ 缺省（没有这个键）⇒ 开（老记录不许静默失忆）', () => {
    assert.equal(agentMemoryEnabled('a1', [{ id: 'a1' }]), true)
  })

  test('★ 显式 false ⇒ 关；显式 true ⇒ 开', () => {
    assert.equal(agentMemoryEnabled('a1', [{ id: 'a1', memoryEnabled: false }]), false)
    assert.equal(agentMemoryEnabled('a1', [{ id: 'a1', memoryEnabled: true }]), true)
  })

  test('★★ 还没选智能体（空 id）⇒ 关（没有"记进谁"这件事）', () => {
    assert.equal(agentMemoryEnabled('', [{ id: 'a1' }]), false)
  })

  test('★★ 列表还没到（找不到这个 agent）⇒ **不拦**（首帧不该看起来像功能坏了）', () => {
    assert.equal(agentMemoryEnabled('a1', []), true)
  })
})

/**
 * ★ 2026-11（D152）：**「能不能当对话执行者」只有一处判据**。
 *
 * 之前有三处各自判：`executorChoices` 里那一段、`Chat.svelte` 的 `executors`、
 * `skillsHeldBackByDaemon` 里的 `builtinKind === undefined`。三条判据今天**碰巧**
 * 一致（平台成员默认没有 `chat`），但那是运气：只要某个成员的 `entries` 里出现
 * `chat`（完全合法的数据），三处就会给出不同答案，而分叉的表现是
 * "下拉里有它、点进去又说它不能聊"这种没法解释的组合。
 */
describe('★ 能聊天 = 接入点里有 chat（一处定义，三处都读它）', () => {
  function withEntries(id: string, entries: string[], extra: Partial<Agent> = {}): Agent {
    return { id, name: id, skillIds: [], ...extra, entries } as unknown as Agent
  }

  test('★★ 平台成员只要接入点里有 chat 就能聊——不再看岗位', () => {
    // 起草者：平台成员，但**被给**了 chat 入口（数据里合法的形态）
    const drafterWithChat = withEntries('d1', ['chat', 'action:skill-draft'], {
      builtin: true,
      builtinKind: 'drafter',
      owner: 'platform',
    })
    assert.equal(canChatAgent(drafterWithChat), true, '判据是 entries，不是 builtinKind')
    const out = executorChoices([drafterWithChat], [], null, true)
    assert.equal(out.some((c) => c.value === 'agent:d1'), true, '下拉里要能选到它')
  })

  test('★ 用户建的智能体只要把 chat 去掉，就不能聊（能派活 ≠ 能聊天）', () => {
    const taskOnly = withEntries('u1', ['task'], { owner: 'user' })
    assert.equal(canChatAgent(taskOnly), false)
    assert.equal(executorChoices([taskOnly], [], null, true).length, 0)
  })

  test('★ 老 daemon（没有 entries）按内置岗位名单兜底：平台管理者与生成者能聊，记忆整理者不能', () => {
    const manager = { id: 'p1', name: 'p1', skillIds: [], builtin: true, builtinKind: 'platform-manager' } as unknown as Agent
    const maker = { id: 'm1', name: 'm1', skillIds: [], builtin: true, builtinKind: 'agent-maker' } as unknown as Agent
    // ★ D324：技能生成者也在名单里（技能页「AI 生成…」要在老 daemon 上也能进聊天页造技能）
    const drafter = { id: 'd1', name: 'd1', skillIds: [], builtin: true, builtinKind: 'drafter' } as unknown as Agent
    const tidy = { id: 't1', name: 't1', skillIds: [], builtin: true, builtinKind: 'memory-tidy' } as unknown as Agent
    const plain = { id: 'p1', name: 'p1', skillIds: [] } as unknown as Agent
    assert.equal(canChatAgent(manager), true)
    assert.equal(canChatAgent(maker), true)
    assert.equal(canChatAgent(drafter), true)
    assert.equal(canChatAgent(tidy), false, '记忆整理者没有 chat 接入点')
    assert.equal(canChatAgent(plain), true, '用户建的一律能聊')
  })

  test('★★ skillsHeldBackByDaemon 用的是同一句判据（它原来自己写了一份）', () => {
    // 这个 fixture 在上面那段 describe 里局部定义（作用域不同，这里自己造一份）
    const skills: Skill[] = [
      { id: 's1', name: 'algorithmic-art' } as unknown as Skill,
      { id: 's2', name: 'skill-creator' } as unknown as Skill,
    ]
    // 平台成员 + chat 入口 = 执行者 ⇒ 没人挂的 skill 会被挡（旧 daemon 不支持对话带 skill）
    const platformChat = withEntries('p1', ['chat'], { owner: 'platform', builtin: true })
    assert.deepEqual(
      skillsHeldBackByDaemon([platformChat], skills, false).map((s) => s.name),
      ['algorithmic-art', 'skill-creator'],
      '它既然能聊，那"没人挂"的 skill 就都该按它的口径算（两条都没人挂）',
    )
    // 没有 chat 入口 ⇒ 一个执行者都没有 ⇒ 页面该说"先去建一个"，而不是"被挡住了"
    const platformNoChat = withEntries('p2', ['action:skill-draft'], {
      owner: 'platform',
      builtin: true,
    })
    assert.deepEqual(skillsHeldBackByDaemon([platformNoChat], skills, false), [])
  })
})
