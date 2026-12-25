import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { MATERIAL_DIR, materialPackForSlot, seedMaterial } from './material-seed.ts'
import {
  checkCandidateCode,
  checkStaticConventions,
  findAbsolutePaths,
  readCandidate,
  readCandidates,
  AGENT_SOFT_LIMIT,
} from './workflow-candidate.ts'

/**
 * **资料落盘 + 候选编排预检**（2026-11，D255）。
 *
 * 这两件事共同回答使用者那两个要求：
 *   · 「编排写法以资料的形式动态输入到工作目录」⇒ `seedMaterial`（每次覆盖写）；
 *   · 「在聊天的工作目录生成存储的格式」⇒ `readCandidate`（读那个目录 + 四条校验）。
 *
 * 判据的选择理由：
 *   · **落盘**要钉"覆盖写"（同一目录第二次落盘是新版，不是追加）与"只落这一包"；
 *   · **预检**要钉住"确定错的一定拒"（语法 / 不存在的内建人 / 不在原语里的调用）
 *     与"数不清的只提示不拒"（`agent(变量)`）——后者拒掉会误伤正常代码。
 */

const wsDir = (dir: string) => join(dir, 'work')

/**
 * ★★ D261（使用者贴出生成结果的疑问："感觉有问题，记得没有返回值呢"）：
 * `main.js` 的 `return` 是**死代码**——引擎 `await fn(...)` 之后把返回值丢了。
 * 生成者却总用它来拼"最后给人看的一段话"（失败提示、汇总），于是那句话谁也没看到。
 *
 * 判据分两半：顶层的 `return` 要提示；**判定函数体里的 `return` 不要提示**
 * （那是函数自己的返回值，正常写法）——两边都要钉，否则会误伤真机上那一整类编排。
 */
describe('顶层 return：提示"返回值没人用"（D261）', () => {
  test('★★ 顶层 return 记成 warn（不拦入库），且不误伤判定函数里的 return', () => {
    const code = [
      "const 调研 = agent('AI调研者')",
      "const 审校 = agent('稿件审校员', (意见) => ({",
      "  result: /^通过/.test(String(意见).trim()) ? 'pass' : 'fail',",
      '}))',
      "const 结果 = await loop(调研, 审校, '{{task}}', { maxRounds: 2 })",
      "if (结果.result === 'fail') {",
      "  return '两轮未通过'",
      '}',
      'return 结果.message',
    ].join('\n')
    const check = checkCandidateCode(code, new Set(['AI调研者', '稿件审校员']))
    assert.equal(check.syntaxError, null)
    assert.equal(check.topLevelReturns, 2, '两处顶层 return')

    // 判定函数体里的 return（带花括号那种）不算
    const inner = checkCandidateCode(
      "const 甲 = agent('甲', (意见) => { return { result: 'pass' } })",
      new Set(['甲']),
    )
    assert.equal(inner.topLevelReturns, 0, '函数内部的 return 是正常的')
  })

  /*
   * ★★ D311：**"没通过"的分支里没有任何一步**（原则 3）。
   *
   * 为什么单列一条：库里四条编排里三条就是这个形状——`if (结果.result === 'fail') { return '…' }`。
   * `return` 那条判据（D261）已经提示"返回值没人看"，但它提示不了更重要的那一半：
   * **失败这件事完全没有落点**（人看到的是「跑完了」）。
   *
   * 三个方向都要量（只量"该提示的"会误伤静止写法）：
   *   ① 只有拼字符串/return 的 fail 分支 ⇒ 数到 1；
   *   ② 分支里 `await 收尾.run(...)`（落到某一步）⇒ 0；
   *   ③ 分支里 `throw`（整条编排 failed，运行画面看得见）⇒ 0；
   *   ④ 根本没写 fail 分支 ⇒ 0（不是每条编排都必须有关卡）。
   */
  test('★★ 未处理的失败分支：只拼字符串/return ⇒ 数到；有 await / throw ⇒ 不算', () => {
    const base = [
      "const 调研 = agent('调研者')",
      "const 审校 = agent('审校员', (意见) => ({ result: /通过/.test(意见) ? 'pass' : 'fail' }))",
      "const 收尾 = agent('收尾员')",
      "const 结果 = await loop(调研, 审校, '{{task}}', { maxRounds: 2 })",
    ].join('\n')
    const names = new Set(['调研者', '审校员', '收尾员'])

    const dead = checkCandidateCode(base + "\nif (结果.result === 'fail') {\n  return '两轮都没过'\n}", names)
    assert.equal(dead.unhandledFailBranches, 1, '只拼一段字的 fail 分支 = 没落点')

    const sunk = checkCandidateCode(
      base + "\nif (结果.result === 'fail') {\n  await 收尾.run(`写未通过.md：${结果.message}`)\n}",
      names,
    )
    assert.equal(sunk.unhandledFailBranches, 0, '分支里真的有一步 ⇒ 不算')

    const thrown = checkCandidateCode(
      base + "\nif (结果.result === 'fail') {\n  throw new Error('没过')\n}",
      names,
    )
    assert.equal(thrown.unhandledFailBranches, 0, 'throw ⇒ 整条 run failed，看得见，不算没落点')

    const none = checkCandidateCode(
      base + "\nawait 收尾.run(`写终稿.md：${结果.message}`)",
      names,
    )
    assert.equal(none.unhandledFailBranches, 0, '没有 fail 分支 ⇒ 0')
  })

  test('★ 候选卡片上确实带着这条提示（warn 级：能入库，但会写着）', async () => {
    const { workDir } = await makeCandidate({
      mainJs: "const 甲 = agent('甲')\nawait 甲\nreturn '一段没人看的话'\n",
      agents: [{ name: '甲' }],
    })
    const candidate = await readCandidate(workDir, '周报流水线')
    const warn = candidate.problems.find((p) => p.level === 'warn' && p.message.includes('return'))
    assert.ok(warn, `要有一条"return 没用"的提示（现在：${JSON.stringify(candidate.problems)}）`)
    assert.ok(
      candidate.problems.every((p) => p.level !== 'error'),
      '这是提示不是拦截：代码本身能跑',
    )
  })
})

/**
 * ★★ D262（使用者："编排生成者需要一些原则来保证编排的生成"）：
 * 六条原则的第一条是**交付物必须落成工作目录里的文件**。静态看代码猜不出"哪一步会写文件"，
 * 所以定了一个**写明的约定**：交付那一步那个人的 instructions 里单独一行 `落盘：<文件名>`。
 * 没有这一行 ⇒ 卡片上标"没有交付物落盘"（warn：不拦入库，但收的人知道自己在收什么）。
 */
describe('交付物落盘约定（原则 1 / D262）', () => {
  test('★ 没有人写 `落盘：` ⇒ warn；写了就没有这条', async () => {
    const { workDir: wd1 } = await makeCandidate({
      mainJs: "const 甲 = agent('甲')\nawait 甲\n",
      agents: [{ name: '甲', instructions: '你是甲，负责写稿。' }],
    })
    const noDeliverable = await readCandidate(wd1, '周报流水线')
    const warn = noDeliverable.problems.find(
      (p) => p.level === 'warn' && p.message.includes('落成文件'),
    )
    assert.ok(warn, `要提示"没有交付物落盘"（现在：${JSON.stringify(noDeliverable.problems)}）`)

    const { workDir: wd2 } = await makeCandidate({
      mainJs: "const 甲 = agent('甲')\nawait 甲\n",
      agents: [{ name: '甲', instructions: '你是甲，负责写稿。\n\n落盘：终稿-2026-11-23.md\n' }],
    })
    const withDeliverable = await readCandidate(wd2, '周报流水线')
    assert.equal(
      withDeliverable.problems.filter((p) => p.message.includes('落成文件')).length,
      0,
      '写了落盘约定就不该再提示',
    )
  })
})

/**
 * ★★★ D277（真机上量到的）：候选代码里 `agent('文章写作员')` / `agent('文章审查员')` 是
 * **库里现成的账号智能体**（用户自己建的、勾了「编排」接入点），而预检只认 `agents/` 下的
 * 内建人 ⇒ 卡片写"还没能收"，可运行时明明解析得到（先内建、后全局）。这条钉两件事：
 *   ① 库里可引用的名字**不算错**；② 两池都没有的名字仍然报错（预检不能变成放行一切）。
 */
describe('候选代码引用"库里现成的人"（D277）', () => {
  test('★★★ 库里勾了「编排」的人不算写错；两池都没有才算', async () => {
    const { workDir } = await makeCandidate({
      mainJs:
        "const a = agent('文章写作员')\n" +
        "const b = agent('文章审查员', (意见) => ({ result: 'pass' }))\n" +
        "const c = agent('不认识的人')\n" +
        'await flow([a, b, c], "{{task}}")\n',
      agents: [{ name: '内建写手' }],
    })
    const withLibrary = await readCandidate(workDir, '周报流水线', ['文章写作员', '文章审查员'])
    assert.deepEqual(
      withLibrary.problems.filter((p) => p.level === 'error').map((p) => p.message),
      ['`agent(\'不认识的人\')` 在 `agents/` 与智能体库里都没有这个人（要么名字写错了，要么在 `agents/不认识的人/` 给他写一份 instructions.md；库里现成的人要勾上「编排」接入点才能用）'],
      '只有"两池都没有"的那个才报',
    )

    // 不传库里名字 ⇒ 那两条也会被判错（这是旧行为，钉住"传与不传的差别"）
    const withoutLibrary = await readCandidate(workDir, '周报流水线')
    assert.equal(
      withoutLibrary.problems.filter((p) => p.level === 'error').length,
      3,
      '不传库里名字时三条都算错——所以调用方必须传（接口/入库两处都传了）',
    )
  })
})

describe('资料落盘（material）', () => {
  test('★★ 覆盖写：第二次落盘是新版，且只换这一包', async () => {
    const root = await makeTempDir('material-seed')
    const workDir = join(root, 'work')
    await mkdir(workDir, { recursive: true })

    assert.equal(await seedMaterial({ workDir, packs: ['orchestration'] }), true)
    const target = join(workDir, MATERIAL_DIR)
    const api = await readFile(join(target, 'orchestration/api.md'), 'utf8')
    assert.ok(api.includes('agent'), '资料里要有原语说明')
    const index = await readFile(join(target, 'README.md'), 'utf8')
    assert.ok(index.includes('orchestration'), '索引里要写清这次是哪几包')

    // 覆盖写：把资料里的文件改花，再落一次 ⇒ 回到仓库那份（不是追加、不是"保留使用者改动"）
    await writeFile(join(target, 'orchestration/api.md'), '被改花了', 'utf8')
    assert.equal(await seedMaterial({ workDir, packs: ['orchestration'] }), true)
    const again = await readFile(join(target, 'orchestration/api.md'), 'utf8')
    assert.equal(again, api, '第二批落盘把上一版整份换掉')

    // 只换这几包：没点到的包不动（同一对话里换过生成者时留下的那份还在）
    await seedMaterial({ workDir, packs: ['agent'] })
    assert.ok(existsSync(join(target, 'agent/README.md')), 'agent 包也在')
    assert.ok(existsSync(join(target, 'orchestration/api.md')), 'orchestration 包还在（没被删）')
    await cleanup(root)
  })

  /*
   * ⚠️ D333：这条原来叫「沉淀起草 run 的资料」，走的是 `seedDrafterMaterial` 那个包装函数
   *   （唯一的调用点是已删除的 `/api/crystallize/draft`）。沉淀退场后包装函数删了，
   *   这里改成**直接调 `seedMaterial` 发 'skill' 那一包**——量的还是同一件事：
   *   "技能那包资料真的落盘了（format / checklist / 例子），且不碰素材目录里别人的文件"。
   */
  test('★ 技能那包资料落盘：material/skill（含 format/checklist/例子），且不动别人的文件', async () => {
    const root = await makeTempDir('material-drafter')
    const workDir = join(root, 'skill-draft-x')
    await mkdir(join(workDir, 'material'), { recursive: true })
    const { seedMaterial: seed } = await import('./material-seed.ts')
    assert.equal(await seed({ workDir, packs: ['skill'] }), true)
    const base = join(workDir, MATERIAL_DIR, 'skill')
    assert.ok(existsSync(join(base, 'format.md')), 'format.md 要在')
    assert.ok(existsSync(join(base, 'checklist.md')), 'checklist.md 要在')
    assert.ok(
      existsSync(join(base, 'examples', 'meeting-notes-format', 'SKILL.md')),
      '例子要在（照着改的那一份）',
    )
    // 素材目录里的其它文件不受影响（`00-README.md` 是沉淀素材的索引）
    await writeFile(join(workDir, 'material', '00-README.md'), '素材索引', 'utf8')
    await seed({ workDir, packs: ['skill'] })
    assert.equal(await readFile(join(workDir, 'material', '00-README.md'), 'utf8'), '素材索引')
    await cleanup(root)
  })

  /**
   * ★ D259（使用者问：「编排生成者不需要生成 Agent 的资料吗？为什么没有呢」）：
   * 资料要按**它写什么**发，不是按它的名字发——编排生成者也自己写内建智能体与技能，
   * 所以它要三包；智能体生成者也写配套技能，所以它要两包。
   */
  test('★★ 哪几类生成者读哪几包：按"它写什么"发（编排生成者三包）', () => {
    assert.deepEqual(materialPackForSlot('platform-manager'), [
      'platform',
      'skill',
      'agent',
      'orchestration',
      'trigger',
    ])
    assert.deepEqual(materialPackForSlot('workflow-maker'), ['orchestration', 'agent', 'skill'])
    assert.deepEqual(materialPackForSlot('agent-maker'), ['agent', 'skill'])
    /*
     * ★ D324：技能生成者在**聊天**里造技能，也要读 skill 那包（骨架与入库前定检在里面）。
     *   ⚠️ D333：这句原来还写着"沉淀那条链的素材仍归 `crystallize-material.ts` +
     *   `seedDrafterMaterial`——两条路不同"。沉淀与那个包装函数都退场了 ⇒ 技能生成者的
     *   **所有**产物只走聊天这一条路，资料也就只有这一个来源。
     */
    assert.deepEqual(materialPackForSlot('drafter'), ['skill'])
    assert.deepEqual(materialPackForSlot('memory-tidy'), [])
    assert.deepEqual(materialPackForSlot(null), [])
  })

  test('★★ 编排生成者一轮落三包：内建智能体与技能的写法都在工作目录里', async () => {
    const root = await makeTempDir('material-maker')
    const workDir = join(root, 'work')
    await mkdir(workDir, { recursive: true })
    assert.equal(await seedMaterial({ workDir, packs: materialPackForSlot('workflow-maker') }), true)
    const base = join(workDir, MATERIAL_DIR)
    // 编排：代码与原语
    assert.ok(existsSync(join(base, 'orchestration/api.md')))
    // 智能体：内建人的形状与岗位卡写法（没有它只能从 api.md 目录树那两行猜）
    assert.ok(existsSync(join(base, 'agent/shape.md')), 'agent 的形状要在')
    assert.ok(existsSync(join(base, 'agent/norms.md')), '岗位卡写法要在')
    // 技能：内建人自带技能的格式与体检项
    assert.ok(existsSync(join(base, 'skill/format.md')))

    const index = await readFile(join(base, 'README.md'), 'utf8')
    for (const pack of ['orchestration', 'agent', 'skill']) {
      assert.match(index, new RegExp(`\`${pack}/\``), `索引要列出 ${pack}`)
    }
    await cleanup(root)
  })
})

/** 铺一个候选（返回工作目录）。 */
async function makeCandidate(
  mutate: {
    workflowJson?: string | null
    mainJs?: string | null
    agents?: Array<{ name: string; instructions?: string; agentJson?: string }>
  } = {},
): Promise<{ root: string; workDir: string }> {
  const root = await makeTempDir('wf-candidate')
  const workDir = join(root, 'chat-x')
  const dir = join(workDir, 'workflow-draft', '周报流水线')
  await mkdir(dir, { recursive: true })
  const json =
    mutate.workflowJson === undefined
      ? JSON.stringify({ name: '周报流水线', summary: '取数→成稿→你过目' })
      : mutate.workflowJson
  if (json !== null) await writeFile(join(dir, 'workflow.json'), json, 'utf8')
  const code =
    mutate.mainJs === undefined
      ? "const 写作 = agent('写作员')\nconst r = await flow([写作], '{{task}}')\nreturn r.message\n"
      : mutate.mainJs
  if (code !== null) await writeFile(join(dir, 'main.js'), code, 'utf8')
  for (const a of mutate.agents ?? [{ name: '写作员', instructions: '你是写作员。' }]) {
    const base = join(dir, 'agents', a.name)
    await mkdir(base, { recursive: true })
    if (a.agentJson !== null) {
      await writeFile(join(base, 'agent.json'), a.agentJson ?? JSON.stringify({ name: a.name }), 'utf8')
    }
    if (a.instructions !== null) {
      await writeFile(join(base, 'instructions.md'), a.instructions ?? '你是写作员。', 'utf8')
    }
  }
  return { root, workDir }
}

/**
 * ★★ D395：静态规范三条（绝对路径 / 跨期承诺没落地 / 交付名对不上）。
 *
 * 全部来自真实翻车：
 *   · 会话 `01M8KTR8…`：生成者给了 `/Users/ling/agentdeck-workspace/llm-application-intel`
 *     让使用者去用，撞了隔离又改口"放对话工作区"——编排里写绝对路径**必然坏**；
 *   · 承诺"每次不重复"却没有状态文件 ⇒ 每天安静地重复，且不报错（原则 4.3）；
 *   · 交付名各写各的 / 那个名字除了 `落盘：` 那行再没人提过 ⇒ 人找不到产出（原则 1）。
 */
describe('★★ D395：静态规范（绝对路径 / 跨期承诺 / 交付名）', () => {
  test('★ findAbsolutePaths：认 POSIX 系统根 / Windows 盘符 / ~，不把 URL 当路径', () => {
    assert.deepEqual(findAbsolutePaths('写进 /Users/ling/agentdeck-workspace/x 里'), [
      '/Users/ling/agentdeck-workspace/x',
    ])
    assert.deepEqual(findAbsolutePaths('参考 C:\\data\\in.txt'), ['C:\\data\\in.txt'])
    assert.deepEqual(findAbsolutePaths('读 ~/notes.md'), ['~/notes.md'])
    assert.deepEqual(findAbsolutePaths('见 https://api.github.com/repos/x/y'), [])
    assert.deepEqual(findAbsolutePaths('只在当前工作目录读写，相对路径 _seen/seen.txt'), [])
  })

  test('★★ 绝对路径 ⇒ error（会挡收进，且要告诉它怎么改）', async () => {
    const { root, workDir } = await makeCandidate({
      mainJs: "const 写作 = agent('写作员')\nawait 写作.run('把结果写进 /Users/ling/agentdeck-workspace/llm-application-intel/reports/x.md')\n",
    })
    const out = await readCandidate(workDir, '周报流水线')
    const err = out.problems.find((p) => p.level === 'error' && p.message.includes('/Users/ling/'))
    assert.ok(err, JSON.stringify(out.problems))
    assert.ok(err!.message.includes('相对路径'), '要给出改法（相对路径），不是只说"错了"')
    await cleanup(root)
  })

  test('★ 指令里写绝对路径也算（人名之后是路径，不只在代码里）', async () => {
    const { root, workDir } = await makeCandidate({
      agents: [{ name: '写作员', instructions: '把终稿写到 /home/me/work/out.md。' }],
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.ok(
      out.problems.some((p) => p.level === 'error' && p.message.includes('/home/me/work/out.md')),
      JSON.stringify(out.problems),
    )
    await cleanup(root)
  })

  test('★ 承诺跨期却没状态 ⇒ warn；写了 _seen/seen.txt 就不提示', () => {
    const promised = checkStaticConventions({
      code: "const 写作 = agent('写作员')\nawait 写作.run('写')\n",
      agents: [{ name: '选材员', text: '每期选一篇不重复的，状态记在 _seen/seen.txt。' }],
    })
    assert.equal(
      promised.filter((p) => p.level === 'warn' && p.message.includes('不重复')).length,
      0,
      '有状态文件就不该提示',
    )

    const noState = checkStaticConventions({
      code: "const 写作 = agent('写作员')\nawait 写作.run('写')\n",
      agents: [{ name: '选材员', text: '每期选一篇不重复的。' }],
    })
    const warn = noState.find((p) => p.level === 'warn' && p.message.includes('不重复'))
    assert.ok(warn, '承诺了跨期但没有状态文件 ⇒ 必须提示（否则"每天安静地重复"）')
    assert.ok(warn!.message.includes('_seen'), '要给出落地方式（_seen/seen.txt）')
  })

  test('★ 交付名：两个不同的落盘名 ⇒ warn；只有一个 ⇒ 不提示（别人的指令里本来就不会写它）', () => {
    const twoNames = checkStaticConventions({
      code: '',
      agents: [
        { name: '写作员', text: '落盘：终稿-2026-11-23.md' },
        { name: '交付员', text: '落盘：日报-2026-11-23.md' },
      ],
    })
    assert.ok(
      twoNames.some((p) => p.level === 'warn' && p.message.includes('交付物')),
      '两个人各写一个不同的交付名，人打开工作目录不知道该拿哪个',
    )

    /*
     * ⚠️ 一个交付名、别人不提它 —— **正常**（真机那条"周报流水线"夹具就是这样）。
     *   第一版这里会报 warn，把干净的编排标黄；已经删掉那条子判据（见 checkStaticConventions
     *   末尾的注释）。
     */
    const single = checkStaticConventions({
      code: '',
      agents: [{ name: '写作员', text: '写周报。落盘：终稿-2026-11-23.md' }],
    })
    assert.equal(single.length, 0, JSON.stringify(single))
  })
})

describe('候选编排预检（workflow-candidate）', () => {
  test('★ 正常的候选：名字 / 人 / 没有 error', async () => {
    const { root, workDir } = await makeCandidate()
    const out = await readCandidate(workDir, '周报流水线')
    assert.equal(out.name, '周报流水线')
    assert.equal(out.summary, '取数→成稿→你过目')
    assert.deepEqual(out.agents.map((a) => a.name), ['写作员'])
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    assert.ok(out.codeLines > 0)
    assert.equal(basename(out.absDir), '周报流水线')
    assert.equal(basename(dirname(out.absDir)), 'workflow-draft')
    await cleanup(root)
  })

  test('★★ 四条硬错各拒一条，并把话说清', async () => {
    // ① 引用了 agents/ 下没有的人
    {
      const { root, workDir } = await makeCandidate({
        mainJs: "await agent('数据员').run('x')\n",
      })
      const out = await readCandidate(workDir, '周报流水线')
      assert.ok(
        out.problems.some((p) => p.level === 'error' && p.message.includes('数据员')),
        '要点名那个不存在的人',
      )
      await cleanup(root)
    }
    // ② 语法错
    {
      const { root, workDir } = await makeCandidate({ mainJs: 'await flow([', })
      const out = await readCandidate(workDir, '周报流水线')
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('语法')))
      await cleanup(root)
    }
    // ③ 不在原语里的调用（`inline` 不存在）
    {
      const { root, workDir } = await makeCandidate({ mainJs: "await inline('写作员', 'x')\n" })
      const out = await readCandidate(workDir, '周报流水线')
      assert.ok(
        out.problems.some((p) => p.level === 'error' && p.message.includes('inline')),
        'inline 不是原语，要拦',
      )
      await cleanup(root)
    }
    // ④ 缺 workflow.json / 名字空
    {
      const { root, workDir } = await makeCandidate({ workflowJson: null })
      const out = await readCandidate(workDir, '周报流水线')
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('workflow.json')))
      await cleanup(root)
    }
  })

  test('★ 数不清的引用只提示不拒；人数超软上限只提示', async () => {
    const { root, workDir } = await makeCandidate({
      mainJs: "const who = '写作员'\nawait agent(who).run('x')\n",
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, '拼出来的引用不许被拒')
    assert.ok(out.problems.some((p) => p.level === 'warn' && p.message.includes('拼出来')))
    await cleanup(root)

    const many = await makeCandidate({
      mainJs: 'return 1\n',
      agents: Array.from({ length: AGENT_SOFT_LIMIT + 1 }, (_, i) => ({
        name: `人${i}`,
        instructions: '干活。',
      })),
    })
    const out2 = await readCandidate(many.workDir, '周报流水线')
    assert.equal(out2.problems.filter((p) => p.level === 'error').length, 0, '超人数不拒')
    assert.ok(out2.problems.some((p) => p.level === 'warn' && p.message.includes('拆成两条')))
    await cleanup(many.root)
  })

  test('★ 自带的技能：SKILL.md 缺 frontmatter 要拦', async () => {
    const { root, workDir } = await makeCandidate()
    const dir = join(workDir, 'workflow-draft', '周报流水线')
    await mkdir(join(dir, 'agents', '写作员', 'skills', '文风'), { recursive: true })
    await writeFile(join(dir, 'agents', '写作员', 'skills', '文风', 'SKILL.md'), '# 没有 frontmatter', 'utf8')
    const out = await readCandidate(workDir, '周报流水线')
    assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('frontmatter')))
    assert.deepEqual(out.agents[0]?.skills, ['文风'], '技能名要列出来（缺 frontmatter 也算写了一次）')
    await cleanup(root)
  })

  test('★ 一个候选都没有 ⇒ 空数组（不是报错）', async () => {
    const root = await makeTempDir('wf-candidate-empty')
    await mkdir(join(root, 'chat-x'), { recursive: true })
    assert.deepEqual(await readCandidates(join(root, 'chat-x')), [])
    await cleanup(root)
  })

  test('★★ 代码检查的口径：同一名字用两次不算"数不清"', () => {
    const check = checkCandidateCode(
      "await agent('写作员').run('a')\nawait agent('写作员').run('b')\n",
      new Set(['写作员']),
    )
    assert.equal(check.unknownAgents.length, 0)
    assert.equal(check.unverifiable, 0, '字面量出现两次不是"拼出来的"')
    assert.equal(check.syntaxError, null)
  })
})

/**
 * ★ D292（使用者："因为有可能有 `{{task}}`，也可能没有，目前是怎么决定的？可能需要加一个
 * json 属性，来指示界面显示是否需要用户输入任务信息"）。
 *
 * 判据三条：`auto` 照代码推导（缺省）/ 显式三档照写 / **代码与 `input` 打架要说出来**
 * （`none` + 用了 `{{task}}` = 错；`required` + 没用 = 提示）。
 */
describe('D292：`input.task`（要不要用户填任务）', () => {
  test('★★★ 缺省 auto：用了 `{{task}}` ⇒ required，没用 ⇒ none', async () => {
    const withTask = await makeCandidate()
    const a = await readCandidate(withTask.workDir, '周报流水线')
    // 候选本身不解析（解析在 `resolveTaskInput`，路由与界面共用）；这里钉"候选没写 input"
    assert.equal(a.input, undefined, '没写就不带（= auto）')
    await cleanup(withTask.root)

    const without = await makeCandidate({ mainJs: "await flow([agent('写作员')], '固定一句话')\n" })
    const b = await readCandidate(without.workDir, '周报流水线')
    assert.equal(b.input, undefined)
    await cleanup(without.root)
  })

  test('★★★ 显式写法被读进来（含 hint）', async () => {
    const { root, workDir } = await makeCandidate({
      workflowJson: JSON.stringify({
        name: '周报流水线',
        summary: '取数→成稿→你过目',
        input: { task: 'optional', hint: '写清这周要盯哪几个指标' },
      }),
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.deepEqual(out.input, { task: 'optional', hint: '写清这周要盯哪几个指标' })
    await cleanup(root)
  })

  test('★★★ `none` 但代码用了 `{{task}}` ⇒ **error**（运行时它会静默变空串）', async () => {
    const { root, workDir } = await makeCandidate({
      workflowJson: JSON.stringify({ name: '周报流水线', input: { task: 'none' } }),
      mainJs: "await flow([agent('写作员')], '{{task}}')\n",
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.ok(
      out.problems.some((p) => p.level === 'error' && p.message.includes('{{task}}')),
      `要说清两者只能留一个：${JSON.stringify(out.problems)}`,
    )
    await cleanup(root)
  })

  test('★★ `required` 但代码没用到 ⇒ 只提示（不拒）', async () => {
    const { root, workDir } = await makeCandidate({
      workflowJson: JSON.stringify({ name: '周报流水线', input: { task: 'required' } }),
      mainJs: "await flow([agent('写作员')], '固定一句话')\n",
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    assert.ok(out.problems.some((p) => p.level === 'warn' && p.message.includes('required')))
    await cleanup(root)
  })

  test('★★ 写错的值 ⇒ 提示并按 auto 处理（不静默吞掉）', async () => {
    const { root, workDir } = await makeCandidate({
      workflowJson: JSON.stringify({ name: '周报流水线', input: { task: 'sometimes' } }),
    })
    const out = await readCandidate(workDir, '周报流水线')
    assert.ok(
      out.problems.some((p) => p.level === 'warn' && p.message.includes('input.task')),
      JSON.stringify(out.problems),
    )
    assert.equal(out.input, undefined, '认不出的值不落进候选（= auto）')
    await cleanup(root)
  })
})
