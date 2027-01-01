import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { ulid } from '@agentdeck/protocol'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { bundledMaterialRoot } from './material-seed.ts'
import { experimentPlatformReadRoot } from './experiment-context.ts'

/**
 * ══════════════════════════════════════════════════════════════════
 * 聊天那一轮**不套第一句话模版**（端到端）
 * ══════════════════════════════════════════════════════════════════
 *
 * 为什么要有这一份：模版是在**执行器**里套上去的（`executor.ts` 里那个
 * `renderFirstSentence`），所以"聊天不套模版"这件事在服务端那一侧的任何单元
 * 测试里都量不到——`chat.ts` 交给执行器的 `prompt` 本来就只有使用者那句话，
 * 套不套是下一站的事。只有把整条链跑起来、看假后端**真正收到的那段文本**，
 * 才证明得了。
 *
 * 这份里有一个**对照组**：同一条链上、同一台 daemon，任务那条路**照旧套模版**。
 * 少了它，一个"把模版整个关掉"的实现会让上面所有断言全绿——而那是在拆产品
 * 的主干，不是在做聊天。
 *
 * ⚠️ 判据是"**逐字相同**"，不是"包含"。`includes` 放得过"套了一层模版但那句话
 *    还在里面"，而套没套模版正是这条用例唯一要问的事。
 */

/** 只记录"这次被交代了什么"，其余按最小可用返回。 */
class RecordingBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  /** 每次 run 投递出去的那段文本（= CLI 收到的全部内容）。 */
  seen: string[] = []
  /** 每次投递的系统提示（①②）——任务那条路有，聊天那条路是空串。 */
  seenSystem: string[] = []
  seenWorkDirs: Array<string | undefined> = []
  seenEnvs: Array<Record<string, string>> = []
  /**
   * ★★ D522：**投递那一刻**，第一句话给的技能根目录里到底有什么（目录名清单）。
   *
   * 为什么必须在 `execute` 里抓：技能是"跑完就收走"的（`executor` 的 `cleanup` →
   * `removeInjectedSkills`），run 结束之后盘上已经没有了。原来想在用例里跑完再查，
   * 查到的是"文件不存在"——那不是缺陷，是查晚了。
   */
  seenSkillRoots: Array<{ root: string; entries: string[] }> = []

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.seen.push(opts.prompt)
    this.seenEnvs.push({ ...(opts.env ?? {}) })
    /*
     * ★ D533：默认模版不再给"技能正文根目录"那一行（codex/claude 自己注入词表），
     *   所以这里从**受管 CLAUDE_CONFIG_DIR** 拼出技能落点——它才是注入真正写到的地方
     *   （`<受管 home>/skills`，见 runtime-table 的 `runtimeHomeSubdir`）。
     */
    const configDir = opts.env?.['CLAUDE_CONFIG_DIR']
    const root = configDir ? join(configDir, 'skills') : ''
    this.seenSkillRoots.push({
      root,
      entries:
        root === '' || !existsSync(root)
          ? []
          : readdirSync(root, { withFileTypes: true })
              .filter((e) => e.isDirectory())
              .map((e) => e.name),
    })
    // 2026-09：任务那条路走 A 档 ⇒ ① 框架在系统提示里；聊天那条路逐字、没有系统提示
    this.seenSystem.push(opts.systemPrompt ?? '')
    this.seenWorkDirs.push(opts.workDir)
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '好。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '好。',
        durationMs: 2,
        sessionId: 'chat-session',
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

async function waitForTerminal(runId: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { body } = await json(`/api/runs/${runId}`)
    // `GET /api/runs/{id}` 直接返回那条 run（外面没有再包一层）
    const status = (body as { status?: string } | null)?.status
    if (status !== undefined && ['completed', 'failed', 'cancelled'].includes(status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 一直没到终态`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

let dataDir: string
let daemon: DaemonHandle
let backend: RecordingBackend
let agentId: string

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

const apiPath = (...segments: string[]): string =>
  ['', ...segments].join(String.fromCharCode(47))

/**
 * ★ 2026-11（D161）：首启**不再播种普通智能体**（「助手」现在是平台成员），所以这些
 *   e2e 原来那句 `list.find((a) => a.builtin !== true)` 已经取不到任何东西。
 *   它们真正需要的是"一个能改指令的执行者" ⇒ 自己建一条（这也是使用者的常规路径）。
 */
async function createExecutor(name: string): Promise<string> {
  const res = await fetch(`${daemon.url}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, instructions: '' }),
  })
  const body = (await res.json()) as { id: string }
  if (res.status !== 201) throw new Error(`建执行者失败：${res.status} ${JSON.stringify(body)}`)
  return body.id
}

before(async () => {
  dataDir = await makeTempDir('chat-e2e-data')
  const claudeSettingsSource = join(dataDir, 'user-claude', 'settings.json')
  await mkdir(join(dataDir, 'user-claude'), { recursive: true })
  await writeFile(claudeSettingsSource, JSON.stringify({ env: {} }), 'utf8')
  backend = new RecordingBackend()
  daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend,
    claudeSettingsSource,
    onWarn: () => {},
    onInfo: () => {},
  })
  const agents = await json('/api/agents')
  const list = (agents.body as { agents: Array<{ id: string; builtin?: boolean }> }).agents
  // ★ 2026-11（D161）：首启不播种普通 agent 了 ⇒ 自己建一条执行者
  agentId = await createExecutor('聊天夹具执行者')
  // ★ 给这个执行者写一段"指令"：任务那条路上它由模版的 {{instructions}} 送出去，
  //   而聊天那条路上没有模版——这条用例要把"它确实不在聊天里出现"也钉住。
  const patched = await json(`/api/agents/${agentId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instructions: '你是一个严谨的协作者。先理解任务，再动手。' }),
  })
  assert.equal(patched.status, 200, '夹具：执行者的指令要写得进去')
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
})

describe('D49 端到端：聊天投递的就是那句话', () => {
  test('平台管理者聊天拿到资料绝对路径，只读根也随运行环境送达', async () => {
    const listed = await json('/api/agents')
    const manager = (
      listed.body as { agents: Array<{ id: string; slot?: string | null }> }
    ).agents.find((agent) => agent.slot === 'platform-manager')
    assert.ok(manager, '启动对账应有平台管理者')

    const created = await postJson('/api/conversations', {
      agentId: manager.id,
      text: '先看看当前可用的资料',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const { conversation, turn } = created.body as {
      conversation: { id: string; workspaceId: string }
      turn: { runId: string }
    }
    await waitForTerminal(turn.runId)

    const delivered = [backend.seenSystem.at(-1) ?? '', backend.seen.at(-1) ?? ''].join('\n\n')
    const available = join(
      dataDir,
      'runtime',
      'platform-manager',
      conversation.workspaceId,
      'available.md',
    )
    assert.ok(delivered.includes(bundledMaterialRoot()), '随包资料根目录必须进入实际指令')
    assert.ok(delivered.includes(available), '现场清单绝对路径必须进入实际指令')
    assert.match(delivered, /不要复制到工作目录/)

    const rawRoots = backend.seenEnvs.at(-1)?.['AGENTDECK_PLATFORM_READ_ROOTS']
    assert.ok(rawRoots, '平台管理者运行必须获得只读资料根')
    const roots = JSON.parse(rawRoots) as string[]
    assert.ok(roots.includes(bundledMaterialRoot()))
    assert.ok(roots.includes(join(dataDir, 'runtime', 'platform-manager', conversation.workspaceId)))
  })

  test('新建实验创建独立关联对话，运行注入实验资料，删除对话保留实验', async () => {
    const created = await postJson(apiPath('api', 'experiments', 'conversations'), {
      agentId,
      title: '验证闭环实验',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const { experiment, conversation } = created.body as {
      experiment: { id: string; title: string; workDir: string; status: string }
      conversation: { id: string; experimentId: string; workDir: string }
    }
    assert.equal(experiment.status, 'draft')
    assert.equal(experiment.title, '验证闭环实验')
    assert.equal(conversation.experimentId, experiment.id)
    assert.equal(conversation.workDir, experiment.workDir)

    const briefPath = join(experiment.workDir, 'experiment', 'brief.md')
    const rulesPath = join(experiment.workDir, 'experiment', 'rules.md')
    assert.equal(existsSync(briefPath), true)
    assert.equal(existsSync(rulesPath), true)

    const locked = await json(apiPath('api', 'conversations', conversation.id), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workDir: join(dataDir, 'another-directory') }),
    })
    assert.equal(locked.status, 409)
    assert.equal((locked.body as { code: string }).code, 'experiment_workdir_locked')

    const sent = await postJson(apiPath('api', 'conversations', conversation.id, 'turns'), {
      text: '先补全目标，再写实验程序',
    })
    assert.equal(sent.status, 202, JSON.stringify(sent.body))
    const runId = (sent.body as { runId: string }).runId
    await waitForTerminal(runId)

    const delivered = [backend.seenSystem.at(-1) ?? '', backend.seen.at(-1) ?? ''].join('\n\n')
    assert.ok(delivered.includes(experiment.id))
    assert.ok(delivered.includes(experiment.workDir))
    assert.ok(delivered.includes(briefPath))
    assert.ok(delivered.includes(rulesPath))
    assert.ok(delivered.includes(join(bundledMaterialRoot(), 'experiment', 'README.md')))

    const environment = backend.seenEnvs.at(-1) ?? {}
    const readRootsKey = Object.keys(environment).find((key) => key.endsWith('PLATFORM_READ_ROOTS'))
    assert.ok(readRootsKey)
    const readRoots = JSON.parse(environment[readRootsKey] ?? '[]') as string[]
    assert.ok(readRoots.includes(experimentPlatformReadRoot()))

    const removed = await json(apiPath('api', 'conversations', conversation.id), {
      method: 'DELETE',
    })
    assert.equal(removed.status, 200)
    const preserved = await json(apiPath('api', 'experiments', experiment.id))
    assert.equal(preserved.status, 200)
    assert.equal(existsSync(briefPath), true)
  })

  test('新建实验的第一句同时创建实验并运行', async () => {
    const created = await postJson(apiPath('api', 'experiments', 'conversations'), {
      agentId,
      text: '开始一个验证实验',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const { experiment, conversation, runId } = created.body as {
      experiment: { id: string; title: string }
      conversation: { experimentId: string; title: string }
      runId: string | null
    }
    assert.equal(experiment.title, '开始一个验证实验')
    assert.equal(conversation.title, '开始一个验证实验')
    assert.equal(conversation.experimentId, experiment.id)
    assert.ok(runId)
    await waitForTerminal(runId)
  })

  test('提到的外部路径会落盘并进入运行环境，右侧改读写后再次提及不会降级', async () => {
    const externalDir = await makeTempDir('chat-external-paths')
    try {
      const externalFile = join(externalDir, 'result.csv')
      const missingFile = join(externalDir, 'missing.csv')
      const manualFile = join(externalDir, 'manual.csv')
      await writeFile(externalFile, 'a,b\n1,2\n', 'utf8')
      await writeFile(manualFile, 'x,y\n3,4\n', 'utf8')
      const created = await postJson('/api/conversations', {
        agentId,
        text: `读取 ${externalFile} 和 ${missingFile}`,
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const first = created.body as {
        conversation: { id: string; externalPaths: Array<{ path: string; mode: string }> }
        turn: { runId: string }
        externalPathScan: { added: string[]; missing: string[] }
      }
      assert.deepEqual(first.conversation.externalPaths, [{ path: externalFile, mode: 'read' }])
      assert.deepEqual(first.externalPathScan, {
        added: [externalFile],
        missing: [missingFile],
      })
      await waitForTerminal(first.turn.runId)
      assert.deepEqual(
        JSON.parse(backend.seenEnvs.at(-1)?.['AGENTDECK_EXTERNAL_PATH_POLICIES'] ?? '[]'),
        [{ path: externalFile, mode: 'read' }],
      )

      const unknown = await json(`/api/conversations/${first.conversation.id}/external-paths`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: join(externalDir, 'not-mentioned.csv'), mode: 'write' }),
      })
      assert.equal(unknown.status, 404, '客户端不能绕过发送扫描直接新增路径')

      const missing = await postJson(`/api/conversations/${first.conversation.id}/external-paths`, {
        path: missingFile,
      })
      assert.equal(missing.status, 422, JSON.stringify(missing.body))
      assert.equal((missing.body as { code?: string }).code, 'external_path_missing')

      const manual = await postJson(`/api/conversations/${first.conversation.id}/external-paths`, {
        path: manualFile,
      })
      assert.equal(manual.status, 201, JSON.stringify(manual.body))
      assert.deepEqual(
        (manual.body as { conversation: { externalPaths: unknown } }).conversation.externalPaths,
        [
          { path: externalFile, mode: 'read' },
          { path: manualFile, mode: 'read' },
        ],
      )

      const changed = await json(`/api/conversations/${first.conversation.id}/external-paths`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: externalFile, mode: 'write' }),
      })
      assert.equal(changed.status, 200, JSON.stringify(changed.body))
      assert.deepEqual(
        (changed.body as { externalPaths: unknown }).externalPaths,
        [
          { path: externalFile, mode: 'write' },
          { path: manualFile, mode: 'read' },
        ],
      )

      const duplicate = await postJson(
        `/api/conversations/${first.conversation.id}/external-paths`,
        { path: externalFile },
      )
      assert.equal(duplicate.status, 200, JSON.stringify(duplicate.body))
      assert.equal((duplicate.body as { added?: boolean }).added, false)
      assert.deepEqual(
        (duplicate.body as { conversation: { externalPaths: unknown } }).conversation.externalPaths,
        [
          { path: externalFile, mode: 'write' },
          { path: manualFile, mode: 'read' },
        ],
        '手动再次添加不能把已有读写降回只读',
      )

      const next = await postJson(`/api/conversations/${first.conversation.id}/turns`, {
        text: `继续整理 ${externalFile}`,
      })
      assert.equal(next.status, 202, JSON.stringify(next.body))
      const nextTurn = next.body as { runId: string }
      await waitForTerminal(nextTurn.runId)
      assert.deepEqual(
        JSON.parse(backend.seenEnvs.at(-1)?.['AGENTDECK_EXTERNAL_PATH_POLICIES'] ?? '[]'),
        [
          { path: externalFile, mode: 'write' },
          { path: manualFile, mode: 'read' },
        ],
      )

      const removed = await json(`/api/conversations/${first.conversation.id}/external-paths`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: manualFile }),
      })
      assert.equal(removed.status, 200, JSON.stringify(removed.body))
      assert.equal((removed.body as { removed?: boolean }).removed, true)
      assert.deepEqual(
        (removed.body as { conversation: { externalPaths: unknown } }).conversation.externalPaths,
        [{ path: externalFile, mode: 'write' }],
      )

      const removedAgain = await json(
        `/api/conversations/${first.conversation.id}/external-paths`,
        {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: manualFile }),
        },
      )
      assert.equal(removedAgain.status, 200, JSON.stringify(removedAgain.body))
      assert.equal((removedAgain.body as { removed?: boolean }).removed, false)

      const afterRemove = await postJson(`/api/conversations/${first.conversation.id}/turns`, {
        text: '继续检查',
      })
      assert.equal(afterRemove.status, 202, JSON.stringify(afterRemove.body))
      const afterRemoveTurn = afterRemove.body as { runId: string }
      await waitForTerminal(afterRemoveTurn.runId)
      assert.deepEqual(
        JSON.parse(backend.seenEnvs.at(-1)?.['AGENTDECK_EXTERNAL_PATH_POLICIES'] ?? '[]'),
        [{ path: externalFile, mode: 'write' }],
        '移除后的路径不能再进入后续运行环境',
      )
    } finally {
      await cleanup(externalDir)
    }
  })

  test('★★ 交给 CLI 的**逐字**就是使用者那句话：没有 # 任务、没有护栏、没有元信息', async () => {
    const text = '看下 build 为什么挂了？\n第二行原样保留'
    const created = await postJson('/api/conversations', { agentId, text })
    assert.equal(created.status, 201)
    const turn = (created.body as { turn: { runId: string } }).turn
    await waitForTerminal(turn.runId)

    const sent = backend.seen.at(-1)!
    assert.equal(sent, text, '★ 逐字相同——多一个字符都说明又被包了一层')

    // 逐条点名：这些都是模版的东西，任何一个出现都说明那条路又回来了
    for (const artifact of ['# 任务', '## 护栏', '## 要做的事', '第一句话', '请用简体中文回答']) {
      assert.ok(!sent.includes(artifact), `正文里不该出现 ${artifact}`)
    }
  })

  /**
   * ★★★ D337：**带附件的那一轮**——④ 块里有清单（带落地路径），③ 仍是那一句话。
   *
   * ⚠️ 这条守的是一个真实缺陷的形状：`attachmentViewsOf()` 那一行曾经漏在计划里，
   *   后果是"附件在盘上、记录里也有，而模型拿到的第一句话里一个字都没有"——
   *   全链路每一步都"成功"，只有模型不知道有料。
   */
  test('★★★ 带附件：④ 块列出落地路径，且 ③ 仍是使用者那句话（A 档：④ 在 user 里）', async () => {
    const text = '看着这份需求写个方案'
    const agentIdForTest = agentId
    const created = await postJson('/api/conversations', { agentId: agentIdForTest, text: '' })
    assert.equal(created.status, 201)
    const conversationId = (created.body as { conversation: { id: string } }).conversation.id
    // 先把附件落在盘上（真实走的是界面那条 attach 接口）
    const attached = await postJson(`/api/conversations/${conversationId}/attachments`, {
      kind: 'file',
      files: [{ name: '需求.md', base64: Buffer.from('# 需求\n做点什么\n').toString('base64') }],
    })
    assert.equal(attached.status, 201)
    const attachments = (attached.body as { attachments: unknown[] }).attachments
    const turn = await postJson(`/api/conversations/${conversationId}/turns`, {
      text,
      attachments,
    })
    assert.equal(turn.status, 202, JSON.stringify(turn.body))
    const runId = (turn.body as { runId: string }).runId
    await waitForTerminal(runId)

    const sent = backend.seen.at(-1)!
    /*
     * ★★★ D357（使用者："待附件的时候，没有隔离，担心用户指令『看看』被认为错"）：
     *   **那句话在最前、清单在最后**——原来判的是"投递**以那句话结尾**"，顺序反过来了，
     *   判据跟着重写（意图变了：钉的是"谁在前"，不是"谁在最后"）。
     */
    assert.ok(sent.includes(text), `★ ③ 里有使用者那句话（逐字）：${sent.slice(0, 120)}`)
    assert.ok(
      sent.indexOf(text) < sent.indexOf('以下是这一轮带的材料'),
      '★ D357：那句话在前、附件清单在它之后（附注，不是我说的话的开头）',
    )
    assert.match(sent, /attachments\/files\/需求\.md/, '★ 清单里要有落地路径')
    assert.match(sent, /以下是这一轮带的材料/, '清单的引导语来自模版（可见、可改）')
    // 系统提示里没有附件清单（④ 属于"这一次的材料"，不进 system）
    assert.doesNotMatch(backend.seenSystem.at(-1) ?? '', /需求\.md/, '④ 不进系统提示')
  })

  /**
   * ⚠️ 这一条**被决定推翻了**（2026-09）：聊天里**也发** agent 的「指令」（②）。
   *
   * 原话是"①② 在聊天里也发"。在此之前聊天里技能注入照旧、指令却静默失效——
   * 同一个 agent 在两条路上"性格"不同，而使用者感觉不到为什么。
   * 现在 ② 在**系统提示**里（A 档），所以逐字投递的性质不变：
   * `prompt` 里仍然只有使用者那句话。
   */
  test('★★ 聊天也发智能体指令，但不混入任务模板', async () => {
    const created = await postJson('/api/conversations', { agentId, text: '确认一下系统提示' })
    assert.equal(created.status, 201)
    await waitForTerminal((created.body as { turn: { runId: string } }).turn.runId)

    assert.equal(
      backend.seenSystem.at(-1)?.includes('你是一个严谨的协作者'),
      true,
      '★ ② 走系统提示（在此之前聊天里它静默失效）',
    )
    // ⚠️ 判据用**任务那份框架独有的东西**：`# 任务` 标题、`## 护栏` 段、判决契约的
    //    围栏标记。别用"判决"这种词——聊天自己的框架里就有（"不要产出判决"），
    //    那是一条正确的否定句，不是任务模版串味。（第一版就是这么写错的。）
    assert.doesNotMatch(
      backend.seenSystem.at(-1) ?? '',
      /^# 任务$|^## 护栏$|ALPHA_VERDICT/m,
      '★ 聊天用的是**自己那份 ① 框架**——任务那份的标题、护栏与判决契约不该灌进聊天',
    )
    assert.equal(backend.seen.at(-1), '确认一下系统提示', '② 走系统提示，投递正文仍然逐字')
  })

  test('★ 工作目录走的是 `workDir` 字段（CLI 的 cwd），**不写进正文**', async () => {
    const created = await postJson('/api/conversations', { agentId, text: '你好' })
    const turn = (created.body as { turn: { runId: string } }).turn
    await waitForTerminal(turn.runId)
    const dir = backend.seenWorkDirs.at(-1)
    assert.ok(dir !== undefined && dir.includes('chat-'), `目录要真的传下去，实际：${String(dir)}`)
    assert.ok(!backend.seen.at(-1)!.includes(dir!), '正文里不该写目录——它在 cwd 上')
  })

  /*
   * ★★ D436：使用者的原话——「在目录 A 建立了 kb，目录 A 在另外的聊天页使用，那 CLI 会
   *   知道这个目录 A 有 kb 索引吗？」答案是"不会，除非有人告诉它"：换了聊天页就是新会话，
   *   没有 `--resume` 的上下文，而 `first-sentence` 里本来一个字都不提知识库。
   *
   *   这条钉的是**整条链真的接通了**：`knowledgeBase` 这个字段只在 executor 里传一次，
   *   忘了传就是"模版里写着条件段、永远不渲染"——那种失败在单元测试里是绿的。
   */
  test('★★ D436：目录里出现了知识库 ⇒ 下一轮的 ① 里就有那句话（另一个聊天页也知道）', async () => {
    const created = await postJson('/api/conversations', { agentId, text: '这个目录里有什么' })
    assert.equal(created.status, 201)
    const conversationId = (created.body as { conversation: { id: string } }).conversation.id
    const first = (created.body as { turn: { runId: string } }).turn
    await waitForTerminal(first.runId)
    const dir = backend.seenWorkDirs.at(-1)!
    assert.ok(!(backend.seenSystem.at(-1) ?? '').includes('.agentdeck/kb/wiki/index.md'), '还没有库时不该提它')

    // 现在这个目录里"建过库"（真实走的是 `/kb`，这里只落那个判据文件）
    /* 真实建库时它就是长这样：索引在 wiki/ 里（上游形状） */
    await mkdir(join(dir, '.agentdeck/kb/wiki'), { recursive: true })
    await writeFile(join(dir, '.agentdeck/kb/wiki/index.md'), '# 知识库索引\n', 'utf8')

    const second = await postJson(`/api/conversations/${conversationId}/turns`, { text: '用库里的资料写份报告' })
    assert.equal(second.status, 202, JSON.stringify(second.body))
    await waitForTerminal((second.body as { runId: string }).runId)

    const system = backend.seenSystem.at(-1) ?? ''
    assert.match(system, /\.agentdeck\/kb\/wiki\/index\.md/, '① 要说清索引在哪')
    assert.match(system, /先读索引/)
    assert.match(system, /不是资料/, '★ 还得说清那下面的文件不是资料（不然 find 会把库读成来源）')
    // 投递的正文（③）仍然是使用者那句话，多加的一个字都没有
    assert.ok((backend.seen.at(-1) ?? '').includes('用库里的资料写份报告'))
  })

  test('★ 日志里如实说明这是对话（不是"第一句话"），字符数也不说谎', async () => {
    const text = '日志这一条'
    const created = await postJson('/api/conversations', { agentId, text })
    const turn = (created.body as { turn: { runId: string } }).turn
    await waitForTerminal(turn.runId)
    const { body } = await json(`/api/runs/${turn.runId}/messages`)
    const messages = (body as { messages: Array<{ type: string; content: string | null }> }).messages
    const lead = messages.find((m) => (m.content ?? '').includes('交给 CLI'))
    assert.ok(lead !== undefined, '那条引导语要在')
    assert.match(lead.content!, /这一轮是对话/)
    assert.ok(!lead.content!.includes('第一句话'), '对话不该被说成"第一句话"')
    /*
     * ⚠️ A 档下引导语后面是**两块各自带名**的日志（2026-09 起分块记、带 `===== N =====`
     *    块名；★★ D360 起三块并成两块）——所以"逐字"要认任务那一块，而不是紧邻的一条。
     */
    const idx = messages.indexOf(lead)
    const settingNote = messages[idx + 1]!.content ?? ''
    assert.match(settingNote, /===== ① 设定 =====/, '第一条是 ① 设定（带块名）')
    assert.match(settingNote, /聊天窗口|派活|护栏/, '① 设定是聊天那份（不是任务那份）')
    assert.match(settingNote, /严谨的协作者|你在一个聊天窗口里/, '★ D360：身份也在 ① 里')
    const taskNote = messages
      .slice(idx + 1)
      .map((m) => m.content ?? '')
      .find((c) => c.startsWith('===== ② 任务 ====='))
    assert.equal(taskNote, `===== ② 任务 =====\n\n${text}`, '★ 使用者那句话仍然逐字（在任务那一块）')
  })

  test('★★ 对话自己带的 skill（没人挂的那种）真的被注入——执行日志里那一行说了', async () => {
    // 「新对话」里选了没人挂的 skill ⇒ 记在对话上 ⇒ 这一轮的注入里必须真有它。
    // 判据用**执行日志那一行**（它就是为"看得出来注入了什么"而存在的），
    // 而不是照着请求对象自己念一遍。
    const made = await postJson('/api/skills', {
      skills: [
        { name: 'chat-e2e-carried', body: '# 夹具\n', source: 'local' },
      ],
    })
    assert.equal(made.status, 201, `造夹具 skill 失败：${JSON.stringify(made.body)}`)
    const all = await json('/api/skills')
    const skillId = (all.body as { skills: Array<{ id: string; name: string }> }).skills.find(
      (s) => s.name === 'chat-e2e-carried',
    )!.id

    const created = await postJson('/api/conversations', {
      agentId,
      text: '带着 skill 说话',
      skillIds: [skillId],
    })
    assert.equal(created.status, 201, `建对话失败：${JSON.stringify(created.body)}`)
    const body = created.body as { conversation: { skillIds?: string[] }; turn: { runId: string } }
    assert.deepEqual(body.conversation.skillIds, [skillId], '对话要把这条 skill 记下来')

    await waitForTerminal(body.turn.runId)
    const { body: log } = await json(`/api/runs/${body.turn.runId}/messages`)
    const messages = (log as { messages: Array<{ type: string; content: string | null }> }).messages
    // ★ 分批第 75 批：判据收紧成"**注入说明那一行**"，不再是"第一条含 skill 字样的行"。
    //   隔离那一段的 note 里也有 "skill"（"用户级 skill/MCP 不可见"），而且它现在
    //   排在注入说明**之前**（隔离块被前移了）⇒ 旧写法抓到的是隔离那条，报的却是
    //   "那一行没点名 skill"——一条会把排查方向带偏的假失败。
    const line = messages.find((m) => (m.content ?? '').includes('已注入'))
    assert.ok(line !== undefined, '日志里要有说明注入了哪些 skill 的那一行')
    assert.match(line.content!, /chat-e2e-carried/, `那一行要点名这条 skill，实际：${line.content}`)

    /*
     * ★★ D533：默认模版不再给"技能正文根目录"那一行（CLI 自己注入 `## Skills` 词表），
     * 但**注入本身**仍要成立：投递那一刻，受管技能目录里必须真的有这条技能。
     */
    const atDelivery = backend.seenSkillRoots.at(-1)
    assert.ok(
      atDelivery !== undefined && atDelivery.entries.includes('chat-e2e-carried'),
      `投递那一刻，受管技能目录里就应该有这条技能：${atDelivery?.root} ⇒ ${JSON.stringify(atDelivery?.entries)}`,
    )
  })

  test('★ 不存在的 skill id ⇒ 400（静默少给一条 skill 是最难查的一类）', async () => {
    const res = await postJson('/api/conversations', {
      agentId,
      text: '你好',
      skillIds: ['01NOTASKILL0000000000000000'],
    })
    assert.equal(res.status, 400)
    assert.equal((res.body as { code?: string }).code, 'skill_not_found')
  })

  test('★ 平台管理者能开对话，没有 chat 接入点的平台成员仍被拒（daemon 那半边）', async () => {
    /*
     * 设计定稿 §3.1：生成者是唯一能聊天的内置岗位——它的全部工作就是聊天。
     * daemon 门（POST /api/conversations）与 web 选择器各钉一处，这半边钉 daemon。
     *
     * ⚠️ 2026-11（S4，D127）：「审核者进不来」这条判据换成「**其它内置岗位**进不来」
     *   （起草者 / 记忆整理 / 沉淀审核者）。用户建的 agent 现在一律能聊天——那正是
     *   角色退场的含义（平台不再替使用者判断"这个人该不该聊天"）。
     */
    const list = await json('/api/agents')
    const agents = (list.body as {
      agents: Array<{ id: string; builtin?: boolean; builtinKind?: string; owner?: string; entries?: string[]; slot?: string | null }>
    }).agents
    const manager = agents.find((a) => a.slot === 'platform-manager')
    assert.ok(manager !== undefined, '启动对账要建出平台管理者')
    const made = await postJson('/api/conversations', {
      agentId: manager!.id,
      text: '帮我理清一个岗位：把会议纪要变成一页纪要。',
    })
    assert.equal(made.status, 201, `生成者建对话应成功：${JSON.stringify(made.body)}`)
    await waitForTerminal((made.body as { turn: { runId: string } }).turn.runId)

    /*
     * ★ 2026-11（D145）：判据换成**接入点**（`entries` 里有没有 `chat`），不再是
     *   "岗位白名单"。列表接口现在会带上算好的 `owner` / `entries`，直接读它们
     *   ——这也顺带钉住"界面不用自己按 builtinKind 猜"。
     */
    const otherBuiltin = agents.find(
      (a) => a.owner === 'platform' && !(a.entries ?? []).includes('chat'),
    )
    assert.ok(otherBuiltin, '启动对账要建出没有 chat 接入点的记忆整理者')
    const denied = await postJson('/api/conversations', {
      agentId: otherBuiltin!.id,
      text: '你好',
    })
    assert.equal(denied.status, 400)
    assert.equal((denied.body as { code?: string }).code, 'agent_no_chat')
  })

  test('★★ 对照组：任务那条路**照旧套模版**（同一台 daemon、同一个执行者）', async () => {
    const issue = await postJson('/api/issues', { title: `对照组 ${ulid().slice(-6)}` })
    const runId = ulid()
    // ⚠️ 按**下标**取，不按 `at(-1)`：任务那条路跑完还会自动串一条审核 run
    //    （而且我的假后端不吐合法判决，它还会再重试一次），所以"最后一次投递"
    //    早就不是这次执行了。上面那几条聊天用例可以放心用 `at(-1)`——那条路上
    //    没有审核，那正是它们要证明的事。
    const before = backend.seen.length
    const created = await postJson('/api/runs', {
      // ⚠️ `runId` 由**调用方**生成（这个接口的既有形状），不是服务端发的
      runId,
      kind: 'execute',
      agentRef: { id: agentId, name: '夹具执行者', instructions: '' },
      skills: [],
      subject: { type: 'issue', id: (issue.body as { id: string }).id },
      prompt: '写一份关于依赖漏洞的报告',
      workDir: await makeTempDir('chat-e2e-task'),
      limits: { maxTurns: null, timeoutMs: null },
    })
    assert.equal(created.status, 202, `起 run 失败了：${JSON.stringify(created.body)}`)
    await waitForTerminal(runId)

    const sent = backend.seen[before]!
    const sysBefore = backend.seenSystem[before] ?? ''
    const all = [sysBefore, sent].filter((x) => x !== '').join('\n\n')
    /**
     * ★ 任务那条路走 A 档：① 框架在**系统提示**里；聊天那条路没有它。
     *
     * ⚠️ 分批第 47 批：判据从 `## 护栏` 换成 `# 任务` —— 护栏那两条已经搬进
     *    ② 身份的通用工作守则（与岗位无关的工作纪律），① 只剩包装。
     *    "这条 run 用的是任务那份框架、走的 A 档"这件事由标题 + 位置一起证明。
     */
    assert.match(sysBefore, /# 任务/, '任务那条路必须还是有模版的（① 框架走系统提示）')
    assert.match(all, /# 任务/, '有框架那一段标题')
    assert.match(sent, /写一份关于依赖漏洞的报告/, '任务正文要在（③ 走用户消息）')
  })
})

describe('GET /api/conversations/:id：轮次分页', () => {
  test('最近一页、向前翻页与旧的全量读取都返回正确边界', async () => {
    const created = await postJson('/api/conversations', { agentId, text: '' })
    assert.equal(created.status, 201)
    const conversation = (created.body as {
      conversation: { id: string; workspaceId: string }
    }).conversation
    for (let seq = 1; seq <= 70; seq += 1) {
      await daemon.store.insertChatTurn({
        id: `${conversation.id}-turn-${seq}` as never,
        workspaceId: conversation.workspaceId as never,
        conversationId: conversation.id as never,
        seq,
        origin: { kind: 'human' },
        userText: `第 ${seq} 轮`,
        runId: null,
        createdAt: seq,
        error: null,
      })
    }

    type Page = {
      turns: Array<{ seq: number }>
      hasEarlier: boolean
      totalTurns: number
    }
    const latest = await json(`/api/conversations/${conversation.id}?limit=30`)
    assert.equal(latest.status, 200)
    const latestPage = latest.body as Page
    assert.deepEqual(latestPage.turns.map((turn) => turn.seq), Array.from({ length: 30 }, (_, i) => i + 41))
    assert.equal(latestPage.hasEarlier, true)
    assert.equal(latestPage.totalTurns, 70)

    const earlier = await json(
      `/api/conversations/${conversation.id}?limit=30&beforeSeq=${latestPage.turns[0]!.seq}`,
    )
    const earlierPage = earlier.body as Page
    assert.deepEqual(earlierPage.turns.map((turn) => turn.seq), Array.from({ length: 30 }, (_, i) => i + 11))
    assert.equal(earlierPage.hasEarlier, true)

    const oldest = await json(
      `/api/conversations/${conversation.id}?limit=30&beforeSeq=${earlierPage.turns[0]!.seq}`,
    )
    const oldestPage = oldest.body as Page
    assert.deepEqual(oldestPage.turns.map((turn) => turn.seq), Array.from({ length: 10 }, (_, i) => i + 1))
    assert.equal(oldestPage.hasEarlier, false)

    const all = await json(`/api/conversations/${conversation.id}`)
    const allPage = all.body as Page
    assert.equal(allPage.turns.length, 70)
    assert.equal(allPage.hasEarlier, false)

    const invalid = await json(`/api/conversations/${conversation.id}?limit=0`)
    assert.equal(invalid.status, 400)
  })
})

describe('协作对话类型', () => {
  test('只有显式新建协作会启用协作，并保存创建时选择的工作目录', async () => {
    const createdAgent = await postJson(apiPath('api', 'agents'), {
      name: `协作测试-${ulid()}`,
      instructions: '',
      runtimeKey: 'claude',
      entries: ['chat'],
    })
    assert.equal(createdAgent.status, 201, JSON.stringify(createdAgent.body))
    const agentId = (createdAgent.body as { id: string }).id

    const collaborationWorkDir = join(dataDir, 'collaboration-workdir')
    await mkdir(collaborationWorkDir, { recursive: true })
    const collaboration = await postJson(apiPath('api', 'conversations'), {
      agentId,
      collaboration: true,
      workDir: collaborationWorkDir,
      text: '',
    })
    assert.equal(collaboration.status, 201, JSON.stringify(collaboration.body))
    const created = (collaboration.body as {
      conversation: { id: string; collaboration?: boolean; workDir: string | null }
    }).conversation
    assert.equal(created.collaboration, true)
    assert.equal(created.workDir, collaborationWorkDir)
    const persisted = await json(apiPath('api', 'conversations', created.id))
    assert.equal(persisted.status, 200)
    assert.equal(
      (persisted.body as { conversation: { collaboration?: boolean; workDir: string | null } }).conversation.collaboration,
      true,
    )
    assert.equal(
      (persisted.body as { conversation: { workDir: string | null } }).conversation.workDir,
      collaborationWorkDir,
    )

    const ordinary = await postJson(apiPath('api', 'conversations'), { agentId, text: '' })
    assert.equal(ordinary.status, 201, JSON.stringify(ordinary.body))
    assert.equal((ordinary.body as { conversation: { collaboration?: boolean } }).conversation.collaboration, undefined)

    const explicitlyOrdinary = await postJson(apiPath('api', 'conversations'), {
      agentId,
      collaboration: false,
      text: '',
    })
    assert.equal(explicitlyOrdinary.status, 201, JSON.stringify(explicitlyOrdinary.body))
    assert.equal(
      (explicitlyOrdinary.body as { conversation: { collaboration?: boolean } }).conversation.collaboration,
      undefined,
    )

    const invalid = await postJson(apiPath('api', 'conversations'), {
      agentId,
      collaboration: 'yes',
      text: '',
    })
    assert.equal(invalid.status, 400, JSON.stringify(invalid.body))
    assert.equal((invalid.body as { code?: string }).code, 'collaboration_invalid')
  })

  test('协作 Lead 需要 Claude runtime，其他 runtime 会被服务端拒绝', async () => {
    const createdAgent = await postJson(apiPath('api', 'agents'), {
      name: `协作测试-Codex-${ulid()}`,
      instructions: '',
      runtimeKey: 'codex',
      entries: ['chat'],
    })
    assert.equal(createdAgent.status, 201, JSON.stringify(createdAgent.body))
    const agentId = (createdAgent.body as { id: string }).id

    const rejected = await postJson(apiPath('api', 'conversations'), {
      agentId,
      collaboration: true,
      text: '',
    })
    assert.equal(rejected.status, 400, JSON.stringify(rejected.body))
    assert.equal((rejected.body as { code?: string }).code, 'team_runtime_unsupported')
  })
})
