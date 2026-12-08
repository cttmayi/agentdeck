import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DRAFT_NEW, clearDraft, readDraft, writeDraft, type DraftStorage } from './chat-draft.ts'

/**
 * ★★ D493：**每个对话各自的草稿**（使用者："输入框是每个对话共享的，这样不合理"）。
 *
 * 这个模块本身很小，但它是"发错对话"那条链上的保险：草稿按对话分开存，
 * 切走存、切回来取。所以判据钉三件事——**分得开、空串等于删、存不上不炸**。
 */

/** 假 storage：能注入失败（隐私模式 / 配额满）。 */
class FakeStorage implements DraftStorage {
  readonly map = new Map<string, string>()
  failWrites = false
  failReads = false

  getItem(key: string): string | null {
    if (this.failReads) throw new Error('SecurityError')
    return this.map.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError')
    this.map.set(key, value)
  }

  removeItem(key: string): void {
    this.map.delete(key)
  }
}

describe('★★ D493：每个对话各自的输入草稿', () => {
  test('★★ 两个对话的草稿互不串（这就是"输入框共享"那个 bug 的判据）', () => {
    const storage = new FakeStorage()
    writeDraft('conv-a', '在 A 里打了一半', storage)
    writeDraft('conv-b', '在 B 里打的另一句', storage)
    assert.equal(readDraft('conv-a', storage), '在 A 里打了一半')
    assert.equal(readDraft('conv-b', storage), '在 B 里打的另一句')
    assert.equal(readDraft('conv-c', storage), '', '没打过的对话是空的')
  })

  test('★ 起草态用固定键 `new`，与已建对话分开', () => {
    const storage = new FakeStorage()
    writeDraft(DRAFT_NEW, '新建对话的草稿', storage)
    writeDraft('conv-a', 'A 的草稿', storage)
    assert.equal(readDraft(DRAFT_NEW, storage), '新建对话的草稿')
    assert.equal(readDraft('conv-a', storage), 'A 的草稿')
  })

  test('★ 空串 = 删键（"没有草稿"只有一种表示）', () => {
    const storage = new FakeStorage()
    writeDraft('conv-a', '有内容', storage)
    writeDraft('conv-a', '', storage)
    assert.equal(storage.map.has('agentdeck.chat.draft.conv-a'), false, '空串要把键删掉')
    assert.equal(readDraft('conv-a', storage), '')
    clearDraft('conv-a', storage)
    assert.equal(storage.map.size, 0)
  })

  test('★★ 存不上 / 读不出都不许炸（隐私模式、配额满、安全策略）', () => {
    const storage = new FakeStorage()
    storage.failWrites = true
    assert.doesNotThrow(() => {
      writeDraft('conv-a', 'x', storage)
    })
    storage.failWrites = false
    storage.failReads = true
    assert.equal(readDraft('conv-a', storage), '', '读不出就当没有草稿，不要往上抛')
    assert.doesNotThrow(() => {
      clearDraft('conv-a', storage)
    })
  })

  test('没有 storage（无 DOM 的测试环境 / 被禁用）时是空操作', () => {
    assert.equal(readDraft('conv-a', null), '')
    assert.doesNotThrow(() => {
      writeDraft('conv-a', 'x', null)
      clearDraft('conv-a', null)
    })
  })
})
