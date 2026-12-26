/** 编排模板里一个 `agent('…')` 调用参数的位置。 */
interface AgentSlotRange {
  name: string
  start: number
  end: number
  quote: "'" | '"'
}

function skipQuoted(code: string, start: number): number {
  const quote = code[start]
  let index = start + 1
  while (index < code.length) {
    if (code[index] === '\\') {
      index += 2
      continue
    }
    if (code[index] === quote) return index + 1
    index += 1
  }
  return code.length
}

function readString(code: string, start: number): { value: string; end: number } | null {
  const quote = code[start]
  if (quote !== "'" && quote !== '"') return null
  let index = start + 1
  let value = ''
  while (index < code.length) {
    const char = code[index]!
    if (char === '\\') {
      const next = code[index + 1]
      if (next === undefined) return null
      value += next
      index += 2
      continue
    }
    if (char === quote) return { value, end: index }
    value += char
    index += 1
  }
  return null
}

function isIdentifierStart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z_$]/.test(char)
}

function isIdentifierPart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_$]/.test(char)
}

function agentSlotRanges(code: string): AgentSlotRange[] {
  const ranges: AgentSlotRange[] = []
  let index = 0
  while (index < code.length) {
    const char = code[index]
    const next = code[index + 1]
    if (char === '/' && next === '/') {
      index = code.indexOf('\n', index + 2)
      if (index === -1) break
      continue
    }
    if (char === '/' && next === '*') {
      const close = code.indexOf('*/', index + 2)
      index = close === -1 ? code.length : close + 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      index = skipQuoted(code, index)
      continue
    }
    if (!isIdentifierStart(char)) {
      index += 1
      continue
    }

    const wordStart = index
    index += 1
    while (isIdentifierPart(code[index])) index += 1
    if (code.slice(wordStart, index) !== 'agent') continue

    let cursor = index
    while (/\s/.test(code[cursor] ?? '')) cursor += 1
    if (code[cursor] !== '(') continue
    cursor += 1
    while (/\s/.test(code[cursor] ?? '')) cursor += 1
    const quote = code[cursor]
    if (quote !== "'" && quote !== '"') continue
    const literal = readString(code, cursor)
    if (literal === null || literal.value.trim() === '') continue
    ranges.push({
      name: literal.value,
      start: cursor + 1,
      end: literal.end,
      quote,
    })
    index = literal.end + 1
  }
  return ranges
}

/** 按出现顺序提取模板里实际调用到的智能体槽位；注释与普通字符串里的文字不算。 */
export function extractAgentSlots(code: string): string[] {
  return [...new Set(agentSlotRanges(code).map((range) => range.name))]
}

function escapeForQuote(value: string, quote: "'" | '"'): string {
  return value.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`)
}

/** 把一个智能体槽位的所有实际调用改成所选智能体名。 */
export function replaceAgentSlot(code: string, from: string, to: string): string {
  if (from === to) return code
  const matches = agentSlotRanges(code).filter((range) => range.name === from)
  if (matches.length === 0) return code
  let result = code
  for (const match of matches.reverse()) {
    result =
      result.slice(0, match.start) +
      escapeForQuote(to, match.quote) +
      result.slice(match.end)
  }
  return result
}
