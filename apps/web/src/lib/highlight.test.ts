import assert from 'node:assert/strict'
import { test } from 'node:test'
import hljs from 'highlight.js'
import { highlightCode } from './highlight.ts'
import { HIGHLIGHT_LANGUAGE_EXTENSIONS } from './highlight-languages.ts'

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

test('官方 highlight.js 的每种语言和别名都能直接高亮', async () => {
  const languages = new Set<string>()
  for (const name of hljs.listLanguages()) {
    languages.add(name)
    for (const alias of hljs.getLanguage(name)?.aliases ?? []) languages.add(alias)
  }

  for (const language of languages) {
    const html = await highlightCode('let value = 1\n', language.toLowerCase())
    assert.notEqual(html, null, `${language} 应由 highlight.js 直接支持`)
  }
})

test('文件扩展名语言表与官方 highlight.js 元数据保持同步', () => {
  const expected: Record<string, string[]> = {}
  for (const name of hljs.listLanguages()) {
    if (name === 'plaintext') continue
    const values = [name, ...(hljs.getLanguage(name)?.aliases ?? [])]
      .map((value) => value.toLowerCase())
      .filter((value) => /^[a-z0-9][a-z0-9+_-]*$/.test(value))
    expected[name] = [...new Set(values)]
  }

  assert.deepEqual(HIGHLIGHT_LANGUAGE_EXTENSIONS, expected)
})
