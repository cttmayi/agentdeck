import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  REQUIRED_PACKAGE_FILES,
  daemonSmokeArgs,
  installedCommandPath,
  installedPackageDirectory,
  parseVerifyReleaseArgs,
  versionFromTarball,
} from './verify-release.mjs'

test('verify:release 要求安装包带 daemon、MCP 和更新助手入口', () => {
  assert.deepEqual(REQUIRED_PACKAGE_FILES, [
    'dist/agentdeck.mjs',
    'dist/agentdeck-mcp.mjs',
    'dist/agentdeck-update.mjs',
    'dist/index.html',
  ])
})

test('verify:release 参数必须带安装包，并接受版本与 --keep', () => {
  assert.deepEqual(parseVerifyReleaseArgs(['--tarball', 'agentdeck-0.9.6.tgz', '--keep']), {
    tarball: 'agentdeck-0.9.6.tgz',
    version: null,
    keep: true,
    help: false,
  })
  assert.equal(parseVerifyReleaseArgs(['--help']).help, true)
  assert.throws(() => parseVerifyReleaseArgs([]), /缺少 --tarball/)
  assert.throws(() => parseVerifyReleaseArgs(['--wat']), /不认识的参数/)
})

test('verify:release 从 tarball 文件名读取语义化版本', () => {
  assert.equal(versionFromTarball('/tmp/agentdeck-0.9.6.tgz'), '0.9.6')
  assert.equal(versionFromTarball('agentdeck-1.0.0-rc.1.tgz'), '1.0.0-rc.1')
  assert.equal(versionFromTarball('other-0.9.6.tgz'), null)
  assert.equal(versionFromTarball('agentdeck-latest.tgz'), null)
})

test('verify:release 按平台定位临时 npm 安装产物', () => {
  assert.equal(installedPackageDirectory('/tmp/prefix', 'linux'), '/tmp/prefix/lib/node_modules/agentdeck')
  assert.equal(installedPackageDirectory('C:\\temp\\prefix', 'win32'), 'C:\\temp\\prefix\\node_modules\\agentdeck')
  assert.equal(installedCommandPath('/tmp/prefix', 'linux'), '/tmp/prefix/bin/agentdeck')
  assert.equal(installedCommandPath('C:\\temp\\prefix', 'win32'), 'C:\\temp\\prefix\\agentdeck.cmd')
})

test('verify:release 的 daemon 冒烟参数不使用使用者默认目录且不自动开浏览器', () => {
  const root = path.join(path.parse(process.cwd()).root, 'tmp', 'smoke')
  const executable = path.join(root, 'node')
  const args = daemonSmokeArgs({ root, port: 4599, executable })
  assert.deepEqual(args, [
    '--port',
    '4599',
    '--data-dir',
    path.join(root, 'data'),
    '--work-root',
    path.join(root, 'workspaces'),
    '--skills-root',
    path.join(root, 'skills'),
    '--skills-mine-root',
    path.join(root, 'skills-mine'),
    '--asr-root',
    path.join(root, 'asr'),
    '--settings',
    path.join(root, 'settings.json'),
    '--no-open',
    '--runtime-key',
    'generic',
    '--executable',
    executable,
  ])
})
