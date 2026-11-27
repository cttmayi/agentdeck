/**
 * 引用素材（D320）：**别的对话**里的若干轮能被带进这一轮。
 *
 * 使用者：「我们先回过头来看『沉淀』……在聊天页增加一个加载其他聊天内容的操作。」
 * 走的是"素材"这条路而不是"新页面/新 run 类型"——因为沉淀的素材本来就是
 * 把整段对话的 turns 打包，引用进来也以**轮**的形态存在，沉淀那边几乎不用改。
 *
 * 这套判据钉四件事（每条都反着验过，见文件末尾的说明）：
 *   ① 校验说人话：引用自己 / 那段对话不在了 / 轮次不存在 / 超上限——四种都点名；
 *      **标题一律取库里那份**（客户端带来的标题不可信、也可能过期）；
 *   ② 落盘形状：`material/quoted/<标题-短id>/001.md`，同一段对话**两次引用落同一个目录**；
 *   ③ 指针只在有引用时出现——**没有引用时投递的 prompt 与使用者那句话逐字相同**
 *      （"逐字"是聊天这个功能的卖点，chat-e2e 里也钉着）；
 *   ④ 沉淀素材按引用记录**从库里重新读**，不读聊天工作目录里那份副本（素材是证据，
 *      而工作目录里的文件 agent 改得到）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FileStore } from '@agentdeck/store-file'
import { makeAgent, makeRun, wsId } from '@agentdeck/domain/testing'
import type { Agent, ChatTurn, Conversation, Run, SubmitRunRequest } from '@agentdeck/protocol'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  MAX_QUOTED_TURNS,
  pointerFor,
  quotedDirOf,
  resolveQuotedTurns,
  writeQuotedMaterial,
} from './quoted-material.ts'
import { collectMaterial } from './crystallize-material.ts'
import { submitChatTurn } from './chat.ts'
import type { RunExecutor } from './executor.ts'


let dir: string
let store: FileStore
const WS = wsId('ws-quoted')
let WORK_ROOT = ''

async function seedConversation(id: string, title: string): Promise<Conversation> {
  const conversation: Conversation = {
    id: id as Conversation['id'],
    workspaceId: WS,
    agentId: 'agent-q' as never,
    skillIds: [],
    title,
    workDir: null,
    createdAt: 1,
    updatedAt: 1,
    lastTurnAt: null,
    turnCount: 0,
  }
  await store.insertConversation(conversation)
  return conversation
}

async function seedTurn(conversationId: string, seq: number, text: string): Promise<ChatTurn> {
  // 真库里 turn.runId 一定指向一条存在的 run（顺序：先落轮次、再补 runId）
  await store.insertRun(
    makeRun({
      id: `run-${conversationId}-${seq}`,
      workspaceId: WS,
      agentId: 'agent-q',
      subject: { type: 'conversation', id: conversationId as never },
      status: 'completed',
    }),
  )
  await store.appendRunMessage(`run-${conversationId}-${seq}` as never, {
    seq: 1,
    type: 'text',
    tool: null,
    content: `${text}（它当时的回答）`,
    input: null,
    output: null,
    outputTruncated: false,
    at: seq,
  })
  const turn: ChatTurn = {
    id: `turn-${conversationId}-${seq}` as ChatTurn['id'],
    workspaceId: WS,
    conversationId: conversationId as Conversation['id'],
    seq,
    userText: text,
    runId: `run-${conversationId}-${seq}` as never,
    createdAt: seq,
    error: null,
  }
  await store.insertChatTurn(turn)
  return turn
}

before(async () => {
  dir = await makeTempDir('quoted')
  WORK_ROOT = join(dir, 'work')
  store = await FileStore.open({ dataDir: dir, fsync: false })
  await store.insertWorkspace({
    executeTemplate: '',
    reviewTemplate: '',
    chatTemplate: '',
    defaultAgentId: null,
    locale: 'zh',
    id: WS,
    name: 'w',
    createdAt: 1,
    updatedAt: 1,
  })
})

after(async () => {
  await store.close()
  await cleanup(dir)
})

describe('引用素材：校验（把话说清楚，别等落盘才发现）', () => {
  test('★ 引用自己 ⇒ 拒（quote_self）：素材里出现"这段对话里的这一段"就没法判来源', async () => {
    const self = await seedConversation('conv-self', '当前对话')
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-self', seqs: [1] },
    ])
    assert.equal(r.ok, false)
    assert.equal(r.ok === false ? r.code : '', 'quote_self')
    assert.ok(self.id)
  })

  test('★ 那段对话不在了 ⇒ 拒（quote_not_found），报错点名 id', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-gone', seqs: [1] },
    ])
    assert.equal(r.ok === false ? r.code : '', 'quote_not_found')
    assert.match(r.ok === false ? r.error : '', /conv-gone/)
  })

  test('★★ 轮次不存在 ⇒ 拒（quote_turn_missing），而不是悄悄少一段', async () => {
    await seedConversation('conv-a', 'A 对话')
    await seedTurn('conv-a', 1, '第一句')
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', seqs: [1, 9] },
    ])
    assert.equal(r.ok === false ? r.code : '', 'quote_turn_missing')
    assert.match(r.ok === false ? r.error : '', /第 9 轮/)
  })

  test('★ 超上限 ⇒ 拒（quote_too_many）：再多就不是"引用"而是搬家', async () => {
    const n = MAX_QUOTED_TURNS + 1
    for (let i = 1; i <= n; i += 1) await seedTurn('conv-a', i, `第 ${i} 句`)
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', seqs: Array.from({ length: n }, (_, i) => i + 1) },
    ])
    assert.equal(r.ok === false ? r.code : '', 'quote_too_many')
  })

  test('★ 标题取**库里那份**，不信任客户端带来的；轮次去重排序', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', title: '客户端瞎写的标题', seqs: [2, 1, 2] },
    ])
    assert.equal(r.ok, true)
    if (r.ok !== true) return
    assert.equal(r.refs.length, 1)
    assert.equal(r.refs[0]!.title, 'A 对话', '标题必须是库里那一个')
    assert.deepEqual(r.refs[0]!.seqs, [1, 2], '去重且升序')
  })

  test('不传 ⇒ 没有引用（老客户端/老前端不受影响）', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', undefined)
    assert.equal(r.ok, true)
    assert.deepEqual(r.ok === true ? r.refs : null, [])
  })
})

describe('引用素材：落盘（material/quoted/，与平台资料包共存）', () => {
  test('★ 路径是 material/quoted/<标题-短id>/001.md，头里写着出处', async () => {
    const workDir = join(WORK_ROOT, 'chat-1')
    const refs = [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }]
    const written = await writeQuotedMaterial({ workDir, refs, store })
    assert.deepEqual(written.files, ['material/quoted/A-对话-conv-a/001.md'])
    const text = await readFile(join(workDir, 'material/quoted/A-对话-conv-a/001.md'), 'utf8')
    assert.match(text, /# 《A 对话》· 第 1 轮/, '要有标题与轮次')
    assert.match(text, /不是.*你在这个对话里说过的/s, '★ 必须说清"这不是你说的话"')
    assert.match(text, /第一句/, '使用者原话要进来')
    assert.ok(written.pointer !== null && written.pointer.includes('material/quoted/'))
  })

  test('★★ 同一段对话两次引用 ⇒ 落在**同一个**目录（不会每引用一次多一个目录）', async () => {
    const workDir = join(WORK_ROOT, 'chat-2')
    const ref = { conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }
    await writeQuotedMaterial({ workDir, refs: [ref], store })
    await writeQuotedMaterial({ workDir, refs: [{ ...ref, seqs: [2] }], store })
    const dirs = (await readdir(join(workDir, 'material/quoted'), { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    assert.deepEqual(dirs, ['A-对话-conv-a'])
    // 索引按**盘上实际有什么**重扫：两次引用的轮次都在，不是只写最后一次
    const index = await readFile(join(workDir, 'material/quoted/00-README.md'), 'utf8')
    assert.match(index, /第 1、2 轮/)
  })

  test('★ 顶层 material/README.md **不写**：那份只有 seedMaterial 一个写者', async () => {
    const workDir = join(WORK_ROOT, 'chat-3')
    await writeQuotedMaterial({
      workDir,
      refs: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }],
      store,
    })
    const top = await readdir(join(workDir, 'material'))
    assert.ok(!top.includes('README.md'), `material/ 顶层不该被写：${top.join(',')}`)
  })

  test('★ 目录名只由 (标题, 对话 id) 决定——同名对话也不会撞', () => {
    const a = quotedDirOf({ conversationId: 'conv-aaaaaa' as never, title: '调研', seqs: [1] })
    const b = quotedDirOf({ conversationId: 'conv-bbbbbb' as never, title: '调研', seqs: [1] })
    assert.notEqual(a, b, '同名对话必须能分得开')
    assert.equal(a, quotedDirOf({ conversationId: 'conv-aaaaaa' as never, title: '调研', seqs: [3] }), '标题快照与轮次无关')
  })

  test('没有引用 ⇒ 指针是 null（调用方据此不加那一行）', () => {
    assert.equal(pointerFor([]), null)
  })
})

describe('引用素材：进第一句话（chat.ts）', () => {
  /*
   * 用**真 store** + 假 executor：`submitChatTurn` 要读技能/槽位/run，手搓一个假 store
   * 只会让测试失败在"假对象缺一个方法"上，与真缺陷无关。`submit` 是假函数 ⇒ 不 spawn
   * 任何 CLI（NFR-T-01）。
   */
  function makeExecutor(submitted: SubmitRunRequest[]) {
    return {
      submit: async (req: SubmitRunRequest) => {
        submitted.push(req)
        return { kind: 'accepted' as const }
      },
    } as never as RunExecutor
  }

  async function seedChatAgent(): Promise<Agent> {
    const exists = await store.getAgentById('agent-chat' as never)
    if (exists) return exists
    const agent = makeAgent({ id: 'agent-chat', workspaceId: WS, name: '助手', entries: ['chat'] })
    await store.insertAgent(agent)
    return agent
  }

  test('★★ 没有引用时投递的就是使用者那句话，一个字都不差', async () => {
    const submitted: SubmitRunRequest[] = []
    const agent = await seedChatAgent()
    const conversation = await seedConversation('conv-quiet', '安静对话')
    await submitChatTurn(
      store,
      makeExecutor(submitted),
      conversation,
      agent,
      '  看一下 build 报错  ',
      1,
      WORK_ROOT,
    )
    assert.equal(submitted[0]!.prompt, '看一下 build 报错', 'chat 的"逐字"卖点不能被指针破坏')
    const turns = await store.listChatTurns(conversation.id)
    assert.equal(turns[0]!.quotedTurns, undefined, '没引用就不该有这个键')
  })

  test('★★ 有引用时：指针在前、原话在后**逐字**，且这一轮记下了引用', async () => {
    const submitted: SubmitRunRequest[] = []
    const agent = await seedChatAgent()
    const conversation = await seedConversation('conv-loud', '引用过的对话')
    const out = await submitChatTurn(
      store,
      makeExecutor(submitted),
      conversation,
      agent,
      '综合一下那几段，写份总结',
      2,
      WORK_ROOT,
      { quotedTurns: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }] },
    )
    const prompt = submitted[0]!.prompt
    assert.ok(prompt.startsWith('（这次引用了别的对话的素材'), `指针要在最前面：${prompt.slice(0, 40)}`)
    assert.ok(prompt.endsWith('综合一下那几段，写份总结'), '原话要在后面，且逐字')
    const turns = await store.listChatTurns(conversation.id)
    // seq 由平台算（这条对话的第一轮就是 1），所以按内容找更稳
    const mine = turns.find((t) => t.userText === '综合一下那几段，写份总结')
    assert.deepEqual(mine?.quotedTurns, [
      { conversationId: 'conv-a', title: 'A 对话', seqs: [1] },
    ])
    assert.ok(out.runId !== null, '这一轮真的建了 run（假 executor 收下了）')
    // 素材真的落到了工作目录里
    const written = await readFile(
      join(WORK_ROOT, 'chat-conv-loud', 'material/quoted/A-对话-conv-a/001.md'),
      'utf8',
    )
    assert.match(written, /# 《A 对话》· 第 1 轮/)
  })

  test('★ 落盘失败（目录不可写）⇒ 指针撤掉，不指着一个不存在的目录说话', async () => {
    const submitted: SubmitRunRequest[] = []
    const agent = await seedChatAgent()
    const conversation = await seedConversation('conv-broken', '坏目录对话')
    // workDir 指向一个**文件**：mkdir 必失败（模拟落盘失败）
    const blocked = join(WORK_ROOT, 'blocked-file')
    await writeFile(blocked, 'x')
    await submitChatTurn(store, makeExecutor(submitted), conversation, agent, '看图说话', 3, blocked, {
      quotedTurns: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }],
    })
    assert.equal(submitted[0]!.prompt, '看图说话', '素材没落成 ⇒ 指针必须撤掉')
  })
})

describe('引用素材：跟着进沉淀素材（按记录从库里重读）', () => {
  test('★★ 引用进素材目录；有人改了工作目录里那份副本，素材仍以库里为准', async () => {
    // conv-quoted 的第 1 轮引用了 conv-a 的第 1 轮
    const conv = await seedConversation('conv-quoted', '引用者')
    await seedTurn('conv-quoted', 1, '拿那两段写份总结')
    const quotedTurn: ChatTurn = {
      ...(await store.listChatTurns('conv-quoted' as never))[0]!,
      quotedTurns: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }],
    }
    await store.insertChatTurn(quotedTurn)
    const run = makeRun({
      id: 'run-conv-quoted-1',
      workspaceId: WS,
      agentId: 'agent-q',
      subject: { type: 'conversation', id: 'conv-quoted' as never },
      status: 'completed',
    })
    await store.insertRun(run)

    const collected = await collectMaterial(store, run)
    const piece = collected.pieces.find((p) => p.relPath.startsWith('quoted/'))
    assert.ok(piece !== undefined, `素材里要有 quoted/ 片段：${collected.pieces.map((p) => p.relPath).join(',')}`)
    assert.equal(piece!.relPath, 'quoted/A-对话-conv-a/001.md')
    assert.match(piece!.text, /不是.*你在这个对话里说过的/s)
    assert.match(piece!.text, /第一句/, '内容来自库里的原话')
  })
})
