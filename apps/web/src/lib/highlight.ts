import type { HLJSApi } from 'highlight.js'

let highlightPromise: Promise<HLJSApi | null> | null = null

function loadHighlight(): Promise<HLJSApi | null> {
  if (highlightPromise === null) {
    highlightPromise = import('highlight.js')
      .then((mod) => (mod.default ?? null) as HLJSApi | null)
      .catch(() => null)
  }
  return highlightPromise
}

export async function highlightCode(code: string, lang: string): Promise<string | null> {
  const language = lang.trim().toLowerCase()
  if (language === '') return null
  try {
    const hljs = await loadHighlight()
    if (hljs === null || hljs.getLanguage(language) === undefined) return null
    return hljs.highlight(code, { language, ignoreIllegals: true }).value
  } catch {
    return null
  }
}
