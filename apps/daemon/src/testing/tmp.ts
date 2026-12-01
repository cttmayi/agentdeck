import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** 工作区内的临时目录——沙箱环境对工作区外写入有限制。 */
const TEST_TMP_ROOT = join(process.cwd(), '.cache', 'test-tmp')

export async function makeTempDir(prefix = 'daemon'): Promise<string> {
  await mkdir(TEST_TMP_ROOT, { recursive: true })
  return mkdtemp(join(TEST_TMP_ROOT, `${prefix}-`))
}

/**
 * 删掉一个测试临时目录。
 *
 * ⚠️ 带重试：daemon 关掉之后，**后台收尾还可能再写一两下**（编排跑完时
 *   `executeWorkflow(...).then(...)` 还会落盘一次运行记录），于是 `rm -r` 可能
 *   撞上"目录刚被清空又冒出文件"⇒ `ENOTEMPTY`（实测：`workflow-run-restart`
 *   单独跑绿、全量里红）。这不是泄漏，是时序，所以重试而不是静默吞掉。
 */
export async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}
