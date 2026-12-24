import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ChatRenderCache, type ChatRenderInput } from './chat-render-cache.ts'

function input(overrides: Partial<ChatRenderInput> = {}): ChatRenderInput {
  return {
    source: '# 回答\n\n已经结束的一轮。',
    runId: 'run-1',
    htmlMode: 'off',
    pathVerifyVersion: 0,
    ...overrides,
  }
}

describe('长聊天 Markdown 渲染缓存', () => {
  test('无关响应式更新不会重复解析已经结束的轮次', () => {
    let renders = 0
    const cache = new ChatRenderCache((value) => {
      renders += 1
      return `<p>${value.source}</p>`
    })

    assert.equal(cache.get('turn-1', input()), '<p># 回答\n\n已经结束的一轮。</p>')
    assert.equal(cache.get('turn-1', input()), '<p># 回答\n\n已经结束的一轮。</p>')
    assert.equal(renders, 1)
  })

  test('正文、运行 id、HTML 模式或路径校验变化时重算', () => {
    let renders = 0
    const cache = new ChatRenderCache((value) => {
      renders += 1
      return `${value.source}|${value.runId ?? ''}|${value.htmlMode}|${value.pathVerifyVersion}`
    })

    cache.get('turn-1', input())
    cache.get('turn-1', input({ source: '流式正文' }))
    cache.get('turn-1', input({ source: '流式正文', runId: 'run-2' }))
    cache.get('turn-1', input({ source: '流式正文', runId: 'run-2', htmlMode: 'allowlist' }))
    cache.get('turn-1', input({ source: '流式正文', runId: 'run-2', htmlMode: 'allowlist', pathVerifyVersion: 1 }))

    assert.equal(renders, 5)
  })

  test('只保留最近使用的上限条数，避免长对话常驻内存无限增长', () => {
    const rendered: string[] = []
    const cache = new ChatRenderCache((value) => {
      rendered.push(value.source)
      return value.source
    }, 2)
    cache.get('turn-1', input({ source: '1' }))
    cache.get('turn-2', input({ source: '2' }))
    cache.get('turn-1', input({ source: '1' }))
    cache.get('turn-3', input({ source: '3' }))

    assert.equal(cache.size, 2)
    cache.get('turn-1', input({ source: '1' }))
    cache.get('turn-2', input({ source: '2' }))
    cache.get('turn-2', input({ source: '2' }))
    assert.deepEqual(rendered, ['1', '2', '3', '2'])
  })
})
