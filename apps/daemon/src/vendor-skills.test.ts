/**
 * **随包技能 = 技能生成者的独有技能**（D278 有 vendor，D288 改挂载方式）。
 *
 * 使用者原话（D288）："突然想把 distilly 和 skill-creator 复制到『技能生成者』的内置技能，
 * 你觉得如何，**不作为安装来使用，这样就存在卸载等问题**"。
 *
 * 所以这一份测试钉五件事：
 *   ① **读得出**：vendor 目录里两份技能名对得上、正文非空、许可与出处都在；
 *   ② **启动就对齐**：全新工作区起来之后，两份都在**技能生成者的独有技能**里
 *      （含支持文件——distilly 的 `tools/`），而且**不在技能库**；
 *   ③ **内容变了就重写**：目录被改过 ⇒ 下一次启动按 vendor 版本整份写回
 *      （独有技能本来就只读，覆盖没有副作用；"只播种不覆盖"正是 D272 的教训）；
 *   ④ **库里同名旧条目退役**：D278 装进技能库的那两条（来源 `vendor:`）会被删掉——
 *      留着就是双真相；**使用者自己装的同名技能不动**；
 *   ⑤ **注入带着支持文件**：起草时那两份的支持文件跟着下去（不然只剩一个壳）。
 *
 * ⚠️ 全程**不注入任何 fetch**：这条路的价值就是离线可用。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { access, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveLocalPath } from '@agentdeck/skill-source'
import { agentSkillOwner } from '@agentdeck/domain'
import type { Agent, Conversation, Skill } from '@agentdeck/protocol'
import { loadInjectableSkills } from './agent-injectable-skills.ts'
import { platformMemberOf, type PlatformSlot } from './platform-slots.ts'
import { startDaemon, type DaemonHandle } from './server.ts'
import { DRAFTER_INSTRUCTIONS, ensureBuiltinDrafter } from './builtin-drafter.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  BUILTIN_EXCLUSIVE_SKILLS,
  VENDORED_DRAFT_SKILL_NAMES,
  VENDORED_SKILLS,
  alignBuiltinExclusiveSkills,
  pruneDanglingSkillRefs,
  retireLibraryVendoredDraftSkills,
  vendorSkillDir,
} from './vendor-skills.ts'

/** 假后端：这些用例跑不到模型（NFR-T-01）。 */
const fakeBackend = {
  key: 'generic',
  protocol: 'stream-json',
  rejectDetectable: false,
  async probe() {
    return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
  },
  async execute() {
    return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
  },
}

type VendorDaemon = {
  daemon: DaemonHandle
  dataDir: string
  workRoot: string
}

async function openDaemon(
  opts: { dataDir?: string; workRoot?: string; installVendorSkills?: boolean } = {},
): Promise<VendorDaemon> {
  const dataDir = opts.dataDir ?? (await makeTempDir('vendor-ex-data'))
  const workRoot = opts.workRoot ?? (await makeTempDir('vendor-ex-work'))
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    runtimeKey: 'generic',
    workRoot,
    backend: fakeBackend as never,
    onWarn: () => {},
    onInfo: () => {},
    ...(opts.installVendorSkills === undefined
      ? {}
      : { installVendorSkills: opts.installVendorSkills }),
  })
  return { daemon, dataDir, workRoot }
}

async function closeDaemon(d: VendorDaemon): Promise<void> {
  await d.daemon.close()
  await cleanup(d.dataDir)
  await cleanup(d.workRoot)
}

async function workspaceOf(store: DaemonHandle['store']) {
  const id = (await store.listWorkspaceIds())[0]!
  const ws = await store.getWorkspace(id)
  assert.ok(ws, '要有工作区')
  return ws
}

async function memberIdOf(
  store: DaemonHandle['store'],
  slot: PlatformSlot = 'platform-manager',
): Promise<Agent['id']> {
  const ws = await workspaceOf(store)
  const member = await platformMemberOf(store, ws.id, slot)
  assert.ok(member, `要有内置成员 ${slot}`)
  return member.id as Agent['id']
}

/** 内置成员身上独有技能的名字（升序）；默认看平台管理者。 */
async function exclusiveNames(
  store: DaemonHandle['store'],
  slot: PlatformSlot = 'platform-manager',
): Promise<string[]> {
  const owner = agentSkillOwner(await memberIdOf(store, slot))
  return (await store.listExclusiveSkills(owner)).map((s) => s.name).sort()
}

const exists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  )

describe('vendored 技能：内容读得出', () => {
  test('★★★ 两份都能被 resolveLocalPath 认出（名字 / 正文 / 许可 / 出处）', async () => {
    for (const item of VENDORED_SKILLS) {
      const dir = vendorSkillDir(item.name)
      assert.ok(dir, `${item.name}：目录要能解析`)
      const resolved = await resolveLocalPath(dir!)
      assert.equal(resolved.name, item.name, `${item.name}：目录名 = 技能名`)
      assert.ok(resolved.body.length > 0, `${item.name}：正文不能是空的`)
      const files = Object.keys(resolved.files ?? {})
      assert.ok(files.length > 0, `${item.name}：支持文件不能是空的`)
      // 许可文件名随上游（distilly 是 `LICENSE`，skill-creator 是 `LICENSE.txt`）
      assert.ok(
        files.some((f) => /^LICENSE(\.txt)?$/.test(f)),
        `${item.name}：许可原文要跟着（实际：${files.filter((f) => f.includes('LICENSE')).join('、') || '一个都没有'}）`,
      )
      assert.ok(files.includes('UPSTREAM.md'), `${item.name}：出处说明要跟着`)
    }
  })
})

describe('D288：启动对账把它们写成内置成员的独有技能', () => {
  test('★★★ 全新工作区：两份都在独有技能里（含支持文件），技能库里一条都没有', async () => {
    const d = await openDaemon()
    try {
      /*
       * 平台管理者是统一生成入口，默认只挂 skill-creator 与 grilling；
       * 旧技能生成者的 distilly 仍保留在显式兼容槽位里，不进入新工作区。
       */
      assert.deepEqual(
        await exclusiveNames(d.daemon.store),
        [...BUILTIN_EXCLUSIVE_SKILLS['platform-manager']].sort(),
      )
      const owner = agentSkillOwner(await memberIdOf(d.daemon.store))
      const skillCreator = (await d.daemon.store.listExclusiveSkills(owner)).find(
        (s) => s.name === 'skill-creator',
      )!
      assert.ok(
        Object.keys(skillCreator.files).length > 10,
        `skill-creator 的支持文件要整份搬进来（现在 ${String(Object.keys(skillCreator.files).length)} 个）`,
      )
      const ws = await workspaceOf(d.daemon.store)
      const library = (await d.daemon.store.listSkills(ws.id)).map((s) => s.name)
      assert.deepEqual(
        library.filter((n) => VENDORED_DRAFT_SKILL_NAMES.includes(n)),
        [],
        '技能库里不该有它们（独有技能不进库、不进技能页）',
      )
    } finally {
      await closeDaemon(d)
    }
  })

  test('★★ 再启动一次：内容一致 ⇒ 不重写（幂等）', async () => {
    const first = await openDaemon()
    const { dataDir, workRoot } = first
    await first.daemon.close()
    const infos: string[] = []
    const second = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: fakeBackend as never,
      onWarn: () => {},
      onInfo: (m) => infos.push(m),
    })
    try {
      // ⚠️ D334：同上——比唯一来源，不比退役名单
      assert.deepEqual(
        await exclusiveNames(second.store),
        [...BUILTIN_EXCLUSIVE_SKILLS['platform-manager']].sort(),
      )
      assert.ok(
        !infos.some((m) => m.includes('独有技能已对齐')),
        `内容没变就不该重写（实际日志：${infos.join(' | ')}）`,
      )
    } finally {
      await second.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })

  test('★★★ 内容被改过 ⇒ 下一次启动按 vendor 版本整份写回（不是"播种一次"）', async () => {
    const d = await openDaemon()
    const { dataDir, workRoot } = d
    try {
      const owner = agentSkillOwner(await memberIdOf(d.daemon.store))
      // 模拟"目录被改过 / 停在上一个版本"
      await d.daemon.store.writeExclusiveSkill(owner, 'skill-creator', '# 我手改过的版本\n', {
        '手写的.md': 'x',
      })
      await d.daemon.close()

      const infos: string[] = []
      const again = await startDaemon({
        dataDir,
        port: 0,
        fsync: false,
        runtimeKey: 'generic',
        workRoot,
        backend: fakeBackend as never,
        onWarn: () => {},
        onInfo: (m) => infos.push(m),
      })
      try {
        const after = (await again.store.listExclusiveSkills(owner)).find(
          (s) => s.name === 'skill-creator',
        )!
        assert.ok(after.body.length > 500, '正文要回到 vendor 那份')
        assert.ok(!('手写的.md' in after.files), '改出来的幽灵文件要被整份重写抹掉')
        assert.ok(
          infos.some((m) => m.includes('独有技能已对齐')),
          `日志要说清"这一轮对齐了"（实际：${infos.join(' | ')}）`,
        )
      } finally {
        await again.close()
      }
    } finally {
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })

  test('★★ 关掉开关（测试夹具用）⇒ 一份都不写', async () => {
    const d = await openDaemon({ installVendorSkills: false })
    try {
      assert.deepEqual(await exclusiveNames(d.daemon.store), [], '开关关了就什么都不该写')
    } finally {
      await closeDaemon(d)
    }
  })
})

describe('D288：库里的同名旧条目退役（双真相要清掉）', () => {
  test('★★★ 来源 `vendor:` 的两条退役；使用者自己装的同名技能不动', async () => {
    const d = await openDaemon({ installVendorSkills: false })
    try {
      const ws = await workspaceOf(d.daemon.store)
      const now = Date.now()
      const mk = (name: string, sourceRef: string): Skill =>
        ({
          id: `01${name.replace(/-/g, '').toUpperCase()}000000000000000000`.slice(0, 26) as Skill['id'],
          workspaceId: ws.id,
          name,
          description: null,
          body: '# x\n',
          files: {},
          verdictSchemaVersion: 1,
          source: 'local',
          sourceRef,
          version: null,
          createdAt: now,
          updatedAt: now,
        }) as Skill
      const distillySkill = mk('distilly', 'vendor:distilly')
      const mineSkill = mk('skill-creator', 'mine:skill-creator')
      await d.daemon.store.insertSkill(distillySkill)
      await d.daemon.store.insertSkill(mineSkill)

      /*
       * ★★ D335：**同时挂在一个智能体和一个对话上**——退役这两条时要连引用一起摘掉。
       *   老工作区里技能生成者的 `skillIds` 就一直指着这两个已删的 id（使用者看到的
       *   "提示 2 个技能、点开一条都没有"就是它）。
       */
      const agent = await platformMemberOf(d.daemon.store, ws.id, 'assistant')
      assert.ok(agent, '要有「助手」')
      await d.daemon.store.insertAgent({
        ...agent,
        skillIds: [distillySkill.id, mineSkill.id] as Agent['skillIds'],
      })
      const conversation = {
        id: '01CONV0000000000000000000' as Conversation['id'],
        workspaceId: ws.id,
        agentId: agent.id,
        skillIds: [distillySkill.id] as Conversation['skillIds'],
        title: '老对话',
        workDir: null,
        createdAt: now,
        updatedAt: now,
        lastTurnAt: null,
        lastSeenTerminalTurnId: null,
        pinnedAt: null,
        turnCount: 0,
      }
      await d.daemon.store.insertConversation(conversation)

      const retired = await retireLibraryVendoredDraftSkills({
        store: d.daemon.store,
        workspaceId: ws.id,
      })
      assert.deepEqual(retired, ['distilly'], '只退役随包装进来的那份')
      const left = (await d.daemon.store.listSkills(ws.id)).map((s) => s.name).sort()
      assert.deepEqual(left, ['skill-creator'], '使用者自己的同名技能不动')

      /*
       * ★★ D335：**退役只管删记录，摘引用是另一步**（`pruneDanglingSkillRefs`）。
       *   分成两步是因为判据不同：退役看"名字 + 来源是 vendor:"，摘引用看"库里还有没有这个 id"
       *   ——后者才能把历史上任何路径留下的悬空引用都收掉（老机器上那两条就是几轮之前退的）。
       */
      const pruned = await pruneDanglingSkillRefs({ store: d.daemon.store, workspaceId: ws.id })
      assert.deepEqual(pruned, { agents: 1, conversations: 1 }, '悬空引用要摘掉')
      const after = await d.daemon.store.getAgentById(agent.id)
      assert.deepEqual(
        after?.skillIds,
        [mineSkill.id],
        '留在引用里的只剩使用者自己那份同名技能（它还在库里，是合法引用）',
      )
      const conv = await d.daemon.store.getConversation(conversation.id)
      assert.deepEqual(conv?.skillIds, [], '对话侧也摘干净（否则每轮都静静少注入一条）')

      // 幂等：再跑一次什么都不用摘
      const again = await pruneDanglingSkillRefs({ store: d.daemon.store, workspaceId: ws.id })
      assert.deepEqual(again, { agents: 0, conversations: 0 })
    } finally {
      await closeDaemon(d)
    }
  })
})

describe('D335：智能体页那行「N 个技能」说的是"真挂着的"', () => {
  /**
   * ★★★ 使用者报的现象：「技能生成者有 BUG，提示 2 个技能，怀疑之前第 3 方的 skill 还没有删除」。
   *
   * 那个 2 是**引用条数**（`skillIds.length`），而那两条引用指着早已删掉的 vendor 记录
   * ⇒ 界面上写着 2、点开一条都勾不着，而它真正的三条（distilly / skill-creator / grilling）
   * 是**独有技能**，根本不走 `skillIds`。
   *
   * 这里钉两件事：
   *   ① 服务端给的 `skillCount` = 库里还在的引用 + 独有技能（列表与详情同一口径）；
   *   ② 悬空引用在启动时被摘掉（`pruneDanglingSkillRefs`），所以那个数不会再被空气撑大。
   */
  test('★★★ 平台管理者：列表与详情都报 2（两条独有技能），不是引用条数', async () => {
    const d = await openDaemon()
    try {
      const list = (await (await fetch(`${d.daemon.url}/api/agents`)).json()) as {
        agents: Array<{ id: string; slot?: string | null; skillCount?: number; exclusiveSkillCount?: number }>
      }
      const row = list.agents.find((a) => a.slot === 'platform-manager')
      assert.ok(row, '要有平台管理者')
      assert.equal(row.exclusiveSkillCount, 2, '两条独有技能：skill-creator + grilling')
      assert.equal(row.skillCount, 2, '总数 = 库引用 0 + 独有 2')

      const one = (await (await fetch(`${d.daemon.url}/api/agents/${row.id}`)).json()) as {
        skillCount?: number
        exclusiveSkillCount?: number
      }
      assert.equal(one.skillCount, row.skillCount, '详情与列表同一口径（两处都画这个数字）')
      assert.equal(one.exclusiveSkillCount, row.exclusiveSkillCount)
    } finally {
      await closeDaemon(d)
    }
  })

  test('★★★ 指着"不存在的技能"的引用会被摘掉（agent 与对话）', async () => {
    const d = await openDaemon()
    try {
      const ws = await workspaceOf(d.daemon.store)
      const agent = await platformMemberOf(d.daemon.store, ws.id, 'assistant')
      assert.ok(agent, '要有「助手」')
      // 造两条空气引用（正是老工作区里那两条的形状：id 还在、库记录早没了）
      await d.daemon.store.insertAgent({
        ...agent,
        skillIds: ['01GONE00000000000000000000', '01ALSOGONE0000000000000000'] as Agent['skillIds'],
      })
      const pruned = await pruneDanglingSkillRefs({ store: d.daemon.store, workspaceId: ws.id })
      assert.deepEqual(pruned, { agents: 1, conversations: 0 }, '改了一条记录')
      const after = await d.daemon.store.getAgentById(agent.id)
      assert.deepEqual(after?.skillIds, [], '空气引用摘干净')

      /*
       * 界面那个数跟着走：助手自己还挂着一条独有技能（`grilling`），所以是 **1**——
       * 两条空气引用不许再撑数（摘之前那个数是 3）。
       */
      const list = (await (await fetch(`${d.daemon.url}/api/agents`)).json()) as {
        agents: Array<{ id: string; skillCount?: number; exclusiveSkillCount?: number }>
      }
      const row = list.agents.find((a) => a.id === agent.id)
      assert.equal(row?.skillCount, 1, '只剩它自己那条独有技能')
      assert.equal(row?.skillCount, row?.exclusiveSkillCount, '库引用那一半已经是 0')
    } finally {
      await closeDaemon(d)
    }
  })
})

describe('D288：注入时支持文件跟着下去', () => {
  test('★★★ 平台管理者注入带 skill-creator 的支持文件（不是只剩一个 SKILL.md）', async () => {
    const d = await openDaemon()
    try {
      const ws = await workspaceOf(d.daemon.store)
      const managerId = await memberIdOf(d.daemon.store)
      const payloads = await loadInjectableSkills(d.daemon.store, {
        workspaceId: ws.id,
        libraryIds: [],
        exclusive: agentSkillOwner(managerId),
      })
      const skillCreator = payloads.find((p) => p.ref.name === 'skill-creator')
      assert.ok(skillCreator, '要有 skill-creator')
      const files = Object.keys(skillCreator.files ?? {})
      assert.ok(files.length > 10, `支持文件要一起注入（现在 ${String(files.length)} 个）`)
      assert.ok(
        files.some((f) => f.startsWith('scripts/')),
        'scripts/ 下的工具文件要跟着',
      )
    } finally {
      await closeDaemon(d)
    }
  })
})

test('★★ 独有技能真的落在磁盘上（人能打开看）', async () => {
  const d = await openDaemon()
  try {
    const dirs = await readdir(`${d.dataDir}/agents`)
    let found = false
    for (const dir of dirs) {
      if (await exists(`${d.dataDir}/agents/${dir}/skills/skill-creator/SKILL.md`)) found = true
    }
    assert.ok(found, 'SKILL.md 要落在 agents/<目录>/skills/skill-creator/ 下')
  } finally {
    await closeDaemon(d)
  }
})

describe('D290：每个内置成员挂各自的随包技能（名单只有一份）', () => {
  test('★★★ 平台管理者有 skill-creator + grilling；助手有 grilling；旧生成器不再默认创建', async () => {
    const d = await openDaemon()
    try {
      const ws = await workspaceOf(d.daemon.store)
      assert.deepEqual(
        await exclusiveNames(d.daemon.store),
        ['grilling', 'skill-creator'],
        '平台管理者读统一资料包，默认挂 skill-creator 与 grilling',
      )
      assert.deepEqual(await exclusiveNames(d.daemon.store, 'assistant'), ['grilling'])
      for (const kind of ['drafter', 'agent-maker', 'workflow-maker'] as const) {
        assert.equal(await platformMemberOf(d.daemon.store, ws.id, kind), null, `${kind} 不应默认创建`)
      }
      // 名单本身（`BUILTIN_EXCLUSIVE_SKILLS`）是唯一来源
      assert.deepEqual([...BUILTIN_EXCLUSIVE_SKILLS['platform-manager']], ['skill-creator', 'grilling'])
      assert.deepEqual([...BUILTIN_EXCLUSIVE_SKILLS.assistant], ['grilling'])
      assert.deepEqual([...BUILTIN_EXCLUSIVE_SKILLS.drafter], ['distilly', 'skill-creator', 'grilling'])
      assert.deepEqual([...BUILTIN_EXCLUSIVE_SKILLS['agent-maker']], ['grilling'])
    } finally {
      await closeDaemon(d)
    }
  })

  test('★★ 显式兼容旧技能生成者时仍对齐 distilly + skill-creator + grilling', async () => {
    const d = await openDaemon()
    try {
      const ws = await workspaceOf(d.daemon.store)
      const created = await ensureBuiltinDrafter(d.daemon.store, ws.id)
      assert.equal(created.action, 'created')
      const drafter = await platformMemberOf(d.daemon.store, ws.id, 'drafter')
      assert.ok(drafter)
      const aligned = await alignBuiltinExclusiveSkills({
        store: d.daemon.store,
        agentId: drafter.id as Agent['id'],
        names: BUILTIN_EXCLUSIVE_SKILLS.drafter,
      })
      assert.deepEqual(aligned.written.slice().sort(), ['distilly', 'grilling', 'skill-creator'])

      const owner = agentSkillOwner(drafter.id as Agent['id'])
      const payloads = await loadInjectableSkills(d.daemon.store, {
        workspaceId: ws.id,
        libraryIds: [],
        exclusive: owner,
      })
      const distilly = payloads.find((p) => p.ref.name === 'distilly')
      assert.ok(distilly, '旧槽位仍能拿到 distilly')
      assert.ok(
        Object.keys(distilly.files ?? {}).some((file) => file.startsWith('tools/')),
        'distilly 的 tools/ 支持文件也要跟着注入',
      )
    } finally {
      await closeDaemon(d)
    }
  })

  /**
   * ★★ D334：**挂上 `grilling` 只是一半**——身份与资料两处得同时指路。
   *
   * D291 的教训（那次改了两个生成者）：只挂技能不改身份/资料 = 在旧规则上再叠一套
   * （冲突时以谁为准说不清）；只改资料不挂 = "听你挂着的 `grilling`"是空指路
   * （D255 的"两处权威、其中一处是空的"）。所以这条判据把三件事钉在一起：
   *   ① 技能真的挂着（`BUILTIN_EXCLUSIVE_SKILLS.drafter` 里第三份是 grilling）；
   *   ② 身份里点出了它 + 两种来路各听哪份；
   *   ③ 资料包里同样写着怎么问与两种来路（模型读的是那一份）。
   *
   * 变异验证过：把身份里那句"怎么问听你挂着的 `grilling`"删掉 ⇒ 本条当场红。
   */
  test('★★★ 起草者：挂上 grilling 的同时，身份与 material/skill 都指了路', async () => {
    assert.ok(
      [...BUILTIN_EXCLUSIVE_SKILLS.drafter].includes('grilling'),
      '起草者要挂 grilling（问法归它）',
    )
    assert.ok(
      DRAFTER_INSTRUCTIONS.includes('grilling'),
      '身份里要点出"怎么问听你挂着的 grilling"——不点，挂着的技能就是摆设',
    )
    assert.ok(
      DRAFTER_INSTRUCTIONS.includes('distilly') && DRAFTER_INSTRUCTIONS.includes('skill-creator'),
      '身份里要说出两份参考各管一种来路（沉淀 / 新造）',
    )

    const MATERIAL_ROOT = fileURLToPath(new URL('../catalog/material/', import.meta.url))
    const readme = await readFile(join(MATERIAL_ROOT, 'skill', 'README.md'), 'utf8')
    assert.ok(readme.includes('grilling'), '资料包也要写"怎么问不在这一份里"')
    assert.ok(
      readme.includes('distilly') && readme.includes('skill-creator'),
      '资料包要写清两种来路各听哪份（沉淀听 distilly、新造听 skill-creator）',
    )
  })

  test('★★ grilling 的内容与支持文件：SKILL.md + 仓库根的 LICENSE（MIT）', async () => {
    const WS = await makeTempDir('vendor-grill')
    void WS
    const resolved = await resolveLocalPath(vendorSkillDir('grilling')!)
    assert.ok(resolved.body.includes('design tree'), '正文是"设计树 + 分轮"那一份')
    const files = Object.keys(resolved.files ?? {})
    assert.ok(files.includes('LICENSE'), '许可原文要跟着（它取自仓库根）')
    assert.ok(files.includes('UPSTREAM.md'), '出处要跟着')
  })
})
