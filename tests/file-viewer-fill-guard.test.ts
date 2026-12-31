import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanFileLinesViewSource, scanFileViewerSource, scanModalFooterSource } from '../tools/lint/checks/file-viewer-fill.mjs'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanModalHeightCss, scanModalHeightSource } from '../tools/lint/checks/modal-height.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const VIEWER = path.join(ROOT, 'apps', 'web', 'src', 'components', 'FileViewer.svelte')
const LINES_VIEW = path.join(ROOT, 'apps', 'web', 'src', 'components', 'FileLinesView.svelte')
const MODAL = path.join(ROOT, 'packages', 'ui', 'src', 'components', 'Modal.svelte')
const APP_CSS = path.join(ROOT, 'packages', 'ui', 'src', 'styles', 'app.css')

describe('FileViewer 高度护栏', () => {
  test('当前 FileViewer 通过统一撑满机制', () => {
    assert.deepEqual(
      scanFileViewerSource(readFileSync(VIEWER, 'utf8')),
      [],
      'FileViewer 把高度接线拆回了分支：修回统一 .fv-fillable 机制',
    )
    assert.deepEqual(
      scanModalFooterSource(readFileSync(MODAL, 'utf8')),
      [],
      'Modal 无底栏插槽时又渲染了空 .modal-foot：整条高度链会凭空少 25px',
    )
    assert.deepEqual(
      scanFileLinesViewSource(readFileSync(LINES_VIEW, 'utf8')),
      [],
      '大文件只读行视图绕开了统一 .fv-fillable 入口',
    )
    assert.deepEqual(
      scanModalHeightCss(
        readFileSync(APP_CSS, 'utf8'),
        'packages/ui/src/styles/app.css',
        true,
      ),
      [],
      'full 弹窗的外层高度又离开了共享 size 契约',
    )
    assert.deepEqual(
      scanModalHeightSource(readFileSync(MODAL, 'utf8'), 'packages/ui/src/components/Modal.svelte'),
      [],
      '已经删除的 fillHeight 开关又回到了 Modal 组件',
    )
  })

  test('拒绝 D519 之后的真实旧写法：代码分支自带 fill 类、HTML iframe 仍固定 62vh', () => {
    const historical = `
      <script>
        $: textFaceFills = viewed !== null && fillsViewerBody(kind, face, readonlyLines)
      </script>
      <Modal size="full" fillBody={textFaceFills}>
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

  test('拒绝真实旧写法：Modal 无条件渲染空底栏', () => {
    const historical = `
      <div class="modal-body" class:fill-body={fillBody}>
        <slot />
      </div>
      <div class="modal-foot">
        <slot name="foot" />
      </div>
    `
    const findings = scanModalFooterSource(historical, 'Modal.svelte')
    assert.equal(findings.length, 1)
    assert.match(findings[0].message, /没有 footer 插槽时渲染空/)
  })

  test('拒绝真实旧写法：大文件只读行视图只靠自己的 flex', () => {
    const historical = '<div class="fv-lines"></div>'
    const findings = scanFileLinesViewSource(historical, 'FileLinesView.svelte')
    assert.equal(findings.length, 1)
    assert.match(findings[0].message, /大文件只读行视图/)
  })

  test('拒绝 e1bbbe30 的真实旧写法：full 改成 max-height，再用 fillHeight 补救', () => {
    const historical = `
      .modal.full {
        max-height: 84vh;
        width: min(120rem, 88vw);
      }
      .modal.fill-height {
        height: 84vh;
      }
    `
    const findings = scanModalHeightCss(
      historical,
      'packages/ui/src/styles/app.css',
      true,
    )
    assert.ok(findings.length >= 3)
    assert.ok(findings.some((one: { message: string }) => one.message.includes('max-height: 84vh')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('缺少唯一的高度声明')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('.modal.fill-height')))
  })

  test('拒绝局部样式越过 size 改写 full 弹窗高度', () => {
    const historical = '.content :global(.modal.full) { height: auto; }'
    const findings = scanModalHeightCss(historical, 'apps/web/src/components/FileViewer.svelte')
    assert.equal(findings.length, 1)
    assert.ok(findings[0].message.includes('局部样式不能改 full 弹窗的外层高度'))
  })

  test('拒绝调用方重新传入已删除的 fillHeight 开关', () => {
    const historical = '<Modal size="full" fillBody fillHeight></Modal>'
    const findings = scanModalHeightSource(historical, 'apps/web/src/components/FileViewer.svelte')
    assert.equal(findings.length, 1)
    assert.ok(findings[0].message.includes('已删除的 Modal `fillHeight` 开关'))
  })
})
