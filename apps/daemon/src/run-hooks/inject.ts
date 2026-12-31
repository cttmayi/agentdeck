/**
 * 任务隔离的 PreToolUse hook 安装器（Claude 与 Codex 共用脚本和访问策略）。
 *
 * hook 常驻在每个 runtime 的受管配置目录，不写任务工作目录。两个协议只差最后
 * 一层输出：Claude 明确返回 allow，Codex 允许时保持 stdout 为空。目录策略统一
 * 放在 `hook_policy.py`，避免两套 adapter 的判断逐渐漂移。
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeIfChanged } from './config-file.ts'

/** Claude PreToolUse 拦截哪些工具。 */
export const RUN_HOOK_MATCHER = 'Bash|Read|Edit|Write|Glob|Grep'

/** Codex 当前使用 Bash 与 apply_patch；其余 matcher 名称兼容同族工具协议。 */
export const CODEX_RUN_HOOK_MATCHER = 'Bash|apply_patch|view_image|Read|Edit|Write|Glob|Grep'

/** Claude hook 在受管配置目录里的相对落点。 */
export const MANAGED_HOOK_SCRIPT_REL = join('agentdeck-hooks', 'pre-tool-use.py')
/** 两个 runtime 共用的访问策略模块。 */
export const MANAGED_HOOK_POLICY_REL = join('agentdeck-hooks', 'hook_policy.py')
/** Codex hook 在受管 CODEX_HOME 里的相对落点。 */
export const MANAGED_CODEX_HOOK_SCRIPT_REL = join(
  'agentdeck-hooks',
  'codex-pre-tool-use.py',
)

const claudeHookScriptUrl = new URL('./pre-tool-use.py', import.meta.url)
const codexHookScriptUrl = new URL('./codex-pre-tool-use.py', import.meta.url)
const hookPolicyUrl = new URL('./hook_policy.py', import.meta.url)

export interface HookCommand {
  type: 'command'
  command: string
  timeout: number
}

/** Claude settings.json 里那段 `hooks` 的形状。 */
export interface RunHookSettings {
  PreToolUse: Array<{
    matcher: string
    hooks: HookCommand[]
  }>
}

/** Codex hooks.json 的完整形状。 */
export interface CodexRunHooksFile {
  hooks: RunHookSettings
}

function pythonHookCommand(scriptPath: string): string {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  return `${python} ${JSON.stringify(scriptPath)}`
}

async function installManagedFile(
  configDir: string,
  relativePath: string,
  source: URL,
): Promise<string> {
  const target = join(configDir, relativePath)
  await mkdir(dirname(target), { recursive: true })
  await writeIfChanged(target, await readFile(source, 'utf8'))
  return target
}

async function installSharedPolicy(configDir: string): Promise<void> {
  await installManagedFile(configDir, MANAGED_HOOK_POLICY_REL, hookPolicyUrl)
}

/** 把 Claude hook 写进受管配置目录，并返回要并进 settings.json 的 hooks 段。 */
export async function installManagedRunHook(configDir: string): Promise<{
  scriptPath: string
  hooks: RunHookSettings
}> {
  await installSharedPolicy(configDir)
  const scriptPath = await installManagedFile(
    configDir,
    MANAGED_HOOK_SCRIPT_REL,
    claudeHookScriptUrl,
  )
  return {
    scriptPath,
    hooks: {
      PreToolUse: [
        {
          matcher: RUN_HOOK_MATCHER,
          hooks: [
            { type: 'command', command: pythonHookCommand(scriptPath), timeout: 10 },
          ],
        },
      ],
    },
  }
}

/** 把 Codex hook 写进受管 CODEX_HOME，并生成该目录的 hooks.json。 */
export async function installManagedCodexRunHook(configDir: string): Promise<{
  scriptPath: string
  hooksPath: string
  hooks: RunHookSettings
}> {
  await installSharedPolicy(configDir)
  const scriptPath = await installManagedFile(
    configDir,
    MANAGED_CODEX_HOOK_SCRIPT_REL,
    codexHookScriptUrl,
  )
  const hooks: RunHookSettings = {
    PreToolUse: [
      {
        matcher: CODEX_RUN_HOOK_MATCHER,
        hooks: [
          { type: 'command', command: pythonHookCommand(scriptPath), timeout: 10 },
        ],
      },
    ],
  }
  const hooksPath = join(configDir, 'hooks.json')
  await writeIfChanged(hooksPath, JSON.stringify({ hooks } satisfies CodexRunHooksFile, null, 2) + '\n')
  return { scriptPath, hooksPath, hooks }
}
