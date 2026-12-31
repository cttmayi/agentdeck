import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  extractMentionedPaths,
  mergeExistingMentionedPaths,
  pathExists,
  type ExternalPathAccess,
} from './external-paths.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

describe('用户提到的外部路径', () => {
  test('提取绝对路径和家目录路径，并清掉句末标点', () => {
    const text =
      '看一下 ~/Documents/产品资料.md，再读取 /tmp/exports/result.csv。' +
      '引用地址 https://example.com/not-a-path 不算。'
    assert.deepEqual(
      extractMentionedPaths(text, { platform: 'darwin', homeDir: '/Users/demo' }),
      ['/Users/demo/Documents/产品资料.md', '/tmp/exports/result.csv'],
    )
  })

  test('引号里的空格路径保持完整，重复项只留一次', () => {
    const text = '读 "/tmp/客户 资料/访谈.csv"，然后再看 `/tmp/客户 资料/访谈.csv`。'
    assert.deepEqual(
      extractMentionedPaths(text, { platform: 'darwin', homeDir: '/Users/demo' }),
      ['/tmp/客户 资料/访谈.csv'],
    )
  })

  test('工作目录内部路径不进入外部清单', () => {
    assert.deepEqual(
      extractMentionedPaths('改 /repo/app/src/main.ts 和 /repo/outside.md', {
        platform: 'darwin',
        workDir: '/repo/app',
      }),
      ['/repo/outside.md'],
    )
  })

  test('新路径默认只读，重复提及不会把已有读写降级，不存在的路径不加入', async () => {
    const existing: ExternalPathAccess[] = [{ path: '/data/input.csv', mode: 'write' }]
    assert.deepEqual(
      await mergeExistingMentionedPaths(
        existing,
        ['/data/input.csv', '/data/output.csv', '/data/missing.csv'],
        {
          platform: 'darwin',
          pathExists: async (path) => path === '/data/output.csv',
        },
      ),
      {
        paths: [
          { path: '/data/input.csv', mode: 'write' },
          { path: '/data/output.csv', mode: 'read' },
        ],
        scan: { added: ['/data/output.csv'], missing: ['/data/missing.csv'] },
      },
    )
  })

  test('存在性检查区分文件和目录，不存在时返回 false', async () => {
    const root = await makeTempDir('external-path-exists')
    try {
      const file = join(root, 'result.csv')
      const dir = join(root, '资料')
      await writeFile(file, 'ok', 'utf8')
      await mkdir(dir)
      assert.equal(await pathExists(file), true)
      assert.equal(await pathExists(dir), true)
      assert.equal(await pathExists(join(root, 'missing.csv')), false)
    } finally {
      await cleanup(root)
    }
  })

  test('路径检查超时后按不存在处理，不能阻塞聊天发送', async () => {
    const result = await pathExists('\\\\server\\share\\report.csv', {
      platform: 'win32',
      timeoutMs: 5,
      stat: () => new Promise(() => {}),
    })
    assert.equal(result, false)
  })

  test('Windows 盘符路径按注入的平台归一', () => {
    assert.deepEqual(
      extractMentionedPaths('读取 "C:\\客户 资料\\report.csv"。', {
        platform: 'win32',
        homeDir: 'C:\\Users\\demo',
      }),
      ['C:\\客户 资料\\report.csv'],
    )
  })

  test('Windows UNC 网络路径支持无空格和引号内的空格路径', () => {
    const barePath = '\\\\server\\share\\report.csv'
    const spacedPath = '\\\\files\\team\\客户 资料\\report.csv'
    assert.deepEqual(
      extractMentionedPaths(`读取 ${barePath}，再看 "${spacedPath}"。`, {
        platform: 'win32',
        homeDir: 'C:\\Users\\demo',
      }),
      [barePath, spacedPath],
    )
  })

  test('UNC 路径只按 Windows 路径语义识别', () => {
    const uncPath = '\\\\server\\share\\report.csv'
    assert.deepEqual(extractMentionedPaths(`读取 ${uncPath}`, { platform: 'darwin' }), [])
  })
})
