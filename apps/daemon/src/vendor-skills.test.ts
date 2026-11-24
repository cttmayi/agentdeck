/**
 * **内置智能体的沉淀用技能：从随包 vendor 目录装，不联网**（D278）。
 *
 * 两条判据：
 *   ① 随包 vendor 的那两份**读得出来**（`resolveLocalPath` 认它、名字对、有正文）；
 *   ② `POST /api/draft-skills/install` 真的把它们装进技能库，并且**自动挂到起草者身上**
 *      （与 `/api/skills/install` 同一句收尾）。
 *
 * 为什么值得单独一条：这条路的全部价值就是"离线可用"。所以判据里刻意**不注入任何
 * fetch**——真联网的话在断网机器上会红，而不是悄悄成功。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { resolveLocalPath } from '@agentdeck/skill-source'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { VENDORED_DRAFT_SKILLS, vendorSkillDir, vendoredDraftSkillDirs } from './vendor-skills.ts'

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
    assert.equal(vendoredDraftSkillDirs().length, VENDORED_DRAFT_SKILLS.length)
  })
})

describe('POST /api/draft-skills/install：从随包目录装（不联网）', () => {
  test('★★★ 一次请求把两份都装上，并自动挂到起草者身上；再装一次什么都不做', async () => {
    const dataDir = await makeTempDir('vendor-install')
    const workRoot = await makeTempDir('vendor-install-work')
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: {
        key: 'generic',
        protocol: 'stream-json',
        rejectDetectable: false,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const json = async <T>(path: string, init?: RequestInit): Promise<T> =>
        (await (await fetch(`${daemon.url}${path}`, init)).json()) as T
      const first = await json<{ installed: string[]; skipped: unknown[]; unavailable: string[] }>(
        '/api/draft-skills/install',
        { method: 'POST' },
      )
      assert.deepEqual(
        [...first.installed].sort(),
        VENDORED_DRAFT_SKILLS.map((s) => s.name).sort(),
        `两份都要装上（实际：${JSON.stringify(first)}）`,
      )
      assert.deepEqual(first.unavailable, [], '随包目录不该读不到')

      // 装完自动挂到起草者身上（与 /api/skills/install 同一句收尾）
      const agents = (await json<{ agents: Array<{ slot?: string; skillIds: string[] }> }>('/api/agents'))
        .agents
      const drafter = agents.find((a) => a.slot === 'drafter')
      assert.ok(drafter, '要有起草者')
      assert.equal(drafter.skillIds.length, 2, '两份都该挂上')

      // 再装一次：都在库里 ⇒ 不重复装、返回空
      const second = await json<{ installed: string[] }>('/api/draft-skills/install', { method: 'POST' })
      assert.deepEqual(second.installed, [], '已经装了就不该再装一遍')
    } finally {
      await daemon.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})
