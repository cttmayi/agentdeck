import type { AgentBackend, ExecOptions, AgentSession } from '@agentdeck/agent-core'

/**
 * ★ D304：**给"其它 runtime"用的探测桩**（用例专用）。
 *
 * 来历：`/api/identity` 报出每个已验证 runtime 的可用性，拿到的方式是**真的探测**
 * （`adapter.create(...).probe()` ⇒ 跑一次 `<cli> --version`）。测试里那等于启动
 * 使用者装的 codex——NFR-T-01 明令禁止，D304 的护栏现在会当场抛错。
 *
 * 所以"想断言别的 runtime 也可用"的用例，必须注入一个**桩**而不是让平台去探测真 CLI：
 * `startDaemon({ backends: { codex: stubRuntimeBackend('codex') }, … })`。
 *
 * ⚠️ 这个桩**只实现 `probe()`**：`execute()` 一被调用就抛错。它存在的意义是让
 *    "身份接口怎么报别的 runtime"这件事可断言，而不是让用例去跑另一个 CLI 的 run
 *    ——真需要跑的时候该注入一个会跑的假后端（各用例自己那份 FakeBackend）。
 */
export function stubRuntimeBackend(
  key: string,
  probe: { available?: boolean; cliVersion?: string | null } = {},
): AgentBackend {
  const available = probe.available ?? true
  const cliVersion = probe.cliVersion ?? '0.0.0-fake'
  return {
    key,
    // codex 是 service 形状（帧协议），其余两个是逐行流；这里只为让类型成立，
    // 没有任何用例会真的走到 execute。
    protocol: key === 'codex' ? 'jsonrpc' : 'stream-json',
    rejectDetectable: true,
    async probe() {
      return { available, command: key, cliVersion }
    },
    async execute(_opts: ExecOptions): Promise<AgentSession> {
      throw new Error(
        `测试桩（backends.${key}）不该被用来跑 run：它只回答"这个 runtime 可不可用"。` +
          `要真的跑 run，请注入一个会跑的假后端。`,
      )
    },
  }
}
