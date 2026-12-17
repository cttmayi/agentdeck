import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)))
const WEB_SRC = join(ROOT, 'apps/web/src')

function webSources(dir = WEB_SRC): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...webSources(full))
    } else if (/\.(ts|svelte)$/.test(entry.name)) {
      out.push({ path: full.slice(ROOT.length + 1), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

test('★ 文件打开分类只由 daemon 决定，前端不得再维护一套分流表', () => {
  const symbols = [
    'classifyFileOpen',
    'planFileOpen',
    'canOpenFileWithDefaultApp',
    'OFFICE_FILE_EXTENSIONS',
    'OPEN_EXTERNALLY',
    'opensExternally',
  ]
  const offenders: string[] = []
  for (const file of webSources()) {
    for (const symbol of symbols) {
      if (file.text.includes(symbol)) offenders.push(`${file.path} 出现 ${symbol}`)
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'))
})

test('★ 前端策略模块只承载设置表单的数据形状，不含按后缀分类或大小判定', () => {
  const source = readFileSync(join(WEB_SRC, 'lib/file-open-policy.ts'), 'utf8')
  for (const logic of ['new Set', 'OFFICE', 'EXECUTABLE', 'startsWith(', 'endsWith(', '.pptx', '.docx']) {
    assert.equal(source.includes(logic), false, `前端策略模块不应出现分类逻辑：${logic}`)
  }
})

test('★★ 文本入口和 FileViewer 的“用默认方式打开”都由服务端计划驱动', () => {
  const entryFiles = [
    'views/Chat.svelte',
    'components/WorkDirTree.svelte',
    'components/AgentForm.svelte',
  ]
  for (const rel of entryFiles) {
    const text = readFileSync(join(WEB_SRC, rel), 'utf8')
    assert.match(text, /openFileByPlan\(/, `${rel} 必须先向 daemon 取打开计划`)
  }
  const viewer = readFileSync(join(WEB_SRC, 'components/FileViewer.svelte'), 'utf8')
  assert.match(viewer, /readFileOpenPlan\(/)
  assert.match(viewer, /performFileOpen\(/)
  assert.match(viewer, /data-open-external/)
})
