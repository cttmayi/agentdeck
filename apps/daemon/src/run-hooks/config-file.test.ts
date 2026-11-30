import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from '../testing/tmp.ts'
import { copyIfChanged, writeIfChanged } from './config-file.ts'

/**
 * ★★ D412：**并发 run 共用一份受管 home 时，平台的写入必须"相同就不写 + 原子"**。
 *
 * 背景：使用者要"同一个 agent 共有配置"，所以受管 home 从"每个 run 一份"改回
 * **（工作目录, agent）一份**；两条 run 并发时会同时同步同一份 home。内容对同一个
 * agent 是相同的，所以真正要防的只有两件事：
 *   ① **重复写**（会让 CLI 在启动瞬间读到被截断的文件）；
 *   ② **非原子写**（`writeFile` / `copyFile` 都是"截断再写"，读者可能读到半个 JSON/TOML）。
 */
describe('★★ D412：相同内容不写、写则原子（并发共用 home 的前提）', () => {
  test('writeIfChanged：内容相同 ⇒ 不写（mtime 不变）；不同 ⇒ 原子替换', async () => {
    const dir = await makeTempDir('config-file')
    try {
      const path = join(dir, 'settings.json')
      assert.equal(await writeIfChanged(path, '{"a":1}\n'), true, '第一写要真的写')
      const first = (await stat(path)).mtimeMs
      assert.equal(await writeIfChanged(path, '{"a":1}\n'), false, '内容相同 ⇒ 不写')
      assert.equal((await stat(path)).mtimeMs, first, 'mtime 不该变（否则 CLI 会以为配置变了）')
      assert.equal(await writeIfChanged(path, '{"a":2}\n'), true, '内容变了 ⇒ 写')
      assert.equal(await readFile(path, 'utf8'), '{"a":2}\n')
      // 原子写会留下临时文件吗？
      const { readdir } = await import('node:fs/promises')
      assert.deepEqual(await readdir(dir), ['settings.json'], '不该留下 .tmp 残渣')
    } finally {
      await cleanup(dir)
    }
  })

  test('copyIfChanged：内容相同 ⇒ 不拷；不同 ⇒ 拷过去（原子）', async () => {
    const dir = await makeTempDir('config-copy')
    try {
      const src = join(dir, 'auth.json')
      const target = join(dir, 'home', 'auth.json')
      await mkdir(join(dir, 'home'), { recursive: true })
      await writeFile(src, '{"OPENAI_API_KEY":"sk-1"}\n', 'utf8')
      assert.equal(await copyIfChanged(src, target), true, '第一次要拷')
      assert.equal(await readFile(target, 'utf8'), '{"OPENAI_API_KEY":"sk-1"}\n')
      assert.equal(await copyIfChanged(src, target), false, '内容相同 ⇒ 不拷')
      await writeFile(src, '{"OPENAI_API_KEY":"sk-2"}\n', 'utf8')
      assert.equal(await copyIfChanged(src, target), true, '源变了 ⇒ 拷')
      assert.equal(await readFile(target, 'utf8'), '{"OPENAI_API_KEY":"sk-2"}\n')
    } finally {
      await cleanup(dir)
    }
  })
})
