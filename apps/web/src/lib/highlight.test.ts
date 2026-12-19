import assert from 'node:assert/strict'
import { test } from 'node:test'
import { highlightCode } from './highlight.ts'

function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
}

test('公共 highlight.js 覆盖 Makefile、C、C++、Python、Shell 与 JSON，且不改字符和换行', async () => {
  const samples = [
    ['makefile', 'all: build\n\t@echo "ok"\n'],
    ['c', '#include <stdio.h>\nint main(void) { return 0; }\n'],
    ['cpp', '#include <iostream>\nint main() { std::cout << "hi"; }\n'],
    ['python', 'def add(a, b):\n    return a + b\n'],
    ['bash', '#!/bin/sh\nif true; then echo ok; fi\n'],
    ['json', '{\n  "a": 1,\n  "b": [true, null]\n}\n'],
  ] as const

  for (const [lang, code] of samples) {
    const html = await highlightCode(code, lang)
    assert.notEqual(html, null, `${lang} 应能加载 highlight.js 语言模块`)
    assert.match(html ?? '', /class="hljs-/, `${lang} 应产生高亮标记`)
    assert.equal(visibleText(html ?? ''), code, `${lang} 高亮只能加标签，不能改字符或换行`)
  }
})
