import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon, type DaemonOptions } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const backend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('远端目录测试不执行智能体任务')
  },
} as never

async function start(root: string, profile?: string) {
  const options: DaemonOptions = {
    dataDir: join(root, 'data'),
    workRoot: join(root, 'work'),
    port: 0,
    fsync: false,
    backend,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
    ...(profile === undefined ? {} : { profile }),
  }
  return startDaemon(options)
}

describe('remote directory HTTP boundary', () => {
  test('the route exists only in the remote profile', async () => {
    const root = await makeTempDir('remote-directory-off')
    const daemon = await start(root)
    try {
      const response = await fetch(`${daemon.url}/api/remote-directory`)
      assert.equal(response.status, 404)
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })

  test('remote profile serves loopback pages and rejects other origins', async () => {
    const root = await makeTempDir('remote-directory-on')
    const daemon = await start(root, 'remote')
    try {
      const allowed = await fetch(`${daemon.url}/api/remote-directory`, {
        headers: { Origin: 'http://127.0.0.1:4517' },
      })
      assert.equal(allowed.status, 200)
      assert.equal(
        allowed.headers.get('access-control-allow-origin'),
        'http://127.0.0.1:4517',
      )
      assert.equal(allowed.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await allowed.json(), { schemaVersion: 1, skills: [], agents: [] })

      const preflight = await fetch(`${daemon.url}/api/remote-directory`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:4517',
          'Access-Control-Request-Method': 'GET',
        },
      })
      assert.equal(preflight.status, 204)
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:4517')

      for (const origin of ['https://example.com', 'http://127.0.0.1.evil.example']) {
        const denied = await fetch(`${daemon.url}/api/remote-directory`, {
          headers: { Origin: origin },
        })
        assert.equal(denied.status, 403)
        assert.equal(denied.headers.get('access-control-allow-origin'), null)
      }
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })

  test('installing a remote agent also installs its missing shared skills locally', async () => {
    const sourceRoot = await makeTempDir('remote-agent-source')
    const targetRoot = await makeTempDir('remote-agent-target')
    const source = await start(sourceRoot, 'remote')
    const target = await start(targetRoot)
    try {
      const skillResponse = await fetch(`${source.url}/api/skills`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          skills: [
            {
              name: 'remote-skill',
              body: '# Remote skill\n\nUse this bundled skill.',
              files: { 'scripts/check.sh': '#!/bin/sh\necho ok\n' },
            },
          ],
        }),
      })
      assert.equal(skillResponse.status, 201)
      const skillResult = (await skillResponse.json()) as {
        installed: Array<{ id: string; name: string }>
      }
      const sourceSkill = skillResult.installed[0]!

      const agentResponse = await fetch(`${source.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Remote analyst',
          instructions: 'Use the attached skill when analyzing data.',
          skillIds: [sourceSkill.id],
        }),
      })
      assert.equal(agentResponse.status, 201)

      const packageResponse = await fetch(
        `${source.url}/api/remote-directory/agents/${encodeURIComponent('Remote analyst')}`,
      )
      assert.equal(packageResponse.status, 200)
      const packageData = (await packageResponse.json()) as {
        name: string
        files: Record<string, string>
        executable: string[]
      }
      assert.equal(packageData.files['skills/remote-skill/SKILL.md'], '# Remote skill\n\nUse this bundled skill.')

      const installResponse = await fetch(`${target.url}/api/agents/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: {
            kind: 'payload',
            name: packageData.name,
            files: packageData.files,
            executable: packageData.executable,
            sourceRef: `remote:${packageData.name}`,
          },
          name: packageData.name,
        }),
      })
      assert.equal(installResponse.status, 201)
      const installedAgent = (await installResponse.json()) as {
        agent: { id: string; skillIds: string[] }
      }

      const skills = (await (await fetch(`${target.url}/api/skills`)).json()) as {
        skills: Array<{ id: string; name: string; body: string; files?: Record<string, string> }>
      }
      const syncedSkill = skills.skills.find((skill) => skill.name === 'remote-skill')
      assert.ok(syncedSkill, '本地技能库应同步出现远端智能体携带的技能')
      assert.match(syncedSkill.body, /Use this bundled skill/)
      assert.equal(syncedSkill.files?.['scripts/check.sh'], '#!/bin/sh\necho ok\n')
      assert.deepEqual(installedAgent.agent.skillIds, [syncedSkill.id])
    } finally {
      await target.close()
      await source.close()
      await cleanup(targetRoot)
      await cleanup(sourceRoot)
    }
  })
})
