import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, test } from 'node:test'
import { parseInstallReleaseArgs, releaseCachePath } from './install-release.mjs'

describe('install:release 参数', () => {
  test('缺省装最新正式版；版本、前缀、代理和开关均可指定', () => {
    assert.deepEqual(parseInstallReleaseArgs([]), {
      version: null,
      prefix: null,
      githubProxy: undefined,
      force: false,
      keep: false,
      dryRun: false,
      help: false,
    })
    assert.deepEqual(
      parseInstallReleaseArgs([
        '--version',
        'v0.7.8',
        '--prefix=/tmp/agentdeck',
        '--github-proxy',
        '--force',
        '--keep',
        '--dry-run',
      ]),
      {
        version: 'v0.7.8',
        prefix: '/tmp/agentdeck',
        githubProxy: true,
        force: true,
        keep: true,
        dryRun: true,
        help: false,
      },
    )
    assert.equal(parseInstallReleaseArgs(['--github-proxy', 'off']).githubProxy, 'off')
    assert.equal(parseInstallReleaseArgs(['--github-proxy=https://mirror.example']).githubProxy, 'https://mirror.example')
  })

  test('缺值、空值和未知参数当场拒绝', () => {
    assert.throws(() => parseInstallReleaseArgs(['--version']), /版本号/)
    assert.throws(() => parseInstallReleaseArgs(['--version=']), /不能是空的/)
    assert.throws(() => parseInstallReleaseArgs(['--prefix', '--dry-run']), /安装目录/)
    assert.throws(() => parseInstallReleaseArgs(['--dryrun']), /不认识的参数/)
  })

  test('安装包按版本放进仓库的 .cache/releases 下', () => {
    assert.equal(
      releaseCachePath('0.8.0', '/repo'),
      path.join('/repo', '.cache', 'releases', 'agentdeck-0.8.0.tgz'),
    )
  })
})
