import type { Identity } from './api.ts'

/**
 * ★ D530：智能体自带的 subagent 定义在某个 runtime 上用不用得上（编辑页冲突警告）。
 *
 * 判定完全在界面做（数据从 daemon 来）：`files` = `agent.subagentFiles`（定义文件名），
 * `identity.runtimes[].subagents` = 每个 runtime 认哪种扩展名。**切下拉时警告跟着变**
 * ——这就是"编辑页发现冲突"的本体，所以它不能是服务端算好的快照。
 *
 * 冲突 = 带了定义，但当前 runtime 要么没有 subagent 机制（`kind:'none'`），要么一个
 * 定义都不认（扩展名全不匹配）。`'default'` 解析成全局默认（`defaultRuntimeKey`，
 * 空串 = 跟随侦测 = `currentRuntime`），与 daemon 的 `effectiveRuntimeKeyOf` 同一套
 * 逻辑。数据不全（老 daemon 不带 `subagents`）按"不知道"处理，不警告——没有数据
 * 不能乱喊。
 */
export function subagentConflictOf(
  files: string[] | undefined,
  draftRuntimeKey: string,
  identity: Identity | null,
): { runtimeKey: string } | null {
  const list = files ?? []
  if (list.length === 0 || !identity) return null
  const eff =
    draftRuntimeKey === 'default'
      ? (identity.defaultRuntimeKey?.trim() || identity.currentRuntime || '')
      : draftRuntimeKey
  const cap = identity.runtimes.find((r) => r.key === eff)?.subagents
  if (cap === undefined) return null // 老 daemon 不下发 subagents ⇒ 按"不知道"处理，不警告
  if (cap.kind !== 'files' || !list.some((f) => f.endsWith('.' + cap.extension))) {
    return { runtimeKey: eff }
  }
  return null
}
