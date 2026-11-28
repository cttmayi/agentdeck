/**
 * **附件落盘**（D337）：引用对话 / 上传文件 / 上传目录，一条通道。
 *
 * 这一组判据钉四件事（每条都反着验过）：
 *   ① **两个分支点**：`quote` = 转换（从库里读那几轮）、`file` / `dir` = 复制（按字节写）；
 *   ② **边界**：文件名只取最后一段、目录里的每个子段单独过守卫、落点必须在
 *      `attachments/` 下、同名 `-2` 绝不覆盖、上限整单拒；
 *   ③ `dir` **保留子路径**（使用者 2026-11 定：不拍平）；
 *   ④ **校验不信任客户端**：`verifyAttachments` 只认 `attachments/` 下真实存在的路径。
 *
 * ⚠️ 真文件系统（仓库内 `.cache/test-tmp`），不碰任何 CLI（NFR-T-01）。
 *
 * ⚠️ 这个文件吸收了原 `workdir-upload.test.ts` 的全部判据：那个模块（`writeWorkDirUpload`）
 *   在 D337 里被本模块取代（上传不再是"另一个功能"，而是附件的一种 kind）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  ATTACHMENTS_DIR,
  FILES_DIR,
  looksBinary,
  safeUploadName,
  UPLOAD_MAX_FILES,
  verifyAttachments,
  writeAttachment,
} from './attachments.ts'
import { FileStore } from '@agentdeck/store-file'
import { wsId } from '@agentdeck/domain/testing'
import type { Store } from '@agentdeck/domain'

let workDir = ''
/** 工作根（★ D347：引用那一路要它算“原对话的工作目录”；本文件只测 file/dir，给个真目录即可）。 */
let workRoot = ''
let store: Store

before(async () => {
  workDir = await makeTempDir('attach')
  workRoot = await makeTempDir('attach-root')
  store = (await FileStore.open({ dataDir: join(workDir, 'state'), fsync: false })) as unknown as Store
})
after(async () => {
  await cleanup(workDir)
})

const b64 = (text: string | Buffer): string =>
  (typeof text === 'string' ? Buffer.from(text, 'utf8') : text).toString('base64')

const exists = (p: string): Promise<boolean> =>
  stat(join(workDir, p)).then(
    () => true,
    () => false,
  )

describe('附件落盘：文件（复制）', () => {
  test('★★★ 写进 attachments/files/，且**逐字节等于**上传内容（二进制也要，含 NUL）', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0xff, 0x00, 0x02])
    const res = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: {
        kind: 'file',
        files: [
          { name: 'notes.md', base64: b64('# 笔记\n') },
          { name: 'shot.png', base64: b64(png) },
        ],
      },
    })
    assert.equal(res.ok, true, JSON.stringify(res))
    if (res.ok !== true) return
    assert.deepEqual(
      res.attachments.map((a) => a.files[0]).sort(),
      [`${FILES_DIR}/notes.md`, `${FILES_DIR}/shot.png`],
    )
    assert.equal(await readFile(join(workDir, FILES_DIR, 'notes.md'), 'utf8'), '# 笔记\n')
    const bin = await readFile(join(workDir, FILES_DIR, 'shot.png'))
    assert.deepEqual([...bin], [...png], '二进制必须原样落盘（不能当文本转码）')
    const shot = res.attachments.find((a) => a.label === 'shot.png')
    assert.equal(shot?.kind, 'file')
    assert.equal(shot?.source.kind === 'file' ? shot.source.binary : null, true, '二进制要标出来')
  })

  test('★★★ 重名**不覆盖**：自动 -2，两份都在（覆盖会静默丢掉前一份）', async () => {
    const first = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'file', files: [{ name: 'dup.md', base64: b64('第一份') }] },
    })
    const second = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'file', files: [{ name: 'dup.md', base64: b64('第二份') }] },
    })
    assert.equal(first.ok && second.ok, true)
    if (first.ok !== true || second.ok !== true) return
    assert.equal(second.attachments[0]?.label, 'dup-2.md')
    assert.equal(await readFile(join(workDir, FILES_DIR, 'dup.md'), 'utf8'), '第一份')
    assert.equal(await readFile(join(workDir, FILES_DIR, 'dup-2.md'), 'utf8'), '第二份')
  })

  test('★★ 文件名只取最后一段：路径与控制字符都被剥掉（不许借文件名逃出目录）', async () => {
    assert.equal(safeUploadName('../../etc/passwd'), 'passwd')
    assert.equal(safeUploadName('a/b/c.txt'), 'c.txt')
    assert.equal(safeUploadName('x\u0000y.txt'), 'x-y.txt')
    assert.equal(safeUploadName('...hidden'), 'hidden')
    const res = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'file', files: [{ name: '../../../evil.md', base64: b64('x') }] },
    })
    assert.equal(res.ok, true)
    if (res.ok !== true) return
    assert.equal(res.attachments[0]?.files[0], `${FILES_DIR}/evil.md`, '落点必须还在 attachments/ 下')
  })
})

describe('附件落盘：目录（递归复制，保留子路径）', () => {
  test('★★★ 目录整棵落下：`<目录名>/a.md`、`<目录名>/sub/b.png`（**不拍平**）', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00])
    const res = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: {
        kind: 'dir',
        files: [
          { relPath: '设计稿/a.md', base64: b64('# 首页\n') },
          { relPath: '设计稿/sub/b.png', base64: b64(png) },
        ],
      },
    })
    assert.equal(res.ok, true, JSON.stringify(res))
    if (res.ok !== true) return
    const one = res.attachments[0]!
    assert.equal(one.kind, 'dir')
    assert.equal(one.label, '设计稿')
    assert.deepEqual(one.files, [`${FILES_DIR}/设计稿`], '清单里只报目录根（里面的文件模型自己 ls）')
    assert.equal(one.source.kind === 'dir' ? one.source.fileCount : null, 2)
    assert.equal(await readFile(join(workDir, FILES_DIR, '设计稿', 'a.md'), 'utf8'), '# 首页\n')
    const bin = await readFile(join(workDir, FILES_DIR, '设计稿', 'sub', 'b.png'))
    assert.deepEqual([...bin], [...png], '子目录结构要保住')
  })

  test('★★ 目录名撞了也 `-2`（两次传同名目录不覆盖）', async () => {
    const first = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'dir', files: [{ relPath: '同名/a.md', base64: b64('一') }] },
    })
    const second = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'dir', files: [{ relPath: '同名/a.md', base64: b64('二') }] },
    })
    assert.equal(first.ok && second.ok, true)
    if (first.ok !== true || second.ok !== true) return
    assert.equal(second.attachments[0]?.label, '同名-2')
    assert.equal(await readFile(join(workDir, FILES_DIR, '同名', 'a.md'), 'utf8'), '一')
    assert.equal(await readFile(join(workDir, FILES_DIR, '同名-2', 'a.md'), 'utf8'), '二')
  })

  test('★★ 目录里的路径不合法（`..` / 只有一层 / 绝对路径）⇒ 整单拒', async () => {
    for (const relPath of ['../evil.md', 'top-only.md', '/abs/a.md', 'a/../b.md']) {
      const res = await writeAttachment({
        workDir,
        store,
        workRoot,
        request: { kind: 'dir', files: [{ relPath, base64: b64('x') }] },
      })
      assert.equal(res.ok, false, relPath)
      if (res.ok !== false) return
      assert.ok(
        res.code === 'unsafe_target' || res.code === 'attach_bad',
        `${relPath} 应该被拒（收到 ${res.code}）`,
      )
    }
  })
})

describe('附件落盘：上限（整单拒，不写半个）', () => {
  test('★★ 超过份数上限 ⇒ 拒（并说清数字）', async () => {
    const files = Array.from({ length: UPLOAD_MAX_FILES + 1 }, (_, i) => ({
      name: `f${i}.md`,
      base64: b64('x'),
    }))
    const res = await writeAttachment({ workDir, store, workRoot, request: { kind: 'file', files } })
    assert.equal(res.ok, false)
    if (res.ok !== false) return
    assert.equal(res.code, 'upload_too_many')
    assert.match(res.error, new RegExp(String(UPLOAD_MAX_FILES)))
  })

  test('★★ 单份超限 / 空文件 ⇒ 拒；同一次里的好文件也不落盘', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41)
    const tooBig = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'file', files: [{ name: 'big.bin', base64: b64(big) }] },
    })
    assert.equal(tooBig.ok, false)
    if (tooBig.ok === false) assert.equal(tooBig.code, 'upload_too_large')

    const empty = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: { kind: 'file', files: [{ name: 'z.md', base64: b64('') }] },
    })
    assert.equal(empty.ok, false)
    if (empty.ok === false) assert.equal(empty.code, 'upload_empty')

    const mixed = await writeAttachment({
      workDir,
      store,
      workRoot,
      request: {
        kind: 'file',
        files: [
          { name: 'good.md', base64: b64('ok') },
          { name: 'huge.bin', base64: b64(big) },
        ],
      },
    })
    assert.equal(mixed.ok, false)
    assert.equal(await exists('attachments/files/good.md'), false, '整单拒 ⇒ 好的那份也不许落盘')
  })

  test('★ 二进制判定：纯文本不算，含 NUL 算', async () => {
    assert.equal(looksBinary(Buffer.from('普通文本\nwith ascii\n', 'utf8')), false)
    assert.equal(looksBinary(Buffer.from([0x41, 0x00, 0x42])), true)
    assert.equal(looksBinary(Buffer.alloc(0)), false)
  })
})

describe('附件校验：不信任客户端（D337）', () => {
  test('★★★ 路径必须在 attachments/ 下且真的存在', async () => {
    await mkdir(join(workDir, FILES_DIR), { recursive: true })
    await writeFile(join(workDir, FILES_DIR, 'real.md'), 'x')

    const ok = await verifyAttachments(workDir, [
      { id: 'a1', kind: 'file', label: 'real.md', files: [`${FILES_DIR}/real.md`], source: { kind: 'file' } },
    ])
    assert.equal(ok.ok, true)

    const outside = await verifyAttachments(workDir, [
      { id: 'a2', kind: 'file', label: 'x', files: ['README.md'] },
    ])
    assert.equal(outside.ok, false, '不在 attachments/ 下一律拒')
    if (outside.ok === false) assert.equal(outside.code, 'unsafe_target')

    const missing = await verifyAttachments(workDir, [
      { id: 'a3', kind: 'file', label: 'x', files: [`${FILES_DIR}/nope.md`] },
    ])
    assert.equal(missing.ok, false, '没落盘就发上来的拒')
    if (missing.ok === false) assert.equal(missing.code, 'attach_bad')

    const escape = await verifyAttachments(workDir, [
      { id: 'a4', kind: 'file', label: 'x', files: [`${ATTACHMENTS_DIR}/../README.md`] },
    ])
    assert.equal(escape.ok, false, '`..` 逃逸拒')
  })

  test('★ 形状不对 ⇒ 拒；没传 ⇒ 空数组（老客户端不受影响）', async () => {
    assert.deepEqual(await verifyAttachments(workDir, undefined), { ok: true, attachments: [] })
    const notArray = await verifyAttachments(workDir, { kind: 'file' })
    assert.equal(notArray.ok, false)
    const badKind = await verifyAttachments(workDir, [{ kind: 'video', files: ['attachments/x'] }])
    assert.equal(badKind.ok, false)
    const noFiles = await verifyAttachments(workDir, [{ kind: 'file', label: 'x', files: [] }])
    assert.equal(noFiles.ok, false)
  })
})
