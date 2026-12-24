import type { MarkdownHtmlMode } from './markdown.ts'

export interface ChatRenderInput {
  source: string
  runId: string | null
  htmlMode: MarkdownHtmlMode
  pathVerifyVersion: number
}

interface CacheEntry extends ChatRenderInput {
  html: string
}

/**
 * 长对话里，切页、滚动和流式输出都会触发 Chat 的响应式更新；模板若每帧直接调用
 * renderMarkdown，已经结束的历史消息也会被重复解析。缓存按轮次保存最后一次渲染结果，
 * 只有这一轮正文、HTML 开关或路径存在性版本变化时才重算。
 */
export class ChatRenderCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly render: (input: ChatRenderInput) => string
  private readonly maxEntries: number

  constructor(
    render: (input: ChatRenderInput) => string,
    maxEntries = 512,
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error('maxEntries 必须是正整数')
    }
    this.render = render
    this.maxEntries = maxEntries
  }

  get(key: string, input: ChatRenderInput): string {
    const cached = this.entries.get(key)
    if (
      cached !== undefined &&
      cached.source === input.source &&
      cached.runId === input.runId &&
      cached.htmlMode === input.htmlMode &&
      cached.pathVerifyVersion === input.pathVerifyVersion
    ) {
      this.entries.delete(key)
      this.entries.set(key, cached)
      return cached.html
    }

    const html = this.render(input)
    this.entries.delete(key)
    this.entries.set(key, { ...input, html })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    return html
  }

  get size(): number {
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }
}
