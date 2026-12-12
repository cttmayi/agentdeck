import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { execFileSync } from 'node:child_process'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * ══════════════════════════════════════════════════════════════════
 * 斜杠命令（`/kb` 这类）端到端
 * ══════════════════════════════════════════════════════════════════
 *
 * 两条链路，缺一条这份就不成立：
 *   ① `GET /api/slash` / `POST /api/slash/expand` 本身（清单与展开）；
 *   ② **展开出来的那段话真的被投递出去**，而且**逐字相同**——这是本功能唯一的
 *      交付物。少这一条的话，一个"展开得挺好、但发送还是发原句"的实现会全绿，
 *      而使用者看到的是一句 `/kb` 被智能体当成聊天话题（本仓库最熟悉的形状：
 *      每一步都成功，只有结果不对）。
 *
 * 还有一份**对照组**：同一台 daemon、同一条发送链路，一句普通中文文本**逐字**
 * 到达 CLI。没有它，"把一切都当命令展开"的实现过得了上面每一条。
 *
 * ⚠️ 这里不用真 CLI（NFR-T-01）：注入假 `AgentBackend`，它只记录"这次被交代了什么"。
 */

class RecordingBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true
  /** 每次 run 投递出去的那段文本（= CLI 收到的全部内容）。 */
  seen: string[] = []

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.seen.push(opts.prompt)
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '好。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '好。',
        durationMs: 2,
        sessionId: 'slash-session',
        usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 100, costSource: 'provider' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

let dataDir: string
let notesDir: string
let daemon: DaemonHandle
let backend: RecordingBackend
let agentId: string
let conversationId: string

const json = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: await res.json().catch(() => null) }
}

const postJson = (path: string, body: unknown): Promise<{ status: number; body: unknown }> =>
  json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

async function waitForTerminal(runId: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { body } = await json(`/api/runs/${runId}`)
    const status = (body as { status?: string } | null)?.status
    if (status !== undefined && ['completed', 'failed', 'cancelled'].includes(status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 一直没到终态`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

before(async () => {
  dataDir = await makeTempDir('slash-e2e-data')
  // 命令文案里写的是**这个对话的工作目录** ⇒ 夹具给它一个确定的目录，
  // 断言才对得上"文案里那个路径就是这个对话真正干活的路径"。
  notesDir = await makeTempDir('slash-e2e-notes')
  backend = new RecordingBackend()
  daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend,
    onWarn: () => {},
    onInfo: () => {},
  })
  const agents = await json('/api/agents')
  const list = (agents.body as { agents: Array<{ id: string; builtin?: boolean }> }).agents
  const first = list[0]
  assert.ok(first !== undefined, '夹具：至少要有一个可选执行者')
  if (first.builtin === true) {
    const created = await postJson('/api/agents', { name: '斜杠夹具执行者', instructions: '' })
    assert.equal(created.status, 201, '夹具：要能建一条执行者')
    agentId = (created.body as { id: string }).id
  } else {
    agentId = first.id
  }
  const conv = await postJson('/api/conversations', { agentId, text: '', workDir: notesDir })
  assert.equal(conv.status, 201, JSON.stringify(conv.body))
  conversationId = (conv.body as { conversation: { id: string } }).conversation.id
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
  await cleanup(notesDir)
})

describe('能力标志：界面靠它决定弹不弹提示', () => {
  test('`/api/identity` 报出 slash-commands', async () => {
    const { status, body } = await json('/api/identity')
    assert.equal(status, 200)
    const caps = (body as { capabilities?: string[] }).capabilities ?? []
    assert.ok(caps.includes('slash-commands'), `能力的清单里要有它：${caps.join(',')}`)
  })
})

describe('GET /api/slash：清单', () => {
  test('给出命令词与一行用法（界面不硬编码任何命令名）', async () => {
    const { status, body } = await json('/api/slash')
    assert.equal(status, 200)
    /*
     * ★ D513：清单多了一个 `kind`（`builtin` = 平台内置命令；`skill` = 执行者自带的技能，
     * 带 `conversationId` 时才会出现）。这里没传对话 ⇒ 只有内置命令。
     */
    const items = (body as { items?: Array<{ name: string; usage: string; kind?: string }> }).items ?? []
    assert.deepEqual(items, [{ name: 'kb', usage: '/kb [后缀]', kind: 'builtin' }])
  })
})

describe('POST /api/slash/expand：展开', () => {
  const expand = (text: string, id = conversationId): Promise<{ status: number; body: unknown }> =>
    postJson('/api/slash/expand', { conversationId: id, text })

  /*
   * ★ 2026-12（使用者修订）：**"有没有库"由代码判**（一次 `stat`），文案里**不带
   *   绝对路径**——执行那一轮的进程 cwd 就是工作目录，相对写法足够。
   *
   * ⚠️ 判据是"文案里**没有**这个绝对路径"：反过来（"有那句绝对路径"）曾经是这一条
   *   断言，现在它变成了一条反面判据——绝对路径跨设备失效、也把家目录抄进聊天记录。
   */
  test('`/kb` ⇒ 主题是工作目录里的库、相位由代码判、文案里没有绝对路径', async () => {
    const { status, body } = await expand('/kb')
    assert.equal(status, 200)
    const out = body as { name: string | null; prompt: string }
    assert.equal(out.name, 'kb')
    assert.ok(out.prompt.includes('.agentdeck/kb/wiki/index.md'), '相位判据要写在文案里')
    assert.ok(out.prompt.includes('.md'), '默认后缀是 md')
    assert.ok(!out.prompt.includes(notesDir), '文案里不该出现工作目录的绝对路径')
  })

  test('`/kb md,txt` ⇒ 两个后缀都进文案', async () => {
    const { body } = await expand('/kb md,txt')
    const prompt = (body as { prompt: string }).prompt
    assert.ok(prompt.includes('.md、.txt'), prompt.slice(0, 120))
  })

  /*
   * ★ 不是命令 ⇒ `name: null` + 空串，**不是 404/400**。
   *   聊天框里 `/usr/bin/env` 这种文本一点都不少见；把它当错误，等于让"发一句
   *   普通消息"变成一次失败。
   */
  test('不命中的文本 ⇒ name 为 null（前端据此原样发送）', async () => {
    for (const text of ['普通一句话', '/usr/bin/env', '/kbx', '/']) {
      const { status, body } = await expand(text)
      assert.equal(status, 200, `${text} 不该是错误`)
      assert.deepEqual(body, { name: null, prompt: '' }, text)
    }
  })

  /*
   * ★ 不是命令时**连会话都不看**（早退）：所以随便给个 id 也照样 200。
   *   这一条同时钉住"普通消息发出去时不额外依赖会话是否存在"。
   */
  test('不是命令 ⇒ 不需要会话存在（早退，不读存储）', async () => {
    const { status, body } = await expand('普通一句话', 'no-such-conversation')
    assert.equal(status, 200)
    assert.deepEqual(body, { name: null, prompt: '' })
  })

  /* 是命令 ⇒ 必须先认证这个对话（展开要用它的工作目录） */
  test('是命令但对话不存在 ⇒ 404（不拿一个凭空猜的目录去展开）', async () => {
    const { status } = await expand('/kb', 'no-such-conversation')
    assert.equal(status, 404)
  })

  /*
   * ★★ 空参数要"粘"住上一次的后缀（使用者 2026-12：`/kb txt.` 然后 `/kb ,`
   *   「我期待第二次是保持 txt 的」）。这一条走的是**真 HTTP 接口**，
   *   验的是"界面上少打几个字，不会静默换口径"这件事在整条链上都成立。
   */
  test('★★ `/kb txt` 之后 `/kb`（空参数）⇒ 口径仍粘在 txt', async () => {
    await writeFile(join(notesDir, '空白.md'), '# 空白\n', 'utf8')
    await writeFile(join(notesDir, '笔记.txt'), 'txt\n', 'utf8')

    const first = await expand('/kb txt')
    const firstPrompt = (first.body as { prompt: string }).prompt
    assert.match(firstPrompt, /只看这些后缀：\.txt/)
    assert.ok(!firstPrompt.includes('--ext'), '命令归说明书（D445）')

    const second = await expand('/kb')
    const secondPrompt = (second.body as { prompt: string }).prompt
    assert.match(secondPrompt, /只看这些后缀：\.txt/, '第二次必须仍是 txt，不许掉回 md')
    assert.match(secondPrompt, /只看这些后缀：\.txt/)
    /* ★ D443：清单归脚本——真跑那条命令，md 那份照样不会被收进来 */
    const scanAt = join(notesDir, '.agentdeck/kb/platform/scan.mjs')
    /* ★ D445：不带参数 —— 脚本沿用平台记在账本里的口径（txt） */
    const report = execFileSync(process.execPath, [scanAt], { encoding: 'utf8' })
    assert.match(report, /后缀 \.txt/)
    assert.ok(report.includes('笔记.txt'))
    assert.ok(!report.includes('空白.md'), '拴住的好处：md 树不会被当成新增')

    // 收尾：把资料与账本都清掉，后面的用例看到的仍是一间空目录
    for (const name of ['空白.md', '笔记.txt']) await rm(join(notesDir, name), { force: true })
    await rm(join(notesDir, '.agentdeck'), { recursive: true, force: true })
  })

  /*
   * ★★ 相位的分界（同一条修订）：`index.md` 不存在时说"建库"，存在之后说"更新"。
   *   这一条要的是**同一台 daemon、同一个对话、同一句 `/kb`，只因为盘上多了一个文件
   *   就换了说法**——那正是"由代码判"的全部意义（模型不用猜、也不会猜错）。
   */
  test('★★ 盘上有没有 index.md ⇒ 建库 / 更新（同一句命令，两种说法）', async () => {
    // 目录里先放一份资料：这样"更新"那份才有清单可列（空目录只会说"没有变化"）
    await writeFile(join(notesDir, '第一篇.md'), '# 第一篇\n', 'utf8')

    const before = await expand('/kb')
    const beforePrompt = (before.body as { prompt: string }).prompt
    assert.match(beforePrompt, /这次是\*\*建库\*\*/)
    /* ★ D443：份额与清单归脚本（那段话只给相位、后缀与那条命令） */
    assert.ok(!beforePrompt.includes('口径内共'), '份额是脚本报的')
    assert.ok(!beforePrompt.includes('第一篇.md'), '逐条清单也是脚本报的')
    assert.ok(!beforePrompt.includes('scan.mjs'), '命令归说明书')

    /*
     * ★★ D438：建库那一趟，平台文件**已经落进工作目录**了（说明书 + 自检脚本）。
     *   这一段是那段话"去读 guide.md"那句话的凭据：文件不在，那句话就是悬空引用。
     */
    const guidePath = join(notesDir, '.agentdeck/kb/platform/guide.md')
    const checkPath = join(notesDir, '.agentdeck/kb/platform/check.mjs')
    assert.ok(await stat(guidePath).then(() => true, () => false), '说明书要落在 .agentdeck/kb/platform/')
    assert.ok(await stat(checkPath).then(() => true, () => false), '自检脚本要落在 .agentdeck/kb/platform/')
    assert.ok(beforePrompt.includes('.agentdeck/kb/platform/guide.md'), '那段话要指明说明书在哪')

    /* 索引住在 wiki/ 里（上游形状）：建库那一趟之后它就长这样 */
    await mkdir(join(notesDir, '.agentdeck/kb/wiki'), { recursive: true })
    await writeFile(join(notesDir, '.agentdeck/kb/wiki/index.md'), '# 知识库索引\n', 'utf8')

    /* 索引在了 ⇒ 同一句 `/kb` 换成"更新"，并给出同一条命令 */
    const after = await expand('/kb')
    const afterPrompt = (after.body as { prompt: string }).prompt
    assert.match(afterPrompt, /这次是\*\*更新\*\*/)
    assert.match(afterPrompt, /只读报告里的"新增"和"变更"/)
    assert.match(afterPrompt, /第一步不是读资料，是\*\*取清单\*\*/)

    /*
     * ★★ D442：账本记的是**已进库**，记账是智能体的活（`platform/mark.mjs`）。
     *   所以**还没记账**的时候，脚本会把这批全部报成"新增"——这不是 bug，是想要的真相：
     *   看见过 ≠ 做完过。（D443：份额与差集在脚本的报告里，不在那段话里。）
     */
    const scanPath = join(notesDir, '.agentdeck/kb/platform/scan.mjs')
    assert.ok(await stat(scanPath).then(() => true, () => false), '扫目录脚本也要落在 .agentdeck/kb/platform/')
    const scan = (): string => execFileSync(process.execPath, [scanPath], { encoding: 'utf8' })
    assert.match(scan(), /新增 1 \/ 变更 0 \/ 删除 0/, '没记账 ⇒ 仍算新增')
    assert.match(scan(), /相位 update/)

    /* 智能体真去记账（真跑那支笔）⇒ 再扫就没有变化了 */
    const markPath = join(notesDir, '.agentdeck/kb/platform/mark.mjs')
    execFileSync(process.execPath, [markPath, '--files', '第一篇.md'], { encoding: 'utf8' })
    assert.match(scan(), /新增 0 \/ 变更 0 \/ 删除 0/)
    assert.match(scan(), /本轮没有文件变化/)

    /* 再改一份 ⇒ 差集里就出现它（这一趟才真的要读） */
    await writeFile(join(notesDir, '第一篇.md'), '# 第一篇（改过）\n', 'utf8')
    const changed = scan()
    assert.match(changed, /变更 1/)
    assert.match(changed, /按上面的清单干/)

    // 收尾：把这条对话的"库"和那份资料都删掉，后面的用例看到的仍是一间空目录
    // （一条用例不许把状态留给下一条，否则判据之间会长出看不见的依赖）
    await rm(join(notesDir, '.agentdeck'), { recursive: true, force: true })
    await rm(join(notesDir, '第一篇.md'), { force: true })
  })

  test('命令词大小写不分（与界面同一口径）', async () => {
    const { body } = await expand('/KB')
    assert.equal((body as { name: string | null }).name, 'kb')
  })
})

describe('★★ 展开的那段话就是投递出去的那段话', () => {
  /*
   * 这是本功能唯一的交付物：`/kb` 的价值全在"智能体真的收到了那段口径"。
   * ⚠️ 判据是**逐字相同**（不是 `includes`）：包含式断言放得过"展开了一遍又包
   *   了一层"的实现，而那正是要防的。
   */
  test('展开 ⇒ 原样发出去 ⇒ 假 CLI 收到的逐字就是它', async () => {
    const expanded = await postJson('/api/slash/expand', {
      conversationId,
      text: '/kb',
    })
    assert.equal(expanded.status, 200)
    const prompt = (expanded.body as { prompt: string }).prompt
    assert.ok(prompt.length > 0)

    const turn = await postJson(`/api/conversations/${conversationId}/turns`, { text: prompt })
    assert.equal(turn.status, 202, JSON.stringify(turn.body))
    await waitForTerminal((turn.body as { runId: string }).runId)

    const sent = backend.seen.at(-1)
    assert.equal(sent, prompt, '★ 投递必须与展开结果逐字相同')
    assert.ok(!sent?.startsWith('/kb'), '★ 到达 CLI 的不该还是那三个字符的命令词')
  })

  /* 对照组：普通文本一个字都不该被改（防止"把一切都当命令"的实现蒙混过关） */
  test('普通文本 ⇒ 逐字到达（不展开、不包装）', async () => {
    const text = '帮我看下这个目录里都有什么'
    const turn = await postJson(`/api/conversations/${conversationId}/turns`, { text })
    assert.equal(turn.status, 202, JSON.stringify(turn.body))
    await waitForTerminal((turn.body as { runId: string }).runId)
    assert.equal(backend.seen.at(-1), text)
  })
})
