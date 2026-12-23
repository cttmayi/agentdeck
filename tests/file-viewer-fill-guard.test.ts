import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanFileViewerSource } from '../tools/lint/checks/file-viewer-fill.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const VIEWER = path.join(ROOT, 'apps', 'web', 'src', 'components', 'FileViewer.svelte')

describe('FileViewer 高度护栏', () => {
  test('当前 FileViewer 通过统一撑满机制', () => {
    assert.deepEqual(
      scanFileViewerSource(readFileSync(VIEWER, 'utf8')),
      [],
      'FileViewer 把高度接线拆回了分支：修回统一 .fv-fillable 机制',
    )
  })

  test('拒绝 D519 之后的真实旧写法：代码分支自带 fill 类、HTML iframe 仍固定 62vh', () => {
    const historical = `
      <script>
        $: textFaceFills = viewed !== null && fillsViewerHeight(kind, face, readonlyLines, viewed.path)
      </script>
      <Modal size="full" fillBody={textFaceFills} fillHeight={textFaceFills}>
        <div class="fv-code" class:fv-code-fill={textFaceFills}></div>
        <iframe class="fv-frame" data-file-frame></iframe>
      </Modal>
      <style>
        .fv-frame { height: 62vh; }
        .fv-code-fill { flex: 1 1 0; min-height: 0; max-height: none; }
      </style>
    `
    const findings = scanFileViewerSource(historical, 'FileViewer.svelte')
    assert.ok(findings.length >= 4, '真实旧写法必须触发旧类、代码面、iframe 与共享规则四条护栏')
    assert.ok(findings.some((one: { message: string }) => one.message.includes('fv-code-fill')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('代码 / JSON 正文')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('iframe 预览面')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('共享高度规则')))
  })
})
