/**
 * **随包 vendor 的沉淀用技能**（D278 有了 vendor 目录，D280 变成"启动自动装"）。
 *
 * 判据分三组，每组对应一条真实的规矩：
 *   ① **读得出**——目录名 = 技能名、正文非空（`resolveLocalPath` 认它）；
 *   ② **启动自动装**——全新工作区起来之后库里就有这两份、而且**挂在起草者身上**；
 *      库里已有同名（使用者自己装/改过）时**绝不覆盖**；再启动一次不重复；
 *   ③ **"我不要"要被记住**——使用者卸掉一份 ⇒ 下次启动**不装回来**，装回一次才恢复。
 *      这条是 D280 的全部复杂度来源：自动装与"删得干净"会打架。
 *
 * ⚠️ 全程**不注入任何 fetch**：这条路的价值就是离线可用，真联网时在断网机器上会红，
 *    而不是悄悄成功。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { resolveLocalPath } from '@agentdeck/skill-source'
import type { Store } from '@agentdeck/domain'
import type { Skill } from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { VENDORED_DRAFT_SKILLS, vendorSkillDir } from './vendor-skills.ts'

/** 假后端：这些用例一条 run 都不跑，但要满足 `startDaemon` 的注入约定（NFR-T-01）。 */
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
  json: <T>(path: string, init?: RequestInit) => Promise<T>
}

/** 起一个 daemon；`installVendorSkills` 缺省不传（= 产品行为：自动装）。 */
async function openDaemon(
  opts: { dataDir?: string; workRoot?: string; installVendorSkills?: boolean } = {},
): Promise<VendorDaemon> {
  const dataDir = opts.dataDir ?? (await makeTempDir('vendor-auto-data'))
  const workRoot = opts.workRoot ?? (await makeTempDir('vendor-auto-work'))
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
  const json = async <T>(path: string, init?: RequestInit): Promise<T> =>
    (await (await fetch(`${daemon.url}${path}`, init)).json()) as T
  return { daemon, dataDir, workRoot, json }
}

async function closeDaemon(d: VendorDaemon): Promise<void> {
  await d.daemon.close()
  await cleanup(d.dataDir)
  await cleanup(d.workRoot)
}

/** 这个工作区（测试里只有一个）。 */
async function workspaceOf(store: Store) {
  const id = (await store.listWorkspaceIds())[0]!
  const ws = await store.getWorkspace(id)
  assert.ok(ws, '要有工作区')
  return ws
}

/** 技能库里的名字（升序，方便逐字比）。 */
async function libraryNames(store: Store): Promise<string[]> {
  const workspace = await workspaceOf(store)
  const skills = await store.listSkills(workspace.id)
  return skills.map((s) => s.name).sort()
}

/** 起草者身上挂着的技能名字（升序）。 */
async function mountedNames(store: Store): Promise<string[]> {
  const workspace = await workspaceOf(store)
  const agents = await store.listAgents(workspace.id)
  const drafter = agents.find((a) => a.name === '技能生成者') ?? agents.find((a) => a.owner === 'platform')
  assert.ok(drafter, '要有起草者')
  const skills = await store.listSkills(workspace.id)
  const byId = new Map(skills.map((s) => [s.id as string, s.name]))
  return (drafter.skillIds as string[]).map((id) => byId.get(id) ?? `(未知：${id})`).sort()
}

describe('vendored 技能：读得出', () => {
  test('★★★ 两份都能被 resolveLocalPath 认出（名字/正文/许可都在）', async () => {
    for (const item of VENDORED_DRAFT_SKILLS) {
      const dir = vendorSkillDir(item.name)
      assert.ok(dir, `${item.name}：目录要能解析`)
      const resolved = await resolveLocalPath(dir!)
      assert.equal(resolved.name, item.name, `${item.name}：目录名 = 技能名`)
      assert.ok(resolved.body.length > 0, `${item.name}：正文不能是空的`)
      assert.ok(
        resolved.files !== undefined || resolved.body.includes('---'),
        `${item.name}：得有 frontmatter 或支持文件`,
      )
    }
  })
})

describe('D280：启动对账自动装（随包 ⇒ 不该要人点按钮）', () => {
  test('★★★ 全新工作区起来之后：两份都在库里、都挂在起草者身上，来源记成 vendor:', async () => {
    const d = await openDaemon()
    try {
      const skills = (await d.json<{ skills: Skill[] }>('/api/skills')).skills
      const names = skills.map((s) => s.name).sort()
      assert.deepEqual(names, VENDORED_DRAFT_SKILLS.map((s) => s.name).sort(), '两份都要自动装上')
      for (const s of skills) {
        assert.equal(
          s.sourceRef,
          `vendor:${s.name}`,
          '来源要如实记成随包（界面据此显示「内置」，删除路由据此记住"我不要"）',
        )
      }
      // 挂载跟着对齐（"装了但没挂"是最难看的半截状态）
      assert.deepEqual(
        await mountedNames(d.daemon.store),
        VENDORED_DRAFT_SKILLS.map((s) => s.name).sort(),
        '自动装完要挂到起草者身上',
      )
    } finally {
      await closeDaemon(d)
    }
  })

  test('★★ 再启动一次：不重复装（同一个工作区、同一个库）', async () => {
    const first = await openDaemon()
    const { dataDir, workRoot } = first
    const infos: string[] = []
    try {
      await first.daemon.close()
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
        assert.deepEqual(await libraryNames(second.store), VENDORED_DRAFT_SKILLS.map((s) => s.name).sort())
        assert.ok(
          !infos.some((m) => m.includes('随包技能已装进库')),
          `第二次启动不该再"装一遍"（实际日志：${infos.join(' | ')}）`,
        )
      } finally {
        await second.close()
      }
    } finally {
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })

  test('★★★ 库里已有同名（使用者自己装/改过）⇒ **绝不覆盖**', async () => {
    const d = await openDaemon({ installVendorSkills: false })
    try {
      const workspace = await workspaceOf(d.daemon.store)
      const mine: Skill = {
        id: '01AAAAAAAAAAAAAAAAAAAAAAAA' as Skill['id'],
        workspaceId: workspace.id,
        name: 'distilly',
        description: '我自己写的那份',
        body: '---\nname: distilly\ndescription: 我自己写的那份\n---\n\n# 我写的\n',
        verdictSchemaVersion: 1,
        source: 'mine',
        sourceRef: 'mine:distilly',
        version: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      await d.daemon.store.insertSkill(mine)
      await d.daemon.close()

      const again = await openDaemon({ dataDir: d.dataDir, workRoot: d.workRoot })
      try {
        const skills = (await again.json<{ skills: Skill[] }>('/api/skills')).skills
        const hit = skills.find((s) => s.name === 'distilly')!
        assert.equal(hit.sourceRef, 'mine:distilly', '同名在库里 ⇒ 保留使用者那份')
        assert.ok(hit.body.includes('# 我写的'), '正文一个字都不许被随包内容盖掉')
      } finally {
        await again.daemon.close()
      }
    } finally {
      await cleanup(d.dataDir)
      await cleanup(d.workRoot)
    }
  })

  test('★★ 关掉开关（测试夹具用）⇒ 一份都不装', async () => {
    const d = await openDaemon({ installVendorSkills: false })
    try {
      assert.deepEqual(await libraryNames(d.daemon.store), [], '开关关了就什么都不该装')
    } finally {
      await closeDaemon(d)
    }
  })
})

describe('D280：卸掉之后别装回来（"记住我不要"）', () => {
  test('★★★ 卸一份 ⇒ 记住、挂载只剩另一份、重启也不装回；装回一次才恢复', async () => {
    const d = await openDaemon()
    const { dataDir, workRoot } = d
    try {
      // ① 卸掉 distilly（平台替起草者挂着 ⇒ 删除前会自动摘挂，不该被"还挂着"拦住）
      const skills = (await d.json<{ skills: Skill[] }>('/api/skills')).skills
      const target = skills.find((s) => s.name === 'distilly')!
      const del = await d.json<{ removed: boolean }>(`/api/skills/${target.id}`, { method: 'DELETE' })
      assert.equal(del.removed, true, '要真的删掉')

      // ② 拒绝表记住了（/api/identity 说得出"你卸了它"）
      const id = await d.json<{ declinedVendorSkills: string[] }>('/api/identity')
      assert.deepEqual(id.declinedVendorSkills, ['distilly'], '卸掉要记进拒绝表')

      // ③ 挂载跟着变成只剩 skill-creator
      assert.deepEqual(await mountedNames(d.daemon.store), ['skill-creator'])

      // ④ 重启：**不装回来**（这条就是"删得干净"）
      await d.daemon.close()
      const again = await openDaemon({ dataDir, workRoot })
      try {
        assert.deepEqual(await libraryNames(again.daemon.store), ['skill-creator'], '重启不许把卸掉的装回')
        assert.deepEqual(await mountedNames(again.daemon.store), ['skill-creator'])

        // ⑤ 装回：重新进库、重新挂上、拒绝表被划掉
        const restored = await again.json<{ installed: string[] }>('/api/draft-skills/install', {
          method: 'POST',
        })
        assert.deepEqual(restored.installed, ['distilly'], '装回就只装缺的那一份')
        assert.deepEqual(await libraryNames(again.daemon.store), ['distilly', 'skill-creator'])
        assert.deepEqual(await mountedNames(again.daemon.store), ['distilly', 'skill-creator'])
        const after = await again.json<{ declinedVendorSkills: string[] }>('/api/identity')
        assert.deepEqual(after.declinedVendorSkills, [], '装回之后拒绝表要清掉')
      } finally {
        await again.daemon.close()
      }
    } finally {
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })

  test('★★★ 两份都卸掉 ⇒ 起草页面照常能开（撤了门禁，D279）', async () => {
    const d = await openDaemon()
    try {
      const skills = (await d.json<{ skills: Skill[] }>('/api/skills')).skills
      for (const s of skills) {
        const del = await d.json<{ removed: boolean }>(`/api/skills/${s.id}`, { method: 'DELETE' })
        assert.equal(del.removed, true, `${s.name} 要能删`)
      }
      assert.deepEqual(await libraryNames(d.daemon.store), [])
      assert.deepEqual(await mountedNames(d.daemon.store), [], '拆光了就什么都不挂')
      const id = await d.json<{ declinedVendorSkills: string[] }>('/api/identity')
      assert.deepEqual([...id.declinedVendorSkills].sort(), ['distilly', 'skill-creator'], '两份都要记进拒绝表')
    } finally {
      await closeDaemon(d)
    }
  })
})
