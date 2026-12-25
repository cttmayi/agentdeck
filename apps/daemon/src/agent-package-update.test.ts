import assert from 'node:assert/strict'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 智能体实体包「检查更新」（2026-12：来源可追溯，`POST /api/agents/:id/package/check-update`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里钉的是四件事
 * ══════════════════════════════════════════════════════════════════
 *
 *   1. **装的时候来源身份落库**（`packageRef`：source / sourceRef / installedAt）——
 *      "检查更新"照它再取一次；没有它就没有"可检查的来源"。
 *   2. **只比不写**：来源没变 ⇒ `changed:false`（已是最新）；改了 ⇒ 报
 *      「新增/改动/删除」三份路径表，**不写盘**（应用由界面确认后走覆盖安装）。
 *   3. **来源没了如实说**（`source_missing`），不许报"已是最新"。
 *   4. **不是实体包装的智能体如实拒**（`no_source`）——手建/内置的没有来源。
 *
 * 测试绝不联网（NFR-T-01）：来源全部走**本地路径**（`resolveLocalTree`），
 * 不注入假 fetch 也能测；覆盖重装走 `POST /api/agents/install` overwrite。
 */

async function withDaemon<T>(fn: (url: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('agent-package-update')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot: join(dir, 'skills'),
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
    return await fn(d.url, dir)
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

/** 写一份实体包目录（agent.json + instructions.md + skills/ + agents/ 自带 subagent 定义）。 */
async function writePackage(root: string, name = '写作员'): Promise<string> {
  const dir = join(root, 'pkg')
  await mkdir(join(dir, 'skills', 'plan'), { recursive: true })
  await mkdir(join(dir, 'agents'), { recursive: true })
  await writeFile(join(dir, 'agent.json'), JSON.stringify({ name }))
  await writeFile(join(dir, 'instructions.md'), '你是写作员。')
  await writeFile(join(dir, 'skills', 'plan', 'SKILL.md'), '# 计划\n\n先搭骨架再填肉。')
  await writeFile(join(dir, 'skills', 'plan', 'template.md'), '模板')
  // D530：自带 subagent 定义（检查更新要把它当包内容比）
  await writeFile(join(dir, 'agents', 'reviewer.toml'), 'name = "reviewer"\n')
  return dir
}

async function installPackage(url: string, dir: string, name = '写作员') {
  const res = await fetch(`${url}/api/agents/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: { kind: 'path', path: dir }, name }),
  })
  const body = (await res.json()) as Record<string, unknown>
  assert.equal(
    res.status,
    201,
    `装包应当 201（实际 ${res.status}，body：${JSON.stringify(body)}）`,
  )
  const agent = body['agent'] as { id: string; name: string }
  assert.ok(agent?.id, `装包回执要有 agent.id（body：${JSON.stringify(body)}）`)
  return { agent }
}

async function getAgent(url: string, id: string) {
  const res = await fetch(`${url}/api/agents`)
  assert.equal(res.status, 200)
  const body = (await res.json()) as { agents: Array<Record<string, unknown>> }
  const agent = body.agents.find((a) => a['id'] === id)
  assert.ok(agent, '装完的智能体要在列表里')
  return agent
}

async function checkUpdate(url: string, id: string) {
  const res = await fetch(`${url}/api/agents/${id}/package/check-update`, { method: 'POST' })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('★ 智能体实体包：来源身份落库 + 检查更新', () => {
  test('★ 装包把 packageRef（source / sourceRef / installedAt）落库', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      const stored = await getAgent(url, agent.id)
      const ref = stored['packageRef'] as Record<string, unknown>
      assert.ok(ref, '装完必须带 packageRef（手建/内置的才没有）')
      assert.deepEqual(ref['source'], { kind: 'path', value: pkg })
      assert.equal(ref['sourceRef'], `path:${pkg}`)
      assert.equal(typeof ref['installedAt'], 'number')
    })
  })

  test('★ 来源没变 ⇒ changed:false（已是最新，只比不写）', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      const result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.deepEqual(result.body, {
        changed: false,
        added: [],
        modified: [],
        removed: [],
        resolvedFrom: pkg,
        sourceRef: `path:${pkg}`,
        // ★ 覆盖重装要用检查更新**实际读的来源**（= packageRef.source），
        //   不能拿清单条目的来源（两者可以不同）。
        source: { kind: 'path', value: pkg },
      })
    })
  })

  test('★ 来源改了 instructions.md ⇒ modified 里点名，且不写盘', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      await writeFile(join(pkg, 'instructions.md'), '你是写作员。新版规矩。')
      const result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.equal(result.body['changed'], true)
      assert.deepEqual(result.body['modified'], ['instructions.md'])
      // 只比不写：本机的 instructions 还是装的时候那份
      const stored = await getAgent(url, agent.id)
      assert.equal(stored['instructions'], '你是写作员。')
    })
  })

  test('★ 来源加了 / 删了技能 ⇒ added / removed', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)

      await mkdir(join(pkg, 'skills', 'new'), { recursive: true })
      await writeFile(join(pkg, 'skills', 'new', 'SKILL.md'), '# 新技能\n\n新增。')
      await rm(join(pkg, 'skills', 'plan', 'template.md'))

      const result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.deepEqual(result.body['added'], ['skills/new/SKILL.md'])
      assert.deepEqual(result.body['removed'], ['skills/plan/template.md'])
    })
  })

  test('★ D530 来源加了 / 改了 / 删了自带 subagent 定义 ⇒ 报得出来（不是"已是最新"）', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)

      // 来源加了新定义
      await writeFile(join(pkg, 'agents', 'new.toml'), 'name = "new"\n')
      let result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.equal(result.body['changed'], true)
      assert.deepEqual(result.body['added'], ['agents/new.toml'])

      // 来源改了一个定义
      await writeFile(join(pkg, 'agents', 'reviewer.toml'), 'name = "reviewer-v2"\n')
      result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.deepEqual(result.body['modified'], ['agents/reviewer.toml'])

      // 来源删了一个定义（删**本机有的** reviewer.toml——removed 只报"本机有、来源没了"）
      await rm(join(pkg, 'agents', 'reviewer.toml'))
      result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.deepEqual(result.body['removed'], ['agents/reviewer.toml'])
    })
  })

  test('★ 来源的 agent.json.name 改了 ⇒ modified 里点名 agent.json', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      await writeFile(join(pkg, 'agent.json'), JSON.stringify({ name: '写作员二号' }))
      const result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 200)
      assert.equal(result.body['changed'], true)
      assert.deepEqual(result.body['modified'], ['agent.json'])
    })
  })

  test('★ 覆盖重装后 packageRef 更新、再检查 ⇒ 已是最新', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      await writeFile(join(pkg, 'instructions.md'), '你是写作员。新版规矩。')
      const res = await fetch(`${url}/api/agents/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: { kind: 'path', path: pkg }, name: '写作员', overwrite: true }),
      })
      assert.equal(res.status, 200, `覆盖应当 200（实际 ${res.status}）`)
      // ★ 覆盖 = 换了一条新记录（与 agent-package-install 同一语义），
      //   后续全部用**新 id**（旧 id 的记录已被替换）。
      const overwritten = (await res.json()) as { agent: { id: string } }
      const stored = await getAgent(url, overwritten.agent.id)
      const ref = stored['packageRef'] as Record<string, unknown>
      assert.equal(ref['sourceRef'], `path:${pkg}`)
      assert.equal((stored['instructions'] as string).includes('新版规矩'), true)
      const result = await checkUpdate(url, overwritten.agent.id)
      assert.equal(result.status, 200)
      assert.equal(result.body['changed'], false)
    })
  })

  test('★ 来源目录没了 ⇒ source_missing（如实说，不是"已是最新"）', async () => {
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)
      await rm(pkg, { recursive: true })
      const result = await checkUpdate(url, agent.id)
      assert.equal(result.status, 400)
      assert.equal(result.body['code'], 'source_missing')
      assert.match(String(result.body['error']), /来源读不到/)
    })
  })

  test('★ 手建智能体（没装过实体包）⇒ no_source', async () => {
    await withDaemon(async (url, dir) => {
      const res = await fetch(`${url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '手建的', instructions: '自己写的。' }),
      })
      assert.equal(res.status, 201)
      const created = (await res.json()) as { id: string }
      const result = await checkUpdate(url, created.id)
      assert.equal(result.status, 400)
      assert.equal(result.body['code'], 'no_source')
      assert.match(String(result.body['error']), /不是从实体包装的/)
    })
  })

  test('★★ 完整循环：改来源 → 检查 → 覆盖重装（用检查返回的 source）→ 再检查 ⇒ 已最新', async () => {
    // ★ 使用者实测踩到：「检查更新，然后点覆盖后，发现没有真正覆盖」。
    // 根因是覆盖重装换新 id 留旧记录（旧记录原封不动）；修复后这条钉住整条循环：
    // 覆盖必须同一条记录、内容替换、新定义装上、再检查说已最新（不许无限循环）。
    await withDaemon(async (url, dir) => {
      const pkg = await writePackage(dir)
      const { agent } = await installPackage(url, pkg)

      // 改来源：instructions 改了 + 新增一个 subagent 定义
      await writeFile(join(pkg, 'instructions.md'), '你是写作员。新版规矩。')
      await writeFile(join(pkg, 'agents', 'new.toml'), 'name = "new"\n')
      const changed = await checkUpdate(url, agent.id)
      assert.equal(changed.body['changed'], true)
      const source = changed.body['source'] as { kind: string; value: string }
      assert.ok(source, '检查更新必须带 source（覆盖重装要用它）')

      // 用检查返回的 source 覆盖重装（与界面同一形状）
      const res = await fetch(`${url}/api/agents/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: { kind: 'path', path: source.value },
          name: '写作员',
          overwrite: true,
        }),
      })
      assert.equal(res.status, 200)

      // 同一条记录、内容更新、新定义装上
      const stored = await getAgent(url, agent.id)
      assert.ok(stored, '覆盖后旧 id 仍要在列表里（同一条记录）')
      assert.equal(stored['instructions'], '你是写作员。新版规矩。')
      assert.deepEqual((stored['subagentFiles'] as string[]).sort(), ['new.toml', 'reviewer.toml'])

      // 再检查 ⇒ 已是最新（覆盖消除 diff，不许无限循环）
      const again = await checkUpdate(url, agent.id)
      assert.equal(again.body['changed'], false, '覆盖后检查更新必须说已最新')
    })
  })

  test(
    '★ 包内脚本从 +x 变回 644 也算"改了"',
    { skip: process.platform === 'win32' },
    async () => {
      await withDaemon(async (url, dir) => {
        const pkg = await writePackage(dir)
        const script = join(pkg, 'skills', 'plan', 'run.sh')
        await writeFile(script, 'echo hi')
        await chmod(script, 0o755)
        const { agent } = await installPackage(url, pkg)
        await chmod(script, 0o644)
        const result = await checkUpdate(url, agent.id)
        assert.equal(result.status, 200)
        assert.equal(result.body['changed'], true)
        assert.deepEqual(result.body['modified'], ['skills/plan/run.sh'])
      })
    },
  )
})
