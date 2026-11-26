/**
 * ★ NFR-T-01 的**机器护栏**：测试进程里绝不许碰"使用者真实安装的那个 CLI"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条得是一条判据，而不是一句纪律
 * ══════════════════════════════════════════════════════════════════
 *
 * 这条纪律在仓库里写得最早、也最明确（根 `CLAUDE.md` 硬约束 1、`requirements.md` 的
 * NFR-T-01）：**测试里绝不调用真实 CLI**——那会烧掉真实额度，还可能让 agent 真的去改
 * 使用者的文件。它靠的是"记得注入假 backend"这个人工动作。
 *
 * 结果就是它会**悄悄失效**：2026-11（D297）清理死引用时删掉过一条越线的测试
 * （`remote-tool-install.test.ts` 真的去调了 CLI），删除前的那些轮次里它一直在跑真
 * CLI，没有任何东西报警。人的注意力是一次性的，判据不是。
 *
 * 所以这个护栏不是"再提醒一次"，而是**在唯一的出口上装一道闸**：
 * `AgentBackendBase.resolveExecutable()` 是三个适配器族（claude / generic / codex）
 * 解析可执行文件的**唯一**入口——`probe()` 与每次 `run()` 的起进程都从它这里过。
 * 在那里判断"现在是测试进程吗 + 这次解析是不是使用者自己的 CLI"，是则当场抛错。
 *
 * ══════════════════════════════════════════════════════════════════
 * 怎么认定"测试进程"与"这次解析是不是使用者自己的 CLI"
 * ══════════════════════════════════════════════════════════════════
 *
 * **测试进程**：`NODE_TEST_CONTEXT`。`node --test` 为**每个测试文件**起一个子进程并在
 * 该子进程里设这个环境变量（实测值 `child-v8`），所以它是"我现在在测试里"的可靠信号，
 * 比"看命令行里有没有 `--test`"可靠（子进程的 `argv` 里没有它）。
 *
 * **是不是使用者自己的 CLI**：注入的 `executablePath` 是不是空。
 *   · 给了 `executablePath` ⇒ 那是**测试自己造的东西**（`makeFakeCli` 造的假 CLI、
 *     或指向某个夹具脚本）⇒ 放行。这条豁免很关键：适配器自己的用例全走这条路，
 *     没有它，护栏会把**正确的写法**也拦掉，下一个人就会把护栏删掉。
 *   · 没给 ⇒ 适配器会去 PATH 里找 `claude` / `codex`（甚至 fork 登录 shell 去找）
 *     ⇒ 那就是使用者装的那个 ⇒ 测试里**一律**不许。
 *
 * ⚠️ 这条护栏**只对测试进程生效**。真实 daemon（`pnpm run daemon`）、探针脚手架、
 *    `--verify-runtime` / `--doctor` 都不受影响——它们本来就该探测真 CLI。
 */

/**
 * 现在是不是"一个测试文件在跑"。
 *
 * 抽成函数（而不是直接读 `process.env`）是为了能在用例里注入两种环境验证两个方向——
 * 包括**反向**那一条：真实 daemon 里必须**不**拦。
 */
export function isTestProcess(env: Record<string, string | undefined> = process.env): boolean {
  const context = env.NODE_TEST_CONTEXT
  return typeof context === 'string' && context !== ''
}

/** 这次解析可执行文件的结果，是不是"使用者自己装的那个 CLI"。 */
export function isRealCliLookup(executablePath: string | undefined | null): boolean {
  return executablePath === undefined || executablePath === null || executablePath === ''
}

/**
 * 测试进程里要解析真 CLI 就抛错。
 *
 * 报错信息按"下一步怎么做"写：看到它的人通常正在写一条新用例，需要的是
 * **两条合法写法**（注入 backend / 传 executablePath），而不是"不许这样"。
 */
export function assertRealCliAllowed(
  options: {
    /** 描述表里的命令名（`claude` / `codex` / `generic`），只用于报错信息。 */
    command: string
    /** 这次要干什么（`probe` / 起一次 run），只用于报错信息。 */
    operation: string
    /** 注入的可执行文件路径；给了就放行（那是测试自己造的东西）。 */
    executablePath?: string | undefined | null
    /** 取环境（用例注入用；缺省 `process.env`）。 */
    env?: Record<string, string | undefined>
  },
): void {
  if (!isRealCliLookup(options.executablePath)) return
  if (!isTestProcess(options.env ?? process.env)) return

  throw new Error(
    `★ NFR-T-01：测试进程里不许启动使用者真实安装的 \`${options.command}\` CLI` +
      `（这次是 ${options.operation}）。它会消耗真实额度，还可能让 agent 改掉使用者的文件。\n` +
      `两条合法写法：\n` +
      `  1. 起 daemon 时注入假后端：\`startDaemon({ backend: new FakeBackend(), … })\`；\n` +
      `  2. 直接造适配器时给它一个测试自己控制的路径：\n` +
      `     \`new ClaudeBackend({ executablePath: fake.executablePath, … })\`\n` +
      `     （\`packages/agent-core/src/testing/fake-cli-helpers.ts\` 的 \`makeFakeCli\` 就是干这个的）。\n` +
      `真实 daemon 与运维命令（--verify-runtime / --doctor）不受这条限制。`,
  )
}
