import assert from 'node:assert/strict'
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import type { Skill } from '@agentdeck/protocol'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 「本机目录里的技能」的**接口层**（扫目录 → 逐条安装 → 出现在列表 → 能挂给智能体）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里证明的是"这条链真的通"，而不只是"扫描算得对"
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者要的是：**扫到 → 装进来 → 在 Skills 页看见 → 在智能体上选中**。四件事各自
 * "看起来对"而中间断了，是最容易漏的那种——所以这里一路量到底，并且钉住最关键的一条：
 * **装完之后正文落在我们自己的 `skillsRoot` 下**（与其它来源完全一致）。
 *
 * ⚠️ 2026-10 之前这里是"勾选目录 ⇒ 自动对账读进库"。那套撤掉了（D73）：扫描只读、
 *    装是显式动作。所以这个文件里**没有**勾选框、没有"取消勾选"、没有"保 id"那些用例。
 *
 * ⚠️ ★ D426 改了这份数据的**形状**（使用者："技能列表可以看到这些目录里的 skill，
 *    而且可以设定可以看到哪些目录；智能体选中之后自动复制到 .agentdeck 目录中"）：
 *    · 原来按目录分组给页签（`dirs[].skills[]`）⇒ 现在是三张平表（`dirs` / `skills` /
 *      `skipped`）。分组视图放不下"同名首选在 A、另一份在 B"这件事（跨目录）；
 *    · **库里已有同名 ⇒ 整条不列**（使用者定："agentdeck 下有同名，就不用显示其他
 *      目录下的内容了"）；
 *    · **同名合成一条、装最近改过的那一份**。
 *    所以下面这些用例是**按新口径重写的**（旧形状的断言一并删掉，不留"旧样子也该成立"
 *    的半截判据）。
 */

/**
 * 起一个 daemon，它扫的候选目录由测试自己给（临时目录）。
 *
 * ★ 注入 `skillDirCandidates` 是必须的：内置表指向**真实家目录**（`~/.claude/skills`
 *   这类），依赖跑测机器上真的装着 Claude Code 是不可重复的（与 NFR-T-01 同一类
 *   理由）。生产代码永远不传它。
 */
async function withDaemon<T>(
  fn: (ctx: { url: string; store: DaemonHandle['store']; skillsRoot: string }) => Promise<T>,
  options: { dirs?: Array<{ id: string; path: string }>; skillsRoot?: string } = {},
): Promise<T> {
  const dir = await makeTempDir('skills-local-dirs-api')
  const skillsRoot = options.skillsRoot ?? join(dir, 'skills')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot,
    skillDirCandidates: () => options.dirs ?? [],
    backend: {
      key: 'claude',
      protocol: 'stream-json',
      rejectDetectable: true,
      async probe() {
        return { available: false, command: 'claude', cliVersion: null }
      },
      async execute() {
        throw new Error('这个测试不该执行任何 run')
      },
    } as never,
    onWarn: () => {},
    onInfo: () => {},
    // ★ D280：这套量的是"扫描出来还没装" ⇒ 随包那两份不能被启动对账装进库
    installVendorSkills: false,
  })
  try {
    return await fn({ url: d.url, store: d.store, skillsRoot })
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

interface SkillView {
  id: string
  name: string
  body: string
  description: string | null
  source: string
  sourceRef: string | null
  localDir: string | null
}

/** `GET /api/skills/local-dirs` 的回应（D426 之后的形状）。 */
interface LocalScan {
  dirs: Array<{
    id: string
    path: string
    visible: boolean
    exists: boolean
    error: string | null
  }>
  skills: Array<{
    name: string
    description: string | null
    dir: string
    rel: string
    sourceRef: string
    updatedAt: number
    alsoIn: Array<{ dir: string; rel: string; sourceRef: string; updatedAt: number }>
  }>
  skipped: Array<{ dir: string; rel: string; reason: string }>
}

async function listSkills(url: string): Promise<SkillView[]> {
  const res = await fetch(`${url}/api/skills`)
  assert.equal(res.status, 200)
  return ((await res.json()) as { skills: SkillView[] }).skills
}

async function scanLocal(url: string): Promise<LocalScan> {
  const res = await fetch(`${url}/api/skills/local-dirs`)
  assert.equal(res.status, 200)
  return (await res.json()) as LocalScan
}

/**
 * 走「装进来」那条路装一条（正是界面点「安装」时发的请求；智能体那边勾一条磁盘技能，
 * 保存时发的也是这一条）。
 *
 * ★ `sourceRef` 记的是**这个技能自己的目录**（D266）：只记根目录时，列表的"来源"一行
 *   只能显示到目录、看不出是其中哪一条。
 */
async function installFromLocal(url: string, skill: LocalScan['skills'][number]) {
  const res = await fetch(`${url}/api/skills/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source: { kind: 'path', path: skill.dir, sourceRef: skill.sourceRef },
      name: skill.name,
    }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** 造一个技能目录：`<root>/<rel>/SKILL.md`。 */
async function makeSkillDir(root: string, rel: string): Promise<void> {
  const dir = join(root, rel)
  await mkdir(dir, { recursive: true })
  const name = rel.split('/').pop() ?? rel
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n# ${name}\n\n正文。\n`,
    'utf8',
  )
}

/** 把某个技能目录的 `SKILL.md` 摸成"更早/更晚改过"的样子（判"最近改过的那份"用）。 */
async function setSkillMtime(dir: string, at: Date): Promise<void> {
  await utimes(join(dir, 'SKILL.md'), at, at)
}

async function makeAgent(url: string, body: Record<string, unknown>) {
  const res = await fetch(`${url}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instructions: '', runtimeKey: 'claude', ...body }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('★ 本机目录里的技能：扫描', () => {
  test('列出目录里发现的技能（name / 相对路径 / 说明 / 最近修改时间）', async () => {
    const root = await makeTempDir('localdirs-scan')
    const other = await makeTempDir('localdirs-scan-other')
    try {
      await makeSkillDir(root, 'browser-use')
      await makeSkillDir(root, '.system/skill-creator')
      await withDaemon(
        async ({ url }) => {
          const scan = await scanLocal(url)
          assert.deepEqual(
            scan.dirs.map((d) => d.id),
            ['claude', 'other'],
            '★ 目录表永远是全的（界面靠它画开关）',
          )
          assert.deepEqual(scan.dirs.map((d) => d.visible), [true, true], '默认全看')
          const claude = scan.dirs[0]!
          assert.equal(claude.path, root)
          assert.equal(claude.exists, true)
          assert.equal(claude.error, null, '目录读得了')
          assert.deepEqual(
            scan.skills.map((s) => s.name).sort(),
            ['browser-use', 'skill-creator'],
            '★ 扁平与嵌套两种形状都要认出来',
          )
          for (const s of scan.skills) {
            assert.equal(s.description, `${s.name} 的说明`, 'frontmatter 里的说明要带出来')
            assert.equal(s.sourceRef, `localdir:${s.dir}`, '★ 来源 = 这条技能自己的目录（D266）')
            assert.equal(s.dir, join(root, s.name === 'skill-creator' ? '.system/skill-creator' : s.name),
              '★ 首选那一份就是它自己所在的目录')
            assert.ok(s.updatedAt > 0, '★ 必须带修改时间（判"最近改过的那份"要靠它）')
            assert.deepEqual(s.alsoIn, [], '这个目录里没有同名副本')
          }
          // 第二个目录是空的：目录在读，但一个技能都没有
          assert.equal(scan.dirs[1]!.exists, true)
        },
        { dirs: [{ id: 'claude', path: root }, { id: 'other', path: other }] },
      )
    } finally {
      await cleanup(root)
      await cleanup(other)
    }
  })

  test('★ 没有 SKILL.md 的目录**如实报**（"我这儿有，怎么没列出来"要能追到原因）', async () => {
    const root = await makeTempDir('localdirs-skip')
    try {
      await mkdir(join(root, 'baoyu-markdown-to-html'), { recursive: true })
      await makeSkillDir(root, 'real-one')
      await withDaemon(
        async ({ url }) => {
          const scan = await scanLocal(url)
          assert.deepEqual(scan.skills.map((s) => s.name), ['real-one'])
          assert.equal(scan.skipped.length, 1, '★ 那个空目录必须说出来')
          // ★ 新形状：跳过的东西**带着是哪个目录**（列表不再按目录分组，没有那一层可依赖）
          assert.equal(scan.skipped[0]!.dir, root, '★ 要说清是哪个目录里的')
          assert.match(scan.skipped[0]!.rel, /baoyu-markdown-to-html/)
          assert.match(scan.skipped[0]!.reason, /SKILL\.md/)
        },
        { dirs: [{ id: 'claude', path: root }] },
      )
    } finally {
      await cleanup(root)
    }
  })

  /**
   * ★★ D434（使用者："觉得如果没有 ~/.agents/skills 也会有错误提示，是这样的吗"）：
   *   候选是**内置**三处，一台机器只有其中一两处才是常态 ⇒ **不存在不是错误**：
   *   `exists: false`、`error: null`（界面靠 `error` 决定说不说，所以它必须是 null）。
   *   这条原来断言的是"不存在要带 `error`"——那正是使用者指出的问题（界面上会弹一条
   *   关不掉的「这个目录读不了」）。
   */
  test('目录不存在 ⇒ 200、`exists:false`、**`error` 是 null**（D434：不存在不是错误）', async () => {
    await withDaemon(
      async ({ url }) => {
        const scan = await scanLocal(url)
        const claude = scan.dirs[0]!
        assert.equal(claude.exists, false, '★ 不存在的目录拿不到开关（界面靠 exists 画）')
        assert.equal(claude.error, null, '★ 不存在 ≠ 读不了：不能变成要显示的警告')
        assert.deepEqual(scan.skills, [])
      },
      { dirs: [{ id: 'claude', path: '/绝对不存在的技能目录-xyz' }] },
    )
  })

  test('★★ 同名在两处 ⇒ 合成一条，装的是**最近改过**的那一份（另一份进 `alsoIn`）', async () => {
    const a = await makeTempDir('localdirs-dup-a')
    const b = await makeTempDir('localdirs-dup-b')
    try {
      // 两个目录里都有 reverse-engineer-anything（实测使用者机器上就是这样）
      await makeSkillDir(a, 'reverse-engineer-anything')
      await makeSkillDir(b, 'reverse-engineer-anything')
      // ★ 让 a 那份"更旧"、b 那份"更新"——判据要能看到它真的按 mtime 选
      await setSkillMtime(join(a, 'reverse-engineer-anything'), new Date('2024-01-01T00:00:00Z'))
      await setSkillMtime(join(b, 'reverse-engineer-anything'), new Date('2025-06-01T00:00:00Z'))
      await withDaemon(
        async ({ url }) => {
          const scan = await scanLocal(url)
          assert.equal(scan.skills.length, 1, '★ 同名只列一条（不然就是两行长得一样的行）')
          const one = scan.skills[0]!
          assert.equal(one.name, 'reverse-engineer-anything')
          assert.equal(one.dir, join(b, 'reverse-engineer-anything'), '★ 首选 = 最近改过的那份')
          assert.equal(one.alsoIn.length, 1, '★ 另一份要留着（界面要能说"另有 1 个目录里也有"）')
          assert.equal(one.alsoIn[0]!.dir, join(a, 'reverse-engineer-anything'))
          assert.equal(one.sourceRef, `localdir:${one.dir}`, '装的仍首选那一份')
        },
        { dirs: [{ id: 'claude', path: a }, { id: 'codex', path: b }] },
      )
    } finally {
      await cleanup(a)
      await cleanup(b)
    }
  })

  test('★★ 库里已有同名 ⇒ 那一条**整条不列**（使用者定："agentdeck 下有同名就不显示别处的"）', async () => {
    const root = await makeTempDir('localdirs-hidden-same')
    try {
      await makeSkillDir(root, 'browser-use')
      await makeSkillDir(root, 'my-helper')
      await withDaemon(
        async ({ url }) => {
          const before = await scanLocal(url)
          assert.equal(before.skills.length, 2, '装之前两条都在')

          const target = before.skills.find((s) => s.name === 'browser-use')!
          assert.equal((await installFromLocal(url, target)).status, 201)

          // ★ 装完立刻重扫（同一毫秒内）：缓存必须已经失效，那一条不许还留着
          const after = await scanLocal(url)
          assert.deepEqual(
            after.skills.map((s) => s.name),
            ['my-helper'],
            '★ 库里已有同名的不再列（也没有"已安装/禁用"那种半状态）',
          )
          assert.ok(
            (await listSkills(url)).some((s) => s.name === 'browser-use'),
            '★ 它是真的进了库（不是"不显示"就等于没装）',
          )
        },
        { dirs: [{ id: 'claude', path: root }] },
      )
    } finally {
      await cleanup(root)
    }
  })
})

describe('★ 本机目录里的技能：看到哪些目录（D426）', () => {
  test('★★ PUT 藏掉一个目录 ⇒ 它的技能不列、但开关仍在；恢复后重新出现', async () => {
    const root = await makeTempDir('localdirs-visible')
    const other = await makeTempDir('localdirs-visible-other')
    try {
      await makeSkillDir(root, 'from-claude')
      await makeSkillDir(other, 'from-codex')
      await withDaemon(
        async ({ url }) => {
          const before = await scanLocal(url)
          assert.deepEqual(before.skills.map((s) => s.name).sort(), ['from-claude', 'from-codex'])

          // 藏掉第二个目录
          const put = await fetch(`${url}/api/workspace/skill-dirs`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ hidden: ['codex'] }),
          })
          assert.equal(put.status, 200)

          const after = await scanLocal(url)
          assert.deepEqual(after.skills.map((s) => s.name), ['from-claude'], '★ 被藏的目录里的技能不列')
          // ★★ 目录表里它还在，只是 visible:false —— 否则关掉之后连开关都消失，再也打不开
          const codex = after.dirs.find((d) => d.id === 'codex')!
          assert.equal(codex.visible, false)
          assert.equal(codex.path, other)

          // 恢复（空数组 = 全看）
          await fetch(`${url}/api/workspace/skill-dirs`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ hidden: [] }),
          })
          const back = await scanLocal(url)
          assert.deepEqual(back.skills.map((s) => s.name).sort(), ['from-claude', 'from-codex'])
        },
        { dirs: [{ id: 'claude', path: root }, { id: 'codex', path: other }] },
      )
    } finally {
      await cleanup(root)
      await cleanup(other)
    }
  })

  test('不认识的目录 id ⇒ 400，并把认识的列出来（静默存进去会变成"关了却照样显示"）', async () => {
    await withDaemon(
      async ({ url }) => {
        const res = await fetch(`${url}/api/workspace/skill-dirs`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ hidden: ['cursor'] }),
        })
        assert.equal(res.status, 400)
        const body = (await res.json()) as { error: string }
        assert.match(body.error, /cursor/)
        assert.match(body.error, /claude/, '★ 认识的那些要列出来（不然使用者不知道能填什么）')
      },
      { dirs: [{ id: 'claude', path: '/' }, { id: 'agents', path: '/' }] },
    )
  })
})

describe('★ 本机目录里的技能：装进来', () => {
  test('★★ 端到端：扫描 → 安装 → 出现在列表 → **正文落在 skillsRoot 下** → 能挂到智能体上', async () => {
    const root = await makeTempDir('localdirs-install')
    try {
      await makeSkillDir(root, 'browser-use')
      await makeSkillDir(root, 'my-helper')
      await withDaemon(
        async ({ url, skillsRoot }) => {
          // ① 扫到两条
          const target = (await scanLocal(url)).skills.find((s) => s.name === 'browser-use')!

          // ② 装一条（界面点「装进来」时发的就是这一条）
          const install = await installFromLocal(url, target)
          assert.equal(install.status, 201, JSON.stringify(install.body))

          // ③ ★★ 正文落在**我们自己的** skillsRoot 下——这是"收编"的核心承诺：
          //    装完就是一条普通技能，不再依赖源目录（使用者："这样可以防止被删除"）。
          const onDisk = await readFile(join(skillsRoot, 'browser-use', 'SKILL.md'), 'utf8')
          assert.match(onDisk, /正文/)

          // ④ 列表里看得见，带着来源标记
          const skills = await listSkills(url)
          const found = skills.find((s) => s.name === 'browser-use')!
          assert.equal(found.sourceRef, `localdir:${join(root, 'browser-use')}`,
            '★ 落库的 sourceRef = 这条技能自己的目录')
          assert.equal(found.localDir, join(root, 'browser-use'), '列表据此显示"来自本地技能目录：…"')
          assert.equal(found.source, 'local')

          // ⑤ ★ 再扫一遍：装过的那条不再列（库里已有同名），没装的还在
          const again = await scanLocal(url)
          assert.deepEqual(again.skills.map((s) => s.name), ['my-helper'])

          // ⑥ ★★ 真把它挂到一个执行者身上——这是使用者要的最后一环
          const agent = await makeAgent(url, {
            name: '执行者',
            skillIds: [found.id],
          })
          assert.equal(agent.status, 201, JSON.stringify(agent.body))
          assert.deepEqual(agent.body['skillIds'], [found.id], '★ 挂上了')
        },
        { dirs: [{ id: 'claude', path: root }] },
      )
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 装完之后**源目录删掉也不影响**（正文在我们自己这儿，不再跟磁盘走）', async () => {
    const root = await makeTempDir('localdirs-source-gone')
    try {
      await makeSkillDir(root, 'standalone')
      await withDaemon(
        async ({ url }) => {
          const target = (await scanLocal(url)).skills[0]!
          assert.equal((await installFromLocal(url, target)).status, 201)

          // 使用者在 Claude Code 那边把整个技能目录删了
          await cleanup(join(root, 'standalone'))

          // ★ 库里那条照旧可用、正文照旧读得出来——这正是"收编副本"要的效果。
          const found = (await listSkills(url)).find((s) => s.name === 'standalone')!
          assert.ok(found, '★ 源目录没了，技能还在')
          assert.match(found.body, /正文/)

          // 源目录里也确实没有它了（扫描结果里那条不该再出现）
          assert.deepEqual((await scanLocal(url)).skills, [])
        },
        { dirs: [{ id: 'claude', path: root }] },
      )
    } finally {
      await cleanup(root)
    }
  })

  test('★ 卸载之后那条**重新出现**在段里（缓存也不能撑着旧口径）', async () => {
    const root = await makeTempDir('localdirs-uninstall-again')
    try {
      await makeSkillDir(root, 'come-back')
      await withDaemon(
        async ({ url }) => {
          const target = (await scanLocal(url)).skills[0]!
          const install = await installFromLocal(url, target)
          assert.equal(install.status, 201)
          assert.deepEqual((await scanLocal(url)).skills, [], '装完就消失')

          const id = ((await listSkills(url)).find((s) => s.name === 'come-back')!).id
          const del = await fetch(`${url}/api/skills/${id}`, { method: 'DELETE' })
          assert.equal(del.status, 200, JSON.stringify(await del.json()))
          assert.deepEqual(
            (await scanLocal(url)).skills.map((s) => s.name),
            ['come-back'],
            '★ 卸掉之后它又是"本机目录里可收编的一条"',
          )
        },
        { dirs: [{ id: 'claude', path: root }] },
      )
    } finally {
      await cleanup(root)
    }
  })
})

describe('★ 列表里的「说明」列', () => {
  /**
   * ★ 旧记录（改动之前装的）在库里 `description` 是 null，而它的 SKILL.md
   *   frontmatter 里其实写着说明。列表接口要**当场补出来**——否则已经装好的
   *   技能永远只显示空那一列，除非使用者把所有技能重装一遍。
   */
  test('★★ 库里 description 为 null 的旧记录，列表接口从 frontmatter 补出来', async () => {
    await withDaemon(async ({ url, store }) => {
      const ws = ((await store.listWorkspaceIds())[0] ?? 'ws_test') as Skill['workspaceId']
      // 直接写一条"旧记录"：body 里有 frontmatter，但 description 是 null
      await store.insertSkill({
        id: 'sk_legacy' as Skill['id'],
        workspaceId: ws,
        name: 'legacy-skill',
        description: null,
        body: '---\nname: legacy-skill\ndescription: 老记录里那句说明\n---\n\n正文。\n',
        verdictSchemaVersion: 1,
        source: 'local',
        sourceRef: 'github:owner/repo@main:skills/legacy-skill',
        version: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })

      const found = (await listSkills(url)).find((s) => s.name === 'legacy-skill')
      assert.ok(found, '这条旧记录应该在列表里')
      assert.equal(found.description, '老记录里那句说明', '★ 库里的 null 不该盖住 frontmatter 里的说明')
      // ★ 只补展示，**不动库**：库里那份仍然是 null（审计是 append-only 的）
      const raw = await store.getSkill('sk_legacy' as Skill['id'])
      assert.equal(raw?.description, null, '列表接口不该顺手改库')
    })
  })

  test('库里有 description 时就用自己的（不从正文覆盖）', async () => {
    await withDaemon(async ({ url, store }) => {
      const ws = ((await store.listWorkspaceIds())[0] ?? 'ws_test') as Skill['workspaceId']
      await store.insertSkill({
        id: 'sk_stored' as Skill['id'],
        workspaceId: ws,
        name: 'stored-desc',
        description: '库里登记的那句',
        body: '---\nname: stored-desc\ndescription: frontmatter 里那句\n---\n\n正文。\n',
        verdictSchemaVersion: 1,
        source: 'remote',
        sourceRef: 'remote:stored-desc',
        version: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      const found = (await listSkills(url)).find((s) => s.name === 'stored-desc')
      assert.equal(found?.description, '库里登记的那句')
    })
  })
})
