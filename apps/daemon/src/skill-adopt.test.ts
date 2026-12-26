import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { FileStore } from '@agentdeck/store-file'
import type { WorkspaceId } from '@agentdeck/protocol'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { adoptSkillCandidate } from './skill-adopt.ts'
import { readSkillCandidate } from './skill-candidate.ts'

/**
 * **把候选技能收进技能库**（2026-11，D324）。
 *
 * 参照物是 `workflow-adopt.test.ts`（D255）——使用者点名要"仿照编排那条链"。这条测试钉：
 *
 *   ① 落库后的形状对：正文是 `SKILL.md`、支持文件跟着进、**来源是 `mine`**（不是 remote）、
 *      磁盘上真有一份（`skills-mine/<名字>/`）；
 *   ② 机械定检不过 ⇒ 一条都不写（脚本语法错这种确定性问题必须在入库前拦住，D151）；
 *   ③ 覆盖 = 原地替换（id 不变、`createdAt` 不变）；校验不过 = 一条都不写。
 *
 * 为什么这些要单独钉："落库"那一步是链的最后一米，它错了后面全是静默的——
 * 界面会显示"已收进技能库"，而库里的东西要么没写进去、要么来源标错（"我的"显示成
 * "从远端装的"），后者要等到某天有人想覆盖时才炸。
 */

const WS = '01WSD324SKILLADOPT0000000001' as unknown as WorkspaceId

/**
 * ⚠️ 骨架是**硬要求**（`skill-exec-check.ts` 的 skeleton 那条：frontmatter 有
 * description、正文有 `## When to Use` 与 `## Procedure` 两节）。照抄两份文档的写法
 * 正是平台要在入库前拦住的东西，所以夹具必须是**真能入库**的那一份——
 * 用一份"看起来合理但缺骨架"的技能当夹具，只会让测试去测定检，而不是测入库。
 */
const GOOD_SKILL = [
  '---',
  'name: weekly-digest',
  'description: 把一周的变更写成一页简报',
  '---',
  '',
  '## When to Use',
  '',
  '每个周五。',
  '',
  '## Procedure',
  '',
  '1. 收集本周变更；2. 写成简报。',
  '',
].join('\n')

async function staging(
  root: string,
  opts: { name?: string; skillMd?: string; script?: string } = {},
): Promise<{ workDir: string; dataDir: string; store: FileStore }> {
  const workDir = join(root, 'chat-x')
  const dataDir = join(root, 'data')
  const name = opts.name ?? 'weekly-digest'
  const dir = join(workDir, 'skills-draft', name)
  await mkdir(join(dir, 'scripts'), { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), opts.skillMd ?? GOOD_SKILL, 'utf8')
  await writeFile(
    join(dir, 'scripts', 'render.sh'),
    opts.script ?? '#!/bin/sh\necho hi\n',
    'utf8',
  )
  await mkdir(dataDir, { recursive: true })
  const store = await FileStore.open({ dataDir, fsync: false })
  return { workDir, dataDir, store }
}

describe('入库：候选 → skills-mine/<名字>/', () => {
  test('★★ 落库的形状：正文在 SKILL.md、支持文件跟着进、来源是 mine', async () => {
    const root = await makeTempDir('sk-adopt')
    try {
      const { workDir, dataDir, store } = await staging(root)
      const out = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: 'weekly-digest',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
        now: 1_700_000_000_000,
      })
      assert.equal(out.ok, true, JSON.stringify(out))
      if (!out.ok) return

      assert.equal(out.skill.name, 'weekly-digest')
      assert.equal(out.skill.source, 'mine', '生成出来的是"你自己的"，不是从远端装的')
      assert.equal(out.skill.sourceRef, 'mine:weekly-digest')
      assert.equal(out.skill.description, '把一周的变更写成一页简报')
      assert.ok(out.skill.body.includes('## Procedure'), '正文要带上')

      // 磁盘为准：库里真有一份
      const onDisk = join(dataDir, 'skills-mine', 'weekly-digest')
      assert.equal(existsSync(join(onDisk, 'SKILL.md')), true)
      assert.deepEqual(await readdir(join(onDisk, 'scripts')), ['render.sh'])

      // 读回也一致（store 从磁盘补正文与支持文件）
      const back = (await store.listSkills(WS)).find((s) => s.name === 'weekly-digest')
      assert.ok(back)
      assert.equal(back!.source, 'mine')
      assert.ok((back!.files?.['scripts/render.sh'] ?? '').includes('echo hi'))
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 机械定检不过 ⇒ 一条都不写（错误照原样往回说，含是哪一项）', async () => {
    const root = await makeTempDir('sk-adopt-exec')
    try {
      // 引用了一个不存在的文件：定检的"引用文件在不在"那条会 fail（确定性、人眼看不出）
      const { workDir, dataDir, store } = await staging(root, {
        skillMd:
          '---\nname: weekly-digest\ndescription: 说明\n---\n\n先跑 `scripts/missing.sh`。\n',
      })
      const out = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: 'weekly-digest',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
      })
      assert.equal(out.ok, false, JSON.stringify(out))
      if (out.ok) return
      assert.equal(out.reason, 'exec_check')
      if (out.reason !== 'exec_check') return
      assert.ok(out.items.length > 0, '要列出没过的项')
      assert.deepEqual(await store.listSkills(WS), [], '定检没过就不许留下半条技能')
      assert.equal(existsSync(join(dataDir, 'skills-mine', 'weekly-digest')), false)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 扫描预检通过后文件又变坏 ⇒ 入库仍重新定检并拒绝', async () => {
    const root = await makeTempDir('sk-adopt-recheck')
    try {
      const { workDir, dataDir, store } = await staging(root)
      const scratchDir = join(dataDir, 'tmp')
      const before = await readSkillCandidate(workDir, 'weekly-digest', { scratchDir })
      assert.deepEqual(before.execFailures, [], '预检时这份候选是干净的')

      await writeFile(
        join(workDir, 'skills-draft', 'weekly-digest', 'SKILL.md'),
        GOOD_SKILL.replace('1. 收集', '先运行 `scripts/missing.sh`。\n\n1. 收集'),
        'utf8',
      )
      const out = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: 'weekly-digest',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir,
      })
      assert.equal(out.ok, false, JSON.stringify(out))
      if (out.ok) return
      assert.equal(out.reason, 'exec_check', '不能只信任扫描时的旧结果')
      if (out.reason !== 'exec_check') return
      assert.ok(out.items.some((item) => item.target === 'scripts/missing.sh'))
      assert.deepEqual(await store.listSkills(WS), [])
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 覆盖 = 原地替换（id 与 createdAt 不变）；校验不过 = 一条都不写', async () => {
    const root = await makeTempDir('sk-adopt-overwrite')
    try {
      const { workDir, dataDir, store } = await staging(root)
      const first = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: 'weekly-digest',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
        now: 1_700_000_000_000,
      })
      assert.equal(first.ok, true)
      if (!first.ok) return
      const firstId = first.skill.id as string

      // 生成者改了正文：人点了「覆盖」
      await writeFile(
        join(workDir, 'skills-draft', 'weekly-digest', 'SKILL.md'),
        GOOD_SKILL.replace('每个周五。', '每个周五，上午十点。'),
        'utf8',
      )
      const second = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: 'weekly-digest',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
        existingId: firstId,
        now: 1_700_000_100_000,
      })
      assert.equal(second.ok, true)
      if (!second.ok) return
      assert.equal(second.skill.id as string, firstId, '换内容不换身份（否则留下一条没人引用的孤儿）')
      assert.equal(second.skill.createdAt, 1_700_000_000_000, 'createdAt 是"这条技能什么时候来的"')
      assert.equal(second.skill.updatedAt, 1_700_000_100_000)
      assert.ok(second.skill.body.includes('上午十点'), '正文是新的那份')
      assert.equal(await readFile(join(dataDir, 'skills-mine', 'weekly-digest', 'SKILL.md'), 'utf8'), second.skill.body)

      // 名字不合规 ⇒ error ⇒ 一条都不写，库还是那一条
      await mkdir(join(workDir, 'skills-draft', '中文名'), { recursive: true })
      await writeFile(join(workDir, 'skills-draft', '中文名', 'SKILL.md'), GOOD_SKILL, 'utf8')
      const third = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        dir: '中文名',
        workspaceId: WS,
        conversationId: 'conv-1',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
      })
      assert.equal(third.ok, false)
      if (third.ok) return
      assert.equal(third.reason, 'invalid')
      assert.equal((await store.listSkills(WS)).length, 1, '不许因为一条坏候选多出一份')
    } finally {
      await cleanup(root)
    }
  })
})

/**
 * ★★ D492：**扫描来的候选**也能收，且库名取 frontmatter 的 `name`（不看目录名）。
 *
 * 这条钉的是"新功能没有把老路改掉"的另一半：老路（`dir` + `skills-draft/`）那几条判据
 * 在这个文件上半部分仍在把关；这一族只测**新入口**的两件事——
 *   ① 目录名叫什么都行，入库目录名 = frontmatter 的 name；
 *   ② `evals/`、`benchmark/` **不入库**（它们是我们没有的那套评测机制的产物）。
 */
describe('★★ D492：扫描来的候选（库名取 frontmatter，evals 不入库）', () => {
  test('★★ 目录名跟库名无关：`Build with spaces/x` 也能收成 `weekly-digest`', async () => {
    const root = await makeTempDir('sk-adopt-scan')
    try {
      const workDir = join(root, 'chat-x')
      const dataDir = join(root, 'data')
      const dir = join(workDir, 'Build with spaces', 'x')
      await mkdir(join(dir, 'scripts'), { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), GOOD_SKILL, 'utf8')
      await writeFile(join(dir, 'scripts', 'render.sh'), '#!/bin/sh\necho hi\n', 'utf8')
      // 评测产物：入我们的库没有意义（这套平台没有那套机制）
      await mkdir(join(dir, 'evals'), { recursive: true })
      await writeFile(join(dir, 'evals', 'evals.json'), '{"cases":[]}', 'utf8')
      await mkdir(dataDir, { recursive: true })
      const store = await FileStore.open({ dataDir, fsync: false })

      const out = await adoptSkillCandidate({
        store,
        dataDir,
        workDir,
        path: 'Build with spaces/x',
        via: 'scan',
        workspaceId: WS,
        conversationId: 'conv-scan',
        skillsMineRoot: join(dataDir, 'skills-mine'),
        scratchDir: join(dataDir, 'tmp'),
        now: 1_700_000_000_000,
      })
      assert.equal(out.ok, true, JSON.stringify(out))
      if (!out.ok) return

      assert.equal(out.skill.name, 'weekly-digest', '★ 库名必须来自 frontmatter 的 name')
      const onDisk = join(dataDir, 'skills-mine', 'weekly-digest')
      assert.equal(existsSync(join(onDisk, 'SKILL.md')), true)
      assert.equal(
        existsSync(join(onDisk, 'evals')),
        false,
        '★★ evals/ 不许入库：那套评测机制我们没有，收进来只会让每次注入都多背一份',
      )
      assert.equal(existsSync(join(onDisk, 'scripts', 'render.sh')), true, '真支持文件要跟着进')
    } finally {
      await cleanup(root)
    }
  })
})
