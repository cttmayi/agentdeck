import { performance } from 'node:perf_hooks'
import { selectChatTurnPage } from '../../../apps/daemon/src/chat-turn-page.ts'
import { ChatRenderCache, type ChatRenderInput } from '../../../apps/web/src/lib/chat-render-cache.ts'
import { renderMarkdown } from '../../../apps/web/src/lib/markdown.ts'

interface Turn {
  id: string
  conversationId: string
  seq: number
  runId: string
  output: string
}

interface Result {
  turns: number
  selectLatestPageMs: number
  coldRender30Ms: number
  warmRender30Ms: number
  streamingOneTurnMs: number
  warmLoadedWindowMs: number
  heapGrowthMiB: number
}

const BUDGETS = {
  selectLatestPageMs: 100,
  coldRender30Ms: 2000,
  warmRender30Ms: 50,
  streamingOneTurnMs: 100,
  warmLoadedWindowMs: 150,
  heapGrowthMiB: 128,
}

const CACHE_CAPACITY = 512

function sampleOutput(index: number): string {
  const paragraphs = Array.from(
    { length: 8 },
    (_, paragraph) =>
      `第 ${index + 1} 轮第 ${paragraph + 1} 段：这是一段用于长对话渲染基准的 Markdown，包含 **强调**、\`inline-code\`、[项目文件](src/file-${paragraph}.ts) 与列表。\n\n- 第一项\n- 第二项\n- 第三项`,
  )
  return paragraphs.join('\n\n')
}

function sampleTurns(count: number): Turn[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `turn-${index + 1}`,
    conversationId: 'benchmark',
    seq: index + 1,
    runId: `run-${index + 1}`,
    output: sampleOutput(index),
  }))
}

function measure<T>(work: () => T): { value: T; ms: number } {
  const startedAt = performance.now()
  const value = work()
  return { value, ms: performance.now() - startedAt }
}

function renderAll(
  cache: ChatRenderCache,
  turns: readonly Turn[],
  pathVerifyVersion = 0,
): number {
  let bytes = 0
  for (const turn of turns) {
    bytes += cache.get(`${turn.conversationId}:${turn.id}`, {
      source: turn.output,
      runId: turn.runId,
      htmlMode: 'off',
      pathVerifyVersion,
    }).length
  }
  return bytes
}

function runBenchmark(count: number): Result {
  const heapBefore = process.memoryUsage().heapUsed
  const turns = sampleTurns(count)
  const selected = measure(() =>
    selectChatTurnPage(turns, { limit: 30, beforeSeq: null }),
  )
  const latest = selected.value.turns
  let renderCount = 0
  const cache = new ChatRenderCache(
    (input: ChatRenderInput) => {
      renderCount += 1
      return renderMarkdown(input.source, {
        html: input.htmlMode,
      })
    },
    CACHE_CAPACITY,
  )
  const cold = measure(() => renderAll(cache, latest))
  if (cold.value === 0) throw new Error('基准生成了空 HTML')
  const rendersAfterCold = renderCount
  const warm = measure(() => renderAll(cache, latest))
  if (renderCount !== rendersAfterCold) throw new Error('最近 30 轮的缓存没有命中')
  const streamingTurn = { ...latest.at(-1)!, output: `${latest.at(-1)!.output}\n\n新到的一段流式内容。` }
  const streaming = measure(() => {
    const next = [...latest.slice(0, -1), streamingTurn]
    renderAll(cache, next)
  })
  const loadedWindow = turns.slice(-CACHE_CAPACITY)
  renderAll(cache, loadedWindow)
  const rendersAfterHistory = renderCount
  const warmHistory = measure(() => renderAll(cache, loadedWindow))
  if (renderCount !== rendersAfterHistory) throw new Error('已加载窗口的缓存没有命中')
  const heapGrowth = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024
  return {
    turns: count,
    selectLatestPageMs: selected.ms,
    coldRender30Ms: cold.ms,
    warmRender30Ms: warm.ms,
    streamingOneTurnMs: streaming.ms,
    warmLoadedWindowMs: warmHistory.ms,
    heapGrowthMiB: heapGrowth,
  }
}

const results = [runBenchmark(500), runBenchmark(1000)]
console.log(JSON.stringify({ budgets: BUDGETS, results }, null, 2))

if (process.argv.includes('--check')) {
  const failures: string[] = []
  for (const result of results) {
    for (const [metric, budget] of Object.entries(BUDGETS) as Array<
      [keyof typeof BUDGETS, number]
    >) {
      if (result[metric] > budget) {
        failures.push(`${result.turns} 轮：${metric}=${result[metric].toFixed(2)}，预算 ${budget}`)
      }
    }
  }
  if (failures.length > 0) throw new Error(`长聊天基准超出预算：\n${failures.join('\n')}`)
}
