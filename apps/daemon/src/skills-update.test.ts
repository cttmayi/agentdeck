import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { specFromGithubRef } from './skill-update.ts'
import { ulid, type Skill } from '@agentdeck/protocol'

/**
 * 「安装来的技能**更新**」这条链（D429）。
 *
 * 使用者的原话：「技能页，安装的技能缺少一个更新按钮，目前只有卸载」。
 * 定下的两条口径在这里钉住：
 *   · 有差异 ⇒ **直接覆盖**（不弹确认），回执说"动了几个文件"；
 *   · 没差异 ⇒ **不写盘**（`updatedAt` 不许变），回执说"已是最新"；
 *   · `mine:`（自己提炼/平台生成）⇒ 没有外部来源，`updatable: false`、接口 400 `no_source`。
 *
 * ⚠️ 这里量的是**接口层**（`POST /api/skills/:id/update` + `GET /api/skills` 的
 *    `updatable`），不是"纯函数算得对"：三者各看起来对而中间断了，正是这个仓库
 *    最常漏的那类缺陷（按钮画了、点了没反应；或者更新了但列表没变）。
 *
 * ⚠️ 绝不联网（NFR-T-01）：GitHub 那条用注入的 `fetchImpl`。
 */

interface SkillView {
  id: string
  name: string
  body: string
  description: string | null
  source: string
  sourceRef: string | null
  version: string | null
  updatable: boolean
  files?: Record<string, string>
  updatedAt: number
}

async function withDaemon<T>(
  fn: (
    ctx: { url: string; store: DaemonHandle['store']; skillsRoot: string },
  ) => Promise<T>,
  options: {
    dirs?: Array<{ id: string; path: string }>
    fetchImpl?: typeof fetch
  } = {},
): Promise<T> {
  const dir = await makeTempDir('skills-update')
  const skillsRoot = join(dir, 'skills')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot,
    skillDirCandidates: () => options.dirs ?? [],
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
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
    installVendorSkills: false,
  })
  try {
    return await fn({ url: d.url, store: d.store, skillsRoot })
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

async function listSkills(url: string): Promise<SkillView[]> {
  const res = await fetch(`${url}/api/skills`)
  assert.equal(res.status, 200)
  return ((await res.json()) as { skills: SkillView[] }).skills
}

async function oneSkill(url: string, name: string): Promise<SkillView> {
  const all = await listSkills(url)
  const hit = all.find((s) => s.name === name)
  assert.ok(hit, `列表里没有「${name}」：${all.map((s) => s.name).join(' / ')}`)
  return hit
}

async function update(url: string, id: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/api/skills/${encodeURIComponent(id)}/update`, { method: 'POST' })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function installFromLocal(
  url: string,
  dir: string,
  name: string,
  sourceRef: string,
): Promise<void> {
  const res = await fetch(`${url}/api/skills/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: { kind: 'path', path: dir, sourceRef }, name }),
  })
  assert.equal(res.status, 201, await res.text())
}

/** 造一个技能目录：`<root>/<rel>/SKILL.md`（可另给支持文件）。 */
async function makeSkillDir(
  root: string,
  rel: string,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = join(root, rel)
  await mkdir(dir, { recursive: true })
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), content, 'utf8')
  }
  return dir
}

/** 假 GitHub：`files` 是仓库里的相对路径 → 内容（与 `skills-install.test.ts` 同一套）。 */
function fakeGithub(files: Record<string, string>): typeof fetch {
  let current = files
  const impl = (async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const contents = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/(.*?)(?:\?|$)/.exec(url)
    if (contents) {
      const dir = contents[1] ?? ''
      const under = Object.keys(current).filter((p) => (dir === '' ? true : p.startsWith(`${dir}/`)))
      // ⚠️ 必须**同时列出子目录**（GitHub 的 contents 接口就是这样）：只列文件的话，
      //   `refs/` 这一层在响应里根本不存在，`onlyMentionedTopDirs` 那关连判的机会都没有
      //   ——第一版就这么写的，结果"附件一个都没收"，看着像正文没提到。
      const entries: Array<Record<string, unknown>> = []
      const dirs = new Set<string>()
      for (const p of under) {
        const rest = dir === '' ? p : p.slice(dir.length + 1)
        const slash = rest.indexOf('/')
        if (slash === -1) {
          entries.push({
            name: rest,
            path: p,
            type: 'file',
            size: Buffer.byteLength(current[p]!, 'utf8'),
            download_url: `https://raw.githubusercontent.com/o/r/main/${p}`,
          })
          continue
        }
        const childName = rest.slice(0, slash)
        if (dirs.has(childName)) continue
        dirs.add(childName)
        entries.push({
          name: childName,
          path: dir === '' ? childName : `${dir}/${childName}`,
          type: 'dir',
        })
      }
      return new Response(JSON.stringify(entries), { status: 200 })
    }
    const raw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.*)$/.exec(url)
    if (raw) {
      const content = current[raw[1]!]
      return content === undefined
        ? new Response('no', { status: 404 })
        : new Response(content, { status: 200 })
    }
    return new Response('unexpected', { status: 500 })
  }) as typeof fetch & { setFiles(next: Record<string, string>): void }
  impl.setFiles = (next) => {
    current = next
  }
  return impl
}

const skillMd = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n${body}\n`

describe('★ 安装来的技能「更新」（D429）', () => {
  test('★★★ 本机目录来源：库里的正文被改过 ⇒ 更新把它换回来源那份', async () => {
    const root = await makeTempDir('upd-src')
    await makeSkillDir(root, 'x', {
      'SKILL.md': skillMd('x', '来源那份正文。'),
      'refs/a.md': '来源附件。',
    })
    await withDaemon(
      async ({ url, skillsRoot }) => {
        await installFromLocal(url, join(root, 'x'), 'x', `localdir:${join(root, 'x')}`)

        const before = await oneSkill(url, 'x')
        assert.equal(before.updatable, true, '有来源的行要能更新（界面上据此画按钮）')
        assert.equal(before.body.includes('来源那份正文'), true)

        // 使用者在展开行里点了文件名、改了库里的 SKILL.md（D264：正文就在那儿）
        await writeFile(join(skillsRoot, 'x', 'SKILL.md'), skillMd('x', '我手改过的正文。'), 'utf8')
        // 附件也改一份：更新要把**支持文件**一起换回来（只换正文是最阴的一种"更新"）
        await writeFile(join(skillsRoot, 'x', 'refs', 'a.md'), '我手改过的附件。', 'utf8')

        const res = await update(url, before.id)
        assert.equal(res.status, 200, JSON.stringify(res.body))
        assert.equal(res.body['changed'], true)
        assert.equal(res.body['applied'], true)
        assert.deepEqual(
          res.body['modified'],
          ['SKILL.md', 'refs/a.md'],
          '差异要如实列出来（回执说"几个文件"）——附件也要数进去',
        )

        const after = await oneSkill(url, 'x')
        assert.equal(after.body.includes('来源那份正文'), true, '★ 更新之后正文要回到来源那份')
        assert.equal(after.body.includes('我手改过'), false)
        assert.equal(after.files?.['refs/a.md'], '来源附件。', '★ 支持文件也要换回来')
        assert.equal(after.id, before.id, '★ 更新不是重新装一条：id 必须还是那一条')
      },
      { dirs: [{ id: 'claude', path: root }] },
    )
    await cleanup(root)
  })

  test('★★★ 已经是最新：**不写盘**（时间戳不变），回执说"没变"', async () => {
    const root = await makeTempDir('upd-same')
    await makeSkillDir(root, 'y', { 'SKILL.md': skillMd('y', '正文。'), 'refs/a.md': 'a' })
    await withDaemon(
      async ({ url }) => {
        await installFromLocal(url, join(root, 'y'), 'y', `localdir:${join(root, 'y')}`)
        const before = await oneSkill(url, 'y')

        const res = await update(url, before.id)
        assert.equal(res.status, 200, JSON.stringify(res.body))
        assert.equal(res.body['changed'], false, '一样的内容不能判成"有更新"')
        assert.equal(res.body['applied'], false)

        const after = await oneSkill(url, 'y')
        assert.equal(after.updatedAt, before.updatedAt, '★ 没变化就不许写盘（"更新了"与"没变"必须分得开）')
        assert.deepEqual(after.files, before.files)
      },
      { dirs: [{ id: 'claude', path: root }] },
    )
    await cleanup(root)
  })

  test('★★★ 老记录只记了**根目录**也能更新（= 在根下面再找一遍），两层布局也一样', async () => {
    // 实测库里 6 条 `localdir:` 有 5 条是老格式（只到根目录）；而 `.codex/skills/.system/<名字>`
    // 那种技能在根目录下面两层——记根目录时按 `<根>/<名字>` 猜是错的。
    const root = await makeTempDir('upd-root')
    await makeSkillDir(root, '.system/z', { 'SKILL.md': skillMd('z', '来源正文。') })
    await withDaemon(
      async ({ url, skillsRoot }) => {
        await installFromLocal(url, join(root, '.system', 'z'), 'z', `localdir:${root}`)
        assert.equal((await oneSkill(url, 'z')).sourceRef, `localdir:${root}`, '来源仍是老格式（更新不改来历）')

        await writeFile(join(skillsRoot, 'z', 'SKILL.md'), skillMd('z', '手改过。'), 'utf8')
        const res = await update(url, (await oneSkill(url, 'z')).id)
        assert.equal(res.status, 200, JSON.stringify(res.body))
        assert.equal(res.body['changed'], true)

        const after = await oneSkill(url, 'z')
        assert.equal(after.body.includes('来源正文'), true)
        assert.equal(after.sourceRef, `localdir:${root}`, '★ 更新不许把来历改成别的格式')
      },
      { dirs: [{ id: 'claude', path: root }] },
    )
    await cleanup(root)
  })

  test('★★ `mine:`（自己提炼的）没有来源：`updatable` 为 false，接口给 400 且说清原因', async () => {
    await withDaemon(async ({ url, store }) => {
      const workspaceId = await store.listWorkspaceIds().then((ids) => ids[0]!)
      const mine: Skill = {
        id: ulid() as Skill['id'],
        workspaceId,
        name: 'own-skill',
        description: '我自己提炼的',
        body: skillMd('own-skill', '正文。'),
        source: 'mine',
        sourceRef: 'mine:own-skill',
        version: null,
        verdictSchemaVersion: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      await store.insertSkill(mine)

      const listed = await oneSkill(url, 'own-skill')
      assert.equal(listed.updatable, false, '★ 界面上这种行不画「更新」按钮（使用者定）')

      const res = await update(url, listed.id)
      assert.equal(res.status, 400, JSON.stringify(res.body))
      assert.equal(res.body['code'], 'no_source')
      assert.match(String(res.body['error']), /没有可更新的来源/)
    })
  })

  test('★★ 来源没了（目录被删）：400 说清"目录里已经没有这条"，库里那条原样不动', async () => {
    const root = await makeTempDir('upd-gone')
    await makeSkillDir(root, 'w', { 'SKILL.md': skillMd('w', '正文。') })
    await withDaemon(
      async ({ url }) => {
        await installFromLocal(url, join(root, 'w'), 'w', `localdir:${join(root, 'w')}`)
        const before = await oneSkill(url, 'w')

        await rm(join(root, 'w'), { recursive: true, force: true })

        const res = await update(url, before.id)
        assert.equal(res.status, 400, JSON.stringify(res.body))
        // 记的是技能自己的目录时不需要再扫一遍，直接交给解析链 ⇒ 那边报的是
        // `not_found`（"目录不存在或读不了"）。记的是根目录、根还在但里面那条没了，
        // 才是 `source_missing`（上面那条用例分得开）。
        assert.equal(res.body['code'], 'not_found')
        assert.match(String(res.body['error']), /不存在|读不了/)

        const after = await oneSkill(url, 'w')
        assert.equal(after.body, before.body, '★ 更新失败不许动库里那份')
        assert.equal(after.updatedAt, before.updatedAt)
      },
      { dirs: [{ id: 'claude', path: root }] },
    )
    await cleanup(root)
  })

  test('★★★ github: 来源：重新取一次，正文与支持文件一起换', async () => {
    // ⚠️ 正文必须**提到** `refs`：安装与更新都带着 `onlyMentionedTopDirs`（顶层非标准
    //   目录按"SKILL.md 提到才下载"取舍，分批第 185 批）。不提到的话那两份附件
    //   **两趟都不会收**，这一条就变成"只在验 SKILL.md"了。
    const gh = fakeGithub({
      'skills/x/SKILL.md': skillMd('x', '旧正文，见 refs/a.md。'),
      'skills/x/refs/a.md': '旧附件。',
    }) as typeof fetch & { setFiles: (next: Record<string, string>) => void }

    await withDaemon(
      async ({ url }) => {
        const installed = await fetch(`${url}/api/skills/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            source: { kind: 'url', url: 'https://github.com/o/r/tree/main/skills/x' },
          }),
        })
        assert.equal(installed.status, 201, await installed.text())
        const before = await oneSkill(url, 'x')
        assert.equal(before.sourceRef, 'github:o/r@main:skills/x')
        assert.equal(before.updatable, true)

        // 上游改了正文与附件（版本不变——github 装的没有 version，只能靠逐文件比）
        gh.setFiles({
          'skills/x/SKILL.md': skillMd('x', '新正文，见 refs/a.md 与 refs/b.md。'),
          'skills/x/refs/a.md': '新附件。',
          'skills/x/refs/b.md': '新加的附件。',
        })

        const res = await update(url, before.id)
        assert.equal(res.status, 200, JSON.stringify(res.body))
        assert.equal(res.body['changed'], true)
        assert.deepEqual(res.body['modified'], ['SKILL.md', 'refs/a.md'])
        assert.deepEqual(res.body['added'], ['refs/b.md'])

        const after = await oneSkill(url, 'x')
        assert.equal(after.body.includes('新正文'), true)
        assert.equal(after.files?.['refs/a.md'], '新附件。')
        assert.equal(after.files?.['refs/b.md'], '新加的附件。')
      },
      { fetchImpl: gh },
    )
  })

  test('★ `github:` 标识 → URL：`@default` 走默认分支，带目录要拼树路径', () => {
    assert.deepEqual(specFromGithubRef('github:anthropics/skills@main:skills/frontend-design'), {
      kind: 'url',
      url: 'https://github.com/anthropics/skills/tree/main/skills/frontend-design',
    })
    assert.deepEqual(specFromGithubRef('github:danyuchn/asd-ste100-skill@default'), {
      kind: 'url',
      url: 'https://github.com/danyuchn/asd-ste100-skill',
    })
    // 分支名里带 `/`（GitHub 允许）：按**第一个** `:` 切 ref 与目录才对
    assert.deepEqual(specFromGithubRef('github:o/r@feature/x:dir/sub'), {
      kind: 'url',
      url: 'https://github.com/o/r/tree/feature/x/dir/sub',
    })
    assert.equal(specFromGithubRef('github:o'), null)
    assert.equal(specFromGithubRef('github:o/r'), null)
  })
})
