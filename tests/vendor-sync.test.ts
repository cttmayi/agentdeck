/**
 * **vendored 的第三方技能：pin 得住、来源可核、字节没被改过**（D278）。
 *
 * 这一组判据守的是"vendor"这件事本身的三条纪律：
 *   ① `tools/vendor/pins.json` 里每一项都在 `catalog/vendor/` 下有对应目录
 *      （否则"同步过"只是嘴上说）；
 *   ② 目录里有 `UPSTREAM.md`，写着**上游 url / commit sha / 许可**——来源可核
 *      （有人把它改成"我们原创的"这条就红）；
 *   ③ **内容指纹**与 `UPSTREAM.md` 里记的一致——字节被顺手改过、或同步漏了文件，
 *      这一条立刻红（比"看一眼 git diff"可靠）。
 *
 * ⚠️ 这里**不联网**：只读仓库里的东西。要更新 pin 就 `pnpm run sync:vendor`。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VENDORED_DRAFT_SKILLS, vendorSkillDir } from '../apps/daemon/src/vendor-skills.ts'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PINS = join(ROOT, 'tools/vendor/pins.json')
const VENDOR = join(ROOT, 'apps/daemon/catalog/vendor')

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)))
    else if (entry.isFile()) out.push(join(full).slice(base.length + 1).split('\\').join('/'))
  }
  return out.sort()
}

async function digestOf(dir: string): Promise<string> {
  const hash = createHash('sha256')
  // 与 sync 脚本同一口径：只算上游内容，`UPSTREAM.md` 是我们自己写的清单。
  for (const rel of (await listFiles(dir)).filter((r) => r !== 'UPSTREAM.md')) {
    hash.update(rel)
    hash.update('\0')
    hash.update(await readFile(join(dir, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

interface Pin {
  name: string
  repo: string
  ref: string
  subdir: string
  license: string
  skip: string[]
}

describe('vendor：pin 得住、来源可核、字节没被改', () => {
  test('★★★ pins.json 的每一项都在 catalog/vendor 下有目录，带 UPSTREAM.md（url / sha / 许可）与 LICENSE', async () => {
    const pins = JSON.parse(await readFile(PINS, 'utf8')) as { items: Pin[] }
    assert.ok(pins.items.length >= 2, '至少要有内置智能体要用的那两份')
    for (const pin of pins.items) {
      const dir = join(VENDOR, pin.name)
      const upstream = await readFile(join(dir, 'UPSTREAM.md'), 'utf8')
      assert.ok(upstream.includes(pin.repo), `${pin.name}：UPSTREAM.md 要写上上游 url`)
      assert.match(upstream, /commit\*\*：`[0-9a-f]{40}`/, `${pin.name}：要写 40 位 commit sha`)
      assert.ok(upstream.includes(pin.license), `${pin.name}：要写清许可（${pin.license}）`)
      const files = await readdir(dir)
      assert.ok(
        files.some((n) => /^LICEN[SC]E/i.test(n)),
        `${pin.name}：许可原文必须跟着 vendor 进来（不能"我们说是 MIT"就算）`,
      )
      assert.ok(files.includes('SKILL.md'), `${pin.name}：技能得有 SKILL.md`)
      assert.ok(!files.includes('.git'), `${pin.name}：不许把 .git 带进来`)
    }
  })

  test('★★★ 内容指纹与 UPSTREAM.md 记的一致（字节被改过 / 同步漏文件 ⇒ 红）', async () => {
    const pins = JSON.parse(await readFile(PINS, 'utf8')) as { items: Pin[] }
    for (const pin of pins.items) {
      const dir = join(VENDOR, pin.name)
      const upstream = await readFile(join(dir, 'UPSTREAM.md'), 'utf8')
      const recorded = /内容指纹（sha256）\*\*：`([0-9a-f]{64})`/.exec(upstream)?.[1]
      assert.ok(recorded, `${pin.name}：UPSTREAM.md 里要记内容指纹`)
      assert.equal(await digestOf(dir), recorded, `${pin.name}：vendor 的字节与登记的不一致`)
    }
  })

  test('★ 服务端认的那几份与 pins.json 的 name 一一对应（名字漂了就是两套事实）', async () => {
    const pins = JSON.parse(await readFile(PINS, 'utf8')) as { items: Pin[] }
    const pinNames = pins.items.map((p) => p.name).sort()
    const codeNames = VENDORED_DRAFT_SKILLS.map((s) => s.name).sort()
    assert.deepEqual(codeNames, pinNames)
    for (const name of codeNames) {
      assert.ok(vendorSkillDir(name)?.endsWith(name), `${name}：目录要能解析出来`)
    }
  })
})
