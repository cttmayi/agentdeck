import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { exists } from './fs-utils.ts'
import { join } from 'node:path'
import { agentSkillOwner } from '@agentdeck/domain'
import { agentId, makeAgent, wsId } from '@agentdeck/domain/testing'
import type { Agent, MemoryEntry, Workspace } from '@agentdeck/protocol'
import { FileStore } from './file-store.ts'
import { agentsRoot } from './agent-dirs.ts'
import { slugForAgentName } from './agent-slug.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * ★ 2026-11（D111）：**一个智能体 = 一个目录**——`<dataDir>/agents/<id>/`。
 *
 * 钉的是这几件事（设计定稿 `docs/design/agent-directory.md`）：
 *   · 目录形态：agent.json（结构化，**不含指令正文**）+ instructions.md（组装前）；
 *   · 独有技能 = 目录里的文件（skills/<slug>/SKILL.md），不进技能库；
 *   · 老 JSONL 的一次性迁移：幂等、内置带 `instructionsAssembled: true`（老记录存的是
 *     组装后全文）；迁移完成后老 jsonl **删掉**（使用者确认），`.migrated` 标记
 *     留着——备份把 jsonl 放回来也不许重迁复活。
 */

let dir: string
let store: FileStore
const WS = wsId('ws-agent-dirs')

before(async () => {
  dir = await makeTempDir('agent-dirs')
  store = await FileStore.open({ dataDir: dir, fsync: false })
})

after(async () => {
  await store.close()
  await cleanup(dir)
})

function mk(
  id: string,
  over: Partial<Agent> = {},
): Agent {
  /*
   * ★ D231：目录名 = 名字的 slug（不再是 id）。夹具里把 id 拼进名字，目录名就
   *   可预测了（`测试智能体-a-shape`）；不这样写的话，多个夹具智能体同名会被
   *   自动加 `-2` / `-3` 后缀，测试就得反过来推"这次是第几个同名的"。
   */
  return makeAgent({ id: id as Agent['id'], workspaceId: WS, name: `测试智能体-${id}`, ...over })
}

/** 这个夹具智能体的目录名（与 `mk` 的命名规则一致）。 */
function dirOf(id: string, over: Partial<Agent> = {}): string {
  return slugForAgentName(String(over.name ?? `测试智能体-${id}`))
}

/** 老工作区的落盘形状：workspaces.jsonl（wsIndex）+ workspaces/<WS>/log/agent.jsonl（集合名是单数）。 */
async function seedLegacyWorkspace(d2: string, records: Array<Agent & { id: string }>): Promise<void> {
  const now = Date.now()
  const ws: Workspace = {
    id: WS,
    name: '老工作区',
    executeTemplate: '',
    reviewTemplate: '',
    chatTemplate: '',
    defaultAgentId: null,
    locale: 'zh',
    createdAt: now,
    updatedAt: now,
  }
  await appendFile(
    join(d2, 'workspaces.jsonl'),
    JSON.stringify({ seq: 1, at: now, op: 'put', id: String(WS), value: ws }) + '\n',
  )
  const logDir = join(d2, 'workspaces', String(WS), 'log')
  await mkdir(logDir, { recursive: true })
  for (let i = 0; i < records.length; i++) {
    await appendFile(
      join(logDir, 'agent.jsonl'),
      JSON.stringify({ seq: i + 1, at: now, op: 'put', id: records[i]!.id, value: records[i] }) + '\n',
    )
  }
}

describe('一个智能体 = 一个目录（D111）', () => {
  test('★ 目录形态：agent.json 不含指令正文，instructions.md 存**组装前**正文', async () => {
    await store.insertAgent(mk('a-shape', { builtin: true, instructions: '身份块（组装前）' }))
    const json = JSON.parse(
      await readFile(join(agentsRoot(dir), dirOf('a-shape'), 'agent.json'), 'utf8'),
    ) as Record<string, unknown>
    assert.equal(json['name'], '测试智能体-a-shape')
    assert.equal(json['id'], 'a-shape')
    assert.equal(json['instructions'], undefined, '结构化资讯里不许有指令正文（它在 md 里）')
    const md = await readFile(join(agentsRoot(dir), dirOf('a-shape'), 'instructions.md'), 'utf8')
    assert.equal(md, '身份块（组装前）')
  })

  test('★ 读回：instructions 恒为 md 的**组装前**正文；缺 md ⇒ 空串；缺 agent.json ⇒ null', async () => {
    await store.insertAgent(mk('a-read', { instructions: '原始正文' }))
    const got = await store.getAgentById('a-read' as Agent['id'])
    assert.equal(got?.instructions, '原始正文')
    // 手工删掉 instructions.md ⇒ 空正文（不抛）
    const { rm } = await import('node:fs/promises')
    await rm(join(agentsRoot(dir), dirOf('a-read'), 'instructions.md'))
    const empty = await store.getAgentById('a-read' as Agent['id'])
    assert.equal(empty?.instructions, '')
    // 目录整个不在 ⇒ null
    assert.equal(await store.getAgentById('nope' as Agent['id']), null)
  })

  test('★ 独有技能：写 / 列 / 读 / 删（skills/<slug>/SKILL.md，不进技能库）', async () => {
    const id = 'a-exclusive' as Agent['id']
    await store.insertAgent(mk(id))
    const body = '---\nname: 私有笔记格式\ndescription: 三段式\n---\n## When to Use\n私有笔记\n## Procedure\n写三段。'
    await store.writeExclusiveSkill(agentSkillOwner(id), 'private-notes', body)
    await store.writeExclusiveSkill(agentSkillOwner(id), 'second-one', '# 第二条\n\n正文。')

    const listed = await store.listExclusiveSkills(agentSkillOwner(id))
    assert.deepEqual(listed.map((s) => s.name).sort(), ['private-notes', 'second-one'])
    assert.equal(listed.find((s) => s.name === 'private-notes')?.body, body)
    assert.equal(await store.getExclusiveSkill(agentSkillOwner(id), 'private-notes'), body)
    assert.equal(await store.getExclusiveSkill(agentSkillOwner(id), 'missing'), null)

    // 删：记录在 ⇒ true；再删 ⇒ false（幂等）
    assert.equal(await store.removeExclusiveSkill(agentSkillOwner(id), 'second-one'), true)
    assert.equal(await store.removeExclusiveSkill(agentSkillOwner(id), 'second-one'), false)
    const rest = await store.listExclusiveSkills(agentSkillOwner(id))
    assert.deepEqual(rest.map((s) => s.name), ['private-notes'])

    // ★ 与技能库**完全无关**：库里一条都没有
    assert.deepEqual(await store.listSkills(WS), [])
  })

  test('★ D530 自带 subagent 定义：写 / 列 / 读 / 删（agents/<目录>/agents/<文件名>，与 skills/ 并列）', async () => {
    const id = 'a-subagents' as Agent['id']
    await store.insertAgent(mk(id))
    const toml = 'name = "pr_explorer"\ndescription = "Read-only explorer"\n'
    await store.writeExclusiveSubagent(agentSkillOwner(id), 'pr_explorer.toml', toml)
    await store.writeExclusiveSubagent(agentSkillOwner(id), 'reviewer.md', '---\nname: reviewer\n---\n')

    // 只认 .toml / .md；子目录与别的扩展名不列（装包时也拦，这里是存储端兜底）
    assert.deepEqual(
      await store.listExclusiveSubagentNames(agentSkillOwner(id)),
      ['pr_explorer.toml', 'reviewer.md'],
    )
    assert.equal(await store.getExclusiveSubagent(agentSkillOwner(id), 'pr_explorer.toml'), toml)
    assert.equal(await store.getExclusiveSubagent(agentSkillOwner(id), 'missing.toml'), null)

    // 删：在 ⇒ true；再删 ⇒ false（幂等）
    assert.equal(await store.removeExclusiveSubagent(agentSkillOwner(id), 'reviewer.md'), true)
    assert.equal(await store.removeExclusiveSubagent(agentSkillOwner(id), 'reviewer.md'), false)
    assert.deepEqual(await store.listExclusiveSubagentNames(agentSkillOwner(id)), ['pr_explorer.toml'])
  })

  test('★ D530 存储端兜底：非法文件名（穿越 / 隐藏 / 别的扩展名）拒绝写', async () => {
    const id = 'a-subagents-bad' as Agent['id']
    await store.insertAgent(mk(id))
    const owner = agentSkillOwner(id)
    // 路径穿越与隐藏文件
    await assert.rejects(() => store.writeExclusiveSubagent(owner, '../evil.toml', 'x'))
    await assert.rejects(() => store.writeExclusiveSubagent(owner, 'a/b.toml', 'x'))
    await assert.rejects(() => store.writeExclusiveSubagent(owner, '.hidden.toml', 'x'))
    // 别的扩展名：CLI 不读，等于死接口
    await assert.rejects(() => store.writeExclusiveSubagent(owner, 'agent.json', 'x'))
    await assert.rejects(() => store.writeExclusiveSubagent(owner, 'agent.txt', 'x'))
    // 什么都没写进去
    assert.deepEqual(await store.listExclusiveSubagentNames(owner), [])
  })

  test('★★ 老盘上的 `SKILL/`（大写）⇒ 开库时改成 `skills/`（D229；两步改名，大小写不敏感的文件系统也不炸）', async () => {
    const dir = await makeTempDir('agent-skills-case')
    try {
      const id = agentId('legacy-case')
      /*
       * 手工造"改之前"的形状：`agents/<id>/SKILL/<slug>/SKILL.md`（大写目录名）。
       * ⚠️ D231 之后开库会连目录名一起改成名字的 slug（`老智能体`），所以后面
       *    检查"小写目录在"时用 slug 目录名——这两条迁移在同一次 open 里先后跑。
       */
      await mkdir(join(agentsRoot(dir), String(id), 'SKILL', 'old-one'), { recursive: true })
      await writeFile(
        join(agentsRoot(dir), String(id), 'SKILL', 'old-one', 'SKILL.md'),
        '# 老的那一条\n\n## When to Use\n\n在大写目录里。\n',
        'utf8',
      )
      await writeFile(
        join(agentsRoot(dir), String(id), 'agent.json'),
        JSON.stringify({ id, workspaceId: String(WS), name: '老智能体', skillIds: [], env: {}, createdAt: 1, updatedAt: 1 }),
        'utf8',
      )

      const infos: string[] = []
      const store = await FileStore.open({
        dataDir: dir,
        fsync: false,
        onInfo: (m) => infos.push(m),
      })
      // 读得到（说明文件夹已经在小写目录下了）
      const listed = await store.listExclusiveSkills(agentSkillOwner(id))
      assert.deepEqual(listed.map((x) => x.name), ['old-one'])
      assert.match(listed[0]!.body, /在大写目录里/)
      // 大写目录没了、小写目录在（目录名同时被 D231 改成了名字的 slug）
      const slugDir = slugForAgentName('老智能体')
      assert.equal(await exists(join(agentsRoot(dir), slugDir, 'SKILL')), false)
      assert.equal(await readFile(join(agentsRoot(dir), slugDir, 'skills', 'old-one', 'SKILL.md'), 'utf8').then(
        () => true,
        () => false,
      ), true)
      assert.ok(infos.some((m) => m.includes('独有技能目录已改为小写')), `要打日志：${infos.join(' / ')}`)
      await store.close()
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 两个目录都在（SKILL/ 与 skills/）⇒ **不合并**，报出来让人处理', async () => {
    const dir = await makeTempDir('agent-skills-conflict')
    try {
      const id = agentId('conflicted')
      for (const name of ['SKILL', 'skills']) {
        await mkdir(join(agentsRoot(dir), String(id), name, 'dup'), { recursive: true })
        await writeFile(join(agentsRoot(dir), String(id), name, 'dup', 'SKILL.md'), '# dup\n', 'utf8')
      }
      await writeFile(
        join(agentsRoot(dir), String(id), 'agent.json'),
        JSON.stringify({ id, workspaceId: String(WS), name: '冲突', skillIds: [], env: {}, createdAt: 1, updatedAt: 1 }),
        'utf8',
      )
      const infos: string[] = []
      const store = await FileStore.open({ dataDir: dir, fsync: false, onInfo: (m) => infos.push(m) })
      assert.ok(
        infos.some((m) => m.includes('同时有')),
        `冲突要说出来（合并就是猜哪份对）：${infos.join(' / ')}`,
      )
      await store.close()
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 删智能体 = 删整个目录（连独有技能文件一起）', async () => {
    const id = 'a-remove' as Agent['id']
    await store.insertAgent(mk(id))
    await store.writeExclusiveSkill(agentSkillOwner(id), 'gone-with-me', '# 陪葬技能')
    assert.equal(await store.deleteAgent(id), true)
    assert.equal(await store.getAgentById(id), null)
    // 目录真的没了（连 skills/ 一起）
    assert.equal(
      await readFile(join(agentsRoot(dir), dirOf('gone-1'), 'skills', 'gone-with-me', 'SKILL.md'), 'utf8').then(
        () => true,
        () => false,
      ),
      false,
    )
  })

  test('★★ 记忆 = 智能体自己的：落在 agents/<id>/memory.jsonl，删智能体连记忆一起删', async () => {
    const id = 'a-memory' as Agent['id']
    await store.insertAgent(mk(id))
    const entry = {
      id: 'mem-1' as MemoryEntry['id'],
      workspaceId: WS,
      agentId: id,
      kind: 'fact' as const,
      text: '这个仓库用 pnpm',
      pinned: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: 111,
      removedAt: null,
    }
    await store.insertMemoryEntry(entry)
    // 落点：agents/<id>/memory.jsonl（不是 workspace 级）
    const onDisk = await readFile(join(agentsRoot(dir), dirOf('a-memory'), 'memory.jsonl'), 'utf8')
    assert.ok(onDisk.includes('这个仓库用 pnpm'), '记忆在智能体目录里')
    const listed = await store.listMemoryEntries(WS, id)
    assert.equal(listed.length, 1)
    assert.equal(listed[0]!.text, '这个仓库用 pnpm')
    // 不给 agentId = 跨所有目录汇总（列表页 memoryCount 的取法）
    const all = await store.listMemoryEntries(WS)
    assert.ok(all.some((e) => e.agentId === id))
    // update：覆盖置顶开关
    assert.equal(await store.updateMemoryEntry({ ...entry, pinned: true }), true)
    assert.equal((await store.listMemoryEntries(WS, id))[0]!.pinned, true)
    // 删智能体 ⇒ 记忆跟着一起没（目录删了）
    assert.equal(await store.deleteAgent(id), true)
    assert.deepEqual(await store.listMemoryEntries(WS, id), [])
    // 再插入到已删的智能体 = 目录会被重建？——不：调用方路由先 getAgent 校验存在，
    // 这里只钉"删过之后列表是空的"（不写回已删目录是 daemon 层的责任）。
  })
})

describe('老 JSONL → 目录的迁移（D111）', () => {
  test('★ 老记录迁进目录：内置带 instructionsAssembled: true，自建 false；老 jsonl 已删', async () => {
    const d2 = await makeTempDir('agent-dirs-migrate')
    try {
      await seedLegacyWorkspace(d2, [
        mk('old-builtin', { builtin: true, instructions: '老内置全文（已组装）' }),
        mk('old-self', { builtin: false, instructions: '老自建全文' }),
      ])

      const s2 = await FileStore.open({ dataDir: d2, fsync: false })
      try {
        const builtin = await s2.getAgentById('old-builtin' as Agent['id'])
        assert.equal(builtin?.instructions, '老内置全文（已组装）', '正文原样落 md')
        assert.equal(builtin?.instructionsAssembled, true, '老内置 = 组装后，读取端不再拼一遍')
        const self = await s2.getAgentById('old-self' as Agent['id'])
        assert.equal(self?.instructionsAssembled, false, '老自建 = 组装前')
        // 目录真的在（迁移产物）——D231：目录名是名字的 slug（夹具名字带 id）
        assert.ok(
          await readFile(join(agentsRoot(d2), dirOf('old-builtin'), 'agent.json'), 'utf8').then(
            () => true,
            () => false,
          ),
        )
        // 老 jsonl 已删（使用者确认："可以删老 agent.jsonl 了"）
        const legacyPath = join(d2, 'workspaces', String(WS), 'log', 'agent.jsonl')
        assert.equal(await exists(legacyPath), false, '老 jsonl 迁移完成后删掉')
        // 标记写出来了（留着防备份放回 jsonl ⇒ 重迁复活）
        const marker = await readFile(join(agentsRoot(d2), '.migrated'), 'utf8')
        assert.ok(marker.includes('v'), '.migrated 标记要写出来')
      } finally {
        await s2.close()
      }

      // 幂等：再 open 一字不动（有标记 ⇒ 不重迁）
      const s3 = await FileStore.open({ dataDir: d2, fsync: false })
      try {
        assert.equal((await s3.getAgentById('old-builtin' as Agent['id']))?.instructions, '老内置全文（已组装）')
      } finally {
        await s3.close()
      }
    } finally {
      await cleanup(d2)
    }
  })

  test('★★ 删掉的智能体**不复活**（备份把老 jsonl 放回来，.migrated 标记挡着重迁）', async () => {
    const d2 = await makeTempDir('agent-dirs-zombie')
    try {
      await seedLegacyWorkspace(d2, [mk('old-zombie', { instructions: '老正文' })])

      // 第一轮：open ⇒ 迁移 → 删掉它 → 关
      const s1 = await FileStore.open({ dataDir: d2, fsync: false })
      try {
        assert.ok(await s1.getAgentById('old-zombie' as Agent['id']), '迁移后存在')
        await s1.deleteAgent('old-zombie' as Agent['id'])
      } finally {
        await s1.close()
      }

      // 第二轮前：**模拟备份/拷贝把老 jsonl 放回来**——jsonl 已经在上一次 open 里
      // 删掉了，能把它放回来的只有"人/备份"。标记在 ⇒ 不许重迁复活。
      // ★ D281：集合现在住在 `db/workspaces/<ws>/collections/`（搬家之后"老位置"就是它）
      const now = Date.now()
      await mkdir(join(d2, 'db', 'workspaces', String(WS), 'collections'), { recursive: true })
      await appendFile(
        join(d2, 'db', 'workspaces', String(WS), 'collections', 'agent.jsonl'),
        JSON.stringify({ seq: 1, at: now, op: 'put', id: 'old-zombie', value: mk('old-zombie', { instructions: '老正文' }) }) + '\n',
      )
      const s2 = await FileStore.open({ dataDir: d2, fsync: false })
      try {
        assert.equal(await s2.getAgentById('old-zombie' as Agent['id']), null, '删掉的不许被老记录复活')
      } finally {
        await s2.close()
      }
    } finally {
      await cleanup(d2)
    }
  })

  test('★★ 老记忆（workspace 级 log/memory.jsonl）迁进智能体目录；孤儿丢弃；老文件删', async () => {
    const d2 = await makeTempDir('agent-dirs-mem-migrate')
    const infos: string[] = []
    try {
      // 老形状：两个活着的智能体 + 一条孤儿记忆（它的智能体已经被删了——老系统里
      // 删 agent 不删记忆，workspace 级日志里就留着这种没人认领的记录）
      await seedLegacyWorkspace(d2, [
        mk('mem-a', { instructions: 'A' }),
        mk('mem-b', { instructions: 'B' }),
      ])
      const now = Date.now()
      const memPath = join(d2, 'workspaces', String(WS), 'log', 'memory.jsonl')
      const rec = (id: string, agentId: string, text: string) => ({
        seq: 1,
        at: now,
        op: 'put',
        id,
        value: {
          id,
          workspaceId: String(WS),
          agentId,
          kind: 'fact',
          text,
          pinned: false,
          useCount: 0,
          lastUsedAt: null,
          createdAt: now,
          removedAt: null,
        },
      })
      await appendFile(memPath, JSON.stringify(rec('m1', 'mem-a', 'A 的记忆')) + '\n')
      await appendFile(memPath, JSON.stringify(rec('m2', 'mem-b', 'B 的记忆')) + '\n')
      await appendFile(memPath, JSON.stringify(rec('m3', 'ghost-agent', '没主儿的记忆')) + '\n')

      const s2 = await FileStore.open({ dataDir: d2, fsync: false, onInfo: (m) => infos.push(m) })
      try {
        // 分进各自的目录
        const a = await s2.listMemoryEntries(WS, 'mem-a' as Agent['id'])
        assert.equal(a.length, 1)
        assert.equal(a[0]!.text, 'A 的记忆')
        const b = await s2.listMemoryEntries(WS, 'mem-b' as Agent['id'])
        assert.equal(b.length, 1)
        assert.equal(b[0]!.text, 'B 的记忆')
        // 跨目录汇总也读得到（列表页 memoryCount）
        const all = await s2.listMemoryEntries(WS)
        assert.equal(all.length, 2)
        // 老文件已删
        assert.equal(await exists(join(d2, 'workspaces', String(WS), 'log', 'memory.jsonl')), false)
        // 孤儿被丢弃，且启动日志说了一句（不静默）
        assert.ok(infos.some((m) => m.includes('孤儿') && m.includes('ghost-agent') === false), '孤儿丢弃要有日志')
      } finally {
        await s2.close()
      }

      // 幂等：老文件没了 ⇒ 第二次 open 不重迁、不报错
      const s3 = await FileStore.open({ dataDir: d2, fsync: false })
      try {
        assert.equal((await s3.listMemoryEntries(WS, 'mem-a' as Agent['id'])).length, 1)
      } finally {
        await s3.close()
      }
    } finally {
      await cleanup(d2)
    }
  })
})
