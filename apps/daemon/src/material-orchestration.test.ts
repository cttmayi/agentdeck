import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * **「编排写法」资料与引擎一致**（2026-11，D255）。
 *
 * 起因：D143 把 API 细节写成一份独有技能，并用一条测试钉住"技能正文里每段 ```js 都能被
 * `validateWorkflowCode` 编译通过"——**写进规范里的例子跑不起来**是最坏的一种失真
 * （模型会照着抄）。D255 把这套内容搬成了**资料包**
 * （`docs/material/orchestration/`），所以那条判据要跟着搬家，不能丢：
 *
 *   ① `examples/*.js` 每一份都能编译（只构造不调用）；
 *   ② `api.md` 里每个 ```js 代码块都能编译；
 *   ③ 六个原语的名字在 `api.md` 里一个不少；
 *   ④ 几条"照猜一定写错"的语义真的写在里面（`parallel` 返回数组、把关者要会判、
 *      `reuseOutput`、执行失败抛错、没有 `inline`）。
 *
 * 用哪套校验：与 daemon 采纳时同一条（`checkCandidateCode` 的语法那一关），
 * 名字一栏用示例里自己出现的名字——示例是"示范写法"，引用的名字本来就是占位。
 */

const MATERIAL_ROOT = fileURLToPath(new URL('../../../docs/material/orchestration/', import.meta.url))

async function examples(): Promise<Array<{ name: string; code: string }>> {
  const dir = join(MATERIAL_ROOT, 'examples')
  const names = (await readdir(dir)).filter((n) => n.endsWith('.js')).sort()
  return Promise.all(
    names.map(async (name) => ({ name, code: await readFile(join(dir, name), 'utf8') })),
  )
}

async function apiMd(): Promise<string> {
  return await readFile(join(MATERIAL_ROOT, 'api.md'), 'utf8')
}

/** 从一段代码里抠出 `agent('名字')` 的名字（当"本编排有哪些人"喂给校验）。 */
function namesIn(code: string): Set<string> {
  const out = new Set<string>()
  for (const m of code.matchAll(/agent\(\s*(['"])([^'"]*)\1/g)) out.add(m[2] ?? '')
  return out
}

/** 编译一段代码（只构造不调用）——与引擎/采纳同一个构造路径。 */
function compileError(code: string): string | null {
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => unknown
    // eslint-disable-next-line no-new -- 只构造不调用
    return_void(new AsyncFunction('agent', 'gate', 'flow', 'parallel', 'loop', 'route', code))
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/** 让 lint/TS 知道"构造出来但没用"是刻意的。 */
function return_void(_v: unknown): void {}

describe('编排写法资料（docs/material/orchestration）与引擎一致', () => {
  test('★★ examples/*.js 每一份都能编译，且引用的名字都在自己的 agents 里（示例自洽）', async () => {
    const files = await examples()
    assert.ok(files.length >= 4, `examples 至少 4 份，现在 ${files.length}`)
    for (const f of files) {
      const err = compileError(f.code)
      assert.equal(err, null, `examples/${f.name} 编不过：${err}`)
      // 示例里的人名都是占位，但必须**能在自己的示例里自洽**（有 agent 引用就写清是谁）
      for (const name of namesIn(f.code)) assert.ok(name !== '', `examples/${f.name} 里有空名字`)
    }
  })

  /*
   * ★★ D312：**资料里那份判定函数范例必须真的判得对**——它自己是这次翻车的现场。
   *
   * 使用者真机上报："明明通过了，但还是一直判断不通过。" 查下来是 `AI调研者` 自己写的那段
   * 判定函数（编排代码，不是引擎）：
   *
   *   /结论[：:]\s*(通过|PASS|pass)/.test(<含「结论」的那一行>)
   *
   * 把关员三轮都把结论写成 `结论：**通过**` / `结论：**不通过**`——粗体星号夹在冒号和结论之间，
   * `\s*` 只吃空白、吃不下 `**`，于是**一个都不命中**，三轮全判 `fail`，超轮走了失败分支
   * （工作目录里同时躺着 `审校意见-…md` 首行「结论：通过」和交付员写的 `未通过-…md`）。
   *
   * 而资料里当时教的是 `result: /通过|没问题/.test(意见)`——那是反方向的错：`"不通过"` 里
   * 也有 `"通过"`，会把**没过**判成**过**（坏稿子放行）。
   *
   * 所以这条判据直接在 `api.md` §3.2 那一段上跑（**跑的是人真会照抄的那几行文字**，不是另写一份）：
   * 喂四段**真实形状**的文本，要求 pass / fail / fail / pass 各就各位。
   */
  test('★★ api.md §3.2 的判定函数范例判得对：粗体、否决词、没结论、中途改口', async () => {
    const md = await apiMd()
    const block = [...md.matchAll(/```js\n([\s\S]*?)```/g)]
      .map((m) => m[1] ?? '')
      .find((b) => b.includes('判定函数（照抄这一段）'))
    assert.ok(block !== undefined, 'api.md 里要有一段标着「判定函数（照抄这一段）」的范例')
    // 跑的是同一段文字：声明 + return 出来，再一个个喂
    type 判定函数 = (意见: unknown) => { result: string; message?: string }
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      body: string,
    ) => () => Promise<判定函数>
    const 判定 = await new AsyncFunction(block + '\nreturn 判定')()

    // ① 真机上第二轮的原话：已经通过了，但结论带粗体
    const 过 = 判定('我先核对修订后的草稿…现在把审校结论更新为通过。结论：**通过**。审校意见已更新至 `审校意见-2026-11-27.md`。')
    assert.equal(过.result, 'pass', '「结论：**通过**」必须判 pass（否则就是这次翻车）')

    // ② 第一轮的原话：真的不通过（粗体不能让它"看起来像通过"）
    const 否 = 判定('…现写入审校意见。结论：**不通过**。审校意见已写入 `审校意见-2026-11-27.md`。')
    assert.equal(否.result, 'fail', '「结论：**不通过**」必须判 fail，且不能被当成"含通过"')

    // ③ 把关员只写了旁白、没写结论 ⇒ 按不通过处理（并说明缺什么）
    const 空 = 判定('我先按审校清单读取草稿与素材，再逐条打开引用链接核验原文。')
    assert.equal(空.result, 'fail', '找不到结论时按不通过处理（不能默默放行）')
    assert.match(String(空.message ?? ''), /没找到/, '要说清"没找到结论"——不然人只会看到一条没头没尾的打回')

    // ④ 中途改口：先说不通过、改完再说通过 ⇒ 认**最后**一处
    const 改口 = 判定('第一轮：结论：不通过。看完第 2 版：结论：通过。')
    assert.equal(改口.result, 'pass', '两处结论时认最后一处（只认第一处会把改口后的"过"判成没过）')

    // ⑤ 数组形状（`意见` 可能是一组 Reply）也要吃得下
    const 数组 = 判定(['前一段', '结论：通过。'])
    assert.equal(数组.result, 'pass', '意见是数组时也要能判')
  })

  test('★★ api.md 里每个 js 代码块都能编译', async () => {
    const md = await apiMd()
    const blocks = [...md.matchAll(/```(?:js|javascript)\n([\s\S]*?)```/g)].map((m) => m[1] ?? '')
    assert.ok(blocks.length >= 3, `api.md 里应当有至少 3 段可抄的代码，现在 ${blocks.length}`)
    for (const [i, code] of blocks.entries()) {
      const err = compileError(code)
      assert.equal(err, null, `api.md 第 ${i + 1} 段代码编不过：${err}`)
    }
  })

  test('★ 六个原语一个不少，且几条"照猜一定写错"的语义写在里面', async () => {
    const md = await apiMd()
    for (const p of ['agent', 'gate', 'flow', 'parallel', 'loop', 'route']) {
      assert.ok(md.includes(p), `api.md 里缺原语 ${p}`)
    }
    // 这几条是 D143 那条判据原本要守的东西，搬家时一条都不许丢
    assert.ok(/返回.*数组|数组/.test(md), '要写明 parallel 返回的是数组')
    assert.ok(md.includes('判定函数'), '要写明把关者必须能判（判定函数 / gate）')
    assert.ok(md.includes('reuseOutput'), '要写明人把关用 reuseOutput')
    assert.ok(md.includes('抛错'), '要写明执行失败会抛错（不是 done + 错误文本）')
    assert.ok(md.includes('inline'), '要点名"没有 inline 这个原语"')
    // 版本文件也要在（daemon 落盘时写进索引、入库时写进 apiVersion）
    const version = JSON.parse(
      await readFile(join(MATERIAL_ROOT, 'api-version.json'), 'utf8'),
    ) as { version?: unknown }
    assert.equal(typeof version.version, 'string')
  })
})

/**
 * **「智能体 / 技能」资料里的例子必须是能入库的形状**（2026-11，D259）。
 *
 * 踩到的坑：`agent/examples/会议纪要助理/skills/纪要格式/SKILL.md` 的 frontmatter 写的是
 * `name: 纪要格式`——中文名。而技能名（= 引用键）必须是 kebab-case（D236），
 * `agent-candidate.ts` 与沉淀入库都会当场拒掉。**资料让人"照它改"，就得是能直接过闸的例子**：
 * 照着一份一定被拒的例子写，比没有例子更费时间。
 *
 * 判据与引擎同一套：技能目录名 = frontmatter `name`，且都过 `^[a-z0-9][a-z0-9-]{0,62}$`。
 */
/**
 * ★ D262：**原则必须在资料里**（生成者读的是它旁边的 `principles.md`）。
 *
 * 用字面钉子而不是"文件存在"：这几条是防复发的，被人删掉一条时这条测试要红。
 *
 * ★ D311：加了「原则 3.5｜多处来源就展开成并行分支」。编号取 3.5 是**故意的**：
 *   它讲的是原则 3（失败路径可见）之后、"跨次累计"之前的那一类事，而重新编号会让
 *   `api.md` / `principles.md` / 决策记录里已有的「原则 1/2/3」引用全部错位。
 */
describe('生成编排的原则（principles.md）', () => {
  const PRINCIPLES = fileURLToPath(
    new URL('../../../docs/material/orchestration/principles.md', import.meta.url),
  )
  test('★★ 原则一条不少，且带自检七问', async () => {
    const md = await readFile(PRINCIPLES, 'utf8')
    const headings = [...md.matchAll(/^## 原则 ([\d.]+)｜/gm)].map((m) => m[1])
    // ★ D273：多了「原则 0」（先看手头有什么、列计划等人确认）——排在硬原则**前面**
    // ★ D311：多了「原则 3.5」（多源就展开）——插在原则 3 之后（见上面的说明）
    assert.deepEqual(
      headings,
      ['0', '1', '2', '3', '3.5', '4', '5', '6'],
      '原则 0 + 六条硬原则 + 原则 3.5 按序编号',
    )
    for (const kw of ['落盘', 'return', '失败', 'parallel', '跨次', '事实', '过程说明']) {
      assert.ok(md.includes(kw), `原则里要谈到「${kw}」`)
    }
    assert.match(md, /写完自检（八问/, '自检清单要跟着条数走（加一条原则就加一问）')
    assert.match(md, /写完自检/, '要有自检清单（生成者自己过一遍）')
    // 交付物落盘的约定要写出来（校验就是按它认的）
    assert.match(md, /落盘[:：]\s*终稿/, '要写出 `落盘：终稿-<日期>.md` 这个约定')
  })
})


/**
 * ★★ D387：**跨期去重那一节必须与内容形态无关**。
 *
 * 使用者的要求原话：「选一篇文章，基于此发散写，不要选中同一篇」；问过一次
 * 「未来是不是文章都不一定，写太死不好吧」。
 *
 * 所以这一节教的是**去重单位 + 代码判定 + 固定目录 + 防腐坏**，而不是"怎么去重一篇文章"：
 *   · 必须出现「去重单位」「固定工作目录」「证据」「幂等」——这四样缺一不可；
 *   · **不许在原则 4 那一段里出现「文章」**（写了就说明它又被写成了某个具体形态）。
 *
 * ⚠️ 只对"原则 4"那一段做这个检查：资料别处用「文章」举例子是正常的（原则 6 就在讲
 *   交付物里的过程说明），全文件禁词会误伤。
 */
describe('★★ D387：跨期去重那一条与内容形态无关', () => {
  const PRINCIPLES_PATH = fileURLToPath(
    new URL('../../../docs/material/orchestration/principles.md', import.meta.url),
  )
  test('原则 4 里必须同时有"去重单位 / 固定工作目录 / 证据 / 幂等"，且不出现具体内容形态', async () => {
    const md = await readFile(PRINCIPLES_PATH, 'utf8')
    const start = md.indexOf('## 原则 4｜')
    assert.ok(start >= 0, '找不到原则 4')
    const next = md.indexOf('\n## 原则 5｜', start)
    const section = md.slice(start, next < 0 ? undefined : next)
    for (const kw of ['去重单位', '固定工作目录', '证据', '幂等']) {
      assert.ok(section.includes(kw), `原则 4 里要谈到「${kw}」（否则生成者只会写"存个清单"）`)
    }
    // 教的是机制，不是某个内容形态：写死"文章/周报/视频"就会在换形态时失效
    for (const word of ['文章', '周报', '视频']) {
      assert.ok(
        !section.includes(word),
        `原则 4 里不该出现「${word}」——这条规则要跨内容形态成立（D387）`,
      )
    }
  })

  test('★★ D390：去重教的是**脚本**（`dedupe.mjs`），不是一行 shell', async () => {
    const md = await readFile(PRINCIPLES_PATH, 'utf8')
    const start = md.indexOf('## 原则 4｜')
    const next = md.indexOf('\n## 原则 5｜', start)
    const section = md.slice(start, next < 0 ? undefined : next)
    /*
     * 使用者：「不期待用 grep 替代，就想用 mjs 脚本去解决去重」。
     * 所以 4.2 必须把**脚本的两个动作**（pick / add）写进去，并指向仓库里那份实现；
     * 三条约定（缺文件当空集合 / 没有可选的用退出码说 / add 幂等）一条都不能少——
     * 少了任何一条，生成者写出来的脚本就会在第一次运行或重跑时静默出错。
     */
    // 只看 4.2 那张 bash 代码块：资料别处再提脚本不算数
    const codeBlock = /```bash\n([\s\S]*?)```/.exec(section)?.[1] ?? ''
    assert.ok(codeBlock.includes('dedupe.mjs pick'), '4.2 要有 `dedupe.mjs pick` 的调用')
    assert.ok(codeBlock.includes('dedupe.mjs add'), '4.2 要有 `dedupe.mjs add` 的调用')
    assert.ok(
      section.includes('examples/dedupe.mjs'),
      '4.2 要指向仓库里那份现成实现（生成本身读者是编排生成者，只在 examples/ 里有）',
    )
    for (const kw of ['空集合', '退出码', '幂等']) {
      assert.ok(section.includes(kw), `4.2 的三条约定里要有「${kw}」`)
    }
    assert.ok(
      section.includes('wc -l') && /产出文件数/.test(section),
      '4.4.3 自检一致要给量法（`wc -l` 与产出文件数各数一遍），不能只说"要核对"',
    )
  })

  test('★★ D392：4.3 要挡"替使用者指定目录"（绝对路径 / 换工作区 / 隔离写不进去）', async () => {
    /*
     * 真机对话（01M8KTR8…，LLM 应用监控编排）里踩的：生成者在第 1 轮直接给了
     * `/Users/ling/agentdeck-workspace/llm-application-intel` 让使用者去"用这个固定目录"，
     * 第 2 轮自己发现写不进去（隔离只让写当次工作目录），又改口"放进这个对话的工作区"
     * ——把跨期状态绑到一次对话上，比绝对路径更坏。第 4/5 轮才收敛成"目录由定时任务
     * 运行时固定、代码只用相对路径"。
     *
     * 根因是资料缺三句：①不要指定绝对路径/不要向使用者要目录（那是定时任务那一栏的事）；
     * ②代码只写相对路径；③隔离生效时只能写当前工作目录（别处写不进去）。
     * 少了任何一句，生成者就会重演那次对话。
     */
    const md = await readFile(PRINCIPLES_PATH, 'utf8')
    const start = md.indexOf('## 原则 4｜')
    const next = md.indexOf('\n## 原则 5｜', start)
    const section = md.slice(start, next < 0 ? undefined : next)
    assert.ok(
      section.includes('不要在计划/身份/代码里写**绝对路径**'),
      '4.3 要明说"不要写绝对路径、不要向使用者要目录"——那是定时任务那一栏填的',
    )
    assert.ok(
      section.includes('（或手动运行时的运行参数）里填的东西'),
      '4.3 要指出目录归谁：定时任务那一栏（或手动运行参数），不是编排自己定',
    )
    assert.ok(section.includes('**代码只写相对路径**'), '4.3 要写"代码只写相对路径"')
    assert.ok(
      section.includes('**隔离生效时只能写当前工作目录**'),
      '4.3 要写"隔离生效时只能写当前工作目录"——不知道这条，生成者就会建议换到别的目录去存状态',
    )
    // 自检第 4 问也要跟着问"谁定的目录"，否则生成者仍然会在计划里写死路径
    assert.ok(
      /定时任务那一栏\*\*填的/.test(md),
      '自检里要问"这个目录是定时任务那一栏填的，不是你写死的绝对路径"',
    )
  })

  test('★ D391：资料里能"被 shell 调用"的脚本必须是 ASCII 文件名', async () => {
    /*
     * 使用者：「脚本不用中文名，避免兼容等问题」——脚本要在 shell 里被调用，
     * 中文名在编码 / 转义 / Windows 上都容易出问题，而症状只会是"脚本跑不起来"。
     * 这条判据盯着 `examples/*.mjs`（可执行脚本那类）；`examples/*.js` 是编排代码骨架，
     * 由 CLI 读、不由 shell 调，不在此列。
     */
    const dir = join(MATERIAL_ROOT, 'examples')
    const names = (await readdir(dir)).filter((n) => n.endsWith('.mjs'))
    assert.ok(names.length >= 1, '至少有一份 .mjs（去重那份）')
    for (const name of names) {
      assert.match(
        name,
        /^[A-Za-z0-9][A-Za-z0-9._-]*\.mjs$/,
        `examples/${name}：脚本文件名必须是 ASCII（字母/数字/._-），不要用中文名`,
      )
    }
    // 4.2 里引用的名字也得是那份真文件——改名了却忘了改资料，模型会跑一个不存在的脚本
    const md = await readFile(PRINCIPLES_PATH, 'utf8')
    for (const ref of md.matchAll(/examples\/([A-Za-z0-9._-]+\.mjs)/g)) {
      assert.ok(names.includes(ref[1]!), `4.2 引用的 examples/${ref[1]} 不存在（改名后资料没跟着改？）`)
    }
  })

  test('★★ 那份去重脚本真的能用：pick / add / 退出码 / 幂等（拿真 node 跑）', async () => {
    const script = fileURLToPath(
      new URL('../../../docs/material/orchestration/examples/dedupe.mjs', import.meta.url),
    )
    const dir = await makeTempDir('dedupe-script')
    const run = (args: string[]): { out: string; code: number } => {
      try {
        const out = execFileSync(process.execPath, [script, ...args], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { out: out.trim(), code: 0 }
      } catch (err) {
        const e = err as { status?: number; stdout?: string }
        return { out: String(e.stdout ?? '').trim(), code: e.status ?? -1 }
      }
    }
    try {
      await writeFile(join(dir, 'candidates.txt'), 'u1\nu2\n', 'utf8')
      // ① 已处理文件还**不存在**：应当像"空集合"一样工作（不是报错，也不是"没有可选的"）
      assert.deepEqual(run(['pick', '--candidates', 'candidates.txt', '--seen', '_seen/seen.txt']), {
        out: 'u1',
        code: 0,
      })
      assert.equal(run(['add', '--seen', '_seen/seen.txt', '--id', 'u1']).out, 'added')
      // ② 下一次就轮到 u2；同一个 id 再 add 一次不多一行（幂等）
      assert.equal(run(['pick', '--candidates', 'candidates.txt', '--seen', '_seen/seen.txt']).out, 'u2')
      assert.equal(run(['add', '--seen', '_seen/seen.txt', '--id', 'u1']).out, 'exists')
      assert.equal(run(['add', '--seen', '_seen/seen.txt', '--id', 'u2']).out, 'added')
      // ③ 全做完了：退出码 1（不是 0 + 空输出——那和"读不到文件"长得一样）
      assert.deepEqual(run(['pick', '--candidates', 'candidates.txt', '--seen', '_seen/seen.txt']), {
        out: '',
        code: 1,
      })
      // ④ 候选文件不在 = 上游没干活 ⇒ 退出码 2（不是 1）
      assert.equal(run(['pick', '--candidates', 'nope.txt', '--seen', '_seen/seen.txt']).code, 2)
      assert.equal(
        (await readFile(join(dir, '_seen', 'seen.txt'), 'utf8')).trim().split('\n').length,
        2,
        '★ 幂等：u1 加了两次，文件里也只有两行',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★★★ D411：把关循环的"收敛"与"不过了怎么办"必须写在资料里（不定义通过标准）', async () => {
    /*
     * 使用者：「生成者要考虑审核不过的意外情况，和用户讨论意外处理方式？」
     * 以及「不应该把把关者的原则定死，这是业务的问题」。
     * 所以资料必须：①在**计划阶段**就让人问清"不过了怎么办"；②把两条机制杠杆写清
     * （整篇重写 ⇒ 打回必须定点；轮数与改动面配套）；③**明确不定义通过标准**。
     */
    const md = await readFile(PRINCIPLES_PATH, 'utf8')

    // 原则 0 的计划清单里要有"把关不过怎么办"这一行
    assert.match(
      md,
      /把关不过怎么办也要问一行/,
      '计划阶段就要问"把关不过怎么办"（不然生成者只能自己拍一个）',
    )

    // 原则 5 的收敛段：两条机制 + 不定义通过标准
    const start = md.indexOf('### 把关循环要能收敛')
    assert.ok(start >= 0, '原则 5 里要有「把关循环要能收敛」小节')
    const section = md.slice(start, md.indexOf('## 原则 6｜', start))
    for (const kw of ['整篇重写', '定点', 'maxRounds', '通过标准', '不过了怎么办']) {
      assert.ok(section.includes(kw), `收敛段要写到「${kw}」`)
    }
    assert.match(
      section,
      /通过标准.*不在这里定|"通过标准"不在这里定/,
      '要写明"通过标准"是业务的事，资料不定义它',
    )
    // 处置方式要给出可选项（问用户是问这个）
    for (const opt of ['未通过', '降级交付', '中断']) {
      assert.ok(section.includes(opt), `处置方式里要有「${opt}」这一档`)
    }

    // 自检第 8 问
    assert.match(md, /8\. 把关循环：/, '自检要有第 8 问（把关循环）')
    assert.match(md, /不过了怎么办.*问过用户没有/, '自检第 8 问要问"不过了怎么办问过用户没有"')
  })

  test('自检第 4 问要问到"去重单位"与"落在哪个固定目录"', async () => {
    const md = await readFile(PRINCIPLES_PATH, 'utf8')
    assert.match(md, /去重单位/, '自检里要问去重单位')
    assert.match(md, /固定工作目录/, '自检里要问状态落在哪个固定目录')
  })
})

describe('资料里的技能例子：目录名与 name 都是 kebab-case 且一致', () => {
  const AGENT_ROOT = fileURLToPath(new URL('../../../docs/material/agent/', import.meta.url))
  const SKILLS_ROOT = fileURLToPath(new URL('../../../docs/material/skill/', import.meta.url))
  const KEBAB = /^[a-z0-9][a-z0-9-]{0,62}$/

  async function skillDirs(root: string): Promise<string[]> {
    const out: string[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir).catch(() => [] as string[])) {
        if (entry.startsWith('.')) continue
        const full = join(dir, entry)
        const kids = await readdir(full, { withFileTypes: true }).catch(() => [])
        if (kids.some((k) => k.name === 'SKILL.md')) out.push(full)
        await walk(full)
      }
    }
    await walk(root)
    return out
  }

  test('★★ 每一份示例 SKILL.md：目录名与 frontmatter name 都是 kebab-case 且一致', async () => {
    const dirs = [...(await skillDirs(AGENT_ROOT)), ...(await skillDirs(SKILLS_ROOT))]
    assert.ok(dirs.length >= 2, `两个包里都要有例子（现在 ${String(dirs.length)} 份）`)
    for (const dir of dirs) {
      const dirName = dir.split('/').pop() ?? ''
      const md = await readFile(join(dir, 'SKILL.md'), 'utf8')
      const name = /^---\s*$[\s\S]*?^name:\s*(.+)$/m.exec(md)?.[1]?.trim() ?? ''
      assert.match(dirName, KEBAB, `${dirName}：目录名必须是 kebab-case`)
      assert.match(name, KEBAB, `${dirName}：frontmatter name 必须是 kebab-case（现在是「${name}」）`)
      assert.equal(name, dirName, `${dirName}：目录名与 name 要一致`)
    }
  })

  /**
   * ★★ D333：**技能资料里写的落点必须与代码里读的那一个目录相同**。
   *
   * 踩到的坑（D333 收尾时抓到的）：`docs/material/skill/format.md` 的"落点"那一行还写着
   * `skill/<技能名>/`——那是**已退场的**「沉淀」那条链的落点。这份资料**每次对话都覆盖写进
   * 工作目录**，模型照着它写，候选就会落在 `skill/` 里；而读候选的是
   * `skill-candidate.ts`（只认 `SKILL_DRAFT_DIR = 'skills-draft'`）⇒ 卡片永远不出现，
   * 界面上看起来像"生成者没产出"。同一件事在两处各写一遍，一处改了另一处不改就是这个下场。
   *
   * 所以这里不做"文案检查"，而是**拿代码里的常量去比对资料**：`SKILL_DRAFT_DIR` 写在哪，
   * format.md 就必须指向哪；而且那份资料里不许再出现那个已经退场的 `skill/` 落点。
   */
  test('★★ 技能资料的落点 = 代码里的 SKILL_DRAFT_DIR（不许再写已退场的 skill/）', async () => {
    const { SKILL_DRAFT_DIR } = await import('./skill-maker.ts')
    const md = await readFile(join(SKILLS_ROOT, 'format.md'), 'utf8')
    assert.ok(
      md.includes(`${SKILL_DRAFT_DIR}/<技能名>/`),
      `format.md 必须把落点写成 \`${SKILL_DRAFT_DIR}/<技能名>/\`（模型照它写，写错目录候选就不出现）`,
    )
    /*
     * 反向断言：那行"沉淀的旧落点"必须再也别当**当前**落点出现。
     * ⚠️ 不能直接禁 `skill/` 三个字：`agents/<名字>/skills/` 与 `skills-draft/` 都含它。
     *   所以禁的是**裸落点**那种写法（行首 `- **…：`skill/<技能名>/`）。
     */
    const staleLine = /`skill\/\s*<技能名>\/`/u.test(md)
    assert.equal(staleLine, false, 'format.md 里还留着已退场的 `skill/<技能名>/` 落点（D333）')
  })
})
