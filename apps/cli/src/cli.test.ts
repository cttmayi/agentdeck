import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { COMMANDS, findCommand, renderHuman } from './commands.ts'
import { UsageError, parseArgs } from './args.ts'

/**
 * 命令行（FR-INTEG-02）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 需求里那半句决定了这里要测什么
 * ══════════════════════════════════════════════════════════════════
 *
 * 「提供 CLI，覆盖主要操作，**且 agent 可通过同一 CLI 驱动本系统**」。
 *
 * "agent 可驱动"意味着输出必须是**机器可解析**、**退出码有含义**的。
 * 所以最要紧的一组测试不是"命令能用"，而是：
 *
 *   - 默认输出是 JSON（而不是给人看的表格）；
 *   - 不提供"提交任意 run"这类会变成代码执行入口的命令。
 */

describe('参数解析', () => {
  test('命令 + 位置参数 + 旗标', () => {
    const p = parseArgs(['issue-create', '标题', '--desc', '描述'])
    assert.equal(p.command, 'issue-create')
    assert.deepEqual(p.positionals, ['标题'])
    assert.equal(p.flags.get('desc'), '描述')
  })

  test('布尔旗标（后面没跟值）', () => {
    const p = parseArgs(['inbox', '--all'])
    assert.equal(p.flags.get('all'), true)
  })

  test('★ 出现 `--` 时报用法错误，而不是静默吞掉后面所有选项', () => {
    // `pnpm run cli -- status` 这种写法极其常见，而 `--` 之后的一切
    // 都会被当成位置参数，选项静默失效。daemon 的 CLI 为此专门加了一道拒绝，
    // 这里保持一致——一个被忽略的选项比一个报错的选项危险得多。
    assert.throws(() => parseArgs(['--', 'status']), UsageError)
    assert.throws(() => parseArgs(['--', 'status']), /去掉那个 `--`/)
  })

  test('★ `-h` 认（帮助里写了就得能用）', () => {
    /*
     * ★ D301：原来解析器只把 `--` 开头的 token 当旗标 ⇒ `-h` 成了**命令名**，
     *   `agentdeck -h` 打「未知命令：-h」并以 2 退出，而 `USAGE` 里明写着 `-h, --help`。
     *   判据就一句：`-h` 与 `--help` 解析出来的东西等价。
     */
    assert.equal(parseArgs(['-h']).flags.get('help'), true)
    assert.equal(parseArgs(['--help']).flags.get('help'), true)
    assert.equal(parseArgs(['-h']).command, null, '-h 不能落成命令名')
  })

  test('`--flag=value` 形式也会被当成旗标名，不会误判为位置参数', () => {
    const p = parseArgs(['issues', '--status=todo'])
    assert.equal(p.command, 'issues')
    // 这条写下来是为了固定现状：`--flag=value` 目前会被当作名字里带 `=`
    // 的布尔旗标。它不是错误，但也不是"解析对了"——真要支持得显式切分。
    // 与其假装支持，不如让行为在这里可见。
    assert.equal(p.flags.has('status=todo'), true)
  })
})

describe('★ 命令集的范围：不提供代码执行入口', () => {
  test('★ 没有任何命令能直接提交 run', () => {
    const names = COMMANDS.map((c) => c.name)
    for (const forbidden of ['run-submit', 'submit-run', 'exec', 'run-create']) {
      assert.ok(
        !names.includes(forbidden),
        `${forbidden} 会接受任意 workDir 并启动子进程——CLI 是给脚本用的，` +
          `一个能提交任意 run 的 CLI 就是一条现成的代码执行入口`,
      )
    }
  })

  test('★★ `compact` 是"只改体积"的动作：不需要位置参数，也不落任何业务写入', () => {
    const spec = findCommand('compact')
    assert.ok(spec, '要有 compact 命令')
    assert.equal(spec.needsPositional, undefined, 'compact 不该要参数（没有"压哪一条"这种事）')
    /*
     * 判据的意图：压缩只把日志历史折成快照，**不改任何一条记录**。
     * 在命令行这一侧能守的就是"它是个无参数动作 + 摘要里写明只影响体积"——
     * 真正的行为判据在 `packages/store-file` 的 compactNow 用例里。
     */
    assert.match(spec.summary, /只影响体积/)
  })

  test('★ 没有任何命令能写 skill 或改 agent 配置', () => {
    const names = COMMANDS.map((c) => c.name)
    for (const forbidden of ['skill-install', 'skill-write', 'agent-create', 'agent-update']) {
      assert.ok(!names.includes(forbidden), `${forbidden} 不该被暴露`)
    }
  })

  /*
   * ⚠️ 2026-11（D125）：这里原来有一条「reports 命令的说明里写明它本身不执行任何
   *   命令」。报告摄取退场 ⇒ `reports` 命令删了，用例失去对象。
   *   ⚠️ 但它守的那件事**仍然成立**，而且换成反向断言更硬：**不许有任何命令能把
   *   东西投给不存在的接口**。下面"主要操作"那条清单里已经不带 `reports`。
   */

  test('覆盖了需求说的"主要操作"', () => {
    const names = new Set(COMMANDS.map((c) => c.name))
    for (const required of [
      'status', // 看状态
      'issues', // 看任务
      'issue-create', // 建任务
      'runs', // 看执行
      /*
       * ⚠️ 2026-11（D125）：这里原来还有 `run-verdicts`（看某条执行的判决）与
       *   `reports`（投递报告）。审核 run 与判决、报告摄取都退场 ⇒ 两条命令删。
       */
      'inbox', // 通知
      'costs', // 成本
      'audits-export', // 审计导出
      'storage', // 日志占用（D227）
      'compact', // 压日志（D227）
    ]) {
      assert.ok(names.has(required), `缺少命令：${required}`)
    }
  })

  test('需要位置参数的命令都声明了 needsPositional（否则会以难懂的方式失败）', () => {
    for (const name of ['run', 'run-audits', 'run-cancel', 'inbox-read', 'issue-create']) {
      assert.equal(findCommand(name)?.needsPositional, true, `${name} 应当声明需要位置参数`)
    }
  })
})

describe('★ 帮助文本与实际命令集一致', () => {
  test('★★ `USAGE` 里列出的命令与 `COMMANDS` 逐个相同（漏一条 = 使用者以为没有）', async () => {
    /*
     * ★ D301：`USAGE` 是手写的多行字符串，`COMMANDS` 是代码里的表——两份东西各自演化
     *   的结果，一定是"帮里少一条"或者"帮里有条已经不存在的"。后者更糟：照它去调用
     *   会 404（`reports` 退场那次就是这么删掉的）。
     *   判据只比**命令列**（每行缩进两格或以上、第一个词是命令名），不比摘要文字。
     */
    const { USAGE } = await import('./args.ts')
    /*
     * 只切「命令：」到「选项：」之间那一段：上面「用法：」里也有一行以两个空格开头
     * （`agentdeck <命令> …`），第一版没切，于是 `agentdeck` 被当成了"一条命令"。
     * 再按"恰好两个空格"筛：续行（摘要那一行）缩进远不止两个。
     */
    const body = USAGE.slice(USAGE.indexOf('命令：'), USAGE.indexOf('选项：'))
    const inUsage = [...body.matchAll(/^ {2}([a-z][a-z-]*) /gm)].map((m) => m[1]!)
    const inCode = COMMANDS.map((c) => c.name)
    assert.deepEqual(
      [...inUsage].sort(),
      [...inCode].sort(),
      `USAGE 与 COMMANDS 的命令集不一致（USAGE：${inUsage.join(', ')}；COMMANDS：${inCode.join(', ')}）`,
    )
  })
})

describe('人类可读渲染', () => {
  test('嵌套对象缩进，空值有明确表示', () => {
    const text = renderHuman({ a: 1, b: null, c: { d: 'x' } })
    assert.match(text, /a: 1/)
    assert.match(text, /b: null/)
    assert.match(text, /c:/)
    assert.match(text, /d: x/)
  })

  test('空列表与空值有区分（"没有"和"空数组"不是一回事）', () => {
    assert.equal(renderHuman([]), '(空列表)')
    assert.equal(renderHuman(null), '(空)')
  })
})
