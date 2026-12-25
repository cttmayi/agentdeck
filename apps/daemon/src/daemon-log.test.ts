/**
 * **daemon 自己的日志文件**（D281）。
 *
 * 判据三条，对应 `daemon-log.ts` 头注释里的三条规矩：
 *   ① 它只写日志（删掉它不影响功能）——这里只量"写进去了什么"；
 *   ② **按天切 + 只留 N 天**：跨天换文件，打开时清掉更老的（不能把磁盘写满）；
 *   ③ **写不进去不影响启动**：磁盘/权限坏掉时它只报一次、不抛。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  DEFAULT_KEEP_DAYS,
  daemonLogFileName,
  formatDaemonLogLine,
  openDaemonLog,
} from './daemon-log.ts'

/** 等到文件里出现某段文本（追加写是异步的，不轮询就只能靠运气）。 */
async function eventually(path: string, want: string, tries = 300): Promise<string> {
  for (let i = 0; i < tries; i++) {
    const text = await readFile(path, 'utf8').catch(() => '')
    if (text.includes(want)) return text
    await new Promise((r) => setTimeout(r, 20))
  }
  const text = await readFile(path, 'utf8').catch(() => '')
  assert.fail(`等不到「${want}」（文件里现在是：${text.slice(0, 300)}）`)
}

test('★ 文件名按本地日期切、行带 ISO 时间戳', () => {
  const at = new Date(2026, 10, 25, 9, 30, 0).getTime() // 本地 2026-11-25 09:30
  assert.equal(daemonLogFileName(at), 'daemon-2026-11-25.log')
  assert.equal(
    formatDaemonLogLine(at, '随包技能已装进库：distilly'),
    `[${new Date(at).toISOString()}] 随包技能已装进库：distilly\n`,
  )
})

test('★★ 写进去的每一行都带时间戳，且**按调用顺序**落盘（事后看要能对时、能排序）', async () => {
  const dir = await makeTempDir('daemon-log')
  try {
    const now = () => new Date(2026, 10, 25, 9, 30, 0).getTime()
    const log = await openDaemonLog({ dir, now })
    log.info('存储已分层：集合 12 个文件 → db/')
    log.info('⚠️ 环境有问题：~/.claude 不可写')
    // ⚠️ 等的是**第二行**：`eventually` 一看到目标文本就返回，只等第一行的话
    //   第二行可能还没落盘（全量并发跑时真的红过一次）
    const text = await eventually(log.path, '环境有问题')
    const stamp = new Date(now()).toISOString()
    const lines = text.split('\n')
    assert.ok(
      lines.includes(`[${stamp}] 存储已分层：集合 12 个文件 → db/`),
      `第一行的时间戳或正文不对：${JSON.stringify(text.slice(0, 200))}`,
    )
    assert.ok(
      lines.includes(`[${stamp}] ⚠️ 环境有问题：~/.claude 不可写`),
      `第二行的时间戳或正文不对：${JSON.stringify(text.slice(0, 200))}`,
    )
    /*
     * ★ 顺序也要钉住（D293 顺带修的真缺陷）：这两行是**同一个时间戳**，所以"按内容
     *   排得出来"只能靠写入顺序。原来 `info()` 里是 `void appendFile(...)`，两次紧挨着
     *   调用会并发打开同一个文件、完成顺序没有保证 ⇒ 这两行可以反过来。
     *   ⚠️ 这条断言**是这一轮才有的**：修好之前的判据只检查"两行都在"，顺序反了照样绿
     *   （全量并发跑时红过一次，才把它揪出来）。
     */
    assert.ok(
      text.indexOf('存储已分层') < text.indexOf('环境有问题'),
      `两行的先后反了：${JSON.stringify(text.slice(0, 200))}`,
    )
    assert.equal(log.path, join(dir, 'daemon-2026-11-25.log'), '落在 <dir>/daemon-<日期>.log')
    await log.close()
  } finally {
    await cleanup(dir)
  }
})

test('★★★ 跨天换文件；打开时只留最近 N 天（不能把磁盘写满）', async () => {
  const dir = await makeTempDir('daemon-log-rotate')
  try {
    // 先造 8 天的老文件（比默认保留天数多 1）
    for (let i = 1; i <= 8; i++) {
      await writeFile(join(dir, `daemon-2026-11-${String(10 + i).padStart(2, '0')}.log`), 'old\n')
    }
    await writeFile(join(dir, 'notes.txt'), '不是日志，不许删\n')
    let clock = new Date(2026, 10, 25, 23, 0, 0).getTime()
    const log = await openDaemonLog({ dir, now: () => clock })
    log.info('第一天')
    await eventually(log.path, '第一天')

    // 跨天（同一天里时间往后走不算；过了零点才算）
    clock = new Date(2026, 10, 26, 0, 5, 0).getTime()
    log.info('第二天')
    // 换文件与清理都是异步的（追加写不阻塞业务）⇒ 等到新文件真的出现再看目录
    await eventually(join(dir, 'daemon-2026-11-26.log'), '第二天')
    const names = (await readdir(dir)).sort()
    assert.ok(
      names.includes('daemon-2026-11-25.log') && names.includes('daemon-2026-11-26.log'),
      `跨天要换文件（现在是：${names.join('、')}）`,
    )

    // 老的被清到只剩 keep 个（清理是异步的 ⇒ 轮询到稳定）
    let logs: string[] = []
    // 全量并发跑的时候要给它足够的轮询窗口（之前 1s 在忙机器上会假红）
    for (let i = 0; i < 300; i++) {
      logs = (await readdir(dir)).filter((n) => n.startsWith('daemon-')).sort()
      if (logs.length <= DEFAULT_KEEP_DAYS) break
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.ok(
      logs.length <= DEFAULT_KEEP_DAYS,
      `只留 ${String(DEFAULT_KEEP_DAYS)} 个（现在 ${String(logs.length)} 个：${logs.join('、')}）`,
    )
    const after = (await readdir(dir)).sort()
    assert.ok(after.includes('notes.txt'), '不认识的文件一个都不许删')
    await log.close()
  } finally {
    await cleanup(dir)
  }
})

test('★★ 目录建不出来（写不进去）⇒ 不抛，只在终端报一次', async () => {
  const dir = await makeTempDir('daemon-log-broken')
  try {
    // 把一个**文件**当目录用：mkdir 与 appendFile 都会失败
    const notADir = join(dir, 'blocked')
    await writeFile(notADir, 'x')
    const log = await openDaemonLog({ dir: notADir })
    assert.doesNotThrow(() => {
      log.info('这一行写不进去')
    })
    // 第二次也不抛（内部只报一次，业务侧不该被影响）
    assert.doesNotThrow(() => {
      log.info('再写一行')
    })
    await log.close()
  } finally {
    await cleanup(dir).catch(() => {})
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})
