import { FileStore } from '../../packages/store-file/src/file-store.ts'
import {
  makeAgent,
  makeChatTurn,
  makeConversation,
  makeRun,
  wsId,
} from '../../packages/domain/src/testing/fixtures.ts'
import type { ConversationId, RunId, Workspace } from '../../packages/protocol/src/index.ts'

const TURN_COUNT = 242
const WORKSPACE_ID = wsId('ws-browser-chat-window')
const AGENT_ID = 'agent-browser-chat-window'
const CONVERSATION_ID = 'conversation-browser-chat-window' as ConversationId

function longResponse(seq: number): string {
  const paragraphs = Array.from(
    { length: 8 },
    (_, index) =>
      `第 ${String(seq)} 轮的长回复段落 ${String(index + 1)}：这里故意放入足够多的文字，` +
      '让真实浏览器先量一次较高的内容，再在滚动离开窗口后验证占位高度不会把视口顶跑。' +
      '它只用于本地核心探针，不访问网络，也不依赖外部图片。',
  )
  return [
    `## 第 ${String(seq)} 轮长回复`,
    '',
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    '```ts',
    `const probeTurn = ${String(seq)}`,
    "console.log('browser chat window', probeTurn)",
    '```',
  ].join('\n')
}

function responseFor(seq: number): string {
  if (seq % 12 === 0) return longResponse(seq)
  if (seq % 5 === 0) {
    return [
      `### 第 ${String(seq)} 轮中等回复`,
      '',
      '这一段也包含 Markdown 标题和列表，用于覆盖不同轮次高度：',
      '',
      '- 第一项说明',
      '- 第二项说明',
      `- 第三项对应第 ${String(seq)} 轮`,
    ].join('\n')
  }
  return `这是第 ${String(seq)} 轮的简短回复。`
}

async function main(): Promise<void> {
  const dataDir = process.argv[2]
  if (dataDir === undefined || dataDir === '') {
    throw new Error('用法：node scripts/node-entry.mjs tools/browser-core-probe/seed-chat.ts <dataDir>')
  }
  const store = await FileStore.open({ dataDir, fsync: false })
  try {
    const now = Date.now()
    const startedAt = now - TURN_COUNT * 1_000
    const agent = makeAgent({
      id: AGENT_ID,
      workspaceId: WORKSPACE_ID,
      name: '核心探针对话智能体',
      runtimeKey: 'default',
      owner: 'user',
      entries: ['chat', 'task'],
      createdAt: startedAt,
      updatedAt: startedAt,
    })
    const workspace = {
      id: WORKSPACE_ID,
      name: '浏览器核心探针',
      executeTemplate: '',
      reviewTemplate: '',
      chatTemplate: '',
      defaultAgentId: agent.id,
      locale: 'zh',
      createdAt: startedAt,
      updatedAt: now,
    } as Workspace
    await store.insertWorkspace(workspace)
    await store.insertAgent(agent)
    await store.insertConversation(
      makeConversation({
        id: CONVERSATION_ID,
        workspaceId: WORKSPACE_ID,
        agentId: agent.id,
        title: '242 轮窗口探针',
        createdAt: startedAt,
        updatedAt: now,
        lastTurnAt: now,
        turnCount: TURN_COUNT,
      }),
    )

    for (let seq = 1; seq <= TURN_COUNT; seq += 1) {
      const suffix = String(seq).padStart(3, '0')
      const runId = `run-chat-window-${suffix}` as RunId
      const createdAt = startedAt + seq * 1_000
      await store.insertRun(
        makeRun({
          id: runId,
          workspaceId: WORKSPACE_ID,
          agentId: agent.id,
          kind: 'execute',
          status: 'completed',
          subject: { type: 'conversation', id: CONVERSATION_ID },
          trigger: 'chat',
          inputText: `核心探针第 ${suffix} 轮`,
          queuedAt: createdAt,
          dispatchedAt: createdAt,
          startedAt: createdAt,
          finishedAt: createdAt + 900,
        }),
      )
      await store.writeRunOutcome(runId, {
        finalText: responseFor(seq),
        taskBlock: null,
        toolCount: seq % 3,
        savedAt: createdAt + 950,
      })
      await store.insertChatTurn(
        makeChatTurn({
          id: `turn-window-${suffix}`,
          workspaceId: WORKSPACE_ID,
          conversationId: CONVERSATION_ID,
          seq,
          userText: `核心探针第 ${suffix} 轮`,
          runId,
          createdAt,
          error: null,
        }),
      )
    }
  } finally {
    await store.close()
  }
}

await main()
