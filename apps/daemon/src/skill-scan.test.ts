/**
 * **扫描工作目录里的技能**（D492）与"按扫描结果入库"两件事的判据。
 *
 * 这一族要钉的都不是"能不能跑"，而是三条**形状**：
 *   ① 扫描的判据只有"目录里有 `SKILL.md`"，且**命中即根**（不再往里钻）；
 *   ② 三条上限撞上时**如实带回**（不许静默截断——那样使用者会以为"就这几个技能"）；
 *   ③ 扫描入的库名取 **frontmatter 的 name**（目录名叫什么都行），
 *      且 `evals/`、`benchmark/` **不入库**。
 *
 * ⚠️ `draft`（`skills-draft/`）那条路的行为**一个字没动**：它取目录名当库名、
 *    有它自己那三条 error/warn——`skill-adopt.test.ts` 里的既有判据仍在替它把关。
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { SKILL_SCAN_LIMITS, scanSkillDirs } from './skill-scan.ts'
import { readSkillCandidateAtPath, scanSkillCandidates } from './skill-candidate.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/** 在 `<root>/<rel>/SKILL.md` 放一份最小可用的技能（名字由 frontmatter 给）。 */
async function putSkill(root: string, rel: string, name = 'demo-skill'): Promise<void> {
  const dir = join(root, rel)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: 演示用技能\n---\n\n# ${name}\n\n正文。\n`,
    'utf8',
  )
}

describe('★★ D492：扫描判据是形状，不是路径', () => {
  test('任意位置、任意目录名都能被扫到（不含固定落点约定）', async () => {
    const root = await makeTempDir('skill-scan-shape')
    try {
      await putSkill(root, 'build/weekly-digest', 'weekly-digest')
      await putSkill(root, 'Notes With Spaces/third', 'third')
      const { paths } = await scanSkillDirs(root)
      assert.deepEqual(paths, ['Notes With Spaces/third', 'build/weekly-digest'])
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 一个 SKILL.md = 一个技能的根：命中之后**不再**往里钻', async () => {
    const root = await makeTempDir('skill-scan-nest')
    try {
      await putSkill(root, 'outer', 'outer-skill')
      // 里层也放一个：如果不"命中即根"，它会被当成第二个技能
      await putSkill(root, 'outer/references/inner', 'inner-skill')
      const { paths } = await scanSkillDirs(root)
      assert.deepEqual(paths, ['outer'], '里层那个属于外层技能，不该单独出现')
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 跳过 `skills-draft/` 与 `material/`（使用者点名；前者是另一条路的地盘）', async () => {
    const root = await makeTempDir('skill-scan-owned')
    try {
      // `skills-draft/` 里那份由**自动**候选那条路列（库名取目录名）；扫描再列一遍会让
      // 同一份技能出现两次、而且两张卡上的名字还不一样（一条取目录名、一条取 frontmatter）
      await putSkill(root, 'skills-draft/other-one', 'other-one')
      // `material/` 是材料区（随包资料/素材），扫它只会把一堆参考资料当候选刷出来
      await putSkill(root, 'material/reference-pack', 'reference-pack')
      await putSkill(root, 'real', 'real-skill')
      const { paths } = await scanSkillDirs(root)
      assert.deepEqual(paths, ['real'], '这两类目录要整棵跳过')
    } finally {
      await cleanup(root)
    }
  })

  test('跳过 node_modules / attachments 与隐藏目录（那些不是技能）', async () => {
    const root = await makeTempDir('skill-scan-skip')
    try {
      await putSkill(root, 'node_modules/pkg/skill', 'nope-1')
      await putSkill(root, 'attachments/skill', 'nope-2')
      await putSkill(root, '.hidden/skill', 'nope-3')
      await putSkill(root, 'real', 'real-skill')
      const { paths } = await scanSkillDirs(root)
      assert.deepEqual(paths, ['real'])
    } finally {
      await cleanup(root)
    }
  })

  test('★ 深度到上限就停，并**如实带回** `hitLimit: depth`', async () => {
    const root = await makeTempDir('skill-scan-depth')
    try {
      // 深度 5 的位置放一个技能（上限 4）⇒ 扫不到，且要说明为什么
      const deep = Array.from({ length: SKILL_SCAN_LIMITS.maxDepth + 1 }, (_, i) => `d${String(i)}`).join('/')
      await putSkill(root, deep, 'too-deep')
      const result = await scanSkillDirs(root)
      assert.deepEqual(result.paths, [])
      assert.equal(result.hitLimit, 'depth', '撞上限必须说出来——静默截断会让人以为"就这些技能"')
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 一条深分支**不该**把整次扫描停掉（真实仓库里到处是深目录）', async () => {
    const root = await makeTempDir('skill-scan-deep-branch')
    try {
      /*
       * ★★ D510（使用者："我扫描技能，怎么提示没有呢"）：他那棵树是
       * `pstack-repo/pstack/skills/<60 个>/SKILL.md`，旁边还有 `docs/guide/<x>/` 这种
       * 深分支。原来深分支一出现就把整次扫描停掉（实测 `dirs: 7, hitLimit: depth, paths: []`），
       * 技能在 `skills/` 里一个都没扫到。判据：深分支存在时，别处的技能**仍然**要扫到；
       * `hitLimit` 照样如实说 `depth`（"没看完"这件事还是成立的）。
       */
      await putSkill(root, 'deep/a/b/c/d/e/f', 'too-deep') // 只该剪这一枝
      await putSkill(root, 'pkg/skills/one', 'still-found')
      const result = await scanSkillDirs(root)
      assert.deepEqual(result.paths, ['pkg/skills/one'], '深分支之外的技能必须照旧扫到')
      assert.equal(result.hitLimit, 'depth', '剪过枝就要说，否则使用者以为"就这些"')
    } finally {
      await cleanup(root)
    }
  })

  test('★ 命中数到上限也如实带回 `hitLimit: hits`', async () => {
    const root = await makeTempDir('skill-scan-hits')
    try {
      const n = SKILL_SCAN_LIMITS.maxHits + 1
      for (let i = 0; i < n; i += 1) await putSkill(root, `s${String(i)}`, `skill-${String(i)}`)
      const result = await scanSkillDirs(root)
      assert.equal(result.hitLimit, 'hits')
      assert.equal(result.paths.length, SKILL_SCAN_LIMITS.maxHits)
    } finally {
      await cleanup(root)
    }
  })
})

describe('★★ D492：扫描入的候选——库名取 frontmatter，不看目录名', () => {
  test('★★ 目录名叫什么都行，库名是 frontmatter 的 name', async () => {
    const root = await makeTempDir('skill-scan-name')
    try {
      await putSkill(root, 'Build with spaces/Anything', 'weekly-digest')
      const candidate = await readSkillCandidateAtPath(root, 'Build with spaces/Anything')
      assert.equal(candidate.name, 'weekly-digest', '库名必须来自 frontmatter（D492）')
      const errors = candidate.problems.filter((p) => p.level === 'error')
      assert.deepEqual(errors.map((p) => p.message), [], '目录名带空格/大写**不该**再算错')
    } finally {
      await cleanup(root)
    }
  })

  test('★ 缺 frontmatter name ⇒ error（没有名字就没法入库）', async () => {
    const root = await makeTempDir('skill-scan-noname')
    try {
      const dir = join(root, 'somewhere')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), '---\ndescription: 没有 name\n---\n\n正文。\n', 'utf8')
      const candidate = await readSkillCandidateAtPath(root, 'somewhere')
      assert.ok(
        candidate.problems.some((p) => p.level === 'error' && p.message.includes('frontmatter 没写 name')),
        '扫描这条路以 frontmatter 为名字来源，缺了它就是 error',
      )
    } finally {
      await cleanup(root)
    }
  })

  test('★★ `evals/`、`benchmark/` 不读、不入库，但要列出来', async () => {
    const root = await makeTempDir('skill-scan-evals')
    try {
      await putSkill(root, 'with-evals', 'with-evals')
      await mkdir(join(root, 'with-evals', 'evals'), { recursive: true })
      await writeFile(join(root, 'with-evals', 'evals', 'evals.json'), '{"cases":[]}', 'utf8')
      await mkdir(join(root, 'with-evals', 'scripts'), { recursive: true })
      await writeFile(join(root, 'with-evals', 'scripts', 'run.sh'), 'echo hi\n', 'utf8')
      const candidate = await readSkillCandidateAtPath(root, 'with-evals')
      assert.deepEqual(candidate.files, ['scripts/run.sh'], '只有真支持文件进 files')
      assert.deepEqual(candidate.excluded, ['evals'], 'evals 整棵要**列出来**（说清没入库）')
    } finally {
      await cleanup(root)
    }
  })
})

describe('★★ 扫描时候选就带机械定检结果', () => {
  test('坏候选不牵连其他候选，结果顺序稳定', async () => {
    const root = await makeTempDir('skill-scan-exec')
    try {
      await putSkill(root, 'a-good', 'good-skill')
      await putSkill(root, 'z-bad', 'bad-skill')
      await writeFile(
        join(root, 'z-bad', 'SKILL.md'),
        '---\nname: bad-skill\ndescription: 缺文件\n---\n\n执行 `scripts/missing.sh`。\n',
        'utf8',
      )
      const result = await scanSkillCandidates(root, { scratchDir: join(root, 'scratch') })
      assert.deepEqual(
        result.candidates.map((candidate) => candidate.path),
        ['a-good', 'z-bad'],
        '并发检查后仍按扫描顺序返回',
      )
      assert.deepEqual(result.candidates[0]!.execFailures, [], '好候选不受坏候选影响')
      assert.ok(
        result.candidates[1]!.execFailures.some(
          (item) => item.kind === 'referenced_file' && item.target === 'scripts/missing.sh',
        ),
        '坏候选在扫描时就带回机械定检失败',
      )
    } finally {
      await cleanup(root)
    }
  })
})

/**
 * ★★ D492（使用者："下面这个看着不舒服，直接过滤掉 `__pycache__` 目录吧"）：
 * 构建/缓存产物**静默跳过**，连"没带上"都不列。
 *
 * 真实场景：一份带 Python 脚本的技能把 `scripts/__pycache__/*.pyc` 与
 * `manim/__pycache__` 全列成了警告——七条全是废话，而真该看的（"引用的文件不存在"）
 * 被埋在里面。卡片上那一段是给人读的，**噪音就是一种缺陷**。
 */
describe('★★ D492：构建产物静默跳过（不列成"没带上"）', () => {
  test('`__pycache__` 既不进 files 也不进 problems', async () => {
    const root = await makeTempDir('skill-scan-pycache')
    try {
      await putSkill(root, 'with-pycache', 'with-pycache')
      await mkdir(join(root, 'with-pycache', 'scripts', '__pycache__'), { recursive: true })
      await writeFile(join(root, 'with-pycache', 'scripts', '__pycache__', 'x.cpython-312.pyc'), 'bin', 'utf8')
      await writeFile(join(root, 'with-pycache', 'scripts', 'run.py'), 'print(1)\n', 'utf8')
      const candidate = await readSkillCandidateAtPath(root, 'with-pycache')
      assert.deepEqual(candidate.files, ['scripts/run.py'], '真脚本要留着')
      assert.deepEqual(
        candidate.problems.filter((p) => p.message.includes('__pycache__')),
        [],
        '★ 不许把 __pycache__ 列成"没带上"——那是工具垃圾，不是给人看的信息',
      )
    } finally {
      await cleanup(root)
    }
  })

  test('`node_modules` 同样静默跳过（真有人放进去，读它会走穿整棵树）', async () => {
    const root = await makeTempDir('skill-scan-nm')
    try {
      await putSkill(root, 'with-nm', 'with-nm')
      await mkdir(join(root, 'with-nm', 'node_modules', 'dep'), { recursive: true })
      await writeFile(join(root, 'with-nm', 'node_modules', 'dep', 'index.js'), 'x\n', 'utf8')
      const candidate = await readSkillCandidateAtPath(root, 'with-nm')
      assert.deepEqual(candidate.files, [])
      assert.deepEqual(
        candidate.problems.filter((p) => p.message.includes('node_modules')),
        [],
        '静默跳过：不列、不报',
      )
    } finally {
      await cleanup(root)
    }
  })
})
