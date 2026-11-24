/**
 * ★★ D272：**退役**智能体生成者的三份平台技能。
 *
 * 这一组判据守的是"收口"本身：那三份技能在 D111 时是"规范走技能不走指令"的产物，
 * 而 D256 起写法已经全在资料包（`material/agent/`，每次对话前覆盖写）。它们停在 D111，
 * 还在说 `agent-draft.md` / `role: executor` / `skill/<slug>/` —— 留着就是过期的第二真相。
 *
 * 三条要点：
 *   1. 三份**真的被删掉**（老工作区第一次启动会命中）；
 *   2. **幂等**：再跑一次什么都不做（不能每次启动都"删了又删"、也不能删到别的东西）；
 *   3. **只删这三个名字**：使用者自己造的独有技能一个都不动。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import { agentSkillOwner } from '@agentdeck/domain'
import { wsId } from '@agentdeck/domain/testing'
import {
  RETIRED_AGENT_MAKER_SKILLS,
  RETIRED_AGENT_MAKER_SOURCE_REF,
  retireAgentMakerPlatformSkills,
} from './agent-maker-skills.ts'
import { ensureBuiltinAgentMaker } from './builtin-drafter.ts'
import { platformMemberOf } from './platform-slots.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

let dir: string
let store: FileStore
const WS = wsId('ws-d272')

before(async () => {
  dir = await makeTempDir('agent-maker-retire')
  store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
})

after(async () => {
  await cleanup(dir)
})

async function seedLegacy(): Promise<void> {
  await ensureBuiltinAgentMaker(store, WS)
  const maker = (await platformMemberOf(store, WS, 'agent-maker'))!
  const owner = agentSkillOwner(maker.id)
  for (const name of RETIRED_AGENT_MAKER_SKILLS) {
    await store.writeExclusiveSkill(owner, name, `---\nname: ${name}\ndescription: 旧规范\n---\n\n# 旧\n`)
  }
  // 使用者自己造的一条独有技能：不许被删
  await store.writeExclusiveSkill(owner, 'my-own-skill', '---\nname: my-own-skill\ndescription: 我自己的\n---\n\n# 我的\n')
}

describe('retireAgentMakerPlatformSkills：只删那三份，幂等', () => {
  test('★★★ 三份平台技能被删掉、使用者自己那份还在；再跑一次什么都不做', async () => {
    await seedLegacy()
    const maker = (await platformMemberOf(store, WS, 'agent-maker'))!
    const owner = agentSkillOwner(maker.id)

    const first = await retireAgentMakerPlatformSkills(store, WS)
    assert.deepEqual(
      [...first.removed].sort(),
      [...RETIRED_AGENT_MAKER_SKILLS].sort(),
      `该删的正好是那三份（实际：${JSON.stringify(first.removed)}）`,
    )
    const left = (await store.listExclusiveSkills(owner)).map((s) => s.name)
    assert.deepEqual(left, ['my-own-skill'], `只剩使用者自己那份（实际：${JSON.stringify(left)}）`)

    const again = await retireAgentMakerPlatformSkills(store, WS)
    assert.deepEqual(again.removed, [], '幂等：第二次什么都不删')
    assert.deepEqual(
      (await store.listExclusiveSkills(owner)).map((s) => s.name),
      ['my-own-skill'],
      '第二次也不许动到别的技能',
    )
  })

  test('★ 老形态（还在技能库里、sourceRef 标着 platform:agent-maker）也清掉', async () => {
    const maker = (await platformMemberOf(store, WS, 'agent-maker'))!
    void maker
    const now = Date.now()
    for (const name of ['agent-design-norms', 'skill-eligibility']) {
      await store.insertSkill({
        id: `legacy-${name}` as never,
        workspaceId: WS,
        name,
        description: null,
        body: '# 旧\n',
        files: {},
        source: 'local',
        sourceRef: RETIRED_AGENT_MAKER_SOURCE_REF,
        version: null,
        createdAt: now,
        updatedAt: now,
      } as never)
    }
    const out = await retireAgentMakerPlatformSkills(store, WS)
    assert.deepEqual([...out.removed].sort(), ['agent-design-norms', 'skill-eligibility'])
    const names = (await store.listSkills(WS)).map((s) => s.name)
    assert.ok(!names.includes('agent-design-norms'), '库里那条也该没了')
  })
})
