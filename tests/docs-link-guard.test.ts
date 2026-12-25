import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { cleanup, makeTempDir } from '../apps/daemon/src/testing/tmp.ts'
// @ts-expect-error 本地 .mjs 检查没有单独生成声明文件
import { checkDocs } from '../tools/lint/checks/docs-relative-link.mjs'

async function withDocs(files: Record<string, string>, run: (root: string) => void) {
  const root = await makeTempDir('docs-link-')
  try {
    for (const [relativePath, text] of Object.entries(files)) {
      const path = join(root, relativePath)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text)
    }
    run(root)
  } finally {
    await cleanup(root)
  }
}

describe('正式文档相对链接护栏', () => {
  test('目标文件本机存在，只要位于未入库的 docs/tmp 也必须报错', async () => {
    await withDocs(
      {
        'docs/README.md': '[临时方案](./tmp/plan.md)\n',
        'docs/tmp/plan.md': '# 临时方案\n',
      },
      (root) => {
        const findings = checkDocs(root)
        assert.equal(findings.length, 1)
        assert.equal(findings[0]?.rule, 'agentdeck/docs-relative-link')
        assert.equal(findings[0]?.file, 'docs/README.md')
        assert.match(findings[0]?.message ?? '', /docs\/tmp/)
        assert.match(findings[0]?.message ?? '', /迁入已纳入版本控制的文档/)
      },
    )
  })

  test('正式文档之间存在的相对链接继续通过', async () => {
    await withDocs(
      {
        'docs/README.md': '[设计说明](./design/plan.md)\n',
        'docs/design/plan.md': '# 设计说明\n',
      },
      (root) => assert.deepEqual(checkDocs(root), []),
    )
  })
})
