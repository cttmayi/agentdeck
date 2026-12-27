/**
 * 引用素材（D320）：**别的对话**里的若干轮能被带进这一轮。
 *
 * 使用者：「我们先回过头来看『沉淀』……在聊天页增加一个加载其他聊天内容的操作。」
 * 走的是"素材"这条路而不是"新页面/新 run 类型"——因为沉淀的素材本来就是
 * 把整段对话的 turns 打包，引用进来也以**轮**的形态存在，沉淀那边几乎不用改。
 *
 * 这套判据钉五件事（每条都反着验过，见文件末尾的说明）：
 *   ① 校验说人话：引用自己 / 那段对话不在了 / 轮次不存在 / 范围写错——都点名；
 *      **标题一律取库里那份**（客户端带来的标题不可信、也可能过期）；
 *   ② 落盘形状（★ D336 改过）：`material/quoted/<标题-短id>.md` 是**可读版**，
 *      同名目录下的 `raw/<轮次>.md` 是**原始记录**；同一段对话两次引用落同一处；
 *   ③ **可读版里只有原话 + 回答**，工具记录折叠成一行（真机上 94% 的素材是工具噪音）；
 *   ④ 指针只在有引用时出现——**没有引用时投递的 prompt 与使用者那句话逐字相同**
 *      （"逐字"是聊天这个功能的卖点，chat-e2e 里也钉着）；
 *   ⑤ 素材按引用记录**从库里重新读**，不读聊天工作目录里那份副本（素材是证据）。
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
  MAX_READABLE_CHARS,
  quotedDirOf,
  resolveQuotedTurns,
  writeQuotedMaterial,
} from './quoted-material.ts'
import { attachmentsOf, writeAttachment } from './attachments.ts'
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
    lastSeenTerminalTurnId: null,
    pinnedAt: null,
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
  /*
   * ★ D336：一轮真实记录里**还有工具调用与结果**（真机上它占 94%）。
   *   夹具必须有——否则"可读版把工具记录折叠成一行"这条判据什么都没量到。
   */
  await store.appendRunMessage(`run-${conversationId}-${seq}` as never, {
    seq: 2,
    type: 'tool_use',
    tool: 'command',
    content: '',
    input: { command: 'ls -la' },
    output: null,
    outputTruncated: false,
    at: seq,
  })
  await store.appendRunMessage(`run-${conversationId}-${seq}` as never, {
    seq: 3,
    type: 'tool_result',
    tool: 'command',
    content: 'total 0',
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
    origin: { kind: 'human' },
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

  /**
   * ★★ D336：**只发 `{ conversationId, mode }` 就能整段引用**，而且不再被轮数挡住。
   *
   * 原来有一条"一次最多 30 轮 ⇒ 拒"。整段引用之后它成了拦路石（一段正常的 40 轮
   * 对话直接引不了），而真正要防的是"可读版大到读不动"——那条改由落盘时的字符上限管
   * （见下面那组用例）。这里钉：40 轮照样引进来，而且 `seqs` 是**服务端按此刻库里
   * 算出的快照**（界面不必先读一遍轮次）。
   */
  test('★★ 整段引用：只给 mode，40 轮照收；seqs 由服务端算成快照', async () => {
    for (let i = 1; i <= 40; i += 1) await seedTurn('conv-a', 100 + i, `第 ${100 + i} 句`)
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', mode: 'all' },
    ])
    assert.equal(r.ok, true)
    if (r.ok !== true) return
    assert.equal(r.refs[0]!.mode, 'all')
    assert.equal(r.refs[0]!.seqs.length, 41, '库里此刻的全部轮次（含前面用例种的）')
  })

  test('★ mode = recent ⇒ 只取最近 10 轮；userOnly 也照收', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', mode: 'recent' },
    ])
    assert.equal(r.ok, true)
    if (r.ok !== true) return
    assert.equal(r.refs[0]!.seqs.length, 10, '最近 10 轮')
    assert.equal(r.refs[0]!.seqs.at(-1), 140, '最新那一轮在里面')

    const only = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', mode: 'userOnly' },
    ])
    assert.equal(only.ok, true)
    if (only.ok !== true) return
    assert.equal(only.refs[0]!.mode, 'userOnly')

    const bad = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', mode: 'everything' },
    ])
    assert.equal(bad.ok === false ? bad.code : '', 'quote_bad_mode', '范围写错要点名')
  })

  test('★ 标题取**库里那份**，不信任客户端带来的；轮次去重排序', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', [
      { conversationId: 'conv-a', title: '客户端瞎写的标题', seqs: [102, 101, 102] },
    ])
    assert.equal(r.ok, true, r.ok === false ? r.error : '')
    if (r.ok !== true) return
    assert.equal(r.refs.length, 1)
    assert.equal(r.refs[0]!.title, 'A 对话', '标题必须是库里那一个')
    assert.deepEqual(r.refs[0]!.seqs, [101, 102], '去重且升序')
  })

  test('不传 ⇒ 没有引用（老客户端/老前端不受影响）', async () => {
    const r = await resolveQuotedTurns(store, WS, 'conv-self', undefined)
    assert.equal(r.ok, true)
    assert.deepEqual(r.ok === true ? r.refs : null, [])
  })
})

describe('引用素材：落盘（attachments/quoted/，D337 起不再占 material/）', () => {
  /**
   * ★★★ D336 的形状：**可读版一份** + **每轮一份原始记录**。
   *
   * 可读版里只能有"原话 + 回答"；工具记录折叠成一行（并指向 raw，证据不丢）。
   * 这条是这次改动的核心——原来每轮一个文件、每个文件塞满工具日志，真机上
   * 94% 的内容是噪音。
   */
  /**
   * ★★★ D346（使用者）：① 可读版**收进这段对话自己的目录**（不再与同名目录并列）；
   *   ② 名字用**英文** `transcript.md`（与仓库里既有的 `MEMORY_TRANSCRIPT_FILE` 同名同义）；
   *   ③ 不再维护 `00-README.md` 索引（使用者：「感觉没有必要」）。
   */
  test('★★★ 一段对话 = 一个目录：目录名 → transcript.md + raw/，且不再写索引', async () => {
    const workDir = join(WORK_ROOT, 'chat-1')
    const refs = [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }]
    const written = await writeQuotedMaterial({ workDir, refs, store, workRoot: WORK_ROOT })
    assert.deepEqual(written.files, [
      'attachments/quoted/A-对话-conv-a/transcript.md',
      'attachments/quoted/A-对话-conv-a/raw/001.md',
    ])
    const readable = await readFile(
      join(workDir, 'attachments/quoted/A-对话-conv-a/transcript.md'),
      'utf8',
    )
    assert.match(readable, /# 《A 对话》（引用的素材 · 可读版）/)
    assert.match(readable, /## 第 1 轮/)
    assert.match(readable, /\*\*使用者\*\*：第一句/, '使用者原话要进来')
    assert.match(readable, /不是.*你在这个对话里说过的/s, '★ 必须说清"这不是你说的话"')
    assert.match(readable, /执行记录：\d+ 次工具调用/, '工具记录折叠成一行')
    assert.match(readable, /raw\/001\.md/, '折叠的那行要指向原始记录')
    /*
     * ★★ D347（使用者：「不用复制，只用告诉在 transcript.md 中标注原 workspace 的路径」）：
     *   可读版头部要写出**原对话的工作目录**，而且**不复制**里面的任何文件。
     */
    assert.match(readable, /原对话的工作目录：`/, '头部要写出原对话的工作目录')
    assert.ok(
      readable.includes(`原对话的工作目录：\`${join(WORK_ROOT, 'chat-conv-a')}\``),
      '没指定目录的对话，那条路径就是自动分配的 <workRoot>/chat-<id>',
    )
    assert.match(readable, /读不到就如实说读不到/, '要提醒它那个目录可能已被清理')
    assert.equal(
      /\[工具结果\]/.test(readable),
      false,
      '★ 工具结果不许进可读版（这正是那 94% 噪音）',
    )

    // 原始记录：完整证据还在
    const raw = await readFile(
      join(workDir, 'attachments/quoted/A-对话-conv-a/raw/001.md'),
      'utf8',
    )
    assert.match(raw, /（原始记录）/)
    assert.match(raw, /## 执行记录/)

    // ★ D346：`00-README.md` 那份索引不再生成
    const quotedDir = await readdir(join(workDir, 'attachments/quoted'))
    assert.deepEqual(quotedDir, ['A-对话-conv-a'], '目录里只有这段对话（没有索引页）')
    /*
     * ★ D347：**没有复制**原对话工作目录里的任何文件——一段引用的目录里只有
     *   `transcript.md` 与 `raw/`（产物只给路径，不搬字节）。
     */
    const inside = (await readdir(join(workDir, 'attachments/quoted/A-对话-conv-a'))).sort()
    assert.deepEqual(inside, ['raw', 'transcript.md'], '不复制产物：只有可读版与原始记录')
  })

  /**
   * ★★ 可读版有**总长上限**：超了就从最早的轮次开始不放进去，**并如实写一行**
   *   哪几轮没进（原文仍在 raw/）。不静默截断——"素材少了"和"本来就没有"长得一样。
   */
  test('★★ 可读版超长 ⇒ 从最早那轮开始省略，且写明；raw 一轮不少', async () => {
    const workDir = join(WORK_ROOT, 'chat-long')
    const per = Math.ceil(MAX_READABLE_CHARS / 2) + 1_000
    const long = 'x'.repeat(per)
    for (const seq of [1, 2, 3]) await seedTurn('conv-long', seq, long)
    const refs = [
      { conversationId: 'conv-long' as never, title: '长对话', seqs: [1, 2, 3], mode: 'all' as const },
    ]
    const written = await writeQuotedMaterial({ workDir, refs, store, workRoot: WORK_ROOT })
    const readablePath = `attachments/quoted/${quotedDirOf({ conversationId: 'conv-long' as never, title: '长对话', seqs: [1] })}/transcript.md`
    const readable = await readFile(join(workDir, readablePath), 'utf8')
    assert.match(readable, /更早的 2 轮（第 1、2 轮）太长，没放进这一份可读版/, '要写明省略了哪几轮')
    assert.match(readable, /## 第 3 轮/, '最新的那一轮要在（兜底：至少留一轮）')
    assert.equal(/## 第 1 轮/.test(readable), false, '最早那两轮不进可读版')
    assert.ok(readable.length <= MAX_READABLE_CHARS * 1.2, `可读版整体要接近上限（现在 ${String(readable.length)}）`)
    const rawDir = await readdir(join(workDir, readablePath.replace(/\/transcript\.md$/, ''), 'raw'))
    assert.equal(rawDir.length, 3, '★ 原始记录一轮都不许少（证据不截断）')
    assert.equal(written.files.length, 4, '1 份可读版 + 3 份 raw')
  })

  test('★★ 同一段对话两次引用 ⇒ 落在**同一个**目录（不会每引用一次多一个目录）', async () => {
    const workDir = join(WORK_ROOT, 'chat-2')
    const ref = { conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }
    await writeQuotedMaterial({ workDir, refs: [ref], store, workRoot: WORK_ROOT })
    await writeQuotedMaterial({ workDir, refs: [{ ...ref, seqs: [2] }], store, workRoot: WORK_ROOT })
    const dirs = (await readdir(join(workDir, 'attachments/quoted'), { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    assert.deepEqual(dirs, ['A-对话-conv-a'])
    /*
     * ★ D346：索引页删了，所以这里直接看**盘上**——两次引用的轮次都在（不是只写最后一次），
     *   而目录只有一个。
     */
    const raws = (await readdir(join(workDir, 'attachments/quoted/A-对话-conv-a/raw'))).sort()
    assert.deepEqual(raws, ['001.md', '002.md'])
    // 只看目录名会被"索引正好合得上"骗过去；这条还要求 transcript 只此一份
    const inside = (await readdir(join(workDir, 'attachments/quoted/A-对话-conv-a'))).sort()
    assert.deepEqual(inside, ['raw', 'transcript.md'])
  })

  /**
   * ★★ D337：**`material/` 一个字节都不写**。
   *
   * 改之前引用落在 `material/quoted/`（D336），理由是"material 是既有词汇"。使用者
   * 2026-11 定了新根（`attachments/`）：`material/` 是**平台维护的资料**，附件是
   * **这一次的输入**，两者不该长在一起。这条判据钉的就是"别再把附件写回 material/"。
   */
  test('★★ 引用素材只写 attachments/：material/ 连目录都不建', async () => {
    const workDir = join(WORK_ROOT, 'chat-3')
    await writeQuotedMaterial({
      workDir,
      refs: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }],
      store,
      workRoot: WORK_ROOT,
    })
    const top = await readdir(workDir)
    assert.ok(!top.includes('material'), `material/ 不该被建出来：${top.join(',')}`)
    assert.ok(top.includes('attachments'), '附件根要在')
  })

  test('★ 目录名只由 (标题, 对话 id) 决定——同名对话也不会撞', () => {
    const a = quotedDirOf({ conversationId: 'conv-aaaaaa' as never, title: '调研', seqs: [1] })
    const b = quotedDirOf({ conversationId: 'conv-bbbbbb' as never, title: '调研', seqs: [1] })
    assert.notEqual(a, b, '同名对话必须能分得开')
    assert.equal(a, quotedDirOf({ conversationId: 'conv-aaaaaa' as never, title: '调研', seqs: [3] }), '标题快照与轮次无关')
  })

  /*
   * ⚠️ D337：这里原来钉的是「没有引用 ⇒ 指针是 null」。**指针这个概念没了**——
   *   附件清单改由模版的第 ④ 块渲染（`renderAttachments`），没有附件就整块不发。
   *   那条意图由 `attachments.test.ts` 的"没传 ⇒ 空数组"与第一句话那边的
   *   "空附件不发 ④"共同接着。
   */
  test('★ D337：引用素材落在 attachments/quoted/（不再占 material/）', async () => {
    const workDir = join(WORK_ROOT, 'chat-moved')
    await writeQuotedMaterial({
      workDir,
      refs: [{ conversationId: 'conv-a' as never, title: 'A 对话', seqs: [1] }],
      store,
      workRoot: WORK_ROOT,
    })
    assert.equal(
      await readFile(join(workDir, 'attachments/quoted/A-对话-conv-a/transcript.md'), 'utf8').then(
        () => true,
        () => false,
      ),
      true,
    )
    assert.equal(await readFile(join(workDir, 'material')).then(() => true, () => false), false, 'material/ 一个字节都不写')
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

  /**
   * ★★★ D337：**附件不再改 prompt**——投递的 `prompt` 与使用者那句话逐字相同，
   *   附件走 `attachments`（由第 ④ 块渲染清单）。
   *
   * 改之前这条判据盯的是"指针在前、原话在后"：指针是 `chat.ts` 拼进 prompt 的。
   * 使用者 2026-11：「不要偷偷修改 prompt，一定要呈现在模版中」⇒ 那条意图整体翻转。
   */
  test('★★★ 带附件的这一轮：prompt 仍**逐字**，附件走 attachments（不改正文）', async () => {
    const submitted: SubmitRunRequest[] = []
    const agent = await seedChatAgent()
    const conversation = await seedConversation('conv-loud', '引用过的对话')
    const attachment = {
      id: 'att-1',
      kind: 'quote' as const,
      label: '《A 对话》整段，1 轮',
      files: ['attachments/quoted/A-对话-conv-a.md'],
      source: { kind: 'quote' as const, conversationId: 'conv-a' as never, seqs: [1] },
    }
    const out = await submitChatTurn(
      store,
      makeExecutor(submitted),
      conversation,
      agent,
      '综合一下那几段，写份总结',
      2,
      WORK_ROOT,
      { attachments: [attachment] },
    )
    const request = submitted[0]!
    assert.equal(request.prompt, '综合一下那几段，写份总结', '★ prompt 一个字都不许被改（D49 复归）')
    assert.deepEqual(request.attachments, [attachment], '附件交给投递层（④ 块渲染清单）')

    const turns = await store.listChatTurns(conversation.id)
    const mine = turns.find((t) => t.userText === '综合一下那几段，写份总结')
    assert.deepEqual(mine?.attachments, [attachment], '这一轮记下了它带的附件')
    assert.equal(mine?.quotedTurns, undefined, '新记录不再写老字段')
    assert.ok(out.runId !== null, '这一轮真的建了 run（假 executor 收下了）')
  })

  /**
   * ⚠️ D337：这条原来钉的是"落盘失败 ⇒ 指针撤掉"——那时落盘发生在 `submitChatTurn` 里。
   *   现在落盘在 **attach 那一刻**（`POST …/attachments`），`submitChatTurn` 只接收路径，
   *   所以"落盘失败"这个分支整条消失了；"不许指着不存在的目录说话"改由**路由的
   *   `verifyAttachments`** 兜住（见 `attachments.test.ts`：路径不在 attachments/ 下、
   *   或没落盘就发上来，一律 400）。
   */
  test('★★ D337：submitChatTurn 不再落盘——它只收已落好的路径', async () => {
    const submitted: SubmitRunRequest[] = []
    const agent = await seedChatAgent()
    const conversation = await seedConversation('conv-broken', '坏目录对话')
    // workDir 指向一个**文件**：以前 mkdir 会失败、指针被撤；现在整条路不碰盘
    const blocked = join(WORK_ROOT, 'blocked-file')
    await writeFile(blocked, 'x')
    await submitChatTurn(store, makeExecutor(submitted), conversation, agent, '看图说话', 3, blocked, {
      attachments: [
        {
          id: 'att-x',
          kind: 'file',
          label: 'x.md',
          files: ['attachments/files/x.md'],
          source: { kind: 'file', name: 'x.md', binary: false },
        },
      ],
    })
    assert.equal(submitted[0]!.prompt, '看图说话', 'prompt 依旧逐字（不因附件而变）')
    assert.equal(submitted[0]!.attachments?.length, 1, '附件照旧交给投递层')
  })
})
