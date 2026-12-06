import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSettingsFile, SETTINGS_KEYS } from './settings-file.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * `~/.agentdeck/settings.json`（D462）。
 *
 * 这个文件是"这台机器的源与路径"的唯一手写入口，所以三条行为必须钉死：
 *   · **不存在** ⇒ 空设置（大多数人不写它，不能因此起不来）；
 *   · **坏 JSON / 类型不对** ⇒ 抛，并说清是哪份文件、哪个键；
 *   · **不认识的键** ⇒ 只警告、不失败（可能是新版本写的，也可能只是拼错）。
 */

async function withFile(
  content: string | null,
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  // 仓库规矩：测试临时目录建在 `.cache/test-tmp`（`tests/test-safety.test.ts` 拦着 tmpdir()）
  const dir = await makeTempDir('settings-file')
  const path = join(dir, 'settings.json')
  if (content !== null) writeFileSync(path, content, 'utf8')
  return { path, cleanup: () => cleanup(dir) }
}

test('★ 文件不存在 ⇒ 空设置（不报错）', async () => {
  const { path, cleanup } = await withFile(null)
  try {
    assert.deepEqual(readSettingsFile(path), {})
  } finally {
    await cleanup()
  }
})

test('★ 读得出来：七个键原样返回（未写的键不出现）', async () => {
  const { path, cleanup } = await withFile(
    JSON.stringify({
      skillsCatalogUrl: 'https://example.com/skills.json',
      githubToken: 'ghp_x',
      asrModelBase: 'https://example.com/models',
      dataDir: '/tmp/data',
      workRoot: '/tmp/work',
      skillsRoot: '/tmp/skills',
      skillsMineRoot: '/tmp/mine',
    }),
  )
  try {
    const s = readSettingsFile(path)
    assert.equal(s.skillsCatalogUrl, 'https://example.com/skills.json')
    assert.equal(s.githubToken, 'ghp_x')
    assert.equal(s.asrModelBase, 'https://example.com/models')
    assert.equal(s.dataDir, '/tmp/data')
    assert.equal(s.workRoot, '/tmp/work')
    assert.equal(s.skillsRoot, '/tmp/skills')
    assert.equal(s.skillsMineRoot, '/tmp/mine')
  } finally {
    await cleanup()
  }
})

test('★★ 坏 JSON ⇒ 抛，错误里带文件路径（而不是悄悄用默认值）', async () => {
  const { path, cleanup } = await withFile('{ 这不是 JSON ')
  try {
    assert.throws(
      () => readSettingsFile(path),
      (err: Error) => /不是合法 JSON/.test(err.message) && err.message.includes(path),
    )
  } finally {
    await cleanup()
  }
})

test('★★ 类型不对 ⇒ 抛，并点名是哪个键', async () => {
  const { path, cleanup } = await withFile(JSON.stringify({ dataDir: 42 }))
  try {
    assert.throws(
      () => readSettingsFile(path),
      (err: Error) => /设置文件格式不对/.test(err.message) && err.message.includes('dataDir'),
    )
  } finally {
    await cleanup()
  }
})

test('★ 不认识的键 ⇒ 只警告、不失败（拼错了要看得见，但不该拦住启动）', async () => {
  const { path, cleanup } = await withFile(JSON.stringify({ dataDirr: '/tmp/x', dataDir: '/tmp/data' }))
  const warnings: string[] = []
  try {
    const s = readSettingsFile(path, (m) => warnings.push(m))
    assert.equal(s.dataDir, '/tmp/data', '认识的键照常生效')
    assert.equal(warnings.length, 1, '一个不认识的键 ⇒ 一条警告')
    assert.match(warnings[0]!, /dataDirr/)
    // 警告里要列清楚能写哪些键，否则使用者只能翻源码
    for (const key of SETTINGS_KEYS) assert.ok(warnings[0]!.includes(key), `警告里缺 ${key}`)
  } finally {
    await cleanup()
  }
})

test('★ 顶层不是对象 ⇒ 抛（数组 / null / 标量都不算设置）', async () => {
  for (const bad of ['[]', 'null', '42', '"x"']) {
    const { path, cleanup } = await withFile(bad)
    try {
      assert.throws(() => readSettingsFile(path), /顶层必须是一个对象/)
    } finally {
      cleanup()
    }
  }
})
