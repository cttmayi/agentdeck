/**
 * **频道（profile）**（D540）：一处推出全部落点 + 数据目录的频道校验。
 *
 * 为什么钉这几条：
 *   · `default` 的路径**必须逐字保持**（使用者选了"开发版不自动切"，改默认会让现有数据
 *     看起来消失）；
 *   · `dev` 必须与 `default` **四样全不同**（数据/工作区/技能根/端口）——少一样就等于
 *     "看起来切开了，其实还在抢"（工作区跨进程不串行、技能根互相踩）；
 *   · 校验的三条轻重必须钉住：频道不符**自动派生时拒绝、显式 --data-dir 只警告**；
 *     库比当前新 ⇒ 警告（迁移不可逆）。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  CHANNEL_FILE,
  DEFAULT_PROFILE,
  checkChannel,
  isValidProfileName,
  profilePaths,
  profilePort,
  readChannel,
  writeChannel,
} from './profile.ts'

const HOME = resolve('/Users/someone')

describe('★★ D540：一个频道推出全部落点', () => {
  test('★ default 的落点与以前逐字相同（不惊动现有数据）', () => {
    const p = profilePaths(DEFAULT_PROFILE, HOME)
    assert.equal(p.dataDir, join(HOME, '.agentdeck', 'data'))
    assert.equal(p.workRoot, join(HOME, 'agentdeck-workspace'))
    assert.equal(p.skillsRoot, join(HOME, '.agentdeck', 'skills'))
    assert.equal(p.skillsMineRoot, join(HOME, '.agentdeck', 'skills-mine'))
    assert.equal(p.asrRoot, join(HOME, '.agentdeck', 'asr'))
    assert.equal(p.settingsPath, join(HOME, '.agentdeck', 'settings.json'))
    assert.equal(p.port, 4517)
  })

  test('★★ dev 与 default 四样全不同（少一样就等于没切开）', () => {
    const d = profilePaths(DEFAULT_PROFILE, HOME)
    const v = profilePaths('dev', HOME)
    assert.notEqual(v.dataDir, d.dataDir)
    assert.notEqual(v.workRoot, d.workRoot, '工作区跨进程不串行，必须分开')
    assert.notEqual(v.skillsRoot, d.skillsRoot, '技能根会互相踩，必须分开')
    assert.notEqual(v.port, d.port, '端口一样就起不来')
    assert.equal(v.port, 4519, 'dev 固定 4519（与 remote 的 4518 不撞）')
  })


  test('★★ remote 是完整隔离的内置服务频道', () => {
    const r = profilePaths('remote', HOME)
    assert.equal(r.port, 4518)
    assert.equal(r.dataDir, join(HOME, '.agentdeck', 'remote', 'data'))
    assert.equal(r.workRoot, join(HOME, 'agentdeck-workspace-remote'))
    assert.equal(r.skillsRoot, join(HOME, '.agentdeck', 'remote', 'skills'))
    assert.equal(r.skillsMineRoot, join(HOME, '.agentdeck', 'remote', 'skills-mine'))
    assert.equal(r.asrRoot, join(HOME, '.agentdeck', 'remote', 'asr'))
    assert.equal(r.settingsPath, join(HOME, '.agentdeck', 'remote', 'settings.json'))
  })

  test('★ 工作区不藏进点目录（使用者要 cd 进去）', () => {
    const v = profilePaths('dev', HOME)
    assert.equal(v.workRoot, join(HOME, 'agentdeck-workspace-dev'))
    assert.equal(v.dataDir, join(HOME, '.agentdeck', 'dev', 'data'))
  })

  test('★ 自造频道：端口稳定（同一名字永远同一个端口）、落在 4520..4619', () => {
    for (const name of ['beta', 'zhen', 'my-branch-1']) {
      const a = profilePort(name)
      assert.equal(profilePort(name), a, '同一名字两次调用必须一样')
      assert.ok(a >= 4520 && a < 4620, `${name} 的端口 ${a} 越界`)
    }
  })

  test('★ 频道名合法性（它要进目录名）', () => {
    for (const ok of ['default', 'dev', 'beta-2', 'a_b']) assert.equal(isValidProfileName(ok), true)
    for (const bad of ['', 'Dev', '../x', 'a/b', 'x'.repeat(33)]) {
      assert.equal(isValidProfileName(bad), false, `${JSON.stringify(bad)} 应当不合法`)
    }
  })
})

describe('★★ D540：数据目录的频道校验', () => {
  const base = { profile: 'dev', version: '0.8.0' }

  test('没有标记（老数据目录）⇒ 放行（随后会补写）', () => {
    assert.equal(checkChannel({ ...base, record: null, explicitDataDir: false }).kind, 'ok')
  })

  test('同频道同版本 ⇒ 放行', () => {
    const v = checkChannel({
      ...base,
      record: { profile: 'dev', version: '0.8.0', createdAt: 1 },
      explicitDataDir: false,
    })
    assert.equal(v.kind, 'ok')
  })

  test('★★ 频道不符：自动派生 ⇒ 拒绝；显式 --data-dir ⇒ 只警告', () => {
    const record = { profile: 'default', version: '0.8.0', createdAt: 1 }
    const auto = checkChannel({ ...base, record, explicitDataDir: false })
    assert.equal(auto.kind, 'refuse')
    // 拒绝时要把**两个频道名**都说出来（"我能照做什么"靠它）
    assert.ok(
      auto.kind === 'refuse' && auto.message.includes('default') && auto.message.includes('dev'),
    )

    const explicit = checkChannel({ ...base, record, explicitDataDir: true })
    assert.equal(explicit.kind, 'warn')
  })

  test('★ 库比当前版本新 ⇒ 警告（迁移不可逆）', () => {
    const v = checkChannel({
      profile: 'dev',
      version: '0.7.0',
      record: { profile: 'dev', version: '0.9.0', createdAt: 1 },
      explicitDataDir: false,
    })
    assert.equal(v.kind, 'warn')
    assert.ok(v.kind === 'warn' && v.message.includes('迁移不可逆'))
  })

  test('★ 库比当前版本旧 ⇒ 放行（升级方向是正常的）', () => {
    const v = checkChannel({
      profile: 'dev',
      version: '0.9.0',
      record: { profile: 'dev', version: '0.7.0', createdAt: 1 },
      explicitDataDir: false,
    })
    assert.equal(v.kind, 'ok')
  })
})

describe('★ D540：channel.json 的读写', () => {
  test('★★ 第一次写记下 profile/version/createdAt；再写只更新 version', async () => {
    const dir = await makeTempDir('profile-channel')
    assert.equal(readChannel(dir), null, '空目录里没有标记')
    writeChannel(dir, 'dev', '0.8.0', 1000)
    const first = readChannel(dir)
    assert.deepEqual(first, { profile: 'dev', version: '0.8.0', createdAt: 1000 })

    // 再启动一次（同一目录、同一频道、换了版本）：createdAt 不该被覆盖
    writeChannel(dir, 'dev', '0.9.0', 2000)
    const second = readChannel(dir)
    assert.equal(second?.version, '0.9.0')
    assert.equal(second?.createdAt, 1000, 'createdAt 是"这份目录何时建的"，不是"最后一次启动"')
    await cleanup(dir)
  })

  test('★ 坏文件 / 缺字段 ⇒ 当作"没有标记"（不许把 daemon 卡在启动失败里）', async () => {
    const dir = await makeTempDir('profile-channel-bad')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, CHANNEL_FILE), '{ 坏 JSON', 'utf8')
    assert.equal(readChannel(dir), null)
    await writeFile(join(dir, CHANNEL_FILE), JSON.stringify({ version: '0.8.0' }), 'utf8')
    assert.equal(readChannel(dir), null, '缺 profile 也不算标记')
    await writeFile(join(dir, CHANNEL_FILE), JSON.stringify({ profile: 'dev' }), 'utf8')
    const rec = readChannel(dir)
    assert.equal(rec?.profile, 'dev')
    assert.equal(rec?.version, '', '缺 version 记成空串（不猜一个版本去比大小）')
    await cleanup(dir)
  })

  test('★ 写出来的就是给人看的 JSON（字段名要能一眼对上）', async () => {
    const dir = await makeTempDir('profile-channel-write')
    writeChannel(dir, 'dev', '0.8.0', 5)
    const raw = await readFile(join(dir, CHANNEL_FILE), 'utf8')
    assert.ok(raw.includes('"profile": "dev"'))
    assert.ok(raw.includes('"version": "0.8.0"'))
    assert.ok(raw.includes('"createdAt": 5'))
    await cleanup(dir)
  })
})
