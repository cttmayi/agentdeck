/**
 * 任务隔离 hook（2026-10 / 分批第 76 批）：`pre-tool-use.py` 的决策矩阵 + 它在**受管
 * 配置目录**里的落点与 `settings.json` 片段。
 *
 * 分批第 76 批把落点从"任务工作目录"改成"受管 `CLAUDE_CONFIG_DIR`"（使用者：
 * 「别在 workdir 里留平台的东西」）——所以"写进工作目录"那两条判据随之作废，
 * 换成"写进受管目录、且工作目录里什么都不留"。
 *
 * ⚠️ 临时目录一律走 `makeTempDir`（`.cache/test-tmp`），**不用 `os.tmpdir()`**。
 * 测试里 spawn 的是**平台自己的** `pre-tool-use.py`（python3），不是真实 agent CLI
 * （NFR-T-01 禁的是会烧额度/改文件的真实 CLI，不适用于这里）。
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cleanup, makeTempDir } from '../testing/tmp.ts'
import { installManagedRunHook, MANAGED_HOOK_SCRIPT_REL } from './inject.ts'

/**
 * 跑 hook 脚本用的解释器。
 *
 * ★ 分批第 228 批（三平台兼容）：原来写死 `python3`。Windows 上**没有** `python3`
 *   （官方安装器给的是 `python.exe`）⇒ 这一整组判据在 Windows CI 上会红，而红的原因
 *   与"hook 的决策矩阵"无关。这里按"机器上实际有哪个"挑：`python3` → `python`。
 *   ⚠️ 两个都没有时**不静默跳过**：让用例失败并说清"要装 Python"——那是环境问题，
 *   不是这条判据作废了。
 */
function resolvePython(): string {
  const candidates = process.platform === 'win32' ? ['python3', 'python'] : ['python3', 'python']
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
          /* 继续找 */
        }
      }
    }
  }
  // 找不到就退回 `python3`：让 spawn 报 ENOENT，用例失败且原因清楚
  return 'python3'
}

const pythonPath = resolvePython()
const hookScript = fileURLToPath(new URL('./pre-tool-use.py', import.meta.url))

/** 用平台上的 Python 跑 hook 脚本：写 stdin、收 stdout。execFile 没有 input 选项。 */
function decide(
  toolName: string,
  toolInput: Record<string, unknown>,
  cwd: string,
  /** ★ D386：允许跑**受管目录里那份**（放行判定要用它自己的位置推技能目录）。 */
  scriptPath = hookScript,
  env: Record<string, string> = {},
): Promise<{ decision: string; reason: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [scriptPath], {
      env: {
        ...process.env,
        AGENTDECK_PLATFORM_READ_ROOTS: '',
        AGENTDECK_EXTERNAL_PATH_POLICIES: '',
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`hook 退出码 ${code}: ${stderr}`))
      try {
        const out = JSON.parse(stdout)
        resolve({
          decision: out.hookSpecificOutput.permissionDecision,
          reason: out.hookSpecificOutput.permissionDecisionReason ?? '',
        })
      } catch (err) {
        reject(new Error(`hook 输出不是 JSON: ${stdout} (${String(err)})`))
      }
    })
    child.stdin.write(JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd }))
    child.stdin.end()
  })
}

test('hook 决策矩阵：结构化路径工具（Read/Edit/Write/Glob/Grep）', async () => {
  const root = await makeTempDir('run-hooks')
  try {
    // 工作目录内：放行
    for (const [tool, key] of [
      ['Read', 'file_path'],
      ['Edit', 'file_path'],
      ['Write', 'file_path'],
    ] as const) {
      const { decision } = await decide(tool, { [key]: join(root, 'doc', 'a.md') }, root)
      assert.equal(decision, 'allow', `${tool} 工作目录内应放行`)
    }
    // 相对路径：放行
    {
      const { decision } = await decide('Read', { file_path: 'doc/a.md' }, root)
      assert.equal(decision, 'allow')
    }
    // 工作目录外（绝对路径）：拒绝
    {
      const { decision, reason } = await decide('Read', { file_path: '/Users/other/x.md' }, root)
      assert.equal(decision, 'deny')
      assert.match(reason, /越界/)
    }
    // 越上父目录：拒绝
    {
      const { decision } = await decide('Read', { file_path: join(root, '..', 'x.md') }, root)
      assert.equal(decision, 'deny')
    }
    // Glob：模式越界拒绝、正常放行
    {
      assert.equal((await decide('Glob', { pattern: '../**/*.md' }, root)).decision, 'deny')
      assert.equal((await decide('Glob', { pattern: 'doc/**/*.md' }, root)).decision, 'allow')
    }
    // Grep：path 越界拒绝、缺省放行
    {
      assert.equal((await decide('Grep', { path: '/etc' }, root)).decision, 'deny')
      assert.equal((await decide('Grep', { path: '.' }, root)).decision, 'allow')
    }
  } finally {
    // 决策矩阵不涉及落点：临时目录由 cleanup 在外面删
  }
})

test('hook 决策矩阵：Bash 只拦明显越界', async () => {
  const root = await makeTempDir('run-hooks')
  try {
    const cases: Array<[string, string]> = [
      ['pwd', 'allow'],
      ['ls -la', 'allow'],
      ...(process.platform === 'win32'
        ? []
        : [['/usr/bin/env true', 'allow'] as [string, string]]),
      ['find . -type f | head', 'allow'],
      ['curl -s https://example.com', 'allow'], // URL 不是绝对路径
      ['curl -o doc/out.html https://example.com', 'allow'], // 相对落点
      ['ls ..', 'deny'],
      ['cd .. && ls', 'deny'],
      ['cat ~/.claude/settings.json', 'deny'],
      ['ls /Users/ling/agentdeck-workspace/issue-other', 'deny'], // 工作目录外的绝对路径
      ['curl -o /tmp/x https://example.com', 'deny'], // 绝对落点在外部
    ]
    for (const [cmd, want] of cases) {
      const { decision } = await decide('Bash', { command: cmd }, root)
      assert.equal(decision, want, `Bash ${JSON.stringify(cmd)} 应 ${want}`)
    }
  } finally {
    // 决策矩阵不涉及落点：临时目录由 cleanup 在外面删
  }
})

test('Bash 放行 PATH 中的绝对可执行文件，但不放行工作区外脚本', async () => {
  const root = await makeTempDir('run-hooks-executable')
  const outside = await makeTempDir('run-hooks-outside-script')
  const toolDir = join(outside, 'bin')
  try {
    await mkdir(toolDir, { recursive: true })
    const toolName = process.platform === 'win32' ? 'agentdeck-tool.cmd' : 'agentdeck-tool'
    const trustedTool = join(toolDir, toolName)
    const outsideScript = join(outside, 'script.sh')
    await writeFile(trustedTool, '#!/bin/sh\nexit 0\n', 'utf8')
    await writeFile(outsideScript, '#!/bin/sh\nexit 0\n', 'utf8')
    if (process.platform !== 'win32') {
      await chmod(trustedTool, 0o755)
      await chmod(outsideScript, 0o755)
    }

    const path = `${toolDir}${delimiter}${process.env['PATH'] ?? ''}`
    assert.equal(
      (await decide('Bash', { command: trustedTool }, root, hookScript, { PATH: path })).decision,
      'allow',
    )
    assert.equal((await decide('Bash', { command: outsideScript }, root)).decision, 'deny')
  } finally {
    await cleanup(root)
    await cleanup(outside)
  }
})

test('对话明确引用的外部路径按只读/读写执行，白名单外仍拒绝', async () => {
  const root = await makeTempDir('run-hooks-external-root')
  const workDir = await makeTempDir('run-hooks-external-work')
  const homeDir = await makeTempDir('run-hooks-external-home')
  const readDir = join(root, 'read')
  const writeDir = join(root, 'write')
  const outsideDir = join(root, 'outside')
  try {
    await mkdir(readDir, { recursive: true })
    await mkdir(writeDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    const readPath = join(readDir, 'input.csv')
    const writePath = join(writeDir, 'output.csv')
    const homeFile = join(homeDir, 'note.txt')
    await writeFile(readPath, 'read\n', 'utf8')
    await writeFile(writePath, 'write\n', 'utf8')
    await writeFile(homeFile, 'home\n', 'utf8')
    const env = {
      AGENTDECK_EXTERNAL_PATH_POLICIES: JSON.stringify([
        { path: readDir, mode: 'read' },
        { path: writeDir, mode: 'write' },
        { path: homeFile, mode: 'read' },
      ]),
      HOME: homeDir,
      USERPROFILE: homeDir,
    }

    assert.equal(
      (await decide('Read', { file_path: readPath }, workDir, hookScript, env)).decision,
      'allow',
    )
    const readOnlyEdit = await decide('Edit', { file_path: readPath }, workDir, hookScript, env)
    assert.equal(readOnlyEdit.decision, 'deny')
    assert.match(readOnlyEdit.reason, /只读路径/u)
    assert.equal(
      (await decide('Bash', { command: `cat "${readPath}"` }, workDir, hookScript, env)).decision,
      'allow',
    )
    assert.equal(
      (await decide('Bash', { command: `touch "${readPath}"` }, workDir, hookScript, env)).decision,
      'deny',
      'Bash 写入外部只读路径也必须被拦住',
    )
    assert.equal(
      (await decide('Edit', { file_path: writePath }, workDir, hookScript, env)).decision,
      'allow',
    )
    assert.equal(
      (await decide('Bash', { command: `cat ~/note.txt` }, workDir, hookScript, env)).decision,
      'allow',
      '白名单内展开后的 ~ 路径可读',
    )
    assert.equal(
      (await decide('Bash', { command: `cat ~/outside.txt` }, workDir, hookScript, env)).decision,
      'deny',
      '白名单外展开后的 ~ 路径仍拒绝',
    )
    assert.equal(
      (await decide('Read', { file_path: join(outsideDir, 'secret.txt') }, workDir, hookScript, env))
        .decision,
      'deny',
    )
  } finally {
    await cleanup(root)
    await cleanup(workDir)
    await cleanup(homeDir)
  }
})

test('Bash 对带空格的允许路径按完整参数判定，不截断成外部路径', async () => {
  const root = await makeTempDir('run-hooks-space-paths')
  const workDir = join(root, 'work space')
  const outsideDir = join(root, 'outside space')
  const platformDir = join(root, 'platform material')
  try {
    await mkdir(workDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await mkdir(platformDir, { recursive: true })
    const workFile = join(workDir, 'note file.txt')
    const outsideFile = join(outsideDir, 'secret file.txt')
    const materialFile = join(platformDir, 'guide file.md')
    await writeFile(workFile, 'ok\n', 'utf8')
    await writeFile(outsideFile, 'secret\n', 'utf8')
    await writeFile(materialFile, '# guide\n', 'utf8')
    const platformEnv = { AGENTDECK_PLATFORM_READ_ROOTS: JSON.stringify([platformDir]) }

    assert.equal(
      (await decide('Bash', { command: `cat "${workFile}"` }, workDir)).decision,
      'allow',
      '工作目录内的空格路径应可读取',
    )
    assert.equal(
      (await decide('Bash', { command: `cat "${materialFile}"` }, workDir, hookScript, platformEnv))
        .decision,
      'allow',
      '平台只读资料的空格路径应可读取',
    )
    assert.equal(
      (await decide('Bash', { command: `cat "${outsideFile}"` }, workDir)).decision,
      'deny',
      '完整解析外部空格路径后仍应拒绝',
    )
  } finally {
    await cleanup(root)
  }
})

/**
 * ★★ D386：**平台注入的技能目录要放行**。
 *
 * 技能落在受管配置目录的 `skills/`（隔离生效时，工作目录之外），而 Claude Code 的
 * 技能本来就是「SKILL.md + 自带脚本」——模型照说明跑 `<技能目录>/scripts/x.mjs`
 * 是正常用法。原先只认工作目录 ⇒ 那条命令被 deny，于是"技能里带脚本"在 claude 上
 * 直接坏掉，而同一个编排在 codex 上（没有这套 hook）却好好的（使用者报的正是这个）。
 *
 * 这条判据钉：① 受管 `skills/` 下的**脚本与参考文件**放行（Read 与 Bash 都要）；
 * ② 受管目录的**其它部分仍然拒**（settings.json / auth.json / agentdeck-hooks）；
 * ③ 工作目录之外的**别的**路径照旧拒（别把"放行技能"放宽成"放行一切"）。
 */
test('★★★ D386：受管 skills/ 下的脚本能跑，受管目录其它部分与外部路径照旧拒', async () => {
  const configDir = await makeTempDir('run-hooks-managed-roots')
  const workDir = await makeTempDir('run-hooks-managed-work')
  try {
    const hook = await installManagedRunHook(configDir)
    const skillDir = join(configDir, 'skills', 'article-dedupe')
    const skillScript = join(skillDir, 'scripts', 'pick.mjs')
    const skillDoc = join(skillDir, 'SKILL.md')
    await mkdir(join(skillDir, 'scripts'), { recursive: true })
    await writeFile(skillScript, 'console.log("pick")\n', 'utf8')
    await writeFile(skillDoc, '# article-dedupe\n', 'utf8')

    // ① 技能里自己的东西：Read 与 Bash 都放行
    assert.equal(
      (await decide('Read', { file_path: skillDoc }, workDir, hook.scriptPath)).decision,
      'allow',
      '★ 技能自己的 SKILL.md 要读得到',
    )
    assert.equal(
      (await decide('Bash', { command: `node ${skillScript}` }, workDir, hook.scriptPath))
        .decision,
      'allow',
      '★★ 技能自带的脚本要能跑（D386 之前这里是被拒的）',
    )
    assert.equal(
      (await decide('Bash', { command: `ls ${join(skillDir, 'scripts')}` }, workDir, hook.scriptPath))
        .decision,
      'allow',
    )

    // ② 受管目录的其它部分仍然拒（那是 key 与平台配置，不是技能）
    for (const p of [join(configDir, 'settings.json'), join(configDir, 'agentdeck-hooks')]) {
      assert.equal(
        (await decide('Read', { file_path: p }, workDir, hook.scriptPath)).decision,
        'deny',
        `${p} 不属于技能，仍然要拒`,
      )
    }

    // ③ 别的外部路径照旧拒——放行技能不等于放行一切
    assert.equal(
      (await decide('Bash', { command: 'ls /Users/other/task' }, workDir, hook.scriptPath))
        .decision,
      'deny',
    )
  } finally {
    await cleanup(configDir)
    await cleanup(workDir)
  }
})

test('平台资料根只读可用，相邻路径与写操作仍拒', async () => {
  const configDir = await makeTempDir('run-hooks-platform-config')
  const workDir = await makeTempDir('run-hooks-platform-work')
  const root = await makeTempDir('run-hooks-platform-read')
  const sibling = await makeTempDir('run-hooks-platform-sibling')
  try {
    const hook = await installManagedRunHook(configDir)
    const material = join(root, 'platform', 'README.md')
    await mkdir(join(root, 'platform'), { recursive: true })
    await writeFile(material, '# 平台资料\n', 'utf8')
    const env = { AGENTDECK_PLATFORM_READ_ROOTS: JSON.stringify([root]) }

    assert.equal(
      (await decide('Read', { file_path: material }, workDir, hook.scriptPath, env)).decision,
      'allow',
    )
    assert.equal(
      (await decide('Grep', { path: root, pattern: '平台' }, workDir, hook.scriptPath, env)).decision,
      'allow',
    )
    assert.equal(
      (await decide('Glob', { path: root, pattern: '**/*.md' }, workDir, hook.scriptPath, env))
        .decision,
      'allow',
    )
    assert.equal(
      (await decide('Bash', { command: `cat "${material}"` }, workDir, hook.scriptPath, env)).decision,
      'allow',
    )

    const edit = await decide('Edit', { file_path: material }, workDir, hook.scriptPath, env)
    assert.equal(edit.decision, 'deny')
    assert.match(edit.reason, /只读资料/)
    assert.equal(
      (await decide('Write', { file_path: material }, workDir, hook.scriptPath, env)).decision,
      'deny',
    )
    assert.equal(
      (
        await decide('Write', { file_path: material }, workDir, hook.scriptPath, {
          ...env,
          AGENTDECK_EXTERNAL_PATH_POLICIES: JSON.stringify([{ path: root, mode: 'write' }]),
        })
      ).decision,
      'deny',
      '外部路径的读写权限不能覆盖平台资料的只读保护',
    )
    assert.equal(
      (await decide('Read', { file_path: join(sibling, 'x.md') }, workDir, hook.scriptPath, env))
        .decision,
      'deny',
    )
    assert.equal(
      (await decide('Read', { file_path: join(root, '..', 'x.md') }, workDir, hook.scriptPath, env))
        .decision,
      'deny',
    )
    for (const command of [
      `rm ${material}`,
      `touch ${material}`,
      `cat ${material} > /tmp/copied`,
      `cp ${material} ${join(workDir, 'copied.md')}`,
    ]) {
      assert.equal(
        (await decide('Bash', { command }, workDir, hook.scriptPath, env)).decision,
        'deny',
        `${command} 不能修改平台资料`,
      )
    }

    assert.equal(
      (await decide('Read', { file_path: material }, workDir, hook.scriptPath)).decision,
      'deny',
      '没有可信的只读根时不能访问平台资料',
    )
    assert.equal(
      (
        await decide('Read', { file_path: material }, workDir, hook.scriptPath, {
          AGENTDECK_PLATFORM_READ_ROOTS: 'not-json',
        })
      ).decision,
      'deny',
      '损坏的环境变量不能扩权',
    )
  } finally {
    await cleanup(configDir)
    await cleanup(workDir)
    await cleanup(root)
    await cleanup(sibling)
  }
})

test('★★★ 分批第 76 批：hook 写进**受管配置目录**，不再写工作目录', async () => {
  const configDir = await makeTempDir('run-hooks-managed')
  const workDir = await makeTempDir('run-hooks-workdir')
  try {
    const hook = await installManagedRunHook(configDir)

    // ① 脚本落在受管目录里，**不在**工作目录里
    const script = await readFile(join(configDir, MANAGED_HOOK_SCRIPT_REL), 'utf8')
    assert.match(script, /PreToolUse|permissionDecision/u, '写进去的确实是那个 hook 脚本')
    assert.equal(hook.scriptPath, join(configDir, MANAGED_HOOK_SCRIPT_REL))
    assert.deepEqual(
      await readdir(workDir).catch(() => [] as string[]),
      [],
      '★ 工作目录里**什么都不许留**（这正是这一批的目的）',
    )

    // ② settings 片段形状：matcher 覆盖那几类工具、命令指向受管脚本、有超时
    const entry = hook.hooks.PreToolUse[0]!
    for (const tool of ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep']) {
      assert.ok(entry.matcher.includes(tool), `matcher 要含 ${tool}`)
    }
    assert.equal(entry.hooks[0]!.type, 'command')
    assert.ok(
      entry.hooks[0]!.command.includes(JSON.stringify(hook.scriptPath)),
      '命令指向受管目录里的脚本',
    )
    assert.ok(entry.hooks[0]!.timeout > 0)
  } finally {
    await cleanup(configDir)
    await cleanup(workDir)
  }
})

test('★★ 幂等：跑两次结果一致（每轮都会重写，不能抖）', async () => {
  const configDir = await makeTempDir('run-hooks-idem')
  try {
    const first = await installManagedRunHook(configDir)
    const firstScript = await readFile(join(configDir, MANAGED_HOOK_SCRIPT_REL), 'utf8')
    const second = await installManagedRunHook(configDir)
    const secondScript = await readFile(join(configDir, MANAGED_HOOK_SCRIPT_REL), 'utf8')
    assert.equal(JSON.stringify(first.hooks), JSON.stringify(second.hooks))
    assert.equal(firstScript, secondScript)
  } finally {
    await cleanup(configDir)
  }
})
