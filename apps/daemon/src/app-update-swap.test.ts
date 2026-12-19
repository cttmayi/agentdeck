import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  AppUpdateSwapError,
  performAppUpdateSwap,
  validateAppUpdatePlan,
  type AppUpdatePlan,
} from './app-update-swap.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

async function fixture(root: string): Promise<{ plan: AppUpdatePlan; oldModules: string }> {
  const installRoot = join(root, 'install')
  const stagingRoot = join(root, '.install.update')
  const stagedPackageRoot = join(stagingRoot, 'package')
  const backupRoot = join(root, '.install.backup')
  await mkdir(join(installRoot, 'node_modules'), { recursive: true })
  await mkdir(join(root, 'data/app-update/tx'), { recursive: true })
  await writeFile(join(installRoot, 'marker.txt'), 'old')
  await writeFile(join(installRoot, 'node_modules/keep.txt'), 'native-optional')
  await mkdir(join(stagedPackageRoot, 'dist'), { recursive: true })
  await writeFile(join(stagedPackageRoot, 'marker.txt'), 'new')
  await writeFile(join(stagedPackageRoot, 'dist/agentdeck.mjs'), '// new\n')
  return {
    oldModules: 'native-optional',
    plan: {
      schemaVersion: 1,
      pid: 12345,
      installRoot,
      stagingRoot,
      stagedPackageRoot,
      backupRoot,
      transactionDir: join(root, 'data/app-update/tx'),
      dataDir: join(root, 'data'),
      nodePath: process.execPath,
      entryPath: join(installRoot, 'dist/agentdeck.mjs'),
      execArgv: [],
      args: ['--no-open'],
      cwd: root,
      oldVersion: '0.8.0',
      targetVersion: '0.8.1',
      logPath: join(root, 'data/update.log'),
      resultPath: join(root, 'data/last-result.json'),
      readyPath: join(root, 'data/app-update/tx/ready.json'),
    },
  }
}

describe('app update swap', () => {
  test('等旧 daemon 退出后原子替换安装目录，并保留 node_modules', async () => {
    const root = await makeTempDir('app-update-swap-ok')
    try {
      const { plan } = await fixture(root)
      let waitedPid = 0
      let spawned = 0
      const spawnOptions: { requireReady: boolean }[] = []
      await performAppUpdateSwap(plan, {
        waitForExit: async (pid) => {
          waitedPid = pid
        },
        spawnDaemon: async (_plan, options) => {
          spawned += 1
          spawnOptions.push(options)
        },
      })
      assert.equal(waitedPid, 12345)
      assert.equal(spawned, 1)
      assert.deepEqual(spawnOptions, [{ requireReady: true }])
      assert.equal(await readFile(join(plan.installRoot, 'marker.txt'), 'utf8'), 'new')
      assert.equal(
        await readFile(join(plan.installRoot, 'node_modules/keep.txt'), 'utf8'),
        'native-optional',
      )
      assert.equal(await exists(plan.backupRoot), false)
      assert.equal(await exists(plan.stagingRoot), false)
      assert.equal(await exists(plan.stagingRoot), false)
    } finally {
      await cleanup(root)
    }
  })

  test('新 daemon 启动失败时恢复旧文件并重新启动旧 daemon', async () => {
    const root = await makeTempDir('app-update-swap-rollback')
    try {
      const { plan } = await fixture(root)
      let spawned = 0
      const spawnOptions: { requireReady: boolean }[] = []
      await assert.rejects(
        () =>
          performAppUpdateSwap(plan, {
            waitForExit: async () => {},
            spawnDaemon: async (_plan, options) => {
              spawned += 1
              spawnOptions.push(options)
              if (spawned === 1) throw new AppUpdateSwapError('spawn_failed', 'new failed')
            },
          }),
        (err: unknown) =>
          err instanceof AppUpdateSwapError &&
          err.code === 'spawn_failed' &&
          /旧版本文件与 daemon 已恢复/.test(err.message),
      )
      assert.equal(spawned, 2, '第一次启动新版失败，第二次应启动恢复后的旧版')
      assert.deepEqual(spawnOptions, [{ requireReady: true }, { requireReady: false }])
      assert.equal(await readFile(join(plan.installRoot, 'marker.txt'), 'utf8'), 'old')
      assert.equal(
        await readFile(join(plan.installRoot, 'node_modules/keep.txt'), 'utf8'),
        'native-optional',
      )
      assert.equal(await exists(plan.backupRoot), false)
    } finally {
      await cleanup(root)
    }
  })

  test('默认启动路径会等新 daemon 写入就绪标记', async () => {
    const root = await makeTempDir('app-update-swap-ready')
    try {
      const { plan } = await fixture(root)
      await writeFile(
        join(plan.stagedPackageRoot, 'dist/agentdeck.mjs'),
        [
          "import { writeFile } from 'node:fs/promises'",
          'await new Promise((resolve) => setTimeout(resolve, 200))',
          'await writeFile(process.env.AGENTDECK_UPDATE_READY_FILE, "ready")',
          '',
        ].join('\n'),
      )
      await performAppUpdateSwap(plan, { waitForExit: async () => {} })
      assert.equal(await readFile(plan.readyPath, 'utf8'), 'ready')
      assert.equal(await readFile(join(plan.installRoot, 'marker.txt'), 'utf8'), 'new')
    } finally {
      await cleanup(root)
    }
  })

  test('更新计划必须是固定 schema、绝对路径和字符串数组', () => {
    assert.throws(() => validateAppUpdatePlan({ schemaVersion: 2 }), /版本/)
    assert.throws(
      () =>
        validateAppUpdatePlan({
          schemaVersion: 1,
          pid: 1,
          installRoot: 'relative',
          stagingRoot: '/tmp/stage',
          stagedPackageRoot: '/tmp/stage/package',
          backupRoot: '/tmp/backup',
          transactionDir: '/tmp/data/app-update/tx',
          dataDir: '/tmp/data',
          nodePath: '/usr/bin/node',
          entryPath: '/tmp/install/dist/agentdeck.mjs',
          execArgv: [],
          args: [],
          cwd: '/tmp',
          oldVersion: '1.0.0',
          targetVersion: '1.0.1',
          logPath: '/tmp/log',
          resultPath: '/tmp/result',
          readyPath: '/tmp/data/app-update/tx/ready.json',
        }),
      /installRoot/,
    )
  })

  test('更新计划只允许在声明的安装和暂存位置之间替换', async () => {
    const root = await makeTempDir('app-update-swap-plan')
    try {
      const { plan } = await fixture(root)
      assert.deepEqual(validateAppUpdatePlan(plan), plan)
      assert.throws(
        () => validateAppUpdatePlan({ ...plan, entryPath: join(root, 'elsewhere/agentdeck.mjs') }),
        /入口/,
      )
      assert.throws(
        () => validateAppUpdatePlan({ ...plan, stagingRoot: join(root, 'elsewhere/.install.update') }),
        /同父级/,
      )
      assert.throws(
        () => validateAppUpdatePlan({ ...plan, logPath: join(root, 'elsewhere/update.log') }),
        /日志/,
      )
    } finally {
      await cleanup(root)
    }
  })
})
