import type { Run, TeamRunSource } from '@agentdeck/protocol'
import type { SandboxOptions, TeamTemplateContext } from '@agentdeck/agent-core'

export interface TeamPreparedRun {
  /** 协作角色上下文；执行器通过一句话模版的 `{{teamGuidance}}` 注入平台协议。 */
  team?: TeamTemplateContext | null
  /** Team 消息重放出的可信信封；null 表示保留原本的人类消息正文。 */
  prompt: string | null
  /** 仅交给 MCP 子进程或运行时的非敏感环境变量。 */
  env: Readonly<Record<string, string>>
  /** 平台受管 argv，例如 `--mcp-config`；不包含 token。 */
  managedAppend: readonly string[]
  /** 平台受管的 runtime 权限模式；缺省沿用 runtime 基础设置。 */
  runtimePermissionMode?: string
  /** 只读团队任务共享检出，不占用普通工作目录锁；必须由 daemon 的可信 Team 状态设置。 */
  sharedReadOnly?: boolean
  /** 本次运行覆盖 daemon 默认沙箱；只读团队任务会强制使用 read-only。 */
  sandbox?: SandboxOptions
  cleanup: () => Promise<void>
}

export interface TeamRuntimeHooks {
  prepareRun: (run: Run) => Promise<TeamPreparedRun | null>
  runFinished: (run: Run) => Promise<void>
}

export interface InternalRunOptions {
  /** 只能由 daemon 内部提交；HTTP 入口永不透传。 */
  teamSource?: TeamRunSource
}
