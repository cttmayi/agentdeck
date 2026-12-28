import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const checkWorkflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8')
const releaseWorkflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')
const probesWorkflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'probes.yml'), 'utf8')

function jobBlock(workflow, name) {
  const matched = new RegExp(`^  ${name}:\\n`, 'm').exec(workflow)
  if (matched === null) return null
  const rest = workflow.slice(matched.index + matched[0].length)
  const next = /^  [A-Za-z0-9_-]+:\n/m.exec(rest)
  return next === null ? rest : rest.slice(0, next.index)
}

function runCommands(workflow) {
  return [...workflow.matchAll(/^\s+run:\s*(.+)$/gm)].map((matched) => matched[1]?.trim() ?? '')
}

test('check workflow 是稳定可复用门禁，只跑核心浏览器冒烟与 Windows 真 OS 冒烟', () => {
  assert.match(checkWorkflow, /^  workflow_call:/m)
  const core = jobBlock(checkWorkflow, 'browser-core-smoke')
  assert.ok(core, '缺少 browser-core-smoke job')
  assert.match(core, /runs-on: ubuntu-latest/)
  assert.ok(runCommands(core).includes('pnpm run probe:core'))
  assert.ok(!runCommands(core).includes('pnpm run probe:layout'), '完整 layout 探针不能进入 PR 门禁')
  assert.ok(!runCommands(core).includes('pnpm run probe:remote'), '完整 remote 探针不能进入 PR 门禁')
  assert.match(core, /if: failure\(\)/)
  assert.match(core, /\.cache\/browser-core-probe\/report\.json/)
  assert.ok(
    core.indexOf('pnpm run probe:core') < core.indexOf('Upload browser core diagnostics'),
    '核心探针诊断上传必须排在探针之后',
  )

  const windows = jobBlock(checkWorkflow, 'windows-smoke')
  assert.ok(windows, '缺少 windows-smoke job')
  assert.match(windows, /runs-on: windows-latest/)
  assert.ok(runCommands(windows).includes('pnpm run windows:smoke'))
})

test('check workflow 固定覆盖 Ubuntu/Windows 与 Node 22/24 的最低支持矩阵', () => {
  const check = jobBlock(checkWorkflow, 'check')
  assert.ok(check, '缺少跨平台 check job')
  assert.match(check, /runs-on: \$\{\{ matrix\.os \}\}/)
  assert.match(check, /- os: ubuntu-latest\s+node: '22\.17\.0'/)
  assert.match(check, /- os: windows-latest\s+node: '22\.17\.0'/)
  assert.match(check, /- os: ubuntu-latest\s+node: '24'/)
  assert.match(check, /- os: windows-latest\s+node: '24'/)
  assert.match(check, /pnpm run check/)
})

test('完整历史探针每天定时运行，两套都跑完后再决定失败', () => {
  assert.match(probesWorkflow, /^  schedule:/m)
  assert.match(probesWorkflow, /^  workflow_dispatch:/m)
  const probes = jobBlock(probesWorkflow, 'probes')
  assert.ok(probes, '缺少 probes job')
  assert.equal((probes.match(/continue-on-error: true/g) ?? []).length, 2)
  assert.ok(runCommands(probes).includes('pnpm run probe:layout'))
  assert.ok(runCommands(probes).includes('pnpm run probe:remote'))
  assert.match(probes, /steps\.layout\.outcome == 'failure' \|\| steps\.remote\.outcome == 'failure'/)
  assert.match(probes, /\.cache\/layout-probe\/report\.json/)
  assert.match(probes, /\.cache\/remote-ui-probe\/report\.json/)
  assert.ok(
    probes.indexOf('pnpm run probe:layout') < probes.indexOf('pnpm run probe:remote') &&
      probes.indexOf('pnpm run probe:remote') < probes.indexOf('Upload full probe diagnostics') &&
      probes.indexOf('Upload full probe diagnostics') < probes.indexOf('Report full probe failures'),
    '两套完整探针、诊断上传与最终失败必须按顺序排列',
  )
})

test('release workflow 必须等待完整门禁，且先验证安装包再创建 Release', () => {
  const gate = /^  gate:\n([\s\S]*?)^  release:/m.exec(releaseWorkflow)?.[1]
  assert.ok(gate, '缺少 gate job')
  assert.match(gate, /uses: \.\/\.github\/workflows\/check\.yml/)
  assert.match(releaseWorkflow, /^  release:\n    needs: gate/m)
  assert.match(releaseWorkflow, /pnpm run verify:release/)
  assert.ok(
    releaseWorkflow.indexOf('Verify staged package installs and starts') <
      releaseWorkflow.indexOf('Create draft release and upload assets'),
    '安装与启动冒烟必须排在发布之前',
  )
  assert.match(releaseWorkflow, /node scripts\/gh-retry\.mjs release create/)
  assert.match(releaseWorkflow, /node scripts\/gh-retry\.mjs release upload/)
  assert.match(releaseWorkflow, /node scripts\/gh-retry\.mjs release edit/)
  assert.doesNotMatch(
    releaseWorkflow,
    /^\s+gh release (?:create|upload|edit)/m,
    'Release 网络操作必须经过有限重试包装器',
  )
  assert.doesNotMatch(
    releaseWorkflow,
    /^permissions:\n  contents: write/m,
    'contents: write 只能授予真正发布 Release 的 job',
  )
})
