import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  FILE_LINE_MAX_TEXT_BYTES,
  FILE_LINE_PAGE_MAX,
  defaultFileOpenPolicy,
} from '@agentdeck/protocol'
import { WorkFileLinesError, parseFileLineRange, readWorkFileLines } from './workdir-lines.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const MiB = 1024 * 1024

async function makeWorkDir(): Promise<string> {
  return makeTempDir('workdir-lines')
}

function isLineError(code: string, status?: number) {
  return (err: unknown) =>
    err instanceof WorkFileLinesError &&
    err.code === code &&
    (status === undefined || err.status === status)
}

describe('★ 大文本按行读取', () => {
  test('行号范围参数只接受正整数，并限制单页大小', () => {
    assert.deepEqual(parseFileLineRange(undefined, undefined), { start: 1, count: 200 })
    assert.deepEqual(parseFileLineRange('9', '20'), { start: 9, count: 20 })
    for (const [start, count, code] of [
      ['0', '1', 'bad_line_range'],
      ['x', '1', 'bad_line_range'],
      ['1', '0', 'bad_line_range'],
      ['1', String(FILE_LINE_PAGE_MAX + 1), 'bad_line_range'],
    ] as const) {
      assert.throws(() => parseFileLineRange(start, count), isLineError(code, 400))
    }
  })

  test('小文件仍走完整视图，不进入按行接口', async () => {
    const dir = await makeWorkDir()
    try {
      await writeFile(join(dir, 'small.log'), 'one\ntwo\n')
      await assert.rejects(
        () => readWorkFileLines(dir, 'small.log', '1', '1'),
        isLineError('not_line_mode', 409),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ D544：工作目录外的大文件也能按行读取', async () => {
    const base = await makeWorkDir()
    const work = join(base, 'work')
    const outside = join(base, 'outside.log')
    try {
      await mkdir(work, { recursive: true })
      await writeFile(
        outside,
        Buffer.concat([Buffer.from('outside-first\noutside-second\n'), Buffer.alloc(8 * MiB, 0x61)]),
      )
      const page = await readWorkFileLines(work, outside, '1', '2')
      assert.deepEqual(
        page.lines.map((line) => line.text),
        ['outside-first', 'outside-second'],
      )
      assert.equal(page.totalLines, 3)
    } finally {
      await cleanup(base)
    }
  })

  test('大文件按页返回，保留空行、CRLF、UTF-8、超长截断与无末尾换行', async () => {
    const dir = await makeWorkDir()
    try {
      const header = Buffer.from('中文😀\r\n\r\n', 'utf8')
      const long = Buffer.from(`${'中'.repeat(3000)}\r\n`, 'utf8')
      const filler = Buffer.alloc(8 * MiB, 0x66)
      const tail = Buffer.from('\r\nlast-no-newline', 'utf8')
      await writeFile(join(dir, 'big.log'), Buffer.concat([header, long, filler, tail]))

      const page = await readWorkFileLines(dir, 'big.log', '1', '10')
      assert.equal(page.totalLines, 5)
      assert.equal(page.startLine, 1)
      assert.equal(page.endLine, 5)
      assert.deepEqual(page.lines[0], {
        number: 1,
        text: '中文😀',
        truncated: false,
        byteLength: Buffer.byteLength('中文😀'),
      })
      assert.deepEqual(page.lines[1], {
        number: 2,
        text: '',
        truncated: false,
        byteLength: 0,
      })
      assert.equal(page.lines[2]!.truncated, true)
      assert.equal(page.lines[2]!.byteLength, 9000)
      assert.equal(page.lines[2]!.text, '中'.repeat(2730))
      assert.equal(page.lines[2]!.text.includes('\uFFFD'), false)
      assert.equal(page.lines[3]!.truncated, true)
      assert.equal(page.lines[3]!.text.length, FILE_LINE_MAX_TEXT_BYTES)
      assert.equal(page.lines[3]!.byteLength, filler.length)
      assert.deepEqual(page.lines[4], {
        number: 5,
        text: 'last-no-newline',
        truncated: false,
        byteLength: Buffer.byteLength('last-no-newline'),
      })

      const tailPage = await readWorkFileLines(dir, 'big.log', '4', '2')
      assert.deepEqual(
        tailPage.lines.map((line) => line.number),
        [4, 5],
      )
      assert.equal(tailPage.endLine, 5)

      const beyond = await readWorkFileLines(dir, 'big.log', '99', '10')
      assert.deepEqual(
        { totalLines: beyond.totalLines, startLine: beyond.startLine, endLine: beyond.endLine, lines: beyond.lines },
        { totalLines: 5, startLine: 99, endLine: 98, lines: [] },
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('超过总上限时拒绝；扫描到 NUL 时不把文件当作文本', async () => {
    const dir = await makeWorkDir()
    try {
      await writeFile(join(dir, 'nul.log'), Buffer.concat([Buffer.alloc(8 * MiB, 0x61), Buffer.from([0])]))
      await assert.rejects(
        () => readWorkFileLines(dir, 'nul.log', '1', '1'),
        isLineError('not_text', 415),
      )

      const policy = defaultFileOpenPolicy()
      policy.text.maxBytes = 100
      await assert.rejects(
        () => readWorkFileLines(dir, 'nul.log', '1', '1', policy),
        isLineError('file_too_large', 413),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('磁盘文件变化后丢弃旧索引，不复用上一版本的页', async () => {
    const dir = await makeWorkDir()
    try {
      const path = join(dir, 'changing.log')
      await writeFile(path, 'a'.repeat(8 * MiB + 1))
      const first = await readWorkFileLines(dir, 'changing.log', '1', '1')

      await writeFile(path, 'b'.repeat(8 * MiB + 1))
      const second = await readWorkFileLines(dir, 'changing.log', '1', '1')

      assert.notEqual(second.version, first.version)
      assert.equal(first.lines[0]!.text, 'a'.repeat(FILE_LINE_MAX_TEXT_BYTES))
      assert.equal(second.lines[0]!.text, 'b'.repeat(FILE_LINE_MAX_TEXT_BYTES))
    } finally {
      await cleanup(dir)
    }
  })
})
