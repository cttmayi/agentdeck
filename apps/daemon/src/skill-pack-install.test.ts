import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function withDaemon<T>(fn: (url: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('skill-pack-install')
  const daemon = await startDaemon({
    dataDir: join(dir, 'data'),
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot: join(dir, 'skills'),
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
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
  })
  try {
    return await fn(daemon.url, dir)
  } finally {
    await daemon.close()
    await cleanup(dir)
  }
}

async function writePack(dir: string): Promise<string> {
  const pack = join(dir, 'pack')
  for (const name of ['alpha', 'beta']) {
    await mkdir(join(pack, name), { recursive: true })
    await writeFile(
      join(pack, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n`,
    )
  }
  return pack
}

test('技能包整体安装后，每个成员都带同一个包身份', async () => {
  await withDaemon(async (url, dir) => {
    const pack = await writePack(dir)
    const res = await fetch(`${url}/api/skill-packs/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'sample-pack',
        name: 'Sample Pack',
        source: { kind: 'path', path: pack },
      }),
    })
    assert.equal(res.status, 201)
    const result = (await res.json()) as {
      installed: Array<{ name: string; skillPack?: { id: string; name: string } }>
    }
    assert.deepEqual(
      result.installed.map((skill) => [skill.name, skill.skillPack]),
      [
        ['alpha', { id: 'sample-pack', name: 'Sample Pack' }],
        ['beta', { id: 'sample-pack', name: 'Sample Pack' }],
      ],
    )
  })
})

test('任一成员同名冲突时整包零写入，不留下半包', async () => {
  await withDaemon(async (url, dir) => {
    const pack = await writePack(dir)
    const existing = await fetch(`${url}/api/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skills: [{ name: 'beta', body: '# existing' }] }),
    })
    assert.equal(existing.status, 201)

    const res = await fetch(`${url}/api/skill-packs/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'sample-pack',
        name: 'Sample Pack',
        source: { kind: 'path', path: pack },
      }),
    })
    assert.equal(res.status, 409)

    const listed = (await (await fetch(`${url}/api/skills`)).json()) as {
      skills: Array<{ name: string; skillPack?: unknown }>
    }
    assert.deepEqual(listed.skills.map((skill) => skill.name), ['beta'])
    assert.equal(listed.skills[0]?.skillPack, undefined)
  })
})

test('更新技能包成员后仍保留技能包身份', async () => {
  await withDaemon(async (url, dir) => {
    const pack = await writePack(dir)
    const installed = await fetch(`${url}/api/skill-packs/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'sample-pack',
        name: 'Sample Pack',
        source: { kind: 'path', path: pack },
      }),
    })
    assert.equal(installed.status, 201)

    const before = (await (await fetch(`${url}/api/skills`)).json()) as {
      skills: Array<{ id: string; name: string; skillPack?: { id: string; name: string } }>
    }
    const alpha = before.skills.find((skill) => skill.name === 'alpha')
    assert.ok(alpha)

    await writeFile(
      join(pack, 'alpha', 'SKILL.md'),
      '---\nname: alpha\ndescription: updated alpha\n---\n\n# alpha updated\n',
    )
    const updated = await fetch(`${url}/api/skills/${encodeURIComponent(alpha.id)}/update`, {
      method: 'POST',
    })
    assert.equal(updated.status, 200)

    const after = (await (await fetch(`${url}/api/skills`)).json()) as {
      skills: Array<{ name: string; body: string; skillPack?: { id: string; name: string } }>
    }
    const updatedAlpha = after.skills.find((skill) => skill.name === 'alpha')
    assert.match(updatedAlpha?.body ?? '', /alpha updated/)
    assert.deepEqual(updatedAlpha?.skillPack, { id: 'sample-pack', name: 'Sample Pack' })
  })
})
