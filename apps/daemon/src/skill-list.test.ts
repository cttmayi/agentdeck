import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { SKILL_LIST_SCHEMA, defaultSkillListPath, fetchSkillList, loadSkillList } from './skill-list.ts'
import { repoFile } from './repo-root.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 「本地安装清单」的读取与校验（`skill-list.ts`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里盯的是两件容易错、又不容易被发现的事
 * ══════════════════════════════════════════════════════════════════
 *
 *   1. **name 算得和装的时候一模一样**。清单不声明 name，界面拿 daemon 算出来的
 *      去比"装没装过"——算错一个，一条已装的技能会被显示成「安装」，而且**不报错**。
 *   2. **坏条目不拖垮整张表，但也不静默消失**。一条写错进 `skipped`（带原因），
 *      整份文件坏掉才抛。
 */

/** 在临时目录里写一份清单文件，返回它的路径。 */
async function withManifest<T>(
  dir: string,
  content: unknown,
  fn: (path: string) => Promise<T>,
): Promise<T> {
  const path = join(dir, 'skills.json')
  await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  return fn(path)
}

function manifest(items: unknown[]): unknown {
  return { schema: SKILL_LIST_SCHEMA, items }
}

describe('★ 本地安装清单：name 与取包规则逐字相同', () => {
  test('url：tree 取目录名、仓库根取仓库名、blob 取所在目录名', async () => {
    const dir = await makeTempDir('skill-list-name-url')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: 'pptx', url: 'https://github.com/anthropics/skills/tree/main/skills/pptx' },
          { name: '整仓库', url: 'https://github.com/lewislulu/html-ppt-skill' },
          {
            name: 'blob 形态',
            url: 'https://github.com/o/r/blob/main/skills/some-skill/SKILL.md',
          },
        ]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(
        result.entries.map((e) => e.name),
        ['pptx', 'html-ppt-skill', 'some-skill'],
      )
      assert.deepEqual(result.skipped, [])
      // 来源形状直接对上安装接口的入参（kind + value）
      assert.deepEqual(result.entries[0]!.source, {
        kind: 'url',
        value: 'https://github.com/anthropics/skills/tree/main/skills/pptx',
      })
    } finally {
      await cleanup(dir)
    }
  })

  test('path：取目录名；直接指向 SKILL.md 时取它所在的目录名', async () => {
    const dir = await makeTempDir('skill-list-name-path')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: '目录', path: '/Users/me/dev/my-skill' },
          { name: '文件', path: '/Users/me/dev/foo-bar/SKILL.md' },
        ]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(
        result.entries.map((e) => e.name),
        ['my-skill', 'foo-bar'],
      )
      assert.deepEqual(result.entries[1]!.source, {
        kind: 'path',
        value: '/Users/me/dev/foo-bar/SKILL.md',
      })
    } finally {
      await cleanup(dir)
    }
  })

  test('缺省值：summary 缺省为空串、needs 缺省为 null、origin 缺省 community', async () => {
    const dir = await makeTempDir('skill-list-defaults')
    try {
      const result = await withManifest(
        dir,
        manifest([{ name: 'x', url: 'https://github.com/o/r' }]),
        (path) => loadSkillList(path),
      )
      const e = result.entries[0]!
      assert.equal(e.summary, '')
      assert.equal(e.needs, null)
      assert.equal(e.origin, 'community')
      assert.deepEqual(e.categories, ['other'], '没有分类时回落 other（D456 起是数组）')
    } finally {
      await cleanup(dir)
    }
  })
})

describe('技能包清单条目', () => {
  test('技能包保留显示名，同时携带稳定 packId', async () => {
    const dir = await makeTempDir('skill-list-pack')
    try {
      const result = await withManifest(
        dir,
        manifest([
          {
            name: 'Superpowers',
            kind: 'skill-pack',
            packId: 'superpowers',
            url: 'https://github.com/obra/superpowers/tree/main/skills',
          },
        ]),
        (path) => loadSkillList(path),
      )
      assert.equal(result.skipped.length, 0)
      assert.deepEqual(result.entries[0], {
        name: 'Superpowers',
        kind: 'skill-pack',
        packId: 'superpowers',
        summary: '',
        entityPath: null,
        categories: ['other'],
        origin: 'community',
        needs: null,
        source: {
          kind: 'url',
          value: 'https://github.com/obra/superpowers/tree/main/skills',
        },
      })
    } finally {
      await cleanup(dir)
    }
  })

  test('仓库默认清单只保留确认的 10 项', async () => {
    const result = await loadSkillList(repoFile('data', 'catalog', 'skills.json'))
    assert.equal(result.skipped.length, 0)
    assert.deepEqual(
      result.entries.map((entry) => [entry.name, entry.kind, entry.packId]),
      [
        ['Superpowers', 'skill-pack', 'superpowers'],
        ['pstack', 'skill-pack', 'pstack'],
        ['research', 'skill', null],
        ['grilling', 'skill', null],
        ['xlsx', 'skill', null],
        ['docx', 'skill', null],
        ['pdf', 'skill', null],
        ['pptx', 'skill', null],
        ['eli5', 'skill', null],
        ['asd-ste100-skill', 'skill', null],
      ],
    )
  })
})

describe('★ 本地安装清单：坏条目进 skipped，整份文件坏掉才抛', () => {
  test('恰好一个 url 或 path：两个都没有、或两个都给 ⇒ skipped（不拖垮其余）', async () => {
    const dir = await makeTempDir('skill-list-exactly-one')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: 'ok', url: 'https://github.com/o/r' },
          { name: '都没有' },
          { name: '都有', url: 'https://github.com/o/r', path: '/x/y' },
        ]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries.map((e) => e.name), ['r'])
      assert.equal(result.skipped.length, 2)
      for (const s of result.skipped) {
        assert.match(s.reason, /恰好/)
      }
    } finally {
      await cleanup(dir)
    }
  })

  test('主机不在白名单 / 非 https ⇒ skipped（带原因），其余照常列出', async () => {
    const dir = await makeTempDir('skill-list-blocked-host')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: '好的', url: 'https://github.com/o/r' },
          { name: '别的主机', url: 'https://example.com/x/y' },
          { name: 'http', url: 'http://github.com/o/r' },
        ]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries.map((e) => e.name), ['r'])
      assert.equal(result.skipped.length, 2)
    } finally {
      await cleanup(dir)
    }
  })

  test('条目格式不对（name 空 / 不是对象）⇒ skipped', async () => {
    const dir = await makeTempDir('skill-list-bad-item')
    try {
      const result = await withManifest(
        dir,
        manifest([{ name: '', url: 'https://github.com/o/r' }, '不是对象']),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries, [])
      assert.equal(result.skipped.length, 2)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 文件读不了 ⇒ 抛（"清单是空的"与"清单读不了"是两件事）', async () => {
    const dir = await makeTempDir('skill-list-missing')
    try {
      await assert.rejects(
        () => loadSkillList(join(dir, '不存在.json')),
        (err: Error) => /ENOENT/.test(err.message),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 不是合法 JSON ⇒ 抛，且说明是哪份文件', async () => {
    const dir = await makeTempDir('skill-list-bad-json')
    try {
      await withManifest(dir, '{ 这不是 json', async (path) => {
        await assert.rejects(
          () => loadSkillList(path),
          (err: Error) => /不是合法 JSON/.test(err.message) && err.message.includes(path),
        )
      })
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 顶层格式不对（缺 schema / items 不是数组）⇒ 抛', async () => {
    const dir = await makeTempDir('skill-list-bad-shape')
    try {
      await withManifest(dir, { items: [] }, async (path) => {
        await assert.rejects(() => loadSkillList(path), (err: Error) => /清单格式不对/.test(err.message))
      })
      await withManifest(dir, { schema: SKILL_LIST_SCHEMA, items: 'nope' }, async (path) => {
        await assert.rejects(() => loadSkillList(path), (err: Error) => /清单格式不对/.test(err.message))
      })
    } finally {
      await cleanup(dir)
    }
  })
})

describe('★★ D456：一条条目可以属于多个分组', () => {
  /**
   * 使用者："一个 SKILL 可以在多个类里……你可以根据此特性重新考虑分类"。
   * 分类的轴本来就不止一条：`pptx` 在**格式**上属于 Office（该跟 docx/xlsx/pdf 一组），
   * 在**用途**上是拿来讲的产物（该跟网页/图片 deck 一组）。硬要一条一个组就只能二选一。
   */
  test('`categories` 数组原样进 entry；重名去重；空数组回落 other', async () => {
    const dir = await makeTempDir('skill-list-multi-category')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: 'ppt', url: 'https://github.com/o/r/tree/main/skills/pptx', categories: ['docs', 'slides'] },
          { name: 'dup', url: 'https://github.com/o/r/tree/main/skills/dup', categories: ['slides', 'slides'] },
          { name: 'empty', url: 'https://github.com/o/r/tree/main/skills/empty', categories: [] },
        ]),
        (path) => loadSkillList(path),
      )
      const byName = new Map(result.entries.map((e) => [e.name, e]))
      assert.deepEqual(byName.get('pptx')?.categories, ['docs', 'slides'])
      /* 同一个 id 写两遍不该让它在同一个组里出现两次（那看着像清单写重了） */
      assert.deepEqual(byName.get('dup')?.categories, ['slides'])
      /* 空数组会让这条从界面上彻底消失 ⇒ 回落 other，进「其它」组 */
      assert.deepEqual(byName.get('empty')?.categories, ['other'])
    } finally {
      await cleanup(dir)
    }
  })

  test('旧写法 `category`（单个字符串）仍然认——使用者自己改过的清单不用动', async () => {
    const dir = await makeTempDir('skill-list-legacy-category')
    try {
      const result = await withManifest(
        dir,
        manifest([{ name: 'old', url: 'https://github.com/o/r/tree/main/skills/old', category: 'docs' }]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries[0]?.categories, ['docs'])
    } finally {
      await cleanup(dir)
    }
  })
})

describe('★ 仓库自带的那份清单本身必须是好的', () => {
  /**
   * ★ 这条守卫的是**仓库里那份真文件**：它坏了的话，界面上的「从清单安装」
   *   会整个变成一块红字，而这在开发时不会有人注意到（只有真去点那个页签才看得见）。
   */
  test('缺省清单能读出来，而且没有一条是坏的', async () => {
    const result = await loadSkillList(defaultSkillListPath())
    assert.ok(result.entries.length > 0, '自带清单不该是空的')
    assert.deepEqual(result.skipped, [], '自带清单里不该有坏条目')
    for (const e of result.entries) {
      if (e.kind === 'agent') {
        // ★ v2：智能体条目的名字就是装完之后的名字（名字即身份，D164），
        //   不走技能名的机器名收敛（中文名是合法的智能体名）
        assert.ok(e.name.trim().length > 0 && e.name.length <= 100, `${e.name} 的智能体名字不合法`)
      } else if (e.kind === 'skill-pack') {
        assert.match(e.packId ?? '', /^[a-z0-9][a-z0-9-]{0,62}$/, `${e.name} 的 packId 不合法`)
      } else {
        assert.match(e.name, /^[a-z0-9][a-z0-9-]{0,62}$/, `${e.name} 的 name 不合法`)
      }
    }
  })
})

// ─────────────────────────────────────────────────────────────
// ★★ v2：entity（实体目录）与 kind（skill / agent）
// ─────────────────────────────────────────────────────────────

describe('★ v2：entity 实体条目（清单同仓的相对路径）', () => {
  test('★ 清单来自本地文件 ⇒ entity 拼成清单目录下的绝对路径；技能名由目录名算出', async () => {
    const dir = await makeTempDir('skill-list-entity-file')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: '会议纪要', kind: 'skill', entity: 'skills/meeting-notes' },
          { name: '写作员', kind: 'agent', entity: 'agents/写作员' },
        ]),
        (path) => loadSkillList(path),
      )
      const skill = result.entries.find((e) => e.kind === 'skill')
      const agent = result.entries.find((e) => e.kind === 'agent')
      // 技能名由目录名收敛（与 url/path 同一规则）
      assert.equal(skill?.name, 'meeting-notes')
      assert.equal(skill?.kind, 'skill')
      assert.deepEqual(skill?.source, {
        kind: 'path',
        value: join(dir, 'skills', 'meeting-notes'),
      })
      // 智能体名 = 清单声明的 name（装的时候拿包里的 agent.json.name 对账）
      assert.equal(agent?.name, '写作员')
      assert.equal(agent?.kind, 'agent')
      assert.deepEqual(agent?.source, {
        kind: 'path',
        value: join(dir, 'agents', '写作员'),
      })
      assert.deepEqual(result.skipped, [])
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 清单来自 GitHub raw ⇒ entity 拼成同仓 tree 链接（实体就在清单同仓）', async () => {
    const url = 'https://raw.githubusercontent.com/cttmayi/agentdeck/main/data/catalog/skills.json'
    const fetched = await fetchSkillList({
      url,
      githubProxy: null,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify(
            manifest([
              { name: '会议纪要', kind: 'skill', entity: 'skills/meeting-notes' },
              { name: '写作员', kind: 'agent', entity: 'agents/写作员' },
            ]),
          ),
          { status: 200 },
        )) as typeof fetch,
    })
    const byName = new Map(fetched.entries.map((e) => [e.name, e]))
    assert.equal(byName.get('meeting-notes')?.source.kind, 'url')
    assert.equal(
      byName.get('meeting-notes')?.source.value,
      'https://github.com/cttmayi/agentdeck/tree/main/data/catalog/skills/meeting-notes',
    )
    assert.equal(
      byName.get('写作员')?.source.value,
      'https://github.com/cttmayi/agentdeck/tree/main/data/catalog/agents/写作员',
    )
    // entityPath 原样带回（界面「来源」列显示它，而不是长地址）
    assert.equal(byName.get('meeting-notes')?.entityPath, 'skills/meeting-notes')
  })

  test('★ 非 raw 地址的清单：entity 条目如实跳过（推导不出安装地址），其余照常', async () => {
    const url = 'https://example.com/skills.json'
    const fetched = await fetchSkillList({
      url,
      githubProxy: null,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify(
            manifest([
              { name: 'ok', url: 'https://github.com/o/r' },
              { name: '实体', kind: 'skill', entity: 'skills/x' },
            ]),
          ),
          { status: 200 },
        )) as typeof fetch,
    })
    assert.deepEqual(fetched.entries.map((e) => e.name), ['r'])
    assert.equal(fetched.skipped.length, 1)
    assert.match(fetched.skipped[0]!.reason, /推导/)
  })

  test('★ entity / url / path 三个只能给一个；给了两个或零个 ⇒ skipped', async () => {
    const dir = await makeTempDir('skill-list-entity-exactly-one')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: 'ok', entity: 'skills/x' },
          { name: '都给', entity: 'skills/x', url: 'https://github.com/o/r' },
          { name: '都没有' },
        ]),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries.map((e) => e.name), ['x'])
      assert.equal(result.skipped.length, 2)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 智能体条目名字不合法（空 / 超长）⇒ skipped', async () => {
    const dir = await makeTempDir('skill-list-agent-bad-name')
    try {
      const result = await withManifest(
        dir,
        manifest([
          { name: '太长了', kind: 'agent', entity: 'agents/x', },
        ].map((i) => ({ ...i, name: i.name === '太长了' ? '长'.repeat(101) : i.name }))),
        (path) => loadSkillList(path),
      )
      assert.deepEqual(result.entries, [])
      assert.equal(result.skipped.length, 1)
      assert.match(result.skipped[0]!.reason, /智能体名字不合法/)
    } finally {
      await cleanup(dir)
    }
  })
})
