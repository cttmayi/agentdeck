import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { cleanup, makeTempDir } from '../testing/tmp.ts'
import {
  installManagedCodexRunHook,
  MANAGED_CODEX_HOOK_SCRIPT_REL,
  MANAGED_HOOK_POLICY_REL,
} from './inject.ts'


function resolvePython(): string {
  const candidates = ['python3', 'python']
  const pathValue = process.env['PATH'] ?? ''
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const name of candidates) {
    for (const dir of pathValue.split(delimiter)) {
      if (dir === '') continue
      for (const ext of exts) {
        const candidate = join(dir, `${name}${ext}`)
        try {
          accessSync(candidate, constants.F_OK)
          return candidate
        } catch {
          // Keep looking for an installed interpreter.
        }
      }
    }
  }
  return 'python3'
}

const pythonPath = resolvePython()

interface HookResult {
  raw: string
  decision: 'allow' | 'deny'
  reason: string
}

function decide(
  scriptPath: string,
  toolName: string,
  toolInput: Record<string, unknown>,
  cwd: string,
  env: Record<string, string> = {},
): Promise<HookResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [scriptPath], {
      env: {
        ...process.env,
        AGENTDECK_PLATFORM_READ_ROOTS: '',
        AGENTDECK_EXTERNAL_PATH_POLICIES: '',
        CODEX_HOME: '',
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`hook exit ${String(code)}: ${stderr}`))
      if (stdout.trim() === '') return resolve({ raw: stdout, decision: 'allow', reason: '' })
      try {
        const output = JSON.parse(stdout) as {
          hookSpecificOutput: { permissionDecision: 'deny'; permissionDecisionReason: string }
        }
        resolve({
          raw: stdout,
          decision: output.hookSpecificOutput.permissionDecision,
          reason: output.hookSpecificOutput.permissionDecisionReason,
        })
      } catch (error) {
        reject(new Error(`hook output is not JSON: ${stdout} (${String(error)})`))
      }
    })
    child.stdin.write(
      JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput, cwd }),
    )
    child.stdin.end()
  })
}

test('Codex 受管 hook 写入 CODEX_HOME，允许时保持静默', async () => {
  const configDir = await makeTempDir('codex-hook-install')
  const workDir = await makeTempDir('codex-hook-work')
  try {
    const hook = await installManagedCodexRunHook(configDir)
    assert.equal(hook.scriptPath, join(configDir, MANAGED_CODEX_HOOK_SCRIPT_REL))
    assert.ok(await readFile(join(configDir, MANAGED_HOOK_POLICY_REL), 'utf8'))

    const config = JSON.parse(await readFile(hook.hooksPath, 'utf8')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> }
    }
    assert.match(config.hooks.PreToolUse[0]!.matcher, /Bash/u)
    assert.match(config.hooks.PreToolUse[0]!.matcher, /apply_patch/u)
    assert.match(config.hooks.PreToolUse[0]!.matcher, /view_image/u)
    assert.ok(
      config.hooks.PreToolUse[0]!.hooks[0]!.command.includes(JSON.stringify(hook.scriptPath)),
    )
    assert.deepEqual(await readdir(workDir), [], 'hook 不写任务工作目录')

    const allowed = await decide(hook.scriptPath, 'Bash', { command: 'pwd' }, workDir)
    assert.equal(allowed.decision, 'allow')
    assert.equal(allowed.raw, '', 'Codex 不接受显式 allow，允许时必须没有 stdout')
  } finally {
    await cleanup(configDir)
    await cleanup(workDir)
  }
})

test('Codex hook 同样执行对话外部路径的只读/读写权限', async () => {
  const configDir = await makeTempDir('codex-hook-external-config')
  const workDir = await makeTempDir('codex-hook-external-work')
  const externalDir = await makeTempDir('codex-hook-external-files')
  try {
    const hook = await installManagedCodexRunHook(configDir)
    const readPath = join(externalDir, 'input.csv')
    const writePath = join(externalDir, 'output.csv')
    await writeFile(readPath, 'read\n', 'utf8')
    await writeFile(writePath, 'write\n', 'utf8')
    const env = {
      AGENTDECK_EXTERNAL_PATH_POLICIES: JSON.stringify([
        { path: readPath, mode: 'read' },
        { path: writePath, mode: 'write' },
      ]),
    }
    assert.equal(
      (await decide(hook.scriptPath, 'Read', { file_path: readPath }, workDir, env)).decision,
      'allow',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'Write', { file_path: readPath }, workDir, env)).decision,
      'deny',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'Write', { file_path: writePath }, workDir, env)).decision,
      'allow',
    )
  } finally {
    await cleanup(configDir)
    await cleanup(workDir)
    await cleanup(externalDir)
  }
})

test('Codex apply_patch 与 Bash 都按同一套工作区边界判定', async () => {
  const root = await makeTempDir('codex-hook-patch')
  const workDir = join(root, 'work')
  const siblingDir = join(root, 'sibling')
  await mkdir(workDir, { recursive: true })
  await mkdir(siblingDir, { recursive: true })
  const configDir = join(root, 'codex-home')
  try {
    const hook = await installManagedCodexRunHook(configDir)
    const insidePatch = [
      '*** Begin Patch',
      '*** Add File: docs/new.md',
      '+hello',
      '*** Update File: README.md',
      '@@',
      '-old',
      '+new',
      '*** End Patch',
    ].join('\n')
    assert.equal(
      (await decide(hook.scriptPath, 'apply_patch', { command: insidePatch }, workDir)).decision,
      'allow',
    )
    assert.equal(
      (
        await decide(
          hook.scriptPath,
          'apply_patch',
          { command: '*** Begin Patch\n*** Update File: ../sibling/x.md\n*** End Patch' },
          workDir,
        )
      ).decision,
      'deny',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'Bash', { command: 'ls ..' }, workDir)).decision,
      'deny',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'Bash', { command: `ls ${siblingDir}` }, workDir)).decision,
      'deny',
    )
  } finally {
    await cleanup(root)
  }
})

test('Codex 对技能、受管子代理、平台资料和 symlink 逃逸使用同一访问矩阵', async () => {
  const root = await makeTempDir('codex-hook-matrix')
  const workDir = join(root, 'work')
  const configDir = join(root, 'codex-home')
  const platformRoot = join(root, 'material')
  const outside = join(root, 'outside')
  await mkdir(workDir, { recursive: true })
  await mkdir(platformRoot, { recursive: true })
  await mkdir(outside, { recursive: true })
  try {
    const hook = await installManagedCodexRunHook(configDir)
    const skillScript = join(configDir, 'skills', 'sample', 'scripts', 'run.py')
    const agentFile = join(configDir, 'agents', 'reviewer.toml')
    const materialFile = join(platformRoot, 'guide.md')
    const outsideFile = join(outside, 'secret.txt')
    await mkdir(join(configDir, 'skills', 'sample', 'scripts'), { recursive: true })
    await mkdir(join(configDir, 'agents'), { recursive: true })
    await writeFile(skillScript, 'print("ok")\n', 'utf8')
    await writeFile(agentFile, 'name = "reviewer"\n', 'utf8')
    await writeFile(materialFile, '# guide\n', 'utf8')
    await writeFile(outsideFile, 'secret\n', 'utf8')
    const link = join(workDir, 'linked-outside')
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    const platformEnv = { AGENTDECK_PLATFORM_READ_ROOTS: JSON.stringify([platformRoot]) }

    assert.equal(
      (await decide(hook.scriptPath, 'Bash', { command: `python3 ${skillScript}` }, workDir)).decision,
      'allow',
      '技能脚本必须可执行',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'Read', { file_path: agentFile }, workDir)).decision,
      'allow',
      '受管子代理定义可读取',
    )
    assert.equal(
      (await decide(hook.scriptPath, 'view_image', { path: outsideFile }, workDir)).decision,
      'deny',
      'Codex 的图像读取入口也遵守同一目录边界',
    )
    assert.equal(
      (
        await decide(
          hook.scriptPath,
          'apply_patch',
          { command: `*** Begin Patch\n*** Update File: ${agentFile}\n*** End Patch` },
          workDir,
        )
      ).decision,
      'deny',
      '受管子代理定义不可由模型修改',
    )
    assert.equal(
      (
        await decide(
          hook.scriptPath,
          'Read',
          { file_path: join(configDir, 'config.toml') },
          workDir,
        )
      ).decision,
      'deny',
      'CODEX_HOME 里的认证与配置仍不可见',
    )
    assert.equal(
      (
        await decide(
          hook.scriptPath,
          'Bash',
          { command: `cat ${materialFile}` },
          workDir,
          platformEnv,
        )
      ).decision,
      'allow',
    )
    assert.match(
      (
        await decide(
          hook.scriptPath,
          'apply_patch',
          { command: `*** Begin Patch\n*** Update File: ${materialFile}\n*** End Patch` },
          workDir,
          platformEnv,
        )
      ).reason,
      /只读资料/u,
    )
    assert.equal(
      (
        await decide(
          hook.scriptPath,
          'Read',
          { file_path: join(link, 'secret.txt') },
          workDir,
        )
      ).decision,
      'deny',
      'symlink 不能绕过目录边界',
    )
  } finally {
    await cleanup(root)
  }
})
