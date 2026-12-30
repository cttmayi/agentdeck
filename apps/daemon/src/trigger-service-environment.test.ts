import assert from 'node:assert/strict'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  TriggerDependencyInstallError,
  TriggerDependencyManager,
  detectTriggerServiceEnvironment,
  isolatedTriggerServiceEnvironment,
  triggerServicePythonExecutable,
} from './trigger-service-environment.ts'
import { TriggerServiceStore } from './trigger-services-store.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

interface PackageOptions {
  runtime?: 'node' | 'python'
  dependencies?: boolean
  requirements?: boolean
}

async function writePackage(root: string, options: PackageOptions = {}): Promise<void> {
  const runtime = options.runtime ?? 'node'
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify({
    schemaVersion: 5,
    protocolVersion: 1,
    id: 'dependency-service',
    name: '依赖隔离测试',
    version: '1.0.0',
    description: '验证独立依赖环境。',
    configSchema: 'config.schema.json',
    runtime,
    permissions: { network: [], secrets: [], filesystem: 'service-data' },
  }), 'utf8')
  await writeFile(join(root, 'config.schema.json'), JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {},
  }), 'utf8')
  await writeFile(join(root, 'src', runtime === 'python' ? 'main.py' : 'index.mjs'), '', 'utf8')
  if (runtime === 'node' && options.dependencies === true) {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'dependency-service',
      private: true,
      dependencies: { 'local-library': 'file:./vendor/local-library' },
    }), 'utf8')
  }
  if (runtime === 'python' && options.requirements === true) {
    await writeFile(join(root, 'requirements.txt'), '# test dependency\nlocal-library==1.0.0\n', 'utf8')
  }
}

test('依赖声明按运行时识别，空声明与纯注释不要求安装', async () => {
  const root = await makeTempDir('trigger-dependency-detect')
  try {
    await writePackage(root)
    assert.equal((await detectTriggerServiceEnvironment(root, 'node')).dependencyState, 'none')
    await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { demo: '1.0.0' } }), 'utf8')
    assert.deepEqual(await detectTriggerServiceEnvironment(root, 'node'), {
      dependencyState: 'required',
      dependencyFile: 'package.json',
      installedAt: null,
      lastError: null,
      logTail: '',
    })

    await writePackage(root, { runtime: 'python' })
    assert.equal((await detectTriggerServiceEnvironment(root, 'python')).dependencyState, 'none')
    await writeFile(join(root, 'requirements.txt'), '# comment only\n\n', 'utf8')
    assert.equal((await detectTriggerServiceEnvironment(root, 'python')).dependencyState, 'none')
    await writeFile(join(root, 'requirements.txt'), '# comment\ndemo==1.0.0\n', 'utf8')
    assert.equal((await detectTriggerServiceEnvironment(root, 'python')).dependencyState, 'required')
  } finally {
    await cleanup(root)
  }
})

test('Python 解释器路径按平台落在服务自己的 .venv', () => {
  const root = join('data', 'service', 'package')
  assert.equal(
    triggerServicePythonExecutable(root, 'linux'),
    join(root, '.venv', 'bin', 'python'),
  )
  assert.equal(
    triggerServicePythonExecutable(root, 'win32'),
    join(root, '.venv', 'Scripts', 'python.exe'),
  )
})

test('隔离环境移除外部模块搜索路径并固定缓存到服务目录', () => {
  const env = isolatedTriggerServiceEnvironment({
    NODE_PATH: '/global/node_modules',
    NODE_OPTIONS: '--require=/global/hook.js',
    PYTHONPATH: '/global/python',
    PYTHONHOME: '/global/python-home',
    PYTHONUSERBASE: '/global/user-base',
    PIP_TARGET: '/global/pip-target',
    PIP_PREFIX: '/global/pip-prefix',
    PIP_USER: '1',
    VIRTUAL_ENV: '/global/venv',
    npm_config_cache: '/service/cache',
  })
  assert.equal(env.NODE_PATH, undefined)
  assert.equal(env.NODE_OPTIONS, undefined)
  assert.equal(env.PYTHONPATH, undefined)
  assert.equal(env.PYTHONHOME, undefined)
  assert.equal(env.PYTHONUSERBASE, undefined)
  assert.equal(env.PIP_TARGET, undefined)
  assert.equal(env.PIP_PREFIX, undefined)
  assert.equal(env.PIP_USER, undefined)
  assert.equal(env.VIRTUAL_ENV, undefined)
  assert.equal(env.PYTHONNOUSERSITE, '1')
  assert.equal(env.npm_config_cache, '/service/cache')
})

test('Node 服务在独立 node_modules 中安装本地依赖，不借用 AgentDeck 依赖', async () => {
  const dataDir = await makeTempDir('trigger-node-dependency-data')
  const sourceDir = await makeTempDir('trigger-node-dependency-source')
  try {
    await writePackage(sourceDir, { dependencies: true })
    await mkdir(join(sourceDir, 'vendor', 'local-library'), { recursive: true })
    await writeFile(join(sourceDir, 'vendor', 'local-library', 'package.json'), JSON.stringify({
      name: 'local-library',
      version: '1.0.0',
      main: 'index.cjs',
    }), 'utf8')
    await writeFile(
      join(sourceDir, 'vendor', 'local-library', 'index.cjs'),
      'module.exports = { value: "isolated" }\n',
      'utf8',
    )
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    const installed = await store.installPackage(sourceDir)
    assert.equal(installed.service.environment.dependencyState, 'required')
    assert.equal(installed.service.enabled, false)
    await assert.rejects(
      store.patchService('dependency-service', { enabled: true }),
      /请先安装运行依赖/,
    )

    const manager = new TriggerDependencyManager(store, { timeoutMs: 60_000 })
    const ready = await manager.install('dependency-service')
    assert.equal(ready.environment.dependencyState, 'ready')
    assert.ok(ready.environment.installedAt !== null)
    assert.equal(ready.environment.dependencyFile, 'package.json')
    const dependencyDir = join(store.packageDir('dependency-service'), 'node_modules', 'local-library')
    assert.equal(JSON.parse(await readFile(join(dependencyDir, 'package.json'), 'utf8')).name, 'local-library')
    assert.match(await readFile(join(dependencyDir, 'index.cjs'), 'utf8'), /isolated/)
    assert.equal((await store.patchService('dependency-service', { enabled: true })).enabled, true)
  } finally {
    await cleanup(dataDir)
    await cleanup(sourceDir)
  }
})

test('Python 依赖使用系统 Python 创建服务专属 .venv，并由该解释器安装', async () => {
  const dataDir = await makeTempDir('trigger-python-dependency-data')
  const sourceDir = await makeTempDir('trigger-python-dependency-source')
  try {
    await writePackage(sourceDir, { runtime: 'python', requirements: true })
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    await store.installPackage(sourceDir)
    const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }> = []
    const manager = new TriggerDependencyManager(store, {
      pythonPath: 'system-python',
      platform: 'linux',
      run: async (command, args, options) => {
        calls.push({ command, args, env: options.env, cwd: options.cwd })
        if (args[0] === '-m' && args[1] === 'venv') {
          const executable = triggerServicePythonExecutable(options.cwd, 'linux')
          await mkdir(join(executable, '..'), { recursive: true })
          await writeFile(executable, '')
        }
        return { code: 0, signal: null, output: 'ok\n', error: null }
      },
    })

    const ready = await manager.install('dependency-service')
    assert.equal(ready.environment.dependencyState, 'ready')
    assert.equal(calls.length, 2)
    assert.equal(calls[0]!.command, 'system-python')
    assert.deepEqual(calls[0]!.args, ['-m', 'venv', join(store.packageDir('dependency-service'), '.venv')])
    assert.equal(calls[1]!.command, triggerServicePythonExecutable(store.packageDir('dependency-service'), 'linux'))
    assert.deepEqual(calls[1]!.args, [
      '-m',
      'pip',
      'install',
      '--disable-pip-version-check',
      '--no-input',
      '-r',
      'requirements.txt',
    ])
    assert.equal(calls[0]!.env.PYTHONPATH, undefined)
    assert.equal(calls[0]!.env.PYTHONNOUSERSITE, '1')
    assert.equal(calls[0]!.env.PIP_CACHE_DIR, join(store.packageDir('dependency-service'), '.pip-cache'))
    await access(triggerServicePythonExecutable(store.packageDir('dependency-service'), 'linux'))
  } finally {
    await cleanup(dataDir)
    await cleanup(sourceDir)
  }
})

test('依赖安装失败保留日志和失败状态，下一次安装会清理旧环境', async () => {
  const dataDir = await makeTempDir('trigger-dependency-failure-data')
  const sourceDir = await makeTempDir('trigger-dependency-failure-source')
  try {
    await writePackage(sourceDir, { dependencies: true })
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    await store.installPackage(sourceDir)
    let attempts = 0
    const manager = new TriggerDependencyManager(store, {
      npmPath: 'npm-test',
      run: async (_command, _args, options) => {
        attempts += 1
        if (attempts === 1) {
          return { code: 1, signal: null, output: 'npm ERR! missing package\n', error: null }
        }
        await assert.rejects(access(join(options.cwd, 'node_modules', 'stale.txt')))
        await mkdir(join(options.cwd, 'node_modules'), { recursive: true })
        return { code: 0, signal: null, output: 'installed\n', error: null }
      },
    })

    await assert.rejects(
      manager.install('dependency-service'),
      (error: unknown) => error instanceof TriggerDependencyInstallError
        && error.message.includes('依赖安装失败'),
    )
    const failed = store.get('dependency-service')!
    assert.equal(failed.environment.dependencyState, 'failed')
    assert.match(failed.environment.lastError ?? '', /依赖安装失败/)
    assert.match(failed.environment.logTail, /missing package/)

    const packageDir = store.packageDir('dependency-service')
    await mkdir(join(packageDir, 'node_modules'), { recursive: true })
    await writeFile(join(packageDir, 'node_modules', 'stale.txt'), 'old')
    const ready = await manager.install('dependency-service')
    assert.equal(ready.environment.dependencyState, 'ready')
    assert.equal(attempts, 2)
  } finally {
    await cleanup(dataDir)
    await cleanup(sourceDir)
  }
})

test('更新服务包不复制旧依赖目录，并要求重新安装依赖', async () => {
  const dataDir = await makeTempDir('trigger-update-environment-data')
  const sourceDir = await makeTempDir('trigger-update-environment-source')
  try {
    await writePackage(sourceDir, { dependencies: true })
    for (const directory of ['node_modules', '.venv', '.npm-cache', '.pip-cache', '__pycache__']) {
      await mkdir(join(sourceDir, directory), { recursive: true })
      await writeFile(join(sourceDir, directory, 'stale.txt'), 'old')
    }
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    const installed = await store.installPackage(sourceDir)
    for (const directory of ['node_modules', '.venv', '.npm-cache', '.pip-cache', '__pycache__']) {
      await assert.rejects(access(join(store.packageDir(installed.service.id), directory)))
    }
    await store.updateEnvironment(installed.service.id, {
      ...installed.service.environment,
      dependencyState: 'ready',
      installedAt: Date.now(),
    })
    await store.patchService(installed.service.id, { enabled: true })

    const updated = await store.installPackage(sourceDir, {}, { replace: true })
    assert.equal(updated.updated, true)
    assert.equal(updated.service.enabled, false)
    assert.equal(updated.service.environment.dependencyState, 'required')
    assert.equal(updated.service.environment.installedAt, null)
  } finally {
    await cleanup(dataDir)
    await cleanup(sourceDir)
  }
})
